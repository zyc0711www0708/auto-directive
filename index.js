import {
  VERSION as CORE_VERSION,
  STORE_KEY,
  LEGACY_STORE_KEY,
  UNGROUPED_ID,
  createDefaultStore,
  normalizeStore,
  extractLegacyData,
  importLegacyIntoStore,
  resolveCharacterContext,
  isItemBoundToChar,
  toggleItemCharBinding,
  isItemActiveForChar,
  syncItemsForCharacterSwitch,
  createGroup,
  renameGroup,
  deleteGroup,
  moveItemToGroup,
  setGroupEnabled,
  getActiveInstructionText,
  buildAppendedSuffix,
  scrubInstructionBlocks,
  applyStealthToPromptChat,
  exportBackup,
  importBackup,
} from './core.js';

import {
  UPDATE_REPO,
  UPDATE_BRANCH,
  detectInstalledFolder,
  checkForUpdate,
  runSelfUpdate,
} from './self-update.js';

const VERSION = '1.0.2';
const INTERCEPTOR_NAME = 'autoDirectiveInterceptor';
const WAND_BTN_ID = 'ad-menu-btn';
const WAND_LIVE_FLAG = '__adWandLive';
const OVERLAY_ID = 'ad-overlay';
const MODAL_ID = 'ad-modal';

const runtime = {
  initialized: false,
  disabled: false,
  lastCharacterKey: '',
  lastAppendAt: 0,
  lastInject: null,
  searchOpen: false,
  groupMenuOpen: false,
  editingId: null,
  editorDraftMode: 'global',
  editorDraftBound: [],
  movingItemId: null,
  groupDialogCb: null,
  confirmCb: null,
  toastTimer: null,
  mountTimer: null,
  charTimer: null,
  initTimer: null,
  autoCheckTimer: null,
  listenersBound: false,
  chatChangedBound: false,
  boundEvents: [],
  update: {
    checking: false,
    updating: false,
    checked: false,
    available: false,
    latestVersion: '',
    source: '',
    error: '',
    autoChecked: false,
  },
};

function getContext() {
  return globalThis.window?.SillyTavern?.getContext?.() || null;
}

function isContextReady() {
  const ctx = getContext();
  return Boolean(ctx?.extensionSettings && typeof ctx.extensionSettings === 'object');
}

function saveSettings() {
  try {
    getContext()?.saveSettingsDebounced?.();
  } catch (err) {
    console.debug('[自动指令] 保存设置失败', err);
  }
}

function getStore() {
  const ctx = getContext();
  if (!ctx?.extensionSettings) return createDefaultStore();

  const raw = ctx.extensionSettings[STORE_KEY];
  const store = normalizeStore(raw);
  ctx.extensionSettings[STORE_KEY] = store;

  // 首次启动时只读复制旧版 auto_instruction_appender 数据（绝不删改旧区）
  const legacyRaw = ctx.extensionSettings[LEGACY_STORE_KEY];
  if (!store.legacyImported && legacyRaw && typeof legacyRaw === 'object') {
    const res = importLegacyIntoStore(store, legacyRaw, { merge: false });
    saveSettings();
    if (res.imported > 0) {
      console.info(`[自动指令] 已从旧版只读迁移 ${res.imported} 条指令，旧数据原封未动。`);
    }
  }
  return store;
}

function currentCharCtx() {
  return resolveCharacterContext(getContext(), globalThis.window || null);
}

function groupNameById(store, groupId) {
  return store.groups.find(g => g.id === groupId)?.name || '未分组';
}

function displayTitle(item) {
  const t = String(item?.title ?? '').trim();
  if (t) return t;
  const raw = String(item?.text ?? '').replace(/\s+/g, ' ').trim();
  return raw.length > 20 ? `${raw.slice(0, 20)}…` : (raw || '（空指令）');
}

function modeOf(item) {
  if (item?.isDefault) return 'global';
  if (Array.isArray(item?.boundChars) && item.boundChars.length > 0) return 'char';
  return 'temp';
}

function notifyToast(message, type = 'info') {
  try {
    const el = document.getElementById('ad-toast');
    if (el && isModalVisible()) {
      el.textContent = String(message);
      el.classList.add('is-show');
      clearTimeout(runtime.toastTimer);
      runtime.toastTimer = setTimeout(() => el.classList.remove('is-show'), 2200);
      return;
    }
    if (globalThis.window?.toastr?.[type]) {
      globalThis.window.toastr[type](String(message), '自动指令');
      return;
    }
  } catch { /* ignore */ }
  console.info(`[自动指令] ${message}`);
}

function isModalVisible() {
  const modal = document.getElementById(MODAL_ID);
  return Boolean(modal && !modal.hidden);
}

function syncModalViewport() {
  const modal = document.getElementById(MODAL_ID);
  const overlay = document.getElementById(OVERLAY_ID);
  const vw = Math.round(globalThis.window?.visualViewport?.width || globalThis.window?.innerWidth || 0);
  const vh = Math.round(globalThis.window?.visualViewport?.height || globalThis.window?.innerHeight || 0);
  if (overlay && vh > 0) {
    overlay.style.setProperty('top', '0px', 'important');
    overlay.style.setProperty('left', '0px', 'important');
    overlay.style.setProperty('width', `${vw || 390}px`, 'important');
    overlay.style.setProperty('height', `${vh}px`, 'important');
  }
  if (modal && vh > 0) {
    const isNarrow = vw > 0 && vw <= 640;
    const topPx = isNarrow ? 50 : 54;
    const bottomReserve = isNarrow ? 26 : 34;
    const maxH = Math.max(260, Math.min(isNarrow ? 760 : 740, vh - topPx - bottomReserve));
    modal.style.setProperty('top', `${topPx}px`, 'important');
    modal.style.setProperty('height', `${maxH}px`, 'important');
    modal.style.setProperty('max-height', `${maxH}px`, 'important');
  }
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden') node[k] = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function buildModalDOM() {
  const overlay = el('div', { id: OVERLAY_ID, hidden: true });
  const modal = el('div', { id: MODAL_ID, 'aria-label': '自动指令', hidden: true });

  modal.innerHTML = `
    <section class="ad-view" id="ad-view-list">
      <div class="ad-header">
        <div class="ad-header-left">
          <span class="ad-title">自动指令</span>
          <button type="button" class="ad-live-pill" id="ad-btn-live" title="点击预览本次实际注入内容">生效 0 条</button>
        </div>
        <div class="ad-header-right">
          <label class="ad-stealth-toggle" title="开启后通过酒馆官方拦截器在发给 AI 前隐形注入，气泡与输入框完全不显示">
            <input type="checkbox" id="ad-chk-stealth" />
            <span>隐身</span>
          </label>
          <button type="button" class="ad-icon-btn" id="ad-btn-search-toggle" title="搜索指令">⌕</button>
          <button type="button" class="ad-icon-btn" id="ad-btn-settings" title="备份与检查更新">⚙<span class="ad-dot" id="ad-update-dot" hidden></span></button>
          <button type="button" class="ad-icon-btn ad-close-btn" id="ad-btn-close" title="关闭">×</button>
        </div>
      </div>

      <div class="ad-update-banner" id="ad-update-banner" hidden>
        <span id="ad-update-banner-text">发现新版本</span>
        <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" id="ad-btn-banner-update">一键更新</button>
      </div>

      <div class="ad-controls">
        <div class="ad-controls-top">
          <div class="ad-seg" role="tablist">
            <button type="button" class="ad-seg-btn" data-view="group">分组</button>
            <button type="button" class="ad-seg-btn" data-view="all">总览</button>
          </div>
          <span class="ad-spacer"></span>
          <label class="ad-mini-toggle"><input type="checkbox" id="ad-chk-only-on" /><span>只看已开</span></label>
          <label class="ad-mini-toggle" id="ad-wrap-pin-on" hidden><input type="checkbox" id="ad-chk-pin-on" /><span>已开置顶</span></label>
        </div>

        <div class="ad-search-row" id="ad-search-row" hidden>
          <input type="text" class="ad-search-input" id="ad-search-input" placeholder="搜索标题、正文或分组名..." />
          <button type="button" class="ad-soft-btn" id="ad-btn-search-clear">清空</button>
        </div>

        <div class="ad-group-bar" id="ad-group-bar">
          <div class="ad-group-strip" id="ad-group-strip"></div>
          <div class="ad-group-more-wrap">
            <button type="button" class="ad-icon-btn" id="ad-btn-group-more" title="当前分组操作">⋯</button>
            <div class="ad-popover" id="ad-group-popover" hidden>
              <button type="button" data-group-act="enable-all">本组全开</button>
              <button type="button" data-group-act="disable-all">本组全关</button>
              <button type="button" data-group-act="rename" id="ad-act-rename">重命名此组</button>
              <button type="button" data-group-act="delete" id="ad-act-delete" class="is-danger">删除此组</button>
            </div>
          </div>
        </div>
      </div>

      <div class="ad-list" id="ad-list"></div>

      <div class="ad-footer">
        <button type="button" class="ad-btn ad-btn-primary" id="ad-btn-new">＋ 新建指令</button>
        <button type="button" class="ad-btn" id="ad-btn-preview">预览注入</button>
      </div>
    </section>

    <section class="ad-view" id="ad-view-editor" hidden>
      <div class="ad-header">
        <button type="button" class="ad-icon-btn" id="ad-ed-back">← 返回</button>
        <span class="ad-title" id="ad-ed-heading">编辑指令</span>
        <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" id="ad-ed-save-top">保存</button>
      </div>

      <div class="ad-editor-body">
        <label class="ad-field">
          <span class="ad-label">指令标题（选填，留空自动截取正文开头）</span>
          <input type="text" class="ad-input" id="ad-ed-title" placeholder="例如：长文节奏与段落控制" />
        </label>

        <div class="ad-field">
          <span class="ad-label">所属分组</span>
          <div class="ad-group-select-row">
            <select class="ad-select" id="ad-ed-group"></select>
            <button type="button" class="ad-icon-btn" id="ad-ed-new-group" style="height:36px;">＋ 新组</button>
          </div>
        </div>

        <div class="ad-field">
          <div class="ad-label-row">
            <span class="ad-label">生效方式</span>
            <label class="ad-mini-toggle"><input type="checkbox" id="ad-ed-enabled" /><span>当前开启</span></label>
          </div>
          <div class="ad-mode-seg">
            <button type="button" class="ad-mode-btn" data-mode="global">⭐ 全局固定</button>
            <button type="button" class="ad-mode-btn" data-mode="char">🔗 绑定角色</button>
            <button type="button" class="ad-mode-btn" data-mode="temp">⏱ 临时生效</button>
          </div>
          <div class="ad-bind-box" id="ad-ed-bind-box" hidden>
            <div class="ad-bind-chips" id="ad-ed-bind-chips"></div>
            <button type="button" class="ad-soft-btn" id="ad-ed-toggle-bind" style="align-self:flex-start;">绑定当前角色</button>
          </div>
          <div class="ad-mode-desc" id="ad-ed-mode-desc"></div>
        </div>

        <label class="ad-field is-grow">
          <div class="ad-label-row">
            <span class="ad-label">指令正文</span>
            <span class="ad-textarea-tools">
              <span id="ad-ed-count">0 字</span>
              <button type="button" class="ad-soft-btn" id="ad-ed-copy">复制</button>
              <button type="button" class="ad-soft-btn" id="ad-ed-clear">清空</button>
            </span>
          </div>
          <textarea class="ad-textarea" id="ad-ed-text" placeholder="在这里从容编辑长指令..."></textarea>
        </label>
      </div>

      <div class="ad-footer">
        <button type="button" class="ad-btn ad-btn-danger" id="ad-ed-delete">删除</button>
        <button type="button" class="ad-btn" id="ad-ed-cancel" style="margin-left:auto;">取消</button>
        <button type="button" class="ad-btn ad-btn-primary" id="ad-ed-save" style="flex:0 0 auto;padding:8px 18px;">保存修改</button>
      </div>
    </section>

    <div class="ad-sheet-backdrop" id="ad-sheet-preview" hidden>
      <div class="ad-sheet">
        <div class="ad-sheet-head">
          <span>本次实际注入预览</span>
          <button type="button" class="ad-icon-btn ad-close-btn" data-close-sheet="ad-sheet-preview">×</button>
        </div>
        <div class="ad-sheet-body">
          <div id="ad-preview-meta"></div>
          <pre class="ad-pre" id="ad-preview-out"></pre>
        </div>
        <div class="ad-sheet-foot">
          <button type="button" class="ad-btn" id="ad-preview-copy">复制预览</button>
          <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" data-close-sheet="ad-sheet-preview">关闭</button>
        </div>
      </div>
    </div>

    <div class="ad-sheet-backdrop" id="ad-sheet-move" hidden>
      <div class="ad-sheet ad-sheet-sm">
        <div class="ad-sheet-head">
          <span id="ad-move-title">移动到分组</span>
          <button type="button" class="ad-icon-btn ad-close-btn" data-close-sheet="ad-sheet-move">×</button>
        </div>
        <div class="ad-sheet-body">
          <div class="ad-move-list" id="ad-move-list"></div>
          <button type="button" class="ad-btn" id="ad-move-new-group">＋ 新建分组并移入</button>
        </div>
      </div>
    </div>

    <div class="ad-sheet-backdrop" id="ad-sheet-settings" hidden>
      <div class="ad-sheet">
        <div class="ad-sheet-head">
          <span>设置 · 备份与更新</span>
          <button type="button" class="ad-icon-btn ad-close-btn" data-close-sheet="ad-sheet-settings">×</button>
        </div>
        <div class="ad-sheet-body">
          <div class="ad-section-card">
            <h4>自动更新（v<span id="ad-ver-label">${VERSION}</span>）</h4>
            <p class="ad-section-note" id="ad-update-status">追踪 ${UPDATE_REPO} (${UPDATE_BRANCH})</p>
            <label class="ad-mini-toggle"><input type="checkbox" id="ad-chk-auto-update" /><span>启动时自动检查更新</span></label>
            <div class="ad-btn-row">
              <button type="button" class="ad-btn" id="ad-btn-check-update">立即检查更新</button>
              <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" id="ad-btn-do-update" hidden>一键更新</button>
            </div>
          </div>

          <div class="ad-section-card">
            <h4>旧版数据迁移（只读，不删旧区）</h4>
            <p class="ad-section-note" id="ad-legacy-status">正在检查旧版数据...</p>
            <div class="ad-btn-row">
              <button type="button" class="ad-btn" id="ad-btn-import-legacy">从旧版补导/核对</button>
            </div>
          </div>

          <div class="ad-section-card">
            <h4>JSON 备份与恢复</h4>
            <p class="ad-section-note">导出包含全部分组、指令正文、星号与角色绑定。导入默认按内容去重合并。</p>
            <div class="ad-btn-row">
              <button type="button" class="ad-btn" id="ad-btn-export-json">导出备份 JSON</button>
              <button type="button" class="ad-btn" id="ad-btn-import-json">导入备份 JSON</button>
              <input type="file" id="ad-file-import" accept=".json,application/json" hidden />
            </div>
          </div>
        </div>
        <div class="ad-sheet-foot">
          <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" data-close-sheet="ad-sheet-settings">完成</button>
        </div>
      </div>
    </div>

    <div class="ad-sheet-backdrop" id="ad-sheet-group" hidden>
      <div class="ad-sheet ad-sheet-sm">
        <div class="ad-sheet-head">
          <span id="ad-group-dlg-title">新建分组</span>
          <button type="button" class="ad-icon-btn ad-close-btn" data-close-sheet="ad-sheet-group">×</button>
        </div>
        <div class="ad-sheet-body">
          <label class="ad-field">
            <span class="ad-label">分组名称</span>
            <input type="text" class="ad-input" id="ad-group-dlg-input" maxlength="24" placeholder="例如：写作规范 / 战斗规则" />
          </label>
        </div>
        <div class="ad-sheet-foot">
          <button type="button" class="ad-btn" data-close-sheet="ad-sheet-group">取消</button>
          <button type="button" class="ad-btn ad-btn-primary ad-btn-compact" id="ad-group-dlg-ok">确定</button>
        </div>
      </div>
    </div>

    <div class="ad-sheet-backdrop" id="ad-sheet-confirm" hidden>
      <div class="ad-sheet ad-sheet-sm">
        <div class="ad-sheet-head">
          <span id="ad-confirm-title">确认操作</span>
          <button type="button" class="ad-icon-btn ad-close-btn" data-close-sheet="ad-sheet-confirm">×</button>
        </div>
        <div class="ad-sheet-body" id="ad-confirm-body"></div>
        <div class="ad-sheet-foot">
          <button type="button" class="ad-btn" data-close-sheet="ad-sheet-confirm">取消</button>
          <button type="button" class="ad-btn ad-btn-danger" id="ad-confirm-ok">确认</button>
        </div>
      </div>
    </div>

    <div class="ad-toast" id="ad-toast"></div>
  `;

  bindModalEvents(overlay, modal);
  return { overlay, modal };
}

function ensureModalMounted() {
  if (!document.body) return null;
  let overlay = document.getElementById(OVERLAY_ID);
  let modal = document.getElementById(MODAL_ID);
  if (!overlay || !modal) {
    overlay?.remove?.();
    modal?.remove?.();
    const built = buildModalDOM();
    overlay = built.overlay;
    modal = built.modal;
    document.body.appendChild(overlay);
    document.body.appendChild(modal);
  }
  return modal;
}

function bindModalEvents(overlay, modal) {
  const q = sel => modal.querySelector(sel);

  overlay.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (!e.target.closest('.ad-group-more-wrap')) {
      runtime.groupMenuOpen = false;
      const pop = q('#ad-group-popover');
      if (pop) pop.hidden = true;
    }
  });

  q('#ad-btn-close').addEventListener('click', closeModal);
  q('#ad-btn-live').addEventListener('click', openPreviewSheet);
  q('#ad-btn-preview').addEventListener('click', openPreviewSheet);
  q('#ad-btn-new').addEventListener('click', () => openEditor(null));
  q('#ad-btn-settings').addEventListener('click', openSettingsSheet);

  q('#ad-chk-stealth').addEventListener('change', (e) => {
    const store = getStore();
    store.stealthMode = Boolean(e.target.checked);
    saveSettings();
    notifyToast(store.stealthMode ? '已切到真·隐身发送（气泡完全不显示，发给 AI 时隐形注入）' : '已切到可见发送（引用块显示在消息末尾）');
  });

  q('#ad-btn-search-toggle').addEventListener('click', () => {
    runtime.searchOpen = !runtime.searchOpen;
    q('#ad-search-row').hidden = !runtime.searchOpen;
    q('#ad-btn-search-toggle').classList.toggle('is-active', runtime.searchOpen);
    if (runtime.searchOpen) q('#ad-search-input').focus();
    else {
      q('#ad-search-input').value = '';
      renderList();
    }
  });
  q('#ad-search-input').addEventListener('input', renderList);
  q('#ad-btn-search-clear').addEventListener('click', () => {
    q('#ad-search-input').value = '';
    renderList();
    q('#ad-search-input').focus();
  });

  q('#ad-chk-only-on').addEventListener('change', renderList);
  q('#ad-chk-pin-on').addEventListener('change', (e) => {
    const store = getStore();
    store.pinEnabledOnTop = Boolean(e.target.checked);
    saveSettings();
    renderList();
  });

  modal.querySelectorAll('.ad-seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const store = getStore();
      store.viewMode = btn.dataset.view === 'all' ? 'all' : 'group';
      saveSettings();
      renderListView();
    });
  });

  q('#ad-btn-group-more').addEventListener('click', (e) => {
    e.stopPropagation();
    runtime.groupMenuOpen = !runtime.groupMenuOpen;
    q('#ad-group-popover').hidden = !runtime.groupMenuOpen;
  });

  modal.querySelectorAll('[data-group-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      runtime.groupMenuOpen = false;
      q('#ad-group-popover').hidden = true;
      const act = btn.dataset.groupAct;
      const store = getStore();
      const curGroup = store.groups.find(g => g.id === store.activeGroupId);
      if (!curGroup) return;
      if (act === 'enable-all') {
        const n = setGroupEnabled(store, curGroup.id, true);
        saveSettings();
        notifyToast(`已开启「${curGroup.name}」共 ${n} 条变更`);
        renderListView();
      } else if (act === 'disable-all') {
        const n = setGroupEnabled(store, curGroup.id, false);
        saveSettings();
        notifyToast(`已关闭「${curGroup.name}」共 ${n} 条变更`);
        renderListView();
      } else if (act === 'rename') {
        openGroupDialog({ mode: 'rename', group: curGroup });
      } else if (act === 'delete') {
        const count = store.items.filter(i => i.groupId === curGroup.id).length;
        openConfirmDialog(
          `删除分组「${curGroup.name}」？`,
          `该组内的 ${count} 条指令不会被删除，将自动移入「未分组」。`,
          () => {
            const res = deleteGroup(store, curGroup.id);
            if (!res.ok) return notifyToast(res.error, 'warning');
            saveSettings();
            notifyToast(`已删组，${res.moved} 条指令已移入「未分组」`);
            renderListView();
          }
        );
      }
    });
  });

  // 大编辑页
  q('#ad-ed-back').addEventListener('click', closeEditor);
  q('#ad-ed-cancel').addEventListener('click', closeEditor);
  q('#ad-ed-save-top').addEventListener('click', saveEditor);
  q('#ad-ed-save').addEventListener('click', saveEditor);
  q('#ad-ed-text').addEventListener('input', () => {
    q('#ad-ed-count').textContent = `${q('#ad-ed-text').value.length} 字`;
  });
  q('#ad-ed-new-group').addEventListener('click', () => {
    openGroupDialog({
      mode: 'create',
      onDone: (group) => populateEditorGroupSelect(group.id),
    });
  });
  modal.querySelectorAll('.ad-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      runtime.editorDraftMode = btn.dataset.mode;
      if (runtime.editorDraftMode === 'char' && !runtime.editorDraftBound.length) {
        const ctx = currentCharCtx();
        if (ctx.stableKey) runtime.editorDraftBound = [ctx.stableKey];
      }
      renderEditorModeUI();
    });
  });
  q('#ad-ed-toggle-bind').addEventListener('click', () => {
    const ctx = currentCharCtx();
    if (!ctx.keys.length) return notifyToast('未检测到当前角色，无法绑定', 'warning');
    const draft = { boundChars: [...runtime.editorDraftBound] };
    toggleItemCharBinding(draft, ctx);
    runtime.editorDraftBound = draft.boundChars;
    renderEditorModeUI();
  });
  q('#ad-ed-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(q('#ad-ed-text').value);
      notifyToast('已复制正文');
    } catch {
      notifyToast('当前环境不支持自动复制，请手动全选', 'warning');
    }
  });
  q('#ad-ed-clear').addEventListener('click', () => {
    q('#ad-ed-text').value = '';
    q('#ad-ed-count').textContent = '0 字';
    q('#ad-ed-text').focus();
  });
  q('#ad-ed-delete').addEventListener('click', () => {
    const store = getStore();
    const target = store.items.find(i => i.id === runtime.editingId);
    if (!target) return;
    openConfirmDialog(
      '删除这条指令？',
      `确认删除「${displayTitle(target)}」？`,
      () => {
        store.items = store.items.filter(i => i.id !== target.id);
        saveSettings();
        notifyToast('已删除指令');
        closeEditor();
      }
    );
  });

  // 通用关闭弹层按钮
  modal.querySelectorAll('[data-close-sheet]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sheet = q(`#${btn.dataset.closeSheet}`);
      if (sheet) sheet.hidden = true;
    });
  });

  // 预览复制
  q('#ad-preview-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(q('#ad-preview-out').textContent);
      notifyToast('已复制预览文本');
    } catch {
      notifyToast('当前环境不支持自动复制', 'warning');
    }
  });

  // 移组弹层
  q('#ad-move-new-group').addEventListener('click', () => {
    openGroupDialog({
      mode: 'create',
      onDone: (group) => {
        const store = getStore();
        const res = moveItemToGroup(store, runtime.movingItemId, group.id);
        if (res.ok) {
          saveSettings();
          notifyToast(`已移入新建分组「${group.name}」`);
          q('#ad-sheet-move').hidden = true;
          renderListView();
        }
      },
    });
  });

  // 分组弹窗确认
  q('#ad-group-dlg-ok').addEventListener('click', () => {
    const val = q('#ad-group-dlg-input').value;
    if (runtime.groupDialogCb && runtime.groupDialogCb(val)) {
      q('#ad-sheet-group').hidden = true;
      runtime.groupDialogCb = null;
    }
  });
  q('#ad-group-dlg-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') q('#ad-group-dlg-ok').click();
  });

  // 确认弹窗
  q('#ad-confirm-ok').addEventListener('click', () => {
    const cb = runtime.confirmCb;
    runtime.confirmCb = null;
    q('#ad-sheet-confirm').hidden = true;
    if (cb) cb();
  });

  // 设置/更新/备份
  q('#ad-chk-auto-update').addEventListener('change', (e) => {
    const store = getStore();
    store.autoCheckUpdate = Boolean(e.target.checked);
    saveSettings();
  });
  q('#ad-btn-check-update').addEventListener('click', () => { void performUpdateCheck({ manual: true }); });
  q('#ad-btn-do-update').addEventListener('click', () => { void performSelfUpdate(); });
  q('#ad-btn-banner-update').addEventListener('click', () => { void performSelfUpdate(); });

  q('#ad-btn-import-legacy').addEventListener('click', () => {
    const ctx = getContext();
    const legacyRaw = ctx?.extensionSettings?.[LEGACY_STORE_KEY];
    if (!legacyRaw) {
      notifyToast('未检测到旧版自动指令数据区', 'warning');
      return;
    }
    const store = getStore();
    const res = importLegacyIntoStore(store, legacyRaw, { merge: true });
    saveSettings();
    renderSettingsStatus();
    renderListView();
    notifyToast(`核对完成：新增补导 ${res.imported} 条，跳过重复 ${res.skipped} 条（旧数据未改动）`, 'success');
  });

  q('#ad-btn-export-json').addEventListener('click', () => {
    const payload = exportBackup(getStore());
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `auto-directive-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    notifyToast('已导出 JSON 备份', 'success');
  });

  q('#ad-btn-import-json').addEventListener('click', () => {
    q('#ad-file-import').value = '';
    q('#ad-file-import').click();
  });
  q('#ad-file-import').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const store = getStore();
      const res = importBackup(store, parsed, { replace: false });
      saveSettings();
      renderListView();
      notifyToast(`导入完成：新增 ${res.imported} 条指令、${res.groupsAdded} 个分组，跳过重复 ${res.skipped} 条`, 'success');
    } catch (err) {
      notifyToast(`导入失败：${err?.message || err}`, 'error');
    }
  });
}

function paintUpdateUI() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  const u = runtime.update;
  const dot = modal.querySelector('#ad-update-dot');
  const banner = modal.querySelector('#ad-update-banner');
  const bannerText = modal.querySelector('#ad-update-banner-text');
  const status = modal.querySelector('#ad-update-status');
  const doBtn = modal.querySelector('#ad-btn-do-update');
  const bannerBtn = modal.querySelector('#ad-btn-banner-update');

  if (dot) dot.hidden = !u.available;
  if (banner) banner.hidden = !u.available;
  if (bannerText) {
    bannerText.textContent = u.updating
      ? '正在拉取新版本，请稍候...'
      : `发现新版本 v${u.latestVersion}（当前 v${VERSION}）`;
  }
  if (doBtn) {
    doBtn.hidden = !u.available;
    doBtn.disabled = u.updating;
    doBtn.textContent = u.updating ? '更新中...' : `一键更新 v${u.latestVersion}`;
  }
  if (bannerBtn) {
    bannerBtn.disabled = u.updating;
    bannerBtn.textContent = u.updating ? '更新中...' : '一键更新';
  }
  if (status) {
    if (u.updating) status.textContent = '正在调用酒馆接口拉取最新代码...';
    else if (u.checking) status.textContent = '正在检查远端版本...';
    else if (u.error) status.textContent = `检查失败：${u.error}`;
    else if (u.available) status.textContent = `发现新版本 v${u.latestVersion}（来源：${u.source}），点击一键更新即可拉取。`;
    else if (u.checked) status.textContent = `已是最新版本 v${VERSION}（远端 v${u.latestVersion || VERSION}）。`;
    else status.textContent = `追踪 ${UPDATE_REPO} (${UPDATE_BRANCH})`;
  }
}

async function performUpdateCheck({ manual = false } = {}) {
  if (runtime.update.checking || runtime.update.updating) return null;
  runtime.update.checking = true;
  runtime.update.error = '';
  paintUpdateUI();
  try {
    const result = await checkForUpdate({ currentVersion: VERSION });
    runtime.update.checked = true;
    runtime.update.available = result.available;
    runtime.update.latestVersion = result.latestVersion;
    runtime.update.source = result.source;
    if (manual) {
      notifyToast(
        result.available
          ? `发现新版本 v${result.latestVersion}，可在顶部或设置里点一键更新`
          : `当前已是最新版本 v${VERSION}`,
        result.available ? 'info' : 'success'
      );
    } else if (result.available) {
      notifyToast(`自动指令发现新版本 v${result.latestVersion}`, 'info');
    }
    return result;
  } catch (err) {
    runtime.update.error = String(err?.message || err);
    if (manual) notifyToast(`检查更新失败：${runtime.update.error}`, 'warning');
    return null;
  } finally {
    runtime.update.checking = false;
    paintUpdateUI();
  }
}

async function performSelfUpdate() {
  if (runtime.update.updating) return;
  runtime.update.updating = true;
  paintUpdateUI();
  try {
    const folder = detectInstalledFolder(import.meta.url, 'auto-directive');
    const res = await runSelfUpdate({ folderName: folder });
    if (res.isUpToDate) {
      runtime.update.available = false;
      notifyToast('本地代码已是最新，无需更新', 'success');
      return;
    }
    runtime.update.available = false;
    notifyToast(`已更新至最新代码${res.shortCommitHash ? `（${res.shortCommitHash}）` : ''}，正在刷新页面...`, 'success');
    setTimeout(() => {
      try { globalThis.location?.reload?.(); } catch { /* ignore */ }
    }, 900);
  } catch (err) {
    notifyToast(String(err?.message || err), 'error');
  } finally {
    runtime.update.updating = false;
    paintUpdateUI();
  }
}

function renderSettingsStatus() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  const store = getStore();
  modal.querySelector('#ad-chk-auto-update').checked = store.autoCheckUpdate !== false;
  const legacyRaw = getContext()?.extensionSettings?.[LEGACY_STORE_KEY];
  const info = extractLegacyData(legacyRaw);
  const statusEl = modal.querySelector('#ad-legacy-status');
  if (statusEl) {
    statusEl.textContent = info.exists
      ? `检测到旧版数据区（共 ${info.items.length} 条指令，旧数据原封未动）。`
      : '未检测到旧版 auto_instruction_appender 数据区。';
  }
  paintUpdateUI();
}

function renderListView() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  try {
    const store = getStore();
    const charCtx = currentCharCtx();

    const activeCount = store.items.filter(i => isItemActiveForChar(i, charCtx) && String(i.text).trim()).length;
    const livePill = modal.querySelector('#ad-btn-live');
    livePill.textContent = `生效 ${activeCount} 条`;
    livePill.classList.toggle('is-zero', activeCount === 0);

    modal.querySelector('#ad-chk-stealth').checked = store.stealthMode;

    modal.querySelectorAll('.ad-seg-btn').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.view === store.viewMode);
    });
    const isAll = store.viewMode === 'all';
    modal.querySelector('#ad-wrap-pin-on').hidden = !isAll;
    modal.querySelector('#ad-chk-pin-on').checked = store.pinEnabledOnTop;
    modal.querySelector('#ad-group-bar').hidden = isAll;

    if (!isAll) {
      renderGroupStrip(modal, store);
    }
    renderList(modal, store, charCtx);
    paintUpdateUI();
  } catch (err) {
    console.error('[自动指令] 渲染列表失败', err);
    notifyToast(`渲染失败：${err?.message || err}`, 'error');
  }
}

function renderGroupStrip(modal, store) {
  if (!store.groups.some(g => g.id === store.activeGroupId)) {
    store.activeGroupId = store.groups[0]?.id || UNGROUPED_ID;
  }
  const strip = modal.querySelector('#ad-group-strip');
  strip.innerHTML = '';

  for (const g of store.groups) {
    const total = store.items.filter(i => i.groupId === g.id).length;
    const onCount = store.items.filter(i => i.groupId === g.id && i.enabled).length;
    const tab = el('button', {
      type: 'button',
      className: `ad-group-tab${g.id === store.activeGroupId ? ' is-active' : ''}`,
      onClick: () => {
        store.activeGroupId = g.id;
        saveSettings();
        renderListView();
      },
    }, [
      el('span', { textContent: g.name }),
      el('span', { className: 'ad-group-count', textContent: `${onCount}/${total}` }),
    ]);
    strip.appendChild(tab);
  }

  strip.appendChild(el('button', {
    type: 'button',
    className: 'ad-group-tab ad-group-add',
    textContent: '＋ 新组',
    onClick: () => openGroupDialog({ mode: 'create' }),
  }));

  const cur = store.groups.find(g => g.id === store.activeGroupId);
  const locked = !cur || cur.locked || cur.id === UNGROUPED_ID;
  modal.querySelector('#ad-act-rename').hidden = locked;
  modal.querySelector('#ad-act-delete').hidden = locked;
}

function renderList(modalArg, storeArg, charCtxArg) {
  const modal = modalArg instanceof Element ? modalArg : document.getElementById(MODAL_ID);
  if (!modal) return;
  const store = storeArg || getStore();
  const charCtx = charCtxArg || currentCharCtx();

  const listEl = modal.querySelector('#ad-list');
  listEl.innerHTML = '';

  const kw = String(modal.querySelector('#ad-search-input')?.value || '').trim().toLowerCase();
  const onlyOn = Boolean(modal.querySelector('#ad-chk-only-on')?.checked);

  let items = store.items.filter(item => {
    if (store.viewMode === 'group' && item.groupId !== store.activeGroupId) return false;
    if (onlyOn && !item.enabled) return false;
    if (kw) {
      const hay = `${item.title || ''} ${item.text || ''} ${groupNameById(store, item.groupId)}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  if (store.viewMode === 'all' && store.pinEnabledOnTop) {
    items = [...items].sort((a, b) => Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)));
  }

  if (!items.length) {
    listEl.appendChild(el('div', {
      className: 'ad-empty',
      textContent: kw || onlyOn
        ? '没有符合筛选条件的指令，试试清空搜索或取消「只看已开」。'
        : '这个分组还没有指令，点下方「＋ 新建指令」就能添加。',
    }));
    return;
  }

  for (const item of items) {
    const mode = modeOf(item);
    const boundHere = isItemBoundToChar(item, charCtx);
    const activeNow = isItemActiveForChar(item, charCtx);

    const chk = el('input', {
      type: 'checkbox',
      checked: item.enabled,
      onChange: () => {
        item.enabled = chk.checked;
        saveSettings();
        renderListView();
      },
    });

    const modeLabel = mode === 'global'
      ? '⭐ 全局'
      : mode === 'char'
        ? (boundHere ? '🔗 当前角色' : `🔗 绑 ${item.boundChars.length} 角色`)
        : '⏱ 临时';

    const metaChildren = [
      el('span', { className: activeNow ? 'ad-meta-on' : '', textContent: modeLabel }),
    ];
    if (store.viewMode === 'all') {
      metaChildren.unshift(el('span', { className: 'ad-meta-pill', textContent: groupNameById(store, item.groupId) }));
    }

    const hasCustomTitle = Boolean(String(item.title ?? '').trim());
    const bodyChildren = hasCustomTitle
      ? [
          el('div', { className: 'ad-card-title', textContent: String(item.title).trim() }),
          el('div', { className: 'ad-card-summary', textContent: item.text }),
          el('div', { className: 'ad-card-meta' }, metaChildren),
        ]
      : [
          el('div', { className: 'ad-card-summary is-primary', textContent: item.text }),
          el('div', { className: 'ad-card-meta' }, metaChildren),
        ];

    const body = el('div', {
      className: 'ad-card-body',
      title: '点击打开大编辑页',
      onClick: () => openEditor(item.id),
    }, bodyChildren);

    const starBtn = el('button', {
      type: 'button',
      className: `ad-mini-icon${item.isDefault ? ' is-on-star' : ''}`,
      title: item.isDefault ? '取消全局固定' : '设为全局固定',
      textContent: item.isDefault ? '★' : '☆',
      onClick: (e) => {
        e.stopPropagation();
        item.isDefault = !item.isDefault;
        saveSettings();
        notifyToast(item.isDefault ? '已设为全局固定' : '已取消全局固定');
        renderListView();
      },
    });

    const linkBtn = el('button', {
      type: 'button',
      className: `ad-mini-icon${boundHere ? ' is-on-link' : ''}`,
      title: boundHere ? `解绑「${charCtx.name}」` : `绑定到「${charCtx.name}」`,
      textContent: '🔗',
      onClick: (e) => {
        e.stopPropagation();
        if (!charCtx.keys.length) return notifyToast('未检测到当前角色，无法绑定', 'warning');
        const bound = toggleItemCharBinding(item, charCtx);
        saveSettings();
        notifyToast(bound ? `已绑定「${charCtx.name}」并开启` : `已解绑「${charCtx.name}」`);
        renderListView();
      },
    });

    const moveBtn = el('button', {
      type: 'button',
      className: 'ad-soft-btn',
      textContent: '移组',
      onClick: (e) => {
        e.stopPropagation();
        openMoveSheet(item);
      },
    });

    const editBtn = el('button', {
      type: 'button',
      className: 'ad-soft-btn',
      textContent: '编辑',
      onClick: (e) => {
        e.stopPropagation();
        openEditor(item.id);
      },
    });

    const card = el('article', {
      className: `ad-card${activeNow ? ' is-active-now' : ''}${!item.enabled ? ' is-off' : ''}`,
    }, [
      el('label', { className: 'ad-card-check', title: item.enabled ? '点击关闭' : '点击开启' }, [chk]),
      body,
      el('div', { className: 'ad-card-actions' }, [
        el('div', { className: 'ad-quick-row' }, [starBtn, linkBtn]),
        el('div', { className: 'ad-card-btn-row' }, [moveBtn, editBtn]),
      ]),
    ]);

    listEl.appendChild(card);
  }
}

function populateEditorGroupSelect(selectedId) {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  const store = getStore();
  const sel = modal.querySelector('#ad-ed-group');
  sel.innerHTML = '';
  for (const g of store.groups) {
    sel.appendChild(el('option', { value: g.id, textContent: g.name }));
  }
  sel.value = store.groups.some(g => g.id === selectedId) ? selectedId : UNGROUPED_ID;
}

function renderEditorModeUI() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  const charCtx = currentCharCtx();

  modal.querySelectorAll('.ad-mode-btn').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.mode === runtime.editorDraftMode);
  });

  const bindBox = modal.querySelector('#ad-ed-bind-box');
  const desc = modal.querySelector('#ad-ed-mode-desc');

  if (runtime.editorDraftMode === 'global') {
    bindBox.hidden = true;
    desc.textContent = '全局固定：切换角色不会自动关掉它，完全由你手动勾选开/关。';
  } else if (runtime.editorDraftMode === 'char') {
    bindBox.hidden = false;
    desc.textContent = '绑定角色：切到绑定角色自动开启，切到其他角色自动关闭（兼容旧版绑定）。';
    const chips = modal.querySelector('#ad-ed-bind-chips');
    chips.innerHTML = '';
    if (!runtime.editorDraftBound.length) {
      chips.textContent = '暂未绑定角色，点击下方按钮绑定当前角色。';
    } else {
      for (const k of runtime.editorDraftBound) {
        const label = k.startsWith('avatar:') ? k.slice(7) : (k.startsWith('group:') ? `群聊 ${k.slice(6)}` : k);
        const x = el('button', {
          type: 'button',
          textContent: '×',
          title: '移除此绑定',
          onClick: () => {
            runtime.editorDraftBound = runtime.editorDraftBound.filter(v => v !== k);
            renderEditorModeUI();
          },
        });
        chips.appendChild(el('span', { className: 'ad-bind-chip' }, [document.createTextNode(label), x]));
      }
    }
    const boundHere = isItemBoundToChar({ boundChars: runtime.editorDraftBound }, charCtx);
    modal.querySelector('#ad-ed-toggle-bind').textContent = charCtx.keys.length
      ? (boundHere ? `解绑当前角色（${charCtx.name}）` : `一键绑定当前角色（${charCtx.name}）`)
      : '未检测到当前角色';
  } else {
    bindBox.hidden = true;
    desc.textContent = '临时生效：只在当前会话使用，切换角色时自动取消勾选关闭。';
  }
}

function openEditor(id = null) {
  const modal = ensureModalMounted();
  if (!modal) return;
  const store = getStore();
  runtime.editingId = id;
  const isNew = !id;
  const existing = isNew ? null : store.items.find(i => i.id === id);

  modal.querySelector('#ad-ed-heading').textContent = isNew ? '新建指令' : '编辑指令';
  modal.querySelector('#ad-ed-delete').hidden = isNew;
  modal.querySelector('#ad-ed-save').textContent = isNew ? '创建指令' : '保存修改';
  modal.querySelector('#ad-ed-title').value = existing ? (existing.title || '') : '';
  modal.querySelector('#ad-ed-text').value = existing ? existing.text : '';
  modal.querySelector('#ad-ed-count').textContent = `${modal.querySelector('#ad-ed-text').value.length} 字`;
  modal.querySelector('#ad-ed-enabled').checked = existing ? existing.enabled : true;

  const defaultGroupId = existing
    ? existing.groupId
    : (store.viewMode === 'group' ? store.activeGroupId : UNGROUPED_ID);
  populateEditorGroupSelect(defaultGroupId);

  runtime.editorDraftMode = existing ? modeOf(existing) : 'global';
  runtime.editorDraftBound = existing ? [...existing.boundChars] : [];
  renderEditorModeUI();

  modal.querySelector('#ad-view-list').hidden = true;
  modal.querySelector('#ad-view-editor').hidden = false;
  setTimeout(() => modal.querySelector('#ad-ed-text')?.focus(), 40);
}

function closeEditor() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  modal.querySelector('#ad-view-editor').hidden = true;
  modal.querySelector('#ad-view-list').hidden = false;
  runtime.editingId = null;
  renderListView();
}

function saveEditor() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal) return;
  const text = modal.querySelector('#ad-ed-text').value.trim();
  if (!text) {
    notifyToast('指令正文不能为空', 'warning');
    modal.querySelector('#ad-ed-text').focus();
    return;
  }
  const store = getStore();
  const title = modal.querySelector('#ad-ed-title').value.trim();
  const groupId = modal.querySelector('#ad-ed-group').value || UNGROUPED_ID;
  const enabled = Boolean(modal.querySelector('#ad-ed-enabled').checked);
  const isDefault = runtime.editorDraftMode === 'global';
  const boundChars = runtime.editorDraftMode === 'char' ? [...runtime.editorDraftBound] : [];

  if (runtime.editingId) {
    const target = store.items.find(i => i.id === runtime.editingId);
    if (target) {
      Object.assign(target, { title, text, groupId, enabled, isDefault, boundChars });
    }
    notifyToast('已保存修改', 'success');
  } else {
    store.items.push({
      id: `ad_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title, text, groupId, enabled, isDefault, boundChars,
    });
    if (store.viewMode === 'group') store.activeGroupId = groupId;
    notifyToast(`已添加到「${groupNameById(store, groupId)}」`, 'success');
  }
  saveSettings();
  closeEditor();
}

function openMoveSheet(item) {
  const modal = ensureModalMounted();
  if (!modal) return;
  const store = getStore();
  runtime.movingItemId = item.id;
  modal.querySelector('#ad-move-title').textContent = `移动：${displayTitle(item)}`;
  const list = modal.querySelector('#ad-move-list');
  list.innerHTML = '';

  for (const g of store.groups) {
    const isCur = item.groupId === g.id;
    list.appendChild(el('button', {
      type: 'button',
      className: `ad-move-item${isCur ? ' is-current' : ''}`,
      onClick: () => {
        const res = moveItemToGroup(store, item.id, g.id);
        if (!res.ok) return notifyToast(res.error, 'warning');
        saveSettings();
        modal.querySelector('#ad-sheet-move').hidden = true;
        if (res.changed) notifyToast(`已移入「${g.name}」`, 'success');
        renderListView();
      },
    }, [
      el('span', { textContent: g.name }),
      el('span', { textContent: isCur ? '当前所在' : '移入 →', style: 'font-size:11.5px;opacity:0.75;' }),
    ]));
  }
  modal.querySelector('#ad-sheet-move').hidden = false;
}

function formatTime(ts) {
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function openPreviewSheet() {
  const modal = ensureModalMounted();
  if (!modal) return;
  const store = getStore();
  const charCtx = currentCharCtx();
  const active = store.items.filter(i => isItemActiveForChar(i, charCtx) && String(i.text).trim());
  const text = getActiveInstructionText(store, charCtx);
  const suffix = text ? buildAppendedSuffix(text, store.stealthMode) : '';
  const metaEl = modal.querySelector('#ad-preview-meta');
  const lines = [
    `当前角色：${charCtx.name} · 生效 ${active.length} 条 · 模式：${store.stealthMode ? '真·隐身拦截注入（气泡不显示）' : '可见引用块'}`,
  ];
  if (runtime.lastInject) {
    lines.push(`最近一次隐身注入：${formatTime(runtime.lastInject.at)} · 已注入 ${runtime.lastInject.count} 条（${runtime.lastInject.type}）`);
  } else if (store.stealthMode) {
    lines.push('本次刷新后尚未触发发送；发送或重生成后可在此查看注入回执，也可在消息菜单「查看提示词」核对。');
  }
  metaEl.style.whiteSpace = 'pre-line';
  metaEl.textContent = lines.join('\n');
  modal.querySelector('#ad-preview-out').textContent = suffix
    ? `你的正常消息正文...${suffix}`
    : '（当前没有任何生效指令，发送消息时不会附加任何内容。）';
  modal.querySelector('#ad-sheet-preview').hidden = false;
}

function openSettingsSheet() {
  const modal = ensureModalMounted();
  if (!modal) return;
  renderSettingsStatus();
  modal.querySelector('#ad-sheet-settings').hidden = false;
}

function openGroupDialog({ mode = 'create', group = null, onDone = null } = {}) {
  const modal = ensureModalMounted();
  if (!modal) return;
  modal.querySelector('#ad-group-dlg-title').textContent = mode === 'rename' ? '重命名分组' : '新建分组';
  const input = modal.querySelector('#ad-group-dlg-input');
  input.value = group ? group.name : '';
  runtime.groupDialogCb = (name) => {
    const store = getStore();
    if (mode === 'rename' && group) {
      const res = renameGroup(store, group.id, name);
      if (!res.ok) { notifyToast(res.error, 'warning'); return false; }
      saveSettings();
      notifyToast(`已改名为「${res.group.name}」`, 'success');
      renderListView();
      if (onDone) onDone(res.group);
      return true;
    }
    const res = createGroup(store, name);
    if (!res.ok) { notifyToast(res.error, 'warning'); return false; }
    if (!onDone) store.activeGroupId = res.group.id;
    saveSettings();
    notifyToast(`已新建分组「${res.group.name}」`, 'success');
    renderListView();
    if (onDone) onDone(res.group);
    return true;
  };
  modal.querySelector('#ad-sheet-group').hidden = false;
  setTimeout(() => input.focus(), 40);
}

function openConfirmDialog(title, bodyText, onOk) {
  const modal = ensureModalMounted();
  if (!modal) return;
  modal.querySelector('#ad-confirm-title').textContent = title;
  modal.querySelector('#ad-confirm-body').textContent = bodyText;
  runtime.confirmCb = onOk;
  modal.querySelector('#ad-sheet-confirm').hidden = false;
}

function openModal() {
  try {
    const modal = ensureModalMounted();
    const overlay = document.getElementById(OVERLAY_ID);
    if (!modal || !overlay) return;
    getStore();
    modal.querySelector('#ad-view-editor').hidden = true;
    modal.querySelector('#ad-view-list').hidden = false;
    overlay.hidden = false;
    modal.hidden = false;
    syncModalViewport();
    renderListView();
  } catch (err) {
    console.error('[自动指令] 打开面板失败', err);
    notifyToast(`打开面板失败：${err?.message || err}`, 'error');
  }
}

function closeModal() {
  const overlay = document.getElementById(OVERLAY_ID);
  const modal = document.getElementById(MODAL_ID);
  if (overlay) overlay.hidden = true;
  if (modal) modal.hidden = true;
}

/** 魔棒菜单按钮存活自检与重建（搭配文档级事件委托，绝不因重画/克隆失效）。 */
function ensureWandButton() {
  const menu = document.getElementById('extensionsMenu');
  if (!menu) return false;
  const found = document.querySelectorAll(`#${WAND_BTN_ID}`);
  if (found.length === 1 && found[0][WAND_LIVE_FLAG] && menu.contains(found[0])) return true;
  found.forEach(node => node.remove?.());
  const btn = document.createElement('div');
  btn.id = WAND_BTN_ID;
  btn.className = 'list-group-item flex-container flexGap5 interactable';
  btn.tabIndex = 0;
  btn.title = '打开自动指令';
  btn.innerHTML = '<i class="fa-solid fa-terminal"></i><span>自动指令</span>';
  btn[WAND_LIVE_FLAG] = true;
  const anchor = document.getElementById('st_ext_manage_button');
  if (anchor && anchor.parentNode === menu) menu.insertBefore(btn, anchor);
  else menu.appendChild(btn);
  return true;
}

function scrubChatHistory() {
  const ctx = getContext();
  if (!Array.isArray(ctx?.chat)) return false;
  const changedIndices = [];
  for (let i = 0; i < ctx.chat.length; i++) {
    const msg = ctx.chat[i];
    if (!msg || msg.is_user !== true || typeof msg.mes !== 'string') continue;
    const next = scrubInstructionBlocks(msg.mes);
    if (next !== msg.mes) {
      msg.mes = next;
      changedIndices.push(i);
    }
  }
  if (changedIndices.length > 0) {
    ctx.saveChatDebounced?.();
    globalThis.window?.saveChatDebounced?.();
    document.querySelectorAll('#chat .aia-stealth-cmd, #chat .aia-visible-cmd, #chat aia-cmd').forEach(n => n.remove?.());
    for (const idx of changedIndices) {
      try {
        ctx.updateMessageBlock?.(idx, ctx.chat[idx]);
      } catch { /* ignore */ }
    }
    return true;
  }
  return false;
}

/**
 * SillyTavern 官方 generate_interceptor 入口（manifest.json 注册）。
 * 隐身模式下仅改发给 AI 的临时 chat 副本，聊天记录与气泡完全保持干净。
 */
async function autoDirectiveInterceptor(chat, contextSize, abort, type) {
  try {
    if (runtime.disabled || !isContextReady()) return;
    if (type === 'quiet' || type === 'impersonate') return;
    const store = getStore();
    if (!store.stealthMode) return;
    const charCtx = currentCharCtx();
    const activeItems = store.items.filter(i => isItemActiveForChar(i, charCtx) && String(i.text).trim());
    const activeText = getActiveInstructionText(store, charCtx);
    const res = applyStealthToPromptChat(chat, activeText);
    if (res.injected) {
      runtime.lastInject = {
        at: Date.now(),
        count: activeItems.length,
        type: String(type || 'normal'),
        targetIndex: res.targetIndex,
      };
    }
  } catch (err) {
    console.error('[自动指令] 隐身拦截器异常', err);
  }
}

function appendInstructionsToInput() {
  const now = Date.now();
  if (now - runtime.lastAppendAt < 100) return false;
  const input = document.getElementById('send_textarea');
  if (!input) return false;
  const raw = String(input.value ?? '');
  if (!raw.trimEnd()) return false;

  const store = getStore();
  if (store.stealthMode) {
    // 真·隐身模式：绝不往输入框或消息正文塞注释，交由 autoDirectiveInterceptor 在发给 AI 前注入
    const cleanedInput = scrubInstructionBlocks(raw);
    if (cleanedInput !== raw) {
      input.value = cleanedInput;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    scrubChatHistory();
    runtime.lastAppendAt = now;
    return false;
  }

  const activeText = getActiveInstructionText(store, currentCharCtx());
  if (!activeText) return false;

  const cleanUserText = scrubInstructionBlocks(raw).trimEnd();
  if (!cleanUserText) return false;

  scrubChatHistory();

  const suffix = buildAppendedSuffix(activeText, false);
  if (!suffix) return false;

  input.value = `${cleanUserText}${suffix}`;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  runtime.lastAppendAt = now;
  return true;
}

function syncCharacterChange() {
  const ctx = currentCharCtx();
  const sig = ctx.keys.join('|');
  if (sig === runtime.lastCharacterKey) return;
  runtime.lastCharacterKey = sig;
  const store = getStore();
  if (syncItemsForCharacterSwitch(store.items, ctx)) {
    saveSettings();
  }
  if (isModalVisible()) renderListView();
}

function onDocumentClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(`#${WAND_BTN_ID}`)) {
    event.preventDefault();
    openModal();
    return;
  }
  if (target.closest('#send_but')) {
    appendInstructionsToInput();
  }
}

function onDocumentKeydown(event) {
  if (event.key === 'Escape' && isModalVisible()) {
    closeModal();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    const target = event.target;
    if (target instanceof HTMLElement && target.id === 'send_textarea') {
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry/i.test(navigator.userAgent || '') || globalThis.window.innerWidth <= 800;
      if (!isMobile) appendInstructionsToInput();
    }
  }
}

function onViewportResize() {
  if (isModalVisible()) syncModalViewport();
}

function bindGlobalListeners() {
  if (runtime.listenersBound) return;
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
  globalThis.window?.addEventListener?.('resize', onViewportResize);
  globalThis.window?.visualViewport?.addEventListener?.('resize', onViewportResize);
  runtime.listenersBound = true;
}

function bindHostEvents() {
  if (runtime.chatChangedBound) return;
  const ctx = getContext();
  const es = ctx?.eventSource || globalThis.window?.eventSource;
  const et = ctx?.eventTypes || ctx?.event_types || globalThis.window?.event_types || {};
  const chatChangedName = et.CHAT_CHANGED || 'chat_id_changed';
  if (es?.on) {
    const handler = () => syncCharacterChange();
    es.on(chatChangedName, handler);
    runtime.boundEvents.push({ es, name: chatChangedName, handler });
    runtime.chatChangedBound = true;
  }
}

function exposeDiagnostics() {
  if (!globalThis.window) return;
  globalThis.window.__autoDirective = {
    version: () => VERSION,
    coreVersion: () => CORE_VERSION,
    open: openModal,
    close: closeModal,
    checkUpdate: () => performUpdateCheck({ manual: true }),
    state: () => {
      const store = getStore();
      const charCtx = currentCharCtx();
      return {
        version: VERSION,
        groups: store.groups.length,
        items: store.items.length,
        activeCount: store.items.filter(i => isItemActiveForChar(i, charCtx) && String(i.text).trim()).length,
        stealthMode: store.stealthMode,
        interceptorReady: typeof globalThis[INTERCEPTOR_NAME] === 'function',
        lastInject: runtime.lastInject ? { ...runtime.lastInject } : null,
        char: charCtx,
        update: { ...runtime.update },
      };
    },
  };
}

function initExtension() {
  if (runtime.disabled || runtime.initialized || !isContextReady()) return;
  globalThis[INTERCEPTOR_NAME] = autoDirectiveInterceptor;
  const store = getStore();
  runtime.lastCharacterKey = currentCharCtx().keys.join('|');
  bindGlobalListeners();
  bindHostEvents();
  ensureWandButton();
  exposeDiagnostics();

  if (!runtime.mountTimer) {
    runtime.mountTimer = setInterval(() => {
      if (runtime.disabled) return;
      ensureWandButton();
    }, 600);
  }
  if (!runtime.charTimer) {
    runtime.charTimer = setInterval(() => {
      if (runtime.disabled) return;
      syncCharacterChange();
    }, 1000);
  }
  if (!runtime.update.autoChecked && store.autoCheckUpdate !== false) {
    runtime.update.autoChecked = true;
    runtime.autoCheckTimer = setTimeout(() => {
      if (!runtime.disabled) void performUpdateCheck({ manual: false });
    }, 2500);
  }

  runtime.initialized = true;
}

/** manifest.json hooks.disable / hooks.delete 清理入口 */
export function onAutoDirectiveDisable() {
  runtime.disabled = true;
  runtime.initialized = false;
  if (runtime.initTimer) { clearInterval(runtime.initTimer); runtime.initTimer = null; }
  if (runtime.mountTimer) { clearInterval(runtime.mountTimer); runtime.mountTimer = null; }
  if (runtime.charTimer) { clearInterval(runtime.charTimer); runtime.charTimer = null; }
  if (runtime.autoCheckTimer) { clearTimeout(runtime.autoCheckTimer); runtime.autoCheckTimer = null; }
  if (runtime.toastTimer) { clearTimeout(runtime.toastTimer); runtime.toastTimer = null; }
  if (runtime.listenersBound) {
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', onDocumentKeydown, true);
    globalThis.window?.removeEventListener?.('resize', onViewportResize);
    globalThis.window?.visualViewport?.removeEventListener?.('resize', onViewportResize);
    runtime.listenersBound = false;
  }
  for (const { es, name, handler } of runtime.boundEvents.splice(0)) {
    try { es?.removeListener?.(name, handler); es?.off?.(name, handler); } catch { /* ignore */ }
  }
  runtime.chatChangedBound = false;
  document.getElementById(WAND_BTN_ID)?.remove?.();
  document.getElementById(OVERLAY_ID)?.remove?.();
  document.getElementById(MODAL_ID)?.remove?.();
  runtime.lastInject = null;
  try { delete globalThis[INTERCEPTOR_NAME]; } catch { /* ignore */ }
  try { delete globalThis.window?.__autoDirective; } catch { /* ignore */ }
}

globalThis[INTERCEPTOR_NAME] = autoDirectiveInterceptor;

if (globalThis.window?.eventSource && globalThis.window?.event_types?.APP_READY) {
  globalThis.window.eventSource.on(globalThis.window.event_types.APP_READY, initExtension);
}
if (isContextReady()) {
  initExtension();
} else {
  runtime.initTimer = setInterval(() => {
    if (runtime.disabled) return;
    if (isContextReady()) {
      clearInterval(runtime.initTimer);
      runtime.initTimer = null;
      initExtension();
    }
  }, 300);
}

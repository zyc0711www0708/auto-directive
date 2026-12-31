export const VERSION = '1.0.2';
export const STORE_KEY = 'auto_directive_v1';
export const LEGACY_STORE_KEY = 'auto_instruction_appender';
export const UNGROUPED_ID = 'grp_ungrouped';

const COMMENT_OPEN = '<' + '!--';
const COMMENT_CLOSE = '--' + '>';
const STEALTH_PREFIX = COMMENT_OPEN + '[System Note]\n';
const VISIBLE_START = COMMENT_OPEN + 'AIA_VISIBLE_START' + COMMENT_CLOSE;
const VISIBLE_END = COMMENT_OPEN + 'AIA_VISIBLE_END' + COMMENT_CLOSE;

const RE_STEALTH_BLOCK = new RegExp('[ \\t\\n]*' + COMMENT_OPEN + '\\s*\\[System Note\\][\\s\\S]*?' + COMMENT_CLOSE, 'g');
const RE_VISIBLE_BLOCK = new RegExp('\\n*' + COMMENT_OPEN + 'AIA_VISIBLE_START' + COMMENT_CLOSE + '[\\s\\S]*?' + COMMENT_OPEN + 'AIA_VISIBLE_END' + COMMENT_CLOSE, 'g');
const RE_LEGACY_DIV = new RegExp('\\n*<div class="aia-(?:stealth|visible)-cmd">\\[System Note:[\\s\\S]*?<\\/div>', 'g');
const RE_LEGACY_TAG = new RegExp('\\n*<aia-cmd\\b[\\s\\S]*?<\\/aia-cmd>', 'g');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makeId(prefix = 'ad') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeTextKey(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

export function createDefaultStore() {
  return {
    version: 1,
    groups: [{ id: UNGROUPED_ID, name: '未分组', locked: true }],
    items: [],
    stealthMode: true,
    autoCheckUpdate: true,
    viewMode: 'group',
    activeGroupId: UNGROUPED_ID,
    pinEnabledOnTop: true,
    legacyImported: false,
    legacyImportedCount: 0,
  };
}

function normalizeGroup(raw) {
  if (!isPlainObject(raw)) return null;
  const id = String(raw.id ?? '').trim();
  const name = String(raw.name ?? '').trim();
  if (!id || !name) return null;
  if (id === UNGROUPED_ID) {
    return { id: UNGROUPED_ID, name: '未分组', locked: true };
  }
  return { id, name, locked: false };
}

function normalizeItem(raw, validGroupIds) {
  if (!isPlainObject(raw)) return null;
  const text = typeof raw.text === 'string' ? raw.text : String(raw.text ?? '');
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const id = String(raw.id ?? '').trim() || makeId('item');
  const rawGroupId = String(raw.groupId ?? '').trim();
  const groupId = validGroupIds.has(rawGroupId) ? rawGroupId : UNGROUPED_ID;
  const boundChars = Array.isArray(raw.boundChars)
    ? [...new Set(raw.boundChars.map(k => String(k ?? '').trim()).filter(Boolean))]
    : [];
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const isDefault = raw.isDefault === undefined ? boundChars.length === 0 : Boolean(raw.isDefault);
  return { id, title, text, groupId, enabled, isDefault, boundChars };
}

export function normalizeStore(raw) {
  const base = createDefaultStore();
  if (!isPlainObject(raw)) return base;

  const seenGroupIds = new Set();
  const groups = [];
  if (Array.isArray(raw.groups)) {
    for (const g of raw.groups) {
      const normalized = normalizeGroup(g);
      if (!normalized || normalized.id === UNGROUPED_ID || seenGroupIds.has(normalized.id)) continue;
      seenGroupIds.add(normalized.id);
      groups.push(normalized);
    }
  }
  groups.push({ id: UNGROUPED_ID, name: '未分组', locked: true });
  const validGroupIds = new Set(groups.map(g => g.id));

  const seenItemIds = new Set();
  const items = [];
  if (Array.isArray(raw.items)) {
    for (const item of raw.items) {
      const normalized = normalizeItem(item, validGroupIds);
      if (!normalized) continue;
      if (seenItemIds.has(normalized.id)) {
        normalized.id = makeId('item');
      }
      seenItemIds.add(normalized.id);
      items.push(normalized);
    }
  }

  const activeGroupId = validGroupIds.has(String(raw.activeGroupId ?? ''))
    ? String(raw.activeGroupId)
    : (groups[0]?.id || UNGROUPED_ID);

  return {
    version: 1,
    groups,
    items,
    stealthMode: raw.stealthMode === undefined ? base.stealthMode : Boolean(raw.stealthMode),
    autoCheckUpdate: raw.autoCheckUpdate === undefined ? base.autoCheckUpdate : Boolean(raw.autoCheckUpdate),
    viewMode: raw.viewMode === 'all' ? 'all' : 'group',
    activeGroupId,
    pinEnabledOnTop: raw.pinEnabledOnTop === undefined ? base.pinEnabledOnTop : Boolean(raw.pinEnabledOnTop),
    legacyImported: Boolean(raw.legacyImported),
    legacyImportedCount: Math.max(0, Math.round(Number(raw.legacyImportedCount) || 0)),
  };
}

/** 只读解析旧版 auto_instruction_appender 数据（绝不修改入参）。 */
export function extractLegacyData(legacyStore) {
  if (!isPlainObject(legacyStore)) {
    return { exists: false, stealthMode: undefined, items: [] };
  }

  const items = [];
  let stealthMode = typeof legacyStore.stealthMode === 'boolean' ? legacyStore.stealthMode : undefined;

  if (Array.isArray(legacyStore.instructions) && legacyStore.instructions.length > 0) {
    for (const entry of legacyStore.instructions) {
      if (!isPlainObject(entry)) continue;
      const text = typeof entry.text === 'string' ? entry.text : String(entry.text ?? '');
      if (!normalizeTextKey(text)) continue;
      const boundChars = Array.isArray(entry.boundChars)
        ? [...new Set(entry.boundChars.map(k => String(k ?? '').trim()).filter(Boolean))]
        : [];
      const hasBoundField = entry.boundChars !== undefined;
      const noChains = boundChars.length === 0;
      const isDefault = (!hasBoundField || (noChains && entry.isDefault === undefined))
        ? true
        : Boolean(entry.isDefault);
      items.push({
        id: String(entry.id ?? '').trim() || makeId('legacy'),
        title: typeof entry.title === 'string' ? entry.title.trim() : '',
        text,
        groupId: UNGROUPED_ID,
        enabled: entry.enabled === undefined ? true : Boolean(entry.enabled),
        isDefault,
        boundChars,
      });
    }
  } else if (isPlainObject(legacyStore.presets)) {
    const seenText = new Set();
    const defaultPresetName = typeof legacyStore.defaultPreset === 'string' ? legacyStore.defaultPreset : '';
    if (stealthMode === undefined && typeof legacyStore.presets['默认预设']?.stealthMode === 'boolean') {
      stealthMode = legacyStore.presets['默认预设'].stealthMode;
    }
    for (const [presetName, pData] of Object.entries(legacyStore.presets)) {
      const list = Array.isArray(pData?.instructions) ? pData.instructions : [];
      for (const entry of list) {
        if (!isPlainObject(entry)) continue;
        const text = typeof entry.text === 'string' ? entry.text : String(entry.text ?? '');
        const key = normalizeTextKey(text);
        if (!key || seenText.has(key)) continue;
        seenText.add(key);
        items.push({
          id: String(entry.id ?? '').trim() || makeId('legacy'),
          title: typeof entry.title === 'string' ? entry.title.trim() : '',
          text,
          groupId: UNGROUPED_ID,
          enabled: entry.enabled !== false,
          isDefault: presetName === defaultPresetName,
          boundChars: [],
        });
      }
    }
  }

  return { exists: true, stealthMode, items };
}

/**
 * 将旧版数据只读复制导入当前 store。
 * - merge = false：首次自动迁移，完整复制并同步 stealthMode；
 * - merge = true ：手动补导/核对，按 id 或正文去重，绝不覆盖用户已分好组/改过标题的条目。
 */
export function importLegacyIntoStore(store, legacyStore, { merge = false } = {}) {
  const parsed = extractLegacyData(legacyStore);
  if (!parsed.exists) {
    return { imported: 0, skipped: 0, totalLegacy: 0 };
  }

  if (!merge && parsed.stealthMode !== undefined) {
    store.stealthMode = parsed.stealthMode;
  }

  const existingIds = new Set(store.items.map(i => i.id));
  const existingTexts = new Set(store.items.map(i => normalizeTextKey(i.text)));

  let imported = 0;
  let skipped = 0;

  for (const rawItem of parsed.items) {
    const textKey = normalizeTextKey(rawItem.text);
    if (merge && (existingIds.has(rawItem.id) || existingTexts.has(textKey))) {
      skipped++;
      continue;
    }
    if (!merge && existingIds.has(rawItem.id)) {
      skipped++;
      continue;
    }
    const copy = {
      id: existingIds.has(rawItem.id) ? makeId('legacy') : rawItem.id,
      title: rawItem.title || '',
      text: rawItem.text,
      groupId: UNGROUPED_ID,
      enabled: Boolean(rawItem.enabled),
      isDefault: Boolean(rawItem.isDefault),
      boundChars: [...rawItem.boundChars],
    };
    store.items.push(copy);
    existingIds.add(copy.id);
    existingTexts.add(textKey);
    imported++;
  }

  if (!merge) {
    store.legacyImported = true;
    store.legacyImportedCount = imported;
  } else if (!store.legacyImported && imported > 0) {
    store.legacyImported = true;
    store.legacyImportedCount = imported;
  }

  return { imported, skipped, totalLegacy: parsed.items.length };
}

/** 解析当前角色/群聊上下文，兼容旧版 chid: 键并提供稳定 avatar:/group: 键。 */
export function resolveCharacterContext(ctx, win = null) {
  if (!ctx || typeof ctx !== 'object') {
    return { chidKey: '', stableKey: '', keys: [], name: '' };
  }

  let chidRaw = '';
  let stableKey = '';
  let name = '';

  const hasCharId = ctx.characterId !== undefined && ctx.characterId !== null && String(ctx.characterId).trim() !== '';
  const hasGroupId = ctx.groupId !== undefined && ctx.groupId !== null && String(ctx.groupId).trim() !== '';

  if (hasCharId) {
    const cid = String(ctx.characterId).trim();
    chidRaw = cid;
    const ch = Array.isArray(ctx.characters) ? ctx.characters[ctx.characterId] : null;
    const avatar = String(ch?.avatar ?? '').trim();
    stableKey = avatar ? `avatar:${avatar}` : `chid:${cid}`;
    name = String(ch?.name || ctx.name2 || '').trim();
  } else if (hasGroupId) {
    const gid = String(ctx.groupId).trim();
    chidRaw = `group_${gid}`;
    stableKey = `group:${gid}`;
    const grp = Array.isArray(ctx.groups) ? ctx.groups.find(g => String(g?.id) === gid) : null;
    name = String(grp?.name || '群聊').trim();
  } else if (win && win.this_chid !== undefined && win.this_chid !== null && String(win.this_chid).trim() !== '') {
    chidRaw = String(win.this_chid).trim();
    stableKey = `chid:${chidRaw}`;
    name = String(ctx.name2 || '').trim();
  } else if (isPlainObject(ctx.chat_metadata || ctx.chatMetadata)) {
    const meta = ctx.chat_metadata || ctx.chatMetadata;
    const fallback = String(meta.character_id || meta.avatar || '').trim();
    if (fallback) {
      chidRaw = fallback;
      stableKey = meta.avatar ? `avatar:${String(meta.avatar).trim()}` : `chid:${fallback}`;
    }
    name = String(ctx.name2 || '').trim();
  }

  const chidKey = chidRaw ? `chid:${chidRaw}` : '';
  const keys = [...new Set([stableKey, chidKey].filter(Boolean))];
  if (!name) name = keys.length ? (chidRaw || stableKey) : '未选择角色';

  return { chidKey, stableKey: stableKey || chidKey, keys, name };
}

export function isItemBoundToChar(item, charCtx) {
  if (!item || !Array.isArray(item.boundChars) || !item.boundChars.length) return false;
  if (!charCtx || !Array.isArray(charCtx.keys) || !charCtx.keys.length) return false;
  return item.boundChars.some(k => charCtx.keys.includes(k));
}

export function toggleItemCharBinding(item, charCtx, force = undefined) {
  if (!item || !charCtx || !charCtx.keys.length) return false;
  if (!Array.isArray(item.boundChars)) item.boundChars = [];

  const currentlyBound = isItemBoundToChar(item, charCtx);
  const wantBound = force === undefined ? !currentlyBound : Boolean(force);

  if (wantBound) {
    const targetKey = charCtx.stableKey || charCtx.chidKey;
    if (!currentlyBound && targetKey) {
      item.boundChars.push(targetKey);
    }
    item.boundChars = [...new Set(item.boundChars)];
    item.isDefault = false;
    item.enabled = true;
    return true;
  }

  item.boundChars = item.boundChars.filter(k => !charCtx.keys.includes(k));
  return false;
}

export function isItemActiveForChar(item, charCtx) {
  if (!item || !item.enabled) return false;
  return Boolean(item.isDefault) || isItemBoundToChar(item, charCtx);
}

/** 切换角色时按规则同步开关：⭐全局不变、🔗绑角色进开出关、⏱临时自动关。 */
export function syncItemsForCharacterSwitch(items, charCtx) {
  if (!Array.isArray(items)) return false;
  let changed = false;
  for (const item of items) {
    if (!item || item.isDefault) continue;
    const shouldEnable = isItemBoundToChar(item, charCtx);
    if (shouldEnable && !item.enabled) {
      item.enabled = true;
      changed = true;
    } else if (!shouldEnable && item.enabled) {
      item.enabled = false;
      changed = true;
    }
  }
  return changed;
}

export function createGroup(store, name) {
  const clean = String(name ?? '').trim();
  if (!clean) return { ok: false, error: '请输入分组名称' };
  if (store.groups.some(g => g.name === clean)) {
    return { ok: false, error: '已存在同名分组' };
  }
  const group = { id: makeId('grp'), name: clean, locked: false };
  const ungroupedIdx = store.groups.findIndex(g => g.id === UNGROUPED_ID);
  if (ungroupedIdx >= 0) store.groups.splice(ungroupedIdx, 0, group);
  else store.groups.push(group);
  return { ok: true, group };
}

export function renameGroup(store, groupId, nextName) {
  const clean = String(nextName ?? '').trim();
  if (!clean) return { ok: false, error: '分组名称不能为空' };
  const target = store.groups.find(g => g.id === groupId);
  if (!target) return { ok: false, error: '未找到该分组' };
  if (target.locked || target.id === UNGROUPED_ID) {
    return { ok: false, error: '「未分组」不可重命名' };
  }
  if (store.groups.some(g => g.id !== groupId && g.name === clean)) {
    return { ok: false, error: '已存在同名分组' };
  }
  target.name = clean;
  return { ok: true, group: target };
}

export function deleteGroup(store, groupId) {
  const target = store.groups.find(g => g.id === groupId);
  if (!target) return { ok: false, error: '未找到该分组' };
  if (target.locked || target.id === UNGROUPED_ID) {
    return { ok: false, error: '「未分组」不可删除' };
  }
  let moved = 0;
  for (const item of store.items) {
    if (item.groupId === groupId) {
      item.groupId = UNGROUPED_ID;
      moved++;
    }
  }
  store.groups = store.groups.filter(g => g.id !== groupId);
  if (store.activeGroupId === groupId) {
    store.activeGroupId = UNGROUPED_ID;
  }
  return { ok: true, moved };
}

export function moveItemToGroup(store, itemId, targetGroupId) {
  const item = store.items.find(i => i.id === itemId);
  if (!item) return { ok: false, error: '未找到该指令' };
  const group = store.groups.find(g => g.id === targetGroupId);
  if (!group) return { ok: false, error: '目标分组不存在' };
  const changed = item.groupId !== targetGroupId;
  item.groupId = targetGroupId;
  return { ok: true, changed, item, group };
}

export function setGroupEnabled(store, groupId, enabled) {
  let changed = 0;
  const want = Boolean(enabled);
  for (const item of store.items) {
    if (item.groupId === groupId && item.enabled !== want) {
      item.enabled = want;
      changed++;
    }
  }
  return changed;
}

export function getActiveInstructionText(store, charCtx) {
  if (!store || !Array.isArray(store.items)) return '';
  return store.items
    .filter(item => isItemActiveForChar(item, charCtx) && String(item.text ?? '').trim())
    .map(item => String(item.text).trim())
    .join('\n');
}

/** 与旧版格式字节级等价：确保提示词位置与遵循权重完全一致。 */
export function buildAppendedSuffix(enabledText, stealthMode) {
  const clean = String(enabledText ?? '').trim();
  if (!clean) return '';
  if (stealthMode) {
    return ` ${STEALTH_PREFIX}${clean}${COMMENT_CLOSE}`;
  }
  const formatted = clean.split('\n').join('\n> ');
  return `\n\n${VISIBLE_START}\n> **[System Note]**\n> ${formatted}\n${VISIBLE_END}`;
}

export function scrubInstructionBlocks(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(RE_STEALTH_BLOCK, '')
    .replace(RE_VISIBLE_BLOCK, '')
    .replace(RE_LEGACY_DIV, '')
    .replace(RE_LEGACY_TAG, '');
}

/**
 * 仅在 SillyTavern 生成前传入的临时 chat 副本上执行隐身注入（绝不原地修改原消息对象）。
 * - 清理所有用户消息里的历史残留指令块；
 * - 将当前生效指令按隐身格式追加到最后一条非系统用户消息末尾；
 * - 原地替换数组槽位为浅拷贝 `{ ...m, mes }`，即使宿主传浅拷贝也不会污染 ctx.chat。
 */
export function applyStealthToPromptChat(chat, activeText) {
  if (!Array.isArray(chat) || chat.length === 0) {
    return { injected: false, targetIndex: -1, scrubbedCount: 0 };
  }

  let lastUserIdx = -1;
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    if (m && m.is_user === true && !m.is_system && typeof m.mes === 'string') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) {
    return { injected: false, targetIndex: -1, scrubbedCount: 0 };
  }

  let scrubbedCount = 0;
  for (let i = 0; i < chat.length; i++) {
    const m = chat[i];
    if (!m || m.is_user !== true || typeof m.mes !== 'string') continue;
    const cleaned = scrubInstructionBlocks(m.mes);
    if (cleaned !== m.mes) {
      chat[i] = { ...m, mes: cleaned };
      scrubbedCount++;
    }
  }

  const cleanActive = String(activeText ?? '').trim();
  if (!cleanActive) {
    return { injected: false, targetIndex: lastUserIdx, scrubbedCount };
  }

  const target = chat[lastUserIdx];
  const baseMes = scrubInstructionBlocks(target.mes).trimEnd();
  const suffix = buildAppendedSuffix(cleanActive, true);
  const nextMes = baseMes ? `${baseMes}${suffix}` : suffix.trimStart();
  chat[lastUserIdx] = { ...target, mes: nextMes };
  return { injected: true, targetIndex: lastUserIdx, scrubbedCount };
}

export function exportBackup(store) {
  const normalized = normalizeStore(store);
  return {
    schema: 'auto-directive-backup-v1',
    version: VERSION,
    exportedAt: new Date().toISOString(),
    stealthMode: normalized.stealthMode,
    groups: normalized.groups.map(g => ({ ...g })),
    items: normalized.items.map(i => ({ ...i, boundChars: [...i.boundChars] })),
  };
}

export function importBackup(store, payload, { replace = false } = {}) {
  if (!isPlainObject(payload) || !Array.isArray(payload.items)) {
    throw new Error('备份文件格式不正确（缺少 items 数组）');
  }

  const incoming = normalizeStore({
    groups: payload.groups,
    items: payload.items,
    stealthMode: payload.stealthMode,
  });

  if (replace) {
    store.groups = incoming.groups;
    store.items = incoming.items;
    store.stealthMode = incoming.stealthMode;
    store.activeGroupId = store.groups[0]?.id || UNGROUPED_ID;
    return { imported: incoming.items.length, skipped: 0, groupsAdded: incoming.groups.filter(g => g.id !== UNGROUPED_ID).length };
  }

  const groupIdMap = new Map();
  let groupsAdded = 0;
  for (const g of incoming.groups) {
    if (g.id === UNGROUPED_ID) {
      groupIdMap.set(UNGROUPED_ID, UNGROUPED_ID);
      continue;
    }
    const existingById = store.groups.find(cur => cur.id === g.id);
    const existingByName = store.groups.find(cur => cur.name === g.name);
    if (existingById) {
      groupIdMap.set(g.id, existingById.id);
    } else if (existingByName) {
      groupIdMap.set(g.id, existingByName.id);
    } else {
      const created = { id: g.id, name: g.name, locked: false };
      const idx = store.groups.findIndex(cur => cur.id === UNGROUPED_ID);
      if (idx >= 0) store.groups.splice(idx, 0, created);
      else store.groups.push(created);
      groupIdMap.set(g.id, created.id);
      groupsAdded++;
    }
  }

  const existingIds = new Set(store.items.map(i => i.id));
  const existingTexts = new Set(store.items.map(i => normalizeTextKey(i.text)));
  let imported = 0;
  let skipped = 0;

  for (const item of incoming.items) {
    const textKey = normalizeTextKey(item.text);
    if (existingIds.has(item.id) || existingTexts.has(textKey)) {
      skipped++;
      continue;
    }
    const nextItem = {
      ...item,
      groupId: groupIdMap.get(item.groupId) || UNGROUPED_ID,
      boundChars: [...item.boundChars],
    };
    store.items.push(nextItem);
    existingIds.add(nextItem.id);
    existingTexts.add(textKey);
    imported++;
  }

  return { imported, skipped, groupsAdded };
}

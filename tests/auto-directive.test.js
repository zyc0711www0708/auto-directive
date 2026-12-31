import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  VERSION,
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
} from '../core.js';

import {
  UPDATE_REPO,
  compareVersions,
  detectInstalledFolder,
  selectDiscoveredExtension,
  fetchRemoteManifest,
  checkForUpdate,
  runSelfUpdate,
} from '../self-update.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const indexSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

test('manifest, core.js and index.js versions match and disable hook is exported', () => {
  assert.equal(manifest.version, VERSION);
  assert.equal(manifest.js, 'index.js');
  assert.equal(manifest.css, 'style.css');
  assert.equal(manifest.generate_interceptor, 'autoDirectiveInterceptor');
  assert.equal(manifest.homePage, `https://github.com/${UPDATE_REPO}`);
  assert.match(indexSrc, new RegExp(`const VERSION = '${VERSION.replaceAll('.', '\\.')}';`));
  assert.match(indexSrc, /export function onAutoDirectiveDisable\s*\(/);
  assert.equal(STORE_KEY, 'auto_directive_v1');
  assert.equal(LEGACY_STORE_KEY, 'auto_instruction_appender');
});

test('read-only legacy v2 migration preserves all fields without mutating source and deduplicates on merge', () => {
  const legacyV2 = Object.freeze({
    stealthMode: false,
    seededDefaults: true,
    instructions: Object.freeze([
      Object.freeze({ id: 'old_1', text: '长文 2500 字', enabled: true, isDefault: true, boundChars: Object.freeze([]) }),
      Object.freeze({ id: 'old_2', text: '九霄专属语气', enabled: true, isDefault: false, boundChars: Object.freeze(['chid:0']) }),
      Object.freeze({ id: 'old_3', text: '极老条目缺字段', enabled: false }),
    ]),
  });
  const snapshot = JSON.stringify(legacyV2);

  const parsed = extractLegacyData(legacyV2);
  assert.equal(parsed.exists, true);
  assert.equal(parsed.stealthMode, false);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[2].isDefault, true);

  const store = createDefaultStore();
  const first = importLegacyIntoStore(store, legacyV2, { merge: false });
  assert.deepEqual(first, { imported: 3, skipped: 0, totalLegacy: 3 });
  assert.equal(store.stealthMode, false);
  assert.equal(store.legacyImported, true);
  assert.equal(store.legacyImportedCount, 3);
  assert.equal(store.items[0].groupId, UNGROUPED_ID);
  assert.deepEqual(store.items[1].boundChars, ['chid:0']);
  assert.equal(JSON.stringify(legacyV2), snapshot, 'legacy data must never be mutated');

  // User organizes item 0 into a group and edits its title; merge must not overwrite it.
  const gRes = createGroup(store, '写作规范');
  assert.equal(gRes.ok, true);
  moveItemToGroup(store, 'old_1', gRes.group.id);
  store.items[0].title = '自定义标题';

  const legacyWithNew = {
    stealthMode: true,
    instructions: [
      ...legacyV2.instructions,
      { id: 'old_4', text: '补充的新条目', enabled: true, isDefault: true, boundChars: [] },
    ],
  };
  const merged = importLegacyIntoStore(store, legacyWithNew, { merge: true });
  assert.deepEqual(merged, { imported: 1, skipped: 3, totalLegacy: 4 });
  assert.equal(store.items[0].groupId, gRes.group.id);
  assert.equal(store.items[0].title, '自定义标题');
  assert.equal(store.stealthMode, false, 'merge must not clobber current stealthMode');
});

test('read-only legacy v1 presets migration flattens instructions and avoids duplicates', () => {
  const legacyV1 = {
    defaultPreset: '默认预设',
    presets: {
      默认预设: { stealthMode: true, instructions: [{ id: 'p1', text: '默认规则', enabled: true }] },
      备用预设: { instructions: [{ id: 'p2', text: '默认规则', enabled: true }, { id: 'p3', text: '备用规则', enabled: false }] },
    },
  };
  const store = createDefaultStore();
  const res = importLegacyIntoStore(store, legacyV1, { merge: false });
  assert.deepEqual(res, { imported: 2, skipped: 0, totalLegacy: 2 });
  assert.equal(store.stealthMode, true);
  assert.equal(store.items[0].isDefault, true);
  assert.equal(store.items[1].isDefault, false);
  assert.equal(store.items[1].enabled, false);
});

test('group CRUD, moveItemToGroup and setGroupEnabled preserve all instructions safely', () => {
  const store = createDefaultStore();
  store.items.push(
    { id: 'a', title: 'A', text: 'text A', groupId: UNGROUPED_ID, enabled: false, isDefault: true, boundChars: [] },
    { id: 'b', title: 'B', text: 'text B', groupId: UNGROUPED_ID, enabled: true, isDefault: true, boundChars: [] },
  );

  assert.equal(createGroup(store, '').ok, false);
  const g1 = createGroup(store, '写作');
  assert.equal(g1.ok, true);
  assert.equal(createGroup(store, '写作').ok, false);
  assert.equal(store.groups.at(-1).id, UNGROUPED_ID, 'ungrouped stays last');

  assert.equal(moveItemToGroup(store, 'a', g1.group.id).changed, true);
  assert.equal(moveItemToGroup(store, 'a', g1.group.id).changed, false);
  assert.equal(moveItemToGroup(store, 'a', 'nonexistent').ok, false);

  assert.equal(setGroupEnabled(store, g1.group.id, true), 1);
  assert.equal(store.items[0].enabled, true);
  assert.equal(setGroupEnabled(store, g1.group.id, false), 1);
  assert.equal(store.items[0].enabled, false);

  assert.equal(renameGroup(store, UNGROUPED_ID, '改名').ok, false);
  assert.equal(renameGroup(store, g1.group.id, '文风规则').ok, true);
  assert.equal(deleteGroup(store, UNGROUPED_ID).ok, false);

  const del = deleteGroup(store, g1.group.id);
  assert.deepEqual(del, { ok: true, moved: 1 });
  assert.equal(store.items[0].groupId, UNGROUPED_ID, 'deleted group items move back to ungrouped');
});

test('character binding matches legacy chid: keys, syncs switches on char change and supports unbinding', () => {
  const ctxA = resolveCharacterContext({
    characterId: 2,
    characters: [{}, {}, { name: '九霄', avatar: 'jiuxiao.png' }],
  });
  const ctxB = resolveCharacterContext({
    characterId: 3,
    characters: [{}, {}, {}, { name: '穆宁雪', avatar: 'muningxue.png' }],
  });
  assert.equal(ctxA.chidKey, 'chid:2');
  assert.equal(ctxA.stableKey, 'avatar:jiuxiao.png');
  assert.equal(ctxA.name, '九霄');

  const items = [
    { id: 'g', text: '全局', enabled: true, isDefault: true, boundChars: [] },
    { id: 'legacy_bind', text: '九霄旧绑', enabled: false, isDefault: false, boundChars: ['chid:2'] },
    { id: 'temp', text: '临时', enabled: true, isDefault: false, boundChars: [] },
  ];

  // Enter A: legacy chid:2 turns on, global stays on, temp turns off.
  assert.equal(isItemBoundToChar(items[1], ctxA), true);
  assert.equal(syncItemsForCharacterSwitch(items, ctxA), true);
  assert.equal(items[0].enabled, true);
  assert.equal(items[1].enabled, true);
  assert.equal(items[2].enabled, false);
  assert.equal(isItemActiveForChar(items[1], ctxA), true);

  // Switch to B: bound item turns off, global stays on.
  assert.equal(syncItemsForCharacterSwitch(items, ctxB), true);
  assert.equal(items[0].enabled, true);
  assert.equal(items[1].enabled, false);
  assert.equal(isItemActiveForChar(items[1], ctxB), false);

  // Unbind legacy chid:2 while in A removes matching key cleanly.
  assert.equal(toggleItemCharBinding(items[1], ctxA), false);
  assert.deepEqual(items[1].boundChars, []);

  // Re-bind uses stable avatar key and forces enabled=true, isDefault=false.
  items[1].isDefault = true;
  items[1].enabled = false;
  assert.equal(toggleItemCharBinding(items[1], ctxA), true);
  assert.deepEqual(items[1].boundChars, ['avatar:jiuxiao.png']);
  assert.equal(items[1].isDefault, false);
  assert.equal(items[1].enabled, true);
});

test('injection formatting matches legacy byte-for-byte and scrubbing removes all known blocks', () => {
  const store = createDefaultStore();
  store.items.push(
    { id: '1', text: '第一条\n第二行', enabled: true, isDefault: true, boundChars: [] },
    { id: '2', text: '第三条', enabled: true, isDefault: true, boundChars: [] },
    { id: '3', text: '关闭的', enabled: false, isDefault: true, boundChars: [] },
  );
  const active = getActiveInstructionText(store, { keys: [] });
  assert.equal(active, '第一条\n第二行\n第三条');

  const stealth = buildAppendedSuffix(active, true);
  assert.equal(stealth, ' <!--' + '[System Note]\n第一条\n第二行\n第三条-->');

  const visible = buildAppendedSuffix(active, false);
  assert.equal(
    visible,
    '\n\n<!--' + 'AIA_VISIBLE_START-->\n> **[System Note]**\n> 第一条\n> 第二行\n> 第三条\n<!--' + 'AIA_VISIBLE_END-->',
  );

  assert.equal(scrubInstructionBlocks(`你好${stealth}`), '你好');
  assert.equal(scrubInstructionBlocks(`你好${visible}`), '你好');
  assert.equal(scrubInstructionBlocks('你好\n<div class="aia-stealth-cmd">[System Note: old]</div>'), '你好');
  assert.equal(scrubInstructionBlocks('你好\n<aia-cmd type="x">old</aia-cmd>'), '你好');
});

test('JSON backup export/import merges without duplication and supports full replace', () => {
  const src = createDefaultStore();
  const grp = createGroup(src, '战斗规则').group;
  src.items.push({ id: 'x1', title: '战斗节奏', text: '动作干脆', groupId: grp.id, enabled: true, isDefault: true, boundChars: [] });
  const backup = exportBackup(src);
  assert.equal(backup.schema, 'auto-directive-backup-v1');

  const dst = createDefaultStore();
  const merged = importBackup(dst, backup, { replace: false });
  assert.deepEqual(merged, { imported: 1, skipped: 0, groupsAdded: 1 });
  assert.equal(dst.items[0].title, '战斗节奏');
  assert.equal(dst.groups.some(g => g.name === '战斗规则'), true);

  const dup = importBackup(dst, backup, { replace: false });
  assert.deepEqual(dup, { imported: 0, skipped: 1, groupsAdded: 0 });

  assert.equal(normalizeStore(null).groups[0].id, UNGROUPED_ID);
});

test('self-update helpers compare versions, detect folders, fall back to jsDelivr and handle ST update API', async () => {
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('v1.2.0', '1.2.0'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1);

  assert.equal(detectInstalledFolder('http://127.0.0.1:8002/scripts/extensions/third-party/auto-directive/index.js'), 'auto-directive');
  assert.equal(selectDiscoveredExtension([
    { name: 'third-party/auto-directive', type: 'global' },
    { name: 'third-party/auto-directive', type: 'local' },
  ])?.type, 'local');

  const calls = [];
  const manifestData = await fetchRemoteManifest({
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes('raw.githubusercontent.com')) throw new Error('network blocked');
      return { ok: true, json: async () => ({ version: '1.1.0', display_name: '自动指令' }) };
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(manifestData.source, 'jsdelivr');
  assert.equal(manifestData.version, '1.1.0');

  const checkRes = await checkForUpdate({
    currentVersion: '1.0.0',
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: '1.0.2' }) }),
  });
  assert.equal(checkRes.available, true);
  assert.equal(checkRes.latestVersion, '1.0.2');

  const updateRes = await runSelfUpdate({
    folderName: 'auto-directive',
    getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }),
    fetchImpl: async (url) => {
      if (url === '/api/extensions/discover') {
        return { ok: true, json: async () => [{ name: 'third-party/auto-directive', type: 'local' }] };
      }
      return { ok: true, json: async () => ({ isUpToDate: false, shortCommitHash: 'abc1234' }) };
    },
  });
  assert.equal(updateRes.updated, true);
  assert.equal(updateRes.shortCommitHash, 'abc1234');

  await assert.rejects(
    runSelfUpdate({
      folderName: 'auto-directive',
      getContext: () => ({ getRequestHeaders: () => ({}) }),
      fetchImpl: async url => url === '/api/extensions/discover'
        ? { ok: true, json: async () => [{ name: 'third-party/auto-directive', type: 'global' }] }
        : { ok: false, status: 403, text: async () => 'Forbidden' },
    }),
    /管理员账号/,
  );
});

test('modal and overlay mount as independent siblings with explicit top positioning', () => {
  const styleSrc = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(indexSrc, /overlay\.appendChild\(modal\)/);
  assert.doesNotMatch(indexSrc, /role:\s*['"]dialog['"]/);
  assert.match(indexSrc, /document\.body\.appendChild\(overlay\);\s*document\.body\.appendChild\(modal\);/);
  assert.match(indexSrc, /function syncModalViewport\s*\(/);
  assert.match(styleSrc, /#ad-modal\s*\{[\s\S]*?top:\s*54px\s*!important;/);
  assert.doesNotMatch(styleSrc, /translateY\(-50%\)/);
  assert.doesNotMatch(styleSrc, /#ad-overlay\s*\{[^}]*align-items:\s*center/);
});

test('applyStealthToPromptChat injects byte-identical stealth suffix without mutating original message objects', () => {
  const stealthOld = buildAppendedSuffix('旧指令', true);
  const visibleOld = buildAppendedSuffix('旧可见', false);
  const orig0 = Object.freeze({ is_user: true, is_system: false, mes: `第一句${stealthOld}` });
  const orig1 = Object.freeze({ is_user: false, is_system: false, mes: 'AI 回复' });
  const orig2 = Object.freeze({ is_user: true, is_system: false, mes: `我带着他们走了${visibleOld}` });
  const orig3 = Object.freeze({ is_user: true, is_system: true, mes: '系统伪装用户消息' });
  const orig4 = Object.freeze({ is_user: false, is_system: false, mes: '末尾 AI 回复' });
  const chat = [orig0, orig1, orig2, orig3, orig4];

  const res = applyStealthToPromptChat(chat, '节奏慢一点\n别转场');
  assert.deepEqual(res, { injected: true, targetIndex: 2, scrubbedCount: 2 });

  // Original message objects remain completely untouched.
  assert.equal(orig0.mes, `第一句${stealthOld}`);
  assert.equal(orig2.mes, `我带着他们走了${visibleOld}`);
  assert.notEqual(chat[0], orig0);
  assert.notEqual(chat[2], orig2);
  assert.equal(chat[0].mes, '第一句');
  assert.equal(chat[2].mes, `我带着他们走了${buildAppendedSuffix('节奏慢一点\n别转场', true)}`);
  assert.equal(chat[3], orig3, 'system message must be skipped as injection target');
  assert.equal(chat[4], orig4, 'trailing assistant message must stay untouched');

  // Empty activeText still scrubs stale blocks and reports injected: false.
  const stale = Object.freeze({ is_user: true, mes: `你好${stealthOld}` });
  const chatNoActive = [stale];
  const resNoActive = applyStealthToPromptChat(chatNoActive, '   ');
  assert.deepEqual(resNoActive, { injected: false, targetIndex: 0, scrubbedCount: 1 });
  assert.equal(chatNoActive[0].mes, '你好');
  assert.equal(stale.mes, `你好${stealthOld}`);

  // Edge cases: empty chat, no user message, empty user message text.
  assert.deepEqual(applyStealthToPromptChat([], '规则'), { injected: false, targetIndex: -1, scrubbedCount: 0 });
  assert.deepEqual(
    applyStealthToPromptChat([{ is_user: false, mes: 'hi' }], '规则'),
    { injected: false, targetIndex: -1, scrubbedCount: 0 },
  );
  const emptyUser = [Object.freeze({ is_user: true, mes: '   ' })];
  assert.deepEqual(applyStealthToPromptChat(emptyUser, '规则'), { injected: true, targetIndex: 0, scrubbedCount: 0 });
  assert.equal(emptyUser[0].mes, buildAppendedSuffix('规则', true).trimStart());
});

test('index.js wires generate_interceptor lifecycle cleanly and keeps stealth mode out of send_textarea', () => {
  assert.match(indexSrc, /const INTERCEPTOR_NAME = 'autoDirectiveInterceptor';/);
  assert.match(indexSrc, /async function autoDirectiveInterceptor\s*\(/);
  assert.match(indexSrc, /if\s*\(type === 'quiet' \|\| type === 'impersonate'\)\s*return;/);
  assert.match(indexSrc, /globalThis\[INTERCEPTOR_NAME\] = autoDirectiveInterceptor;/);
  assert.match(indexSrc, /delete globalThis\[INTERCEPTOR_NAME\];/);
  assert.match(indexSrc, /if\s*\(store\.stealthMode\)\s*\{[\s\S]*?return false;/);
  assert.match(indexSrc, /buildAppendedSuffix\(activeText,\s*false\)/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');

// Start the background worker's listener against a fake browser. `session`
// outlives the worker, as chrome.storage.session does; null is a Chrome without
// it. `tabs` are the open tabs, as { id, windowId, active }; window 1 is in front.
function worker(session, tabs) {
  let activated, connected, message;
  const log = [];
  const browser = {
    storage: { session: session ? { get: async () => ({ ...session }), set: async (items) => { Object.assign(session, items); } } : undefined },
    tabs: {
      onActivated: { addListener: (fn) => { activated = fn; } }, query: async (q) => tabs.filter((t) => (!q.active || t.active) && (!q.currentWindow || t.windowId === 1)),
      update: async (id) => { log.push('show ' + id); }, remove: async (id) => { log.push('close ' + id); },
    },
    runtime: { onConnect: { addListener: (fn) => { connected = fn; } } },
  };
  const CLOSE_ACTIVE_TAB = 2;
  const imports = {
    'redux-effects': { Effect: { all: (listen) => listen } }, webextension: { getBrowser: () => browser },
    'messaging/types': { MessageType: { CLOSE_ACTIVE_TAB } },
  };
  const ctx = { exports: {}, require: (n) => imports[Object.keys(imports).find((k) => n.endsWith(k))] ?? {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/background/store/effects.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText, ctx);
  ctx.exports.rootEffect({ getState: () => ({ ready: false }) });
  connected({ onDisconnect: { addListener() {} }, onMessage: { addListener: (fn) => { message = fn; } } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return {
    activate: (tabId) => {
      const { windowId } = tabs.find((t) => t.id === tabId);
      for (const t of tabs) if (t.windowId === windowId) t.active = t.id === tabId;
      activated({ tabId, windowId });
      return settle();
    },
    closeTab: async () => { message({ t: CLOSE_ACTIVE_TAB }); await settle(); return log; },
  };
}

const open = (...ids) => ids.map((id) => ({ id, windowId: id > 100 ? 2 : 1, active: false }));

test('Close Tab returns to the previous tab after the worker was restarted', async () => {
  const session = {}, tabs = open(7, 8, 9);
  const first = worker(session, tabs);
  await first.activate(7);
  await first.activate(9);
  assert.deepEqual(await worker(session, tabs).closeTab(), ['show 7', 'close 9']);
});

test('a tab switch that wakes the worker still counts the tab before it', async () => {
  const session = {}, tabs = open(7, 8, 9);
  await worker(session, tabs).activate(7);
  const woken = worker(session, tabs);
  await woken.activate(9);
  assert.deepEqual(await woken.closeTab(), ['show 7', 'close 9']);
});

test('Close Tab only closes when no previous tab is known', async () => {
  const tabs = open(9);
  tabs[0].active = true;
  assert.deepEqual(await worker({}, tabs).closeTab(), ['close 9']);
});

test('Close Tab leaves other windows alone', async () => {
  const tabs = open(7, 9, 101, 102);
  const w = worker({}, tabs);
  for (const id of [7, 9, 101, 102]) await w.activate(id);
  assert.deepEqual(await w.closeTab(), ['show 7', 'close 9']);
});

test('Close Tab ignores a previous tab that was moved to another window', async () => {
  const tabs = open(7, 9);
  const w = worker({}, tabs);
  await w.activate(7);
  await w.activate(9);
  tabs[0].windowId = 2;
  assert.deepEqual(await w.closeTab(), ['close 9']);
});

test('Close Tab works within one worker when there is no session storage', async () => {
  const w = worker(null, open(7, 9));
  await w.activate(7);
  await w.activate(9);
  assert.deepEqual(await w.closeTab(), ['show 7', 'close 9']);
});

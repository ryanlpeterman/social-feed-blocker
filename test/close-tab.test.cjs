const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');

// Start the background worker's listener against a fake browser. `session`
// outlives the worker, as chrome.storage.session does.
function worker(session, active) {
  let activated, connected, message;
  const log = [];
  const browser = {
    storage: { session: { get: async () => ({ ...session }), set: async (items) => { Object.assign(session, items); } } },
    tabs: {
      onActivated: { addListener: (fn) => { activated = fn; } }, query: async () => [{ id: active() }],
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
    activate: (tabId) => { activated({ tabId }); return settle(); },
    closeTab: async () => { message({ t: CLOSE_ACTIVE_TAB }); await settle(); return log; },
  };
}

test('Close Tab returns to the previous tab after the worker was restarted', async () => {
  const session = {};
  let active = 7;
  const first = worker(session, () => active);
  await first.activate(7);
  await first.activate((active = 9));
  assert.deepEqual(await worker(session, () => active).closeTab(), ['show 7', 'close 9']);
});

test('a tab switch that wakes the worker still counts the tab before it', async () => {
  const session = {};
  let active = 7;
  await worker(session, () => active).activate(7);
  const woken = worker(session, () => active);
  await woken.activate((active = 9));
  assert.deepEqual(await woken.closeTab(), ['show 7', 'close 9']);
});

test('Close Tab only closes when no previous tab is known', async () => {
  assert.deepEqual(await worker({}, () => 9).closeTab(), ['close 9']);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');

// One source module, run against stubbed imports and browser globals.
function load(file, imports, globals) {
  const ctx = { exports: {}, require: (n) => imports[Object.keys(imports).find((k) => n.endsWith(k))] ?? {}, ...globals };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText, ctx);
  return ctx.exports;
}

test('the Facebook poll leaves the tab title to title-scrub', () => {
  let poll, writes = 0;
  const document = {
    get title() { return '(3) Marketplace'; }, set title(_) { writes++; },
    documentElement: { setAttribute() {}, removeAttribute() {} }, querySelector: () => null,
  };
  load('sites/fb-2020.ts', { 'is-enabled': { isEnabled: () => true }, constants: { POLL_INTERVAL_MS: 250 } },
    { document, window: { location: { pathname: '/marketplace/' } }, setInterval: (fn) => { poll = fn; } })
    .eradicate({ getState: () => ({ settings: {} }) });
  for (let i = 0; i < 10; i++) poll();
  assert.equal(writes, 0);
});

test('injecting the panel again does not pile up store subscriptions', () => {
  const listeners = new Set();
  const store = { subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  const injectUI = load('lib/inject-ui.ts', {
    'components/index': { default: () => ({}) }, snabbdom: { init: () => () => {} },
    'snabbdom/h': { h: () => ({}) }, 'snabbdom/tovnode': { toVNode: () => ({}) },
  }, {
    document: { createElement: () => ({}), body: { dataset: {} } },
    window: { getComputedStyle: () => ({ backgroundColor: 'rgb(0, 0, 0)' }) },
  }).default;
  for (let i = 0; i < 5; i++) injectUI({ appendChild() {} }, store);
  assert.equal(listeners.size, 1);
});

test('a page left behind by an extension reload stops trying to reconnect', () => {
  const run = (message) => {
    const timers = [];
    let connects = 0;
    const browser = { runtime: { connect: () => { connects++; throw new Error(message); } } };
    load('store/effects.ts', {
      'redux-effects': { Effect: { all: (...effects) => (store) => effects.forEach((e) => e(store)) } },
      webextension: { getBrowser: () => browser },
    }, { setTimeout: (fn) => timers.push(fn), clearTimeout() {} }).rootEffect({});
    for (let i = 0; i < 5 && timers.length; i++) timers.shift()();
    return connects;
  };
  assert.equal(run('Extension context invalidated.'), 1);
  assert.equal(run('Could not establish connection.'), 6);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');

// A page whose title observers run one after another, as in a browser; `site`
// is the page's own answer to a title change.
function page(title, site) {
  let now = 0, writes = 0, queued = false, turns = 0;
  const observers = [];
  const flush = () => {
    while (queued) {
      assert.ok(++turns < 200, 'endless title loop');
      queued = false;
      for (const fn of [...observers]) fn();
      site?.(document);
    }
  };
  const document = {
    documentElement: { dataset: { nfeSiteEnabled: 'true' } }, head: {},
    get title() { return title; }, set title(value) { title = value; writes++; queued = true; },
  };
  const ctx = { exports: {}, document, performance: { now: () => now },
    MutationObserver: class { constructor(fn) { this.fn = fn; } observe(target) { if (target === document.head) observers.push(this.fn); } disconnect() {} } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/title-scrub.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, ctx);
  ctx.exports.setupTitleScrub(); flush();
  return { title: () => title, writes: () => writes,
    set: (value, afterMs) => { now += afterMs; document.title = value; flush(); } };
}

test('a site that restores the counter at once is left alone after a few tries', () => {
  const p = page('(4) Post / X', (d) => { if (!d.title.startsWith('(')) d.title = '(4) Post / X'; });
  assert.equal(p.title(), '(4) Post / X');
  assert.ok(p.writes() <= 6, `${p.writes()} title writes`);
  const before = p.writes();
  p.set('(5) Post / X', 60000);
  assert.equal(p.writes(), before + 1, 'and stays left alone');
});

test('ordinary new counters are removed for as long as the page is open', () => {
  const p = page('(1) Home');
  assert.equal(p.title(), 'Home');
  for (let i = 2; i < 20; i++) { p.set(`(${i}) Home`, 5000); assert.equal(p.title(), 'Home'); }
});

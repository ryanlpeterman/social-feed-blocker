const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');

// A page whose title observers run one after another, as in a browser; `site`
// is the page's own answer to a title change.
function page(title, site) {
  let now = 0, writes = 0, queued = false, turns = 0;
  const observers = [], timers = [], scrubs = [];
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
  // The clock moves from timer to timer, so what a timer does happens at its own time.
  const setTimeout = (fn, ms) => timers.push({ fn, at: now + ms });
  const wait = (ms) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > end) break;
      const { fn, at } = timers.shift();
      now = at; turns = 0; fn(); flush();
    }
    now = end; turns = 0;
  };
  // Titles set from inside the scrubber, as opposed to by the page.
  const scrubDocument = { documentElement: document.documentElement, head: document.head,
    get title() { return title; }, set title(value) { scrubs.push(now); document.title = value; } };
  const ctx = { exports: {}, document: scrubDocument, performance: { now: () => now }, setTimeout,
    MutationObserver: class { constructor(fn) { this.fn = fn; } observe(target) { if (target === document.head) observers.push(this.fn); } disconnect() {} } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/title-scrub.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, ctx);
  ctx.exports.setupTitleScrub(); flush();
  return { title: () => title, writes: () => writes, wait, setTimeout, document,
    // The most rewrites by the scrubber in any 60 seconds.
    perMinute: () => Math.max(...scrubs.map((t) => scrubs.filter((u) => u >= t && u - t < 60000).length)),
    set: (value, afterMs) => { wait(afterMs); document.title = value; flush(); } };
}

test('a site that restores the counter at once is left alone after a few tries', () => {
  const p = page('(4) Post / X', (d) => { if (!d.title.startsWith('(')) d.title = '(4) Post / X'; });
  assert.equal(p.title(), '(4) Post / X');
  assert.ok(p.writes() <= 6, `${p.writes()} title writes`);
  const before = p.writes();
  p.set('(5) Post / X', 30000);
  assert.equal(p.writes(), before + 1, 'and is left alone after that');
});

test('a page that always restores its counter gets three rewrites a minute at most', () => {
  const p = page('(4) Post / X', (d) => { if (!d.title.startsWith('(')) d.title = '(4) Post / X'; });
  p.wait(60 * 60 * 1000);
  assert.equal(p.perMinute(), 3);
});

test('a page that restores its counter slowly is bounded too', () => {
  const p = page('(4) Post / X');
  const restore = () => { p.document.title = '(4) Post / X'; p.setTimeout(restore, 1200); };
  p.setTimeout(restore, 1200);
  p.wait(60 * 60 * 1000);
  assert.equal(p.perMinute(), 20);
});

test('a counter left by a page that stopped restoring it is removed after a minute', () => {
  let restoring = true;
  const p = page('(3) Facebook', (d) => { if (restoring && !d.title.startsWith('(')) d.title = '(3) Facebook'; });
  restoring = false;
  assert.equal(p.title(), '(3) Facebook');
  p.wait(61000);
  assert.equal(p.title(), 'Facebook');
});

test('ordinary new counters are removed for as long as the page is open', () => {
  const p = page('(1) Home');
  assert.equal(p.title(), 'Home');
  for (let i = 2; i < 20; i++) { p.set(`(${i}) Home`, 5000); assert.equal(p.title(), 'Home'); }
});

/* Auto-open sentinel + engine integration tests, in real Chromium.
 *
 * The harness injects settings.js + sentinel.js the same way the SW's registered
 * content script would load them (and seeds rules through the storage shim), because
 * headless Playwright can't drive a real registerContentScripts round-trip or a
 * permission prompt. Everything past injection is the production ladder, unmodified.
 * The SW-side slices (registration sync, the obr-auto-open handler) are in extension-load.spec.js;
 * the native permission prompt is in the manual checklist, docs/auto-open-spec.md §10.
 */

import { test, expect } from './fixtures.js';
import {
  gotoFixture, seedSettings, injectSentinel, waitSentinelDone,
  injectAll, sentMessages, clickInReader, readStatus, clickStatusAction, readState,
} from './helpers.js';

const AUTO_TEXT = { siteRules: [{ match: 'localhost', mode: 'text', auto: true }] };
const AUTO_IMAGES = { siteRules: [{ match: 'localhost', mode: 'images', auto: true }] };
const AUTO_AUTO = { siteRules: [{ match: 'localhost', mode: 'auto', auto: true }] };

const autoOpenMessages = async (page) =>
  (await sentMessages(page)).filter((m) => m && m.type === 'obr-auto-open');

/* ------------------------------------------------------------- content gate */

test('auto-opens a forum topic page (prose + anchor block pass)', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text');
  expect(s.probesDone).toBe(1); // the prose check saw the post, so no waiting for the last probe
  expect(await autoOpenMessages(page)).toEqual([{ type: 'obr-auto-open', mode: 'text', pageKey: page.url() }]);
});

test('Smart pick never opens a forum index of long topic titles (the anchor-block gate)', async ({ page }) => {
  // 12 rows × ~22 words each pass a naive 200-word total, but no block reaches 80.
  await gotoFixture(page, 'forum-list.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).not.toBe('opened');
  expect(s.probesDone).toBe(4); // every probe ran and the gate held each time
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('a matching rule WITHOUT auto:true does nothing, ever', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html'); // a page that would pass the gate
  await seedSettings(page, { siteRules: [{ match: 'localhost', mode: 'text' }] });
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('no-rule');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('a path-scoped auto rule fires on its path and nowhere else', async ({ page }) => {
  const rules = {
    siteRules: [
      { match: 'localhost', mode: 'text' }, // whole-site rule, NOT auto
      { match: 'localhost/forum-*', mode: 'text', auto: true },
    ],
  };
  await gotoFixture(page, 'forum-topic.html'); // /forum-topic.html — inside the path rule
  await seedSettings(page, rules);
  await injectSentinel(page);
  expect((await waitSentinelDone(page)).outcome).toBe('opened');

  await gotoFixture(page, 'article.html'); // outside it — most-specific match has no auto
  await seedSettings(page, rules);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('no-rule');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('an images rule opens a lazy manga chapter with nothing decoded yet', async ({ page }) => {
  // All 12 pages are src-less data-src placeholders: naturalWidth is 0 everywhere, but
  // the laid-out boxes + lazy evidence must satisfy the image gate.
  await gotoFixture(page, 'manga-lazy.html');
  await seedSettings(page, AUTO_IMAGES);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('images');
  expect(s.probesDone).toBe(1); // the image check saw the placeholders on the first probe
  expect(await autoOpenMessages(page)).toEqual([{ type: 'obr-auto-open', mode: 'images', pageKey: page.url() }]);
});

test('an auto-mode rule resolves text-first (an article always wins)', async ({ page }) => {
  // Make BOTH gates pass on one page: the forum topic already clears the text gate;
  // add a lazy image set that would clear the image gate on its own.
  await gotoFixture(page, 'forum-topic.html');
  await page.evaluate(() => {
    for (let i = 0; i < 12; i++) {
      const img = document.createElement('img');
      img.setAttribute('loading', 'lazy');
      img.setAttribute('data-src', '/pic.png?i=' + i);
      img.width = 360; img.height = 480;
      document.body.appendChild(img);
    }
  });
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text'); // prose wins over a passing image gate
});

/* ------------------------------------------- Smart pick: what counts as an article, a picture page */

test.describe('Smart pick decides on', () => {
  const para = (n, i) => `<p>${`word${i} `.repeat(n)}</p>`;
  const paras = (k, n) => Array.from({ length: k }, (_, i) => para(n, i)).join('');
  const headlines = (k, n) => Array.from({ length: k }, (_, i) => `<li><a href="/${i}">${`word${i} `.repeat(n)}</a></li>`).join('');
  const pics = (k, attrs) => Array.from({ length: k }, (_, i) => `<img ${attrs} src="/pic.png?${i}">`).join('');
  const SMALL_BOX = 'loading="lazy"'; // no size of its own until it loads
  const FAR = '<div style="height: 9000px"></div>';
  const DOT = 'src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" '; // the loader's stand-in; the first src wins
  const lines = (k, tag) => Array.from({ length: k }, (_, i) => `<${tag}>${`word${i} `.repeat(14)}</${tag}>`).join('');
  const broken = (k) => Array.from({ length: k }, (_, i) => `word${i} `.repeat(14)).join('<br><br>');
  for (const [what, html, mode] of [
    ['an article of middling paragraphs', paras(5, 60) + paras(10, 30), 'text'],
    ['the same under 400 words', paras(6, 60), ''],
    ['a blog front page of excerpts', Array.from({ length: 12 }, (_, i) => `<article><h2><a href="/${i}">A post</a></h2>${para(55, i)}</article>`).join(''), ''],
    ['a thread of short comments', `<ul>${Array.from({ length: 12 }, (_, i) => `<li><div>someone</div><div>${para(45, i)}</div></li>`).join('')}</ul>`, ''],
    ['a page of long headlines', `<ul>${headlines(20, 60)}</ul>`, ''],
    ['paragraphs that are links around their text', headlines(12, 50).replace(/<(\/?)li>/g, '<$1p>'), ''],
    ['lazy pictures that take no room yet', FAR + pics(12, SMALL_BOX), 'images'],
    ['lazy pictures laid out too small for image mode', FAR + pics(12, 'loading="lazy" width="48" height="48"'), ''],
    ['lazy pictures whose address has no file ending', pics(12, DOT + 'data-src="/files/image?id=7"'), 'images'],
    ['lazy pictures whose address is a srcset', pics(12, DOT + 'data-srcset="/files/p.jpg 800w"'), 'images'],
    ['lazy pictures whose address is in an attribute of the site\'s own', pics(12, DOT + 'file="/files/p.jpg"'), 'images'],
    ['nine lazy pictures', FAR + pics(9, SMALL_BOX), ''],
    ['a list with some prose and pictures that take no room yet', paras(10, 25) + FAR + pics(20, SMALL_BOX), ''],
    // No paragraph worth counting, but one long stretch of text.
    ['a novel of one-line paragraphs', lines(80, 'p'), 'text'],
    ['the same with pictures', lines(80, 'p') + pics(12, 'loading="lazy" width="300" height="300"'), 'text'],
    ['a post of 420 words in one-line paragraphs', lines(30, 'p'), 'text'],
    ['one of 392 words', lines(28, 'p'), ''],
    ['text split by line breaks', `<div>${broken(80)}</div>`, 'text'],
    ['text in a table cell', `<table><tr><td><font>${broken(80)}</font></td></tr></table>`, 'text'],
    ['a plain block for each paragraph', `<div>${lines(80, 'div')}</div>`, 'text'],
    ['a list whose items keep their text in boxes of their own', lines(40, 'div').replace(/<div>.*?<\/div>/g, '<div>$&$&</div>'), ''],
    ['a list whose items hold text beside a box', lines(40, 'div').replace(/<div>(.*?)<\/div>/g, '<div>$1$1<div>more</div></div>'), ''],
    ['a table row of many short cells', `<table><tr>${lines(80, 'td')}</tr></table>`, ''],
    ['a long stretch of links', `<div>${lines(80, 'p').replace(/<p>(.*?)<\/p>/g, '<p><a href="/">$1</a></p>')}</div>`, ''],
    ['a long listing', `<pre>${lines(80, 'span')}</pre>`, ''],
    ['a long footer', `<footer>${lines(80, 'p')}</footer>`, ''],
    ['a short text among pieces the page hides', `<div>${lines(20, 'div')}${lines(80, 'div').replace(/<div>/g, '<div hidden>')}</div>`, ''],
    ['a short text with a hidden stretch inside it', `<div>${'word '.repeat(20)}<span style="display: none">${broken(40)}</span></div>`, ''],
    ['a stretch hidden by visibility', `<div style="visibility: hidden">${lines(40, 'div')}</div>`, ''],
    ['a stretch folded away in a closed <details>', `<details><summary>More</summary><div>${lines(40, 'p')}</div></details>`, ''],
    ['paragraphs that have no box of their own', `<div>${lines(40, 'p').replace(/<p>/g, '<p style="display: contents">')}</div>`, 'text'],
    ['a long notice nobody sees', `<div style="display: none">${lines(80, 'p')}</div>`, ''],
    ['pictures on a page with prose: reading mode, as the icon would', paras(10, 25) + pics(12, 'loading="lazy" width="300" height="300"'), 'text'],
  ]) {
    test(`${what} → ${mode || 'closed'}`, async ({ page }) => {
      await gotoFixture(page, 'manga-lazy.html');
      await page.evaluate((h) => { document.body.innerHTML = '<main>' + h + '</main>'; }, html);
      await seedSettings(page, AUTO_AUTO);
      await injectSentinel(page);
      const s = await waitSentinelDone(page);
      expect([s.outcome, s.mode]).toEqual(mode ? ['opened', mode] : ['gate', '']);
    });
  }
});

test('Smart pick holds a long stretch of text to the word limit in Options, as the icon does', async ({ page }) => {
  await gotoFixture(page, 'manga-lazy.html'); // enough pictures for image mode
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', '<div>' + 'word '.repeat(450) + '</div>'));
  await seedSettings(page, { ...AUTO_AUTO, autoTextMinWords: 500 });
  await injectSentinel(page);
  expect(await waitSentinelDone(page)).toMatchObject({ outcome: 'opened', mode: 'images' });
});

test('Smart pick lets an article whose pictures came first finish its text', async ({ page }) => {
  await gotoFixture(page, 'manga-lazy.html'); // its pictures are there from the start
  await page.evaluate(() => {
    const main = document.querySelector('main');
    main.insertAdjacentHTML('afterbegin', '<p>' + 'word '.repeat(90) + '</p>');
    // the rest of the article lands between the first look and the second
    setTimeout(() => main.insertAdjacentHTML('beforeend', '<p>' + 'word '.repeat(150) + '</p>'), 250);
  });
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page, { delays: [0, 600, 700, 800] });
  expect(await waitSentinelDone(page)).toMatchObject({ outcome: 'opened', mode: 'text' });
});

test('Smart pick opens a picture page with some text once the text has stopped growing', async ({ page }) => {
  await gotoFixture(page, 'manga-lazy.html');
  await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('afterbegin', '<p>' + 'word '.repeat(60) + '</p>'));
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  expect(await waitSentinelDone(page)).toMatchObject({ outcome: 'opened', mode: 'images', probesDone: 2 });
});

/* ------------------------------------------- the console line that explains a run */

test.describe('the console says why', () => {
  const listen = (page) => {
    const lines = [];
    page.on('console', (m) => { if (m.text().startsWith('[OpenBookReader] auto-open')) lines.push(m.text()); });
    return lines;
  };

  test('a page stayed closed, with what was counted and what was needed', async ({ page }) => {
    const lines = listen(page);
    await gotoFixture(page, 'forum-list.html');
    await page.evaluate(() => { // two pictures of the size that counts here, and a small one
      document.body.insertAdjacentHTML('beforeend', '<img loading="lazy" src="/pic.png?a" width="300" height="300"><img loading="lazy" src="/pic.png?b" width="300" height="300"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="300" height="300">');
    });
    const onPage = await page.evaluate(() => document.querySelectorAll('img').length);
    await seedSettings(page, AUTO_AUTO);
    await injectSentinel(page);
    await waitSentinelDone(page);
    const { words, maxBlock, run } = await page.evaluate(() => ({ ...OBR._proseStats(), run: OBR._textRun() }));
    await expect.poll(() => lines).toHaveLength(2);
    expect(lines[0]).toContain(`${words} words (needs 200), longest paragraph ${maxBlock} (needs 80), longest run of text ${run} (needs 400), `
      + `2 pictures of 120px or more (needs 10; ${onPage} on the page, 0 still loading)`);
    expect(lines[0]).toContain('Last look (4 of 4)');
    expect(lines[1]).toBe('[OpenBookReader] auto-open: grey mark on the toolbar icon; no note, this site already had one since the browser or the extension started');
  });

  for (const [reply, line] of [
    [{ ok: true, first: true }, 'grey mark on the toolbar icon, and a note at the bottom of the page for 5s'],
    [{ ok: false, why: 'the address changed meanwhile' }, 'could not mark the toolbar icon, the address changed meanwhile'],
    [undefined, 'could not mark the toolbar icon, the extension did not answer; refresh the page'],
  ]) {
    test(`what you were shown: ${line}`, async ({ page }) => {
      const lines = listen(page);
      await gotoFixture(page, 'forum-list.html');
      await seedSettings(page, AUTO_AUTO);
      await page.evaluate((reply) => { chrome.runtime.sendMessage = (m, cb) => cb(reply); }, reply);
      await injectSentinel(page);
      await expect.poll(() => lines[1]).toBe('[OpenBookReader] auto-open: ' + line);
      expect(await page.evaluate(() => !!document.getElementById('obr-auto-chip-host'))).toBe(!!(reply && reply.first));
    });
  }

  for (const [what, setUp, line, shown = 0] of [
    ['closed here before', (page) => page.evaluate(() => { OBR._autoSuppressed = new Set([location.origin + location.pathname]); }), 'you closed reading mode, or the message about it, on this page; a refresh allows it again'],
    ['a list page', (page) => page.evaluate(() => { document.head.insertAdjacentHTML('beforeend', '<script type="application/ld+json">{"@type":"CollectionPage"}</script>'); }), 'the page declares itself a list: CollectionPage', 1],
    ['an old copy of the extension', (page) => page.evaluate(() => { OBR._hadCtx = true; delete chrome.runtime.id; }), 'the extension was reloaded or updated since this page loaded; refresh the page'],
  ]) {
    test(`a page stayed closed: ${what}`, async ({ page }) => {
      const lines = listen(page);
      await gotoFixture(page, 'forum-list.html');
      await seedSettings(page, AUTO_AUTO);
      await page.evaluate(() => { globalThis.OBR = globalThis.OBR || {}; });
      await setUp(page);
      await injectSentinel(page);
      await waitSentinelDone(page);
      await page.waitForTimeout(200);
      expect(lines).toHaveLength(1 + shown);
      expect(lines[0]).toContain(line);
    });
  }

  test('a page opened, and when the extension then refused', async ({ page }) => {
    const lines = listen(page);
    await gotoFixture(page, 'forum-topic.html');
    await seedSettings(page, AUTO_TEXT);
    await page.evaluate(() => { chrome.runtime.sendMessage = (m, reply) => reply({ ok: false, why: 'the address changed meanwhile' }); });
    await injectSentinel(page);
    await waitSentinelDone(page);
    expect(lines).toEqual([
      expect.stringMatching(/^\[OpenBookReader\] auto-open → text on localhost\S*: \d+ words \(needs 200\)/),
      '[OpenBookReader] auto-open refused by the extension: the address changed meanwhile',
    ]);
  });
});

/* ------------------------------------------- Smart pick: image mode only with pictures in it */
// The sentinel decides before a page's pictures have come, so the engine asks for a few before it shows.
test.describe('an auto-open of image mode', () => {
  const PICTURE = { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480"/>' };
  const BOX = 'loading="lazy" width="360" height="480"';
  const list = (n, html) => Array.from({ length: n }, (_, i) => html(i)).join('');
  const far = '<p style="height: 20000px"></p>';
  // /files/blocked/ is cut off, as by an ad blocker, and /files/late/ after a moment; /files/slow/ never
  // answers; the rest are pictures.
  async function pageOf(page, rule, html) {
    await page.route('**/files/**', (r) => {
      const url = r.request().url();
      if (url.includes('/blocked/')) return r.abort('blockedbyclient');
      if (url.includes('/late/')) return new Promise((next) => setTimeout(next, 400)).then(() => r.abort('blockedbyclient'));
      if (!url.includes('/slow/')) return r.fulfill(PICTURE);
    });
    await gotoFixture(page, 'manga-lazy.html');
    await page.evaluate((h) => { document.querySelector('main').innerHTML = h; }, html);
    await seedSettings(page, rule);
    await injectAll(page);
  }
  const shown = (page) => page.evaluate(() => globalThis.OBR._diagGallery().active);
  const auto = (page) => page.evaluate(() => globalThis.OBR.openGallery({ trigger: 'auto' }));

  for (const [what, html] of [
    ['native lazy', list(12, (i) => `<img ${BOX} src="/files/blocked/${i}.png">`)],
    ['in a lazy attribute', list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}.png">`)],
    ['in a <picture>', list(12, (i) => `<picture><source srcset="/files/blocked/${i}.webp"><img ${BOX} src="/files/blocked/${i}.png"></picture>`)],
    ['under three logos that load', list(3, (i) => `<img width="360" height="480" src="/files/logo${i}.png">`) + list(12, (i) => `<img ${BOX} src="/files/blocked/${i}.png">`)],
    ['under a logo, before the page has tried them', '<img width="360" height="480" src="/files/logo.png">' + list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}.png">`)],
  ]) {
    test(`under Smart pick leaves a page of blocked pictures as it is: ${what}`, async ({ page }) => {
      await pageOf(page, AUTO_AUTO, html);
      const said = page.waitForEvent('console', (m) => m.text().includes('image mode not opened'));
      await auto(page);
      expect(await shown(page)).toBe(false);
      expect((await readState(page)).present).toBe(false);
      expect((await said).text()).toMatch(/the pictures here do not load|only \d+ of the 10 pictures needed/);
      await page.evaluate(() => globalThis.OBR.openGallery()); // by name it opens all the same
      expect(await shown(page)).toBe(true);
    });
  }

  test('under Smart pick stays away when your Hide rules take every picture', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} src="/files/ad/${i}.png">`));
    await page.evaluate(() => globalThis.OBR.saveHidden(globalThis.OBR.normalizeHost(location.href), ['localhost/files/ad/*']));
    await auto(page);
    expect(await shown(page)).toBe(false);
  });

  for (const [what, html] of [
    ['further down, under a row of blocked ads', list(10, (i) => `<img ${BOX} data-src="/files/blocked/ad${i}.png">`) + far + list(12, (i) => `<img ${BOX} src="/files/${i}.png">`)],
    // the size a tile would show, never the largest: here that one would fail
    ['offered in several sizes', list(12, (i) => `<img ${BOX} data-sizes="360px" data-srcset="/files/s${i}.png 400w, /files/blocked/l${i}.png 3000w">`)],
    ['whose sharper version is missing', far + list(12, (i) => `<img ${BOX} src="/files/${i}.png" srcset="/files/blocked/${i}.png 2x">`)],
    ['before a longer list of blocked ones', list(12, (i) => `<img width="360" height="480" src="/files/${i}.png">`) + list(20, (i) => `<img width="300" height="250" src="/files/blocked/${i}.png">`)],
    ['whose addresses the page has yet to fill in', list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}_{width}x.png">`)],
  ]) {
    test(`under Smart pick opens on good pictures ${what}`, async ({ page }) => {
      await pageOf(page, AUTO_AUTO, html);
      await auto(page);
      expect(await shown(page)).toBe(true);
    });
  }

  test('under Smart pick stays away when the page drops its pictures during the check', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} data-src="/files/slow/${i}.png">`));
    const asked = page.waitForRequest('**/files/slow/**'); // the check is under way
    await page.evaluate(() => { window.__auto = globalThis.OBR.openGallery({ trigger: 'auto' }); });
    await asked;
    await page.evaluate(() => { document.querySelector('main').textContent = ''; return window.__auto; });
    expect(await shown(page)).toBe(false);
  });

  test('under Smart pick opens on pictures that are only slow', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} src="/files/slow/${i}.png">`));
    await auto(page);
    expect(await shown(page)).toBe(true);
  });

  test('under a Gallery rule opens whatever the pictures do', async ({ page }) => {
    await pageOf(page, AUTO_IMAGES, list(12, (i) => `<img ${BOX} src="/files/blocked/${i}.png">`));
    await auto(page);
    expect(await shown(page)).toBe(true);
  });

  for (const [what, act, mode] of [['the image shortcut', () => globalThis.OBR.toggleGallery(), 'images'], ['the text shortcut', () => globalThis.OBR.toggle(), 'text']]) {
    test(`gives way to ${what} while it checks`, async ({ page }) => {
      await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} data-src="/files/slow/${i}.png">`));
      const asked = page.waitForRequest('**/files/slow/**');
      await page.evaluate(() => { window.__auto = globalThis.OBR.openGallery({ trigger: 'auto' }); });
      await asked;
      await page.evaluate(act);
      if (mode === 'text') await expect.poll(() => readState(page).then((s) => s.present && s.hostDisplay !== 'none')).toBe(true);
      else await expect.poll(() => shown(page), { timeout: 1000 }).toBe(true); // sooner than the check would end
      await page.evaluate(() => window.__auto);
      expect(await shown(page)).toBe(mode === 'images');
    });
  }

  // Before the check has begun, while the settings are still being read.
  for (const [what, first, then, want] of [
    ['auto-open, then the image shortcut', () => globalThis.OBR.openGallery({ trigger: 'auto' }), () => globalThis.OBR.toggleGallery(), 'images'],
    ['auto-open, then the icon', () => globalThis.OBR.openGallery({ trigger: 'auto' }), () => globalThis.OBR._autoToggle(), 'text'],
    ['the icon, then the image shortcut', () => globalThis.OBR._autoToggle(), () => globalThis.OBR.toggleGallery(), 'images'],
  ]) {
    test(`on a page of blocked pictures, the later trigger gets its answer: ${what}`, async ({ page }) => {
      await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}.png">`));
      await page.evaluate(([a, b]) => { (0, eval)(`(${a})()`); (0, eval)(`(${b})()`); }, [String(first), String(then)]);
      const up = () => page.evaluate(() => (globalThis.OBR._diagGallery().active ? 'images' : globalThis.OBR._diagReader().active ? 'text' : ''));
      await expect.poll(up).toBe(want);
      await page.waitForTimeout(400); // and nothing replaces it
      expect(await up()).toBe(want);
    });
  }

  test('never takes the page from a reader you opened', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} src="/files/${i}.png">`));
    await page.evaluate(() => globalThis.OBR.open());
    await auto(page);
    expect(await page.evaluate(() => [globalThis.OBR._diagReader().active, globalThis.OBR._diagGallery().active])).toEqual([true, false]);
  });

  // What the worker does with the sentinel's message, so the looks after the first are real ones.
  const wire = (page) => page.evaluate(() => {
    chrome.runtime.sendMessage = (m, reply) => {
      if (m.type !== 'obr-auto-open') return reply && reply();
      reply({ ok: true });
      (window.__asked = window.__asked || []).push(m.mode);
      if (m.mode === 'images') OBR.openGallery({ trigger: 'auto' }); else OBR.open({ trigger: 'auto' });
    };
  });
  const chipText = (page) => page.evaluate(() => document.getElementById('obr-auto-chip-host')?.shadowRoot.textContent || '');

  test('that finds no pictures asks once, then confirms the switch you just flipped', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}.png">`));
    await wire(page);
    await page.evaluate(() => { globalThis.OBR._justEnabled = true; });
    await injectSentinel(page);
    await expect.poll(() => chipText(page)).toContain('Auto-open is on for localhost');
    expect(await page.evaluate(() => [window.__asked, OBR._sentinelState.outcome])).toEqual([['images'], 'no-pictures']);
    expect(await shown(page)).toBe(false);
    await page.evaluate(() => { OBR._hideAutoChip(); history.pushState({}, '', '?next'); document.body.append('x'); }); // the next page here was not where you flipped it
    await expect.poll(() => page.evaluate(() => window.__asked.length)).toBe(2);
    await waitSentinelDone(page, 2);
    expect(await chipText(page)).toBe('');
  });

  test('looks again when the first pictures were not the kind image mode shows', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img class="avatar" ${BOX} src="/files/face${i}.png">`));
    await wire(page);
    await page.evaluate(() => { // the page's own pictures come once the first look has been turned down
      const said = console.info;
      console.info = (t) => { said(t); if (/image mode not opened/.test(t)) document.querySelector('main').insertAdjacentHTML('beforeend', Array.from({ length: 12 }, (_, i) => `<img width="360" height="480" src="/files/p${i}.png">`).join('')); };
    });
    await injectSentinel(page);
    await expect.poll(() => shown(page)).toBe(true);
    expect(await page.evaluate(() => window.__asked.length)).toBe(2);
  });

  test('stays away while the only candidates are still loading with no size', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(4, (i) => `<img width="360" height="480" src="/files/${i}.png">`) + list(12, (i) => `<img src="/files/slow/${i}.png">`));
    await auto(page);
    expect(await shown(page)).toBe(false); // twelve icons, for all anyone knows yet
  });

  test('leaves the choice to a click on the icon that came first', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, '');
    const html = list(12, (i) => `<img src="/files/late/${i}.png">`); // sizes unknown: the click waits for them
    const got = await page.evaluate(async (h) => {
      document.querySelector('main').innerHTML = h;
      const pick = globalThis.OBR._autoToggle();
      await globalThis.OBR.openGallery({ trigger: 'auto' });
      return pick;
    }, html);
    expect(got).toBe('text'); // the click still gets its answer: the reader
    await expect.poll(() => readState(page).then((s) => s.present && s.hostDisplay !== 'none')).toBe(true);
  });
});

/* ------------------------------------------- Reader / Gallery: the user's pick */

test('a Reader rule opens a list page too, once the settle window ends', async ({ page }) => {
  // The page passes no content check, so nothing says it has finished rendering: the
  // open waits for the last probe instead of firing on a half-built page.
  await gotoFixture(page, 'forum-list.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text');
  expect(s.probesDone).toBe(4);
  expect(await autoOpenMessages(page)).toEqual([{ type: 'obr-auto-open', mode: 'text', pageKey: page.url() }]);
});

test('a Reader rule opens a picture page on the first probe', async ({ page }) => {
  await gotoFixture(page, 'manga-lazy.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text'); // the rule's mode, never the gallery the page looks like
  expect(s.probesDone).toBe(1);
});

test('a Gallery rule opens a page that declares itself a list (no veto)', async ({ page }) => {
  await gotoFixture(page, 'meta-collection-pinned.html');
  await seedSettings(page, AUTO_IMAGES);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('images');
  expect(await autoOpenMessages(page)).toEqual([{ type: 'obr-auto-open', mode: 'images', pageKey: page.url() }]);
});

test('a Reader rule opens a post kept in one <div> split by <br> on the first probe', async ({ page }) => {
  // No <p> anywhere: only the <div>-aware count sees the post, and without it the open
  // would wait for the last probe.
  await gotoFixture(page, 'forum-div-post.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text');
  expect(s.probesDone).toBe(1);
});

test('a page with nothing to detect stays closed while a text box has focus', async ({ page }) => {
  // A late overlay would take the keys of someone already typing (a reply box, a search box).
  await gotoFixture(page, 'forum-list.html');
  await page.evaluate(() => {
    const t = document.createElement('textarea');
    document.body.appendChild(t);
    t.focus();
  });
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('typing');
  expect(s.probesDone).toBe(4);
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('a page whose content shows does not open over a focused text box, and opens once it loses focus', async ({ page }) => {
  // A search or reply page that focuses its box on load: opening there would hand the user's
  // keys to the reader (Space turns pages, P prints, T changes the theme).
  await gotoFixture(page, 'forum-topic.html');
  await page.evaluate(() => {
    const t = document.createElement('textarea');
    document.body.appendChild(t);
    t.focus();
  });
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page, { delays: [0, 400, 800, 1200] }); // room for the blur below
  // Blur after the first probe saw the focus: a later probe opens.
  await page.evaluate(() => new Promise((resolve) => {
    const iv = setInterval(() => {
      if (OBR._sentinelState.probesDone < 1) return;
      clearInterval(iv);
      document.activeElement.blur();
      resolve();
    }, 5);
  }));
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.probesDone).toBeGreaterThan(1);
});

test('a page whose content shows stays closed while its text box keeps focus', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await page.evaluate(() => {
    const t = document.createElement('textarea');
    document.body.appendChild(t);
    t.focus();
  });
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('typing');
  expect(s.probesDone).toBe(4);
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('a box focused inside a same-origin frame keeps the page closed; a focused cross-origin frame does not', async ({ page }) => {
  // A same-origin frame can be a reply editor, so what has focus inside it counts. A
  // cross-origin frame cannot be looked into, and the ones that take focus on load are ads and
  // consent boxes, so it does not block the open.
  // editor: 'textarea' | 'body' (a contenteditable body) | 'design' (designMode), focused inside.
  const focusIn = async (src, editor) => {
    await gotoFixture(page, 'forum-topic.html');
    await page.evaluate((u) => new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.onload = () => resolve();
      if (u) f.src = u; else f.srcdoc = '<body><p>reply</p></body>';
      document.body.appendChild(f);
    }), src);
    const frame = page.frames().find((fr) => fr !== page.mainFrame());
    await frame.evaluate((kind) => {
      if (kind === 'design') { document.designMode = 'on'; document.body.focus(); return; }
      if (kind === 'body') { document.body.contentEditable = 'true'; document.body.focus(); return; }
      document.body.appendChild(document.createElement('textarea'));
    }, editor);
    // A real click, not a scripted focus(): on Linux a cross-origin frame's script cannot pull
    // focus to itself without a user gesture, so the page's activeElement would stay <body>.
    if (editor === 'textarea') await frame.locator('textarea').click();
    await expect.poll(() => page.evaluate(() => document.activeElement.tagName)).toBe('IFRAME');
    await seedSettings(page, AUTO_TEXT);
    await injectSentinel(page, { delays: [0] });
    return (await waitSentinelDone(page)).outcome;
  };
  expect(await focusIn(null, 'textarea')).toBe('typing');
  expect(await focusIn(null, 'body')).toBe('typing');
  expect(await focusIn(null, 'design')).toBe('typing');
  expect(await focusIn('http://127.0.0.1:5099/forum-list.html', 'textarea')).toBe('opened');
});

test('the typing check holds even when the content shows up on the last probe', async ({ page }) => {
  // A one-probe schedule makes the first probe the last: the post passes the prose check,
  // and the focused box must still win.
  await gotoFixture(page, 'forum-topic.html');
  await page.evaluate(() => {
    const t = document.createElement('textarea');
    document.body.appendChild(t);
    t.focus();
  });
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page, { delays: [0] });
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('typing');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('Smart pick keeps the narrow count: a CJK footer notice in a <div> does not make an index an article', async ({ page }) => {
  // Read as a <div>'s own text, the notice alone clears the 80-word anchor (one word per CJK
  // character) on top of the index's 200 words of titles. Only Reader/Gallery timing may
  // use that wide count.
  await gotoFixture(page, 'forum-list.html');
  await page.evaluate(() => {
    const footer = document.createElement('div');
    footer.className = 'footer-notice';
    footer.textContent = '本站所有帖子仅代表作者个人观点，与本站立场无关。'.repeat(6);
    document.body.appendChild(footer);
  });
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).not.toBe('opened');
  expect(await autoOpenMessages(page)).toEqual([]);
});

/* ------------------------------------------------------------- metadata veto */

test('a declared CollectionPage vetoes a gate-passing index (pinned-announcement hole)', async ({ page }) => {
  await gotoFixture(page, 'meta-collection-pinned.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('vetoed');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('carousel Articles nested under itemListElement do NOT suspend the veto', async ({ page }) => {
  await gotoFixture(page, 'meta-carousel-list.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('vetoed');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('og:type=article plays no role — the list veto holds', async ({ page }) => {
  await gotoFixture(page, 'meta-og-sloppy.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('vetoed');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('NewsArticle + BreadcrumbList MUST open (exact-@type matching, @graph, arrays)', async ({ page }) => {
  await gotoFixture(page, 'meta-news-breadcrumb.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
  expect(s.mode).toBe('text');
});

test('a short post declaring DiscussionForumPosting stays closed — claims never lower the bar', async ({ page }) => {
  await gotoFixture(page, 'meta-short-post.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).not.toBe('opened');
  expect(await autoOpenMessages(page)).toEqual([]);
});

/* --------------------------------------------------- suppression + SPA re-arm */

test('suppression is per exact page (query included) and survives SPA navigation back', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  expect((await waitSentinelDone(page, 1)).outcome).toBe('opened');

  // The user dismisses reading mode here (what a user-initiated close() records), then
  // SPA-navigates to ANOTHER topic on the same pathname — phpBB-style ?t= routing. The
  // sentinel re-arms off the URL compare (the DOM mutation is what trips the observer)
  // and must open again: one Esc must not
  // silence the whole forum.
  await page.evaluate(() => {
    OBR._autoSuppress();
    history.pushState({}, '', '/forum-topic.html?t=2');
    document.body.appendChild(document.createElement('div'));
  });
  expect((await waitSentinelDone(page, 2)).outcome).toBe('opened');
  expect(await autoOpenMessages(page)).toHaveLength(2);
  expect((await autoOpenMessages(page))[1].pageKey).toBe(page.url());

  // SPA back to the DISMISSED page: suppressed for the rest of the page session.
  await page.evaluate(() => {
    history.pushState({}, '', '/forum-topic.html');
    document.body.appendChild(document.createElement('div'));
  });
  const s = await waitSentinelDone(page, 3);
  expect(s.outcome).toBe('suppressed');
  expect(await autoOpenMessages(page)).toHaveLength(2); // no third open
});

test('the sentinel retries a stale open after a query-only replacement', async ({ page }) => {
  await gotoFixture(page, 'illustrated-article.html?chapter=1');
  await seedSettings(page, AUTO_TEXT);
  const initial = page.url();
  const replacement = new URL('?chapter=2', initial).href;
  await page.evaluate((url) => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (message, callback) => {
      if (message.type !== 'obr-auto-open') return send(message, callback);
      send(message, () => {});
      if (location.href !== url) history.replaceState(null, '', url);
      callback({ ok: false });
    };
  }, replacement);
  await injectSentinel(page);
  await expect.poll(async () => (await autoOpenMessages(page)).map(({ pageKey }) => pageKey))
    .toEqual([initial, replacement]);
});

test('a page you closed stays closed while it rewrites its address as you scroll; a topic click still opens', async ({ page }) => {
  // A list that loads more as you scroll swaps ?page=N in place (replaceState). Its footer
  // notice passes the check that times a Reader open, so a rewritten page would reopen at its
  // first probe: only the carried suppression keeps it closed.
  await gotoFixture(page, 'forum-list.html');
  await page.evaluate(() => {
    const footer = document.createElement('div');
    footer.textContent = '本站所有帖子仅代表作者个人观点，与本站立场无关。'.repeat(6);
    document.body.appendChild(footer);
  });
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  expect((await waitSentinelDone(page, 1)).outcome).toBe('opened');

  const rewrite = (url, arm) => page.evaluate((u) => {
    history.replaceState({}, '', u);
    document.body.appendChild(document.createElement('div'));
  }, url).then(() => waitSentinelDone(page, arm));
  await page.evaluate(() => OBR._autoSuppress()); // the user closes it
  expect((await rewrite('/forum-list.html?page=2', 2)).outcome).toBe('suppressed');
  expect((await rewrite('/forum-list.html?page=3', 3)).outcome).toBe('suppressed');

  // An in-page anchor adds a history entry but keeps the page; the next rewrite still carries.
  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener('hashchange', () => resolve(), { once: true });
    location.hash = '#comments';
  }));
  expect((await rewrite('/forum-list.html?page=4', 4)).outcome).toBe('suppressed');

  // A click into a topic adds a history entry: a new page, so it opens.
  const topic = (t) => page.evaluate((u) => {
    history.pushState({}, '', u);
    const p = document.createElement('p');
    p.textContent = 'word '.repeat(260);
    document.body.appendChild(p);
  }, `/forum-topic.html?t=${t}`);
  await topic(9);
  expect((await waitSentinelDone(page, 5)).outcome).toBe('opened');

  // Back to the closed list, then another topic: after Back a push replaces the forward entry
  // (history.length does not grow), yet it is a new page and opens.
  await page.evaluate(() => history.back());
  expect((await waitSentinelDone(page, 6)).outcome).toBe('suppressed');
  await topic(10);
  expect((await waitSentinelDone(page, 7)).outcome).toBe('opened');
  expect(await autoOpenMessages(page)).toHaveLength(3);
});

test('a rewrite the sentinel never re-armed on still carries: Back to it stays closed', async ({ page }) => {
  // The address is rewritten and a topic clicked before any re-arm could see the rewrite, so
  // the carry has to happen at the rewrite itself.
  await gotoFixture(page, 'forum-list.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  expect((await waitSentinelDone(page, 1)).outcome).toBe('opened');
  await page.evaluate(() => {
    OBR._autoSuppress(); // the user closes it
    history.replaceState({}, '', '/forum-list.html?page=2');
    history.pushState({}, '', '/forum-topic.html?t=3');
    const p = document.createElement('p');
    p.textContent = 'word '.repeat(260);
    document.body.appendChild(p);
  });
  expect((await waitSentinelDone(page, 2)).outcome).toBe('opened');
  await page.evaluate(() => history.back());
  expect((await waitSentinelDone(page, 3)).outcome).toBe('suppressed');
});

test('back to a page you never closed opens again: another history entry never inherits a closed page', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  expect((await waitSentinelDone(page, 1)).outcome).toBe('opened');

  // Into another topic, which the user closes; then Back, to an entry of its own.
  await page.evaluate(() => {
    history.pushState({}, '', '/forum-topic.html?t=2');
    document.body.appendChild(document.createElement('div'));
  });
  expect((await waitSentinelDone(page, 2)).outcome).toBe('opened');
  await page.evaluate(() => { OBR._autoSuppress(); history.back(); });
  expect((await waitSentinelDone(page, 3)).outcome).toBe('opened');
  expect(await autoOpenMessages(page)).toHaveLength(3);
});

test('a hash-only change does NOT re-arm the sentinel (settle window survives a scroll-spy)', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectSentinel(page);
  const s1 = await waitSentinelDone(page, 1);
  expect(s1.outcome).toBe('opened');
  const armsBefore = s1.armCount;

  // A scroll-spy / in-page anchor rewriting only location.hash must not re-arm (the
  // re-arm key leaves out a hash that is no path) — otherwise a hash-churning page
  // would perpetually reset the 0–5s window and never open.
  await page.evaluate(() => { location.hash = '#section-2'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => OBR._sentinelState.armCount)).toBe(armsBefore);
});

// A site that routes by the hash (#/post/7) changes nothing else in its address, and draws the new
// page a moment after the event that announces it.
test('a hash that is a path is a page of its own: judged once drawn, closed and kept on its own', async ({ page }) => {
  await gotoFixture(page, 'forum-list.html');
  await page.evaluate(() => {
    const list = document.body.innerHTML, post = '<p>' + 'word '.repeat(260) + '</p>';
    window.addEventListener('hashchange', () => setTimeout(() => { document.body.innerHTML = location.hash.includes('/post/') ? post : list; }, 60));
  });
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page);
  const go = async (hash, arm) => { await page.evaluate((h) => { location.hash = h; }, hash); return (await waitSentinelDone(page, arm)).outcome; };
  expect((await waitSentinelDone(page, 1)).outcome).toBe('gate');
  expect(await go('#/post/1', 2)).toBe('opened');
  expect((await autoOpenMessages(page)).map((m) => m.pageKey)).toEqual([page.url()]);
  await page.evaluate(() => OBR._autoSuppress()); // the user closes post 1
  expect(await go('#/list', 3)).toBe('gate'); // not judged on the post still showing
  expect(await go('#!/post/2', 4)).toBe('opened');
  expect(await go('#/post/1', 5)).toBe('suppressed');
});

// The address changes at once and the page follows: a look in between has the old page on screen.
// Each case acts as the last look reads the settings, the moment before it judges.
test.describe('a look between a new address and its page', () => {
  const NEW = `document.body.innerHTML = '<p>new page ' + 'word '.repeat(260) + '</p>';`;
  for (const [what, act, on] of [
    ['waits for the page', `history.pushState({}, '', '?p=2'); setTimeout(() => { ${NEW} }, 100);`, 'new page'],
    ['goes on when the address comes back', `const u = location.href; history.pushState({}, '', '?p=2'); setTimeout(() => history.replaceState({}, '', u), 50);`, 'old page'],
    ['goes on when only the address changed', `history.replaceState({}, '', '?at=' + Math.random());`, 'old page'],
  ]) {
    test(what, async ({ page }) => {
      await gotoFixture(page, 'forum-list.html');
      await page.evaluate(() => { document.body.innerHTML = '<p>old page</p>'; });
      await seedSettings(page, AUTO_TEXT); // a Reader rule: the last look opens whatever is there
      await injectSentinel(page, { delays: [0, 60, 140, 1500] });
      await page.evaluate((code) => {
        const send = chrome.runtime.sendMessage, load = OBR.loadSettings;
        window.__opened = [];
        chrome.runtime.sendMessage = (m, ...rest) => { if (m.type === 'obr-auto-open') window.__opened.push(document.body.innerText.slice(0, 8)); return send(m, ...rest); };
        OBR.loadSettings = (...a) => { if (OBR._sentinelState.probesDone === 3 && !window.__acted) { window.__acted = true; new Function(code)(); } return load(...a); };
      }, act);
      await expect.poll(() => page.evaluate(() => window.__opened)).toEqual([on]);
      expect(await page.evaluate(() => window.__acted)).toBe(true);
    });
  }
});

test('an already-open overlay stops the ladder (never yank a live overlay)', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectAll(page); // the user is already reading (manual open)
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => {
    const h = document.getElementById('obr-host');
    return !!h && getComputedStyle(h).display !== 'none';
  })).toBe(true);

  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('overlay-open');
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('a hidden tab defers probing until it becomes visible', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);

  // A genuinely backgrounded tab isn't drivable in headless=new (bringToFront doesn't
  // occlude the other page), so shadow document.hidden and hand-fire visibilitychange —
  // exactly the two signals the sentinel consumes. The real-tab behavior rides the
  // manual checklist (docs/auto-open-spec.md §10).
  await page.evaluate(() => {
    window.__obrHidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__obrHidden });
  });
  await injectSentinel(page);
  await page.waitForTimeout(500); // the whole fast schedule would have elapsed by now
  expect(await page.evaluate(() => OBR._sentinelState.done)).toBe(false);
  expect(await page.evaluate(() => OBR._sentinelState.probesDone)).toBe(0); // zero probes behind the user's back

  await page.evaluate(() => {
    window.__obrHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const s = await waitSentinelDone(page);
  expect(s.outcome).toBe('opened');
});

/* -------------------------------------------------- enable-time confirmation */

test('the enable flow shows a confirmation chip when the enabling page does not qualify', async ({ page }) => {
  await gotoFixture(page, 'forum-list.html'); // the user enabled from a LIST page
  await seedSettings(page, AUTO_AUTO);
  await page.evaluate(() => { (globalThis.OBR = globalThis.OBR || {})._justEnabled = true; });
  await injectSentinel(page);
  const s = await waitSentinelDone(page);
  expect(s.outcome).not.toBe('opened');

  const chip = await page.evaluate(() => {
    const host = document.getElementById('obr-auto-chip-host');
    return host ? host.shadowRoot.textContent : null;
  });
  expect(chip).toContain('Auto-open is on for localhost'); // wrongly opening would be the exact false positive the ladder prevents
  expect(await autoOpenMessages(page)).toEqual([]);
});

test('an ordinary (registered) load never shows the confirmation chip', async ({ page }) => {
  await gotoFixture(page, 'forum-list.html');
  await seedSettings(page, AUTO_AUTO);
  await injectSentinel(page); // no _justEnabled flag
  await waitSentinelDone(page);
  expect(await page.evaluate(() => !!document.getElementById('obr-auto-chip-host'))).toBe(false);
});

/* ------------------------------------------------- while it is still looking */

test.describe('while auto-open has looks left on a page', () => {
  const SLOW = { delays: [0, 700, 1400, 2100] };
  const chip = (page) => page.locator('#obr-auto-chip-host');
  const up = (page) => page.evaluate(() => document.getElementById('obr-auto-chip-host')?.shadowRoot.querySelector('.msg').textContent || '');
  const press = (page, sel) => page.evaluate((sel) => document.getElementById('obr-auto-chip-host').shadowRoot.querySelector(sel).click(), sel);
  const start = async (page, { file = 'forum-list.html', rule = AUTO_AUTO, setUp } = {}) => {
    await gotoFixture(page, file);
    await seedSettings(page, rule);
    if (setUp) await page.evaluate(setUp);
    await injectSentinel(page, SLOW);
  };

  test('a message says so, with a bar that is full at the last look, and goes when nothing opens', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('Open Book is checking this page…');
    expect(await page.evaluate(() => {
      const bar = document.getElementById('obr-auto-chip-host').shadowRoot.querySelector('.bar');
      const [a] = bar.getAnimations();
      return [a.effect.getTiming().duration, bar.getBoundingClientRect().height > 0];
    })).toEqual([2100, true]);
    expect((await waitSentinelDone(page)).outcome).toBe('gate');
    await expect.poll(() => up(page)).toBe('');
  });

  // Asking image mode for its opinion injects the engine, whose first file is settings.js again.
  test('it goes at the last look even after the engine was injected under it', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('checking');
    await injectAll(page);
    await waitSentinelDone(page);
    await expect.poll(() => up(page)).toBe('');
  });

  test('it goes while the tab is hidden, and is back with the time that is left', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('checking');
    const hide = (on) => page.evaluate((on) => { Object.defineProperty(document, 'hidden', { configurable: true, value: on }); document.dispatchEvent(new Event('visibilitychange')); }, on);
    await hide(true);
    await expect.poll(() => up(page)).toBe('');
    expect(await page.evaluate(() => OBR._sentinelState.done)).toBe(false);
    await hide(false);
    await expect(chip(page)).toContainText('checking');
    expect(await page.evaluate(() => document.getElementById('obr-auto-chip-host').shadowRoot.querySelector('.bar').getAnimations()[0].effect.getTiming().duration)).toBeLessThan(2100);
  });

  test('a page that opens at the first look shows none', async ({ page }) => {
    await start(page, { file: 'forum-topic.html' });
    expect((await waitSentinelDone(page)).probesDone).toBe(1);
    await page.waitForTimeout(300);
    expect(await up(page)).toBe('');
  });

  test('Open now does what a click on the icon does', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('Open now');
    await press(page, '.stop');
    expect(await up(page)).toBe('');
    expect(await sentMessages(page)).toContainEqual({ type: 'obr-open-skipped', pageKey: page.url() });
  });

  test('closing it keeps the page closed, even once the article is there', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('checking');
    await press(page, '.x');
    await page.evaluate(() => { document.body.innerHTML = '<p>' + 'word '.repeat(260) + '</p>'; });
    expect((await waitSentinelDone(page)).outcome).toBe('suppressed');
    expect(await autoOpenMessages(page)).toEqual([]);
    expect(await up(page)).toBe('');
  });

  test('none while a text box is in use, which keeps the page closed', async ({ page }) => {
    await start(page, { rule: AUTO_TEXT, setUp: () => { document.body.insertAdjacentHTML('afterbegin', '<textarea id="t"></textarea>'); document.getElementById('t').focus(); } });
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => OBR._sentinelState.probesDone)).toBe(1); // it is looking
    expect(await up(page)).toBe('');
  });

  test('an app-style page that moves on takes it along', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('checking');
    await page.evaluate(() => { history.pushState({}, '', '/topic/2'); document.body.innerHTML = '<p>' + 'word '.repeat(260) + '</p>'; });
    expect((await waitSentinelDone(page, 2)).outcome).toBe('opened');
    expect(await up(page)).toBe('');
  });

  test('a shared link waiting on the same page has the word: it will open', async ({ page }) => {
    await start(page);
    await expect(chip(page)).toContainText('checking');
    await page.evaluate(() => { OBR._showAutoChip('waiting', 5000); OBR._showAutoChip('checking', 5000); OBR._showAutoChip('skipped'); });
    expect(await up(page)).toBe('Reading mode opens when the article is ready…');
    await waitSentinelDone(page);
    await page.waitForTimeout(200);
    expect(await up(page)).toBe('Reading mode opens when the article is ready…');
    // The site's one note is not spent on a page that opens.
    expect((await sentMessages(page)).filter((m) => m.type === 'obr-auto-skipped')).toEqual([expect.objectContaining({ note: false })]);
  });
});

/* ------------------------------------------------- a page left closed says so */

test.describe('a page Smart pick left closed', () => {
  // The worker's half (the mark itself, which page of a site is the first) is in extension-load.spec.js.
  const answer = (page, first) => page.evaluate((first) => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (m, cb) => {
      if (m.type !== 'obr-auto-skipped') return send(m, cb);
      window.__obrMsgs.push(m);
      cb({ ok: true, first: first && m.note });
      if (m.note) first = false; // once per site, as the worker answers
    };
  }, first);
  const told = async (page) => (await sentMessages(page)).filter((m) => m && /-skipped$/.test(m.type));
  const note = (page) => page.evaluate(() => document.getElementById('obr-auto-chip-host')?.shadowRoot.querySelector('.msg').textContent || '');
  const NOTE = "Not opened automatically: this doesn't look like an article or a picture page.";
  const closedPage = async (page, { first = true, setUp } = {}) => {
    await gotoFixture(page, 'forum-list.html');
    await seedSettings(page, AUTO_AUTO);
    await answer(page, first);
    if (setUp) await page.evaluate(setUp);
    await injectSentinel(page);
    return waitSentinelDone(page);
  };

  test('marks the icon, and the first one on a site shows a note that can open it', async ({ page }) => {
    await closedPage(page);
    const pageKey = page.url();
    await expect.poll(() => note(page)).toBe(NOTE);
    expect(await told(page)).toEqual([{ type: 'obr-auto-skipped', pageKey, note: true }]);
    await page.evaluate(() => document.getElementById('obr-auto-chip-host').shadowRoot.querySelector('.stop').click());
    expect(await note(page)).toBe('');
    expect((await told(page))[1]).toEqual({ type: 'obr-open-skipped', pageKey });
  });

  test('shows no note after the first one on a site', async ({ page }) => {
    await closedPage(page, { first: false });
    await expect.poll(() => told(page)).toHaveLength(1);
    await page.waitForTimeout(200);
    expect(await note(page)).toBe('');
  });

  for (const [what, setUp, sent] of [
    ['declares itself a list: the mark alone', () => { document.head.insertAdjacentHTML('beforeend', '<script type="application/ld+json">{"@type":"CollectionPage"}</script>'); }, [false]],
    ['was just switched on here: the mark beside the confirmation', () => { (globalThis.OBR = globalThis.OBR || {})._justEnabled = true; }, [false]],
    ['has the reader opening on it already: the mark, no note over the text', () => { (globalThis.OBR = globalThis.OBR || {})._diagReader = () => ({ opening: true }); }, [true]],
    ['was closed by you before: nothing', () => { (globalThis.OBR = globalThis.OBR || {})._autoSuppressed = new Set([location.origin + location.pathname]); }, []],
  ]) {
    test(`that ${what}`, async ({ page }) => {
      await closedPage(page, { setUp });
      await page.waitForTimeout(200);
      expect((await told(page)).map((m) => m.note)).toEqual(sent);
      expect(await note(page)).not.toBe(NOTE);
    });
  }

  test('under a Reader rule, for a text box in use: nothing', async ({ page }) => {
    await gotoFixture(page, 'forum-list.html');
    await seedSettings(page, AUTO_TEXT);
    await answer(page, true);
    await page.evaluate(() => { document.body.insertAdjacentHTML('afterbegin', '<textarea id="t"></textarea>'); document.getElementById('t').focus(); });
    await injectSentinel(page);
    expect((await waitSentinelDone(page)).outcome).toBe('typing');
    await page.waitForTimeout(200);
    expect(await told(page)).toEqual([]);
  });

  test('takes the mark and the note back when an app-style page moves on', async ({ page }) => {
    await closedPage(page);
    await expect.poll(() => note(page)).toBe(NOTE);
    await page.evaluate(() => { history.pushState({}, '', '/forum-list.html?page=2'); document.body.append('more'); });
    await expect.poll(async () => (await told(page))[1]).toEqual({ type: 'obr-auto-skipped', off: true });
    expect(await note(page)).not.toBe(NOTE); // the new page is looked at afresh, and says so
  });

  test('gets its mark back when Back brings it from memory', async ({ page }) => {
    await closedPage(page);
    await expect.poll(() => told(page)).toHaveLength(1);
    await page.evaluate(() => { for (const persisted of [false, true]) window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted })); });
    expect(await told(page)).toEqual([expect.objectContaining({ note: true }), { type: 'obr-auto-skipped', pageKey: page.url(), note: false }]);
  });

  for (const [mode, open] of [['reading', 'open'], ['image', 'openGallery']]) {
    test(`loses its note when you open ${mode} mode`, async ({ page }) => {
      await gotoFixture(page, 'images.html');
      await injectAll(page);
      await page.evaluate(() => OBR._showAutoChip('skipped'));
      expect(await note(page)).toBe(NOTE);
      await page.evaluate((open) => OBR[open](), open);
      await expect.poll(() => note(page)).toBe('');
    });
  }
});

/* ------------------------------------------------------- engine integration */

test('open({trigger:"auto"}) says so in the status pill with its Stop; a manual open does not', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectAll(page);
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
  const auto = await readStatus(page);
  expect(auto.shown).toBe(true);
  expect(auto.label).toContain('Opened automatically — Esc closes'); // the escape stays on screen
  expect(auto.acts).toEqual(['stop-auto']);
  // While the reader is open it raises no page-level chip: that would stack over the reader's own status.
  expect(await page.evaluate(() => !!document.getElementById('obr-auto-chip-host'))).toBe(false);

  await page.evaluate(() => OBR.close());
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(2);
  const manual = await readStatus(page);
  expect(manual.label).not.toContain('Opened automatically');
  expect(manual.acts).not.toContain('stop-auto');
});

// The page is the user's again: nothing about auto-open stays on it, though the rule is still on.
test('closing an auto-opened reader untouched leaves nothing on the page, not even a rating ask', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await makeAskDue(page);
  await injectAll(page);
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
  await page.keyboard.press('Escape');
  await expectNoChip(page, 'obr-host');
});

test('closing the reader takes down the chip auto-open put over it', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await injectAll(page);
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
  // Auto-open switched on while reading: the sentinel confirms it over the open reader.
  await seedSettings(page, AUTO_TEXT);
  await page.evaluate(() => { OBR._justEnabled = true; });
  await injectSentinel(page);
  expect((await waitSentinelDone(page)).outcome).toBe('overlay-open');
  await expect(page.locator('#obr-auto-chip-host')).toContainText('Auto-open is on for localhost');
  await page.keyboard.press('Escape');
  await expectNoChip(page, 'obr-host');
});

test('closing an auto-opened image mode takes its chip with it', async ({ page }) => {
  await gotoFixture(page, 'illustrated-article.html');
  await seedSettings(page, AUTO_IMAGES);
  await injectAll(page);
  await page.evaluate(() => OBR.openGallery({ trigger: 'auto' }));
  await expect(page.locator('#obr-auto-chip-host')).toContainText('Opened automatically');
  await page.keyboard.press('Escape');
  await expectNoChip(page, 'obr-gallery-host');
});

// Choosing the content is reading it.
test('closing an auto-open after choosing its content may bring the rating ask', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await seedSettings(page, AUTO_TEXT);
  await makeAskDue(page);
  await injectAll(page);
  await page.evaluate(() => OBR.savePick(OBR.normalizeHost(location.href), 'article'));
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toContain('fullpage');
  // Use full page: the session may now ask like a manual one, and it stays an un-stopped auto-open.
  await clickStatusAction(page, 'fullpage');
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toEqual(['stop-auto']);
  await page.evaluate(() => OBR.close());
  await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-engage-chip-host'))).toBe(true);
  expect(await page.evaluate(() => !!document.getElementById('obr-auto-chip-host'))).toBe(false);
});

const makeAskDue = (page) => page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_engage: {} }, () =>
  chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res))));

// A chip can arrive after a storage read, so its absence is only seen after a wait: the mode
// is closed (the landmark), then a wrongly shown chip gets time to land.
async function expectNoChip(page, host) {
  expect(await page.evaluate((id) => document.getElementById(id).style.display, host)).toBe('none');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => ['obr-auto-chip-host', 'obr-engage-chip-host'].filter((id) => document.getElementById(id)))).toEqual([]);
}

// The chip's Stop RELAYS to the service worker instead of clearing the flag in-page: a content
// script cannot call permissions.remove, so clearing locally would drop `auto` while keeping the
// site grant — and the chip shares its verb ("Stop auto-opening") with the context-menu item,
// which does release. What the content script owns is the relay; the clear-plus-release itself
// is the SW's, covered against the REAL worker in extension-load.spec.js.
test('the status pill Stop relays to the service worker (which owns clear + release)', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, { siteRules: [{ match: 'localhost', mode: 'text', auto: true }] });
  await injectAll(page);
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toContain('stop-auto');

  await clickStatusAction(page, 'stop-auto');
  await expect
    .poll(() => page.evaluate(() => (window.__obrMsgs || []).map((m) => m && m.type)))
    .toContain('obr-stop-auto');
  // The relay carries no URL: the SW reads the SENDER's own url, so a page cannot name a
  // different site to switch auto-open off for.
  const relay = await page.evaluate(() =>
    (window.__obrMsgs || []).find((m) => m && m.type === 'obr-stop-auto'));
  expect(Object.keys(relay)).toEqual(['type']);
  // A Stop that has run is not offered again (a second press could only answer "nothing to stop").
  await expect.poll(() => readStatus(page).then((st) => st.acts)).not.toContain('stop-auto');
});

test('Stop reports a failed save and can retry when another control already stopped auto-open', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectAll(page);
  await page.evaluate(async () => {
    const send = chrome.runtime.sendMessage;
    const responses = [{ ok: false }, { ok: null }];
    chrome.runtime.sendMessage = (msg, cb) => {
      if (msg.type === 'obr-stop-auto') return cb(responses.shift());
      return send(msg, cb);
    };
    await OBR.open({ trigger: 'auto' });
  });
  await page.clock.install();
  await clickStatusAction(page, 'stop-auto');
  await expect.poll(() => readStatus(page).then((st) => st.label)).toBe("Couldn't save — try again");
  await page.clock.fastForward(6000);
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toContain('stop-auto');
  await clickStatusAction(page, 'stop-auto');
  await expect.poll(() => readStatus(page).then((st) => st.acts)).not.toContain('stop-auto');
  expect((await readStatus(page)).label).not.toBe("Couldn't save — try again");
});

for (const [open, host] of [['open', '#obr-host'], ['openGallery', '#obr-gallery-host']]) {
  test(`a route change during the settings read cancels a delayed auto ${open}, while a manual open works`, async ({ page }) => {
    await gotoFixture(page, 'illustrated-article.html');
    await injectAll(page);
    await page.evaluate(async (method) => {
      const load = OBR.loadSettings;
      const settings = await load();
      let finishRead;
      OBR.loadSettings = () => new Promise((resolve) => { finishRead = resolve; });
      try {
        const pending = OBR[method]({ trigger: 'auto' });
        history.pushState(null, '', '?chapter=2');
        finishRead(settings);
        await pending;
      } finally {
        OBR.loadSettings = load;
      }
    }, open);
    const isShown = () => page.evaluate((id) => {
      const overlay = document.querySelector(id);
      return !!overlay && getComputedStyle(overlay).display !== 'none';
    }, host);
    expect(await isShown()).toBe(false);
    await page.evaluate((method) => OBR[method](), open);
    expect(await isShown()).toBe(true);
  });

  test(`manual ${open} on a new route can open while an earlier auto settings read is pending`, async ({ page }) => {
    await gotoFixture(page, 'illustrated-article.html');
    await injectAll(page);
    const shown = await page.evaluate(async ({ open, host }) => {
      const load = OBR.loadSettings;
      const settings = await load();
      let release;
      const held = new Promise((resolve) => { release = () => resolve(settings); });
      OBR.loadSettings = () => held;
      const pending = OBR[open]({ trigger: 'auto' });
      OBR.loadSettings = load;
      const isShown = () => {
        const overlay = document.querySelector(host);
        return !!overlay && getComputedStyle(overlay).display !== 'none';
      };
      history.pushState(null, '', '?chapter=2');
      let beforeRelease;
      try {
        await OBR[open]();
        beforeRelease = isShown();
      } finally {
        release();
        await pending;
      }
      return [beforeRelease, isShown()];
    }, { open, host });
    expect(shown).toEqual([true, true]);
  });
}

test('the auto reader discards an attempt that leaves its route during the saved-pick read', async ({ page }) => {
  await gotoFixture(page, 'illustrated-article.html');
  await injectAll(page);
  const positionReads = await page.evaluate(async () => {
    const routeA = location.href;
    const articleA = document.querySelector('article');
    const articleB = articleA.cloneNode(true);
    articleB.querySelector('p:not(.byline)').prepend('Other article marker. ');
    let pickStarted, releasePick;
    const started = new Promise((resolve) => { pickStarted = resolve; });
    OBR.loadPick = () => new Promise((resolve) => {
      releasePick = resolve;
      pickStarted();
    });
    const keys = [];
    OBR.loadPositionEntry = async (key) => {
      keys.push(key);
      // If the reader wrongly reads B, return to A before its final route check.
      history.pushState(null, '', routeA);
      articleB.replaceWith(articleA);
      return null;
    };
    const pending = OBR.open({ trigger: 'auto' });
    if (!(await Promise.race([started.then(() => true), pending.then(() => false)]))) {
      throw new Error('Reader attempt completed before reading the saved pick');
    }
    history.pushState(null, '', '/other-article.html');
    articleA.replaceWith(articleB);
    releasePick(null);
    await pending;
    return keys;
  });
  expect(positionReads).toEqual([]);
  await expect(page.locator('#obr-host')).toBeHidden();
});

for (const failure of ['empty reply', 'synchronous throw']) {
  test(`Stop falls back to the original route after a messaging ${failure}`, async ({ page }) => {
    await gotoFixture(page, 'forum-topic.html');
    const ruleA = { match: 'localhost/forum-topic.html', mode: 'text', auto: true };
    const ruleB = { match: 'localhost/forum-list.html', mode: 'images', auto: true };
    await seedSettings(page, { siteRules: [ruleA, ruleB] });
    await injectAll(page);
    const result = await page.evaluate(async (failure) => {
      chrome.runtime.sendMessage = (_message, callback) => {
        if (failure === 'synchronous throw') {
          history.pushState(null, '', '/forum-list.html');
          throw new Error('Messaging unavailable');
        }
        queueMicrotask(() => {
          history.pushState(null, '', '/forum-list.html');
          callback();
        });
      };
      const ok = await OBR._stopAutoHere();
      return { ok, rules: (await OBR.loadSettings()).siteRules };
    }, failure);
    expect(result).toEqual({ ok: true, rules: [{ match: ruleA.match, mode: ruleA.mode }, ruleB] });
  });
}

for (const outcome of ['failure', 'success', 'dismissed', 'replaced']) {
  test(`a delayed Stop reply respects the chip state when ${outcome}`, async ({ page }) => {
    await gotoFixture(page, 'forum-topic.html');
    await injectAll(page);
    const now = new Date('2026-01-01T10:00:00Z');
    await page.clock.install({ time: now });
    await page.clock.pauseAt(new Date(now.getTime() + 60_000));
    await page.evaluate(() => {
      chrome.runtime.sendMessage = (message, callback) => {
        if (message.type === 'obr-stop-auto') window.finishStop = callback;
      };
      OBR._showAutoChip('opened');
    });
    await page.clock.fastForward(5500);
    const chip = page.locator('#obr-auto-chip-host');
    await expect(chip.locator('.stop')).toBeVisible();
    await chip.locator('.stop').dispatchEvent('click');
    if (outcome === 'dismissed') await chip.locator('.x').dispatchEvent('click');
    if (outcome === 'replaced') {
      await page.evaluate(() => OBR._showAutoChip('enabled', 'replacement.test'));
      await expect(chip).toContainText('Auto-open is on for replacement.test');
    }
    await page.clock.fastForward(600);
    await page.evaluate(async (outcome) => {
      window.finishStop({ ok: outcome === 'success' || outcome === 'dismissed' });
      await Promise.resolve();
    }, outcome);
    if (outcome === 'dismissed') await expect(chip).toHaveCount(0);
    else if (outcome === 'replaced') await expect(chip).toContainText('Auto-open is on for replacement.test');
    else if (outcome === 'success') await expect(chip).toContainText('Auto-open turned off for this site');
    else {
      await expect(chip).toContainText("Couldn't save — try again");
      await expect(chip.locator('.stop')).toBeEnabled();
    }
  });
}

// Messaging absent (no SW at all) must still turn auto-open off rather than silently doing
// nothing — the fallback keeps the flag clear locally, accepting that the grant stays.
test('the chip Stop falls back to a local clear when messaging is unavailable', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, { siteRules: [{ match: 'localhost', mode: 'text', auto: true }] });
  await injectAll(page);
  await page.evaluate(() => { delete chrome.runtime.sendMessage; });
  await page.evaluate(() => OBR._stopAutoHere());
  await expect
    .poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_settings', (d) => res((d.obr_settings || {}).siteRules)))))
    .toEqual([{ match: 'localhost', mode: 'text' }]); // auto gone, mode kept
});

test('Esc records suppression; the in-overlay mode switch and cross-close do not', async ({ page }) => {
  await gotoFixture(page, 'illustrated-article.html'); // enough images for the gallery
  await injectAll(page);

  // Mode switch reader → gallery: the user is still reading, nothing may be recorded.
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
  await clickInReader(page, '[data-act="images"]'); // close({suppress:false}) + openGallery()
  await expect.poll(() => page.evaluate(() => {
    const h = document.getElementById('obr-gallery-host');
    return !!h && getComputedStyle(h).display !== 'none';
  })).toBe(true);
  expect(await page.evaluate(() => Array.from(OBR._autoSuppressed || []))).toEqual([]);

  // Esc on the gallery IS a user dismissal: the page key must be recorded.
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => Array.from(OBR._autoSuppressed || []))).toEqual([
    await page.evaluate(() => location.origin + location.pathname + location.search),
  ]);
});

/* --------------------------------------------------------- pure helper units */

test('originsForRule maps rule globs to host-scoped origin patterns', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => ({
    site: OBR.originsForRule('example.com'),
    www: OBR.originsForRule('www.example.com'),          // www-stripped, same grant
    path: OBR.originsForRule('example.com/t/*'),          // path enforced by the rule, not the grant
    wildcard: OBR.originsForRule('*.example.com/*'),
    midHost: OBR.originsForRule('ex*mple.com'),           // not expressible as a match pattern
    bad: OBR.originsForRule(''),
  }));
  expect(r.site).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.www).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.path).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.wildcard).toEqual(['*://*.example.com/*']);
  expect(r.midHost).toEqual([]); // load-bearing: one invalid pattern rejects a whole registration
  expect(r.bad).toEqual([]);
});

// The union the sentinel registration and the options revoke guard BOTH read. They must agree:
// if the guard released an origin the registration still expects, that rule would silently stop
// auto-opening while its checkbox still read "on". Three hand-rolled copies had already drifted
// (two required `mode`, one didn't) — this pins the shared definition.
test('autoRuleOrigins unions only LIVE auto rules, de-duped', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => ({
    // two PATH rules on one host collapse to a single shared pair (origins are host-scoped)
    siblings: OBR.autoRuleOrigins([
      { match: 'example.com/blog/*', mode: 'auto', auto: true },
      { match: 'example.com/forum/*', mode: 'text', auto: true },
    ]),
    skipsNonAuto: OBR.autoRuleOrigins([{ match: 'example.com', mode: 'auto' }]),
    skipsModeless: OBR.autoRuleOrigins([{ match: 'example.com', auto: true }]), // not a live rule
    skipsUngrantable: OBR.autoRuleOrigins([{ match: 'ex*mple.com', mode: 'auto', auto: true }]),
    empty: OBR.autoRuleOrigins(null),
  }));
  expect(r.siblings).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.skipsNonAuto).toEqual([]);
  expect(r.skipsModeless).toEqual([]);
  expect(r.skipsUngrantable).toEqual([]);
  expect(r.empty).toEqual([]);
});

// The release decision every "turn auto-open off" path shares (options checkbox, rule delete,
// reset, and the SW's "Stop auto-opening" menu item).
test('releasableOrigins holds the grant while a sibling auto rule on the same host needs it', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => {
    const blog = { match: 'example.com/blog/*', mode: 'auto', auto: true };
    const forum = { match: 'example.com/forum/*', mode: 'text', auto: true };
    const other = { match: 'other.test', mode: 'auto', auto: true };
    return {
      siblingNeedsIt: OBR.releasableOrigins(blog, [forum]),          // shared host -> keep
      lastOneOut: OBR.releasableOrigins(blog, [other]),              // nothing shares it -> release
      siblingNotAuto: OBR.releasableOrigins(blog, [{ match: 'example.com/forum/*', mode: 'text' }]),
      ungrantable: OBR.releasableOrigins({ match: 'ex*mple.com' }, []),
      wildcardIsDistinct: OBR.releasableOrigins(blog, [{ match: '*.example.com/*', mode: 'auto', auto: true }]),
    };
  });
  expect(r.siblingNeedsIt).toEqual([]);                              // the whole point
  expect(r.lastOneOut).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.siblingNotAuto).toEqual(['*://example.com/*', '*://www.example.com/*']);
  expect(r.ungrantable).toEqual([]);
  // A `*.example.com` grant is a DIFFERENT pattern, so it does not hold the apex pair.
  expect(r.wildcardIsDistinct).toEqual(['*://example.com/*', '*://www.example.com/*']);
});

// The reverse: a rule under a `*.example.com` grant asks for no grant of its own (contains() is
// already true), so it runs on the wildcard, which must then stay while that rule is auto. A
// rename from *.example.com to blog.example.com is that case on its own.
test('releasableOrigins keeps a *.host grant while a narrower auto rule still runs on it', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => {
    const auto = (match) => ({ match, mode: 'auto', auto: true });
    return {
      subdomain: OBR.releasableOrigins(auto('*.example.com'), [auto('blog.example.com')]),
      apexPath: OBR.releasableOrigins(auto('*.example.com'), [auto('example.com/forum/*')]),
      deeperWildcard: OBR.releasableOrigins(auto('*.example.com'), [auto('*.cdn.example.com')]),
      lookalike: OBR.releasableOrigins(auto('*.example.com'), [auto('notexample.com')]),
      rename: OBR.releasedOrigins([auto('*.example.com')], [auto('blog.example.com')]),
    };
  });
  expect(r.subdomain).toEqual([]);
  expect(r.apexPath).toEqual([]);
  expect(r.deeperWildcard).toEqual([]);
  expect(r.lookalike).toEqual(['*://*.example.com/*']); // a suffix, not a subdomain
  expect(r.rename).toEqual([]);
});

test('_pathPatternForUrl best-guesses a path-scoped rule pattern from the current URL', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => ({
    nested: OBR._pathPatternForUrl('https://example.com/forum/topic/123'),      // drop the page-specific last segment
    section: OBR._pathPatternForUrl('https://www.example.com/blog/my-post'),    // host is www-stripped
    script: OBR._pathPatternForUrl('https://forum.example.com/viewtopic.php?t=9'), // keep the file, wildcard the query
    single: OBR._pathPatternForUrl('https://example.com/some-slug'),            // no section to scope to -> whole host
    root: OBR._pathPatternForUrl('https://example.com/'),                       // root -> whole host
    bad: OBR._pathPatternForUrl('not a url'),
  }));
  expect(r.nested).toBe('example.com/forum/topic/*');
  expect(r.section).toBe('example.com/blog/*');
  expect(r.script).toBe('forum.example.com/viewtopic.php*');
  expect(r.single).toBe('example.com');
  expect(r.root).toBe('example.com');
  expect(r.bad).toBe('');
});

test('_menuAction maps every context-menu id to the right action (a mode-mapping guard)', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => ({
    openText: OBR._menuAction('obr-open-text'),
    openImages: OBR._menuAction('obr-open-images'),
    openAuto: OBR._menuAction('obr-open-auto'),
    defText: OBR._menuAction('obr-def-text'),
    defImages: OBR._menuAction('obr-def-images'),
    defAuto: OBR._menuAction('obr-def-auto'),
    clear: OBR._menuAction('obr-rule-clear'),
    enable: OBR._menuAction('obr-rule-auto'),
    url: OBR._menuAction('obr-rule-auto-url'),
    stop: OBR._menuAction('obr-rule-auto-stop'),
    options: OBR._menuAction('obr-open-options'),
    sep: OBR._menuAction('obr-sep'),   // separators / unknown ids -> null (ignored by the dispatch)
    unknown: OBR._menuAction('nope'),
  }));
  expect(r.openText).toEqual({ do: 'open', mode: 'text' });
  expect(r.openImages).toEqual({ do: 'open', mode: 'images' });
  expect(r.openAuto).toEqual({ do: 'open', mode: 'auto' });
  expect(r.defText).toEqual({ do: 'configure', mode: 'text' });
  expect(r.defImages).toEqual({ do: 'configure', mode: 'images' });
  expect(r.defAuto).toEqual({ do: 'configure', mode: 'auto' });
  expect(r.clear).toEqual({ do: 'clear' });
  expect(r.enable).toEqual({ do: 'enable-auto' });
  expect(r.url).toEqual({ do: 'auto-url' });
  expect(r.stop).toEqual({ do: 'stop-auto' });
  expect(r.options).toEqual({ do: 'options' });
  expect(r.sep).toBe(null);
  expect(r.unknown).toBe(null);
});

test('_configureDefaultAction: Smart pick clears a plain rule but keeps an auto-open one', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => ({
    reader: OBR._configureDefaultAction({ match: 'x', mode: 'auto' }, 'text'),      // Reader -> just set mode
    gallery: OBR._configureDefaultAction(null, 'images'),                          // Gallery -> just set mode
    smartNoRule: OBR._configureDefaultAction(null, 'auto'),                        // Smart pick, no rule -> clear
    smartPlain: OBR._configureDefaultAction({ match: 'x', mode: 'text' }, 'auto'), // Smart pick, no auto-open -> clear
    smartAuto: OBR._configureDefaultAction({ match: 'x', mode: 'text', auto: true }, 'auto'), // keep the auto-open rule
  }));
  expect(r.reader).toEqual({ mode: 'text' });
  expect(r.gallery).toEqual({ mode: 'images' });
  expect(r.smartNoRule).toEqual({ clear: true });
  expect(r.smartPlain).toEqual({ clear: true });
  expect(r.smartAuto).toEqual({ mode: 'auto' });
});

test('matchSiteRuleEx returns the winning rule object; matchSiteRule stays its mode wrapper', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => {
    const rules = [
      { match: 'example.com', mode: 'text' },
      { match: 'example.com/t/*', mode: 'images', auto: true },
    ];
    return {
      specific: OBR.matchSiteRuleEx('https://example.com/t/42', rules),
      whole: OBR.matchSiteRuleEx('https://example.com/about', rules),
      modeOnly: OBR.matchSiteRule('https://example.com/t/42', rules),
      none: OBR.matchSiteRuleEx('https://other.org/', rules),
    };
  });
  expect(r.specific).toEqual({ match: 'example.com/t/*', mode: 'images', auto: true });
  expect(r.whole).toEqual({ match: 'example.com', mode: 'text' });
  expect(r.modeOnly).toBe('images');
  expect(r.none).toBe(null);
});

test('upsertSiteRule sets/preserves the auto flag; setRuleAuto flips only its target', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectSentinel(page);
  const r = await page.evaluate(() => {
    const a = OBR.upsertSiteRule({ siteRules: [] }, 'example.com', 'text', { auto: true }).siteRules;
    // Re-upserting WITHOUT opts must preserve the existing flag (mode change keeps auto)...
    const b = OBR.upsertSiteRule({ siteRules: a.map((x) => ({ ...x })) }, 'example.com', 'images').siteRules;
    // ...and opts.auto:false must clear it.
    const c = OBR.upsertSiteRule({ siteRules: b.map((x) => ({ ...x })) }, 'example.com', 'images', { auto: false }).siteRules;
    const d = OBR.setRuleAuto(
      [{ match: 'a.com', mode: 'text', auto: true }, { match: 'b.com', mode: 'text', auto: true }],
      'a.com', false
    );
    return { a, b, c, d };
  });
  expect(r.a).toEqual([{ match: 'example.com', mode: 'text', auto: true }]);
  expect(r.b).toEqual([{ match: 'example.com', mode: 'images', auto: true }]);
  expect(r.c).toEqual([{ match: 'example.com', mode: 'images' }]);
  expect(r.d).toEqual([{ match: 'a.com', mode: 'text' }, { match: 'b.com', mode: 'text', auto: true }]);
});

test('_proseStats measures both signals the text gate needs (words + anchor block)', async ({ page }) => {
  await gotoFixture(page, 'forum-list.html');
  await injectSentinel(page);
  const list = await page.evaluate(() => OBR._proseStats());
  expect(list.words).toBeGreaterThanOrEqual(200); // a naive total-words gate WOULD pass here…
  expect(list.maxBlock).toBeLessThan(80);         // …which is exactly why the anchor block exists

  await gotoFixture(page, 'forum-topic.html');
  await injectSentinel(page);
  const topic = await page.evaluate(() => OBR._proseStats());
  expect(topic.words).toBeGreaterThanOrEqual(200);
  expect(topic.maxBlock).toBeGreaterThanOrEqual(80);
});

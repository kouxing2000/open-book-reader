/* Vertical right-to-left text: the reader lays a mostly Chinese or Japanese article out in
 * vertical columns (writing-mode vertical-rl on column-wrap pages), turns its pages right to
 * left, sets pictures upright in the flow (narrowed into the room left on a page, down to a
 * floor), and gives tables and long pictures horizontal pages of their own. Plus the one-time
 * card on the welcome page for a Traditional Chinese browser.
 *
 * The fixtures are synthetic. tests/fixtures/vertical-zh.html: Traditional Chinese prose with a
 * small inline icon, a captioned picture, a wide picture, a table and a long picture.
 * tests/fixtures/vertical-pictures.html: six PNG pictures of mixed sizes, captioned and not,
 * between paragraphs of varied length.
 */

import { test, expect } from './fixtures.js';
import { readFileSync } from 'node:fs';
import { gotoFixture, gotoArticle, injectReader, openReader, readState, seedSettings, holdReaderChrome, clickInReader } from './helpers.js';

const EN = JSON.parse(readFileSync(new URL('../_locales/en/messages.json', import.meta.url), 'utf8'));

async function openChinese(page, settings) {
  await gotoFixture(page, 'vertical-zh.html');
  if (settings) await seedSettings(page, settings);
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  await openReader(page);
}

const diag = (page) => page.evaluate(() => globalThis.OBR._diagReader());

// The reader's page geometry, read from the open shadow root. Pages are numbered in reading
// order; in vertical text page 0 is the rightmost one and later pages lie to its left.
function geometry(page) {
  return page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const vertical = globalThis.OBR._diagReader().vertical;
    const colW = parseFloat(getComputedStyle(pages).getPropertyValue('--obr-colw'));
    const gap = parseFloat(vertical ? pages.style.rowGap : pages.style.columnGap);
    const stride = colW + gap;
    const pr = pages.getBoundingClientRect();
    const pageOf = (r) => (vertical
      ? Math.floor((pr.right - r.right + gap / 2) / stride)
      : Math.floor((r.left - pr.left + gap / 2) / stride));
    const bounds = (k) => (vertical
      ? { left: pr.right - k * stride - colW, right: pr.right - k * stride }
      : { left: pr.left + k * stride, right: pr.left + k * stride + colW });
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { page: pageOf(r), left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        wm: getComputedStyle(el).writingMode };
    };
    // Every line box of running text: each text node's client rects.
    const lines = [];
    // A text range's rect is the font's content area (ascent + descent), which overhangs the
    // line box when line-height is smaller: a heading set in a font with tall metrics, such as
    // Noto CJK, reaches a few px past its line. The line box is what must stay on the page.
    // [across the page, down it]: a vertical line is trimmed at its sides, a horizontal one at
    // its top and bottom.
    const lineBoxTrim = (el) => {
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight), upright = cs.writingMode.startsWith('vertical');
      const over = (size) => (lh > 0 && size > lh ? (size - lh) / 2 : 0);
      return (r) => (upright ? [over(r.width), 0] : [0, over(r.height)]);
    };
    const content = root.querySelector('.obr-content');
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue;
      const host = n.parentElement;
      if (host.closest('table, figcaption, .obr-plate-box, .obr-vtable')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const trim = lineBoxTrim(host);
      for (const rr of range.getClientRects()) {
        if (rr.width < 1 || rr.height < 1) continue;
        const [x, y] = trim(rr);
        const r = { left: rr.left + x, right: rr.right - x, top: rr.top + y, bottom: rr.bottom - y };
        const k = pageOf(r);
        const b = bounds(k);
        lines.push({ page: k, ...r, inside: r.left >= b.left - 1 && r.right <= b.right + 1,
          text: n.nodeValue.trim().slice(0, 12) });
      }
    }
    const fig = root.querySelector('#fig-caption');
    const wide = root.querySelector('#wide-pic');
    return {
      vertical, stride, colW, pagesTop: pr.top, pagesBottom: pr.bottom, pagesRight: pr.right,
      writingMode: getComputedStyle(pages).writingMode,
      figBox: box(fig && (fig.closest('.obr-plate-box') || fig)),
      figImg: box(fig && fig.querySelector('img')),
      figCaption: box(fig && fig.querySelector('figcaption')),
      wide: box(wide),
      wideBox: box(wide && (wide.closest('.obr-plate-box') || wide)),
      table: box(root.querySelector('#tbl')),
      tableBox: box(root.querySelector('.obr-vtable')),
      strips: [...root.querySelectorAll('.obr-strip')].map(box),
      lines,
    };
  });
}

/* ------------------------------------------------------------- off by default */

test('vertical text is off by default: a Chinese article opens horizontal and turns right', async ({ page }) => {
  await openChinese(page);
  const g = await geometry(page);
  expect(g.vertical).toBe(false);
  expect(g.writingMode).toBe('horizontal-tb');

  await page.keyboard.press('ArrowRight');
  const s = await readState(page);
  expect(s.translateX).toBeLessThan(0); // the horizontal strip moves left: the next page is right
  expect((await diag(page)).spread).toBe(1);

  // The Aa menu offers the switch on a Chinese article, unticked.
  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  const row = page.locator('#obr-host >> .obr-vert-row');
  await expect(row).toBeVisible();
  await expect(row.locator('input')).not.toBeChecked();
});

/* ------------------------------------------------------------------ vertical on */

test('turned on, a Chinese article reads in vertical columns and its pages turn right to left', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const g = await geometry(page);
  expect(g.vertical).toBe(true);
  expect(g.writingMode).toBe('vertical-rl');

  // ArrowLeft is the NEXT page: the spread advances and the strip moves right, bringing the
  // pages on its left into view.
  await page.keyboard.press('ArrowLeft');
  expect((await diag(page)).spread).toBe(1);
  const s1 = await readState(page);
  expect(s1.translateX).toBeGreaterThan(0);
  await page.keyboard.press('ArrowRight'); // and ArrowRight goes back
  expect((await diag(page)).spread).toBe(0);
  await page.keyboard.press('Space'); // Space is still "next"
  expect((await diag(page)).spread).toBe(1);

  // The footer names the swapped keys.
  const hint = await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-hint').textContent);
  expect(hint).toBe(EN.readerFooterHintVertical.message);

  // The progress bar fills from the right edge (its width eases in, so wait for it to settle).
  const bar = () => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const track = root.querySelector('.obr-progress').getBoundingClientRect();
    const fill = root.querySelector('.obr-progress-fill');
    const r = fill.getBoundingClientRect();
    return { settled: Math.abs(r.width - track.width * parseFloat(fill.style.width) / 100) < 1,
      width: r.width, trackWidth: track.width, fromRight: Math.abs(r.right - track.right) };
  });
  await expect.poll(async () => (await bar()).settled).toBe(true);
  const b = await bar();
  expect(b.width).toBeGreaterThan(0);
  expect(b.width).toBeLessThan(b.trackWidth);
  expect(b.fromRight).toBeLessThan(1);
});

test('vertical edge clicks swap: the left edge is the next page, the right edge the previous one', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const vp = page.viewportSize();
  // A point in the left edge band that is not a picture (a picture click opens the viewer).
  const y = await page.evaluate((w) => {
    const root = document.getElementById('obr-host').shadowRoot;
    for (let y = 120; y < window.innerHeight - 120; y += 10) {
      const el = root.elementFromPoint(w * 0.1, y);
      if (el && el.closest('.obr-pages') && !el.closest('img, .obr-strip, svg')) return y;
    }
    return -1;
  }, vp.width);
  expect(y).toBeGreaterThan(0);
  await page.mouse.click(Math.round(vp.width * 0.1), y);
  expect((await diag(page)).spread).toBe(1);
  await page.mouse.click(Math.round(vp.width * 0.9), Math.round(vp.height * 0.5));
  expect((await diag(page)).spread).toBe(0);
});

test('vertical text stays inside its pages: no line box crosses the spine or a page edge', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const g = await geometry(page);
  expect(g.lines.length).toBeGreaterThan(50);
  const outside = g.lines.filter((l) => !l.inside);
  expect(outside).toEqual([]);
});

test('vertical: captioned and wide pictures stand upright in the flow, centred down the page, the caption beneath', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const g = await geometry(page);
  const midY = (g.pagesTop + g.pagesBottom) / 2;

  // The captioned picture: laid out horizontally, caption beneath it, the pair centred down the
  // page, and the box no wider than its picture.
  expect(g.figBox.wm).toBe('horizontal-tb');
  expect(g.figCaption.wm).toBe('horizontal-tb');
  expect(g.figCaption.top).toBeGreaterThanOrEqual(g.figImg.bottom - 1);
  expect(Math.abs((g.figImg.top + g.figCaption.bottom) / 2 - midY)).toBeLessThan(2);
  expect(g.figBox.right - g.figBox.left).toBeLessThanOrEqual(g.figImg.right - g.figImg.left + 1);
  // Never enlarged past its own 600px width.
  const fig = await page.evaluate(() => {
    const img = document.getElementById('obr-host').shadowRoot.querySelector('#fig-caption img');
    return { w: img.getBoundingClientRect().width, nw: img.naturalWidth };
  });
  expect(fig.w).toBeLessThanOrEqual(Math.min(fig.nw, g.colW) + 1);

  // The wide picture (wider than a third of the page, no caption): upright and centred too.
  expect(g.wide.wm).toBe('horizontal-tb');
  expect(Math.abs((g.wide.top + g.wide.bottom) / 2 - midY)).toBeLessThan(2);
  expect(g.wide.right - g.wide.left).toBeLessThanOrEqual(g.colW);
});

test('vertical: a table gets a horizontal page, and a long picture runs across consecutive pages', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const g = await geometry(page);
  const textPages = new Set(g.lines.map((l) => l.page));

  expect(g.tableBox).not.toBeNull();
  expect(g.tableBox.wm).toBe('horizontal-tb');
  expect(g.table.wm).toBe('horizontal-tb');
  expect(textPages.has(g.tableBox.page)).toBe(false);
  expect(g.table.right - g.table.left).toBeLessThanOrEqual(g.colW);

  const strips = g.strips.map((s) => s.page);
  expect(strips.length).toBeGreaterThanOrEqual(2);
  strips.forEach((p, i) => { if (i) expect(p).toBe(strips[i - 1] + 1); }); // one strip per page, in order
  strips.forEach((p) => expect(textPages.has(p)).toBe(false));
});

test('vertical: short digit runs stand upright, longer numbers lie sideways, and the icon stays inline', async ({ page }) => {
  await openChinese(page, { verticalText: true });
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const tcy = [...root.querySelectorAll('.obr-tcy')];
    const pin = root.querySelector('img[src*="pin-18"]');
    return {
      runs: tcy.map((e) => e.textContent),
      combine: tcy[0] && getComputedStyle(tcy[0]).textCombineUpright,
      lang: root.querySelector('.obr-content').lang,
      pinInline: getComputedStyle(pin).display,
      pinH: pin.getBoundingClientRect().height,
      // The icon stands in the same vertical line as the character before it, just below it.
      pinInLine: (() => {
        const before = pin.previousSibling;
        const range = document.createRange();
        range.setStart(before, before.nodeValue.length - 1);
        range.setEnd(before, before.nodeValue.length);
        const c = range.getBoundingClientRect(), a = pin.getBoundingClientRect();
        return { dx: Math.abs((a.left + a.right) / 2 - (c.left + c.right) / 2), dy: a.top - c.bottom, em: c.height };
      })(),
    };
  });
  expect(r.runs).toEqual(expect.arrayContaining(['12', '18', '9', '3']));
  expect(r.runs).not.toContain('2026');
  expect(r.runs.some((t) => t.length > 3)).toBe(false);
  expect(r.combine).toBe('all');
  expect(r.lang).toBe('zh-Hant-TW');
  expect(r.pinInline).toBe('inline');
  expect(r.pinH).toBeLessThan(40);
  expect(r.pinInLine.dx).toBeLessThan(r.pinInLine.em / 2);
  expect(r.pinInLine.dy).toBeGreaterThanOrEqual(-1);
  expect(r.pinInLine.dy).toBeLessThan(r.pinInLine.em);
});

/* ---------------------------------------------------------------- English stays */

test('an English article stays horizontal with vertical text on, and its Aa menu has no switch', async ({ page }) => {
  await gotoArticle(page);
  await seedSettings(page, { verticalText: true });
  await injectReader(page);
  await openReader(page);
  const g = await geometry(page);
  expect(g.vertical).toBe(false);
  expect(g.writingMode).toBe('horizontal-tb');
  await page.keyboard.press('ArrowRight');
  expect((await diag(page)).spread).toBe(1);
  const hidden = await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-vert-row').hidden);
  expect(hidden).toBe(true);
  const hint = await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-hint').textContent);
  expect(hint).toBe(EN.readerFooterHint.message);
});

/* -------------------------------------------------- which articles count as Chinese */

// An article made of one paragraph many times over, so its share of Chinese is that paragraph's.
async function openMade(page, paragraph, settings, lang = 'zh') {
  await page.route('**/made.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>Made</title></head><body><article>${
      Array.from({ length: 16 }, (_, i) => `<p id="p${i + 1}">${paragraph}</p>`).join('')}</article></body></html>` }));
  await gotoFixture(page, 'made.html');
  if (settings) await seedSettings(page, settings);
  await injectReader(page);
  await openReader(page);
}
const switchShown = (page) => page.evaluate(() => !document.getElementById('obr-host').shadowRoot.querySelector('.obr-vert-row').hidden);

test('a Chinese article full of English names has the vertical switch, and V sets it vertically', async ({ page }) => {
  // 25 Chinese characters among 5 names, whose 88 letters outnumber them.
  await openMade(page, '先打开 LighthouseController 的 Preferences，再把 KeyboardShortcuts 换成 CommandOptionShift，然后重启 BackgroundServices，灯塔就会自己亮起来。');
  expect(await switchShown(page)).toBe(true);
  expect(await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-hint').textContent))
    .toContain(EN.readerFooterHintToVertical.message);
  await page.keyboard.press('v');
  const g = await geometry(page);
  expect(g.vertical).toBe(true);
  expect(g.lines.filter((l) => !l.inside)).toEqual([]);
});

// Counted by hand: an English word weighs as much as two Chinese characters.
for (const [what, paragraph, shown] of [
  ['an English article quoting a Chinese line now and then', 'The keeper wrote four words above the door, 灯不可灭, and told every visitor what they meant, whether the visitor had asked or not.', false],
  ['an English lesson about Chinese, 12 words to 19 characters', 'To give a reason, put 因为 before the cause and 所以 before the result: 因为今天下雨，所以我们没有去公园。', false],
  ['an article in both languages, 12 words to 23 characters', 'The keeper wrote it all down again before the boat came back: 守灯人在船回来以前又把这件事从头到尾再写了一遍', false],
  ['the same with two more characters', 'The keeper wrote it all down again before the boat came back: 守灯人在船回来以前又把这件事从头到尾再写了一遍才睡', true],
  // All Chinese but for the listing, whose words outweigh it.
  ['a Chinese tutorial that is mostly listings', '先把下面的内容存成一个文件，然后启动灯塔。</p><pre>services:\n  lamp:\n    image: harbour/lamp\n    restart: always\n    ports:\n      - lamp:http\n    volumes:\n      - oil:/var/lib/oil\n    environment:\n      LAMP_MODE: night\n      LAMP_COLOUR: white\n  bell:\n    image: harbour/bell\n    depends_on:\n      - lamp</pre><p>再看一次日志。', true],
  ['a Chinese text set as a listing under an English line, as in a list archive', '</p><p>Posted on Sat Jan 5 2019, part 3 of 10</p><pre>守灯人在船回来以前又把这件事从头到尾再写了一遍，然后才去睡。\n第二天早上没有雾，他听见了海鸥。</pre><p>', true],
  ['a Chinese text that is all one listing, as a plain-text page is', '</p><pre>守灯人在船回来以前又把这件事从头到尾再写了一遍，然后才去睡。</pre><p>', true],
  // By the syllable 7 Han characters to 11 Hangul; by the word they would be 7 to 6.
  ['a Korean article with its Chinese characters written out', '燈臺守(등대수)는 每日(매일) 夕陽(석양)을 본다.', false],
]) {
  test(`${what}: ${shown ? 'the switch shows' : 'no switch, and it stays horizontal'}`, async ({ page }) => {
    await openMade(page, paragraph, { verticalText: true }, 'en');
    expect(await switchShown(page)).toBe(shown);
    expect((await diag(page)).vertical).toBe(shown);
  });
}

/* --------------------------------------------------------------- the largest text */

// Vertical and horizontal, on a laptop and on a large monitor. The word added to the article is
// wider than a page of the smaller window at this size: it breaks across lines, or it is clipped.
for (const [width, height] of [[1280, 800], [2560, 1440]]) {
  for (const verticalText of [true, false]) {
    test(`text at 40px stays on its pages, none of them empty: ${verticalText ? 'vertical' : 'horizontal'}, ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await gotoFixture(page, 'vertical-zh.html');
      await seedSettings(page, { verticalText, fontSize: 40, colophon: false });
      await page.evaluate(() => { document.getElementById('p2').append(' com.example.lighthouse.controller.preferences '); });
      await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
      await injectReader(page);
      await openReader(page);
      expect((await readState(page)).fontSize).toBe(40);
      const g = await geometry(page);
      expect(g.vertical).toBe(verticalText);
      expect(g.lines.length).toBeGreaterThan(50);
      expect(g.lines.filter((l) => !l.inside || l.top < g.pagesTop - 1 || l.bottom > g.pagesBottom + 1)).toEqual([]);
      const used = new Set([...g.lines, g.figBox, g.wideBox, g.tableBox, ...g.strips].map((b) => b.page));
      const last = Math.max(...used);
      expect(Array.from({ length: last + 1 }, (_, i) => i).filter((i) => !used.has(i))).toEqual([]);
      expect((await readState(page)).totalColumns).toBe(last + 1);
    });
  }
}

/* ------------------------------------------------------------ toggling keeps place */

// The paragraph the reader is on: the first #pN that starts in the window.
function anchorParagraph(page) {
  return page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    for (const p of root.querySelectorAll('.obr-content p[id^="p"]')) {
      const r = p.getClientRects()[0];
      if (r && r.right > 1 && r.left < window.innerWidth - 1) return p.id;
    }
    return null;
  });
}
// The spread whose window shows that paragraph's first line.
function spreadOf(page, id) {
  return page.evaluate((pid) => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const d = globalThis.OBR._diagReader();
    const colW = parseFloat(getComputedStyle(pages).getPropertyValue('--obr-colw'));
    const gap = parseFloat(d.vertical ? pages.style.rowGap : pages.style.columnGap);
    const pr = pages.getBoundingClientRect();
    const r = root.getElementById(pid).getClientRects()[0];
    const k = d.vertical ? Math.floor((pr.right - r.right + gap / 2) / (colW + gap))
      : Math.floor((r.left - pr.left + gap / 2) / (colW + gap));
    return Math.floor(k / d.perSpread);
  }, id);
}

test('turning vertical text on and off mid-article keeps the place within one spread', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // no page-turn clones to measure around
  await openChinese(page);
  await page.keyboard.press('ArrowRight');
  expect((await diag(page)).spread).toBe(1);
  const anchor = await anchorParagraph(page);
  expect(anchor).toMatch(/^p\d+$/);

  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  await clickInReader(page, '.obr-vert-row input');
  await expect.poll(async () => (await diag(page)).vertical).toBe(true);
  let d = await diag(page);
  expect(Math.abs(d.spread - await spreadOf(page, anchor))).toBeLessThanOrEqual(1);
  expect(d.spread).toBeGreaterThan(0);
  // The choice is saved.
  const saved = await page.evaluate(() => new Promise((r) => chrome.storage.sync.get('obr_settings', (o) => r(o.obr_settings))));
  expect(saved.verticalText).toBe(true);

  const back = await anchorParagraph(page);
  if (!(await page.locator('#obr-host >> .obr-pop[data-for="type"]').isVisible())) {
    await holdReaderChrome(page);
    await clickInReader(page, '[data-pop="type"]');
  }
  await clickInReader(page, '.obr-vert-row input');
  await expect.poll(async () => (await diag(page)).vertical).toBe(false);
  d = await diag(page);
  expect(Math.abs(d.spread - await spreadOf(page, back))).toBeLessThanOrEqual(1);
});

/* ------------------------------------------------------------- unsupported browser */

test('a browser without column-wrap keeps the reader horizontal and disables the switch', async ({ page }) => {
  await gotoFixture(page, 'vertical-zh.html');
  await seedSettings(page, { verticalText: true });
  await page.evaluate(() => {
    const real = CSS.supports.bind(CSS);
    CSS.supports = (...a) => (String(a[0]).includes('column-wrap') ? false : real(...a));
  });
  await injectReader(page);
  await openReader(page);
  const g = await geometry(page);
  expect(g.vertical).toBe(false);
  expect(g.writingMode).toBe('horizontal-tb');
  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  const row = page.locator('#obr-host >> .obr-vert-row');
  await expect(row).toBeVisible();
  await expect(row.locator('input')).toBeDisabled();
  await expect(row.locator('input')).not.toBeChecked();
  await expect(page.locator('#obr-host >> .obr-vert-note')).toHaveText(EN.optVerticalUnsupported.message);
});

test('on a picture-heavy article the toggle keeps the paragraph, not the page fraction; only vertical text carries the lang', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Ten captioned pictures up front, then forty paragraphs: vertical text gives each picture a
  // page of its own, so the same fraction of the book falls back among the pictures.
  await gotoFixture(page, 'vertical-zh.html');
  await page.evaluate(() => {
    const texts = [...document.querySelectorAll('article p[id]')].map((p) => p.textContent);
    const article = document.querySelector('article');
    article.querySelectorAll('p, figure, table').forEach((n) => n.remove());
    for (let i = 0; i < 10; i++) {
      const f = document.createElement('figure');
      f.innerHTML = '<img src="mid-figure.svg" width="600" height="450" alt=""><figcaption>圖' + i + '　老城區</figcaption>';
      article.appendChild(f);
      const s = document.createElement('p');
      s.textContent = '短' + i + '。' + texts[i % texts.length].slice(0, 40);
      article.appendChild(s);
    }
    for (let i = 0; i < 40; i++) {
      const p = document.createElement('p');
      p.id = 'p' + i;
      p.textContent = '其' + i + '。' + texts[i % texts.length];
      article.appendChild(p);
    }
  });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  await openReader(page);
  const contentLang = () => page.evaluate(() =>
    document.getElementById('obr-host').shadowRoot.querySelector('.obr-content').getAttribute('lang'));
  expect(await contentLang()).toBeNull();

  let d = await diag(page);
  const target = Math.round((d.cols / d.perSpread) * 0.6);
  for (let i = 0; i < target; i++) await page.keyboard.press('ArrowRight');
  const anchor = await anchorParagraph(page);
  expect(anchor).toMatch(/^p\d+$/);

  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  await clickInReader(page, '.obr-vert-row input');
  await expect.poll(async () => (await diag(page)).vertical).toBe(true);
  d = await diag(page);
  expect(Math.abs(d.spread - await spreadOf(page, anchor))).toBeLessThanOrEqual(1);
  expect(await contentLang()).toBeTruthy();

  const back = await anchorParagraph(page);
  if (!(await page.locator('#obr-host >> .obr-pop[data-for="type"]').isVisible())) {
    await holdReaderChrome(page);
    await clickInReader(page, '[data-pop="type"]');
  }
  await clickInReader(page, '.obr-vert-row input');
  await expect.poll(async () => (await diag(page)).vertical).toBe(false);
  d = await diag(page);
  expect(Math.abs(d.spread - await spreadOf(page, back))).toBeLessThanOrEqual(1);
  expect(await contentLang()).toBeNull();
});

/* ------------------------------------------------------- pictures in their places */

test('vertical: a picture inside a list item gets a page that fits below the list indent', async ({ page }) => {
  await gotoFixture(page, 'vertical-zh.html');
  await seedSettings(page, { verticalText: true });
  // A how-to step: a picture inside a numbered list, whose indent is at the top in vertical text.
  await page.evaluate(() => {
    const ol = document.createElement('ol');
    ol.innerHTML = '<li>點選設定，再打開顯示選項。<img id="li-pic" src="mid-figure.svg" width="600" height="450"></li>';
    document.getElementById('p5').after(ol);
  });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  await openReader(page);
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pic = root.querySelector('#li-pic');
    return {
      plate: pic.classList.contains('obr-plate'),
      indent: parseFloat(getComputedStyle(pic.closest('ol')).paddingTop),
      pic: pic.getBoundingClientRect().toJSON(),
      pages: root.querySelector('.obr-pages').getBoundingClientRect().toJSON(),
    };
  });
  expect(r.plate).toBe(true);
  expect(r.indent).toBeGreaterThan(10); // the list really is indented at the top
  expect(r.pic.top).toBeGreaterThanOrEqual(r.pages.top + r.indent - 1);
  expect(r.pic.bottom).toBeLessThanOrEqual(r.pages.bottom + 1); // nothing cut off at the page bottom
});

// A site can define its own elements, and a clone of one draws itself again inside the reader, from
// its own shadow root: the account card of a WeChat article. It is horizontal and capped at 100%, which
// is no cap at all in a vertical flow, so its one-line description makes it as wide as that line.
async function openWithSiteElements(page, settings) {
  await gotoFixture(page, 'vertical-zh.html');
  if (settings) await seedSettings(page, settings);
  await page.evaluate(() => {
    const define = (tag, html) => customElements.define(tag, class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = html; }
    });
    define('x-card', `<style>:host { display: inline-block; writing-mode: horizontal-tb; max-width: 100%; } .d { white-space: nowrap; overflow: hidden;
      text-overflow: ellipsis; }</style><b>老城區散步記</b><div class="d">${'介紹老城區的街道和老店，'.repeat(9)}</div><i>專欄</i>`);
    define('x-icon', '<style>:host { display: inline-block; width: 16px; height: 16px; background: red; }</style>');
    define('x-ad', '<style>:host { display: inline-block; }</style>');
    define('x-hollow', '');
    define('x-prose', '<slot></slot>');
    document.getElementById('p1').insertAdjacentHTML('afterend', '<section id="card-in"><x-card id="card"></x-card></section>');
    document.getElementById('p2').insertAdjacentHTML('beforeend', '街角<x-icon id="icon"></x-icon>的茶行。');
    document.getElementById('p2').insertAdjacentHTML('afterend', '<section id="ad-in"><x-ad id="ad"></x-ad></section>'
      + '<section id="unknown-in"><x-unknown></x-unknown></section><section id="hollow-in"><x-hollow></x-hollow></section>');
    document.getElementById('p3').insertAdjacentHTML('afterend', '<section><x-prose id="around"><x-card id="inner"></x-card></x-prose></section>');
    const prose = document.createElement('x-prose');
    prose.id = 'prose';
    document.getElementById('p5').before(prose);
    prose.append(document.getElementById('p5'), document.getElementById('p6'));
  });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  await openReader(page);
  return page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const box = (id) => {
      const el = root.getElementById(id), r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, wm: getComputedStyle(el).writingMode };
    };
    const around = root.getElementById('around');
    return { card: box('card'), icon: box('icon'), ad: box('ad'), adIn: box('ad-in'), prose: box('prose'),
      unknownIn: box('unknown-in'), hollowIn: box('hollow-in'), inner: box('inner'), aroundScrolls: around.scrollWidth > around.clientWidth,
      fontSize: parseFloat(getComputedStyle(root.querySelector('.obr-pages')).fontSize) };
  });
}

for (const [name, view, settings] of [
  ['', null, { verticalText: true }],
  [' at the largest text size', null, { verticalText: true, fontSize: 60 }],
  [' in a narrow window', { width: 420, height: 800 }, { verticalText: true }],
]) {
  test('vertical: a card the site draws itself stays inside one page and covers no text' + name, async ({ page }) => {
    if (view) await page.setViewportSize(view);
    const el = await openWithSiteElements(page, settings);
    const g = await geometry(page);
    expect(g.vertical).toBe(true);
    expect(el.card.wm).toBe('horizontal-tb');
    expect(el.card.height).toBeGreaterThan(30); // it did draw itself
    const k = Math.floor((g.pagesRight - el.card.right + (g.stride - g.colW) / 2) / g.stride);
    const right = g.pagesRight - k * g.stride;
    expect(el.card.right).toBeLessThanOrEqual(right + 1);
    expect(el.card.left).toBeGreaterThanOrEqual(right - g.colW - 1);
    expect(el.card.top).toBeGreaterThanOrEqual(g.pagesTop - 1);
    expect(el.card.bottom).toBeLessThanOrEqual(g.pagesBottom + 1);
    const over = g.lines.filter((l) => Math.min(l.right, el.card.right) - Math.max(l.left, el.card.left) > 1);
    expect(over).toEqual([]); // a vertical line spans the page's height, so any overlap across is a collision
    expect(el.inner.height).toBeGreaterThan(30);
    expect(el.aroundScrolls).toBe(false); // a card inside another site element is capped once, not twice
  });
}

test('vertical: a site element that holds the text, an icon in the line and an empty one are left as they are', async ({ page }) => {
  const el = await openWithSiteElements(page, { verticalText: true });
  const g = await geometry(page);
  expect(el.prose.wm).toBe('vertical-rl');
  const wrapped = g.lines.filter((l) => l.text.startsWith('爬上後山') || l.text.startsWith('下山的路'));
  expect(wrapped.length).toBeGreaterThan(4); // both paragraphs still flow in lines of their own
  expect(wrapped.filter((l) => !l.inside)).toEqual([]);
  expect([el.icon.width, el.icon.height]).toEqual([16, 16]);
  const beside = g.lines.filter((l) => l.left < el.icon.right && l.right > el.icon.left);
  expect(beside.length).toBeGreaterThan(0); // the icon stands in a line of text, not on its own
  expect(el.ad.width).toBe(0);
  expect(el.adIn.width).toBeLessThanOrEqual(el.fontSize * 2.2); // at most the empty line it always was
  expect(el.unknownIn.width).toBe(0); // a tag nobody defined draws nothing, and takes no line
  expect(el.hollowIn.width).toBe(0); // nor does one whose shadow root is empty
});

test('horizontal: a card the site draws itself keeps the width of its page', async ({ page }) => {
  const el = await openWithSiteElements(page);
  const g = await geometry(page);
  expect(g.vertical).toBe(false);
  expect(el.card.width).toBeGreaterThan(g.colW - 2);
  expect(el.card.width).toBeLessThanOrEqual(g.colW + 1);
});

test('vertical: a click beside a strip of a long picture turns the page instead of opening the viewer', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openChinese(page, { verticalText: true });
  // The last strip may stand on either page of its spread: beside it, the edge band on its own
  // side turns forward (left) or back (right).
  // Turn to the spread holding the last strip, which is shorter than its page.
  const lastStripSpread = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const d = globalThis.OBR._diagReader();
    const colW = parseFloat(getComputedStyle(pages).getPropertyValue('--obr-colw'));
    const stride = colW + parseFloat(pages.style.rowGap);
    const strips = root.querySelectorAll('.obr-strip');
    const r = strips[strips.length - 1].getBoundingClientRect();
    return Math.floor(Math.floor((pages.getBoundingClientRect().right - r.right + 1) / stride) / d.perSpread);
  });
  for (let i = 0; i < lastStripSpread; i++) await page.keyboard.press('ArrowLeft');
  expect((await diag(page)).spread).toBe(lastStripSpread);
  const spot = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const strips = root.querySelectorAll('.obr-strip');
    const strip = strips[strips.length - 1];
    const band = strip.getBoundingClientRect(), box = strip.parentElement.getBoundingClientRect();
    const w = window.innerWidth;
    const left = (box.left + box.right) / 2 < w / 2;
    const x = Math.round(left ? Math.min(band.left + 40, w * 0.2) : Math.max(band.right - 40, w * 0.8));
    return { x, y: Math.round((band.bottom + box.bottom) / 2), blank: box.bottom - band.bottom, left,
      inBand: (left ? x < w * 0.28 : x > w * 0.72) && x > box.left && x < box.right };
  });
  expect(spot.blank).toBeGreaterThan(40); // the band really is shorter than its page
  expect(spot.inBand).toBe(true);
  await page.mouse.click(spot.x, spot.y);
  expect((await diag(page)).spread).toBe(lastStripSpread + (spot.left ? 1 : -1));
});

test('vertical: closing scrolls the page to the paragraph the spread begins in', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoFixture(page, 'vertical-zh.html');
  await seedSettings(page, { verticalText: true });
  // Text only and long, so paragraphs run across page breaks.
  await page.evaluate(() => {
    const texts = [...document.querySelectorAll('article p[id]')].map((p) => p.textContent);
    const article = document.querySelector('article');
    article.querySelectorAll('p, figure, table').forEach((n) => n.remove());
    for (let i = 0; i < 48; i++) {
      const p = document.createElement('p');
      p.id = 'q' + i;
      p.textContent = '其' + i + '。' + texts[i % texts.length]; // unique: close matches paragraphs by text
      article.appendChild(p);
    }
  });
  await injectReader(page);
  await openReader(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  const shown = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
    return [...root.querySelectorAll('.obr-content p[id^="q"]')].filter((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      return [...range.getClientRects()].some((r) => r.width > 0 && r.left >= vp.left - 2 && r.right <= vp.right + 2);
    }).map((p) => Number(p.id.slice(1)));
  });
  expect(shown.length).toBeGreaterThan(2);
  await page.evaluate(() => globalThis.OBR.close());
  const top = await page.evaluate(() => {
    const p = [...document.querySelectorAll('article p[id^="q"]')].find((el) => el.getBoundingClientRect().bottom > 0);
    return { n: Number(p.id.slice(1)), scrollY: window.scrollY };
  });
  expect(top.scrollY).toBeGreaterThan(0);
  expect(top.n).toBe(Math.min(...shown));
});

/* --------------------------------------------------- pictures share the page */

async function openPictures(page, { fitPass = true } = {}) {
  await gotoFixture(page, 'vertical-pictures.html');
  await seedSettings(page, { verticalText: true });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  if (!fitPass) await page.evaluate(() => { globalThis.OBR._fitPass = false; });
  await openReader(page);
}

// The same fixture laid out without the narrowing pass (OBR._fitPass, the seam fitTallFigures
// shares): every picture at its full size. Then reopened with it.
async function picturesBothWays(page) {
  await openPictures(page, { fitPass: false });
  const full = await pictureGeometry(page);
  await page.evaluate(() => { globalThis.OBR.close(); globalThis.OBR._fitPass = true; });
  await openReader(page);
  return { full, g: await pictureGeometry(page) };
}

// Each picture of vertical-pictures.html: its page, its box (the figure, or the picture itself),
// the picture's drawn size, the gutters beside its box, and the room the flow left at the end of
// the page before it. Plus every line of running text, and the page count.
function pictureGeometry(page) {
  return page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const colW = parseFloat(getComputedStyle(pages).getPropertyValue('--obr-colw'));
    const gap = parseFloat(pages.style.rowGap);
    const stride = colW + gap;
    const pr = pages.getBoundingClientRect();
    const pageOf = (r) => Math.floor((pr.right - r.right + gap / 2) / stride);
    const leftOf = (k) => pr.right - k * stride - colW;
    const rightOf = (k) => pr.right - k * stride;
    // A text range's rect is the font's content area (ascent + descent), which overhangs the
    // line box when line-height is smaller: a heading set in a font with tall metrics, such as
    // Noto CJK, reaches a few px past its line. The line box is what must stay on the page.
    // Vertical lines only: across a horizontal line, width is the line's length.
    const lineBoxTrim = (el) => {
      const cs = getComputedStyle(el);
      const lh = cs.writingMode.startsWith('vertical') ? parseFloat(cs.lineHeight) : 0;
      return (r) => (lh > 0 && r.width > lh ? (r.width - lh) / 2 : 0);
    };
    const content = root.querySelector('.obr-content');
    const lines = [];
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim() || n.parentElement.closest('figure, .obr-colophon, .obr-endmark')) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const trim = lineBoxTrim(n.parentElement);
      for (const rr of range.getClientRects()) {
        if (rr.width < 1 || rr.height < 1) continue;
        const r = { left: rr.left + trim(rr), right: rr.right - trim(rr), top: rr.top, bottom: rr.bottom };
        const k = pageOf(r);
        lines.push({ page: k, left: r.left, right: r.right,
          inside: r.left >= leftOf(k) - 1 && r.right <= rightOf(k) + 1 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1 });
      }
    }
    const pics = [...content.querySelectorAll('img')].filter((img) => img.naturalWidth >= 200).map((img) => {
      const el = img.closest('figure') || img;
      const b = el.getBoundingClientRect(), r = img.getBoundingClientRect();
      const cap = el.querySelector('figcaption');
      const cs = getComputedStyle(el);
      return { id: el.id || img.id, page: pageOf(b), nw: img.naturalWidth, nh: img.naturalHeight, w: r.width, h: r.height,
        box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
        caption: cap && cap.getBoundingClientRect().toJSON(),
        gutters: (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0) };
    });
    // The far (left) end of the flow on each page.
    const ends = {};
    const note = (k, x) => { ends[k] = Math.min(ends[k] ?? Infinity, x); };
    lines.forEach((l) => note(l.page, l.left));
    pics.forEach((p) => note(p.page, p.box.left));
    for (const p of pics) {
      const k = p.page;
      p.textBefore = lines.some((l) => l.page === k && l.left >= p.box.right - 1);
      p.textBeside = lines.some((l) => l.page === k);
      p.startsPage = k > 0 && !p.textBefore && rightOf(k) - p.box.right < 40;
      p.roomBefore = k > 0 && ends[k - 1] != null ? ends[k - 1] - leftOf(k - 1) : null;
      p.inside = p.box.left >= leftOf(k) - 1 && p.box.right <= rightOf(k) + 1
        && p.box.top >= pr.top - 1 && p.box.bottom <= pr.bottom + 1;
    }
    return { colW, floor: colW * 0.35, pics, lines, cols: globalThis.OBR._diagReader().cols };
  });
}

test('vertical: a picture shares its page with the text before it when the room left is at least the floor', async ({ page }) => {
  await openPictures(page);
  const g = await pictureGeometry(page);
  expect(g.pics).toHaveLength(6);
  const shared = g.pics.filter((p) => p.textBefore);
  expect(shared.length).toBeGreaterThanOrEqual(3);
  // Each picture still has the floor's width at least, set off from the text by its gutter.
  for (const p of shared) {
    expect(p.w, p.id).toBeGreaterThanOrEqual(Math.min(g.floor, p.nw) - 1);
    const nearest = Math.min(...g.lines.filter((l) => l.page === p.page && l.left >= p.box.right - 1).map((l) => l.left));
    expect(nearest - p.box.right, p.id).toBeGreaterThan(5);
  }
});

test('vertical: a picture shrinks into the room left, never narrower than 35% of the page width', async ({ page }) => {
  const { full, g } = await picturesBothWays(page);
  expect(full.pics.map((p) => p.id)).toEqual(g.pics.map((p) => p.id));
  const shrunk = g.pics.filter((p, i) => p.w < full.pics[i].w - 1);
  expect(shrunk.length).toBeGreaterThanOrEqual(2);
  for (const p of shrunk) {
    expect(p.w, p.id).toBeGreaterThanOrEqual(g.floor - 1);
    expect(p.h / p.w, p.id).toBeCloseTo(p.nh / p.nw, 1); // narrowed, not squashed
    expect(p.textBefore, p.id).toBe(true);               // it shrank to stay with the text before it
  }
  // No picture is narrower than the floor unless its full size already was.
  g.pics.forEach((p, i) => expect(p.w, p.id).toBeGreaterThanOrEqual(Math.min(full.pics[i].w, g.floor) - 1));
  expect(g.cols).toBeLessThan(full.cols);
});

test('vertical: a picture that cannot meet the floor starts the next page at full size', async ({ page }) => {
  const { full, g } = await picturesBothWays(page);
  const starters = g.pics.filter((p) => p.startsPage && p.roomBefore != null);
  expect(starters.length).toBeGreaterThanOrEqual(1);
  for (const p of starters) {
    const i = g.pics.indexOf(p);
    expect(Math.abs(p.w - full.pics[i].w), p.id).toBeLessThan(1.5);
    // The page before it had less room than the picture at the floor plus its gutters.
    expect(p.roomBefore, p.id).toBeLessThan(g.floor + p.gutters + 5);
  }
});

test('vertical: on pages that pictures share with text nothing overflows the page or overlaps', async ({ page }) => {
  await openPictures(page);
  const g = await pictureGeometry(page);
  expect(new Set(g.pics.filter((p) => p.textBeside).map((p) => p.page)).size).toBeGreaterThanOrEqual(3);
  expect(g.pics.filter((p) => !p.inside).map((p) => p.id)).toEqual([]);
  expect(g.lines.filter((l) => !l.inside)).toEqual([]);
  for (const p of g.pics) {
    // A line of vertical text spans the page from top to bottom, so any overlap across is a collision.
    const hit = g.lines.filter((l) => l.page === p.page && Math.min(l.right, p.box.right) - Math.max(l.left, p.box.left) > 1);
    expect(hit, p.id).toEqual([]);
    if (p.caption) { // the caption is inside its box, beneath the picture, not clipped
      expect(p.caption.bottom, p.id).toBeLessThanOrEqual(p.box.bottom + 1);
      expect(p.caption.right - p.caption.left, p.id).toBeLessThanOrEqual(p.box.right - p.box.left + 1);
    }
  }
});

/* -------------------------------------------------------------- quotation marks */

// A paragraph as the reader DRAWS it: a character set at no size is not there, and what the
// stylesheet generates around it is. `text` is what the DOM holds, `copied` what a selection
// of the paragraph gives.
const quotesIn = (page, sel) => page.evaluate((s) => {
  const el = document.getElementById('obr-host').shadowRoot.querySelector(s);
  const generated = (n, side) => {
    const c = getComputedStyle(n, side).content;
    const m = /^"(.*?)"/.exec(c);
    return c === 'none' || c === 'normal' ? '' : m ? m[1] : (n.getAttribute((/^attr\(([\w-]+)/.exec(c) || [])[1]) || '');
  };
  const draw = (n) => (n.nodeType === 3
    ? (parseFloat(getComputedStyle(n.parentElement).fontSize) ? n.data : '')
    : generated(n, '::before') + [...n.childNodes].map(draw).join('') + generated(n, '::after'));
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel2 = getSelection();
  sel2.removeAllRanges(); sel2.addRange(range);
  const copied = sel2.toString();
  sel2.removeAllRanges();
  return { drawn: draw(el), text: el.textContent, copied };
}, sel);

async function openQuotes(page, settings) {
  await gotoFixture(page, 'vertical-quotes.html');
  if (settings) await seedSettings(page, settings);
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
  await injectReader(page);
  await openReader(page);
}

test('paired curly quotes are drawn as corner brackets in vertical text, nested and across tags too', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  expect((await diag(page)).vertical).toBe(true);
  expect((await quotesIn(page, '#pair')).drawn).toContain('说：﹃先找个位置坐下，再慢慢挑。﹄我点了点头');
  expect((await quotesIn(page, '#nested')).drawn).toContain('﹃她昨天问我﹁什么时候再来﹂，我没有回答。﹄他一边说');
  const inline = await quotesIn(page, '#inline');
  expect(inline.drawn).toContain('他常说，﹃慢慢读，不要赶﹄，读书');
  expect(inline.drawn).toContain('又说﹃好书会等人﹄，等到');
  // The tags the pair spans are still there.
  expect(await page.evaluate(() => [...document.getElementById('obr-host').shadowRoot
    .querySelectorAll('#inline strong, #inline a, #inline em')].map((n) => n.textContent)))
    .toEqual(['慢慢读', '不要赶', '会等人']);
  // Drawn, not only declared: a bracket fills a character cell down the line.
  const cell = await page.evaluate(() => {
    const p = document.getElementById('obr-host').shadowRoot.querySelector('#pair');
    return p.querySelector('[data-open]').getBoundingClientRect().height / parseFloat(getComputedStyle(p).fontSize);
  });
  expect(cell).toBeGreaterThan(0.9);
});

test('an apostrophe and a quote with no mate keep their own character in vertical text', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  expect((await diag(page)).vertical).toBe(true);
  const apostrophe = (await quotesIn(page, '#apostrophe')).drawn;
  expect(apostrophe).toContain('Don’t Look Back');
  expect(apostrophe).toContain('the readers’ choice');
  expect(apostrophe).toContain('’90s');
  expect(apostrophe).toContain('﹁rock ’n’ roll﹂'); // the pair around it still turns
  for (const id of ['#opening-only', '#closing-only']) {
    const p = await quotesIn(page, id);
    expect(p.drawn).toBe(p.text);
    expect(p.text).toMatch(/[“”]/);
  }
});

test('code, a table and a caption set horizontally keep their curly quotes', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  const code = (await quotesIn(page, '#code')).drawn;
  expect(code).toContain('print(“欢迎”)');
  expect(code).toContain('说﹃留着吧﹄');
  expect((await quotesIn(page, '#cell')).drawn).toBe('“给下雨天的人”');
  const caption = await quotesIn(page, '#caption');
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('obr-host').shadowRoot
    .querySelector('#caption')).writingMode)).toBe('horizontal-tb'); // the premise
  expect(caption.drawn).toContain('“看得见雨的窗”');
});

test('the article keeps its own quotes: in the text, in a copy, in the Markdown export, and back in horizontal text', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  const original = await page.evaluate(() => document.querySelector('#nested').textContent);
  const vertical = await quotesIn(page, '#nested');
  expect(vertical.drawn).not.toBe(original); // the premise: something is drawn differently
  expect(vertical.text).toBe(original);
  expect(vertical.copied).toBe(original);
  const md = await page.evaluate(async () => {
    let blob = null;
    OBR.saveBlob = (b) => { blob = b; };
    document.getElementById('obr-host').shadowRoot.querySelector('[data-act="markdown"]').click();
    return blob.text();
  });
  expect(md).toContain('“她昨天问我‘什么时候再来’，我没有回答。”');
  expect(md).not.toMatch(/[﹃﹄﹁﹂]/);

  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  await clickInReader(page, '.obr-vert-row input');
  await expect.poll(async () => (await diag(page)).vertical).toBe(false);
  for (const id of ['#pair', '#nested', '#inline', '#apostrophe']) {
    const p = await quotesIn(page, id);
    expect(p.drawn).toBe(p.text);
  }
});

test('a pair of quotes turns whatever stands inside it: a drawing, a player, a formula, an old or custom tag', async ({ page }) => {
  await gotoFixture(page, 'vertical-quotes.html');
  await seedSettings(page, { verticalText: true });
  const inside = {
    svg: '<svg width="14" height="14" viewBox="0 0 10 10"><title>花</title> <circle cx="5" cy="5" r="4"/></svg>',
    picture: '<picture> <source srcset="mid-figure.svg"> <img src="mid-figure.svg" width="24" height="18" alt=""> </picture>',
    math: '<math><mi>x</mi> <mo>=</mo> <mn>1</mn></math>',
    strike: '<strike>旧的</strike>', tt: '<tt>abc</tt>', custom: '<x-note>注</x-note>',
    nobr: '<nobr>今日</nobr>', acronym: '<acronym>店规</acronym>', data: '<data value="3">三</data>',
    output: '<output>四</output>', slot: '<slot>五</slot>',
    // What a player or a canvas holds is shown only where it cannot run: its quotes are not the line's.
    video: '<video src="none.mp4" width="40" height="30">不支持“视频</video>', audio: '<audio src="none.mp3">不支持“声音</audio>',
    canvas: '<canvas width="20" height="20">不支持“画布</canvas>',
  };
  await page.evaluate((all) => {
    const article = document.querySelector('article');
    for (const [id, html] of Object.entries(all)) {
      const n = document.createElement('p');
      n.id = 'in-' + id;
      n.innerHTML = `店主指着门口的木牌说，“这里写着${html}，你看见了吗”，我抬头看了很久，雨水顺着屋檐往下滴，牌子上的字已经很淡了，只有凑近才认得出来。`;
      article.insertBefore(n, article.querySelector('#figure'));
    }
  }, inside);
  await injectReader(page);
  await openReader(page);
  expect((await diag(page)).vertical).toBe(true);
  for (const id of Object.keys(inside)) {
    const { drawn } = await quotesIn(page, '#in-' + id);
    expect(drawn, id).toMatch(/说，﹃这里写着[^]*你看见了吗﹄，我抬头/);
    // The premise: the extraction kept what stands between the quotes.
    expect(await page.evaluate((i) => document.getElementById('obr-host').shadowRoot.querySelector('#in-' + i).childElementCount, id), id).toBe(3);
  }
});

test('text copied out of vertical text pastes into a rich editor with its quotes, at the size of the rest', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('obr-host').shadowRoot.querySelector('#inline'));
    getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+C');
  await page.evaluate(() => {
    const editor = document.createElement('div');
    editor.id = 't-editor'; editor.contentEditable = 'true';
    editor.addEventListener('paste', (e) => { editor.dataset.plain = e.clipboardData.getData('text/plain'); });
    document.body.appendChild(editor);
    editor.focus();
  });
  await page.keyboard.press('ControlOrMeta+V');
  const pasted = await page.evaluate(() => {
    const editor = document.getElementById('t-editor'), sizes = [];
    const w = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode())
      if (/[“”]/.test(n.data)) sizes.push(parseFloat(getComputedStyle(n.parentElement).fontSize));
    return { text: editor.textContent, plain: editor.dataset.plain, sizes, link: editor.querySelector('a').textContent };
  });
  for (const text of [pasted.text, pasted.plain]) {
    expect(text).toContain('他常说，“慢慢读，不要赶”，读书');
    expect(text).toContain('又说“好书会等人”，等到');
  }
  expect(pasted.sizes.length).toBeGreaterThan(0);
  expect(Math.min(...pasted.sizes)).toBeGreaterThan(8);
  expect(pasted.link).toBe('不要赶');
  // The reader still draws brackets.
  await expect.poll(async () => (await quotesIn(page, '#inline')).drawn).toContain('他常说，﹃慢慢读，不要赶﹄，读书');
});

// With nothing selected in the reader, the copy fires on the page: Select All, then Copy.
for (const [name, pageDoes] of [['the page leaves the copy alone', null], ['the page stops the copy event on its way down', 'stop']]) {
  test(`Select All and Copy in vertical text keeps the quotes at their own size when ${name}`, async ({ page }) => {
    await openQuotes(page, { verticalText: true });
    if (pageDoes) await page.evaluate(() => document.addEventListener('copy', (e) => e.stopPropagation(), true));
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('ControlOrMeta+C');
    await page.evaluate(() => {
      const editor = document.createElement('div');
      editor.id = 't-editor'; editor.contentEditable = 'true';
      document.body.appendChild(editor);
      editor.focus();
    });
    await page.keyboard.press('ControlOrMeta+V');
    const sizes = await page.evaluate(() => [...document.querySelectorAll('#t-editor .obr-vquote > *, #t-editor .obr-vquote')]
      .filter((el) => /^[“”‘’]$/.test(el.textContent) && !el.childElementCount).map((el) => parseFloat(getComputedStyle(el).fontSize)));
    expect(sizes.length).toBeGreaterThan(4); // the reader's quotes came along
    expect(Math.min(...sizes)).toBeGreaterThan(8);
  });
}

test('a copy the page cancels still leaves the brackets as they were, and a closed reader takes no part', async ({ page }) => {
  await openQuotes(page, { verticalText: true });
  const copying = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList.contains('obr-copying'));
  const cancelled = await page.evaluate(() => {
    document.addEventListener('copy', (e) => e.preventDefault(), true);
    document.body.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true }));
    return document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList.contains('obr-copying');
  });
  expect(cancelled).toBe(true); // the premise: the reader answered that copy
  await expect.poll(copying).toBe(false);
  expect((await quotesIn(page, '#pair')).drawn).toContain('说：﹃先找个位置坐下');
  expect(await page.evaluate(() => {
    OBR.close();
    document.body.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true }));
    return document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList.contains('obr-copying');
  })).toBe(false);
});

for (const n of [10, 30]) {
  test(`vertical: opens on the paragraph at the top of the page when it starts with a quote (paragraph ${n})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoFixture(page, 'vertical-zh.html');
    await seedSettings(page, { verticalText: true });
    await page.evaluate((top) => {
      const texts = [...document.querySelectorAll('article p[id]')].map((p) => p.textContent);
      const article = document.querySelector('article');
      article.querySelectorAll('p, figure, table').forEach((el) => el.remove());
      for (let i = 0; i < 40; i++) {
        const p = document.createElement('p');
        p.id = 'q' + i;
        p.textContent = '“其' + i + '”。' + texts[i % texts.length]; // unique: open matches paragraphs by text
        article.appendChild(p);
      }
      article.style.paddingBottom = '100vh'; // room for a late paragraph to reach the top
      document.getElementById('q' + top).scrollIntoView({ block: 'start' });
    }, n);
    // The premise: that paragraph is at the top, not one above it the page could not scroll past.
    expect(Math.abs(await page.evaluate((top) => document.getElementById('q' + top).getBoundingClientRect().top, n))).toBeLessThan(1);
    await injectReader(page);
    await openReader(page);
    const d = await diag(page);
    expect(d.vertical).toBe(true);
    const right = await spreadOf(page, 'q' + n);
    expect(right).toBeGreaterThan(0);
    expect(d.spread).toBe(right);
  });
}

/* --------------------------------------------------------------- the letter keys */

const pillText = (page) => page.evaluate(() => {
  const s = document.getElementById('obr-host').shadowRoot.querySelector('.obr-status');
  return s.hidden ? '' : s.querySelector('.obr-status-label').textContent;
});

test('V and H set the direction as the Aa switch does, and J and L follow the reading order in both', async ({ page }) => {
  await openQuotes(page);
  const hint = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-hint').textContent);
  const stored = () => page.evaluate(() => new Promise((r) => chrome.storage.sync.get('obr_settings', (o) => r((o.obr_settings || {}).verticalText))));
  expect((await diag(page)).vertical).toBe(false);
  expect(await hint()).toContain(EN.readerFooterHintToVertical.message);
  await page.keyboard.press('h'); // already horizontal
  expect((await diag(page)).vertical).toBe(false);

  await page.keyboard.press('v');
  await expect.poll(async () => (await diag(page)).vertical).toBe(true);
  expect(await stored()).toBe(true);
  expect(await hint()).toBe(EN.readerFooterHintVertical.message);
  const start = (await diag(page)).spread;
  await page.keyboard.press('l');
  expect((await diag(page)).spread).toBe(start + 1);
  await page.keyboard.press('j');
  expect((await diag(page)).spread).toBe(start);

  // The menu's own switch agrees, and H puts it back.
  await holdReaderChrome(page);
  await clickInReader(page, '[data-pop="type"]');
  const box = page.locator('#obr-host >> .obr-vert-row input');
  await expect(box).toBeChecked();
  await page.keyboard.press('Shift+H');
  await expect(box).not.toBeChecked();
  expect((await diag(page)).vertical).toBe(false);
  expect(await stored()).toBe(false);
  expect(await pillText(page)).toBe(''); // nothing to explain

  // Clicked, the switch keeps focus: Space still flips it, and the letters still work.
  await box.click();
  await expect(box).toBeFocused();
  expect((await diag(page)).vertical).toBe(true);
  await page.keyboard.press('h');
  expect((await diag(page)).vertical).toBe(false);
  await page.keyboard.press(' ');
  await expect(box).toBeChecked();
  expect((await diag(page)).vertical).toBe(true);
});

test('V says why it does nothing where vertical text is not available', async ({ page }) => {
  await gotoArticle(page); // English
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('v');
  await expect.poll(() => pillText(page)).toContain(EN.readerVerticalCjkOnly.message);
  expect((await diag(page)).vertical).toBe(false);

  await gotoFixture(page, 'vertical-quotes.html');
  await page.evaluate(() => {
    const real = CSS.supports.bind(CSS);
    CSS.supports = (...a) => (String(a[0]).includes('column-wrap') ? false : real(...a));
  });
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('v');
  await expect.poll(() => pillText(page)).toContain(EN.optVerticalUnsupported.message);
  expect((await diag(page)).vertical).toBe(false);
  // Nothing was written: the article would not turn vertical in a browser that can.
  expect(await page.evaluate(() => new Promise((r) => chrome.storage.sync.get('obr_settings', (o) => r(!!(o.obr_settings || {}).verticalText))))).toBe(false);
});

/* ------------------------------------------------------------------ welcome card */

async function openWelcome(page, extensionId, uiLang) {
  await page.addInitScript((lang) => {
    const iv = setInterval(() => {
      if (!globalThis.chrome || !chrome.i18n) return;
      clearInterval(iv);
      chrome.i18n.getUILanguage = () => lang;
    }, 0);
    if (globalThis.chrome && chrome.i18n) { clearInterval(iv); chrome.i18n.getUILanguage = () => lang; }
  }, uiLang);
  await page.goto(`chrome-extension://${extensionId}/src/welcome.html`);
  await page.waitForLoadState('load');
}
const storedSettings = (page) => page.evaluate(() => new Promise((res) =>
  chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings || {}))));

test('the welcome card asks a Traditional Chinese browser once; "Use vertical text" turns it on', async ({ page, extensionId }) => {
  await openWelcome(page, extensionId, 'zh-TW');
  const card = page.locator('#vert-card');
  await expect(card).toBeVisible();
  await page.locator('.vert-yes').click();
  await expect(page.locator('.vert-done')).toBeVisible();
  await expect.poll(() => storedSettings(page)).toMatchObject({ verticalText: true, verticalAsked: true });

  // Asked once: the page never shows it again.
  await page.reload();
  await page.waitForLoadState('load');
  await page.waitForTimeout(300);
  await expect(card).toBeHidden();
});

test('the welcome card: "Keep horizontal" records the answer and leaves the setting off', async ({ page, extensionId }) => {
  await openWelcome(page, extensionId, 'zh-HK');
  await expect(page.locator('#vert-card')).toBeVisible();
  await page.locator('.vert-no').click();
  await expect(page.locator('.vert-kept')).toBeVisible();
  await expect.poll(() => storedSettings(page)).toMatchObject({ verticalText: false, verticalAsked: true });
});

test('the welcome card speaks Traditional Chinese to a Hong Kong or Macau browser', async ({ page, extensionId }) => {
  const zhTW = JSON.parse(readFileSync(new URL('../_locales/zh_TW/messages.json', import.meta.url), 'utf8'));
  for (const lang of ['zh-HK', 'zh-MO']) {
    await openWelcome(page, extensionId, lang);
    await expect(page.locator('#vert-card')).toBeVisible();
    await expect(page.locator('#vert-card h2')).toHaveText(zhTW.welcomeVertTitle.message);
    await expect(page.locator('.vert-yes')).toHaveText(zhTW.welcomeVertYes.message);
  }
});

test('the welcome card stays hidden for an English or Simplified Chinese browser', async ({ page, extensionId }) => {
  for (const lang of ['en', 'zh-CN']) {
    await openWelcome(page, extensionId, lang);
    await page.waitForTimeout(300);
    await expect(page.locator('#vert-card')).toBeHidden();
  }
  expect((await storedSettings(page)).verticalAsked).toBeUndefined();
});

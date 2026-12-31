/* Feature integration tests for the reader engine, in real Chromium.
 *
 * The harness injects the three content scripts the same way background.js does
 * on a toolbar gesture (settings -> readability -> reader), because headless
 * Playwright can't click the real toolbar icon to grant activeTab. Everything
 * after injection is the production engine, unmodified.
 */

import fs from 'node:fs';
import { test, expect } from './fixtures.js';
import { preparePageOverflow, pageOverflow, gotoArticle, gotoPictureArticle, gotoWrongContent, gotoThinPage, gotoTallFigures, gotoFixture, injectReader, injectAll, openReader, readState, clickInReader, clickReaderAction, readStatus, clickStatusAction, holdReaderChrome, seedSettings, readerPicture, turnToPicture, zoomViewer, READER_JS } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await gotoArticle(page);
  await injectReader(page);
});

test('extracts the article and renders it into an open Shadow DOM', async ({ page }) => {
  await openReader(page);
  const s = await readState(page);

  expect(s.present).toBe(true);
  expect(s.title).toContain('Slow Reading');
  expect(s.contentText).toContain('unhurried act'); // body text extracted by Readability
  expect(s.contentText).not.toContain('boilerplate that should not appear'); // footer stripped
});

test('bestFromSrcset picks the widest candidate and keeps comma-bearing URLs intact', async ({ page }) => {
  const r = await page.evaluate(() => ({
    widest: OBR.bestFromSrcset('a-200.jpg 200w, a-1600.jpg 1600w, a-800.jpg 800w'),
    density: OBR.bestFromSrcset('a@1x.jpg 1x, a@3x.jpg 3x, a@2x.jpg 2x'),
    // Cloudinary-style transform params put commas INSIDE the URL — a bare comma split shatters these.
    commaUrl: OBR.bestFromSrcset('https://cdn.test/w_400,c_fill/s.jpg 400w, https://cdn.test/w_1600,c_fill/b.jpg 1600w'),
    none: OBR.bestFromSrcset(''),
  }));
  expect(r.widest).toBe('a-1600.jpg');
  expect(r.density).toBe('a@3x.jpg');
  expect(r.commaUrl).toBe('https://cdn.test/w_1600,c_fill/b.jpg');
  expect(r.none).toBe(null);
});

test('rescues a <picture> placeholder image from <source srcset> and drops an empty one', async ({ page }) => {
  await gotoPictureArticle(page);
  await injectReader(page); // beforeEach injected into the previous page; this is a fresh document
  await openReader(page);
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    return {
      contentText: root.querySelector('.obr-content').textContent,
      srcs: [...root.querySelectorAll('.obr-content img')].map((im) => im.getAttribute('src') || ''),
    };
  });
  expect(r.contentText).toContain('Responsive Image Problem');            // article extracted
  expect(r.srcs.some((s) => /lead-1600\.(webp|jpg)/.test(s))).toBe(true); // real image rescued from <source srcset>
  expect(r.srcs.some((s) => /grey-placeholder|blank-spacer/.test(s))).toBe(false); // no placeholder renders as a blank box
});

test('paginates a long article into multiple columns', async ({ page }) => {
  await openReader(page);
  const s = await readState(page);
  expect(s.totalColumns).toBeGreaterThan(2);
  expect(s.indicator).toMatch(/\/\s*\d+\s*pages/);
});

test('re-paginates after a late-loading image so the tail stays reachable', async ({ page }) => {
  // A page whose height is dominated by one tall image served with a delay; the
  // image reports height 0 at first layout, so the initial column count is short.
  // (beforeEach already registered the storage shim via addInitScript, which
  // re-runs on this navigation.) Use 'domcontentloaded' so navigation doesn't
  // block on the delayed image — we want the reader to open before it loads.
  await page.goto('/late-image-article.html', { waitUntil: 'domcontentloaded' });
  await injectReader(page);
  await openReader(page);

  const before = (await readState(page)).totalColumns; // measured while img is height 0

  // Wait for the image to finish loading inside the shadow DOM and the relayout
  // (80ms debounce) to settle, then confirm the column count grew to cover it.
  await expect
    .poll(() => readState(page).then((s) => s.totalColumns), { timeout: 8000 })
    .toBeGreaterThan(before);

  // Pagination must now agree with the actually-rendered content (no stale,
  // unreachable columns): the reported count matches a fresh measurement.
  const consistent = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const cs = getComputedStyle(pages);
    const colW = parseFloat(cs.columnWidth);
    const gap = parseFloat(cs.columnGap) || 0;
    const live = Math.max(1, Math.round((pages.scrollWidth + gap) / (colW + gap)));
    const reported = Number((root.querySelector('.obr-indicator').textContent.match(/\/\s*(\d+)/) || [])[1]);
    return { live, reported };
  });
  expect(consistent.reported).toBe(consistent.live);
});

test('recovers an image-dominant forum post Readability would otherwise drop', async ({ page }) => {
  // Forum/image-board thread (synthetic fixture): the main post is a gallery of
  // images with almost no text, which Readability's conditional cleaning discards
  // in favour of the text-heavy replies. The reader's adaptive re-extraction must
  // bring the gallery back. The lead image also hides its real URL behind a lazy
  // attr with an anti-adblock decoy in src.
  await page.goto('/image-board-thread.html', { waitUntil: 'domcontentloaded' });
  await injectReader(page);
  await openReader(page);

  const r = await page.evaluate(() => {
    const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    const srcs = [...c.querySelectorAll('img')].map((i) => i.getAttribute('src') || '');
    return {
      imgCount: srcs.length,
      usesDecoy: srcs.some((s) => /adblock/i.test(s)),
      galleryImgs: srcs.filter((s) => /pic\.png/.test(s)).length,
      hasReplyText: c.textContent.includes('感谢分享'),
    };
  });
  expect(r.galleryImgs).toBeGreaterThanOrEqual(10); // the dropped gallery is back
  expect(r.usesDecoy).toBe(false);                  // hydrated past the adblock decoy
  expect(r.hasReplyText).toBe(true);                // replies kept too, not lost
});

// Lazy pictures the page has not loaded yet (below the fold): a placeholder src, the real URL in
// a lazy attribute. Rendered through the real open, because a placeholder that survives
// extraction is dropped only at render — the loss the user sees.
const PROSE = '<p>' + 'Real paragraph text that is long enough to score as content in Readability. '.repeat(6) + '</p>';
const SVG_PH = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 600'%3E%3C/svg%3E";
const renderedSrcs = (page) => page.evaluate(() =>
  [...document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content img')].map((i) => i.getAttribute('src') || ''));

test('hydrates a lazy picture whose real URL has no file extension, or sits in data-srcset', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await injectReader(page);
  await page.evaluate(([prose, ph]) => {
    document.body.innerHTML = '<article>' + prose
      + `<img class="lazy" src="${ph}" data-src="/img/12345?w=800">`
      + '<img class="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-lazy-src="/cdn/photo/987">'
      + `<img class="lazyload" src="${ph}" data-srcset="/pic.png?w=300 300w, /pic-700.png?w=700 700w">`
      // A placeholder in srcset too: it must not count as the rescue and block data-src.
      + '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" srcset="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/cdn/photo/555">'
      + prose + '</article>';
  }, [PROSE, SVG_PH]);
  await openReader(page);
  const srcs = await renderedSrcs(page);
  expect(srcs).toHaveLength(4);
  expect(srcs[0]).toMatch(/\/img\/12345\?w=800$/);
  expect(srcs[1]).toMatch(/\/cdn\/photo\/987$/);
  expect(srcs[2]).toMatch(/\/pic-700\.png\?w=700$/); // the widest candidate
  expect(srcs[3]).toMatch(/\/cdn\/photo\/555$/);
});

test('a loaded lazy picture keeps the URL the page shows; an unloaded one still upgrades', async ({ page }) => {
  // Readability's lazy pass rewrites the src of any class="lazy" picture from its other
  // image-URL attributes, last one winning. Loaded (src === data-src) it must keep the src and
  // the data-srcset that pass would have copied; not yet loaded (a real low-quality src, the full
  // one in data-src) the upgrade must survive — also when the low src is mirrored in data-lowsrc.
  await gotoFixture(page, 'article.html');
  await injectReader(page);
  await page.evaluate((prose) => {
    document.body.innerHTML = '<article>' + prose
      + '<img class="lazy loaded" src="/pic-700.png?live" data-src="/pic-700.png?live" data-thumb="/pic.png?thumb">'
      + '<img class="lazy" src="/pic.png?lqip" data-src="/pic-700.png?full">'
      + '<img class="lazyload" src="/pic.png?low" data-lowsrc="/pic.png?low" data-src="/pic-700.png?full2">'
      + '<img class="lazy loaded" src="/pic-700.png?live2" data-src="/pic-700.png?live2" data-srcset="/pic.png?s 300w, /pic-700.png?live2 700w">'
      + prose + '</article>';
  }, PROSE);
  await openReader(page);
  const srcs = await renderedSrcs(page);
  expect(srcs).toHaveLength(4);
  expect(srcs[0]).toMatch(/\/pic-700\.png\?live$/);
  expect(srcs[1]).toMatch(/\/pic-700\.png\?full$/);
  expect(srcs[2]).toMatch(/\/pic-700\.png\?full2$/);
  expect(srcs[3]).toMatch(/\/pic-700\.png\?live2$/);
  const srcset = await page.evaluate(() =>
    document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content img')[3].getAttribute('srcset') || '');
  expect(srcset).toContain('700w');
});

test('reads an article split across two same-class containers whole, in page order', async ({ page }) => {
  // Ars Technica's layout: one story in two div.post-content blocks under separate wrappers.
  // Readability keeps only the larger block, so without the merge the reader silently starts
  // mid-story. Each decoy shares the story's markup and pins one rule: a different parent, a
  // superset class list, an <aside>, a hidden panel, one hidden by the stylesheet, a nested
  // <article>; comments sit outside. The two halves list their classes in different orders.
  const DECOYS = ['TEASER-MARKER', 'NEWSLETTER-MARKER', 'ASIDE-MARKER', 'HIDDEN-MARKER', 'VEILED-MARKER', 'NESTED-MARKER', 'COMMENT-MARKER'];
  await gotoFixture(page, 'split-body-article.html');
  await injectReader(page);
  const bare = await page.evaluate(() => new Readability(document.cloneNode(true)).parse().textContent);
  expect(bare, 'the fixture must reproduce the defect').not.toContain('PART-ONE-MARKER');
  for (const d of DECOYS) expect(bare, `${d} must be missing from the bare read`).not.toContain(d);
  await openReader(page);

  const text = (await readState(page)).contentText;
  expect(text).toContain('PART-ONE-MARKER');
  expect(text).toContain('PART-TWO-MARKER');
  expect(text.indexOf('PART-ONE-MARKER')).toBeLessThan(text.indexOf('PART-TWO-MARKER'));
  for (const d of DECOYS) expect(text).not.toContain(d);
  expect(text.split('PART-TWO-MARKER').length, 'the kept block must not be duplicated').toBe(2);
});

test('a merged half is Readability output, never the raw markup a pick would get', async ({ page }) => {
  // The missing half carries a share <button> and an image strip Readability drops. Taken raw
  // (the pick path's fallback), the button text would land in the default read.
  await gotoFixture(page, 'split-body-raw-peer.html');
  await injectReader(page);
  const bare = await page.evaluate(() => new Readability(document.cloneNode(true)).parse().textContent);
  expect(bare, 'the fixture must reproduce the defect').not.toContain('RAW-ONE-0');
  await openReader(page);
  const text = (await readState(page)).contentText;
  expect(text, 'the missing half is merged').toContain('RAW-ONE-0');
  expect(text).not.toContain('SHARE-MARKER');
});

for (const [fixture, keptSel, verdict] of [
  // identical layout wrappers stack a "more" block and the comments beside an unsplit story:
  // the container is the nearest classed box, which has no peer (climbing further would reach
  // div.container, outside any <article>, and say so instead)
  ['split-body-false-wrappers.html', '.copy', 'no peer container'],
  // an infinite-scroll page appended the NEXT story from the same template, in its own <article>
  ['split-body-false-stream.html', 'article:first-of-type .copy', 'no peer container'],
  // one <article> holding many same-markup cards is a list, not a split story
  ['split-body-false-cards.html', '.card:first-of-type .card-body', 'repeated cards'],
  // a pull quote repeating the lead's opening must not lift the box to the wrapper around both
  ['split-body-false-pullquote.html', '.body', 'no peer container'],
]) {
  test(`does not merge same-class blocks that are not one story (${fixture})`, async ({ page }) => {
    // Handed a read that kept exactly the story — the precondition these shapes need. Driving
    // it through a full open would test Readability's own sibling rules, which on these
    // synthetic pages already climb to the shared wrapper.
    await gotoFixture(page, fixture);
    await injectReader(page);
    const found = await page.evaluate((sel) =>
      OBR._splitBodyParts({ content: document.querySelector(sel).outerHTML }), keptSel);
    expect(found.kept, 'the story must map back to the page').toBeGreaterThan(0);
    expect(found.missing, 'there must be missing prose for a guard to reject').toBeGreaterThan(0);
    expect(found.parts).toBeNull();
    expect(found.verdict).toBe(verdict);
  });
}

for (const [fixture, markers, absent] of [
  // Readability strips each transcript line's timestamp <button>, so the kept transcript looks
  // missing on the live page — the merge must not add it a second time
  ['split-body-transcript.html', ['NOTES-0', 'TRANSCRIPT-0'], []],
  // a same-markup teaser inside the story's <article>, under a related-posts wrapper
  ['split-body-false-related.html', ['MAIN-0', 'RELATED-MARKER'], ['RELATED-MARKER']],
  // a forum thread with no <article>: replies must not be folded into the first post
  ['split-body-false-thread.html', ['POST-A-0', 'POST-B-0', 'POST-C-0'], ['POST-B-0', 'POST-C-0']],
]) {
  test(`the split-body merge leaves a correct read as it was (${fixture})`, async ({ page }) => {
    await gotoFixture(page, fixture);
    await injectReader(page);
    const bare = await page.evaluate(() => new Readability(document.cloneNode(true)).parse().textContent);
    expect(bare.split(markers[0]).length - 1, 'the story must be in the read to begin with').toBe(1);
    // …and what the merge must not add must be MISSING from it, or the test proves nothing.
    for (const m of absent) expect(bare, `${m} must be missing from the bare read`).not.toContain(m);
    await openReader(page);
    const text = (await readState(page)).contentText;
    for (const m of markers) {
      expect(text.split(m).length - 1, `${m}: as many times as Readability had it`).toBe(bare.split(m).length - 1);
    }
  });
}

// Pages that append the next stories under the one that was opened (stacked-stories.html).
const STORIES = ['STORY-ONE', 'STORY-TWO', 'STORY-THREE'];
async function gotoStacked(page) {
  await gotoFixture(page, 'stacked-stories.html');
  await injectReader(page);
}
/** Which stories the open reader holds, and what it says about them. */
const readStories = async (page) => {
  const { title, contentText } = await readState(page);
  const byline = await page.evaluate(() =>
    document.getElementById('obr-host').shadowRoot.querySelector('.obr-byline')?.textContent || '');
  return { title, byline, held: STORIES.filter((m) => contentText.includes(m + '-START') && contentText.includes(m + '-END')),
    touched: STORIES.filter((m) => contentText.includes(m)) };
};
/** Scroll the page so that story `n` (from 0) starts `y` px below the top of the screen. */
const scrollStoryTo = (page, n, y) => page.evaluate(([n, y]) => {
  window.scrollTo({ top: window.scrollY + document.querySelectorAll('article.post')[n].getBoundingClientRect().top - y, behavior: 'instant' });
}, [n, y]);

for (const [where, place, story] of [
  ['the page is at its top', async () => {}, 0],
  ['the second story fills the screen', (page) => scrollStoryTo(page, 1, -200), 1],
  // the second story still shows at the top, but the third has most of the screen
  ['two stories share the screen', (page) => scrollStoryTo(page, 2, 250), 2],
  // nothing but the gap under the first story is on screen
  ['the screen is between two stories', (page) => scrollStoryTo(page, 1, 1000), 0],
  ['the screen is between two later stories', async (page) => {
    await page.evaluate(() => { document.querySelectorAll('article.post')[1].style.marginBottom = '1300px'; });
    await scrollStoryTo(page, 2, 1000);
  }, 1],
]) {
  test(`reads one story of a page that stacks several: ${where}`, async ({ page }) => {
    await gotoStacked(page);
    const bare = await page.evaluate(() => new Readability(document.cloneNode(true)).parse().textContent);
    for (const m of STORIES) expect(bare, 'the fixture must reproduce the defect').toContain(m);
    await place(page);
    await openReader(page);
    const r = await readStories(page);
    expect(r.held, 'the whole story').toEqual([STORIES[story]]);
    expect(r.touched, 'and nothing of the others').toEqual([STORIES[story]]);
    const text = (await readState(page)).contentText;
    expect(text, 'nor of what the site puts between them').not.toMatch(/Next up|GAP-TEXT/);
    const headline = await page.locator('article.post > h1').nth(story).textContent();
    expect(text.split(headline).length - 1, 'the headline once').toBe(1);
    // The first story keeps the page's own metadata; a later one goes by its headline and author.
    expect(r.title).toBe(['Harbour lamp shines after nine dark years', 'Why the orchard was moved uphill', 'A choir that meets on the ferry'][story]);
    expect(r.byline).toBe(['Ada Marsh', 'Ben Holt', 'Cora Lind'][story]);
    // Each story is about 200 words of prose, the page about 600: 1 minute at 220 a minute, not 3.
    expect((await readState(page)).meta).toBe('~1 min');
    // The stories left out are most of the page's prose, which must not read as a bad extraction.
    expect((await readStatus(page)).label).not.toContain('Wrong content?');
  });
}

for (const [shape, change] of [
  ['the page does not call itself one article', () => document.querySelector('meta[property="og:type"]').setAttribute('content', 'website')],
  ['each headline links to its own page, as on a blog', () => document.querySelectorAll('article h1').forEach((h) => { h.innerHTML = '<a href="/p">' + h.textContent + '</a>'; })],
  ['each headline sits in a link', () => document.querySelectorAll('article h1').forEach((h) => { h.outerHTML = '<a href="/p">' + h.outerHTML + '</a>'; })],
  ['a part holds a second h1, as a chapter with sections does', () => document.querySelectorAll('article .body').forEach((b) => b.insertAdjacentHTML('beforeend', '<h1>Notes</h1>'))],
  ['the parts have no h1 of their own, as in a live blog or a thread', () => document.querySelectorAll('article h1').forEach((h) => { h.outerHTML = '<h2>' + h.textContent + '</h2>'; })],
  ['the parts carry no date, as sections of one article', () => document.querySelectorAll('article time').forEach((t) => t.remove())],
  ['the parts hold no paragraphs to know a story by', () => document.querySelectorAll('article p').forEach((p) => { p.outerHTML = '<div>' + p.innerHTML + '</div>'; })],
  ['one <article> holds every part', () => {
    const all = document.createElement('article'), box = document.getElementById('content');
    box.before(all); all.append(box);
  }],
  ['the parts have no box to place on screen', () => document.querySelectorAll('article').forEach((a) => { a.style.display = 'contents'; })],
]) {
  test(`keeps every part when ${shape}`, async ({ page }) => {
    await gotoStacked(page);
    await page.evaluate(change);
    await scrollStoryTo(page, 1, 0);
    await openReader(page);
    expect((await readStories(page)).held).toEqual(STORIES);
  });
}

test('a stacked story with no author link is not put down to the first story\'s author', async ({ page }) => {
  await gotoStacked(page);
  await page.evaluate(() => document.querySelectorAll('.byline').forEach((b) => b.remove()));
  await page.evaluate(() => document.querySelectorAll('article h1').forEach((h) => h.insertAdjacentHTML('afterend', '<time>2026</time>')));
  await scrollStoryTo(page, 1, 0);
  await openReader(page);
  expect(await readStories(page)).toMatchObject({ held: ['STORY-TWO'], byline: '' });
});

test('a stacked story\'s author is the link that names them, not a portrait or a link in the text', async ({ page }) => {
  await gotoStacked(page);
  await page.evaluate(() => {
    const [, second, third] = document.querySelectorAll('article.post');
    second.querySelector('.byline').insertAdjacentHTML('afterbegin', '<a href="/author/ben-holt/"><img src="/tall.png" width="20" height="20" alt=""></a>');
    third.querySelector('.byline').innerHTML = '<span>Cora Lind</span> <time>2026</time>';
    third.querySelector('.body p').insertAdjacentHTML('beforeend', ' The words are by <a href="https://books.example/author/mo">Mary Oliver</a>.');
  });
  for (const [n, name] of [[1, 'Ben Holt'], [2, 'Cora Lind']]) {
    await scrollStoryTo(page, n, 0);
    await openReader(page);
    expect((await readStories(page)).byline).toContain(name);
    await page.evaluate(() => OBR.close());
  }
});

const savedPlaces = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('__obr_test_store_local') || '{}').obr_positions || {});

for (const [n, story] of [[0, 'STORY-ONE'], [1, 'STORY-TWO']]) {
  test(`closing near the end of a stacked story and opening again returns to it: ${story}`, async ({ page }) => {
    // The page then stands at the paragraph being read, with more of the next story on screen than of this one.
    await seedSettings(page, { fontSize: 40 });
    await gotoFixture(page, 'stacked-stories.html');
    await injectAll(page);
    await page.evaluate(() => document.querySelector('.next-up').remove());
    await scrollStoryTo(page, n, 0);
    await openReader(page);
    await page.keyboard.press('End');
    await page.waitForTimeout(500);
    const before = await readState(page);
    expect(before.translateX).toBeLessThan(0);
    await page.evaluate(() => OBR.close());
    const [mine, next] = await page.evaluate((n) => [n, n + 1].map((i) => {
      const r = document.querySelectorAll('article.post')[i].getBoundingClientRect();
      return Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    }), n);
    expect(next, 'the fixture must reproduce the defect').toBeGreaterThan(mine);

    const back = async (how) => {
      expect((await readStories(page)).held, how).toEqual([story]);
      expect((await readState(page)).indicator, how).toBe(before.indicator);
    };
    await openReader(page);
    await back('closed and opened');
    await page.evaluate(() => OBR.toggleGallery());
    await expect.poll(() => page.evaluate(() => document.getElementById('obr-gallery-host')?.style.display)).toBe('');
    await openReader(page);
    await back('to the pictures and back');

    await page.evaluate(() => OBR.close());
    await page.evaluate(() => window.scrollBy({ top: 60, behavior: 'instant' }));
    await openReader(page);
    expect((await readStories(page)).held, 'a scrolled page goes by the screen again').toEqual([STORIES[n + 1]]);
  });
}

test('a stacked story keeps one saved place while the page\'s address changes, also after "Use full page"', async ({ page }) => {
  await seedSettings(page, { fontSize: 40 });
  await gotoStacked(page);
  await scrollStoryTo(page, 1, 0);
  await openReader(page);
  await page.keyboard.press('End');
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  const one = Object.keys(await savedPlaces(page));
  expect(one).toHaveLength(1);
  await page.evaluate(() => history.replaceState({}, '', '/the-orchard-story'));
  await openReader(page);
  await page.keyboard.press('Home');
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  expect(Object.keys(await savedPlaces(page))).toEqual(one);

  // From a saved pick on the site, "Use full page" reads the story too, at the same place.
  await page.evaluate(() => new Promise((r) => chrome.storage.sync.set({ obr_picks: { localhost: { sel: 'article:nth-of-type(2) .body', t: 1 } } }, r)));
  await openReader(page);
  await clickStatusAction(page, 'fullpage');
  await expect.poll(async () => (await readStories(page)).title).toBe('Why the orchard was moved uphill');
  await page.keyboard.press('End');
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  expect(Object.keys(await savedPlaces(page)).filter((k) => !k.endsWith('#pick'))).toEqual(one);
});

test('a stacked story does not open at the place saved for the story above it', async ({ page }) => {
  // Near a headline the address is still that of the story above, so the plain key is its key.
  await seedSettings(page, { fontSize: 40 });
  await gotoStacked(page);
  await openReader(page);
  await page.keyboard.press('End');
  expect((await readState(page)).translateX, 'the first story must be left deep').toBeLessThan(0);
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600); // the position write is debounced
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('__obr_test_store_local')).obr_positions);
  expect(Object.keys(saved)).toHaveLength(1);

  await gotoStacked(page); // a fresh visit: only the stored position remains
  await scrollStoryTo(page, 1, 100);
  await openReader(page);
  expect((await readStories(page)).held).toEqual(['STORY-TWO']);
  expect((await readState(page)).translateX, 'the second story opens on its first page').toBeCloseTo(0);
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('__obr_test_store_local')).obr_positions);
  const [first] = Object.keys(saved);
  expect(after[first].f, "the first story's place is left alone").toBe(saved[first].f);
});

test('caps an over-tall image to the column height so it is not clipped', async ({ page }) => {
  // tall.png is 40x1400 — taller than a column. Wait for it to load, then assert
  // it was scaled down to fit (rather than rendered at full height and clipped).
  await page.goto('/late-image-article.html', { waitUntil: 'load' });
  await injectReader(page);
  await openReader(page);

  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const img = root.querySelector('img');
    const colH = root.querySelector('.obr-viewport').getBoundingClientRect().height;
    return { colH, imgH: img.getBoundingClientRect().height, natural: img.naturalHeight };
  });
  expect(r.natural).toBe(1400);          // the source image really is over-tall
  expect(r.imgH).toBeLessThanOrEqual(r.colH); // but it was capped to fit one column
  expect(r.imgH).toBeGreaterThan(0);
});

const paperWidth = (page) =>
  page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-paper').getBoundingClientRect().width);

test('fills the window width by default (no cap)', async ({ page }) => {
  await openReader(page);
  const paperW = await paperWidth(page);
  const vw = await page.evaluate(() => window.innerWidth);
  expect(paperW).toBeGreaterThan(vw - 60); // ~full window minus the small edge margin
});

/* The phone layout narrows the book's margins (reader.js layout()) and re-lays the footer
 * (the max-width:840px block). Both are scoped so a desktop window is byte-identical to
 * before; this pins that, because a regression there is invisible in the touch spec. */
test('the desktop layout keeps its wide margins and centred footer', async ({ page }) => {
  await openReader(page);
  const s = await page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const paper = getComputedStyle(sr.querySelector('.obr-paper'));
    const foot = getComputedStyle(sr.querySelector('.obr-footer'));
    return { pad: paper.paddingLeft, padR: paper.paddingRight,
             justify: foot.justifyContent, vw: window.innerWidth };
  });
  expect(s.vw).toBeGreaterThan(840);    // otherwise the narrow block applies and this proves nothing
  expect(s.pad).toBe('44px');
  expect(s.padR).toBe('44px');
  expect(s.justify).toBe('center');
});

test('an external maxBookWidth change applies live to an open reader', async ({ page }) => {
  await openReader(page);
  const before = await paperWidth(page);
  // Simulate the Options page capping the width while the reader is open.
  await page.evaluate(() => globalThis.OBR.saveSettings({ maxBookWidth: 600 }));
  await expect.poll(() => paperWidth(page)).toBeLessThan(before - 100);
});

test.describe('Spine shadow and Max book width', () => {
  // The centre spine: whether its shadow shows, its box, and the gap between the two pages of
  // the spread, from the column geometry layout() set (the left page ends colW into the viewport).
  const spine = (page) => page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const el = sr.querySelector('.obr-spine');
    const pages = sr.querySelector('.obr-pages');
    const vp = sr.querySelector('.obr-viewport').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const colW = parseFloat(pages.style.columnWidth), gap = parseFloat(pages.style.columnGap);
    return { shown: getComputedStyle(el).display !== 'none', left: r.left, right: r.right, width: r.width,
      gapLeft: vp.left + colW, gapRight: vp.left + colW + gap, gap, colW };
  });
  // Aa's Max book width control: the track position, its range, and the readout beside it.
  const aaWidth = (page) => page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const r = sr.querySelector('.obr-pop[data-for="type"] input.obr-width');
    return r && { value: r.value, min: r.min, max: r.max, shown: r.getClientRects().length > 0,
      readout: sr.querySelector('.obr-width-val').textContent };
  });
  const widthTrack = (page) => page.locator('#obr-host >> .obr-pop[data-for="type"] input.obr-width');
  // A drag that lands on `value`, as the track reports it: input while moving, change on release.
  const dragTo = (page, value) => widthTrack(page).evaluate((el, v) => {
    el.value = String(v === 'top' ? el.max : v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);

  test('the spine shadow follows its setting, and the gap between the pages stays as Spine width sets it', async ({ page }) => {
    await openReader(page);
    const on = await spine(page);
    expect(on.shown).toBe(true); // on by default
    expect(on.gap).toBe(80);

    await page.evaluate(() => OBR.saveSettings({ spineShadow: false })); // as the Options checkbox does
    await expect.poll(() => spine(page).then((s) => s.shown)).toBe(false);
    const off = await spine(page);
    expect({ gap: off.gap, colW: off.colW }).toEqual({ gap: on.gap, colW: on.colW });

    await page.evaluate(() => OBR.saveSettings({ spineShadow: true }));
    await expect.poll(() => spine(page).then((s) => s.shown)).toBe(true);
    const back = await spine(page);
    expect({ gap: back.gap, colW: back.colW }).toEqual({ gap: on.gap, colW: on.colW });
  });

  test('the spine shadow is never wider than the gap, so it stays off the text', async ({ page }) => {
    await seedSettings(page, { gutter: 24 });
    await openReader(page);
    let s = await spine(page);
    expect(s.shown).toBe(true);
    expect(s.gap).toBe(24);
    expect(s.width).toBeGreaterThan(0);
    expect(s.left).toBeGreaterThanOrEqual(s.gapLeft - 0.5);
    expect(s.right).toBeLessThanOrEqual(s.gapRight + 0.5);

    // A gap wider than the shadow keeps the full 60px shadow, still inside the gap.
    await page.evaluate(() => OBR.saveSettings({ gutter: 100 }));
    await expect.poll(() => spine(page).then((x) => x.gap)).toBe(100);
    s = await spine(page);
    expect(s.width).toBeCloseTo(60, 1);
    expect(s.left).toBeGreaterThanOrEqual(s.gapLeft - 0.5);
    expect(s.right).toBeLessThanOrEqual(s.gapRight + 0.5);
  });

  test('settings saved before the spine-shadow switch existed load with the shadow on, nothing else reset', async ({ page }) => {
    await seedSettings(page, { gutter: 100, fontSize: 22, theme: 'dark', maxBookWidth: 1000 });
    expect(await page.evaluate(() => OBR.loadSettings()))
      .toMatchObject({ spineShadow: true, gutter: 100, fontSize: 22, theme: 'dark', maxBookWidth: 1000 });
    await openReader(page);
    const s = await spine(page);
    expect(s.shown).toBe(true);
    expect(s.gap).toBe(100);
    expect(await readState(page)).toMatchObject({ theme: 'dark', fontSize: 22 });
    expect(await paperWidth(page)).toBe(1000);
  });

  test('Max book width in Aa narrows the book, keeps it across a reopen, and its top is Full', async ({ page }) => {
    await openReader(page);
    const full = await paperWidth(page);
    await clickInReader(page, '[data-pop="type"]');
    // 1280px window: the book is 1256px at Full, so the track ends at 1240 and every step narrows it.
    expect(await aaWidth(page)).toEqual({ value: '1240', min: '800', max: '1240', shown: true, readout: 'Full' });

    await dragTo(page, 1000);
    await expect.poll(() => paperWidth(page)).toBe(1000);
    expect(await aaWidth(page)).toMatchObject({ value: '1000', readout: '1000 px' });
    expect((await page.evaluate(() => OBR.loadSettings())).maxBookWidth).toBe(1000); // the Options setting

    await page.evaluate(() => OBR.close());
    await openReader(page);
    expect(await paperWidth(page)).toBe(1000);
    await clickInReader(page, '[data-pop="type"]');
    expect(await aaWidth(page)).toMatchObject({ value: '1000', readout: '1000 px' });

    // The top of the track stores Full (0), the value Options' own Full writes.
    await dragTo(page, 'top');
    await expect.poll(() => paperWidth(page)).toBe(full);
    expect(await aaWidth(page)).toMatchObject({ value: '1240', readout: 'Full' });
    expect((await page.evaluate(() => OBR.loadSettings())).maxBookWidth).toBe(0);
  });

  test('arrow keys on the Aa width control change the width and never turn the page', async ({ page }) => {
    await openReader(page);
    const full = await paperWidth(page);
    await clickInReader(page, '[data-pop="type"]');
    await widthTrack(page).focus();

    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => paperWidth(page)).toBe(1220);
    await page.keyboard.press('ArrowDown'); // a page turn anywhere else
    await expect.poll(() => paperWidth(page)).toBe(1200);
    expect((await readState(page)).indicator).toMatch(/^1\D2\b/); // still the first spread
    expect((await page.evaluate(() => OBR.loadSettings())).maxBookWidth).toBe(1200);

    await page.keyboard.press('ArrowRight'); // a page turn anywhere else
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => paperWidth(page)).toBe(full); // back at the top: Full
    expect((await readState(page)).indicator).toMatch(/^1\D2\b/);
    expect(await aaWidth(page)).toMatchObject({ value: '1240', readout: 'Full' });
  });

  test('a slider on the page that still has focus when the reader opens does not stop the arrow keys', async ({ page }) => {
    await page.evaluate(() => {
      const r = Object.assign(document.createElement('input'), { type: 'range', id: 'page-slider', min: 0, max: 100, value: 50 });
      r.style.cssText = 'position:fixed;top:0;left:0';
      document.body.appendChild(r);
      r.focus();
    });
    await openReader(page);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => readState(page).then((s) => s.indicator)).toMatch(/^3\D4\b/);
    expect(await page.evaluate(() => document.getElementById('page-slider').value)).toBe('50');
  });

  test('a window too narrow to narrow the book leaves the width control out of Aa', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 800 });
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    expect((await aaWidth(page)).shown).toBe(false);
    await page.setViewportSize({ width: 1280, height: 800 }); // the resize closes Aa; reopen it
    await expect.poll(() => paperWidth(page)).toBeGreaterThan(1200);
    await clickInReader(page, '[data-pop="type"]');
    expect((await aaWidth(page)).shown).toBe(true);
  });
});

test('the Aa columns segments set 3 and 4 columns per spread', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).indicator).toMatch(/^1\D2\b/); // default: 2 per spread

  await clickReaderAction(page, 'columns', 3);
  await expect.poll(() => readState(page).then((s) => s.indicator)).toMatch(/^1\D3\b/);

  await clickReaderAction(page, 'columns', 4);
  await expect.poll(() => readState(page).then((s) => s.indicator)).toMatch(/^1\D4\b/);
});

test('Space turns the page forward and Shift+Space back', async ({ page }) => {
  await openReader(page);
  const start = (await readState(page)).translateX;
  await page.keyboard.press('Space');
  await expect.poll(async () => (await readState(page)).translateX).toBeLessThan(start);
  await page.keyboard.press('Shift+Space');
  await expect.poll(async () => (await readState(page)).translateX).toBe(start);
});

test('flips forward and back with the arrow keys', async ({ page }) => {
  await openReader(page);
  const start = await readState(page);

  await page.keyboard.press('ArrowRight');
  const fwd = await readState(page);
  expect(fwd.translateX).toBeLessThan(start.translateX); // moved left (next spread)
  expect(fwd.indicator).not.toBe(start.indicator);

  await page.keyboard.press('ArrowLeft');
  const back = await readState(page);
  expect(back.translateX).toBe(start.translateX);
  expect(back.indicator).toBe(start.indicator);
});

test('Home and End jump to the first and last spread', async ({ page }) => {
  await openReader(page);

  await page.keyboard.press('End');
  const end = await readState(page);
  expect(end.translateX).toBeLessThan(0);

  await page.keyboard.press('Home');
  const home = await readState(page);
  expect(home.translateX).toBe(0);
});

test('clicking near the right edge advances the page', async ({ page }) => {
  await openReader(page);
  const start = await readState(page);

  // No blocking overlay any more — a plain click in the right edge band turns the page.
  const vp = page.viewportSize();
  await page.mouse.click(Math.round(vp.width * 0.9), Math.round(vp.height * 0.5));
  const after = await readState(page);
  expect(after.translateX).toBeLessThan(start.translateX);
});

test('a click in the edge band does not turn the page while text is selected', async ({ page }) => {
  await openReader(page);
  const start = await readState(page);

  // Select content inside the reader's (open) shadow DOM, then fire a click in the right edge
  // band WITHOUT a preceding mousedown (which would collapse the selection). The flip guard must
  // win — otherwise double-click-to-select-a-word near the edge would flip the page mid-selection.
  await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const p = root.querySelector('.obr-pages p') || root.querySelector('p');
    const sel = root.getSelection ? root.getSelection() : getSelection();
    sel.removeAllRanges();
    const r = document.createRange(); r.selectNodeContents(p); sel.addRange(r);
    p.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: window.innerWidth * 0.9, clientY: window.innerHeight * 0.5 }));
  });
  const after = await readState(page);
  expect(after.translateX).toBe(start.translateX); // selection present → no flip
});

/* ---------------------------------------------------- 3D "book" page turn ----
   The default viewport (1280px) gives 2 columns/spread, so these run the book path. */
const flipLayers = (page) => page.locator('#obr-host >> .obr-flip-layer').count();

// The turn is deliberately slowed so the synchronously-built leaf reliably outlives the query
// round-trip even under load — a fast default turn can finish before count() runs. Every wait
// downstream is expressed as a MULTIPLE of this, never as a flat millisecond number.
const TURN_MS = 1200;

// The single teardown budget for every leaf-cleanup assertion below — one generous ceiling, so no
// test carries a flat millisecond number of its own again. The two modes do not run at the same
// speed (a book turn lasts transitionMs, a curl lasts CURL_DURATION() = max(760, transitionMs*1.9)),
// which is what made the old per-test numbers mean wildly different things: 2.6x for one, 5.9x for
// another. Ratio is not the point; ABSOLUTE HEADROOM is, because teardown carries fixed overhead
// that does NOT scale with the transition (animation start latency, the leafAnim.finished promise
// settling, the poll's own round-trip, CPU contention on a loaded runner). Measured teardown is
// 1.0-1.5s for a single turn and 1.5-2.0s for an interrupted one; the flat budgets left ~2.2s over
// the animation, this leaves ~7.3s over the slowest transition below (a 2280ms pinned curl).
//
// Every test below pins transitionMs to TURN_MS. Do NOT "cover the defaults" by unpinning one of
// them to widen this budget: the tests also make one-shot synchronous leaf assertions immediately
// after the keypress, and those live inside the ANIMATION's window, not this one. Unpinning trades
// 2280ms of curl for 760ms — it buys headroom here by taking 3x more away there.
//
// That thin margin is what failed the soft-curl test below on CI at v1.8.1 — on the first attempt
// AND the retry — while the release job for the same commit passed, and the same class of margin
// blocked the v1.7.2 release outright. A leaf that genuinely leaks is NEVER removed, so a generous
// ceiling costs no sensitivity: with the removal in endActiveFlip() disabled, all four assertions
// below still fail.
const LEAF_TEARDOWN_MS = TURN_MS * 8;

test('the book page-turn floats a transient leaf and then cleans it up', async ({ page }) => {
  await page.evaluate((ms) => globalThis.OBR.saveSettings({ pageTurn: 'book', transitionMs: ms }), TURN_MS);
  await openReader(page);
  // Let the late font/image relayout fire first — layout() ends any in-flight turn, so flipping
  // before it settles would legitimately abort the leaf we're about to assert on.
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);

  await page.keyboard.press('ArrowRight');
  expect(await flipLayers(page)).toBe(1);            // built synchronously in the flip handler
  // Teardown fires when the turn ENDS, so the budget scales with TURN_MS (see LEAF_TEARDOWN_MS).
  await expect.poll(() => flipLayers(page), { timeout: LEAF_TEARDOWN_MS }).toBe(0);
});

test('the book turn settles to the exact same state as the plain flip (additive overlay)', async ({ page }) => {
  // Pin the transition too: the assertion is about the SETTLED state, not the speed, and a pinned
  // turn is what lets the teardown budget below be a multiple rather than a flat number.
  await page.evaluate((ms) => globalThis.OBR.saveSettings({ pageTurn: 'book', transitionMs: ms }), TURN_MS);
  await openReader(page);
  await page.keyboard.press('ArrowRight');
  const mid = await readState(page); // real strip already snapped to the destination
  expect(mid.translateX).toBeLessThan(0);

  await expect.poll(() => flipLayers(page), { timeout: LEAF_TEARDOWN_MS }).toBe(0);
  const after = await readState(page);
  // The transient leaf never touches the real strip — final state == the snapped state.
  expect(after.translateX).toBe(mid.translateX);
  expect(after.indicator).toBe(mid.indicator);
});

for (const mode of ['slide', 'off']) {
  test(`pageTurn:'${mode}' advances without ever creating a leaf`, async ({ page }) => {
    await page.evaluate((m) => globalThis.OBR.saveSettings({ pageTurn: m }), mode);
    await openReader(page);
    const start = await readState(page);

    await page.keyboard.press('ArrowRight');
    expect(await flipLayers(page)).toBe(0);          // no 3D leaf in slide/off mode
    const after = await readState(page);
    expect(after.translateX).toBeLessThan(start.translateX); // but the page still advanced
  });
}

test('prefers-reduced-motion forces an instant flip with no leaf', async ({ page }) => {
  // reduceMotion is captured when reader.js loads, so set it before re-injecting.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoArticle(page);
  await injectReader(page);
  await openReader(page);
  const start = await readState(page);

  await page.keyboard.press('ArrowRight');
  expect(await flipLayers(page)).toBe(0);
  const after = await readState(page);
  expect(after.translateX).toBeLessThan(start.translateX);
});

test('rapid flips strand no leaf and advance by two spreads', async ({ page }) => {
  // Pin the turn. The point of this test is the INTERRUPT, and a slowed turn makes the second
  // press reliably land mid-flight instead of racing a 760ms curl.
  await page.evaluate((ms) => globalThis.OBR.saveSettings({ pageTurn: 'curl', transitionMs: ms }), TURN_MS);
  await openReader(page);
  const start = await readState(page);

  await page.keyboard.press('ArrowRight');
  const one = await readState(page);
  await page.keyboard.press('ArrowRight'); // interrupts the first turn mid-flight
  const two = await readState(page);

  expect(one.translateX).toBeLessThan(start.translateX);
  expect(two.translateX).toBeLessThan(one.translateX); // second flip advanced further
  await expect.poll(() => flipLayers(page), { timeout: LEAF_TEARDOWN_MS }).toBe(0); // nothing orphaned
});

test('the soft curl turn floats a transient leaf, then settles to the plain-flip state', async ({ page }) => {
  // Pinned for the SYNCHRONOUS assertion below, not for the teardown poll. The curl runs on its
  // own duration — CURL_DURATION() = max(760, transitionMs * 1.9) — so a pinned 1200ms turn gives
  // that one-shot flipLayers() read a 2280ms window instead of the default 760ms.
  await page.evaluate((ms) => globalThis.OBR.saveSettings({ pageTurn: 'curl', transitionMs: ms }), TURN_MS);
  await openReader(page);
  // Let the late font/image relayout fire first — layout() ends any in-flight turn, so flipping
  // before it settles would legitimately abort the leaf we're about to assert on.
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);

  await page.keyboard.press('ArrowRight');
  expect(await flipLayers(page)).toBe(1);                 // curl overlay built synchronously
  const mid = await readState(page);
  expect(mid.translateX).toBeLessThan(0);                 // real strip already at destination

  await expect.poll(() => flipLayers(page), { timeout: LEAF_TEARDOWN_MS }).toBe(0); // sliced strips cleaned up
  const after = await readState(page);
  expect(after.translateX).toBe(mid.translateX);          // additive: real strip untouched
  expect(after.indicator).toBe(mid.indicator);
});

// Regression test for "the page turn sometimes takes the wrong image". A turn is drawn from
// CLONES of the strip, and a cloned <img> does not inherit the original's loaded state — with
// nothing to size it from it lays out at 0, the clone re-breaks every column after it
// (column-fill: auto), and panel N stops being page N. The snapshot therefore PINS every
// replaced element to an inline px box measured off the live strip, which is what makes the
// clone's layout independent of load state.
//
// The pin must be an INLINE STYLE: `.obr-pages img` sets `width: auto`/`height: auto` as author
// rules, which outrank width/height ATTRIBUTES — an attribute-based version of this measures
// 0x0 in real Chromium and would leave the bug in place while looking fixed.
test('a turn clone pins its media to the live boxes, so it paginates identically', async ({ page }) => {
  // late-image-article's <img> carries NO width/height of its own (and is deliberately slow),
  // which is the real-world shape — tall-figures would prove less, because its markup already
  // dimensions every figure. It is also the harder case: the image is 40x1400, so the reader's
  // max-height cap is what decides the final box the pin has to reproduce.
  await page.goto('/late-image-article.html', { waitUntil: 'load' });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'curl' }));
  await openReader(page);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);

  await page.keyboard.press('ArrowRight');
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const live = root.querySelector('.obr-pages:not(.obr-leaf-pages)');
    const clone = root.querySelector('.obr-flip-layer .obr-leaf-pages');
    if (!live || !clone) return null;
    const liveImgs = [...live.querySelectorAll('img')];
    const cloneImgs = [...clone.querySelectorAll('img')];
    return {
      imgs: liveImgs.length,
      pinned: cloneImgs.filter((im) => im.style.width && im.style.height).length,
      matched: cloneImgs.filter((im, i) => liveImgs[i] && Math.abs(
        parseFloat(im.style.height) - liveImgs[i].getBoundingClientRect().height) < 0.5).length,
      liveW: live.scrollWidth,
      cloneW: clone.scrollWidth,
      desyncs: globalThis.OBR._diagReader().flipDesyncs,
    };
  });

  expect(r).not.toBeNull();
  expect(r.imgs).toBeGreaterThan(0);      // the fixture really does carry images
  expect(r.pinned).toBe(r.imgs);          // every cloned image has an explicit box...
  expect(r.matched).toBe(r.imgs);         // ...and it is the live strip's box
  expect(r.cloneW).toBe(r.liveW);         // so the two paginate to the same column count
  expect(r.desyncs).toBe(0);              // and the engine agrees nothing drifted
});

// A cloned <video>/<audio> is a whole new media player — it fetches, buffers and decodes its
// source by itself — and a cloned <object>/<embed> is a whole nested document. A curl turn copies
// the strip ~20 times, so a turn that keeps them starts ~20 of each per element. Every one in the
// turn must be inert; the reader's own must keep playing.
test('a page turn copies no live media player or embedded document', async ({ page }) => {
  await gotoFixture(page, 'video-article.html');
  await injectReader(page);
  await page.evaluate((ms) => globalThis.OBR.saveSettings({ pageTurn: 'curl', transitionMs: ms }), TURN_MS);
  await openReader(page);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);

  await page.keyboard.press('ArrowRight');
  // A clone that kept its source starts resource selection a task later, then fetches:
  // give it time to, inside the turn's window.
  await page.waitForTimeout(250);
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const live = root.querySelector('.obr-pages:not(.obr-leaf-pages)');
    const layer = root.querySelector('.obr-flip-layer');
    const clones = layer ? [...layer.querySelectorAll('video, audio')] : [];
    const sourced = (m) => !!(m.getAttribute('src') || m.querySelector('source'));
    return {
      layers: root.querySelectorAll('.obr-flip-layer').length,
      clones: clones.length,
      live: clones.filter((m) => sourced(m) || m.currentSrc || m.networkState !== m.NETWORK_EMPTY).length,
      media: live.querySelectorAll('video, audio').length,
      mediaSourced: [...live.querySelectorAll('video, audio')].filter(sourced).length,
      embeds: live.querySelectorAll('embed, object').length,
      clonedEmbeds: layer ? layer.querySelectorAll('embed, object').length : -1,
      desyncs: globalThis.OBR._diagReader().flipDesyncs,
    };
  });

  expect(r.layers).toBe(1);                 // the turn is still animating...
  expect(r.desyncs).toBe(0);                // ...and its stand-in boxes paginate exactly like the live strip
  expect(r.media).toBe(5);                  // the fixture's four videos and one audio all survive extraction
  expect(r.embeds).toBe(1);                 // and so does its YouTube-named <embed>
  expect(r.clones).toBeGreaterThanOrEqual(r.media * 2); // a curl turn really does copy them, many times over
  expect(r.live).toBe(0);                   // and not one copy is a player
  expect(r.clonedEmbeds).toBe(0);           // nor a nested document
  expect(r.mediaSourced).toBe(r.media);     // the reader's own players keep their sources
});

// The reader's media players, by document order:
// [film, <source> video, audio, GIF-style clip, video autoplaying with sound].
const LIVE = "document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages:not(.obr-leaf-pages)')";
function mediaState(page) {
  return page.evaluate((LIVE) => [...eval(LIVE).querySelectorAll('video, audio')].map((m) => !m.paused), LIVE);
}
function playMedia(page, idx) {
  return page.evaluate(([LIVE, idx]) => Promise.all(idx.map((i) => {
    const m = eval(LIVE).querySelectorAll('video, audio')[i];
    m.muted = true; // muted play needs no user gesture
    return m.play();
  })), [LIVE, idx]);
}
// Which media are wholly inside the visible spread.
function mediaOnScreen(page) {
  return page.evaluate((LIVE) => {
    const vp = document.getElementById('obr-host').shadowRoot.querySelector('.obr-viewport').getBoundingClientRect();
    return [...eval(LIVE).querySelectorAll('video, audio')]
      .map((m) => { const r = m.getBoundingClientRect(); return r.left >= vp.left && r.right <= vp.right; });
  }, LIVE);
}
function indicator(page) {
  return page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-indicator').textContent);
}
async function openVideoArticle(page) {
  await gotoFixture(page, 'video-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' })); // turns land at once, so boxes are final
  await openReader(page);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);
}
// Turn forward until the GIF-style clip (media index 3) is on screen; returns how many turns.
async function turnToClip(page) {
  for (let n = 1; n <= 12; n++) {
    await page.keyboard.press('ArrowRight');
    if ((await mediaOnScreen(page))[3]) return n;
  }
  throw new Error('the clip never came on screen');
}

test('a turn pauses a playing video it carries off the spread, never one still on it, and never audio', async ({ page }) => {
  await openVideoArticle(page);
  expect(await indicator(page)).toMatch(/^1–2 /);
  expect((await mediaOnScreen(page)).slice(0, 3)).toEqual([true, false, false]); // only the film is on the first spread

  await playMedia(page, [0, 2]);
  await page.keyboard.press('Home');            // re-applies the spread it is already on
  expect((await mediaState(page)).slice(0, 3)).toEqual([true, false, true]); // a video still on screen plays on

  await page.keyboard.press('ArrowRight');
  expect((await mediaState(page)).slice(0, 3)).toEqual([false, false, true]); // the film left the spread; audio plays on

  await page.keyboard.press('ArrowLeft');
  expect((await mediaState(page)).slice(0, 3)).toEqual([false, false, true]); // a video the user started does not restart

  await page.keyboard.press('Escape');           // the host is only hidden on close
  expect((await mediaState(page)).some(Boolean)).toBe(false);
});

test('a muted autoplay clip is left to the browser, which plays it only while it is on screen', async ({ page }) => {
  await openVideoArticle(page);
  const clipPlays = async () => (await mediaState(page))[3];
  expect((await mediaOnScreen(page))[3]).toBe(false);
  await expect.poll(() => page.evaluate((LIVE) => eval(LIVE).querySelectorAll('video')[2].readyState, LIVE)).toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(200);
  expect(await clipPlays()).toBe(false);        // loaded, but held back off screen

  await turnToClip(page);
  await expect.poll(clipPlays).toBe(true);      // on screen: it loops, as the page meant

  await page.keyboard.press('ArrowRight');
  expect((await mediaOnScreen(page))[3]).toBe(false);
  await expect.poll(clipPlays).toBe(false);     // turned past: held back again

  await page.keyboard.press('ArrowLeft');
  await expect.poll(clipPlays).toBe(true);      // and back: a clip with no controls never stays frozen
});

test('a video autoplaying with sound off the spread is paused the moment it starts', async ({ page }) => {
  // Record every play event in the reader's shadow root (media events do not leave it), so the
  // test knows the autoplay was really attempted rather than passing on a video that never tried.
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    window.__plays = [];
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      r.addEventListener('play', (e) => window.__plays.push(e.target.getAttribute('src')), true);
      return r;
    };
  });
  await gotoFixture(page, 'video-article.html');
  await injectReader(page);
  await page.keyboard.press('Shift');           // a user gesture: Chrome now lets the page autoplay with sound
  await openReader(page);
  await expect.poll(() => page.evaluate(() => window.__plays.some((u) => u.endsWith('/clip.webm?talk')))).toBe(true);
  const talk = await page.evaluate((LIVE) => {
    const v = eval(LIVE).querySelectorAll('video')[3];
    return { muted: v.muted, paused: v.paused };
  }, LIVE);
  expect((await mediaOnScreen(page))[4]).toBe(false);
  expect(talk.muted).toBe(false);               // not one the browser holds back by itself
  expect(talk.paused).toBe(true);               // it started, and the reader stopped it
});

test('a click on a player with controls is the player\'s, but the edge band over a bare clip still turns', async ({ page }) => {
  await openVideoArticle(page);
  const vw = page.viewportSize().width;
  const band = (box) => { // a point inside both the box and an edge band, or null
    const left = [box.x, Math.min(box.x + box.width, vw * 0.28)], right = [Math.max(box.x, vw * 0.72), box.x + box.width];
    const [a, b] = left[1] - left[0] > 8 ? left : right[1] - right[0] > 8 ? right : [NaN, NaN];
    return Number.isNaN(a) ? null : { x: Math.round((a + b) / 2), y: Math.round(box.y + box.height / 3) };
  };

  const film = await page.locator('#obr-host .obr-pages video').first().boundingBox();
  const at = band(film);
  expect(at).not.toBeNull();
  const before = await indicator(page);
  await page.mouse.click(at.x, at.y);
  // The player waits out a possible double-click (fullscreen) before it toggles playback.
  await expect.poll(async () => (await mediaState(page))[0]).toBe(true); // the click reached the player
  expect(await indicator(page)).toBe(before);   // and turned no page

  await turnToClip(page);
  const clip = await page.locator('#obr-host .obr-pages video').nth(2).boundingBox();
  const at2 = band(clip);
  expect(at2).not.toBeNull();
  const onClip = await indicator(page);
  await page.mouse.click(at2.x, at2.y);
  await expect.poll(() => indicator(page)).not.toBe(onClip); // a bare clip ignores clicks: the band turns
});

test('a video the user keeps playing off the spread plays on: picture-in-picture, a media key', async ({ page }) => {
  await openVideoArticle(page);
  await playMedia(page, [0]);
  await page.keyboard.press('Shift');           // a fresh user gesture, which picture-in-picture needs
  const pip = await page.evaluate((LIVE) => eval(LIVE).querySelector('video').requestPictureInPicture()
    .then(() => 'ok', (e) => e.name + ': ' + e.message), LIVE);
  expect(pip).toBe('ok');
  await page.keyboard.press('ArrowRight');
  expect((await mediaOnScreen(page))[0]).toBe(false);
  expect((await mediaState(page))[0]).toBe(true); // in its own window, it is still on screen

  await page.evaluate(() => document.exitPictureInPicture());
  await page.keyboard.press('ArrowRight');      // now a turn does pause it
  expect((await mediaState(page))[0]).toBe(false);
  await playMedia(page, [0]);                   // stands in for a media key: a play that is not autoplay
  await page.waitForTimeout(100);
  expect((await mediaState(page))[0]).toBe(true); // the user's to keep, until the next turn
});

test('while a video is fullscreen the keys are its own and the reader stays on its spread', async ({ page }) => {
  await openVideoArticle(page);
  await playMedia(page, [0]);
  // Headless never resizes the window on fullscreen, and here a requestFullscreen called from a
  // button inside the reader's shadow root was refused ("TypeError: not granted"). So the
  // fullscreen STATE is stood in for — the video, as the reader's shadow root and the document
  // report it while it is fullscreen — and the resize is driven by hand.
  const fullscreen = (on) => page.evaluate((on) => {
    const root = document.getElementById('obr-host').shadowRoot;
    const v = root.querySelector('.obr-pages video');
    const real = (globalThis.__fsReal = globalThis.__fsReal || new Map());
    for (const [proto, el] of [[ShadowRoot.prototype, v], [Document.prototype, root.host]]) {
      if (on) {
        real.set(proto, Object.getOwnPropertyDescriptor(proto, 'fullscreenElement'));
        Object.defineProperty(proto, 'fullscreenElement', { configurable: true, get: () => el });
      } else Object.defineProperty(proto, 'fullscreenElement', real.get(proto));
    }
  }, on);
  await fullscreen(true);
  const before = await indicator(page);
  // The box layout() sizes the strip to: it changes with the window, so it moves on any relayout.
  const strip = () => page.evaluate(() => {
    const p = document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages');
    return p.style.width + ' x ' + p.style.height;
  });
  const box = await strip();

  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);               // past the resize debounce
  expect(await indicator(page)).toBe(before);   // no turn behind the video
  expect(await strip()).toBe(box);              // and no re-pagination at the fullscreen size
  expect((await mediaState(page))[0]).toBe(true); // so nothing paused it

  await fullscreen(false);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(300);
  expect(await indicator(page)).toBe(before);   // back on the same spread
  expect((await mediaState(page))[0]).toBe(true); // still playing
});

// The guard of last resort, driven through the only thing that reproduces a re-paginating
// clone: a snapshot whose media collapse (OBR._pinPass seam, same shape as OBR._fitPass —
// and note it pins to ZERO rather than skipping, because a merely un-pinned clone re-fetches
// from cache and sizes itself fine). This test is the point of the seam: TWO successive
// versions of this guard shipped INERT because nothing in the suite could reach them, each
// looking correct in review. With the media collapsed the clone's columns re-break, and the
// turn must refuse to animate rather than show a page the reader never asked for.
test('a snapshot whose media collapse is caught by the guard, which refuses to animate it', async ({ page }) => {
  await gotoTallFigures(page);   // many images == a clone that really does re-paginate
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'curl' }));
  await page.evaluate(() => { globalThis.OBR._pinPass = false; });
  await openReader(page);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(200);

  await page.keyboard.press('ArrowRight');
  const r = await page.evaluate(() => ({
    diag: globalThis.OBR._diagReader(),
    layers: document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-flip-layer').length,
    tx: document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages').style.transform,
  }));

  expect(r.diag.flipDesyncs).toBeGreaterThan(0);            // the guard actually ran...
  expect(r.diag.lastFlipDesync.kind).toBe('clone-repaginated');
  expect(r.diag.lastFlipDesync.why).toBeTruthy();           // ...and named the divergence
  expect(r.layers).toBe(0);                                 // overlay dropped, no wrong page
  expect(r.tx).toContain('translateX(-');                   // the real strip still turned
});

// The other half of the same bug: a reflow the engine never subscribed to (a font face that
// swaps in after fonts.ready already resolved) leaves totalColumns/totalSpreads describing a
// layout the strip no longer has, so the turn's index math targets the wrong columns. Growing
// the content behind the engine's back reproduces exactly that state; the next turn must
// notice and re-measure BEFORE computing its target.
test('a reflow the engine never heard about is detected and healed before the next turn', async ({ page }) => {
  await openReader(page);
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);
  const before = await readState(page);
  expect(await page.evaluate(() => globalThis.OBR._diagReader().flipDesyncs)).toBe(0);

  await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const filler = document.createElement('p');
    filler.textContent = 'lorem ipsum dolor sit amet '.repeat(400);
    root.querySelector('.obr-content').appendChild(filler);
  });
  // Nothing told the engine, so its cached count is now a lie — the precondition of the bug.
  expect((await readState(page)).totalColumns).toBe(before.totalColumns);

  await page.keyboard.press('ArrowRight');
  const diag = await page.evaluate(() => globalThis.OBR._diagReader());
  const after = await readState(page);

  expect(diag.flipDesyncs).toBeGreaterThan(0);                     // detector fired...
  expect(after.totalColumns).toBeGreaterThan(before.totalColumns); // ...and it re-measured
  // Deliberately NOT asserting lastFlipDesync.kind: the same flip() continues into
  // flipOverlayValid, which may record a later desync of its own and overwrite it. The
  // re-measure above is the behaviour that matters, and only the stale-pagination path
  // produces it.
});

// Regression test for the leaf-size bug: the turning leaf and the laid-page overlay must
// each span a FULL page (half the paper, full height) — NOT just the smaller text/viewport
// area. offsetWidth/offsetHeight read the layout box, so they ignore the rotation transform.
for (const mode of ['curl', 'book']) {
  test(`the turning page (${mode}) is sized to the full paper page, not the text area`, async ({ page }) => {
    await page.evaluate((m) => globalThis.OBR.saveSettings({ pageTurn: m }), mode);
    await openReader(page);
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.waitForTimeout(150);

    await page.keyboard.press('ArrowRight');
    const sz = await page.evaluate((leafSel) => {
      const root = document.getElementById('obr-host').shadowRoot;
      const leaf = root.querySelector(leafSel);
      const stat = root.querySelector('.obr-flip-static');
      const paper = root.querySelector('.obr-paper');
      if (!leaf || !stat || !paper) return null;
      return {
        leafW: leaf.offsetWidth, leafH: leaf.offsetHeight,
        statW: stat.offsetWidth, statH: stat.offsetHeight,
        paperW: paper.offsetWidth, paperH: paper.offsetHeight,
      };
    }, mode === 'curl' ? '.obr-curl' : '.obr-leaf');

    expect(sz).not.toBeNull();
    expect(sz.leafH).toBe(sz.paperH);                          // full page height (incl. margins)
    expect(sz.statH).toBe(sz.paperH);
    expect(Math.abs(sz.leafW - sz.paperW / 2)).toBeLessThanOrEqual(1); // one full page wide
    expect(Math.abs(sz.statW - sz.paperW / 2)).toBeLessThanOrEqual(1);
  });
}

test('the Aa theme segments set light and dark, and the choice persists', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).theme).toBe('paper');

  await clickReaderAction(page, 'theme', 'light');
  expect((await readState(page)).theme).toBe('light');

  await clickReaderAction(page, 'theme', 'dark');
  expect((await readState(page)).theme).toBe('dark');

  // Persisted to (shimmed) chrome.storage.sync.
  const stored = await page.evaluate(
    () => new Promise((r) => chrome.storage.sync.get('obr_settings', (d) => r(d.obr_settings)))
  );
  expect(stored.theme).toBe('dark');
});

test('the topbar theme button cycles paper → light → dark → paper in one tap each', async ({ page }) => {
  await openReader(page);
  const storedTheme = () => page.evaluate(
    () => new Promise((r) => chrome.storage.sync.get('obr_settings', (d) => r((d.obr_settings || {}).theme)))
  );
  const seen = [(await readState(page)).theme];
  for (let i = 0; i < 3; i++) {
    await clickInReader(page, '.obr-controls [data-act="theme"]');
    const shown = (await readState(page)).theme;
    expect(await storedTheme()).toBe(shown); // each tap persists, not just repaints
    seen.push(shown);
  }
  expect(seen).toEqual(['paper', 'light', 'dark', 'paper']);
});

test('the Auto theme follows the OS color scheme and flips live', async ({ page }) => {
  // Select Auto with the OS in dark mode, then open: 'auto' resolves to the concrete
  // 'dark' overlay class (we never persist the concrete theme — only resolve at render).
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => OBR.saveSettings({ theme: 'auto' }));
  await openReader(page);
  expect((await readState(page)).theme).toBe('dark');

  // Switching the OS to light flips the open reader to 'paper' (the signature light look,
  // not stark-white 'light') live — no reopen — via the prefers-color-scheme listener.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => readState(page).then((s) => s.theme)).toBe('paper');

  // The stored preference stays 'auto' through both resolutions.
  const stored = await page.evaluate(
    () => new Promise((r) => chrome.storage.sync.get('obr_settings', (d) => r(d.obr_settings)))
  );
  expect(stored.theme).toBe('auto');

  // Pressing T while on Auto exits into an explicit concrete theme — from the resolved
  // 'paper' (OS light), the cycle advances to 'light' and persists it (no longer 'auto').
  await page.keyboard.press('t');
  expect((await readState(page)).theme).toBe('light');
  const stored2 = await page.evaluate(
    () => new Promise((r) => chrome.storage.sync.get('obr_settings', (d) => r(d.obr_settings)))
  );
  expect(stored2.theme).toBe('light');
});

test('the A+ / A- buttons change font size within bounds', async ({ page }) => {
  await openReader(page);
  const base = (await readState(page)).fontSize;

  await clickReaderAction(page, 'font+');
  expect((await readState(page)).fontSize).toBe(base + 1);

  await clickReaderAction(page, 'font-');
  await clickReaderAction(page, 'font-');
  expect((await readState(page)).fontSize).toBe(base - 1);
});

test('a held + key grows the text to 60px and stops there, keeping the place', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const before = await readState(page);
  expect(progress(before)).toBeGreaterThan(0.15); // far enough in to lose
  for (let i = 0; i < 50; i++) await page.keyboard.down('+'); // no key up between them: auto-repeat
  await page.keyboard.up('+');
  const s = await readState(page);
  expect(s.fontSize).toBe(60);
  expect(s.totalColumns).toBeGreaterThan(before.totalColumns * 3);
  expect(Math.abs(progress(s) - progress(before))).toBeLessThan(0.03); // one spread of rounding, not twenty-one
  expect(await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-font-size').textContent)).toBe('60 px');
});

// Reading position is held as a fraction (left page / total pages), so a re-paginate
// from a font or column change lands you near where you were — not back on page 1.
const progress = (s) => {
  const left = Number((s.indicator.match(/^\s*(\d+)/) || [, 1])[1]);
  return s.totalColumns ? (left - 1) / s.totalColumns : 0;
};

test('changing font size preserves reading progress (does not reset to page 1)', async ({ page }) => {
  await openReader(page);

  // Read into the article so we have a non-trivial position to protect.
  await page.keyboard.press('End');
  const before = await readState(page);
  expect(before.translateX).toBeLessThan(0); // genuinely past page 1
  const fracBefore = progress(before);
  expect(fracBefore).toBeGreaterThan(0.4);

  await clickReaderAction(page, 'font+');
  const after = await readState(page);
  expect(after.fontSize).toBe(before.fontSize + 1);
  expect(after.translateX).toBeLessThan(0); // did NOT snap back to page 1
  expect(Math.abs(progress(after) - fracBefore)).toBeLessThan(0.2); // roughly same spot
});

test('changing column count preserves reading progress (does not reset to page 1)', async ({ page }) => {
  await openReader(page);

  await page.keyboard.press('End');
  const before = await readState(page);
  expect(before.translateX).toBeLessThan(0);
  const fracBefore = progress(before);
  expect(fracBefore).toBeGreaterThan(0.4);

  await clickReaderAction(page, 'columns', 3); // 2 -> 3 per spread
  const after = await readState(page);
  expect(after.translateX).toBeLessThan(0); // did NOT snap back to page 1
  // Re-anchoring across a column-COUNT change is granular: the restored spread can
  // round up to one full spread of the NEW layout away from the exact fraction
  // (3 cols / totalColumns), and headless CI paginates into fewer columns than a
  // local run, making that spread coarser. So bound the drift by one new-layout
  // spread + a small epsilon, not a fixed fraction.
  const tol = 3 / after.totalColumns + 0.06;
  expect(Math.abs(progress(after) - fracBefore)).toBeLessThan(tol);
});

test('resumes the saved reading position when reopened on the same article', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).translateX).toBe(0); // fresh: starts on page 1

  await page.keyboard.press('End'); // read to the end, then leave
  const left = await readState(page);
  expect(left.translateX).toBeLessThan(0);
  await page.evaluate(() => globalThis.OBR.close());
  // Closing after a page turn scrolls the page to the reading position, so this reopen goes
  // through the scroll anchor, and must still land on the exact spread.
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  // Reopen the same article — should land back exactly where we left off, not page 1.
  await openReader(page);
  const back = await readState(page);
  expect(back.translateX).toBe(left.translateX);
});

for (const action of ['fullpage', 'clear']) {
  test(`leaving a saved pick via ${action} resumes the whole article before any page turn`, async ({ page }) => {
    await page.evaluate(async () => {
      await OBR.savePosition(OBR.positionKey(), 0.66);
      await OBR.savePick(OBR.normalizeHost(location.href), 'article');
    });
    await openReader(page);
    expect((await readState(page)).translateX).toBe(0);
    await clickStatusAction(page, action);
    await expect.poll(() => page.evaluate(() => OBR._diagReader().spread)).toBeGreaterThan(0);
    const resumed = await readState(page);
    expect(Math.abs(progress(resumed) - 0.66)).toBeLessThanOrEqual(1 / resumed.totalColumns);
    await page.evaluate(() => OBR.close());
    await expect.poll(() => page.evaluate(() => OBR.loadPosition(OBR.positionKey()))).toBeCloseTo(progress(resumed));
    expect(await page.evaluate(() => OBR.loadPosition(OBR.positionKey() + '#pick'))).toBe(0);
  });
}

test('returning from a pick keeps the latest turn even if an earlier close saved a different page', async ({ page }) => {
  await openReader(page);
  await page.evaluate(() => OBR.close());
  await openReader(page);
  await page.keyboard.press('End');
  const latest = progress(await readState(page));
  expect(latest).toBeGreaterThan(0);
  await clickReaderAction(page, 'pick');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await clickStatusAction(page, 'save');
  await expect.poll(() => readStatus(page).then((s) => s.acts)).toContain('fullpage');
  await clickStatusAction(page, 'fullpage');
  await expect.poll(() => readState(page).then(progress)).toBeCloseTo(latest);
  await page.evaluate(() => OBR.close());
  await expect.poll(() => storedFraction(page)).toBeCloseTo(latest);
});

test('a new saved pick remembers turns on its very first read', async ({ page }) => {
  await openReader(page);
  await clickReaderAction(page, 'pick');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await clickStatusAction(page, 'save');
  await expect.poll(() => readStatus(page).then((s) => s.acts)).toContain('fullpage');
  await page.keyboard.press('End');
  const f = progress(await readState(page));
  expect(f).toBeGreaterThan(0);
  await page.evaluate(() => OBR.close());
  await expect.poll(() => page.evaluate(() => OBR.loadPosition(OBR.positionKey() + '#pick'))).toBeCloseTo(f);
  expect(await page.evaluate(() => OBR.loadPosition(OBR.positionKey()))).toBe(0);
});

test('threads one pathname apart only by their query keep separate reading positions', async ({ page }) => {
  // Query-routed sites put every thread on one pathname (news.ycombinator.com/item?id=, phpBB
  // viewtopic.php?t=). A fresh visit to a page at its top takes the saved position as the better
  // guess at where the reader is, so a shared position opens thread 2 where thread 1 was left.
  await page.goto('/article.html?id=1');
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('End');
  const left = await readState(page);
  expect(left.translateX).toBeLessThan(0);
  await page.evaluate(() => globalThis.OBR.close());

  await page.goto('/article.html?id=2');
  await injectReader(page);
  await openReader(page);
  expect((await readState(page)).translateX).toBe(0);
  await page.evaluate(() => globalThis.OBR.close());

  // Thread 1 on a fresh visit still resumes, so the start above is not resume being broken.
  await page.goto('/article.html?id=1');
  await injectReader(page);
  await openReader(page);
  expect((await readState(page)).translateX).toBe(left.translateX);
});

test('a stored reading position keeps no text of the query, only its fingerprint', async ({ page }) => {
  // A query can carry a session or sign-in token; the map only ever looks a key up, so the
  // text itself never needs to reach storage.
  await page.goto('/article.html?t=thread-alpha-7');
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('End');
  await page.evaluate(() => globalThis.OBR.close());
  const keys = await page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    'obr_positions', (d) => res(Object.keys(d.obr_positions || {})))));
  const origin = new URL(page.url()).origin;
  expect(keys.filter((k) => k.startsWith(origin + '/article.html'))).toHaveLength(1); // it was stored
  expect(keys.join('\n')).not.toContain('thread-alpha-7');
});

// A shared link opens the reader when the page has loaded; an app-style site draws its article later.
test.describe('a shared link waits for the article to be there', () => {
  const LONG = '<p>' + 'late '.repeat(260) + '</p>';
  // The page as such a site loads it (`shell`, then `article` drawn `ms` later, or at once), and the
  // hand-off. `then` runs as the wait begins. Playwright's evaluate counts as a click, so whether the
  // user has touched the page is set by hand. Answers whether the reader is opening already.
  const share = (page, { ms = 0, article = LONG, shell = 'Loading', used = false, then = '' } = {}) => page.evaluate(({ ms, article, shell, used, then }) => {
    Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { hasBeenActive: used } });
    document.body.innerHTML = shell + '<div id="app"></div>';
    const draw = () => { document.getElementById('app').innerHTML = article; };
    if (ms) setTimeout(draw, ms); else draw();
    const t0 = performance.now();
    window.__waited = 0;
    OBR.openWhenReady({ trigger: 'shared' }).then(() => { window.__waited = performance.now() - t0; });
    const now = OBR._diagReader().opening;
    if (then) new Function(then)();
    return now;
  }, { ms, article, shell, used, then });
  const waited = async (page) => {
    await expect.poll(() => page.evaluate(() => window.__waited), { timeout: 9000 }).toBeGreaterThan(0);
    return page.evaluate(() => window.__waited);
  };
  const shown = async (page) => { const s = await readState(page); return !s.present || s.hostDisplay === 'none' ? null : s.contentText; };
  // Drawn by now, so a closed reader is the wait's doing.
  const drawn = (page) => page.evaluate(() => document.getElementById('app').textContent.includes('late late'));

  for (const [what, article] of [['a long article', LONG], ['a short one', '<p>' + 'late '.repeat(80) + '</p>'],
    ['a poem', ('<p>' + 'late '.repeat(6) + '</p>').repeat(20)], ['plain text', '<pre>' + 'late '.repeat(300) + '</pre>']]) {
    test(what + ' already there opens at once', async ({ page }) => {
      expect(await share(page, { article })).toBe(true);
      await waited(page);
      expect(await shown(page)).toContain('late late');
    });
  }

  for (const [what, shell] of [['Loading', 'Loading'], ['a cookie notice', '<div>' + 'cookie '.repeat(45) + '</div>'],
    ['a menu, a dialog and hidden text', '<nav>' + 'menu '.repeat(90) + '</nav><div role="dialog">' + 'consent '.repeat(90) + '</div><div style="display:none">' + 'hidden '.repeat(240) + '</div>']]) {
    test('an article drawn later opens, not the page that shows ' + what, async ({ page }) => {
      expect(await share(page, { ms: 1300, shell })).toBe(false);
      const ms = await waited(page);
      expect(ms).toBeGreaterThan(1300);
      expect(ms).toBeLessThan(4500);
      expect(await shown(page)).toContain('late late');
    });
  }

  test('an article drawn in pieces opens whole', async ({ page }) => {
    await share(page, { ms: 300, then: "for (const ms of [700, 1100, 1500]) setTimeout(() => { document.getElementById('app').insertAdjacentHTML('beforeend', '<p>' + 'more '.repeat(60) + (ms > 1400 ? 'the end' : '') + '</p>'); }, ms)" });
    await waited(page);
    expect(await shown(page)).toContain('the end');
  });

  test('a page with no text to find still opens, after 5s', async ({ page }) => {
    await share(page, { article: '' });
    expect(await waited(page)).toBeGreaterThan(4900);
    expect(await page.evaluate(() => OBR._diagReader().active)).toBe(true);
  });

  test('reading mode opened and closed by hand meanwhile stays closed', async ({ page }) => {
    await share(page, { ms: 300, then: 'OBR.open().then(() => { window.__byHand = OBR._diagReader().active; OBR.close(); })' });
    await waited(page);
    expect(await page.evaluate(() => window.__byHand)).toBe(true);
    expect(await shown(page)).toBeNull();
  });

  test('image mode in use as the page finishes loading, then closed, ends the wait', async ({ page }) => {
    await gotoFixture(page, 'images.html');
    await injectAll(page);
    await page.evaluate(() => OBR.openGallery());
    expect(await page.evaluate(() => OBR._diagGallery().active)).toBe(true);
    await share(page, { ms: 800, then: 'setTimeout(() => OBR.closeGallery(), 200)' });
    await waited(page);
    await expect.poll(() => drawn(page)).toBe(true);
    await page.waitForTimeout(1200); // past the look that would have opened it
    expect(await page.evaluate(() => [OBR._diagReader().active, OBR._diagGallery().active])).toEqual([false, false]);
  });

  test('a click on the icon that still weighs the pictures is answered first', async ({ page }) => {
    await injectAll(page);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300"/></svg>';
    await page.route('**/slow-*.svg', async (route) => {
      await new Promise((r) => setTimeout(r, 1500)); // no size until past the look that would open the reader
      await route.fulfill({ contentType: 'image/svg+xml', body: svg });
    });
    const shell = Array.from({ length: 12 }, (_, i) => `<img src="/slow-${i}.svg">`).join('');
    await share(page, { ms: 300, article: '<p>' + 'late '.repeat(90) + '</p>', shell,
      then: 'setTimeout(() => { OBR._autoToggle().then((mode) => { window.__picked = mode; }); }, 700)' });
    await waited(page);
    await expect.poll(() => page.evaluate(() => window.__picked)).toBe('images');
    expect(await page.evaluate(() => [OBR._diagReader().active, OBR._diagGallery().active])).toEqual([false, true]);
  });

  test('an auto-open for an address the page has left does not end the wait', async ({ page }) => {
    await injectAll(page);
    await page.evaluate(() => {
      document.body.innerHTML = '<p>' + 'late '.repeat(300) + '</p>';
      const load = OBR.loadSettings;
      OBR.loadSettings = () => new Promise((r) => setTimeout(() => r(load()), 300));
      OBR.open({ trigger: 'auto' });
      history.replaceState({}, '', '?rewritten=1'); // the site's own doing
      return OBR.openWhenReady({ trigger: 'shared' });
    });
    expect(await page.evaluate(() => OBR._diagReader().active)).toBe(true);
  });

  // The click came first and its reader is still opening, or up, as the page finishes loading.
  for (const [what, at] of [['is still opening', 'opening'], ['is up', 'active']]) {
    test(`no message stays over the article when the reader the user clicked for ${what}`, async ({ page }) => {
      await injectAll(page);
      await page.evaluate((at) => {
        // Up already: over a page whose own text is still to come, where the wait would say so.
        document.body.innerHTML = at === 'active' ? '<p>Loading</p>' : '<p>' + 'late '.repeat(300) + '</p>';
        const load = OBR.loadPositionEntry;
        OBR.loadPositionEntry = (...a) => new Promise((r) => setTimeout(() => r(load(...a)), 700));
        const click = OBR._autoToggle();
        return at === 'active' ? click : new Promise((r) => { const look = () => (OBR._diagReader().opening ? r() : setTimeout(look, 5)); look(); });
      }, at);
      await page.evaluate(() => {
        window.__messages = 0;
        const show = OBR._showAutoChip;
        OBR._showAutoChip = (...a) => { window.__messages++; return show(...a); };
        return OBR.openWhenReady({ trigger: 'shared' });
      });
      await expect.poll(() => page.evaluate(() => OBR._diagReader().active)).toBe(true);
      expect(await page.evaluate(() => window.__messages)).toBe(0);
    });
  }

  const PUSH = "setTimeout(() => history.pushState({}, '', '?p=2'), 100)";
  test('the user going to another page ends the wait', async ({ page }) => {
    await share(page, { ms: 300, used: true, then: PUSH });
    await waited(page);
    await expect.poll(() => drawn(page)).toBe(true);
    expect(await shown(page)).toBeNull();
  });

  for (const [what, then] of [['adding to the history', PUSH], ['jumping to a place on the page', "setTimeout(() => { location.hash = '#comments'; }, 100)"],
    ['rewriting its address', "setTimeout(() => history.replaceState({}, '', '?p=3'), 100)"]]) {
    test('the site ' + what + ' as it starts does not end the wait', async ({ page }) => {
      await share(page, { ms: 300, then });
      await waited(page);
      expect(await shown(page)).toContain('late late');
    });
  }

  test('a click on the page after the site moved its own address does not end the wait', async ({ page }) => {
    await share(page, { ms: 1300, then: PUSH + "; setTimeout(() => { navigator.userActivation.hasBeenActive = true; }, 700)" });
    await waited(page);
    expect(await shown(page)).toContain('late late');
  });

  test('typing in a box on the page ends the wait; a box the page focused itself does not', async ({ page }) => {
    const shell = '<input id="box">', then = "document.getElementById('box').focus()";
    await share(page, { ms: 300, shell, then, used: true });
    await waited(page);
    await expect.poll(() => drawn(page)).toBe(true);
    expect(await shown(page)).toBeNull();
    await share(page, { ms: 300, shell, then });
    await waited(page);
    expect(await shown(page)).toContain('late late');
  });

  const chip = (page) => page.evaluate(() => document.getElementById('obr-auto-chip-host')?.shadowRoot.querySelector('.msg').textContent || '');
  const press = (page, sel) => page.evaluate((sel) => document.getElementById('obr-auto-chip-host').shadowRoot.querySelector(sel).click(), sel);
  const WAITING = 'Reading mode opens when the article is ready…';

  test('the page says it is waiting, with a bar for the 5s, until the reader opens', async ({ page }) => {
    await share(page, { ms: 1300 });
    await expect.poll(() => chip(page)).toBe(WAITING);
    expect(await page.evaluate(() => document.getElementById('obr-auto-chip-host').shadowRoot.querySelector('.bar').getAnimations()[0].effect.getTiming().duration)).toBe(5000);
    await waited(page);
    expect(await shown(page)).toContain('late late');
    expect(await chip(page)).toBe('');
  });

  test('an article already there opens with no such message', async ({ page }) => {
    await page.evaluate(() => { window.__chips = 0; const real = OBR._showAutoChip; OBR._showAutoChip = (...a) => { window.__chips++; real(...a); }; });
    await share(page);
    await waited(page);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__chips)).toBe(0);
  });

  test('a message whose language loads slowly does not land on the open article', async ({ page }) => {
    await page.evaluate(() => { const late = new Promise((r) => setTimeout(r, 1800)); OBR.uiLanguageOnce = () => late; });
    await share(page, { ms: 300 });
    await waited(page);
    expect(await shown(page)).toContain('late late');
    expect(await chip(page)).toBe('');
  });

  test('Open now does not wait for the rest', async ({ page }) => {
    await share(page, { article: '<p>' + 'brief '.repeat(30) + '</p>' });
    await expect.poll(() => chip(page)).toBe(WAITING);
    await press(page, '.stop');
    await expect.poll(() => page.evaluate(() => OBR._diagReader().active)).toBe(true);
    expect(await shown(page)).toContain('brief brief');
    expect(await waited(page)).toBeLessThan(3000); // the wait itself is over too
    expect(await page.evaluate(() => OBR._opensCompleted)).toBe(1);
  });

  test('closing the message keeps the page as it is', async ({ page }) => {
    await share(page, { ms: 900 });
    await expect.poll(() => chip(page)).toBe(WAITING);
    await press(page, '.x');
    await waited(page);
    await expect.poll(() => drawn(page)).toBe(true);
    expect([await chip(page), await shown(page)]).toEqual(['', null]);
  });

  // Auto-open's message can be closed while the page still loads, before the shared link's first look.
  test('a page closed that way stays closed, though its article is there by the time it has loaded', async ({ page }) => {
    await page.evaluate(() => OBR._autoSuppress());
    await share(page);
    await waited(page);
    expect(await drawn(page)).toBe(true);
    expect(await shown(page)).toBeNull();
  });

  test('a wait the user ends by typing takes its message down', async ({ page }) => {
    await share(page, { ms: 3000, shell: '<input id="box">', used: true });
    await expect.poll(() => chip(page)).toBe(WAITING);
    await page.evaluate(() => document.getElementById('box').focus());
    await waited(page);
    expect(await chip(page)).toBe('');
  });

  test('a page auto-open had marked as left closed is unmarked once the reader opens', async ({ page }) => {
    await page.evaluate(() => { window.__sent = []; OBR.sendSW = (msg) => { window.__sent.push(msg); return Promise.resolve(null); }; });
    await share(page, { ms: 300 });
    await waited(page);
    expect(await page.evaluate(() => window.__sent)).toContainEqual({ type: 'obr-auto-skipped', off: true });
    await page.evaluate(() => { OBR.close(); OBR._autoSuppressed.clear(); window.__sent = []; });
    await share(page, { article: '' });
    await expect.poll(() => chip(page)).toBe(WAITING);
    await press(page, '.stop'); // Open now too
    await expect.poll(() => page.evaluate(() => window.__sent)).toContainEqual({ type: 'obr-auto-skipped', off: true });
  });
});

test('the position key keeps the query that picks the page and drops campaign tags', async ({ page }) => {
  const key = (u) => page.evaluate((u) => globalThis.OBR.positionKey(new URL(u)), u);
  const thread1 = await key('https://news.ycombinator.com/item?id=1');
  const thread2 = await key('https://news.ycombinator.com/item?id=2');
  for (const k of [thread1, thread2]) expect(k).toMatch(/^https:\/\/news\.ycombinator\.com\/item\?~[0-9a-z]{1,7}$/);
  expect(thread2).not.toBe(thread1);
  expect(await key('https://forum.test/viewtopic.php?t=7&utm_source=x&fbclid=y'))
    .toBe(await key('https://forum.test/viewtopic.php?t=7'));
  // The order the parameters arrive in does not split one page into two.
  expect(await key('https://bbs.test/forum.php?mod=viewthread&tid=9'))
    .toBe(await key('https://bbs.test/forum.php?tid=9&mod=viewthread'));
  // A query of any length keys as the same short form, and two queries stay apart.
  const short = await key('https://ex.test/search?q=a');
  const long = await key('https://ex.test/search?q=' + 'x'.repeat(5000));
  for (const k of [short, long]) expect(k).toMatch(/^https:\/\/ex\.test\/search\?~[0-9a-z]{1,7}$/);
  expect(long).not.toBe(short);
  expect(await key('https://ex.test/search?q=' + 'y'.repeat(5000))).not.toBe(long);
  expect(await key('https://ex.test/search?utm_source=n&q=' + 'x'.repeat(5000))).toBe(long);
});

test('on a site routed by #/ each article keeps its own place', async ({ page }) => {
  const key = (u) => page.evaluate((u) => globalThis.OBR.positionKey(new URL(u)), u);
  const post = await key('https://ex.test/app#/post/secret-7');
  expect(post).toMatch(/^https:\/\/ex\.test\/app#~[0-9a-z]{1,7}$/); // never the text: it can carry a token
  expect(await key('https://ex.test/app#/post/8')).not.toBe(post);
  expect(await key('https://ex.test/app#!/post/8')).not.toBe(await key('https://ex.test/app'));
  expect(await key('https://ex.test/app?x=1#/post/8')).toMatch(/^https:\/\/ex\.test\/app\?~[0-9a-z]{1,7}#~[0-9a-z]{1,7}$/);
  // The front page, and a hash that is a place on the page, stay under the plain address.
  for (const h of ['#/', '#!/', '#comments', '#a/b']) expect(await key('https://ex.test/app' + h)).toBe('https://ex.test/app');

  const spread = () => page.evaluate(() => OBR._diagReader().spread);
  const at = async (hash) => {
    await page.evaluate((h) => { location.hash = h; window.scrollTo(0, 0); }, hash);
    await openReader(page);
    return spread();
  };
  expect(await at('#/post/1')).toBe(0);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500); }
  const left = await spread();
  expect(left).toBeGreaterThan(0);
  const next = async (hash) => { await page.evaluate(() => OBR.close()); await page.waitForTimeout(300); return at(hash); };
  expect(await next('#/post/2')).toBe(0);
  expect(await next('#/post/1')).toBe(left);
});

test('the position key holds its rules over generated addresses', async ({ page }) => {
  // Seeded, so a failure reproduces. Each case: distinct routing parameters with values that
  // need escaping, campaign tags spliced in, all in a shuffled order.
  const failures = await page.evaluate(() => {
    let seed = 0x5eed;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const shuffle = (a) => {
      a = a.slice();
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      return a;
    };
    const NAMES = ['id', 't', 'p', 'tid', 'mod', 'page', 'start', 'f', 'q', 'extra'];
    const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'fbclid', 'gclid', 'dclid',
      'msclkid', 'mc_cid', 'mc_eid', 'igshid', '_ga', '_gl', 'source', 'smid', 'CMP', 'ref_src', 'mibextid',
      'UTM_Source'];
    const LONG = 'L'.repeat(300);
    const VALUES = ['1', '42', 'viewthread', 'a b', 'ä', '&=', '%', '', LONG];
    const base = 'https://forum.example/board/viewtopic.php';
    const qs = (pairs) => pairs.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    const url = (pairs) => (pairs.length ? base + '?' + qs(pairs) : base);
    const key = (u) => globalThis.OBR.positionKey(new URL(u));
    const out = [];
    for (let n = 0; n < 400; n++) {
      const routing = shuffle(NAMES).slice(0, Math.floor(rand() * 4)).map((k) => [k, pick(VALUES)]);
      const tags = Array.from({ length: Math.floor(rand() * 4) }, () => [pick(TAGS), pick(VALUES)]);
      const k = key(url(routing));
      const fail = (why) => out.push({ why, routing, tags, k });
      if (key(url(shuffle(routing.concat(tags)))) !== k) fail('tags or order changed the key');
      // The path alone, or the path and a short fingerprint: no query text ever reaches a key.
      const tail = k.startsWith(base) ? k.slice(base.length) : null;
      if (routing.length ? !/^\?~[0-9a-z]{1,7}$/.test(tail) : tail !== '') fail('not path + fingerprint');
      if (routing.length) {
        const i = Math.floor(rand() * routing.length);
        const other = routing.map(([name, v], j) => [name, j === i ? v + 'x' : v]);
        if (key(url(other)) === k) fail('a routing value did not count');
      }
    }
    return out;
  });
  expect(failures).toEqual([]);
});

test('an article keeps the key it was saved under before the query counted', async ({ page }) => {
  // Every position saved so far sits under origin + pathname. A plain address, and one carrying
  // only campaign tags, must still resolve to exactly that, or those positions are orphaned.
  const key = (u) => page.evaluate((u) => globalThis.OBR.positionKey(new URL(u)), u);
  for (const u of [
    'https://ex.test/2026/11/slow-reading.html',
    'https://ex.test/2026/11/slow-reading.html?',
    'https://ex.test/2026/11/slow-reading.html#comments',
    'https://ex.test/2026/11/slow-reading.html?utm_source=nl&utm_medium=email&utm_campaign=w46&fbclid=a&gclid=b',
    'https://ex.test/2026/11/slow-reading.html?source=rss----a1&smid=nytcore&CMP=share_btn&ref_src=twsrc&mibextid=Zx',
  ]) expect(await key(u)).toBe('https://ex.test/2026/11/slow-reading.html');

  // End to end: an entry written the old way resumes on a visit through a tagged link.
  await page.evaluate(() => new Promise((res) => chrome.storage.local.set(
    { obr_positions: { [location.origin + location.pathname]: { f: 1, t: 1 } } }, res)));
  await page.goto('/article.html?utm_source=newsletter&utm_medium=email&fbclid=abc');
  await injectReader(page);
  await openReader(page);
  expect((await readState(page)).translateX).toBeLessThan(0); // on the last spread, not page 1
});

/* Page scroll <-> reader position, on a fixture long enough to scroll well past one viewport
 * and with every paragraph's opening unique ("Part N of the walk"). */
const scrollToPart = (page, n) => page.evaluate((n) => {
  const p = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part ' + n + ' of'));
  p.scrollIntoView({ block: 'start', behavior: 'instant' });
  return window.scrollY;
}, n);
// Parts with at least one LINE inside the reader's visible spread (Range rects are per line,
// so a paragraph split across columns counts wherever any of it shows).
const partsOnScreen = (page) => page.evaluate(() => {
  const root = document.getElementById('obr-host').shadowRoot;
  const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
  return [...root.querySelectorAll('.obr-content p')].filter((p) => {
    const range = document.createRange();
    range.selectNodeContents(p);
    return [...range.getClientRects()].some((r) => r.width > 0 && r.left >= vp.left - 2 && r.right <= vp.right + 2);
  }).map((p) => Number((p.textContent.match(/^Part (\d+) of/) || [])[1])).filter(Boolean);
});
// The first live paragraph not scrolled off above the page viewport.
const firstPartInView = (page) => page.evaluate(() => {
  const p = [...document.querySelectorAll('article p')].find((el) => el.getBoundingClientRect().bottom > 0);
  return { n: Number((p.textContent.match(/^Part (\d+) of/) || [])[1]), top: p.getBoundingClientRect().top, scrollY: window.scrollY };
});

test('opens on the paragraph the page is scrolled to, over page 1 and an older saved position', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await openReader(page);
  await page.keyboard.press('End'); // leave a saved position at the end
  await page.evaluate(() => globalThis.OBR.close());

  expect(await scrollToPart(page, 18)).toBeGreaterThan(0);
  await openReader(page);
  const shown = await partsOnScreen(page);
  expect(shown).toContain(18);
  expect(shown).not.toContain(60);
  expect((await readState(page)).translateX).toBeLessThan(0);
});

// A re-pagination that changes the page count with no page turn must keep the place, not the
// spread INDEX: kept, the index put a full-screen-sized window (1280x800 -> 1512x982) on Part 53
// of 60 while the reader was on Part 35. The place is carried as a fraction, so the contract is
// the one font and column changes have: within one spread of the new layout. A resize during a
// pick is skipped and redone on cancel (in full screen, Esc leaves full screen and the next Esc
// cancels the pick); an Options-page font change arrives through storage.onChanged.
const toFullScreenSize = (page) => page.setViewportSize({ width: 1512, height: 982 });
for (const [how, change] of [
  ['a window resize', toFullScreenSize],
  ['a pick cancelled after a resize', async (page) => {
    await clickReaderAction(page, 'pick');
    await toFullScreenSize(page);
    await page.keyboard.press('Escape');
  }],
  ['an Options-page font change', (page) => page.evaluate(() => OBR.saveSettings({ fontSize: 24 }))],
]) {
  test(`${how} keeps the reading place, not the page number`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); // instant turns; read when reader.js loads
    await gotoFixture(page, 'long-article.html');
    await injectReader(page);
    await openReader(page);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    const before = await readState(page);
    const at = progress(before);
    expect(at).toBeGreaterThan(0.3);              // mid-article, away from both ends

    await change(page);
    await expect.poll(() => readState(page).then((s) => s.totalColumns)).not.toBe(before.totalColumns);
    const after = await readState(page);
    expect(Math.abs(progress(after) - at)).toBeLessThan(2 / after.totalColumns + 0.02);

    if (how !== 'a window resize') return;
    await page.setViewportSize({ width: 1280, height: 800 }); // and back out of full screen
    await expect.poll(() => readState(page).then((s) => s.totalColumns)).toBe(before.totalColumns);
    expect(Math.abs(progress(await readState(page)) - at)).toBeLessThan(2 / before.totalColumns + 0.02);
  });
}

// Within one spread is the contract for ONE re-pagination. Full screen and back is two, and
// re-reading the place off the spread the first one rounded to would add the errors up, and
// from some starting spreads the reader would come back one spread later. Every start is
// checked, since which ones round badly depends on the window's column counts.
test('full screen and back returns to the same pages from every starting spread', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await openReader(page);
  const total = (await readState(page)).totalColumns;
  // The pages shown, without the edge note a turn past the last spread adds ("End of article").
  const pages = () => readState(page).then((s) => (s.indicator.match(/\d+(?:–\d+)?\s*\/\s*\d+/) || [''])[0]);
  const seen = [];
  for (let i = 0; i < 40; i++) {
    const before = await pages();
    await toFullScreenSize(page);
    await expect.poll(() => readState(page).then((s) => s.totalColumns), { intervals: [25] }).not.toBe(total);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => readState(page).then((s) => s.totalColumns), { intervals: [25] }).toBe(total);
    seen.push([before, await pages()]);
    await page.keyboard.press('ArrowRight');
    if ((await pages()) === before) break; // the last spread: nothing to turn to
  }
  expect(seen.length).toBeGreaterThan(5);
  expect(seen.map(([a]) => a)).not.toContain(''); // the indicator was read, not defaulted
  expect(seen.filter(([a, b]) => a !== b)).toEqual([]);
});

// A resize waits out a 150ms debounce. Closing inside it (Esc leaves full screen, a second Esc
// closes) must not let that relayout run on the hidden host: it lays out as one column, and its
// save would replace the place the close just stored with page 1.
test('closing right after a resize keeps the saved reading position', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await openReader(page);
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  const at = progress(await readState(page));
  // Close in the resize event itself, after the reader's own listener (attached first) has armed
  // its timer: a close before the event never arms it, and one after the debounce comes too late.
  await page.evaluate(() => addEventListener('resize', () => OBR.close(), { once: true }));
  await toFullScreenSize(page);
  await page.waitForTimeout(1000); // past the debounce and the position save behind it
  const stored = await page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    'obr_positions', (d) => { const v = Object.values(d.obr_positions || {}); res(v.length ? v[0].f : null); })));
  expect(at).toBeGreaterThan(0.3);
  expect(stored).toBeCloseTo(at, 2);
});

const storedFraction = (page) => page.evaluate(() => OBR.loadPosition(OBR.positionKey()));

test('font completion during Pick preserves the spread and saved position after Escape', async ({ page }) => {
  await openReader(page);
  await page.keyboard.press('End');
  const before = await readState(page);
  const fraction = progress(before);
  expect(fraction).toBeGreaterThan(0);
  await expect.poll(() => storedFraction(page)).toBeCloseTo(fraction, 5);

  await clickReaderAction(page, 'pick');
  await expect(page.locator('#obr-pick-host .obr-pickbar')).toBeVisible();
  await page.evaluate(() => document.fonts.dispatchEvent(new Event('loadingdone')));
  await page.waitForTimeout(600); // past both the media relayout and the save it can queue
  await page.keyboard.press('Escape');
  await expect(page.locator('#obr-host .obr-overlay')).toBeVisible();

  const after = await readState(page);
  expect(after.totalColumns).toBe(before.totalColumns);
  expect(progress(after)).toBeCloseTo(fraction, 5);
  expect(await storedFraction(page)).toBeCloseTo(fraction, 5);
  await page.evaluate(() => OBR.close());
  await openReader(page);
  expect(progress(await readState(page))).toBeCloseTo(fraction, 5);
});

test('closing before first layout preserves the saved position across reopen', async ({ page }) => {
  const fraction = 0.65;
  await page.evaluate((fraction) => OBR.savePosition(OBR.positionKey(), fraction), fraction);
  expect(await storedFraction(page)).toBe(fraction);
  const opened = await page.evaluate(async () => {
    await OBR.open();
    const shown = document.getElementById('obr-host').style.display !== 'none';
    OBR.close(); // same task as open's completion, before its scheduled frame
    return shown;
  });
  expect(opened).toBe(true);
  await expect(page.locator('#obr-host .obr-overlay')).toBeHidden();
  await page.waitForTimeout(600); // past the queued frame and any save it schedules
  expect(await storedFraction(page)).toBe(fraction);

  await openReader(page);
  const resumed = await readState(page);
  expect(resumed.totalColumns).toBeGreaterThan(1);
  expect(progress(resumed)).toBeGreaterThan(0);
  expect(Math.abs(progress(resumed) - fraction)).toBeLessThanOrEqual(1 / resumed.totalColumns);
});

test('a settings read that finishes after close preserves the saved position', async ({ page }) => {
  await openReader(page);
  await page.keyboard.press('End');
  const fraction = progress(await readState(page));
  expect(fraction).toBeGreaterThan(0);
  await expect.poll(() => storedFraction(page)).toBeCloseTo(fraction, 5);

  await page.evaluate(async () => {
    const loadSettings = OBR.loadSettings;
    const nextSettings = { ...await loadSettings(), theme: 'dark' };
    let finishRead;
    const pending = new Promise((resolve) => {
      OBR.loadSettings = () => new Promise((finish) => {
        finishRead = finish;
        resolve();
      });
    });
    try {
      await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: nextSettings }, resolve));
      await pending;
      OBR.close();
      finishRead(nextSettings);
    } finally {
      OBR.loadSettings = loadSettings;
    }
  });
  await expect(page.locator('#obr-host .obr-overlay')).toBeHidden();
  await page.waitForTimeout(600); // past a save queued by the stale settings callback
  expect(await storedFraction(page)).toBeCloseTo(fraction, 5);
});

test('Pick, Escape and reader close preserve the page scroll and inline overflow', async ({ page }) => {
  const original = await preparePageOverflow(page);
  await openReader(page);
  const locked = () => page.evaluate(() => {
    const { overflowX, overflowY } = getComputedStyle(document.documentElement);
    return [overflowX, overflowY];
  });
  expect(await locked()).toEqual(['hidden', 'hidden']);
  await clickReaderAction(page, 'pick');
  await expect(page.locator('#obr-pick-host .obr-pickbar')).toBeVisible();
  expect(await pageOverflow(page)).toEqual(original);

  await page.keyboard.press('Escape');
  await expect(page.locator('#obr-host .obr-overlay')).toBeVisible();
  expect(await locked()).toEqual(['hidden', 'hidden']);
  await page.evaluate(() => OBR.close());
  expect(await pageOverflow(page)).toEqual(original);

  await openReader(page);
  await page.evaluate(() => document.documentElement.style.setProperty('overflow-x', 'auto', 'important'));
  await page.evaluate(() => OBR.close());
  expect(await pageOverflow(page)).toEqual({ ...original, computed: 'auto', overflow: [['auto', 'important'], ['auto', '']] });
});

for (const legacy of [false, true]) {
  test('a variable-based overflow survives repeated opens and a page edit to one axis' + (legacy ? ' without logical overflow' : ''), async ({ page }) => {
    if (legacy) await page.evaluate(() => {
      const supports = CSS.supports.bind(CSS);
      CSS.supports = (name, value) => name !== 'overflow-block' && supports(name, value);
    });
    const state = await page.evaluate(async () => {
      const root = document.documentElement, style = root.style;
      style.setProperty('--mode', 'scroll auto');
      style.setProperty('overflow', 'var(--mode)', 'important');
      await OBR.open();
      OBR.close();
      const unchanged = [style.overflow, style.getPropertyPriority('overflow')];
      await OBR.open();
      style.setProperty('overflow-x', 'hidden', 'important');
      OBR.close();
      await OBR.open(); // the mixed declaration now has an empty overflow-y in CSSOM
      OBR.close();
      style.setProperty('--mode', 'auto scroll');
      return { unchanged, edited: [style.overflowX, style.getPropertyPriority('overflow-x'), getComputedStyle(root).overflowY] };
    });
    expect(state.unchanged).toEqual(['var(--mode)', 'important']);
    expect(state.edited).toEqual(['hidden', 'important', 'scroll']);
  });
}

test('closing after turning pages scrolls the page to the paragraph the reader is on', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' })); // no turn animation to wait out
  await openReader(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const shown = await partsOnScreen(page);
  await page.evaluate(() => globalThis.OBR.close());

  // The page now starts where the spread does: the paragraph at its top, which usually began
  // on the spread before, so none of what the spread showed is scrolled off above.
  const top = await firstPartInView(page);
  expect(top.scrollY).toBeGreaterThan(0);
  expect(top.n).toBe(Math.min(...shown));
  expect(Math.abs(top.top)).toBeLessThan(2); // ...at the top of the viewport
});

// The reader's first picture on the visible spread: its number and the URL it shows.
const firstPictureOnSpread = (page) => page.evaluate(() => {
  const root = document.getElementById('obr-host').shadowRoot;
  const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
  const img = [...root.querySelectorAll('.obr-content img')].find((i) => i.getBoundingClientRect().left >= vp.left - 2);
  return img ? { n: Number(new URL(img.src).searchParams.get('n')), src: img.src } : null;
});

test('closing at the end of an article of pictures scrolls the page to the picture the reader is on', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  // Pictures with captions too short to pair, so only the pictures can say where the reader is.
  // The second half never loaded: no src, no size, so each live copy measures 0x0. Their URL
  // sits under a name no lazy convention uses (data-echo), and class="lazy" with a WordPress
  // data-large-file after it, which Readability's lazy pass copies into the reader's src last.
  await page.evaluate(() => {
    const a = document.querySelector('article');
    let html = a.querySelector('h1').outerHTML;
    for (let n = 1; n <= 16; n++) {
      const img = n <= 8
        ? `<img src="/photo-400.png?n=${n}" width="400" height="300" alt="">`
        : `<img class="lazy" data-echo="/photo-400.png?n=${n}" data-large-file="/photo-400.png?n=${n}&size=large" alt="">`;
      html += `<p>${img}</p><p>Photo ${n}, from the ridge above the valley in the early light.</p>`;
    }
    a.innerHTML = html;
    document.body.insertAdjacentHTML('beforeend', '<div style="height: 3000px"></div>'); // room to scroll the last ones up
  });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  await page.keyboard.press('End');
  const { n, src } = await firstPictureOnSpread(page);
  expect(n).toBeGreaterThan(8); // the case that matters: a picture the page never loaded...
  expect(src).toContain('size=large'); // ...shown in the reader from its last image attribute
  await page.evaluate(() => globalThis.OBR.close());

  const live = await page.evaluate((n) => {
    const img = document.querySelector(`img[data-echo="/photo-400.png?n=${n}"]`);
    return { top: img.getBoundingClientRect().top, scrollY: window.scrollY };
  }, n);
  expect(live.scrollY).toBeGreaterThan(0);
  expect(Math.abs(live.top)).toBeLessThan(2);
});

test('a picture far behind the reader is no place to close on: an article whose text does not pair goes back as it was', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  // Body copy in <div>s, which pairs with nothing (the reader's copy turns them into <p>s), and
  // a title picture at the top: the only thing on the page close could pair with.
  await page.evaluate(() => {
    const a = document.querySelector('article');
    for (const p of [...a.querySelectorAll('p')]) {
      const d = document.createElement('div');
      d.textContent = p.textContent;
      p.replaceWith(d);
    }
    a.querySelector('h1').insertAdjacentHTML('afterend', '<p><img src="/photo-400.png?title" width="400" height="300" alt=""></p>');
  });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  const y = await page.evaluate(() => { window.scrollTo(0, 2000); return window.scrollY; });
  // One page turn, where the title picture is still on the spread before, and the end.
  for (const turn of ['ArrowRight', 'End']) {
    await openReader(page);
    expect(await page.evaluate(() => !!document.getElementById('obr-host').shadowRoot
      .querySelector('.obr-content img[src*="title"]'))).toBe(true); // the picture close could pair with
    await page.keyboard.press('Home');
    await page.keyboard.press(turn);
    expect((await readState(page)).translateX).toBeLessThan(0); // a page turned: close does try to sync
    await page.evaluate(() => globalThis.OBR.close());
    expect(await page.evaluate(() => window.scrollY)).toBe(y);
  }
});

test('closing inside a long picture cut into strips scrolls the page as far into the picture', async ({ page }) => {
  await gotoFixture(page, 'long-picture.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  // Turn until the spread's left page is a strip of the infographic past its first.
  const stripOnLeft = () => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
    const box = root.querySelector('.obr-content .obr-strips[aria-label="Long infographic"]');
    const strip = box && [...box.children].find((s) => Math.abs(s.getBoundingClientRect().left - vp.left) < vp.width / 4);
    if (!strip) return null;
    const cs = getComputedStyle(strip);
    return { from: -parseFloat(cs.backgroundPositionY), height: parseFloat(cs.backgroundSize.split(' ')[1]) };
  });
  let shown = null;
  for (let i = 0; i < 30 && !(shown && shown.from > 0); i++) {
    await page.keyboard.press('ArrowRight');
    shown = await stripOnLeft();
  }
  expect(shown && shown.from).toBeGreaterThan(0);
  await page.evaluate(() => globalThis.OBR.close());

  // The page's top edge is as far down the live picture as the strip starts down the drawn one.
  const into = await page.evaluate(() => {
    const r = document.querySelector('img[alt="Long infographic"]').getBoundingClientRect();
    return -r.top / r.height;
  });
  expect(into).toBeCloseTo(shown.from / shown.height, 2);
});

test('a viewport showing no paragraph (a code listing, a picture) opens on the one scrolled past', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    const pre = document.createElement('pre');
    pre.id = 'listing';
    pre.style.height = '1400px'; // taller than the viewport: no paragraph shares the screen with it
    pre.textContent = 'fn main() {\n    println!("a long listing");\n}';
    [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part 30 of')).after(pre);
  });
  await injectReader(page);
  await page.evaluate(() => document.getElementById('listing').scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.evaluate(() => window.scrollBy(0, 200)); // well inside the listing
  await openReader(page);
  expect(await partsOnScreen(page)).toContain(30);
});

test('opening and closing without turning a page leaves the page where it was', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  const y = await scrollToPart(page, 12);
  await openReader(page);
  expect(await partsOnScreen(page)).toContain(12);
  await page.evaluate(() => globalThis.OBR.close());
  expect(await page.evaluate(() => window.scrollY)).toBe(y);

  await page.evaluate(() => window.scrollTo(0, 0));
  await openReader(page);
  await page.evaluate(() => globalThis.OBR.close());
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('close then reopen returns to the exact spread, wherever the spread breaks a paragraph', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  // A spread usually opens mid-paragraph, and close scrolls the page to that paragraph, which
  // STARTS a spread earlier. Several spreads, so at least one breaks a paragraph.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowRight');
    const left = (await readState(page)).translateX;
    await page.evaluate(() => globalThis.OBR.close());
    await openReader(page);
    expect((await readState(page)).translateX).toBe(left);
  }
});

test('closing never scrolls the page to a copy of the paragraph outside the article', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const shown = await partsOnScreen(page);
  // A teaser above the article repeating the paragraph at the top of this spread (a dek, a
  // pull quote, a "highlights" box): the same opening now names two blocks on the page.
  await page.evaluate((n) => {
    const src = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part ' + n + ' of'));
    const teaser = document.createElement('p');
    teaser.textContent = src.textContent;
    document.querySelector('header').after(teaser);
  }, Math.min(...shown));
  await page.evaluate(() => globalThis.OBR.close());

  // The ambiguous paragraph cannot place the page, so it lands on the one before it — in the
  // article, not up at the teaser.
  expect((await firstPartInView(page)).n).toBe(Math.min(...shown) - 1);
});

test('a hidden copy of the paragraph (an inactive tab, a collapsed box) does not void it', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const shown = await partsOnScreen(page);
  await page.evaluate((n) => {
    const src = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part ' + n + ' of'));
    const pane = document.createElement('div');
    pane.style.display = 'none';
    pane.innerHTML = '<p></p>';
    pane.firstChild.textContent = src.textContent;
    document.querySelector('header').after(pane);
  }, Math.min(...shown));
  await page.evaluate(() => globalThis.OBR.close());

  expect((await firstPartInView(page)).n).toBe(Math.min(...shown));
});

test('a reader left without closing (a reload) resumes the saved spread, not the old page spot', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await scrollToPart(page, 10);
  await openReader(page);
  await page.keyboard.press('End');
  const left = await readState(page);
  await page.waitForTimeout(600); // let the debounced position write land
  // Chrome puts the page back where it stood when the reader opened: Part 10, mid-article.
  await page.reload();
  await injectReader(page);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  await openReader(page);
  expect((await readState(page)).translateX).toBe(left.translateX);
});

test('a reload that settles a few pixels off, on a paragraph boundary, still resumes the saved spread', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  // Part 10 down to a 6px sliver at the top: the paragraph boundary is right there.
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part 10 of'));
    window.scrollTo({ top: window.scrollY + p.getBoundingClientRect().bottom - 6, behavior: 'instant' });
  });
  await openReader(page);
  await page.keyboard.press('End');
  const left = await readState(page);
  await page.waitForTimeout(600);
  await page.reload();
  await injectReader(page);
  await page.evaluate(() => window.scrollBy({ top: 8, behavior: 'instant' })); // lazy content settled differently
  await openReader(page);
  expect((await readState(page)).translateX).toBe(left.translateX);
});

test('an article in its own scroll box (an app shell) is followed on close', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    document.documentElement.style.height = '100%';
    document.body.style.cssText = 'height:100%;margin:0;overflow:hidden';
    const shell = document.createElement('div');
    shell.id = 'shell';
    shell.style.cssText = 'height:100%;overflow-y:auto';
    while (document.body.firstChild) shell.appendChild(document.body.firstChild);
    document.body.appendChild(shell);
  });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const shown = await partsOnScreen(page);
  await page.evaluate(() => globalThis.OBR.close());
  const r = await page.evaluate(() => {
    const sh = document.getElementById('shell');
    const p = [...document.querySelectorAll('article p')].find((el) => el.getBoundingClientRect().bottom > 0);
    return { scrollTop: sh.scrollTop, end: sh.scrollHeight - sh.clientHeight, n: Number((p.textContent.match(/^Part (\d+) of/) || [])[1]) };
  });
  expect(r.scrollTop).toBeGreaterThan(0);
  expect(r.scrollTop).toBeLessThan(r.end); // short of the box's end, which would stop the scroll early
  expect(r.n).toBe(Math.min(...shown));
});

test('closing never scrolls a box that clips (a collapsed "Read more")', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    const ps = [...document.querySelectorAll('article p')].filter((el) => /^Part \d+ of/.test(el.textContent));
    const box = document.createElement('div');
    box.id = 'collapsed';
    box.style.cssText = 'max-height:500px;overflow:hidden';
    ps[5].before(box);
    ps.slice(5).forEach((p) => box.appendChild(p)); // Parts 6-60 behind the fold
    // A long page after the box, so a scroll aimed at a clipped part is not clamped back onto
    // the visible ones.
    document.querySelector('footer').style.paddingBottom = '4000px';
  });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.evaluate(() => globalThis.OBR.close());
  const r = await page.evaluate(() => {
    const box = document.getElementById('collapsed');
    const p = [...document.querySelectorAll('article p')].find((el) => el.getBoundingClientRect().bottom > 0);
    return { scrollTop: box.scrollTop, visible: !box.contains(p) || p.getBoundingClientRect().top < box.getBoundingClientRect().bottom };
  });
  expect(r.scrollTop).toBe(0);  // the box keeps its fold
  expect(r.visible).toBe(true); // and the page lands on text it actually shows, not a clipped part
});

test('opening on the last spread from the page scroll does not count the article as finished', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  // Room below the article, so its last paragraph can reach the top of the viewport.
  await page.evaluate(() => { document.querySelector('footer').style.paddingBottom = '2000px'; });
  await injectReader(page);
  await scrollToPart(page, 60);
  await openReader(page);
  const s = await readState(page);
  expect(s.progressWidth).toBe('100%'); // it did open on the last spread
  await page.waitForTimeout(600);
  const fin = () => page.evaluate(() => globalThis.OBR.loadPositionEntry(globalThis.OBR.positionKey()).then((e) => !!(e && e.fin)));
  expect(await fin()).toBe(false);
  // Pressing on past the end is reading to it, the same as End or a turn would be.
  await page.keyboard.press('ArrowRight');
  await expect.poll(fin).toBe(true);
});

test('closing never leaves a short paragraph from the top of the spread above the page', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  // A run of short paragraphs (under the pairing bar) after every part, so some spreads open
  // on one: a column break lands between paragraphs far more often than inside a run of them.
  await page.evaluate(() => {
    [...document.querySelectorAll('article p')].filter((el) => /^Part \d+ of/.test(el.textContent))
      .forEach((p, i) => {
        for (const tag of ['c', 'b', 'a'].slice(0, i % 4)) { // 0-3 per part: no regular period
          const s = document.createElement('p');
          s.textContent = 'Interlude ' + (i + 1) + tag + '.';
          p.after(s);
        }
      });
  });
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  let interludeTops = 0;
  for (let i = 0; i < 40; i++) {
    const before = (await readState(page)).translateX;
    await page.keyboard.press('ArrowRight');
    if ((await readState(page)).translateX === before) break; // the last spread
    // The first line on the spread, whatever block it belongs to.
    const topText = await page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
      const p = [...root.querySelectorAll('.obr-content p')].find((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].some((r) => r.width > 0 && r.left >= vp.left - 2 && r.right <= vp.right + 2);
      });
      return p.textContent.replace(/\s+/g, ' ').trim();
    });
    await page.evaluate(() => globalThis.OBR.close());
    const top = await page.evaluate((t) => {
      const el = [...document.querySelectorAll('article p')].find((p) => p.textContent.replace(/\s+/g, ' ').trim() === t);
      return el.getBoundingClientRect().top;
    }, topText);
    expect(top).toBeGreaterThanOrEqual(-2); // its start is on screen, not scrolled off above
    if (/^Interlude \d+[abc]\.$/.test(topText)) interludeTops++;
    await openReader(page);
  }
  expect(interludeTops).toBeGreaterThan(0); // the layout really did open a spread on one
});

for (const [where, to, part] of [
  ['into the article\'s first spread', (page) => scrollToPart(page, 3), 3],
  ['all the way to the top', (page) => page.evaluate(() => window.scrollTo(0, 0)), 1],
]) test('after reading at the bottom and closing, a page scrolled back ' + where + ' opens there', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await openReader(page);
  expect(await partsOnScreen(page)).not.toContain(part); // a positive landmark: the reader is deep in
  await page.evaluate(() => globalThis.OBR.close());
  await to(page);
  await openReader(page);
  expect(await partsOnScreen(page)).toContain(part);
});

test('on a fresh visit the saved position wins only while the page shows the article\'s opening', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await scrollToPart(page, 30);
  await openReader(page);
  await page.waitForTimeout(600); // let the debounced position write land
  const deep = await partsOnScreen(page);
  expect(deep).toContain(30);
  const visit = async (to) => {
    await page.reload();
    await injectReader(page);
    await to();
    await openReader(page);
    return partsOnScreen(page);
  };
  // At its top the page says only "the start": continue where the reading was.
  expect(await visit(() => page.evaluate(() => window.scrollTo(0, 0)))).toEqual(deep);
  // Scrolled past the opening, it says where the reader is.
  expect(await visit(() => scrollToPart(page, 3))).toContain(3);
});

test('in incognito, which stores nothing, close then reopen returns to where the reader was', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await scrollToPart(page, 30);
  await openReader(page);
  await page.waitForTimeout(600); // let the debounced position write land
  const deep = await partsOnScreen(page);
  expect(deep).toContain(30);
  await page.reload();
  await injectReader(page);
  await page.evaluate(() => { globalThis.OBR._incognito = true; });
  await page.evaluate(() => window.scrollTo(0, 0));
  await openReader(page);
  expect(await partsOnScreen(page)).toEqual(deep); // the page's opening defers to the saved spot
  // Untouched, the close puts the page back at its top, which still means the saved spot.
  await page.evaluate(() => globalThis.OBR.close());
  await openReader(page);
  expect(await partsOnScreen(page)).toEqual(deep);
  // A turned page scrolls the page to its paragraph, which usually starts a spread earlier.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ArrowRight');
    const left = (await readState(page)).translateX;
    await page.evaluate(() => globalThis.OBR.close());
    await openReader(page);
    expect((await readState(page)).translateX).toBe(left);
  }
});

test('reopening after scrolling back a few paragraphs opens there, not on the saved spread', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  const shown = await partsOnScreen(page);
  await page.evaluate(() => globalThis.OBR.close()); // syncs the page to the reading position
  // Back up the page to re-read, staying well within one viewport of the saved position.
  const back = Math.min(...shown) - 4;
  await scrollToPart(page, back);

  await openReader(page);
  expect(await partsOnScreen(page)).toContain(back);
});

/* The spotlight: on an open placed by the page's scroll, the text the page had scrolled past dims
 * while the screen's lines and everything after stay lit. Read off the highlight's dimmed stretch;
 * the lit text starts where it ends. */
// Scroll the page so its top edge cuts through the middle of a line, `share` of the way into
// Part n, and return the text of the first line that is (partly) visible.
const scrollIntoPart = (page, n, share) => page.evaluate(({ n, share }) => {
  const ps = [...document.querySelectorAll('article p')];
  const p = ps.find((el) => el.textContent.startsWith('Part ' + n + ' of'));
  const r = p.getBoundingClientRect();
  window.scrollTo({ top: window.scrollY + r.top + r.height * share, behavior: 'instant' });
  // Character by character, so this measures independently of the caret the reader uses.
  const chars = (el) => {
    const out = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t; (t = w.nextNode());) for (let i = 0; i < t.length; i++) {
      const rg = document.createRange(); rg.setStart(t, i); rg.setEnd(t, i + 1);
      const b = rg.getBoundingClientRect();
      if (b.width > 0) out.push({ ch: t.data[i], top: b.top, bottom: b.bottom });
    }
    return out;
  };
  const top = ps.find((el) => el.getBoundingClientRect().bottom > 0);
  const head = chars(top).filter((c) => c.bottom > 1);
  return { first: head.filter((c) => c.top === head[0].top).map((c) => c.ch).join('').trim() };
}, { n, share });
const spotlight = (page) => page.evaluate(() => {
  const h = CSS.highlights.get('obr-dim');
  if (!h) return null;
  const [before] = [...h];
  const root = document.getElementById('obr-host').shadowRoot;
  const content = root.querySelector('.obr-content');
  const lit = document.createRange();
  lit.setStart(before.endContainer, before.endOffset); lit.setEnd(content, content.childNodes.length);
  const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
  const r = [...lit.getClientRects()].find((x) => x.width > 0);
  return { ranges: h.size, lit: lit.toString().replace(/\s+/g, ' ').trim().slice(0, 400),
    startOnSpread: !!r && r.left >= vp.left && r.right <= vp.right,
    dim: getComputedStyle(content).getPropertyValue('--obr-dim').trim() };
});

test('the text the page scrolled past dims while the screen\'s lines and what follows stay lit, then fades back', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  const parts = [12, 13, 14, 15, 16, 17, 18, 19];
  await page.evaluate((parts) => {
    // Large page type, so the spread holds the screen's lines and what follows them.
    document.head.appendChild(Object.assign(document.createElement('style'), { textContent: 'article p { font-size: 64px; line-height: 1.2; }' }));
    // A picture before each part around the screen: wherever a font puts the spread's edges, it
    // holds some the page scrolled past and some it did not.
    const ps = [...document.querySelectorAll('article p')];
    for (const n of parts) {
      const fig = document.createElement('figure');
      fig.appendChild(Object.assign(document.createElement('img'), { id: 'pic' + n, alt: 'pic' + n, width: 300, height: 120, src: 'pic.png' }));
      ps.find((el) => el.textContent.startsWith('Part ' + n + ' of')).before(fig);
    }
  }, parts);
  await injectReader(page);
  const screen = await scrollIntoPart(page, 16, 0.5);
  const past = await page.evaluate((parts) => parts.filter((n) => document.getElementById('pic' + n).getBoundingClientRect().bottom <= 0), parts);
  // Frozen 0.4s into the hold, in the frame that starts it (the reader's frame callback runs
  // first): on a slow machine the checks below would otherwise run into the fade.
  await page.evaluate(() => globalThis.OBR.open().then(() => new Promise((r) => requestAnimationFrame(() => {
    const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 400; }
    r();
  }))));
  await expect.poll(() => readState(page).then((x) => x.indicator)).toContain('pages');

  const s = await spotlight(page);
  expect(s).not.toBeNull();
  expect(s.ranges).toBe(1); // only the stretch before the screen: nothing after it dims
  expect(s.lit.startsWith(screen.first)).toBe(true); // lit from the screen's top line, mid-paragraph
  expect(s.lit.startsWith('Part 16 of')).toBe(false);
  expect(s.startOnSpread).toBe(true);
  expect(s.dim).toBe('34%');
  const pics = () => page.evaluate((parts) => {
    const root = document.getElementById('obr-host').shadowRoot;
    const vp = root.querySelector('.obr-viewport').getBoundingClientRect();
    return parts.map((n) => {
      const el = root.querySelector('img[id="pic' + n + '"]'), r = el.getBoundingClientRect();
      return { n, opacity: getComputedStyle(el).opacity, onSpread: r.left >= vp.left && r.right <= vp.right };
    });
  }, parts);
  const shown = (await pics()).filter((p) => p.onSpread);
  // Positive landmarks: the spread holds pictures from both sides of the screen's top.
  expect(shown.some((p) => past.includes(p.n))).toBe(true);
  expect(shown.some((p) => !past.includes(p.n))).toBe(true);
  for (const p of shown) expect({ n: p.n, opacity: p.opacity }).toEqual({ n: p.n, opacity: past.includes(p.n) ? '0.34' : '1' });

  await page.evaluate(() => {
    const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    for (const a of el.getAnimations({ subtree: true })) a.play();
  });
  await expect.poll(() => spotlight(page), { timeout: 5000 }).toBeNull();
  expect((await pics()).map((p) => p.opacity)).toEqual(parts.map(() => '1'));
});

test('turning a page ends the spotlight at once', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await scrollIntoPart(page, 24, 0.75);
  await openReader(page);
  expect(await spotlight(page)).not.toBeNull();
  await page.keyboard.press('ArrowRight');
  expect(await spotlight(page)).toBeNull();
});

test('no spotlight when the page did not place the open: a fresh top, a resume', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page); // the page at the article's opening: nothing scrolled past
  expect(await spotlight(page)).toBeNull();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.evaluate(() => globalThis.OBR.close()); // syncs the page to the reading position
  await openReader(page); // unmoved since: the saved spread, which is what the reader last showed
  expect(await partsOnScreen(page)).not.toContain(1); // a positive landmark: not page 1
  expect(await spotlight(page)).toBeNull();
});

test('at the largest text size an unscrolled page opens at its title, not at the first paragraph', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => { // a title that fills more than one spread at this size
    document.querySelector('h1').textContent = document.title = 'A title long enough to fill a spread of its own '.repeat(5).trim();
  });
  await seedSettings(page, { fontSize: 60 });
  await injectReader(page);
  await openReader(page);
  const at = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const p = [...root.querySelectorAll('.obr-content p')].find((el) => el.textContent.startsWith('Part 1 of'));
    return { spread: OBR._diagReader().spread, firstParagraphAhead: p.getClientRects()[0].left > window.innerWidth };
  });
  expect(at).toEqual({ spread: 0, firstParagraphAhead: true });
});

test('a paragraph broken across spreads opens on the spread holding the screen\'s top line', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part 30 of'));
    p.textContent = p.textContent + (' ' + p.textContent).repeat(24); // ~1100 words: spans spreads
  });
  await injectReader(page);
  const screen = await scrollIntoPart(page, 30, 0.85);
  await openReader(page);
  const s = await spotlight(page);
  expect(s.lit.startsWith(screen.first)).toBe(true);
  expect(s.startOnSpread).toBe(true);
  // ...which is not the spread the paragraph starts on.
  expect(await partsOnScreen(page).then((on) => on.includes(30))).toBe(true);
  expect(await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const p = [...root.querySelectorAll('.obr-content p')].find((el) => el.textContent.startsWith('Part 30 of'));
    const rg = document.createRange(); rg.setStart(p.firstChild, 0); rg.setEnd(p.firstChild, 1);
    const r = rg.getBoundingClientRect(), vp = root.querySelector('.obr-viewport').getBoundingClientRect();
    return r.left >= vp.left && r.right <= vp.right;
  })).toBe(false);
});

test('wherever the screen\'s top falls in a long paragraph, the reader opens on the spread showing it', async ({ page }) => {
  test.slow(); // sixteen opens, and software rendering (CI) can drop to a frame a second
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part 30 of'));
    p.textContent = p.textContent + (' ' + p.textContent).repeat(24);
  });
  await injectReader(page);
  // A sweep, because one share can put the top line's first character in a column's left half,
  // where rounding a position to its column happens to work.
  const misses = [];
  for (let share = 0.05, i = 0; share < 0.95; share += 0.06, i++) {
    // A new address each step makes a new article to the reader: no saved spread to resume, and
    // no close of it on this page to return to.
    await page.evaluate((i) => history.replaceState(null, '', '/sweep-' + i + '/long-article.html'), i);
    await scrollIntoPart(page, 30, share);
    await openReader(page);
    const s = await spotlight(page);
    if (!s || !s.startOnSpread) misses.push(share.toFixed(2));
    await page.evaluate(() => globalThis.OBR.close());
  }
  expect(misses).toEqual([]);
});

test('a heading on screen between paragraphs stays lit', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  await page.evaluate(() => {
    const h = Object.assign(document.createElement('h2'), { textContent: 'The harbour road' });
    [...document.querySelectorAll('article p')].find((el) => el.textContent.startsWith('Part 25 of')).before(h);
  });
  await injectReader(page);
  // The screen opens on the heading: the paragraph above is gone, the one below starts on screen.
  await page.evaluate(() => {
    const h = document.querySelector('article h2');
    window.scrollTo({ top: window.scrollY + h.getBoundingClientRect().top - 2, behavior: 'instant' });
  });
  await openReader(page);
  const s = await spotlight(page);
  expect(s.lit.startsWith('The harbour road')).toBe(true);
});

test('with reduced motion the spotlight holds, then goes without fading', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // read when reader.js loads
  await gotoFixture(page, 'long-article.html');
  await injectReader(page);
  await scrollIntoPart(page, 24, 0.75);
  await openReader(page);
  const levels = new Set();
  for (let s; (s = await spotlight(page));) { levels.add(s.dim); await page.waitForTimeout(100); }
  // Sampled the whole time it showed: dimmed, then gone, never part-way back. The highlight can
  // outlive the finished hold by a frame, at 100%, which looks exactly like gone.
  expect([...levels].filter((l) => l !== '100%')).toEqual(['34%']);
});

// close() is only ONE way to leave — a tab-close or in-page navigation never calls it,
// and the 400ms persist debounce would drop the last page turn. pagehide must flush.
test('flushes the pending position on pagehide (tab-close path, no close())', async ({ page }) => {
  await openReader(page);
  await page.keyboard.press('End'); // move off page 1; schedules a debounced save
  const fracLeft = progress(await readState(page));
  expect(fracLeft).toBeGreaterThan(0.4); // genuinely past page 1

  // A tab-close / in-page navigation never calls close(); pagehide must still flush the
  // pending position. Spy on savePosition so the flush is observed synchronously (the
  // store write itself is async) and prove it carries the CURRENT page, not a stale one.
  const flushed = await page.evaluate(() => {
    const calls = [];
    const orig = globalThis.OBR.savePosition;
    globalThis.OBR.savePosition = (key, f, now) => { calls.push(f); return orig(key, f, now); };
    try { window.dispatchEvent(new Event('pagehide')); }
    finally { globalThis.OBR.savePosition = orig; }
    return calls;
  });
  expect(flushed).toHaveLength(1); // pagehide flushed exactly once, bypassing the debounce
  expect(flushed[0]).toBeGreaterThan(0.4); // ...with the End position, not stuck at page 1
  expect(Math.abs(flushed[0] - fracLeft)).toBeLessThan(0.05);
});

test('the progress hairline tracks position (0% at start, 100% at the end)', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).progressWidth).toBe('0%');

  await page.keyboard.press('End');
  expect((await readState(page)).progressWidth).toBe('100%');

  await page.keyboard.press('Home');
  expect((await readState(page)).progressWidth).toBe('0%');
});

// A turn past the last (or first) spread used to be silently ignored, which on a full last spread
// — no blank page, so no colophon — reads as a dead next key.
const edgeReply = (page) => page.evaluate(() => {
  const root = document.getElementById('obr-host').shadowRoot;
  return {
    indicator: root.querySelector('.obr-indicator').textContent,
    chromeHidden: root.querySelector('.obr-overlay').classList.contains('obr-chrome-hidden'),
    nudges: window.__obrNudges || 0,
  };
});
const countNudges = (page) => page.evaluate(() => {
  const paper = document.getElementById('obr-host').shadowRoot.querySelector('.obr-paper');
  const orig = paper.animate.bind(paper);
  window.__obrNudges = 0;
  paper.animate = (...a) => { window.__obrNudges++; return orig(...a); };
});
const hideChrome = (page) => page.evaluate(() =>
  document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList.add('obr-chrome-hidden'));

test('a wide table scrolls to its final cell inside one page', async ({ page }) => {
  await page.evaluate(() => {
    const row = '<tr>' + '<td>123456789</td>'.repeat(12) + '</tr>';
    document.querySelector('article p:last-of-type').insertAdjacentHTML('beforebegin',
      '<table><tbody>' + row.repeat(3) + '</tbody></table>');
  });
  await openReader(page);
  const result = await page.locator('#obr-host >> .obr-content table').evaluate((table) => {
    const box = table.parentElement;
    const col = parseFloat(getComputedStyle(table.closest('.obr-pages')).getPropertyValue('--obr-colw'));
    const last = table.rows[2].cells[11];
    const overhang = () => last.getBoundingClientRect().right - box.getBoundingClientRect().right;
    const before = overhang();
    box.scrollLeft = box.scrollWidth;
    return { col, width: box.getBoundingClientRect().width, before, after: overhang() };
  });
  expect(result.width).toBeLessThanOrEqual(result.col + 1);
  expect(result.before).toBeGreaterThan(1);
  expect(result.after).toBeLessThanOrEqual(1);
});

test('a page turn still animates after a wide table was scrolled', async ({ page }) => {
  await page.evaluate(() => {
    globalThis.OBR.saveSettings({ pageTurn: 'curl' });
    document.querySelector('article p').insertAdjacentHTML('afterend',
      '<table><tbody>' + ('<tr>' + '<td>123456789</td>'.repeat(20) + '</tr>').repeat(30) + '</tbody></table>');
  });
  await openReader(page);
  await page.locator('#obr-host >> .obr-content .obr-vtable').evaluate((box) => { box.scrollTo(box.scrollWidth, 40); });
  await page.keyboard.press('ArrowRight');
  const d = await page.evaluate(() => { const r = globalThis.OBR._diagReader(); return [r.flipDesyncs, r.lastFlipDesync]; });
  expect(d).toEqual([0, null]);
});

test('a table with a header is ruled, one that only lays things out is not', async ({ page }) => {
  await page.evaluate(() => {
    document.querySelector('article p').insertAdjacentHTML('afterend',
      '<table id="top"><thead><tr><th>Day</th><th>Boats</th></tr></thead><tbody><tr><td>Monday</td><td>4</td></tr></tbody></table>'
      + '<table id="side"><tbody><tr><th>Length</th><td>31 m</td></tr></tbody></table>'
      + '<table id="post"><tbody><tr><th>Post</th><th>A whole post, as some boards set one</th></tr></tbody></table>'
      + '<table id="layout"><tbody><tr><td>Left<table id="inner"><tbody><tr><th>Inner</th><td>1</td></tr></tbody></table></td><td>Right</td></tr></tbody></table>');
  });
  await openReader(page);
  const lines = await page.locator('#obr-host >> .obr-content').evaluate((c) => Object.fromEntries(Array.from(c.querySelectorAll('table'), (t) => {
    const cells = Array.from(t.rows).flatMap((row) => Array.from(row.cells));
    const tinted = cells.filter((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)');
    return [cells[0].firstChild.textContent, [cells.filter((el) => parseFloat(getComputedStyle(el).borderTopWidth) > 0).length, tinted.length]];
  })));
  // [cells with a line, cells with the header tint]
  expect(lines).toEqual({ Day: [4, 2], Length: [2, 1], Post: [0, 0], Left: [0, 0], Inner: [2, 1] });
});

test('a ruled table gives up its side room before it scrolls', async ({ page }) => {
  await page.evaluate(() => {
    const row = (cell) => '<tr>' + ('<' + cell + '>4321</' + cell + '>').repeat(10) + '</tr>';
    document.querySelector('article p').insertAdjacentHTML('afterend', '<table>' + row('th') + row('td').repeat(45) + '</table>');
  });
  await openReader(page);
  const r = await page.locator('#obr-host >> .obr-content .obr-vtable').evaluate((box) => {
    const view = box.closest('.obr-pages').getBoundingClientRect(), t = box.firstElementChild;
    return { box: box.className, over: t.scrollWidth - box.clientWidth, below: Array.from(t.rows).filter((row) => row.getBoundingClientRect().bottom > view.bottom + 1).length };
  });
  expect(r.box).toBe('obr-vtable obr-tight');
  expect(r.over).toBeLessThanOrEqual(1);
  expect(r.below).toBe(0);
});

test('a long table that fits its column runs on from page to page, no row hidden', async ({ page }) => {
  await page.evaluate(() => {
    document.querySelector('article p').insertAdjacentHTML('afterend',
      '<table><tbody>' + '<tr><td>One</td><td>Two</td><td>Three</td></tr>'.repeat(71) + '</tbody></table>');
  });
  await openReader(page);
  const r = await page.locator('#obr-host >> .obr-content table').evaluate((table) => {
    const view = table.closest('.obr-pages').getBoundingClientRect();
    const rows = Array.from(table.rows, (row) => row.getBoundingClientRect());
    return { below: rows.filter((b) => b.bottom > view.bottom + 1).length, columns: new Set(rows.map((b) => Math.round(b.left))).size };
  });
  expect(r.below).toBe(0);
  expect(r.columns).toBeGreaterThan(2);
});

test('photos laid out in a table keep their size: the table is not a run of pictures', async ({ page }) => {
  await page.evaluate(() => {
    const cell = '<td><img src="/photo-400.png" width="400" height="400"></td>';
    document.querySelector('article p').insertAdjacentHTML('afterend',
      `<table summary="Photos"><tbody><tr>${cell}${cell}</tr><tr>${cell}${cell}</tr></tbody></table>`);
  });
  await openReader(page);
  const r = await page.locator('#obr-host >> .obr-content table').evaluate((table) => ({
    plates: table.querySelectorAll('.obr-plate').length, photos: table.querySelectorAll('img').length,
    box: table.parentElement.className }));
  expect(r).toEqual({ plates: 0, photos: 4, box: 'obr-vtable' });
});

test('only the top and bottom edges wake the reader bars on mouse movement', async ({ page }) => {
  await openReader(page);
  const { width, height } = page.viewportSize();
  for (const y of [2, height - 2]) {
    await hideChrome(page);
    await page.mouse.move(width / 2, height / 2);
    expect((await edgeReply(page)).chromeHidden).toBe(true);
    await page.mouse.move(width / 2, y);
    expect((await edgeReply(page)).chromeHidden).toBe(false);
  }
});

test('a turn past either end names the edge in the footer and nudges the book', async ({ page }) => {
  await page.evaluate(() => globalThis.OBR.saveSettings({ pageTurn: 'off' }));
  await openReader(page);
  await countNudges(page);
  await page.keyboard.press('End');
  const last = await readState(page);
  await hideChrome(page);

  await page.keyboard.press('ArrowRight');
  const r = await edgeReply(page);
  expect(r.indicator).toContain('End of article');
  expect(r.indicator).toContain(last.indicator); // still names the page it is on
  expect(r.chromeHidden).toBe(false);           // the footer comes up to say so
  expect(r.nudges).toBe(1);
  expect((await readState(page)).translateX).toBe(last.translateX); // and nothing turned

  await page.keyboard.press('Home'); // a real move rewrites the indicator
  expect((await edgeReply(page)).indicator).not.toContain('End of article');
  await page.keyboard.press('ArrowLeft');
  expect((await edgeReply(page)).indicator).toContain('Start of article');
});

test('with reduced motion a turn past the end names the edge without the nudge', async ({ page }) => {
  // reduceMotion is captured when reader.js loads, so set it before re-injecting.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoArticle(page);
  await injectReader(page);
  await openReader(page);
  await countNudges(page);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  const r = await edgeReply(page);
  expect(r.indicator).toContain('End of article');
  expect(r.nudges).toBe(0);
});

test('shows an estimated reading time for the article', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).meta).toMatch(/^~\d+ min$/);
});

test('Escape closes the reader and restores the page', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).hostDisplay).not.toBe('none');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');

  await page.keyboard.press('Escape');
  expect((await readState(page)).hostDisplay).toBe('none');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('visible');
});

test('OBR.toggle() opens, closes, and reopens', async ({ page }) => {
  await openReader(page);
  expect((await readState(page)).hostDisplay).not.toBe('none');

  await page.evaluate(() => globalThis.OBR.toggle());
  expect((await readState(page)).hostDisplay).toBe('none');

  await page.evaluate(() => globalThis.OBR.toggle());
  expect((await readState(page)).hostDisplay).not.toBe('none');
});

test('two open() calls in flight at once initialize only once (re-entrancy guard)', async ({ page }) => {
  // Fire two open()s synchronously (before the first's awaits resolve) and AWAIT BOTH to
  // completion — so the count is final, not racing the assertion. Without the generation
  // guard both run to completion (count 2); with it, only the latest does (count 1).
  await page.evaluate(async () => {
    globalThis.OBR._opensCompleted = 0;
    await Promise.all([OBR.open(), OBR.open()]);
  });
  expect(await page.evaluate(() => OBR._opensCompleted)).toBe(1);
  const s = await readState(page);
  expect(s.present).toBe(true);
  expect(s.indicator).toContain('pages');
  expect(s.totalColumns).toBeGreaterThan(0); // a single, consistent pagination
});

test('an open() aborted after build() leaves no unclosable overlay', async ({ page }) => {
  // The openGen guard can abort open() AFTER build() has appended #obr-host but BEFORE
  // active=true (e.g. the gallery takes over mid-open). Since close()/Escape/✕ all bail on
  // !active, a host left visible by such an abort would be a wedged, unclosable overlay.
  // Simulate the abort at the position-entry await (which runs after build()+renderContent)
  // by having it close() first — bumping openGen so the open() that follows aborts.
  await page.evaluate(async () => {
    const orig = OBR.loadPositionEntry;
    OBR.loadPositionEntry = () => { OBR.close(); return Promise.resolve(null); }; // concurrent takeover
    try { await OBR.open(); } finally { OBR.loadPositionEntry = orig; }
  });
  expect((await readState(page)).hostDisplay).toBe('none'); // aborted open must not leave it shown

  // …and the reader still works afterward — open shows it, Escape closes it (no permanent wedge).
  await openReader(page);
  expect((await readState(page)).hostDisplay).not.toBe('none');
  await page.keyboard.press('Escape');
  expect((await readState(page)).hostDisplay).toBe('none');
});

test('the ⚙ Settings button asks the SW to open the options page', async ({ page }) => {
  await openReader(page);
  // The reader runs in the test's main world without a real chrome.runtime; install a
  // capturing sendMessage and reveal the (auto-hiding) topbar so the click lands.
  await page.evaluate(() => {
    window.__obrMsgs = [];
    chrome.runtime = { lastError: null, sendMessage(m, cb) { window.__obrMsgs.push(m); if (cb) cb({ ok: true }); } };
    document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList.remove('obr-chrome-hidden');
  });
  await clickReaderAction(page, 'settings');
  const msgs = await page.evaluate(() => window.__obrMsgs);
  expect(msgs.some((m) => m && m.type === 'obr-open-options')).toBe(true);
});

test('the ⚠ Report button builds a feedback mailto with a parseable [feedback-meta v1] marker', async ({ page }) => {
  await openReader(page);
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const hasBtn = !!root.querySelector('.obr-menuitem[data-act="report"]');
    const url = globalThis.OBR._buildReportMailto({ source: 'reader-toolbar', mode: 'text', proseWords: 1234 });
    const body = decodeURIComponent((url.split('&body=')[1] || ''));
    let meta = null; try { meta = JSON.parse(body.split('[feedback-meta v1]\n')[1] || ''); } catch (e) {}
    return { hasBtn, meta, body, to: url.split('?')[0], expectedUrl: location.origin + location.pathname };
  });
  expect(r.hasBtn).toBe(true);
  expect(r.to).toBe('mailto:studio.peach.go+open-book-reader@gmail.com');
  expect(r.body).toContain('[Please describe the issue or feedback here]'); // unchanged placeholder the developer's feedback tooling drops
  expect(r.meta).toMatchObject({
    app: 'open-book-reader', platform: 'chrome', mode: 'text',
    reportSource: 'reader-toolbar', proseWords: 1234,
  });
  expect(r.meta.pageUrl).toBe(r.expectedUrl); // query/hash stripped to origin+pathname
});

test('the ⚠ Report button relays obr-open-report with the diagnostics meta (content side of the SW relay)', async ({ page }) => {
  await openReader(page);
  // reportBroken messages the SW (background.js `obr-open-report`), which opens report.html. The
  // headless harness has no real SW, so we capture the outgoing message and assert its shape — a
  // rename of the message type, or a break in _buildReportMeta, would make the ⚠ button a silent
  // no-op (the mailto fallback only fires when sendMessage is ABSENT, not when the SW is broken).
  // The SW handler itself is part of the gesture/SW wiring the headless harness can't exercise.
  const msg = await page.evaluate(() => {
    let sent = null;
    globalThis.chrome = globalThis.chrome || {};
    globalThis.chrome.runtime = { lastError: null, sendMessage: (m) => { sent = m; } };
    globalThis.OBR.reportBroken({ source: 'reader-toolbar', mode: 'text' });
    return sent;
  });
  expect(msg && msg.type).toBe('obr-open-report');
  expect(msg.meta).toMatchObject({ app: 'open-book-reader', reportSource: 'reader-toolbar', mode: 'text' });
});

test('the 🖨 Print button builds a standalone, flat print document (no screen-layout machinery)', async ({ page }) => {
  await openReader(page);
  const r = await page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const hasBtn = !!root.querySelector('.obr-btn[data-act="print"]');
    const html = globalThis.OBR._buildPrintDoc({
      title: 'A & B <Title> "Q"',
      byline: 'By <Jane> & John',
      content: '<p>Body paragraph one.</p><p>Body paragraph two.</p>',
      fontStack: '"Chosen Face", serif', lineHeight: 1.7,
      url: 'https://example.com/path',
    });
    // A normal article but NO url — the doc printReader() builds when printSourceUrl is off.
    const noUrl = globalThis.OBR._buildPrintDoc({
      title: 'T', byline: '', content: '<p>Body.</p>', fontStack: globalThis.OBR.FONT_STACKS.serif, lineHeight: 1.6,
    });
    const empty = globalThis.OBR._buildPrintDoc({ title: 'X', content: '' });
    return { hasBtn, html, noUrl, empty };
  });
  expect(r.hasBtn).toBe(true);
  // A complete, standalone document
  expect(r.html).toContain('<!doctype html>');
  expect(r.html).toContain('</html>');
  // Title -> <title> (drives the default Save-as-PDF filename), HTML-escaped
  expect(r.html).toContain('<title>A &amp; B &lt;Title&gt; &quot;Q&quot;</title>');
  // Byline escaped; content inserted; source URL present
  expect(r.html).toContain('By &lt;Jane&gt; &amp; John');
  expect(r.html).toContain('Body paragraph one.');
  expect(r.html).toContain('https://example.com/path');
  expect(r.html).toContain('<div class="obr-print-source">'); // footer rendered when a URL is passed
  // A real article but no url (printReader omits it when printSourceUrl is off) -> no footer,
  // and the body still renders. Isolates "no url" from the empty-content fallback below.
  expect(r.noUrl).toContain('Body.');
  expect(r.noUrl).not.toContain('<div class="obr-print-source">');
  expect(r.html).not.toContain('<div class="obr-print-brand">'); // no brand passed -> no branding footer (the CSS class always exists)
  // The chosen font family + line height actually reach the stylesheet
  expect(r.html).toContain('12pt/1.7 "Chosen Face", serif');
  // Empty extraction degrades to a readable fallback, not a blank page
  expect(r.empty).toContain('Could not extract a readable article');
  // Flat paper layout — NONE of the on-screen reader's column / transform / clip machinery,
  // so the browser paginates it vertically onto paper instead of printing one clipped spread.
  expect(r.html).not.toMatch(/column-/);
  expect(r.html).not.toContain('translateX');
  expect(r.html).not.toMatch(/overflow:\s*hidden/);
});

test('_qrSvg encodes a URL to a self-contained SVG, and the print doc appends the branding footer when asked', async ({ page }) => {
  await openReader(page);
  const r = await page.evaluate(() => {
    const storeUrl = 'https://chromewebstore.google.com/detail/kmcomogkbbdjhfocbncljmgcnfmaljca';
    const svg = globalThis.OBR._qrSvg('https://example.com/x');
    const same = globalThis.OBR._qrSvg('https://example.com/x'); // deterministic for the same input
    const branded = globalThis.OBR._buildPrintDoc({
      title: 'T', content: '<p>Body.</p>', fontStack: globalThis.OBR.FONT_STACKS.serif, lineHeight: 1.6,
      brand: { name: 'Open Book Reader', tagline: 'Printed with the free, distraction-free reader',
        url: 'openbook.peach-studio.com', qrSvg: globalThis.OBR._qrSvg(storeUrl) },
    });
    const plain = globalThis.OBR._buildPrintDoc({ title: 'T', content: '<p>Body.</p>' });
    return { svg, deterministic: svg === same, branded, plain, emptyType: typeof globalThis.OBR._qrSvg('') };
  });
  // A real, self-contained vector QR: quiet-zone <rect> + a dark-module <path>, stable per input.
  expect(r.svg).toContain('<svg');
  expect(r.svg).toContain('viewBox="0 0');
  expect(r.svg).toContain('<path d="M');
  expect(r.deterministic).toBe(true);
  expect(r.emptyType).toBe('string'); // empty text never throws (guarded), returns a string
  // Branding footer appears ONLY when a brand is passed (printReader gates it on printBranding).
  expect(r.branded).toContain('<div class="obr-print-brand">');
  expect(r.branded).toContain('Open Book Reader');
  expect(r.branded).toContain('Printed with the free, distraction-free reader'); // the attribution tagline
  expect(r.branded).toContain('openbook.peach-studio.com');
  expect(r.branded).toContain('<svg'); // the QR is embedded in the footer
  expect(r.plain).not.toContain('<div class="obr-print-brand">'); // absent by default (the CSS class always exists)
});

// printReader is the only caller that builds `brand`, so the footer's content is pinned here
// rather than through _buildPrintDoc, which prints whatever brand it is handed.
test('printReader prints the landing-site host beside a QR that still opens the store listing', async ({ page }) => {
  await openReader(page);
  const r = await page.evaluate(() => {
    const OBR = globalThis.OBR;
    const de = document.documentElement, append = de.appendChild;
    let frame = null;
    // Catch the print iframe as it is attached and stub its print(), so no dialog opens.
    de.appendChild = function (n) {
      const ret = append.call(this, n);
      if (n.tagName === 'IFRAME') { frame = n; n.contentWindow.print = () => {}; }
      return ret;
    };
    try { OBR.printReader(); } finally { de.appendChild = append; }
    const doc = frame && frame.contentDocument;
    const parsed = document.createElement('div'); // same HTML serialization as the iframe's QR
    parsed.innerHTML = OBR._qrSvg(OBR.STORE_URL);
    return {
      url: doc && doc.querySelector('.obr-brand-url')?.textContent,
      qr: doc && doc.querySelector('.obr-qr')?.innerHTML,
      storeQr: parsed.innerHTML,
    };
  });
  // Typed off paper: the bare store domain lands on the store's home page, not the listing.
  expect(r.url).toBe('openbook.peach-studio.com');
  expect(r.qr).toBe(r.storeQr);
});

// A portrait picture at the text width stands taller than a printed sheet, and Chrome slices such
// a picture across two sheets; a long strip shrunk to one sheet would be a sliver instead. Counted
// in the PDF Chromium prints from the exact document printReader hands to print(): sheets with
// each picture minus sheets with neither.
test('print fits a tall picture on one sheet and lets a long strip flow', async ({ page, context }) => {
  test.skip(process.env.HEADED === 'true', 'page.pdf() needs headless Chromium');
  await gotoFixture(page, 'print-pictures.html');
  await seedSettings(page, { printSourceUrl: false, printBranding: false });
  await injectReader(page);
  await openReader(page);
  const html = await page.evaluate(() => new Promise((resolve, reject) => {
    const de = document.documentElement, append = de.appendChild;
    de.appendChild = function (n) {
      const ret = append.call(this, n);
      if (n.tagName === 'IFRAME') n.contentWindow.print = () => resolve('<!doctype html>' + n.contentDocument.documentElement.outerHTML);
      return ret;
    };
    try { globalThis.OBR.printReader(); } catch (e) { reject(e); } finally { de.appendChild = append; }
  }));
  expect(html).toContain('portrait-print.svg');
  expect(html).toContain('narrow-long.svg');
  // The portrait and the strip are loading="lazy", which never loads in the off-screen print frame.
  expect(html).not.toContain('loading="lazy"');
  const sheets = async (keep) => {
    const p = await context.newPage();
    // The print iframe's own size: a window shorter than the page area would hide a cap that
    // measured the window instead of the paper.
    await p.setViewportSize({ width: 820, height: 1160 });
    await p.goto('/print-pictures.html'); // same origin, so the absolute picture URLs load
    await p.setContent(html, { waitUntil: 'load' });
    await p.evaluate((k) => document.querySelectorAll('img').forEach((im) => {
      if (!k.some((name) => im.src.includes(name))) im.remove();
    }), keep);
    const pdf = await p.pdf({ format: 'Letter' });
    await p.close();
    return (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  };
  const none = await sheets([]);
  expect(none).toBeGreaterThan(0);
  expect(await sheets(['portrait-print.svg']) - none).toBe(1);        // whole, on a sheet of its own
  expect(await sheets(['narrow-long.svg']) - none).toBeGreaterThanOrEqual(2); // not shrunk to one sheet
  // A width attribute still holds the printed size. Freed to its file's size, this viewBox-only
  // icon would print as wide as the text, one icon to a sheet.
  const icon = await context.newPage();
  await icon.goto('/print-pictures.html');
  await icon.setContent(html, { waitUntil: 'load' });
  await icon.emulateMedia({ media: 'print' });
  expect(await icon.evaluate(() => {
    const im = Array.from(document.images).find((i) => i.src.includes('glyph-viewbox.svg'));
    return im ? Math.round(im.getBoundingClientRect().width) : -1;
  })).toBe(16);
  await icon.close();
});

// Chrome proposes the saved PDF's file name from the TOP page's title, never the print
// iframe's, so the page carries the article's title for exactly as long as the dialog is open.
// The spaced case: document.title collapses whitespace on read, so a raw-title comparison
// would never match and the article's title would stay on the tab.
for (const ogTitle of [null, 'The Art of  Slow\nReading ']) {
  test(`printReader titles the page after the article while the print dialog is open${ogTitle ? ' (spaced title)' : ''}`, async ({ page }) => {
    if (ogTitle) {
      await page.evaluate((t) => {
        const m = document.createElement('meta');
        m.setAttribute('property', 'og:title');
        m.setAttribute('content', t);
        document.head.appendChild(m);
      }, ogTitle);
    }
    await openReader(page);
    const r = await page.evaluate(async () => {
      const OBR = globalThis.OBR;
      document.title = 'Some page - Example Site';
      const de = document.documentElement, append = de.appendChild;
      let frame = null, duringPrint = null;
      const printed = new Promise((resolve) => {
        de.appendChild = function (n) {
          const ret = append.call(this, n);
          if (n.tagName === 'IFRAME') {
            frame = n;
            n.contentWindow.print = () => { duringPrint = document.title; resolve(); };
          }
          return ret;
        };
      });
      try { OBR.printReader(); } finally { de.appendChild = append; }
      await printed;
      const rawTitle = frame.contentDocument.querySelector('h1').textContent;
      const articleTitle = rawTitle.replace(/\s+/g, ' ').trim();
      frame.contentWindow.dispatchEvent(new Event('afterprint'));
      return { duringPrint, rawTitle, articleTitle, after: document.title };
    });
    if (ogTitle) expect(r.rawTitle).toContain('  '); // the spaced og:title is the one in use
    expect(r.articleTitle).toBe('The Art of Slow Reading');
    expect(r.duringPrint).toBe(r.articleTitle);
    expect(r.after).toBe('Some page - Example Site');
  });
}

test('a Chinese page whose title keeps the site name prints, and names its PDF, under the heading', async ({ page }) => {
  // 「慢读这件事 - 每日快讯」: Readability keeps the site name on a CJK title, and the body repeats
  // the article's own heading, which is the title without it.
  await gotoFixture(page, 'cjk-title-echo.html');
  await injectReader(page);
  await openReader(page);
  const r = await page.evaluate(async () => {
    const de = document.documentElement, append = de.appendChild;
    let frame = null, duringPrint = null;
    const printed = new Promise((resolve) => {
      de.appendChild = function (n) {
        const ret = append.call(this, n);
        if (n.tagName === 'IFRAME') {
          frame = n;
          n.contentWindow.print = () => { duringPrint = document.title; resolve(); };
        }
        return ret;
      };
    });
    try { globalThis.OBR.printReader(); } finally { de.appendChild = append; }
    await printed;
    const h1 = frame.contentDocument.querySelector('h1').textContent;
    frame.contentWindow.dispatchEvent(new Event('afterprint'));
    return { duringPrint, h1, after: document.title };
  });
  expect(r.h1).toBe('慢读这件事');
  expect(r.duringPrint).toBe('慢读这件事');
  expect(r.after).toBe('慢读这件事 - 每日快讯');
});

test('only the title\'s leading part stands in for it; a channel or kicker heading does not', async ({ page }) => {
  const r = await page.evaluate(() => {
    const echo = (title, content) => globalThis.OBR._dropTitleEcho({ title, content }).headingTitle || null;
    return {
      lead: echo('如何慢读_读书频道_每日快讯', '<h2>如何慢读</h2><p>正文</p>'),
      channel: echo('如何慢读_读书频道_每日快讯', '<h2>读书频道</h2><p>正文</p>'),
      kicker: echo('Opinion | Why slow reading matters', '<h2>Opinion</h2><p>Body.</p>'),
      whole: echo('慢读这件事', '<h2>慢读这件事</h2><p>正文</p>'),
    };
  });
  expect(r).toEqual({ lead: '如何慢读', channel: null, kicker: null, whole: null });
});

test('saveSettings persists only changed keys (default changes still apply)', async ({ page }) => {
  await openReader(page);
  await clickReaderAction(page, 'font+'); // changes only fontSize

  const stored = await page.evaluate(
    () => new Promise((r) => chrome.storage.sync.get('obr_settings', (d) => r(d.obr_settings)))
  );
  // Only the touched key is persisted — layout defaults (maxBookWidth) stay unset,
  // so a future change to DEFAULTS.maxBookWidth takes effect instead of being shadowed.
  expect(stored).toHaveProperty('fontSize');
  expect(stored).not.toHaveProperty('maxBookWidth');
});

test('settings persist across a full page reload', async ({ page }) => {
  await openReader(page);
  await clickReaderAction(page, 'theme', 'light'); // paper -> light
  expect((await readState(page)).theme).toBe('light');

  // Reload the page entirely, re-inject, reopen. The localStorage-backed storage
  // shim survives the reload, so the saved theme should be restored.
  await page.reload();
  await injectReader(page);
  await openReader(page);

  expect((await readState(page)).theme).toBe('light');
});

/* The double-injection guard (`if (OBR._engineLoaded) return;`, reader.js:7).
 *
 * background.js probes `OBR._engineLoaded` before injecting and normally never injects twice —
 * which is exactly why the guard needs its own test: nothing else in the suite reaches the case
 * it defends. Re-injecting after a full page RELOAD (the settings-persistence test above) is not
 * that case, because a reload wipes OBR and there is no first engine left to collide with.
 *
 * Deleting the guard leaves the suite green while a second engine runs beside the first: its own
 * host, its own capture-phase keydown listener on `document`, its own reading-position writer.
 * The two listeners sit on the SAME node, so `stopPropagation` in one does not stop the other. */
test('injecting the engine a second time into a live page is a no-op', async ({ page }) => {
  await openReader(page);
  await page.evaluate(() => { globalThis.__obrOpenBefore = globalThis.OBR.open; });

  // The file background.js would inject, run again into the same live page.
  await page.addScriptTag({ path: READER_JS });

  // Reference identity IS the contract, and nothing weaker is. Reaching the bottom of the file
  // rebinds OBR.open to a new closure with its own `active`, its own overlay and its own
  // listeners, so `open` still being the same function means the IIFE returned early and
  // nothing else ran. Note what this catches that a DOM check cannot: a guard MOVED below the
  // listener block would leave one overlay on screen with every listener doubled.
  expect(await page.evaluate(() => globalThis.OBR.open === globalThis.__obrOpenBefore)).toBe(true);

  // ...and the consequence a user would see. makeShadowHost appends a NEW element every call,
  // so a second engine opening leaves a fresh overlay stacked on a stranded, unclosable one.
  await page.evaluate(() => globalThis.OBR.open());
  expect(await page.evaluate(() => document.querySelectorAll('#obr-host').length)).toBe(1);
});

/* ----------------------------------- content override: selection / picker / saved pick.
 * Uses the wrong-content fixture: #real-article (REAL-MARKER) is the genuine article;
 * #decoy (DECOY-MARKER) is a larger block the whole-page extractor latches onto. */
test.describe('width-aware toolbar (Aa + ⋯)', () => {
  const FLEX = ['pick', 'remove', 'print', 'markdown'];
  // Where each action can be reached right now. The invariant is exactly one place: an inline
  // button hides its ⋯ twin, and a menu item without an inline twin is the only way in.
  const placement = (page) => page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const bar = sr.querySelector('.obr-topbar');
    const shown = (el) => !!el && !el.hidden && getComputedStyle(el).display !== 'none';
    const where = {};
    for (const act of ['pick', 'remove', 'print', 'markdown', 'settings', 'report']) {
      const at = [];
      if (shown(sr.querySelector(`.obr-controls [data-act="${act}"]`))) at.push('inline');
      if (shown(sr.querySelector(`.obr-menuitem[data-act="${act}"]`))) at.push('menu');
      where[act] = at.join('+') || 'none';
    }
    const close = sr.querySelector('[data-act="close"]').getBoundingClientRect();
    return { where, theme: shown(sr.querySelector('.obr-controls [data-act="theme"]')),
      overflow: bar.scrollWidth > bar.clientWidth + 1,
      barH: bar.getBoundingClientRect().height, closeRight: close.right, vw: innerWidth };
  });
  const popOpen = (page, name) => page.evaluate((n) =>
    !document.getElementById('obr-host').shadowRoot.querySelector(`.obr-pop[data-for="${n}"]`).hidden, name);

  test('Markdown is on by default, and the Options checkbox removes it from the bar and the menu', async ({ page }) => {
    expect(await page.evaluate(() => OBR.DEFAULTS.markdownExport)).toBe(true);
    await openReader(page);
    const p = await placement(page);
    expect(p.where.markdown).toBe('inline');
    expect(p.where.pick).toBe('inline');
    expect(p.where.print).toBe('inline');
    // Switching it off from the Options page takes it out without a reopen.
    await page.evaluate(() => OBR.saveSettings({ markdownExport: false }));
    await expect.poll(() => placement(page).then((q) => q.where.markdown)).toBe('none');
  });

  test('every action is reachable exactly once, in one row, at every width', async ({ page }) => {
    await openReader(page);
    const seen = {};
    for (const width of [1280, 900, 700, 520, 412, 360]) {
      await page.setViewportSize({ width, height: 800 });
      // The resize handler refits after a 150ms debounce, and on a busy browser that timer fires
      // late, so the fixed wait alone can read the bar before the refit runs: poll for a bar that
      // fits. Keep the wait too: a bar still laid out for the previous width can already fit
      // here, and would pass the poll at once.
      await page.waitForTimeout(300);
      await expect.poll(() => placement(page).then((q) => ({ overflow: q.overflow, oneRow: q.barH < 70 })),
        { message: `bar settles at ${width}px` }).toEqual({ overflow: false, oneRow: true });
      const p = await placement(page);
      for (const [act, at] of Object.entries(p.where)) expect(at, `${act} at ${width}px`).toMatch(/^(inline|menu)$/);
      expect(p.where.settings).toBe('menu');
      expect(p.where.report).toBe('menu');
      expect(p.theme, `theme button shown at ${width}px`).toBe(true); // never folded away
      // The inline actions are a priority PREFIX: never Print inline while Pick is in the menu.
      const inline = FLEX.map((a) => p.where[a] === 'inline');
      expect(inline.indexOf(false) < 0 || inline.slice(inline.indexOf(false)).every((x) => !x), `prefix at ${width}px`).toBe(true);
      expect(p.overflow, `overflow at ${width}px`).toBe(false);
      expect(p.barH, `one row at ${width}px`).toBeLessThan(70);
      expect(p.closeRight).toBeLessThanOrEqual(p.vw);
      seen[width] = inline.filter(Boolean).length;
    }
    // The fit is not vacuous: the wide window keeps all four inline, the phone keeps none.
    expect(seen[1280]).toBe(4);
    expect(seen[360]).toBe(0);
  });

  test('a pick cancelled after a resize leaves the bar fitted (✕ reachable)', async ({ page }) => {
    await openReader(page);
    await clickReaderAction(page, 'pick');
    await page.setViewportSize({ width: 520, height: 800 }); // the reader's resize handler skips this
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape'); // cancel: nothing re-renders
    await page.waitForTimeout(300);
    const p = await placement(page);
    expect(p.overflow).toBe(false);
    expect(p.closeRight).toBeLessThanOrEqual(p.vw);
  });

  test('Escape closes an open popover first, then the reader', async ({ page }) => {
    await openReader(page);
    await clickInReader(page, '[data-pop="more"]');
    expect(await popOpen(page, 'more')).toBe(true);
    await page.keyboard.press('Escape');
    expect(await popOpen(page, 'more')).toBe(false);
    expect((await readState(page)).hostDisplay).not.toBe('none'); // the reader is still open
    await page.keyboard.press('Escape');
    expect((await readState(page)).hostDisplay).toBe('none');
  });

  test('a click outside an open popover closes it without turning the page', async ({ page }) => {
    await openReader(page);
    const before = (await readState(page)).indicator;
    await clickInReader(page, '[data-pop="type"]');
    expect(await popOpen(page, 'type')).toBe(true);
    await page.mouse.click(1270, 500); // the right-edge band: a page turn on its own
    expect(await popOpen(page, 'type')).toBe(false);
    expect((await readState(page)).indicator).toBe(before);
    await page.mouse.click(1270, 500); // with nothing open, the same click turns the page
    await expect.poll(() => readState(page).then((s) => s.indicator)).not.toBe(before);
  });

  test('the toolbar stays up while a popover is open, and hides again once it closes', async ({ page }) => {
    await openReader(page);
    await clickInReader(page, '[data-pop="more"]');
    await page.mouse.move(640, 500); // off the bar: mouseleave schedules the auto-hide
    await page.waitForTimeout(2600); // past CHROME_HIDE_MS (2200)
    expect((await page.evaluate(() => OBR._diagReader())).chromeHidden).toBe(false);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => OBR._diagReader().chromeHidden), { timeout: 5000 }).toBe(true);
  });

  // A clicked button keeps focus, and the next key makes it :focus-visible, which holds the bar
  // for someone who walked to it with Tab. Turning pages by key then never got rid of the bar.
  test('a toolbar button clicked with the mouse does not hold the toolbar once a key turns the page', async ({ page }) => {
    await openReader(page);
    const hidden = () => page.evaluate(() => OBR._diagReader().chromeHidden);
    await holdReaderChrome(page);
    await clickInReader(page, '.obr-controls > [data-act="theme"]');
    await page.mouse.move(640, 500);
    await page.keyboard.press('ArrowRight');
    await expect.poll(hidden, { timeout: 6000 }).toBe(true);

    await page.keyboard.press('Tab'); // by keyboard it does hold...
    expect(await hidden()).toBe(false);
    await page.waitForTimeout(2600);  // past CHROME_HIDE_MS
    expect(await hidden()).toBe(false);
    await page.mouse.click(640, 500); // ...until the focus leaves it
    await expect.poll(hidden, { timeout: 6000 }).toBe(true);
  });

  test('Aa mirrors the live settings: its controls, the keys, and an Options-page change', async ({ page }) => {
    await openReader(page);
    const aa = () => page.evaluate(() => {
      const sr = document.getElementById('obr-host').shadowRoot;
      const on = (act) => sr.querySelector(`.obr-set-btn[data-act="${act}"][aria-pressed="true"]`)?.dataset.val;
      return { size: sr.querySelector('.obr-font-size').textContent, theme: on('theme'), cols: on('columns') };
    });
    const base = (await readState(page)).fontSize;
    await clickInReader(page, '[data-pop="type"]');
    expect(await aa()).toEqual({ size: `${base} px`, theme: 'paper', cols: '2' });

    await clickReaderAction(page, 'font+');
    expect((await aa()).size).toBe(`${base + 1} px`);
    expect(await popOpen(page, 'type')).toBe(true); // Aa stays open while adjusting

    await page.keyboard.press('t'); // the key path, not the popover
    expect((await aa()).theme).toBe('light');

    await page.evaluate(() => OBR.saveSettings({ columns: 4 })); // as the Options page would
    await expect.poll(() => aa().then((a) => a.cols)).toBe('4');
  });
});

test.describe('Reading font', () => {
  // The font the reader's text actually computes to, and the Aa font list's state.
  const fonts = (page) => page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const rows = [...sr.querySelectorAll('.obr-fonts .obr-font')];
    const box = sr.querySelector('.obr-font-site');
    return {
      text: getComputedStyle(sr.querySelector('.obr-content p')).fontFamily,
      rows: rows.map((b) => b.dataset.val),
      labels: rows.map((b) => b.textContent),
      pressed: rows.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.val),
      siteBox: { shown: !box.hidden, checked: box.querySelector('input').checked, label: box.textContent },
    };
  });
  const stored = (page) => page.evaluate(() => OBR.loadSettings());
  const row = (v) => `.obr-fonts .obr-font[data-val='${v}']`;

  test("Site reads in the page's own text font, taken from its paragraphs rather than <body>", async ({ page }) => {
    // The page's paragraphs use a face of their own; <body> uses another, so a fallback to
    // <body> would show here.
    await page.addStyleTag({ content: '@font-face { font-family: "Obr Probe"; src: local("Courier New"), local("Courier"); }'
      + ' body { font-family: Arial, sans-serif; } p { font-family: "Obr Probe", monospace; }' });
    await seedSettings(page, { fontFamily: 'site' });
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    const f = await fonts(page);
    expect(f.text).toBe('"Obr Probe", monospace');
    expect(f.pressed).toEqual(['site']);
  });

  test('Aa offers exactly Your fonts: a pick reads and saves, and a list edited in Options rebuilds it', async ({ page }) => {
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    let f = await fonts(page);
    expect(f.rows).toEqual(['serif', 'sans', 'site']);
    expect(f.labels).toEqual(['Serif', 'Sans-serif', "This site's font"]);
    expect(f.pressed).toEqual(['serif']);
    expect(f.text).toContain('Georgia');

    await clickInReader(page, row('sans'));
    f = await fonts(page);
    expect(f.pressed).toEqual(['sans']);
    expect(f.text).toContain('system-ui');
    expect((await stored(page)).fontFamily).toBe('sans');

    // Options drops Serif and Site and adds a font of the user's: the list follows, labelled
    // with the font's first family, and Aa still stays open.
    await page.evaluate(() => OBR.saveSettings({ fontList: ['sans', '"Obr Custom", monospace'] }));
    await expect.poll(() => fonts(page).then((x) => x.rows)).toEqual(['sans', '"Obr Custom", monospace']);
    expect((await fonts(page)).labels).toEqual(['Sans-serif', 'Obr Custom']);
    await clickInReader(page, row('"Obr Custom", monospace'));
    f = await fonts(page);
    expect(f.pressed).toEqual(['"Obr Custom", monospace']);
    expect(f.text.startsWith('"Obr Custom", monospace, Georgia')).toBe(true); // the serif stack backs it
    expect((await stored(page)).fontFamily).toBe('"Obr Custom", monospace');

    // Taken off the list while still in use: Aa keeps showing it, marked, rather than hiding
    // the font the page is in.
    await page.evaluate(() => OBR.saveSettings({ fontList: ['sans'] }));
    await expect.poll(() => fonts(page).then((x) => x.rows)).toEqual(['sans', '"Obr Custom", monospace']);
    expect((await fonts(page)).pressed).toEqual(['"Obr Custom", monospace']);
  });

  test('a stored font CSS rejects falls back to Serif instead of keeping the previous font', async ({ page }) => {
    // style.fontFamily = <invalid> is a silent no-op that keeps whatever was there before,
    // so without the validation this would stay on sans. 'initial' is valid on its own and
    // invalid once the serif fallback follows it, so it is checked as used.
    await seedSettings(page, { fontFamily: 'sans' });
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    for (const bad of ['Broken "Quote', 'initial', 'var(--x)']) {
      await page.evaluate(() => OBR.saveSettings({ fontFamily: 'sans' }));
      await expect.poll(() => fonts(page).then((x) => x.text)).toContain('system-ui');
      await page.evaluate((v) => OBR.saveSettings({ fontFamily: v }), bad);
      await expect.poll(() => fonts(page).then((x) => x.text)).toContain('Georgia');
      expect((await fonts(page)).pressed).toEqual(['serif']);
    }
  });

  test("Space on the focused 'Only on' box ticks it instead of turning the page", async ({ page }) => {
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    const before = (await readState(page)).translateX;
    await page.locator('#obr-host >> .obr-font-site input').focus();
    await page.keyboard.press(' ');
    await expect.poll(() => fonts(page).then((x) => x.siteBox.checked)).toBe(true);
    expect((await readState(page)).translateX).toBe(before);
  });

  test("'Only on this site' sends picks to this site's own font and leaves the global one alone", async ({ page }) => {
    const host = new URL(page.url()).hostname;
    // Another site's own font is already stored: every write here must keep it.
    await seedSettings(page, { fontFamily: 'sans', siteFonts: { 'other.example': 'serif' } });
    await openReader(page);
    await clickInReader(page, '[data-pop="type"]');
    let f = await fonts(page);
    expect(f.siteBox).toEqual({ shown: true, checked: false, label: 'Only on ' + host });

    // Ticking keeps the font in effect as this site's own; nothing on the page moves.
    await clickInReader(page, '.obr-font-site input');
    await expect.poll(() => stored(page).then((x) => x.siteFonts)).toEqual({ 'other.example': 'serif', [host]: 'sans' });
    expect((await fonts(page)).text).toContain('system-ui');

    // A pick now changes this site only.
    await clickInReader(page, row('serif'));
    f = await fonts(page);
    expect(f.text).toContain('Georgia');
    expect(f.pressed).toEqual(['serif']);
    await expect.poll(() => stored(page).then((x) => x.siteFonts)).toEqual({ 'other.example': 'serif', [host]: 'serif' });
    expect((await stored(page)).fontFamily).toBe('sans');

    // Unticking drops it, and the page reads in the global font again.
    await clickInReader(page, '.obr-font-site input');
    f = await fonts(page);
    expect(f.siteBox.checked).toBe(false);
    expect(f.text).toContain('system-ui');
    await expect.poll(() => stored(page).then((x) => x.siteFonts)).toEqual({ 'other.example': 'serif' });
  });

  test('More fonts asks the SW to open Options at the font setting', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      window.__obrMsgs = [];
      chrome.runtime = { lastError: null, sendMessage(m, cb) { window.__obrMsgs.push(m); if (cb) cb({ ok: true }); } };
    });
    await clickInReader(page, '[data-pop="type"]');
    await clickInReader(page, '.obr-font-more');
    const msgs = await page.evaluate(() => window.__obrMsgs);
    expect(msgs).toContainEqual({ type: 'obr-open-options', site: '', focus: 'font' });
  });

  test('site fonts stay bounded: past the cap, the one set longest ago is dropped', async ({ page }) => {
    const r = await page.evaluate(() => {
      let m = {};
      for (let i = 0; i <= OBR.SITE_FONTS_MAX; i++) m = OBR.withSiteFont(m, 'h' + i + '.example', 'serif');
      const full = Object.keys(m);
      m = OBR.withSiteFont(m, 'h1.example', 'sans'); // re-set: it becomes the newest
      return { max: OBR.SITE_FONTS_MAX, full, order: Object.keys(m) };
    });
    expect(r.full).toHaveLength(r.max);
    expect(r.full[0]).toBe('h1.example'); // h0 went first
    expect(r.order[r.order.length - 1]).toBe('h1.example');
  });

  test("print escapes '<' in the font value, so a page-supplied font name cannot end the stylesheet", async ({ page }) => {
    // 'Site' copies a value the PAGE controls into CSS that is written into the print frame
    // as HTML, where '</style>' ends the style element even inside a quoted CSS string.
    const r = await page.evaluate(() => ({
      hostile: OBR._buildPrintDoc({ title: 'T', content: '<p>Body.</p>', lineHeight: 1.6,
        fontStack: '"</style><script>window.__pwned = 1</script>", serif' }),
      fallback: OBR._buildPrintDoc({ title: 'T', content: '<p>Body.</p>' }),
    }));
    expect(r.hostile).not.toContain('</style><script>');
    expect(r.hostile).toContain('"\\3c /style>\\3c script>');
    expect(r.hostile.match(/<\/style>/g)).toHaveLength(1); // only the real one
    expect(r.fallback).toContain('Georgia'); // no font passed: the serif stack, not "undefined"
    expect(r.fallback).not.toContain('undefined');
  });
});

test.describe('⤓ Markdown export', () => {
  test('the button downloads the open article as a .md file with front matter', async ({ page }) => {
    await openReader(page);
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      clickReaderAction(page, 'markdown'),
    ]);
    expect(dl.suggestedFilename()).toBe('The Art of Slow Reading.md');
    const md = fs.readFileSync(await dl.path(), 'utf8');
    expect(md.startsWith('---\ntitle: "The Art of Slow Reading"\n')).toBe(true);
    expect(md).toContain(`\nsource: ${JSON.stringify(page.url())}\n---\n`);
    expect(md).toContain('\n# The Art of Slow Reading\n');
    expect(md).toContain('unhurried act');                                // body converted
    expect(md).not.toContain('boilerplate that should not appear');      // same cleaning as the reader
    expect(md).not.toMatch(/<p>|<div/);                                   // Markdown, not HTML
  });

  test('_buildMarkdown: YAML-safe front matter, tables kept as HTML, empty fields omitted', async ({ page }) => {
    const r = await page.evaluate(() => ({
      full: OBR._buildMarkdown({
        title: 'Q: "why"\n  *now*', byline: 'Jane   Doe',
        content: '<p>Hello <em>world</em>.</p><table><tr><td>a</td><td>b</td></tr></table>',
        url: 'https://ex.com/a?b=1#c',
      }),
      bare: OBR._buildMarkdown({ title: 'T', byline: '', content: '<p>x</p>', url: '' }),
    }));
    const lines = r.full.split('\n');
    expect(lines[0]).toBe('---');
    // A JSON string is a YAML double-quoted scalar: a colon and quotes in the title survive.
    expect(JSON.parse(lines[1].replace(/^title: /, ''))).toBe('Q: "why" *now*');
    expect(JSON.parse(lines[2].replace(/^author: /, ''))).toBe('Jane Doe');
    expect(JSON.parse(lines[3].replace(/^source: /, ''))).toBe('https://ex.com/a?b=1#c');
    expect(lines[4]).toBe('---');
    expect(r.full).toContain('\n# Q: "why" \\*now\\*\n');   // heading text is Markdown-escaped
    expect(r.full).toContain('Hello *world*.');
    expect(r.full).toMatch(/<table>.*<td>a<\/td><td>b<\/td>.*<\/table>/s);
    expect(r.bare).toBe('---\ntitle: "T"\n---\n\n# T\n\nx\n');      // no author / source lines
  });

  test('_buildMarkdown renumbers body headings from ## with no skipped level', async ({ page }) => {
    const md = await page.evaluate(() => OBR._buildMarkdown({
      title: 'T', content: '<h3>A</h3><p>x</p><h5>B</h5><p>y</p><h1>C</h1><p>z</p>',
    }));
    // Levels present are 1, 3, 5 -> 2, 3, 4: order kept, holes closed, the title stays the only H1.
    expect(md.split('\n').filter((l) => /^#/.test(l))).toEqual(['# T', '### A', '#### B', '## C']);
  });

  test('_mdFilename strips path and reserved characters and caps the length', async ({ page }) => {
    const r = await page.evaluate(() => ({
      reserved: OBR._mdFilename('a/b: c?\t"d"'),
      dots: OBR._mdFilename('...'),
      empty: OBR._mdFilename(''),
      long: OBR._mdFilename('x'.repeat(150)),
      astral: OBR._mdFilename('😀'.repeat(150)),
    }));
    expect(r.reserved).toBe('a b c d.md');
    expect(r.dots).toBe('article.md');
    expect(r.empty).toBe('article.md');
    expect(r.long).toBe('x'.repeat(100) + '.md');
    expect(r.astral).toBe('😀'.repeat(100) + '.md');                  // capped by code point, none split
  });

  test('_buildMarkdown keeps each collapsible section as an open <details> with Markdown inside', async ({ page }) => {
    const md = await page.evaluate(() => OBR._buildMarkdown({
      title: 'T',
      content: '<p>Intro.</p><details open><summary>Go <b>deeper</b> &amp; on</summary><p>Lead <em>line</em>.</p>'
        + '<details open><summary>Inner</summary><p>Inner body.</p></details></details><p>After.</p>',
    }));
    expect(md).toBe('---\ntitle: "T"\n---\n\n# T\n\nIntro.\n\n'
      + '<details open>\n<summary>Go deeper &amp; on</summary>\n\nLead *line*.\n\n'
      + '<details open>\n<summary>Inner</summary>\n\nInner body.\n\n</details>\n\n'
      + '</details>\n\nAfter.\n');
    // No label (an unlabelled section, or a selection that starts inside one): the blank line
    // after the tag is what lets the first paragraph render as Markdown rather than raw text.
    const bare = await page.evaluate(() => OBR._buildMarkdown({ content: '<details><p>Lead <em>line</em>.</p><p>Two.</p></details>' }));
    expect(bare).toBe('<details open>\n\nLead *line*.\n\nTwo.\n\n</details>\n');
  });
});

test.describe('collapsible sections (<details>)', () => {
  // Off-spread columns sit outside the viewport; a box inside it is on the spread being read.
  const visibleLabels = (page) => page.evaluate(() => [...document.getElementById('obr-host').shadowRoot
    .querySelectorAll('.obr-content summary')]
    .map((s, i) => ({ i, box: s.getBoundingClientRect().toJSON() }))
    .filter((s) => s.box.width > 0 && s.box.left >= 0 && s.box.right <= innerWidth));
  const pagination = (page) => page.evaluate(() => {
    const pages = document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages');
    const cs = getComputedStyle(pages);
    const w = parseFloat(cs.columnWidth), g = parseFloat(cs.columnGap);
    const d = OBR._diagReader();
    return { cached: d.cols, live: Math.round((pages.scrollWidth + g) / (w + g)), spread: d.spread };
  });

  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'details-sections.html');
    await injectReader(page);
    await page.evaluate(() => OBR.saveSettings({ pageTurn: 'off' }));
  });

  test('open with the article, each level a labelled, indented step', async ({ page }) => {
    await openReader(page);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const all = [...root.querySelectorAll('.obr-content details')];
      const glass = all.find((d) => /how things got this way/.test(d.querySelector('summary').textContent));
      return {
        count: all.length,
        closed: all.filter((d) => !d.open).length,
        nested: all.filter((d) => d.parentElement.closest('details')).length,
        hiddenBodyShown: glass.querySelector('p').checkVisibility(),
        ruled: all.every((d) => getComputedStyle(d).borderLeftStyle === 'solid' && parseFloat(getComputedStyle(d).paddingLeft) > 0),
        labelsBold: all.every((d) => Number(getComputedStyle(d.querySelector('summary')).fontWeight) >= 600),
      };
    });
    expect(r).toMatchObject({ count: 4, closed: 0, nested: 2, hiddenBodyShown: true, ruled: true, labelsBold: true });
    const s = await readState(page);
    expect(s.contentText).toContain('the papers behind them'); // the text after the sections is reached
  });

  test('the content pass restores a section Readability renamed, opens every one, and drops one left empty', async ({ page }) => {
    // A <div> led by a <summary> is what Readability leaves of a section it appended; the notes box
    // is empty once its <form> is stripped; a picture alone keeps a section.
    const html = await page.evaluate(() => OBR._sanitizeContentHTML(
      '<div class="card"><summary>Deeper</summary><p>Body.</p><details><summary>Inner</summary><p>In.</p></details></div>'
      + '<details><summary>Note</summary><form><textarea></textarea></form></details>'
      + '<details><summary>Figure</summary><img src="a.png"></details>'
      + '<details><summary>Comment</summary><!-- note --><form></form></details>'
      + '<details><summary>Embed</summary><embed src="a.pdf"></details>'));
    expect(html).toBe('<details class="card" open=""><summary>Deeper</summary><p>Body.</p>'
      + '<details open=""><summary>Inner</summary><p>In.</p></details></details>'
      + '<details open=""><summary>Figure</summary><img src="a.png"></details>'
      + '<details open=""><summary>Embed</summary><embed src="a.pdf"></details>');
  });

  test('a click on a section label folds it and re-paginates, without turning the page', async ({ page }) => {
    await openReader(page);
    // Settle first: the open itself queues a re-measure (late fonts, the sections' own toggle).
    await expect.poll(async () => { const p = await pagination(page); return p.cached === p.live; }).toBe(true);
    // A spread past the first, so a label click that leaked into a page turn would change it.
    let labels = [];
    for (let i = 0; i < 6 && !labels.length; i++) {
      await page.keyboard.press('ArrowRight');
      labels = await visibleLabels(page);
    }
    expect(labels.length).toBeGreaterThan(0);
    const before = await pagination(page);
    expect(before.spread).toBeGreaterThan(0);
    // Click the label's outer end, inside the edge band that turns the page on plain text.
    const { i, box } = labels[0];
    const onLeftPage = box.left < page.viewportSize().width / 2;
    const x = onLeftPage ? box.left + 8 : box.right - 8;
    await page.mouse.click(x, box.top + box.height / 2);

    const folded = await page.evaluate((n) => !document.getElementById('obr-host').shadowRoot
      .querySelectorAll('.obr-content summary')[n].parentElement.open, i);
    expect(folded).toBe(true);
    await expect.poll(async () => { const p = await pagination(page); return p.cached === p.live && p.cached < before.cached; })
      .toBe(true);
    expect((await pagination(page)).spread).toBe(before.spread);
  });
});

test.describe('title echo', () => {
  // tests/fixtures/cjk-title-echo.html: a Chinese article whose <title> keeps the site name and
  // whose body opens with the article's own h1 — the shape that showed the title twice.
  test('a CJK article shows its title once, and keeps its section headings', async ({ page }) => {
    await gotoFixture(page, 'cjk-title-echo.html');
    await injectReader(page);
    await openReader(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      return [...c.querySelectorAll('h1, h2, h3')].map((h) => h.className + '|' + h.textContent.trim());
    });
    // The reader's own title keeps the site name (Readability's title for CJK), so count every
    // heading that carries the title text: before the fix the body's h1 made it two.
    const withTitle = r.filter((h) => h.includes('慢读这件事'));
    expect(withTitle).toHaveLength(1);
    expect(withTitle[0]).toMatch(/^obr-doc-h1\|/);
    expect(r.map((h) => h.split('|')[1])).toEqual(expect.arrayContaining(['书页为什么重要', '专注是一种练习']));
  });

  test('the rule drops only a leading heading that equals the title or one part of it', async ({ page }) => {
    await gotoArticle(page);
    await injectReader(page);
    const r = await page.evaluate(() => {
      const run = (title, html) => OBR._dropTitleEcho({ title, content: html }).content;
      return {
        exact: run('慢读这件事', '<h1>慢读这件事</h1><p>正文</p>'),
        siteDash: run('慢读这件事 - 每日快讯', '<h1>慢读这件事</h1><p>正文</p>'),
        siteUnderscore: run('慢读这件事_文化频道_每日快讯网', '<h2>慢读这件事</h2><p>正文</p>'),
        tagBracket: run('【深度】慢读这件事', '<h1>慢读这件事</h1><p>正文</p>'),
        japanese: run('読書の技術｜ブログ', '<h1>読書の技術</h1><p>本文</p>'),
        afterFigure: run('慢读这件事 - 每日快讯', '<figure><img src="a.png"></figure><h1>慢读这件事</h1><p>正文</p>'),
        sectionWord: run('React Hooks Guide - Dev Blog', '<h2>Hooks</h2><p>Body</p>'),
        sectionCjk: run('慢读这件事 - 每日快讯', '<h2>慢读</h2><p>正文</p>'),
        textFirst: run('慢读这件事', '<p>导语</p><h2>慢读这件事</h2><p>正文</p>'),
      };
    });
    expect(r.exact).toBe('<p>正文</p>');
    expect(r.siteDash).toBe('<p>正文</p>');
    expect(r.siteUnderscore).toBe('<p>正文</p>');
    expect(r.tagBracket).toBe('<p>正文</p>');
    expect(r.japanese).toBe('<p>本文</p>');
    expect(r.afterFigure).toBe('<figure><img src="a.png"></figure><p>正文</p>');
    expect(r.sectionWord).toBe('<h2>Hooks</h2><p>Body</p>');
    expect(r.sectionCjk).toBe('<h2>慢读</h2><p>正文</p>');
    expect(r.textFirst).toBe('<p>导语</p><h2>慢读这件事</h2><p>正文</p>');
  });
});

test.describe('heading chrome', () => {
  // tests/fixtures/heading-chrome.html carries the three shapes real sites ship: Wikipedia's
  // [edit] link beside each heading in a div.mw-heading, a Sphinx ¶ permalink inside a heading,
  // and a self-link wrapping a heading's whole text.
  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'heading-chrome.html');
    await injectReader(page);
    await openReader(page);
  });

  test('every section heading survives extraction, without its chrome', async ({ page }) => {
    const r = await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      return {
        heads: [...c.querySelectorAll('h2, h3, h4')].map((h) => h.tagName + ' ' + h.textContent.replace(/\s+/g, ' ').trim()),
        text: c.textContent,
      };
    });
    // Readability drops a heading whose wrapper also holds the [edit] link (link-heavy boilerplate).
    expect(r.heads).toEqual(['H2 History', 'H3 Early lights', 'H2 Duties', 'H3 The night watch']);
    expect(r.text).not.toContain('¶');
    expect(r.text).not.toMatch(/\[\s*edit\s*\]/);
    expect(r.text).toContain('stoking to cleaning'); // the body is all still there
  });

  test('a byline link right after the title survives (short and link-only, but not chrome)', async ({ page }) => {
    const byline = await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-byline')?.textContent || '');
    expect(byline).toContain('Ada Quill');
  });

  test('the rule removes only signalled chrome: [edit], icon anchors, ¶, self-links — never short content links', async ({ page }) => {
    const r = await page.evaluate(() => {
      const run = (html) => {
        const d = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
        OBR._stripHeadingChrome(d.body);
        return d.body.innerHTML;
      };
      return {
        wiki: run('<div><h2>History</h2><span class="mw-editsection"><span>[</span><a href="/w/index.php?action=edit">edit</a><span>]</span></span></div>'),
        wikiZh: run('<div><h2>背景</h2><span><span>[</span><a href="/w/index.php?action=edit">编辑</a><span>]</span></span></div>'),
        icon: run('<div><h2>Usage</h2><a class="anchor" href="#usage"><svg></svg></a></div>'),
        glyph: run('<h2>Numbers<a href="#numbers">¶</a></h2>'),
        selfLink: run('<h3><a href="#step-1">Step 1</a></h3>'),
        // content that shares every other trait — short, link-only, right after a heading
        byline: run('<header><h1>Title</h1><a rel="author" href="/a/jane">By Jane Doe</a></header>'),
        download: run('<section><h3>Download</h3><p><a href="/f.pdf">PDF (2 MB)</a></p></section>'),
        seeAlso: run('<div><h2>See also</h2><a href="/wiki/Beacon">Beacon</a></div>'),
        crumb: run('<div><div><a href="/news/">News</a>|<a href="/ru/">Russia</a></div><h1>Title</h1></div>'),
        cta: run('<div><h2>Get started</h2><a href="/signup">Sign up</a></div>'),
      };
    });
    expect(r.wiki).toBe('<div><h2>History</h2></div>');
    expect(r.wikiZh).toBe('<div><h2>背景</h2></div>');
    expect(r.icon).toBe('<div><h2>Usage</h2></div>');
    expect(r.glyph).toBe('<h2>Numbers</h2>');
    expect(r.selfLink).toBe('<h3>Step 1</h3>');
    expect(r.byline).toContain('By Jane Doe');
    expect(r.download).toContain('PDF (2 MB)');
    expect(r.seeAlso).toContain('Beacon');
    expect(r.crumb).toContain('Russia');
    expect(r.cta).toContain('Sign up');
  });

  test('the exported outline is clean headings only', async ({ page }) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), clickReaderAction(page, 'markdown')]);
    const md = fs.readFileSync(await dl.path(), 'utf8');
    const heads = md.split('\n').filter((l) => /^#/.test(l));
    expect(heads.slice(1)).toEqual(['## History', '### Early lights', '## Duties', '### The night watch']);
  });
});

// The whole-page read of the same post shape: the share-modifier pass sits in parseBaseDoc, which
// the pick test above also reaches, so this pins the automatic path on its own.
for (const token of ['no-share', 'with-share']) {
  test(`the whole-page read keeps a picture post whose body is marked ${token}`, async ({ page }) => {
    await gotoFixture(page, 'share-modifier-post.html');
    await page.evaluate((t) => { document.getElementById('post-body').className = 'entry-content ' + t; }, token);
    await injectReader(page);
    await openReader(page);
    const kept = await page.evaluate(() => document.getElementById('obr-host').shadowRoot
      .querySelectorAll('.obr-pages img[src*="?post-"]').length);
    expect(kept).toBe(12);
  });
}

test.describe('content override', () => {
  test.beforeEach(async ({ page }) => {
    await gotoWrongContent(page);
    await injectReader(page);
  });

  // Centre of the first REAL-MARKER paragraph, in viewport coords (for the picker).
  const realParaPoint = (page) => page.evaluate(() => {
    const r = document.querySelector('#real-article p').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });

  test('whole-page extraction grabs the decoy (the bug this feature recovers from)', async ({ page }) => {
    await openReader(page);
    const s = await readState(page);
    expect(s.contentText).toContain('DECOY-MARKER'); // the wrong block won, as designed
  });

  test('_wholeExtractionSuspect flags a failed/thin parse but not a full-size one', async ({ page }) => {
    const r = await page.evaluate(() => {
      // Add a known, substantial amount of prose to the live page so proseWordCount is high.
      const big = document.createElement('div');
      big.innerHTML = ('<p>' + Array(60).fill('word').join(' ') + '</p>').repeat(8); // ~480 words
      document.body.appendChild(big);
      const live = OBR._articleWordCount();
      const text = (n) => Array(n).fill('w').join(' ');
      return {
        live,
        failed: OBR._wholeExtractionSuspect(null), // no article → placeholder showing
        thin: OBR._wholeExtractionSuspect({ content: '<p>x</p>', textContent: text(Math.floor(live * 0.2)) }),
        full: OBR._wholeExtractionSuspect({ content: '<p>x</p>', textContent: text(live) }),
      };
    });
    expect(r.live).toBeGreaterThanOrEqual(200); // a substantial page, so the ratio test engages
    expect(r.failed).toBe(true);  // failed parse is always suspect
    expect(r.thin).toBe(true);    // kept ~20% of the page's prose → suspect
    expect(r.full).toBe(false);   // kept ~all of it → confident, no nag
  });

  test('the "Wrong content?" status stays quiet for a confident, full-size whole-page read', async ({ page }) => {
    // The decoy is a LARGE wrong block (~70% of the page's prose), so the size heuristic can't
    // tell it's wrong — the pill must NOT auto-nag; the ⌖ Pick toolbar button carries that case.
    await openReader(page);
    const hasToolbarPick = await page.evaluate(() => !!document.getElementById('obr-host').shadowRoot
      .querySelector('.obr-btn[data-act="pick"]'));
    expect((await readStatus(page)).shown).toBe(false); // no auto-nag on a full-size extraction
    expect(hasToolbarPick).toBe(true);                  // the ⌖ Pick affordance is still available
  });

  // The positive direction: a genuinely suspect whole-page parse MUST surface the banner. Uses a
  // separate fixture (short article + a big comment thread Readability strips) so the extraction
  // keeps < half the page's prose → extractionSuspect = true. Guards against the gate being
  // disabled/inverted (which the two tests above wouldn't catch).
  test('the "Wrong content?" status DOES show when the whole-page parse is suspect (thin extraction)', async ({ page }) => {
    await gotoThinPage(page);
    await injectReader(page);
    await page.evaluate(() => globalThis.OBR.open());
    const live = await page.evaluate(() => OBR._articleWordCount());
    const st = await readStatus(page);
    expect(live).toBeGreaterThanOrEqual(200);   // a substantial page (the ratio gate engages)
    expect(st.shown).toBe(true);                // …yet extraction kept < half → the pill says so
    expect(st.label).toContain('Wrong content?');
    expect(st.acts).toEqual(['start', 'report']);
  });

  // The banner carries BOTH ways out: ⌖ Pick, which the user can apply themselves, and ⚠ Report,
  // for when they cannot. The toolbar has its own ⚠, but this is the moment it is least likely to
  // be found — the page looks broken, so nobody goes hunting through the chrome for it.
  // An extension reload orphans an already-injected engine: the overlay stays on screen and
  // fully interactive while every chrome.* in that world throws. The worker cannot see this —
  // a click on the stale overlay never reaches it — so the detection has to live in the page.
  // The harness runs these files in a plain main world, so `_ctxDead` is armed by giving the
  // page a live-looking chrome.runtime.id at load and taking it away afterwards, which is
  // exactly the transition an extension reload performs.
  test('an orphaned overlay retires itself and says why, instead of throwing on every click', async ({ page }) => {
    await gotoArticle(page);
    await page.addInitScript(() => {
      // Present BEFORE the content scripts load, so settings.js snapshots "this context lived".
      globalThis.chrome = globalThis.chrome || {};
      chrome.runtime = Object.assign({}, chrome.runtime, { id: 'test-extension-id' });
    });
    await page.reload();
    await injectReader(page);
    const original = await preparePageOverflow(page);
    await page.evaluate(() => globalThis.OBR.open());
    await expect.poll(() => page.evaluate(() => !!globalThis.OBR._diagReader().active)).toBe(true);
    // Positive landmark: it really did open, so the assertions below measure the reload and not
    // a reader that was never there.
    expect(await page.evaluate(() => !!document.getElementById('obr-host'))).toBe(true);

    await page.evaluate(() => { delete chrome.runtime.id; });   // ← the extension reload
    const r = await page.evaluate(() => {
      const before = globalThis.OBR._ctxDead();
      document.getElementById('obr-host').click();              // door 1: a click on the stale overlay
      const notice = document.getElementById('obr-notice');
      return {
        dead: before,
        hostGone: !document.getElementById('obr-host'),         // retired, not left on screen
        notice: notice && notice.shadowRoot ? notice.shadowRoot.querySelector('.msg').textContent : '',
        acts: notice && notice.shadowRoot
          ? Array.from(notice.shadowRoot.querySelectorAll('button')).map((b) => b.textContent) : [],
      };
    });
    expect(r.dead).toBe(true);
    expect(r.hostGone).toBe(true);
    expect(await pageOverflow(page)).toEqual(original);
    // Localized, because the strings were snapshotted at load while the context was alive —
    // OBR.t cannot run any more, so a banner resolved on demand would show raw keys.
    expect(r.notice).toContain('was updated');
    expect(r.acts).toEqual(['Reload page', 'Dismiss']);
  });

  test('retiring an orphaned reader with Pick active releases its picker and page input', async ({ page }) => {
    await gotoArticle(page);
    await page.addInitScript(() => {
      globalThis.chrome = globalThis.chrome || {};
      chrome.runtime = Object.assign({}, chrome.runtime, { id: 'test-extension-id' });
    });
    await page.reload();
    await injectReader(page);
    await openReader(page);
    await page.evaluate(() => {
      const button = document.createElement('button');
      button.id = 'after-retire';
      button.textContent = 'Page control';
      button.style.cssText = 'position:fixed;bottom:10px;right:10px;z-index:1';
      button.addEventListener('click', () => { window.__pageClicks = (window.__pageClicks || 0) + 1; });
      document.body.appendChild(button);
      document.getElementById('obr-host').shadowRoot.querySelector('[data-act="pick"]').click();
    });
    await expect(page.locator('#obr-pick-host .obr-pickbar')).toBeVisible();
    expect(await page.evaluate(() => OBR._diagReader().active)).toBe(true);

    await page.evaluate(() => { delete chrome.runtime.id; });
    await expect.poll(() => page.evaluate(() => OBR._diagReader().active), { timeout: 10_000 }).toBe(false);
    await expect(page.locator('#obr-notice')).toBeAttached({ timeout: 10_000 });
    const retired = await page.evaluate(() => ({
      readerPresent: !!document.getElementById('obr-host'),
      pickerPresent: !!document.getElementById('obr-pick-host'),
      overflow: getComputedStyle(document.documentElement).overflow,
      active: OBR._diagReader().active,
    }));
    await page.keyboard.press('Escape');
    const afterEscape = await page.evaluate(() => ({
      readerPresent: !!document.getElementById('obr-host'),
      pickerPresent: !!document.getElementById('obr-pick-host'),
      overflow: getComputedStyle(document.documentElement).overflow,
      active: OBR._diagReader().active,
    }));
    const released = { readerPresent: false, pickerPresent: false, overflow: 'visible', active: false };
    expect({ retired, afterEscape }).toEqual({ retired: released, afterEscape: released });
    await page.locator('#after-retire').click();
    expect(await page.evaluate(() => window.__pageClicks)).toBe(1);
  });

  // The regression that made the cure worse than the disease: the one-shot flag guarded the
  // TEARDOWN as well as the banner, so a second overlay reaching _ctxLost was never retired —
  // and the click and keydown guards then swallowed every way of closing it, on a page whose
  // scroll was still locked. The test lives at the altitude of the DEFECT: it re-triggers after
  // the first retire, which is what background.js does (it dispatches even after detecting the
  // orphan), rather than asserting _ctxLost in isolation.
  test('a SECOND retire after the banner still tears down — no unclosable, scroll-locked overlay', async ({ page }) => {
    await gotoArticle(page);
    await page.addInitScript(() => {
      globalThis.chrome = globalThis.chrome || {};
      chrome.runtime = Object.assign({}, chrome.runtime, { id: 'test-extension-id' });
    });
    await page.reload();
    await injectReader(page);
    await page.evaluate(() => globalThis.OBR.open());
    await expect.poll(() => page.evaluate(() => !!globalThis.OBR._diagReader().active)).toBe(true);
    expect(await page.evaluate(() => !!document.getElementById('obr-host'))).toBe(true); // landmark

    const r = await page.evaluate(async () => {
      delete chrome.runtime.id;                        // the extension reload
      document.getElementById('obr-host').click();     // first retire → banner
      const first = { host: !!document.getElementById('obr-host'),
                      overflow: getComputedStyle(document.documentElement).overflow };
      await globalThis.OBR.open();                     // …and the trigger the worker still sends
      return { first, second: { host: !!document.getElementById('obr-host'),
                                overflow: getComputedStyle(document.documentElement).overflow,
                                active: globalThis.OBR._diagReader().active } };
    });
    expect(r.first.host).toBe(false);
    expect(r.first.overflow).toBe('visible');
    // The re-open must not leave a live overlay behind in a world that cannot drive it.
    expect(r.second.host).toBe(false);
    expect(r.second.overflow).toBe('visible');   // scroll never left locked
    expect(r.second.active).toBe(false);
  });

  test('OBR.t degrades to the key instead of throwing when the context is dead', async ({ page }) => {
    // settings.js:23 in the crash report: the old guard tested whether chrome.i18n EXISTS, but an
    // invalidated context keeps the object and throws on the CALL.
    await gotoArticle(page);
    await injectReader(page);
    const out = await page.evaluate(() => {
      const real = chrome.i18n;
      chrome.i18n = { getMessage() { throw new Error('Extension context invalidated.'); } };
      try { return { value: globalThis.OBR.t('noticeDismiss'), threw: false }; }
      catch (e) { return { value: null, threw: true }; }
      finally { chrome.i18n = real; }
    });
    expect(out.threw).toBe(false);
    expect(out.value).toBe('noticeDismiss'); // the key, which is the documented degradation
  });

  // A page with NO article at all gets the empty state instead of the article — and the empty
  // state OWNS the two ways out, so the pill below it must stay down. Both halves matter: the
  // offer has to be on screen, and it must not be on screen twice.
  test('no article: an empty state carries both ways out, and the hint pill does not repeat them', async ({ page }) => {
    await gotoArticle(page);
    await injectReader(page);
    await page.evaluate(() => {
      // Readability returns an article for almost anything — even a lone <div> of text becomes
      // one. It yields NULL only when there is genuinely nothing, which is what an SPA shell or
      // a login wall looks like at open time, and that is the path the empty state exists for.
      document.body.innerHTML = '';
      globalThis.OBR.open();  // async — poll below rather than reading straight after
    });
    await expect.poll(() => page.evaluate(() => !!globalThis.OBR._diagReader().active)).toBe(true);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const empty = root.querySelector('.obr-empty');
      return {
        shown: !!empty,
        head: empty ? empty.querySelector('.obr-empty-head').textContent : '',
        acts: empty ? Array.from(empty.querySelectorAll('[data-pick]')).map((b) => b.dataset.pick) : [],
        // The duplication this replaced: the pill said the same thing directly underneath.
        pillShown: !root.querySelector('.obr-status').hidden,
        // Alert chrome would have to fight three themes and the user's font size — assert the
        // empty state takes its colour from the theme instead of a hardcoded alert palette.
        headColor: empty ? getComputedStyle(empty.querySelector('.obr-empty-head')).color : '',
        overlayColor: getComputedStyle(root.querySelector('.obr-overlay')).color,
        // "No article here" must not then offer "The End" or to share the article.
        ending: !!root.querySelector('.obr-colophon') || !!root.querySelector('.obr-endmark'),
      };
    });
    expect(r.ending).toBe(false);
    expect(r.shown).toBe(true);
    expect(r.head).toBe('No article on this page');
    // 'report-empty', not 'report': the hint bar's button reports 'suspect-extraction', which
    // would be a lie here — Readability returned nothing at all, a different report and a
    // different fix. Asserting the exact action is what keeps the two from being merged back.
    expect(r.acts).toEqual(['start', 'report-empty']);
    expect(r.pillShown).toBe(false);               // …and offered exactly once
    expect(r.headColor).toBe(r.overlayColor);      // inherits the theme, is not an alert colour

    await page.evaluate(() => {
      window.__obrMsgs = [];
      chrome.runtime = { lastError: null, sendMessage(m, cb) { window.__obrMsgs.push(m); if (cb) cb({ ok: true }); } };
      document.getElementById('obr-host').shadowRoot.querySelector('[data-pick="report-empty"]').click();
    });
    const sent = await page.evaluate(() => window.__obrMsgs.filter((m) => m.type === 'obr-open-report'));
    expect(sent).toHaveLength(1);
    expect(sent[0].meta.reportSource).toBe('empty-state');
    expect(sent[0].meta.failure).toEqual({ state: 'no-article', by: '' });
  });

  test('the "Wrong content?" banner offers ⚠ Report, and the report names why it was flagged', async ({ page }) => {
    await gotoThinPage(page);
    await injectReader(page);
    await page.evaluate(() => globalThis.OBR.open());
    // Same capture as the ⚙ Settings test above: the reader runs in the test's main world with no
    // real chrome.runtime, so install a recording sendMessage before the click.
    await page.evaluate(() => {
      window.__obrMsgs = [];
      chrome.runtime = { lastError: null, sendMessage(m, cb) { window.__obrMsgs.push(m); if (cb) cb({ ok: true }); } };
    });
    // Positive landmark: the action must actually be in the pill's menu, or the click below would
    // fail to find it and an empty __obrMsgs would read as a delivery failure instead.
    expect((await readStatus(page)).acts).toContain('report');
    await clickStatusAction(page, 'report');
    const sent = await page.evaluate(() => window.__obrMsgs.filter((m) => m.type === 'obr-open-report'));
    expect(sent).toHaveLength(1);
    expect(sent[0].meta.reportSource).toBe('pick-hint');
    // The verdict rides along, so "it doesn't work on this site" arrives with the numbers that
    // triggered it instead of needing a reproduction.
    expect(sent[0].meta.failure.state).toBe('suspect-extraction');
    expect(sent[0].meta.failure.by).toMatch(/^\d+ of \d+ words kept$/);
    expect(sent[0].meta.mode).toBe('text');
  });

  test('_extractFromNode scopes extraction to the chosen subtree', async ({ page }) => {
    const r = await page.evaluate(() => {
      const a = OBR._extractFromNode(document.getElementById('real-article'));
      return { text: a && a.textContent };
    });
    expect(r.text).toContain('REAL-MARKER');
    expect(r.text).not.toContain('DECOY-MARKER');
  });

  test('debug mode logs why a picked block lost its pictures, and stays silent otherwise', async ({ page }) => {
    // Two pictures inside a header-classed box: Readability strips the box as page chrome, and
    // two is under the four-picture bar of the raw-block fallback, so the loss is real.
    const lines = [];
    page.on('console', (m) => { if (m.text().includes('[OBR reader] pick images')) lines.push(m.text()); });
    const pick = (n) => page.evaluate((count) => {
      const prose = '<p>' + 'Real paragraph text that is long enough to score as content in Readability. '.repeat(6) + '</p>';
      const el = document.createElement('div');
      el.innerHTML = prose + '<div class="post-header">'
        + Array.from({ length: count }, (_, i) => `<img src="/pic-700.png?h${count}-${i}">`).join('') + '</div>' + prose;
      document.body.appendChild(el);
      OBR._extractFromNode(el);
      el.remove();
    }, n);

    await pick(2);
    expect(lines).toHaveLength(0); // debug off: nothing on the page's console

    await page.evaluate(() => OBR.debugTiming(true));
    await pick(2);
    await pick(5);
    // A class="lazy" picture not loaded yet: Readability's lazy pass upgrades its low-quality src
    // from data-src, so it survives extraction pointing elsewhere. And a CSS background, which
    // the reader never collects. Neither may be absent from the line.
    await page.evaluate(() => {
      const prose = '<p>' + 'Real paragraph text that is long enough to score as content in Readability. '.repeat(6) + '</p>';
      const el = document.createElement('div');
      el.innerHTML = prose + '<img class="lazy" src="/pic.png?lqip" data-src="/pic-700.png?full">'
        + '<div class="hero" style="width:300px;height:200px;background-image:url(/pic-700.png?bg)"></div>' + prose;
      document.body.appendChild(el);
      OBR._extractFromNode(el);
      el.remove();
    });
    await page.evaluate(() => OBR.debugTiming(false));
    await expect.poll(() => lines.length).toBe(3);
    expect(lines[0]).toContain('kept 0/2 via readability');
    expect(lines[0]).toContain('removed as page chrome: div.post-header matches \\"header\\"');
    expect(lines[1]).toContain('kept 5/5 via raw block (the parse kept none of 5 images)');
    expect(lines[2]).toContain('kept 1/1 via readability'); // swapped still shows; swapped= says so
    expect(lines[2]).toMatch(/swapped=.*"from":"data-src"/);
    expect(lines[2]).toMatch(/notCollected=.*"what":"background-image","at":"div.hero","box":"300x200"/);
  });

  test('a picked picture post whose body is marked no-share or with-share keeps its pictures', async ({ page }) => {
    // The JNews theme sets class="entry-content no-share" on every post body, or "with-share"
    // when its floating share bar is on. Readability's share-widget rule matches either token and
    // drops any such block under 500 characters of text, which every picture post is. The rule
    // runs in both parses, so the image rescue cannot bring it back, and the featured picture
    // kept outside the body keeps the pick off the raw-block fallback: the parse kept 1 of 13.
    const kept = await page.evaluate(() => ['no-share', 'with-share'].map((token) => {
      const prose = '<p>' + 'Real paragraph text that is long enough to score as content in Readability. '.repeat(6) + '</p>';
      const el = document.createElement('div');
      el.className = 'post';
      el.innerHTML = '<h1>A picture post</h1><figure><img src="/pic-700.png?lead" width="700" height="470"></figure>' + prose
        + `<div class="entry-content ${token}"><p>Part one.</p>`
        + Array.from({ length: 12 }, (_, i) => `<img src="/pic-700.png?${token}-${i}" width="700" height="470">`).join('')
        + '</div>' + prose;
      document.body.appendChild(el);
      const a = OBR._extractFromNode(el);
      el.remove();
      return token + ': ' + (a && a.content.match(new RegExp(token + '-\\d+', 'g')) || []).length;
    }));
    expect(kept).toEqual(['no-share: 12', 'with-share: 12']);
  });

  test('_cssPathFor builds a selector that round-trips to the element', async ({ page }) => {
    const r = await page.evaluate(() => {
      const el = document.getElementById('real-article');
      const sel = OBR._cssPathFor(el);
      return { sel, roundTrips: sel ? document.querySelector(sel) === el : false };
    });
    expect(r.sel).toBe('#real-article');
    expect(r.roundTrips).toBe(true);
  });

  test('_cssPathFor prefers a readable class over a brittle nth-of-type path', async ({ page }) => {
    const r = await page.evaluate(() => {
      const wrap = document.createElement('div');
      wrap.innerHTML = '<section><p>a</p><p>b</p></section>'
        + '<div class="reader-body-zone"><p>z</p></div>';
      document.body.appendChild(wrap);
      const el = wrap.querySelector('.reader-body-zone');
      const sel = OBR._cssPathFor(el);
      return { sel, roundTrips: sel ? document.querySelector(sel) === el : false };
    });
    expect(r.sel).toContain('reader-body-zone'); // used the stable class, not :nth-of-type
    expect(r.sel).not.toContain('nth-of-type');
    expect(r.roundTrips).toBe(true);
  });

  test('_cssPathFor uses a lone <article> landmark directly', async ({ page }) => {
    const sel = await page.evaluate(() => {
      const a = document.getElementById('real-article'); // the only <article> on the page
      a.removeAttribute('id'); // force it past the id candidate
      return OBR._cssPathFor(a);
    });
    expect(sel).toBe('article');
  });

  test('scoped extraction strips inline handlers and javascript: URLs (rawFallback is sanitized)', async ({ page }) => {
    const r = await page.evaluate(() => {
      const el = document.createElement('div'); // thin root → Readability bails → rawFallback path
      el.innerHTML = '<p>hi</p><img src="x" onerror="window.__pwned=1">'
        + '<a href="javascript:window.__pwned=1">x</a>';
      document.body.appendChild(el);
      const a = OBR._extractFromNode(el);
      return { content: (a && a.content) || '' };
    });
    expect(r.content).not.toMatch(/onerror/i);     // inline handler stripped
    expect(r.content).not.toMatch(/javascript:/i); // javascript: URL neutralized
  });

  test('an interrupted cleanup yields the empty reader and no raw picked block', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const block = document.createElement('div');
      block.innerHTML = '<p>Article text.</p><form>Excluded text.</form>';
      // Make both extraction paths reach the same mandatory cleanup step.
      Readability.prototype.parse = () => ({ content: block.innerHTML, textContent: block.textContent });
      let interruptions = 0;
      HTMLFormElement.prototype.remove = () => { interruptions++; throw new Error('cleanup interrupted'); };
      await OBR.open();
      const root = document.getElementById('obr-host').shadowRoot;
      Readability.prototype.parse = () => null; // force the raw fallback for the pick
      const picked = OBR._extractFromNode(block);
      return { empty: !!root.querySelector('.obr-empty'), picked, interruptions };
    });
    expect(result.interruptions).toBeGreaterThanOrEqual(2);
    expect(result.empty).toBe(true);
    expect(result.picked).toBeNull();
  });

  test('an interrupted section repair keeps the cleaned article', async ({ page }) => {
    const result = await page.evaluate(() => {
      const append = HTMLDetailsElement.prototype.appendChild;
      let interrupted = false;
      HTMLDetailsElement.prototype.appendChild = function (child) {
        append.call(this, child);
        interrupted = true;
        throw new Error('section repair interrupted after moving its heading');
      };
      const html = OBR._sanitizeContentHTML('<div><summary>Title</summary><p>Article text.</p></div><form>Excluded text.</form>');
      return { html, interrupted };
    });
    expect(result.interrupted).toBe(true);
    expect(result.html).toContain('Title');
    expect(result.html).toContain('Article text.');
    expect(result.html).not.toContain('Excluded text.');
  });

  // Direct unit test of the sanitizer itself — no Readability in the loop (a substantial root
  // gets ACCEPTED and cleaned by Readability, masking what sanitizeContentHTML does), so the
  // full vector matrix is proven against the function in isolation.
  test('_sanitizeContentHTML neutralizes every script vector and strips iframe/form, keeping src-based media', async ({ page }) => {
    const r = await page.evaluate(() => OBR._sanitizeContentHTML(
      '<p>hi</p><img src="x" onerror="boom()">'
      + '<a href="javascript:boom()">a</a>'
      + '<form action="javascript:boom()"><button formaction="javascript:boom()">b</button></form>'
      + '<iframe srcdoc="<script>boom()<\/script>"></iframe>'
      + '<iframe src="https://www.example.com/embed/abc"></iframe>' // cross-origin framing — removed wholesale
      + '<video src="https://cdn.example.com/clip.mp4"></video>'    // a legit src-based media embed must survive
      + '<svg><script>boom()<\/script></svg>'));
    expect(r).not.toMatch(/onerror/i);            // inline handler
    expect(r).not.toMatch(/javascript:/i);        // href + action + formaction
    expect(r).not.toMatch(/srcdoc/i);             // inline-HTML iframe (page-origin) vector
    expect(r).not.toMatch(/<script/i);            // both HTML and SVG <script> removed
    expect(r).not.toMatch(/<iframe/i);            // iframes stripped (cross-origin framing / clickjacking)
    expect(r).not.toMatch(/example\.com\/embed/); // ...including the src, so no framed content survives
    expect(r).not.toMatch(/<form/i);              // forms stripped (phishing surface in the trusted overlay)
    expect(r).toMatch(/cdn\.example\.com\/clip/); // but src-based media embeds are preserved
  });

  test('_sanitizeContentHTML strips javascript: obscured by control/whitespace chars in the scheme', async ({ page }) => {
    // Browsers normalize away leading C0-control/space and embedded TAB/LF/CR before resolving a
    // URL scheme, so these all execute despite a naive /^\s*javascript:/ check. (<iframe> is now
    // removed wholesale; keep one here to prove the scheme normalization ALSO neutralizes it.)
    const r = await page.evaluate(() => OBR._sanitizeContentHTML(
      '<a href="java\tscript:boom()">a</a>'         // embedded TAB
      + '<a href="\u0001javascript:boom()">b</a>'   // leading C0 control
      + '<a href="javascript\r:boom()">c</a>'       // CR before the colon
      + '<iframe src="java\tscript:boom()"></iframe>'));
    expect(r).not.toMatch(/javascript/i); // every obfuscated scheme neutralized
    expect(r).not.toMatch(/boom/i);       // payload removed along with the attribute
  });

  test('_extractFromSelector merges every match of a multi-node selector', async ({ page }) => {
    const r = await page.evaluate(() => {
      const a = OBR._extractFromSelector('#real-article p'); // all three paragraphs
      return { text: a && a.textContent };
    });
    expect(r.text).toContain('REAL-MARKER'); // 1st paragraph
    expect(r.text).toContain('brass key');   // 3rd paragraph → merged, not just the first match
    expect(r.text).not.toContain('DECOY-MARKER');
  });

  test('reads ONLY the selected text when text is selected', async ({ page }) => {
    await page.evaluate(() => {
      const sel = getSelection();
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('real-article'));
      sel.addRange(range);
    });
    await openReader(page);
    const s = await readState(page);
    expect(s.contentText).toContain('REAL-MARKER');
    expect(s.contentText).not.toContain('DECOY-MARKER');
  });

  /** Select on the feed page from the start of `from` to the end of `to` (or to `chars` into it). */
  const selectOnFeed = async (page, from, to, chars) => {
    await gotoFixture(page, '/selection-feed.html');
    await injectReader(page);
    await page.evaluate(([a, b, n]) => {
      const last = (el) => (el.lastChild ? last(el.lastChild) : el);
      const range = document.createRange();
      range.setStart(document.querySelector(a), 0);
      const end = n === undefined ? last(document.querySelector(b)) : document.querySelector(b).firstChild;
      range.setEnd(end, n === undefined ? end.length : n);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }, [from, to, chars]);
  };

  test('a selection keeps everything highlighted, and takes its title from the heading it opens with', async ({ page }) => {
    await selectOnFeed(page, '#card h2', '.date');
    await openReader(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      const icon = c.querySelector('svg').getBoundingClientRect();
      return { title: c.querySelector('.obr-doc-h1').textContent, text: c.textContent, headings: c.querySelectorAll('h1, h2').length, face: c.querySelector('img').getBoundingClientRect().width,
        pictures: Array.from(c.querySelectorAll('img'), (i) => new URL(i.src).pathname), buttons: Array.from(c.querySelectorAll('button')).filter((b) => b.textContent.includes('2122')).length,
        quote: c.querySelector('blockquote').textContent, bold: c.querySelector('strong').textContent, code: c.querySelector('pre code').textContent,
        math: c.querySelectorAll('math').length, drawn: c.querySelectorAll('svg[viewBox="0 0 20 12"]').length, fraction: c.textContent.includes('131/2 feet'), styled: c.querySelectorAll('#first[style], span[style]').length,
        looseDiv: Array.from(c.querySelectorAll('p')).some((p) => p.textContent.startsWith('A panel weighs')), icon: Math.round(icon.width) };
    });
    expect(r.title).toBe('How is a lighthouse lens cleaned?');
    expect(r.headings).toBe(1); // the title, once
    expect(r.pictures).toEqual(['/photo-400.png', '/pic-700.png']);
    for (const kept of ['Mara Voss', 'Keeper, retired', '2122 people agreed', 'The lens comes apart', 'After thirty years', 'Posted on a Tuesday']) expect(r.text).toContain(kept);
    // What the highlight passed over, and what lies outside it.
    expect(r.text).not.toMatch(/HIDDEN-|LABEL-NOSEL|LINE-NUMBER|MATH-TWIN|NAV-TAB|OTHER-CARD|AFTER-SELECTION/);
    expect(r).toMatchObject({ quote: 'Never touch the brass with the same cloth.', bold: 'each panel is washed by hand', code: 'wash()\ndry()',
      face: 38, math: 1, drawn: 1, fraction: true, buttons: 0, styled: 0, looseDiv: true, icon: 14 });
  });

  test('a selection that opens inside the text keeps the page title and stops where it stops', async ({ page }) => {
    await selectOnFeed(page, '#first', '#after', 5);
    await openReader(page);
    const s = await readState(page);
    expect(s.title).toBe('(3 new messages) Home');
    expect(s.contentText).toContain('The lens comes apart');
    expect(s.contentText).toContain('AFTER');
    expect(s.contentText).not.toContain('AFTER-SELECTION');
    expect(s.contentText).not.toContain('Mara Voss');
  });

  test('a selection survives the markup pages hide things with', async ({ page }) => {
    await gotoFixture(page, '/selection-feed.html');
    await injectReader(page);
    // `drag` is where the mouse went down (and up, else the selection runs to the end), each a
    // selector for the element whose first text it was in, and how far into that text.
    const read = (html, { head = '', drag, tab = 'How ferries cross - The Daily Example' } = {}) => page.evaluate(([html, head, drag, tab]) => {
      document.head.innerHTML = '<title>' + tab + '</title><style>.clip { position: absolute; width: 1px; height: 1px; overflow: hidden } .lazyload { display: none }</style>' + head;
      document.body.innerHTML = '<main id="m">' + html + '</main>';
      const range = document.createRange(), m = document.getElementById('m');
      const at = ([where, offset]) => [m.querySelector(where).firstChild, offset];
      range.setStart(...(drag ? at(drag[0]) : [m, 0]));
      range.setEnd(...(drag && drag[1] ? at(drag[1]) : [m, m.childNodes.length]));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const a = globalThis.OBR._extractFromSelection(getSelection()), box = document.createElement('div');
      box.innerHTML = a.content;
      return { title: a.title, byline: a.byline, html: a.content, text: box.textContent.replace(/\s+/g, ' ').trim(),
        cells: Array.from(box.querySelectorAll('td'), (c) => c.textContent), math: box.querySelectorAll('math').length,
        svg: box.querySelectorAll('svg').length, img: box.querySelectorAll('img').length, start: box.querySelector('ol') && box.querySelector('ol').start };
    }, [html, head, drag, tab]);
    const p = '<p>The boat leaves on the hour and the crossing takes twenty minutes in fair weather.</p>';

    // A collapsed section's label stays, whether its text was not highlighted or is nothing the reader shows.
    const section = '<details><summary>Go deeper</summary><p>The tide decides.</p></details>';
    expect((await read(p + section, { drag: [['p', 0], ['summary', 9]] })).text).toMatch(/weather\. ?Go deeper$/);
    expect((await read(p + '<details open><summary>Video clip</summary><iframe src="about:blank"></iframe></details>')).text).toContain('Video clip');
    // A cell with only an icon keeps its place in the row.
    expect((await read('<table><tr><td>Offline</td><td><i aria-hidden="true">x</i></td><td>Yes</td></tr></table>' + p)).cells).toEqual(['Offline', '', 'Yes']);
    // One copy of a formula, whichever half is hidden: KaTeX (its root is drawn with an svg), then a drawn twin.
    const clipped = '<span class="clip"><math><msqrt><mi>x</mi></msqrt></math></span>', svg = '<svg width="9" height="9"><path d="M0 0h9"/></svg>';
    expect(await read(p + `<p>The root is <span>${clipped}<span aria-hidden="true">TWIN${svg}</span></span></p>`)).toMatchObject({ math: 1, svg: 0, text: expect.not.stringContaining('TWIN') });
    expect(await read(p + `<p>The root is <span>${clipped}<span>${svg}</span></span></p>`)).toMatchObject({ math: 0, svg: 1 });
    // Pictures come along from a link hidden from screen readers, and before a lazy loader shows them.
    expect((await read('<a aria-hidden="true" href="/u"><img src="/pic.png"></a><img class="lazyload" data-src="/photo-400.png">' + p)).img).toBe(2);
    // The rest of a numbered list keeps its numbers, and a reading keeps its brackets.
    const steps = '<li>One</li><li>Two</li><li>Three</li><li>Four</li><li>Five</li>', item = (n, offset) => [`li:nth-child(${n})`, offset];
    expect((await read(`<ol>${steps}</ol>` + p, { drag: [item(3, 0)] })).start).toBe(3);
    // The mouse went down in the blank after "Two", which selects nothing of it.
    expect((await read(`<ol>${steps}</ol>` + p, { drag: [item(2, 3)] })).start).toBe(3);
    expect((await read(`<ol start="4">${steps}</ol>` + p, { drag: [item(2, 0)] })).start).toBe(5);
    expect((await read(`<ol reversed>${steps}</ol>` + p, { drag: [item(2, 0)] })).start).toBe(4);
    expect((await read(`<ol>${steps.replace('<li>', '<li value="10">')}</ol>` + p, { drag: [item(3, 0)] })).start).toBe(12);
    // Of a chart's labels, only the ones selected.
    expect((await read(p + '<svg width="300" height="90"><text id="a" y="20">Alpha</text><text id="b" y="40">Bravo station</text><text y="60">Charlie</text></svg>', { drag: [['#a', 0], ['#b', 5]] })).text).toBe('AlphaBravo');
    expect((await read('<p><ruby>灯台<rp>(</rp><rt>とうだい</rt><rp>)</rp></ruby></p>' + p)).text).toContain('灯台(とうだい)');

    // Titles: the page's own, with its author, when no heading opens the selection...
    expect(await read(p, { head: '<meta property="og:title" content="How ferries cross"><meta name="author" content="Ann Writer">' })).toMatchObject({ title: 'How ferries cross', byline: 'Ann Writer' });
    // ...else the heading as it reads, not its permalink, nor one only a screen reader gets.
    expect((await read('<h2>Fares <a href="#f">#</a></h2>' + p)).title).toBe('Fares');
    expect((await read('<h2>The light at the end<br>of the pier</h2>' + p)).title).toBe('The light at the end of the pier');
    expect((await read('<h1>The light at the end<br>of the pier</h1>' + p, { tab: 'Home' })).title).toBe('The light at the end of the pier');
    for (const unseen of ['<h2 class="clip">Feed post number 3</h2>', '<div class="clip"><h2>Feed post number 3</h2></div>', '<h2><span class="clip">Feed post number 3</span></h2>']) {
      expect((await read(unseen + '<h3>Fog on the bay</h3>' + p)).title).toBe('Fog on the bay');
    }
    // The site's name in a banner does not outrank the article's own heading.
    const banner = '<h1>The Daily Example</h1><h1>How ferries cross</h1>' + p;
    expect((await read(banner, { head: '<meta property="og:title" content="How ferries cross">' })).title).toBe('How ferries cross');
    expect((await read(banner)).title).toContain('How ferries cross');
  });

  test('nothing highlighted is lost, on any page in the fixtures', async ({ page }) => {
    test.setTimeout(180000);
    await page.route((url) => url.hostname !== 'localhost', (route) => route.abort()); // one fixture names a host that is not there
    const lost = [];
    let drags = 0;
    for (const file of fs.readdirSync(new URL('fixtures/', import.meta.url)).filter((f) => f.endsWith('.html'))) {
      await page.goto('/' + file); // the shims are in since beforeEach
      await injectReader(page);
      const found = await page.evaluate(() => {
        const squash = (s) => s.normalize('NFKC').replace(/[\s\p{Cc}\u00ad\u200b]+/gu, '').toLowerCase(); // a stylesheet's capitals are not in the text
        // What is left out on purpose: the site's menus, icon names, the link signs beside a heading, and
        // the formula for screen readers beside its drawing.
        const leftOut = document.createElement('style');
        leftOut.textContent = 'nav, [role="navigation"], [aria-hidden="true"], .mw-editsection, .headerlink, .drawn > .clip { display: none !important }';
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), texts = [];
        while (walk.nextNode()) if (walk.currentNode.data.trim() && walk.currentNode.parentElement.checkVisibility()) texts.push(walk.currentNode);
        const at = (share) => texts[Math.floor((texts.length - 1) * share)];
        const sel = getSelection(), out = [];
        let drags = 0;
        if (!texts.length) return { drags, out }; // pictures alone
        // The whole page, then drags from the middle of one piece of text to the middle of another.
        for (const [from, to] of [[0, 1], [0.1, 0.6], [0.35, 0.9], [0.5, 0.55]]) {
          const range = document.createRange(), whole = to === 1 || at(from) === at(to);
          range.setStart(at(from), whole ? 0 : at(from).length >> 1);
          range.setEnd(at(to), whole ? at(to).length : at(to).length >> 1);
          sel.removeAllRanges();
          sel.addRange(range);
          document.head.append(leftOut);
          const lines = sel.toString().split(/[\n\t]+/).map(squash).filter(Boolean); // Chrome's own reading of what is highlighted
          leftOut.remove();
          if (!lines.length) continue;
          const a = globalThis.OBR._extractFromSelection(sel);
          const body = new DOMParser().parseFromString(a ? a.content : '', 'text/html').body;
          const words = body.cloneNode(true);
          words.querySelectorAll('img, svg').forEach((el) => el.remove()); // a missing picture leaves its words mid-line
          const zip = globalThis.OBR._buildZip;
          globalThis.OBR._buildZip = (files) => files; // the book's files, not packed
          const book = globalThis.OBR._buildEpub({ title: a ? a.title : '', url: location.href, body: words, pictures: new Map(), missing: '' });
          globalThis.OBR._buildZip = zip;
          const chapter = new DOMParser().parseFromString(new TextDecoder().decode(book.find((f) => f.name === 'OEBPS/article.xhtml').bytes), 'application/xhtml+xml');
          for (const [where, text] of [['reader', (a ? a.title : '') + body.textContent], ['book', chapter.documentElement.textContent]]) {
            const got = squash(text);
            let last = 0;
            for (const line of lines) {
              const i = got.indexOf(line, last);
              if (i < 0) out.push(`${where} ${from}-${to}: ${line.slice(0, 60)}`);
              else last = i + line.length;
            }
          }
          drags++;
        }
        return { drags, out };
      });
      drags += found.drags;
      lost.push(...found.out.map((line) => file + ' ' + line));
    }
    expect(drags).toBeGreaterThan(200); // the sweep did run
    expect(lost).toEqual([]);
  });

  test('a selection on a page that is aria-hidden behind a dialog still opens', async ({ page }) => {
    await selectOnFeed(page, '#card h2', '.date');
    await page.evaluate(() => {
      document.querySelectorAll('.card').forEach((c) => c.setAttribute('aria-hidden', 'true'));
      const range = getSelection().getRangeAt(0);
      range.setStart(document.body, 0);
    });
    await openReader(page);
    expect((await readState(page)).contentText).toContain('After thirty years');
  });

  test('part of one paragraph is still a paragraph', async ({ page }) => {
    await selectOnFeed(page, '#first', '#first span', 20);
    await openReader(page);
    const p = await page.evaluate(() => Array.from(document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content p'), (e) => e.textContent.trim()));
    expect(p).toEqual(['The lens comes apart in panels, and each panel is washed']);
  });

  test('ignores the selection when readSelection is off (reads the whole page)', async ({ page }) => {
    await page.evaluate(() => OBR.saveSettings({ readSelection: false }));
    await page.evaluate(() => {
      const sel = getSelection();
      sel.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(document.getElementById('real-article'));
      sel.addRange(range);
    });
    await openReader(page);
    const s = await readState(page);
    expect(s.contentText).toContain('DECOY-MARKER'); // selection ignored → whole-page result
  });

  test('the ⌖ Pick button enters picker mode and reads the clicked block', async ({ page }) => {
    await openReader(page);
    await clickReaderAction(page, 'pick');

    // Picker host is up and the reader is hidden so the page shows through.
    const picking = await page.evaluate(() => ({
      pickHostShown: !!document.getElementById('obr-pick-host')
        && getComputedStyle(document.getElementById('obr-pick-host')).display !== 'none',
      readerHidden: getComputedStyle(document.getElementById('obr-host')).display === 'none',
    }));
    expect(picking.pickHostShown).toBe(true);
    expect(picking.readerHidden).toBe(true);

    const p = await realParaPoint(page);
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y);

    await expect.poll(() => readState(page).then((s) => s.contentText)).toContain('REAL-MARKER');
    const s = await readState(page);
    expect(s.contentText).not.toContain('DECOY-MARKER');
    expect(s.hostDisplay).not.toBe('none'); // reader restored after the pick
  });

  test('Escape cancels the picker and leaves the original content untouched', async ({ page }) => {
    await openReader(page);
    await clickReaderAction(page, 'pick');
    await page.keyboard.press('Escape');
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.getElementById('obr-host')).display))
      .not.toBe('none'); // reader restored
    const s = await readState(page);
    expect(s.contentText).toContain('DECOY-MARKER'); // unchanged — cancel re-extracts nothing
    const pickGone = await page.evaluate(() =>
      getComputedStyle(document.getElementById('obr-pick-host')).display === 'none');
    expect(pickGone).toBe(true);
  });

  test('saves a pick per site, auto-applies it on reopen, then clears it', async ({ page }) => {
    await openReader(page);
    await clickReaderAction(page, 'pick');
    const p = await realParaPoint(page);
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => readState(page).then((s) => s.contentText)).toContain('REAL-MARKER');
    expect((await readStatus(page)).acts).toEqual(['save', 'start']); // save it, or pick again

    // Save for this site → persisted to chrome.storage.sync under obr_picks.
    await clickStatusAction(page, 'save');
    await expect
      .poll(() => page.evaluate(() => new Promise((res) =>
        chrome.storage.sync.get('obr_picks', (d) => res(Object.keys(d.obr_picks || {}).length)))))
      .toBeGreaterThan(0);

    // Reopen with no selection → the saved pick auto-applies (reads REAL, not DECOY).
    await page.evaluate(() => OBR.close());
    await openReader(page);
    let s = await readState(page);
    expect(s.contentText).toContain('REAL-MARKER');
    expect(s.contentText).not.toContain('DECOY-MARKER');
    // Every escape from a saved pick is one click away, Pick again included.
    expect((await readStatus(page)).acts).toEqual(['fullpage', 'start', 'clear']);
    // Pick again really starts the picker; Esc backs out to the saved pick, still on offer.
    await clickStatusAction(page, 'start');
    await expect(page.locator('#obr-pick-host .obr-pickbar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() =>
      getComputedStyle(document.getElementById('obr-host')).display !== 'none')).toBe(true);
    expect((await readStatus(page)).acts).toEqual(['fullpage', 'start', 'clear']);

    // Clear the pick → falls back to the whole page (the decoy) again.
    await clickStatusAction(page, 'clear');
    await expect.poll(() => readState(page).then((x) => x.contentText)).toContain('DECOY-MARKER');
  });
});

/* ----------------------------------- picking an image-rich block (photo-essay pages).
 * The regression lives at the WIRING, not the parser: on a figure+figcaption photo essay
 * (photo-essay.html, distilled from a real forbes.ru gallery — issue #1) Readability
 * SUCCEEDS with a caption-only, image-free parse, and extractFromNode used to trust any
 * non-empty success — so the ⌖ Pick button returned the same broken result no matter what
 * the user pointed at. rawFallback's contract ("you see exactly what you picked") has to
 * win over a parse that dropped every image in the picked block. */
test.describe('picking an image-rich block', () => {
  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'photo-essay.html');
    await injectReader(page);
  });

  // Shadow-DOM view of what the reader actually rendered.
  const rendered = (page) => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    return {
      imgs: pages ? pages.querySelectorAll('img').length : 0,
      text: pages ? pages.textContent.replace(/\s+/g, ' ') : '',
    };
  });

  // The real picker flow: ⌖, then click the gallery section's top padding (the padding
  // makes elementFromPoint yield the SECTION itself, not one of its figures).
  const pickGallerySection = async (page) => {
    await clickReaderAction(page, 'pick');
    const pt = await page.evaluate(() => {
      const r = document.getElementById('photo-gallery').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 12) };
    });
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.click(pt.x, pt.y);
  };

  test('⌖ Pick on the gallery section renders its figures, not a caption-only parse', async ({ page }) => {
    await openReader(page);

    // Precondition landmark, not a wish: the whole-page parse must reproduce the bug —
    // caption text extracted, zero images — or this test no longer exercises the defect
    // path and the fixture needs rebuilding (see photo-essay.html's header comment).
    const before = await rendered(page);
    expect(before.imgs).toBe(0);
    expect(before.text).toContain('GCAP-DENSE');

    await pickGallerySection(page);

    // The picked block holds 6 figures; the reader must show them all, captions included.
    await expect.poll(() => rendered(page).then((r) => r.imgs)).toBe(6);
    const after = await rendered(page);
    expect(after.text).toContain('GCAP-1');
    expect(after.text).toContain('GCAP-6');
  });

  test('⤓ Markdown from a picked block carries absolute URLs (rawFallback absolutizes)', async ({ page }) => {
    // The raw fallback copies the live DOM's attribute TEXT, which is page-relative. That
    // resolves inside the reader, so only content that LEAVES the page shows the defect — the
    // assertion therefore runs on the exported file, through the real pick + button wiring.
    await page.evaluate(() => {
      const p = document.createElement('p');
      p.innerHTML = 'See <a href="notes/keeper.html">the notes</a> and <a href="#lamp">the lamp</a>.';
      document.getElementById('photo-gallery').appendChild(p);
    });
    await openReader(page);
    await pickGallerySection(page);
    // Landmark: six figures means the raw fallback built this content, not Readability.
    await expect.poll(() => rendered(page).then((r) => r.imgs)).toBe(6);

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      clickReaderAction(page, 'markdown'),
    ]);
    const md = fs.readFileSync(await dl.path(), 'utf8');
    const origin = new URL(page.url()).origin;
    expect(md).toContain(`](${origin}/pic.png?f=1)`);
    expect(md).toContain(`[the notes](${origin}/notes/keeper.html)`);
    expect(md).toContain('[the lamp](#lamp)');                      // in-page anchors stay relative
    expect(md).not.toMatch(/\]\(pic\.png/);
  });

  test('the fallback fires for a LAZY-placeholder gallery too (guard counts the hydrated block)', async ({ page }) => {
    // The shape a JS-lazy gallery has before its own script runs: every img holds a
    // placeholder src and the real URL sits in data-src. The guard must count the
    // HYDRATED block — a live-src count is zero here and would skip the fallback on
    // exactly the page class the fix exists for.
    await page.evaluate(() => {
      document.querySelectorAll('#photo-gallery img').forEach((img) => {
        img.setAttribute('data-src', img.getAttribute('src'));
        img.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
      });
    });
    await openReader(page);
    await pickGallerySection(page);
    await expect.poll(() => rendered(page).then((r) => r.imgs)).toBe(6);
    const after = await rendered(page);
    expect(after.text).toContain('GCAP-1');
  });

  // NOTE: this asserts the happy route only — for a 0-image pick, the Readability parse
  // and rawFallback render the SAME text, so these assertions cannot tell the branches
  // apart. It's a smoke test that a plain text pick renders what was picked, not proof
  // of which path served it.
  test('a text-only pick renders the picked prose, nothing dragged in', async ({ page }) => {
    await openReader(page);
    await clickReaderAction(page, 'pick');
    // Pick the decoy aside: plenty of text, no images — the parse path, not rawFallback.
    // It sits below the six figures, so bring it into the viewport first (picker mode
    // unlocks page scroll for exactly this reason).
    const pt = await page.evaluate(() => {
      const el = document.querySelector('#essay-decoy p');
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.click(pt.x, pt.y);
    await expect.poll(() => rendered(page).then((r) => r.text)).toContain('GDECOY-MARKER');
    const s = await rendered(page);
    expect(s.imgs).toBe(0); // nothing to rescue; no figures dragged in from elsewhere
  });
});

test('vendored Readability exposes disableConditionalCleaning as a public option (image-rescue no longer mutates private _flags)', async ({ page }) => {
  // Finding #4 fix: the image-dominant re-parse switched from clearing the private
  // _flags field in reader.js to this constructor option on the vendored lib. Verify
  // the option toggles exactly the conditional-cleaning flag and leaves the others
  // intact. (Reading _flagIsActive here is test-only introspection of the vendored
  // library; the point of the fix is that APPLICATION code no longer does this. The
  // end-to-end behavior is guarded by the "image-dominant forum post" test above.)
  const r = await page.evaluate(() => {
    const doc = () => new DOMParser().parseFromString(
      '<!DOCTYPE html><html><body><p>x</p></body></html>', 'text/html');
    const def = new Readability(doc());
    const off = new Readability(doc(), { disableConditionalCleaning: true });
    return {
      defaultConditional: def._flagIsActive(def.FLAG_CLEAN_CONDITIONALLY),
      disabledConditional: off._flagIsActive(off.FLAG_CLEAN_CONDITIONALLY),
      defaultStrip: def._flagIsActive(def.FLAG_STRIP_UNLIKELYS),
      disabledStrip: off._flagIsActive(off.FLAG_STRIP_UNLIKELYS),
      defaultWeight: def._flagIsActive(def.FLAG_WEIGHT_CLASSES),
      disabledWeight: off._flagIsActive(off.FLAG_WEIGHT_CLASSES),
    };
  });
  // Default: conditional cleaning ON; with the option: OFF.
  expect(r.defaultConditional).toBe(true);
  expect(r.disabledConditional).toBe(false);
  // The option must touch ONLY conditional cleaning; the other two flags stay on.
  expect(r.defaultStrip).toBe(true);
  expect(r.disabledStrip).toBe(true);
  expect(r.defaultWeight).toBe(true);
  expect(r.disabledWeight).toBe(true);
});

test('an auto-open closed without a page turn saves no reading position', async ({ page }) => {
  // A Reader rule auto-opens list pages too; each one that wrote a position would push a real
  // one out of the capped store. Turning a page is what makes it reading.
  const positions = () => page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    'obr_positions', (d) => res(Object.keys(d.obr_positions || {}).length))));
  const openAuto = async () => {
    await page.evaluate(() => OBR.open({ trigger: 'auto' }));
    expect(await page.evaluate(() => OBR._diagReader().active)).toBe(true);
    // A reopen's indicator still holds the last session's text until layout runs.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
  };
  await page.evaluate(() => new Promise((res) => chrome.storage.local.set({ obr_positions: {} }, res)));

  await openAuto();
  await page.waitForTimeout(1200); // past the 400ms persist debounce, and over 1s of reading time
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(300);
  expect(await positions()).toBe(0);

  // A dismissal suppresses this route. A page turn on the next route does record.
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  expect((await readState(page)).hostDisplay).toBe('none');
  await page.evaluate(() => history.pushState(null, '', '?chapter=2'));
  await openAuto();
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => OBR._diagReader().spread)).toBe(1);
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  expect(await positions()).toBe(1);
});

test('an auto-open that turns into reading keeps the time spent before its first page turn', async ({ page }) => {
  // Hiding the tab flushes reading time; while the open is still untouched that time is held,
  // not dropped, and goes out with the first flush after a page turn.
  const storedMs = () => page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    'obr_positions', (d) => { const v = Object.values(d.obr_positions || {}); res(v.length ? v[0].ms || 0 : 0); })));
  const visibility = (state) => page.evaluate((st) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => st });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await page.evaluate(() => new Promise((res) => chrome.storage.local.set({ obr_positions: {} }, res)));

  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
  await page.waitForTimeout(1500);
  await visibility('hidden');
  await visibility('visible');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(600);
  expect(await storedMs()).toBeGreaterThanOrEqual(1400);
});

test('incognito leaves no reading trace on disk, but deliberate preferences still persist', async ({ page }) => {
  // The manifest declares no `incognito` key, so Chrome's default "spanning" mode gives normal
  // and incognito windows ONE worker and ONE chrome.storage. A content script can't tell which
  // kind of tab it's in, so the SW sets OBR._incognito from tab.incognito. Without that, reading
  // in incognito wrote obr_positions (which carries origin+pathname — browsing history),
  // obr_lifetime and obr_usage into storage.local, which OUTLIVES the incognito session.
  // Passive records must be suppressed; a preference the user deliberately changed must not be.
  // obr_engage is included deliberately: it is SYNC storage AND a permanent kill-switch — one
  // recorded colophon impression retires the engagement chip forever on every device — so an
  // incognito leak there is the worst of the set. An earlier version of this test omitted it and
  // passed while that hole was wide open.
  const read = () => page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    ['obr_positions', 'obr_lifetime', 'obr_usage'],
    (d) => chrome.storage.sync.get('obr_engage', (s) => res({
      positions: Object.keys(d.obr_positions || {}).length,
      lifetime: Object.keys(d.obr_lifetime || {}).length,
      usage: Object.keys(d.obr_usage || {}).length,
      engage: Object.keys(s.obr_engage || {}).length,
    })))));

  await page.evaluate(() => { OBR._incognito = true; });
  await openReader(page);
  await page.keyboard.press('End');   // finishing is what bumps lifetime + marks the position
  await page.evaluate(() => OBR.close());
  await page.waitForTimeout(300);     // past the persist debounce
  expect(await read()).toEqual({ positions: 0, lifetime: 0, usage: 0, engage: 0 });

  // A deliberate settings write is the user's own choice — it must still stick.
  await page.evaluate(() => OBR.saveSettings({ theme: 'dark' }));
  await expect.poll(() => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res((d.obr_settings || {}).theme))))).toBe('dark');
  await page.evaluate(() => OBR.saveSettings({ theme: 'paper' })); // restore for later tests

  // Control: with the flag off, the same journey DOES record — proving the test can fail.
  await page.evaluate(() => { OBR._incognito = false; });
  await openReader(page);
  await page.keyboard.press('End');
  await page.evaluate(() => OBR.close());
  await expect.poll(() => read().then((r) => r.positions)).toBeGreaterThan(0);
});

test('rapid re-triggers start ONE open instead of cancelling each other', async ({ page }) => {
  // Regression: `active` is only set at the END of the open path, after ~5 awaits (settings,
  // saved pick, position/engage/lifetime), so `if (active) return` guarded nothing during that
  // window. Every trigger inside it started a RIVAL open, and since each open does ++openGen the
  // newcomer cancelled the in-flight one — so mashing the shortcut because nothing had appeared
  // yet cancelled each attempt in turn. A real-world debug trace showed 4x "start" against a
  // single completed run. Probing via the debug-timing console output keeps this on OBSERVABLE
  // behaviour rather than the internal `opening` flag.
  const starts = [];
  page.on('console', (m) => { if (m.text().includes('[OBR reader] start')) starts.push(m.text()); });
  await page.evaluate(() => OBR.debugTiming(true));
  await page.evaluate(() => { for (let i = 0; i < 5; i++) OBR.toggle(); });
  await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
  expect(starts.length).toBe(1);                  // 5 before the guard, 1 after
  expect(await readState(page).then((s) => s.hostDisplay)).not.toBe('none'); // and it really opened
  await page.evaluate(() => OBR.debugTiming(false));
});

/* --------------------------------------------- tall-figure shrink-to-slack (fitTallFigures) */

// Count the blank TAILS the pass exists to remove: non-final columns whose content stops well
// short of the column bottom. This is the quantity the fix actually moves, measured off the real
// rendered geometry — deliberately NOT the pass's internals (no assertions on inline max-height
// or on which figure got picked), so a future rewrite achieving the same result still passes.
function blankTails(page) {
  return page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const pages = sr.querySelector('.obr-pages');
    const content = sr.querySelector('.obr-content');
    const cs = getComputedStyle(pages);
    const colW = parseFloat(cs.columnWidth), gap = parseFloat(cs.columnGap), colH = parseFloat(cs.height);
    const pr = pages.getBoundingClientRect();
    const colOf = (x) => Math.round((x - pr.left) / (colW + gap));
    const cols = Math.max(1, Math.round((pages.scrollWidth + gap) / (colW + gap)));
    const ends = new Array(cols).fill(0);
    for (const n of content.querySelectorAll('p, h1, figure, figcaption')) {
      for (const r of n.getClientRects()) {
        if (r.width <= 0.5 || r.height <= 0.5) continue;
        const c = colOf(r.left);
        if (c < 0 || c >= cols) continue;
        ends[c] = Math.max(ends[c], r.bottom - pr.top);
      }
    }
    const slacks = ends.slice(0, Math.max(0, cols - 1)).map((e) => Math.max(0, colH - e));
    return { cols, bigBlanks: slacks.filter((s) => s > colH * 0.30).length };
  });
}

/* openReader() resolves at the FIRST layout, but the reader keeps re-paginating through its
 * late-media settle window (scheduleMediaRelayout's 80ms debounce, re-armed per decoded image,
 * plus document.fonts.ready). Sampling once therefore sometimes read the PRE-settle geometry and
 * reported the un-fitted column count — a flake, not a regression (observed once in a full-file
 * run; the same test passed 3/3 in isolation). Read until two consecutive samples agree so the
 * assertion sees the settled layout. */
async function settledBlankTails(page) {
  let prev = await blankTails(page);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    const cur = await blankTails(page);
    if (cur.cols === prev.cols && cur.bigBlanks === prev.bigBlanks) return cur;
    prev = cur;
  }
  return prev;
}

test.describe('tall-figure shrink-to-slack', () => {
  test('fits bumped figures into the slack they stranded, cutting blank pages', async ({ page }) => {
    await gotoTallFigures(page);
    await injectReader(page);

    // A/B on ONE fixture via the OBR._fitPass seam: without the pass, the CSS cap alone leaves
    // each tall figure bumped with a large blank tail behind it; with it, those figures shrink
    // into the slack. Comparing the two runs (rather than asserting fixed pixel counts) keeps
    // this robust to font/metric drift while still proving the pass is what causes the win.
    await page.evaluate(() => { OBR._fitPass = false; });
    await openReader(page);
    const off = await settledBlankTails(page);
    await page.evaluate(() => OBR.close());

    await page.evaluate(() => { OBR._fitPass = true; });
    await openReader(page);
    const on = await settledBlankTails(page);

    expect(off.bigBlanks).toBeGreaterThan(0);        // the fixture really does strand blanks
    expect(on.bigBlanks).toBeLessThan(off.bigBlanks); // ...and the pass removes some of them
    expect(on.cols).toBeLessThanOrEqual(off.cols);    // never costs pages
  });

  test('is idempotent across relayouts and never strands an unfitted shrink', async ({ page }) => {
    await gotoTallFigures(page);
    await injectReader(page);
    await openReader(page);
    const first = await settledBlankTails(page); // same pre-settle race as the A/B test above
    // Re-run layout twice (the late-image settle window does exactly this). The pass clears its
    // own overrides first, so repeated layouts must converge to the same geometry rather than
    // ratcheting images smaller each time.
    for (let i = 0; i < 2; i++) {
      await page.setViewportSize({ width: 1281, height: 800 });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(300);
    }
    const again = await blankTails(page);
    expect(again.cols).toBe(first.cols);
    expect(again.bigBlanks).toBe(first.bigBlanks);
    // Every surviving override must have actually moved its figure up a column (verify-or-revert),
    // so no image is ever left shrunken for nothing.
    const stranded = await page.evaluate(() => {
      const sr = document.getElementById('obr-host').shadowRoot;
      const pages = sr.querySelector('.obr-pages');
      const cs = getComputedStyle(pages);
      const colW = parseFloat(cs.columnWidth), gap = parseFloat(cs.columnGap);
      const pr = pages.getBoundingClientRect();
      const colOf = (x) => Math.round((x - pr.left) / (colW + gap));
      let bad = 0;
      for (const el of sr.querySelectorAll('.obr-content [data-obr-fit]')) {
        const block = el.closest('figure') || el;
        // A fitted figure shares a column with preceding text, so it must NOT sit at a column top.
        if (block.getBoundingClientRect().top - pr.top < 4 && colOf(block.getBoundingClientRect().left) > 0) bad++;
      }
      return bad;
    });
    expect(stranded).toBe(0);
  });
});

/* ---------------------------------------------------------------- plate pages
 * A picture in a RUN of pictures owns its page, and it does so BY CONSTRUCTION: reader.js
 * marks it and the stylesheet gives it a height of exactly one column, so an unbreakable box
 * that tall cannot share a column with anything. These tests therefore assert the OUTCOME a
 * reader sees - how much of the page the picture PAINTS, and what else is on that page -
 * never the class or the mechanism, so the next implementation of the same promise still
 * passes. The fixtures look near-identical on purpose: each is one DOM shape that a measuring
 * implementation of this rule got wrong (docs/reader.md lists what each one broke), so none
 * of them is redundant with the others. */
test.describe('plate pages', () => {
  test.use({ viewport: { width: 1980, height: 740 } });

  // One entry per picture shape a real article produces. All four must behave identically.
  const SHAPES = [
    { file: 'figure-run.html', what: 'a scanned book: <figure> + <figcaption>, back to back' },
    { file: 'p-wrapped-plates.html', what: 'each picture in its own wordless <p>' },
    { file: 'contagious-plates.html', what: 'a wrapper carrying a trailing line box too' },
    { file: 'gallery-in-one-p.html', what: 'the whole gallery inside ONE wordless <p>' },
  ];

  async function pages(page, file) {
    await gotoFixture(page, file);
    await injectReader(page);
    await openReader(page);
    return settle(page);
  }

  test('drawings set straight into the article as svg elements are a run too; a lone one or one beside an icon is not', async ({ page }) => {
    await gotoArticle(page);
    await page.evaluate(() => {
      const draw = (id, w, h) => `<svg id="${id}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#7aa"/></svg>`;
      const ps = document.querySelectorAll('article p');
      ps[0].insertAdjacentHTML('afterend', draw('run-a', 700, 640) + draw('run-b', 700, 640));
      ps[2].insertAdjacentHTML('afterend', draw('lone', 700, 640));
      ps[4].insertAdjacentHTML('afterend', draw('icon', 24, 24) + draw('by-icon', 700, 640));
    });
    await injectReader(page);
    await openReader(page);
    const plates = () => page.evaluate(() => Object.fromEntries([...document.getElementById('obr-host').shadowRoot
      .querySelectorAll('.obr-content svg')].map((s) => [s.id, s.classList.contains('obr-plate')])));
    await expect.poll(plates).toEqual({ 'run-a': true, 'run-b': true, lone: false, icon: false, 'by-icon': false });
  });

  /* Measures the OPEN reader without touching the document. Split out from pages() because a
   * convergence check has to measure the same live page it just resized - re-navigating would
   * throw away the relayouts under test and compare two cold loads, which any amount of
   * ratcheting would pass. */
  async function settle(page) {
    const read = () => page.evaluate(() => {
      const sr = document.getElementById('obr-host').shadowRoot;
      const P = sr.querySelector('.obr-pages'), cs = getComputedStyle(P);
      const colW = parseFloat(cs.columnWidth), gap = parseFloat(cs.columnGap);
      const colH = parseFloat(cs.height), pr = P.getBoundingClientRect();
      const colOf = (x) => Math.round((x - pr.left) / (colW + gap));
      const cols = Math.max(1, Math.round((P.scrollWidth + gap) / (colW + gap)));
      const perCol = new Array(cols).fill(0);
      const shots = [];
      for (const i of sr.querySelectorAll('.obr-content img')) {
        const r = i.getBoundingClientRect();
        if (r.width < 1) continue;
        const c = colOf(r.left);
        perCol[c] = (perCol[c] || 0) + 1;
        // PAINT, not the element box: a box measurement reports a full page for a picture the
        // reader sees as a letterboxed sliver, and that is what hid this bug twice.
        // The natural-size term is applied ONLY under scale-down, because it is the fit that
        // applies it. Clamping unconditionally would bake the property under test into the
        // measurement -- switching the stylesheet back to contain then reads as unchanged,
        // while the reader sees a blown-up picture. (It did; this comment is that mutation.)
        const ratio = i.naturalWidth && i.naturalHeight ? i.naturalHeight / i.naturalWidth : 0;
        const fit = getComputedStyle(i).objectFit;
        const shown = ratio ? Math.min(r.height, r.width * ratio) : r.height;
        const paint = ratio && (fit === 'scale-down' || fit === 'none')
          ? Math.min(shown, i.naturalHeight) : shown;
        shots.push({ col: c, alt: i.alt, w: Math.round(r.width), h: Math.round(r.height),
                     natH: i.naturalHeight, over: Math.round(r.bottom - pr.bottom),
                     paint: Math.round(paint), frac: +(paint / colH).toFixed(2) });
      }
      // Prose that lands on the same page as a picture, counted per column. A figcaption is
      // words on the page, so it counts: that is how "the caption rides along" is measured.
      const prose = new Array(cols).fill(0);
      for (const n of sr.querySelectorAll('.obr-content p, .obr-content h1, .obr-content li,'
        + ' .obr-content figcaption')) {
        if (!n.textContent.trim()) continue;
        for (const r of n.getClientRects()) {
          if (r.width < 1 || r.height < 1) continue;
          const c = colOf(r.left);
          if (prose[c] != null) prose[c]++;
        }
      }
      return { cols, shots, perCol, prose };
    });
    // THREE consecutive identical reads, not two. The reader re-lays-out asynchronously, so
    // right after a viewport change there is a window where the geometry has not been
    // recomputed yet -- measured directly: 60ms after a resize to 1600 the column height still
    // read 688 while innerHeight already read 1600. Two matching reads can therefore lock onto
    // a transient plateau inside that window, which is how this produced a stable-looking but
    // wrong 0.78 on a loaded CI runner while passing every time on a fast machine.
    let r = await read();
    let same = 0;
    for (let i = 0; i < 40 && same < 2; i++) {
      await page.waitForTimeout(100);
      const cur = await read();
      same = JSON.stringify(cur) === JSON.stringify(r) ? same + 1 : 0;
      r = cur;
    }
    return r;
  }

  /** Wait until the reader has actually REACTED to a viewport change, rather than trusting a
   *  fixed sleep. --obr-colh is set by layout(), so it changing is the reader's own signal that
   *  the new geometry is in force; polling for that turns a race into a wait. */
  async function relayout(page, size) {
    const before = await page.evaluate(() => getComputedStyle(
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages'))
      .getPropertyValue('--obr-colh').trim());
    await page.setViewportSize(size);
    await page.waitForFunction((prev) => getComputedStyle(
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-pages'))
      .getPropertyValue('--obr-colh').trim() !== prev, before, { timeout: 15000 });
  }

  for (const shape of SHAPES) {
    test(`fills every page of a run - ${shape.what}`, async ({ page }) => {
      const r = await pages(page, shape.file);
      expect(r.shots.length).toBeGreaterThan(4);            // the fixture is really a run
      // EVERY picture, not most of them: the failure this replaces was always partial - some
      // pages filled and others left at the 0.72 global cap, in whatever pattern that
      // article's DOM happened to produce (every other page, or everything after the 20th).
      // So the assertion is on the WORST page, named, rather than on an average.
      const worst = r.shots.reduce((a, b) => (b.frac < a.frac ? b : a));
      expect({ alt: worst.alt, filled: worst.frac > 0.9 }).toEqual({ alt: worst.alt, filled: true });
      // ...and NOT past the page either. Without an upper bound "fills the page" is satisfied
      // by a picture 1.85x the page height, cropped top and bottom - which is exactly what a
      // nested <img> did while this assertion stayed green.
      const tallest = r.shots.reduce((a, b) => (b.over > a.over ? b : a));
      expect({ alt: tallest.alt, insidePage: tallest.over <= 2 })
        .toEqual({ alt: tallest.alt, insidePage: true });
      // ...and one picture per page, which is what "owns its page" means.
      expect(Math.max(...r.perCol)).toBe(1);
    });
  }

  test('a run still plates when the width/height attributes are not pixel sizes', async ({ page }) => {
    // Every other fixture here writes honest integers into width/height because I authored
    // them. A real CMS writes width="100%", or leaves a lazy placeholder's width="1" behind
    // after swapping the real image in - and the furniture floor reads those attributes. The
    // whole run then reads as decoration and NOTHING plates, which no fixture of mine could
    // see. All nine pictures are the same 420x880 file; only the attributes differ.
    const r = await pages(page, 'real-world-attrs.html');
    expect(r.shots.length).toBe(9);
    const worst = r.shots.reduce((a, b) => (b.frac < a.frac ? b : a));
    expect({ alt: worst.alt, filled: worst.frac > 0.9 }).toEqual({ alt: worst.alt, filled: true });
    // Named per band, so a failure says which attribute shape broke rather than just "worst".
    const dead = r.shots.filter((s) => s.frac <= 0.9).map((s) => s.alt);
    expect(dead).toEqual([]);
    expect(Math.max(...r.perCol)).toBe(1);
  });

  test('a caption rides on its picture\'s page', async ({ page }) => {
    // A plate that seized the page and left its caption behind on the next one would satisfy
    // every fill assertion above and be useless to read, so this is its own check: every
    // column holding a picture also holds words.
    const r = await pages(page, 'figure-run.html');
    expect(r.shots.length).toBeGreaterThan(20);
    const captionless = r.shots.filter((s) => !r.prose[s.col]).map((s) => s.alt);
    expect(captionless).toEqual([]);
  });

  test('illustrations separated by prose are NOT plated', async ({ page }) => {
    // The other half of the promise, and the reason plates are restricted to RUNS: a picture
    // with prose on either side of it must not seize a page, so the paragraph that explains it
    // can stay alongside. tall-figures.html puts a paragraph between every figure, so nothing
    // in it qualifies - and the shrink pass, which serves exactly those shared pages, keeps
    // working on it (its own tests above run on the same fixture).
    const r = await pages(page, 'tall-figures.html');
    expect(r.shots.length).toBeGreaterThan(3);
    // A plate covers its whole page; the global cap leaves these at ~0.72 or less.
    expect(Math.max(...r.shots.map((s) => s.frac))).toBeLessThan(0.85);
    // And the page each one sits on still carries the prose it belongs to - which is the
    // POINT of not plating, and the part a size assertion alone would not notice.
    for (const s of r.shots) expect({ alt: s.alt, sharesWithProse: r.prose[s.col] > 0 })
      .toEqual({ alt: s.alt, sharesWithProse: true });
  });

  /* The shapes a real CMS emits that the five run fixtures above do not: the picture wrapped in
   * something. Every one of these put the picture at 1271px inside a 688px page - cropped top
   * and bottom, edge to edge, with the caption a page late - while every assertion above stayed
   * green, because a rule that needs the picture to be the box's own child silently stops
   * applying when anything is in between. */
  test('a picture wrapped in a link, a div or a <picture> still fits its page', async ({ page }) => {
    const r = await pages(page, 'plate-edge-shapes.html');
    const wrapped = r.shots.filter((s) => /^(A linked|B blogger|C picture)/.test(s.alt));
    expect(wrapped.length).toBe(6);                 // the fixture really carries all three
    for (const s of wrapped) {
      // Inside its page, and painting most of it - not the 1.85x crop these produced.
      expect({ alt: s.alt, inside: s.over <= 2, fills: s.frac > 0.9 })
        .toEqual({ alt: s.alt, inside: true, fills: true });
    }
    expect(Math.max(...r.perCol)).toBe(1);
  });

  test('a caption written as a <p> is not collapsed to invisible', async ({ page }) => {
    // obr-plate-wrap kills line-height so a wordless wrapper adds no stray inline box. Applied
    // to a <figure> whose caption is an ordinary <p>, it collapsed that caption to 0px.
    await gotoFixture(page, 'plate-edge-shapes.html');
    await injectReader(page);
    await openReader(page);
    const caps = await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      return [...c.querySelectorAll('figure p, figcaption')]
        .filter((n) => n.textContent.trim())
        .map((n) => ({ txt: n.textContent.trim().slice(0, 12),
                       h: Math.round(n.getBoundingClientRect().height) }));
    });
    expect(caps.length).toBeGreaterThan(2);
    expect(caps.filter((c) => c.h === 0)).toEqual([]);
  });

  test('a <figure> holding two pictures does not put both on one page', async ({ page }) => {
    // One box cannot be two pages. Plating it made each picture half-height on a shared page,
    // which is the one-per-page invariant broken by the feature meant to guarantee it.
    const r = await pages(page, 'plate-edge-shapes.html');
    const pair = r.shots.filter((s) => /^F two/.test(s.alt));
    expect(pair.length).toBe(2);
    expect(pair[0].col).not.toBe(pair[1].col);
    expect(Math.max(...r.perCol)).toBe(1);
  });

  /* Decoration is an image too, and "how many pictures are here" gets asked in four places.
   * Answering it inconsistently broke plating in BOTH directions at once, so this fixture
   * carries one shape per direction and they must all hold together. */
  test('decoration does not create a run, and does not destroy one', async ({ page }) => {
    const r = await pages(page, 'plate-furniture.html');
    const by = (p) => r.shots.filter((s) => s.alt.startsWith(p));

    // A 48x48 icon sharing the chart's OWN wrapper: counted raw it reads as a second picture,
    // so the chart becomes a "run" of one chart plus one icon and seizes a page.
    const same = by('SAMEWRAP chart')[0];
    expect({ plated: same.frac > 0.9, sharesWithProse: r.prose[same.col] > 0 })
      .toEqual({ plated: false, sharesWithProse: true });

    // A 760x8 divider rule as the neighbour. Clears any LONG-edge floor at 760.
    const rule = by('RULE chart')[0];
    expect({ plated: rule.frac > 0.9, sharesWithProse: r.prose[rule.col] > 0 })
      .toEqual({ plated: false, sharesWithProse: true });

    // A viewBox-only glyph, and a genuine 760x150 SVG whose real height sits exactly on the
    // default object size's bound. Neither has a size this code can trust, and guessing was
    // wrong in BOTH directions -- as content the glyph took a 686x686 page of its own and gave
    // the chart a run; as decoration every responsive SVG became an icon. Standing aside is
    // what these two pin, from opposite sides.
    for (const name of ['SIZELESS chart', 'BANNER chart']) {
      const c = by(name)[0];
      expect({ name, plated: c.frac > 0.9, sharesWithProse: r.prose[c.col] > 0 })
        .toEqual({ name, plated: false, sharesWithProse: true });
    }
    // ...and no piece of decoration in this fixture seizes a page for ITSELF. Every one of
    // them is alt="", which is what the glyph did at 686x686 when its size was guessed at.
    const fat = r.shots.filter((s) => !s.alt && s.frac > 0.9).map((s) => s.natH);
    expect(fat).toEqual([]);

    // ...and the other direction: a 16x16 glyph inside each <figure> of a REAL run must not
    // count against the one-picture-per-box rule. This silently disabled the whole feature.
    const badges = by('BADGE');
    expect(badges.length).toBe(3);
    for (const b of badges) expect({ alt: b.alt, ownsPage: b.frac > 0.9 })
      .toEqual({ alt: b.alt, ownsPage: true });
    expect(new Set(badges.map((b) => b.col)).size).toBe(3);   // one per page, not stacked
  });

  test('a photo credit inside the wrapper keeps its own line', async ({ page }) => {
    // The credit sits BETWEEN the picture and its box, which is a different element from the
    // caption and was the one class without a wordless gate. With no height reserved its
    // glyphs still painted - across the bottom of the photograph and over the caption.
    await gotoFixture(page, 'plate-furniture.html');
    await injectReader(page);
    await openReader(page);
    const credits = await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      return [...c.querySelectorAll('span')]
        .filter((n) => n.textContent.trim().startsWith('Photo:'))
        .map((n) => ({ txt: n.textContent.trim().slice(0, 10),
                       h: Math.round(n.getBoundingClientRect().height),
                       lh: getComputedStyle(n).lineHeight }));
    });
    expect(credits.length).toBe(2);
    for (const c of credits) expect({ txt: c.txt, hasHeight: c.h > 0, lh: c.lh })
      .toEqual({ txt: c.txt, hasHeight: true, lh: expect.not.stringMatching(/^0px$/) });
  });

  test('the pass-through mark never escapes onto the reader\'s own chrome', async ({ page }) => {
    // The one check here that pins a MECHANISM rather than an outcome, because this defect has
    // no outcome yet: the marking walk terminates at the picture's box, and for a bare picture
    // the box IS the picture, so the walk ran to the top of the shadow tree. Harmless only
    // while the rule stays scoped under .obr-plate-box -- and one of the elements it marked is
    // .obr-pages, the multi-column container, where the rule's own display:flex would end
    // pagination entirely. That is a whole-feature outage one selector edit away.
    await gotoFixture(page, 'gallery-in-one-p.html');   // bare pictures: box === el throughout
    await injectReader(page);
    await openReader(page);
    await page.waitForTimeout(400);
    const escaped = await page.evaluate(() => {
      const sr = document.getElementById('obr-host').shadowRoot;
      return [...sr.querySelectorAll('.obr-plate-pass')]
        .filter((n) => !n.closest('.obr-plate-box'))
        .map((n) => n.className || n.tagName);
    });
    expect(escaped).toEqual([]);
  });

  test('a lone figure at the very END of an article keeps its prose', async ({ page }) => {
    // Nothing else pins this. A picture whose next sibling is null has only one neighbour, and
    // any rule phrased over "both sides" reads a missing sibling as permission - which would
    // hand the last illustration in every article a page of its own.
    const r = await pages(page, 'lone-figure-at-end.html');
    const last = r.shots[r.shots.length - 1];
    expect({ plated: last.frac > 0.9, sharesWithProse: r.prose[last.col] > 0 })
      .toEqual({ plated: false, sharesWithProse: true });
  });

  test('a decorative icon beside an illustration does not make it a run', async ({ page }) => {
    // A 48x48 badge is furniture, not a picture. Counting it as a neighbour let a lone chart
    // seize a page away from the prose it belongs to - the exact failure the RUN restriction
    // exists to prevent, triggered by one of the commonest shapes on the web.
    const r = await pages(page, 'icon-beside-chart.html');
    const chart = r.shots.find((s) => s.alt === 'The chart');
    expect(chart).toBeTruthy();
    expect({ plated: chart.frac > 0.9, sharesWithProse: r.prose[chart.col] > 0 })
      .toEqual({ plated: false, sharesWithProse: true });
  });

  test('a picture too small to fill a page is left at its natural size', async ({ page }) => {
    // Plating a picture that cannot fill the page would UPSCALE it, which is worse than the
    // blank. consecutive-figures.html carries one deliberately: Bare 11 is mid-figure.svg at
    // 600x450, well under the 894px column, so the reader must show it at exactly that -
    // neither stretched up to the page nor shrunk by a pass that thinks it collided.
    const r = await pages(page, 'consecutive-figures.html');
    const mid = r.shots.find((s) => s.alt === 'Bare 11');
    expect(mid).toBeTruthy();
    expect({ w: mid.w, h: mid.h }).toEqual({ w: 600, h: 450 });
    // Its neighbours in the same document ARE plated: both behaviours from one pass.
    expect(Math.max(...r.shots.map((s) => s.frac))).toBeGreaterThan(0.9);
  });

  test('a picture that DOES take a page is still never upscaled to fill it', async ({ page }) => {
    // The test above proves the REJECT path; this one proves the accept path, and they are not
    // the same code. A picture only has to reach 0.72 of the page to qualify, so everything in
    // [0.72, 1.0) is admitted and then asked to fill a whole page - a blow-up of up to 1/0.72.
    // It gets the page, centred, at its own size instead. plate-edge-shapes.html carries one
    // deliberately: "D band" is 700x520, inside the band at an ~894px column.
    const r = await pages(page, 'plate-edge-shapes.html');
    const band = r.shots.find((s) => s.alt === 'D band');
    expect(band).toBeTruthy();
    expect(band.natH).toBe(520);                     // the fixture is still in the band
    expect(band.frac).toBeLessThan(0.85);            // not stretched to the page
    expect(band.paint).toBeLessThanOrEqual(band.natH); // nor blown up past its own pixels
    // It still OWNS its page, which is the point of plating it at all.
    expect(r.perCol[band.col]).toBe(1);
  });

  test('a run of FAR taller than wide panels still takes a page each', async ({ page }) => {
    // Every other picture fixture here is 1.42:1 to 2.10:1 - a band chosen without asking
    // what lies outside it. A webtoon or manga scan is 4:1 and up, and it is the headline
    // use case. The trap is that the un-plated cap binds on HEIGHT, so the taller the
    // aspect the NARROWER the rendered picture, until a rule that measures the rendered box
    // reads a photograph as an icon and switches the whole run off.
    const r = await pages(page, 'webtoon-run.html');
    expect(r.shots.length).toBe(8);
    const dead = r.shots.filter((s) => s.frac <= 0.9).map((s) => s.alt);
    expect(dead).toEqual([]);
    expect(Math.max(...r.perCol)).toBe(1);
  });

  test('a run of responsive SVGs is left alone rather than guessed at', async ({ page }) => {
    // This is the SCOPE of the feature, stated as a test. An SVG with only a viewBox reports
    // Chrome's default object size instead of its own, so its size cannot be trusted in
    // either direction - and both guesses have shipped a defect. Treating it as content gave
    // a 16x16 glyph a whole page; treating it as decoration made every diagram an icon.
    // So these take no pages, and equally they break nothing: the run still renders, the
    // article still reads, no page is seized. A deliberate limit, not an outage.
    const r = await pages(page, 'responsive-svg-run.html');
    expect(r.shots.length).toBe(6);
    const plated = r.shots.filter((s) => s.frac > 0.9).map((s) => s.alt);
    expect(plated).toEqual([]);
    // No picture is pushed off its page, and captions still land beside their pictures.
    const tallest = r.shots.reduce((a, b) => (b.over > a.over ? b : a));
    expect({ alt: tallest.alt, insidePage: tallest.over <= 2 })
      .toEqual({ alt: tallest.alt, insidePage: true });
    const captionless = r.shots.filter((s) => !r.prose[s.col]).map((s) => s.alt);
    expect(captionless).toEqual([]);
  });

  test('converges across relayouts rather than ratcheting', async ({ page }) => {
    const first = await pages(page, 'gallery-in-one-p.html');
    // HEIGHT, not just width. --obr-colh is derived from the viewport height and is what the
    // plate rule sets a picture's box to, so height is the only axis that can drive a
    // feed-back loop between the class and the measurement that chooses it. A width-only
    // wobble leaves --obr-colh fixed and proves nothing about that; it stayed green through
    // a classification that flipped 0/30 -> 30/30 on a 740 -> 1600 -> 740 round trip.
    for (const h of [1600, 740, 400, 740]) {
      await relayout(page, { width: 1980, height: h });
    }
    // settle(), NOT pages(): the same live document that just went through four relayouts.
    // classifyPlates re-runs on every one of them, so a rule that accumulated instead of
    // recomputing shows up here - and only here.
    const again = await settle(page);
    expect(again.cols).toBe(first.cols);
    expect(again.shots.map((s) => s.frac)).toEqual(first.shots.map((s) => s.frac));
  });

  test('the same viewport renders the same document whatever the resize history', async ({ page }) => {
    // Path-dependence, which convergence above cannot see: both runs END at 1980x740, so a
    // stable-but-history-dependent classification satisfies every idempotency check and
    // still shows two users different documents on the same article and window size.
    const direct = await pages(page, 'webtoon-run.html');
    await relayout(page, { width: 1980, height: 1600 });
    await relayout(page, { width: 1980, height: 740 });
    const viaResize = await settle(page);
    expect(viaResize.shots.map((s) => s.frac)).toEqual(direct.shots.map((s) => s.frac));
  });
});

// A <p> that wraps a picture and no words is a container, not a paragraph: between two of
// them its margin is a gap with nothing in it. Where a picture meets real prose the margin
// still earns its place, so this is adjacent-pairs only - which is the half a "no margins
// under pictures" rule would get wrong, and the half this test exists to pin.
// The fixture is small-picture-run.html, NOT p-wrapped-plates.html: there every wrapper is
// also .obr-plate-box / .obr-plate-wrap, which zero the margin at a higher specificity, so
// both rules under test can be deleted outright and the assertions stay green. Pictures too
// small to take a page are what make these rules the only thing setting the margin.
test('a wordless picture wrapper drops its margin next to another, but not next to prose', async ({ page }) => {
  await page.setViewportSize({ width: 1980, height: 740 });
  await gotoFixture(page, 'small-picture-run.html');
  await injectReader(page);
  await openReader(page);
  const r = await page.evaluate(() => {
    const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    return [...c.querySelectorAll('p')].map((p) => ({
      words: p.textContent.trim().length,
      img: !!p.querySelector('img'),
      alt: p.querySelector('img') ? p.querySelector('img').alt : '',
      plate: !!p.querySelector('.obr-plate'),
      mb: parseFloat(getComputedStyle(p).marginBottom),
    }));
  });
  const prose = r.filter((p) => p.words > 0);
  const pics = r.filter((p) => p.img && !p.words);
  expect(prose.length).toBeGreaterThan(0);
  expect(pics.length).toBe(3);                            // the fixture really has a run
  // Nothing here may plate, or the plate rules supply the margin and this test goes blind
  // again in exactly the way it did before.
  expect(pics.filter((p) => p.plate)).toEqual([]);
  // A picture followed by another picture: the gap between them is empty, so it goes.
  for (const p of pics.slice(0, -1)) expect({ alt: p.alt, mb: p.mb }).toEqual({ alt: p.alt, mb: 0 });
  // The LAST picture is followed by prose and KEEPS its margin. This is the assertion a
  // blanket "no margins under pictures" rule fails, and the reason the rule is adjacent-pairs.
  const last = pics[pics.length - 1];
  expect({ alt: last.alt, spaced: last.mb > 0 }).toEqual({ alt: last.alt, spaced: true });
  for (const p of prose) expect(p.mb).toBeGreaterThan(0); // prose spacing is untouched
});

/* ------------------------------------------------ back-cover colophon + engagement */

// The engagement/colophon state persists in the shimmed (localStorage-backed) storage
// across tests in this context, so each test below seeds its own clean slate BEFORE
// opening — otherwise an earlier test's ✕ (done=true) or accumulated ask impressions
// would leak in and the assertions would depend on test order.
function resetEngagement(page) {
  // obr_positions clears too: an earlier End-pressing test leaves fin:1 on this
  // article's entry, which would defeat the "counts once" assertions below.
  return page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.set({ obr_engage: {} }, () =>
      chrome.storage.local.set({ obr_usage: {}, obr_lifetime: {}, obr_positions: {} }, res))));
}

// What a Share click HANDED the clipboard is the outcome under test, so capture writeText's
// argument instead of reading headless Chromium's clipboard back. `ok:false` refuses the way
// a plain-http page or a site's permissions policy does.
function stubClipboard(page, ok) {
  return page.evaluate((ok) => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (t) => {
        window.__copied = t;
        return ok ? Promise.resolve() : Promise.reject(new DOMException('refused', 'NotAllowedError'));
      },
    } });
  }, ok);
}

const engageDone = (page) => page.evaluate(() => new Promise((res) =>
  chrome.storage.sync.get('obr_engage', (d) => res(!!(d.obr_engage || {}).done))));

// Re-open within the same page session. openReader()'s indicator poll would pass
// instantly on the PREVIOUS open's still-rendered DOM (close only hides the host), so
// wait on the _opensCompleted hook instead, plus a double rAF for the deferred layout().
async function reopenReader(page) {
  const before = await page.evaluate(() => OBR._opensCompleted || 0);
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(before + 1);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test.describe('back-cover colophon', () => {
  test('shows The End + reading stats at the article end, with the quiet ask', async ({ page }) => {
    await resetEngagement(page);
    await openReader(page);
    await page.keyboard.press('End');
    const colo = await page.evaluate(() => {
      const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon');
      if (!el) return null;
      return {
        fin: el.querySelector('.obr-colo-fin')?.textContent || '',
        stats: el.querySelector('.obr-colo-stats')?.textContent || '',
        askHidden: el.querySelector('.obr-colo-ask')?.hidden,
        fadedIn: el.classList.contains('obr-colo-in'),
      };
    });
    expect(colo).not.toBeNull();
    expect(colo.fin).toContain('The End');
    expect(colo.stats).toMatch(/[\d,]+ words/);   // article word count
    expect(colo.stats).toMatch(/\d+ (min|h)/);    // accumulated reading time
    expect(colo.askHidden).toBe(false);           // fresh profile → the ask line is present
    expect(colo.fadedIn).toBe(true);              // revealed when its spread came on screen
  });

  test('✕ retires the ask everywhere (synced) but keeps the stats page', async ({ page }) => {
    await resetEngagement(page);
    await openReader(page);
    await page.keyboard.press('End');
    await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-x').click());
    // Hidden immediately, and the outcome is persisted for every future surface.
    expect(await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-ask').hidden)).toBe(true);
    await expect.poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_engage', (d) => res((d.obr_engage || {}).done))))).toBe(true);
    // Reopen: the reward page still appears; only the ask is gone.
    await page.evaluate(() => OBR.close());
    await reopenReader(page);
    await page.keyboard.press('End');
    const again = await page.evaluate(() => {
      const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon');
      return { stats: el.querySelector('.obr-colo-stats').textContent, askHidden: el.querySelector('.obr-colo-ask').hidden };
    });
    expect(again.stats).toMatch(/words/);
    expect(again.askHidden).toBe(true);
  });

  test('Share copies the end-page invite, confirms, and retires the ask', async ({ page }) => {
    await resetEngagement(page);
    await stubClipboard(page, true);
    await openReader(page);
    await page.keyboard.press('End');
    await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-share').click());
    await expect.poll(() => page.evaluate(() => window.__copied || ''))
      .toContain('https://openbook.peach-studio.com/?ref=share-end');
    expect(await page.evaluate(() => window.__copied)).toMatch(/^I’ve been reading articles with Open Book Reader/);
    expect(await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-ask').textContent)).toContain('Invite copied');
    await expect.poll(() => engageDone(page)).toBe(true);
  });

  test('Share hands over the invite, selected, when the page refuses the clipboard', async ({ page }) => {
    await resetEngagement(page);
    await stubClipboard(page, false);
    await openReader(page);
    await page.keyboard.press('End');
    await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-share').click());
    await expect.poll(() => page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const f = root.querySelector('.obr-colo-ask .obr-share-field');
      if (!f) return null;
      return { link: f.value.includes('?ref=share-end'), focused: root.activeElement === f,
        selected: f.selectionStart === 0 && f.selectionEnd === f.value.length };
    })).toEqual({ link: true, focused: true, selected: true });
    await expect.poll(() => engageDone(page)).toBe(true);
    // `done` is already synced, so this field is the ONLY way left to reach the invite: a
    // relayout (resize, late image, web font) must not hide it.
    await page.setViewportSize({ width: 1300, height: 800 });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => {
      const ask = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-ask');
      return !ask.hidden && !!ask.querySelector('.obr-share-field');
    })).toBe(true);
  });

  for (const surface of ['invite', 'article link']) {
    test(`relayout preserves ${surface} manual-copy focus and selection without stealing focus`, async ({ page }) => {
      await resetEngagement(page);
      await stubClipboard(page, false);
      await stubShareSheet(page, 'none');
      await openReader(page);
      await page.keyboard.press('End');
      if (surface === 'invite') {
        await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-share').click());
      } else {
        await clickShareArticle(page);
        await clickMenuAction(page, 'Copy link');
      }
      await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon .obr-share-field'))).toBe(true);
      const before = await page.evaluate(() => {
        const root = document.getElementById('obr-host').shadowRoot;
        const field = root.querySelector('.obr-colophon .obr-share-field');
        field.focus({ preventScroll: true });
        field.setSelectionRange(2, 12, 'backward');
        window.__copyField = field;
        window.__copyRelayouts = 0;
        const colophon = root.querySelector('.obr-colophon');
        const observer = new MutationObserver((rows) => {
          for (const row of rows) if ([...row.removedNodes].includes(colophon)) window.__copyRelayouts++;
        });
        observer.observe(root, { childList: true, subtree: true });
        return { focused: root.activeElement === field, pageY: window.scrollY };
      });
      expect(before.focused).toBe(true);
      await page.setViewportSize({ width: 1300, height: 800 });
      await expect.poll(() => page.evaluate(() => window.__copyRelayouts)).toBeGreaterThan(0);
      expect(await page.evaluate(() => {
        const root = document.getElementById('obr-host').shadowRoot;
        const field = window.__copyField;
        return { connected: field.isConnected, focused: root.activeElement === field,
          start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection, pageY: window.scrollY };
      })).toEqual({ connected: true, focused: true, start: 2, end: 12, direction: 'backward', pageY: before.pageY });

      const count = await page.evaluate(() => {
        const button = document.createElement('button');
        button.id = 'unrelated-focus';
        button.textContent = 'Fixture page control';
        document.body.appendChild(button);
        button.focus({ preventScroll: true });
        return window.__copyRelayouts;
      });
      await page.setViewportSize({ width: 1320, height: 800 });
      await expect.poll(() => page.evaluate(() => window.__copyRelayouts)).toBeGreaterThan(count);
      expect(await page.evaluate(() => document.activeElement.id)).toBe('unrelated-focus');
    });
  }

  // "Share this article" opens a menu: the system share sheet (only where Chrome has one), Copy
  // link, Email, and one link per network. What the sheet or the clipboard was HANDED is the
  // outcome under test, so both are stubbed; a sheet `outcome` of 'none' is a Chrome without one
  // (Linux), any other non-'ok' value is the error name the sheet rejects with.
  function stubShareSheet(page, outcome) {
    return page.evaluate((outcome) => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: outcome === 'none'
        ? undefined
        : (data) => {
          window.__shared = data;
          return outcome === 'ok' ? Promise.resolve() : Promise.reject(new DOMException('stub', outcome));
        } });
    }, outcome);
  }
  const shareArticleBtn = (page) => page.evaluate(() => {
    const b = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-share-article');
    return b ? b.textContent : null;
  });
  const clickShareArticle = (page) => page.evaluate(() =>
    document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-share-article').click());
  // The open menu, as the user sees it: null while closed.
  const shareMenu = (page) => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const m = root.querySelector('.obr-colophon .obr-share-menu');
    if (!m || m.hidden) return null;
    return {
      actions: [...m.querySelectorAll('.obr-share-row > button, .obr-share-row > a')].map((el) => el.textContent),
      targets: [...m.querySelectorAll('.obr-share-icons a')].map((a) => ({
        id: a.dataset.target, href: a.href, target: a.target, rel: a.rel, label: a.getAttribute('aria-label'),
        hasIcon: !!a.querySelector('svg path[d]') })),
      mail: m.querySelector('.obr-share-row a[href^="mailto:"]')?.getAttribute('href') || null,
      mailTarget: m.querySelector('.obr-share-row a[href^="mailto:"]')?.target || null,
      expanded: root.querySelector('.obr-colo-share-article').getAttribute('aria-expanded'),
    };
  });
  const clickMenuAction = (page, label) => page.evaluate((label) => {
    const m = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon .obr-share-menu');
    [...m.querySelectorAll('.obr-share-row > button')].find((b) => b.textContent === label).click();
  }, label);
  // The read link's parts, decoded the way site/read.html decodes them.
  const readLinkParts = (link) => {
    const u = new URL(link);
    const p = new URLSearchParams(u.hash.slice(1));
    return { page: u.origin + u.pathname + u.search, u: p.get('u'), t: p.get('t') };
  };
  const READ_PAGE = 'https://openbook.peach-studio.com/read';

  test('Share this article stays on the back cover after the ask retired', async ({ page }) => {
    await resetEngagement(page);
    await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_engage: { done: true } }, res)));
    await openReader(page);
    await page.keyboard.press('End');
    expect(await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-ask').hidden)).toBe(true);
    expect(await shareArticleBtn(page)).toBe('Share this article');
  });

  test('Share this article opens a menu: the sheet only where Chrome has one, then copy, email and six networks', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await openReader(page);
    await page.keyboard.press('End');
    expect(await shareMenu(page)).toBeNull();
    await clickShareArticle(page);
    const m = await shareMenu(page);
    expect(m.actions).toEqual(['Copy link', 'Email']);
    expect(m.targets.map((t) => t.id)).toEqual(['x', 'facebook', 'linkedin', 'reddit', 'whatsapp', 'telegram']);
    expect(m.targets.every((t) => t.hasIcon && t.label && t.target === '_blank' && t.rel === 'noopener noreferrer')).toBe(true);
    expect(m.expanded).toBe('true');
    await clickShareArticle(page); // the button toggles it shut
    expect(await shareMenu(page)).toBeNull();
    // With a system share sheet, it leads the menu.
    await stubShareSheet(page, 'ok');
    await clickShareArticle(page);
    expect((await shareMenu(page)).actions).toEqual(['Share via…', 'Copy link', 'Email']);
    // A tool, not an ask: the ask line is still up and nothing was retired.
    expect(await engageDone(page)).toBe(false);
    expect(await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-ask').hidden)).toBe(false);
  });

  test('every share link carries the read link to this article, plus the title where the platform takes one', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await openReader(page);
    const title = (await readState(page)).title;
    await page.keyboard.press('End');
    await clickShareArticle(page);
    const m = await shareMenu(page);
    const read = (link) => readLinkParts(link);
    const want = { page: READ_PAGE, u: page.url().split('#')[0], t: title };
    const q = Object.fromEntries(m.targets.map((t) => [t.id, new URL(t.href).searchParams]));
    expect(read(q.x.get('url'))).toEqual(want);
    expect(q.x.get('text')).toBe(title);
    expect(read(q.facebook.get('u'))).toEqual(want);
    expect(read(q.linkedin.get('url'))).toEqual(want);
    expect(read(q.reddit.get('url'))).toEqual(want);
    expect(q.reddit.get('title')).toBe(title);
    const [waTitle, waLink] = q.whatsapp.get('text').split('\n');
    expect({ waTitle, link: read(waLink) }).toEqual({ waTitle: title, link: want });
    expect(read(q.telegram.get('url'))).toEqual(want);
    expect(q.telegram.get('text')).toBe(title);
    expect(m.mailTarget).toBe('_blank'); // a web mail handler must not navigate the article away
    const mail = new URLSearchParams(m.mail.slice('mailto:?'.length));
    expect(mail.get('subject')).toBe(title);
    expect(read(mail.get('body').split('\n')[1])).toEqual(want);
  });

  test('regional networks follow the UI language', async ({ page }) => {
    const ids = await page.evaluate(() => Object.fromEntries(
      ['en-US', 'ja', 'JA-JP', 'zh-CN', 'zh-TW', 'zh-HK', 'ru-RU', 'ko', ''].map((l) =>
        [l, OBR.shareTargetsFor(l).map((t) => t.id).filter((id) => ['line', 'weibo', 'vk'].includes(id))])));
    expect(ids).toEqual({
      'en-US': [], ja: ['line'], 'JA-JP': ['line'], 'zh-CN': ['weibo'], 'zh-TW': ['line'],
      'zh-HK': [], 'ru-RU': ['vk'], ko: [], '': [],
    });
  });

  test('Escape closes the share menu, not the reader; turning away from the back cover closes it too', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await openReader(page);
    await page.keyboard.press('End');
    await clickShareArticle(page);
    await page.keyboard.press('Escape');
    expect(await shareMenu(page)).toBeNull();
    expect((await readState(page)).hostDisplay).not.toBe('none');
    await clickShareArticle(page);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('End');
    expect(await shareMenu(page)).toBeNull();
    // ...so the next Escape is the reader's again.
    await page.keyboard.press('Escape');
    expect((await readState(page)).hostDisplay).toBe('none');
  });

  // The back cover is one fixed-height page inside the column strip. Content taller than that
  // page (the open menu on a narrow, short window under a lifetime line) must not spill into a
  // column the spread count never sees, nor push The End above the page top. Real overflow
  // needs a contrived window, so a tall block in the open menu stands in for it.
  test('content overflowing the back cover adds no page and keeps The End on the page', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await openReader(page);
    await page.keyboard.press('End');
    const measure = () => page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const colo = root.querySelector('.obr-colophon').getBoundingClientRect();
      return { width: root.querySelector('.obr-pages').scrollWidth, pageHeight: colo.height,
        finOnPage: root.querySelector('.obr-colo-fin').getBoundingClientRect().top >= colo.top - 1 };
    });
    const before = await measure();
    await clickShareArticle(page);
    await page.evaluate(() => {
      const filler = document.createElement('div');
      filler.style.height = '2000px';
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon .obr-share-menu').append(filler);
    });
    const after = await measure();
    expect(after.pageHeight).toBeLessThan(2000); // the stand-in really is taller than the page
    expect({ width: after.width, finOnPage: after.finOnPage }).toEqual({ width: before.width, finOnPage: true });
  });

  test('Share via… hands the sheet the read link; closing the sheet copies nothing, failing copies', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'AbortError');
    await stubClipboard(page, true);
    await openReader(page);
    const title = (await readState(page)).title;
    await page.keyboard.press('End');
    await clickShareArticle(page);
    await clickMenuAction(page, 'Share via…');
    await expect.poll(() => page.evaluate(() => !!window.__shared)).toBe(true);
    const shared = await page.evaluate(() => window.__shared);
    expect(readLinkParts(shared.url)).toEqual({ page: READ_PAGE, u: page.url().split('#')[0], t: title });
    expect(shared.title).toBe(title);
    expect(await shareMenu(page)).toBeNull(); // choosing closes the menu
    await page.waitForTimeout(200); // the rejection has settled; a fallback copy would have run
    expect(await page.evaluate(() => window.__copied || null)).toBeNull();
    expect(await shareArticleBtn(page)).toBe('Share this article');

    // A sheet that fails for any other reason (a site's permissions policy) falls back to
    // copying, and the menu stays open to confirm it on the button that was clicked.
    await stubShareSheet(page, 'NotAllowedError');
    await clickShareArticle(page);
    await clickMenuAction(page, 'Share via…');
    await expect.poll(() => page.evaluate(() => window.__copied || '')).toMatch(/^https:\/\/openbook\.peach-studio\.com\/read#u=/);
    expect((await shareMenu(page)).actions).toContain('✓ Link copied — paste it to a friend');
  });

  // The back cover is skipped whenever an article fills its last spread exactly, so the ⋯ menu
  // carries the same options: here on an article with no back cover at all.
  test('the ⋯ menu shares any article, unfolding the same options inside it', async ({ page }) => {
    await resetEngagement(page);
    await page.evaluate(() => OBR.saveSettings({ colophon: false }));
    await stubShareSheet(page, 'none');
    await stubClipboard(page, true);
    await openReader(page);
    expect(await page.evaluate(() =>
      !!document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon'))).toBe(false);
    await clickReaderAction(page, 'share');
    const inPop = () => page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const pop = root.querySelector('.obr-pop[data-for="more"]');
      const m = pop.querySelector('.obr-share-menu');
      return { popOpen: !pop.hidden, menuOpen: !m.hidden,
        actions: [...m.querySelectorAll('.obr-share-row > button, .obr-share-row > a')].map((el) => el.textContent),
        targets: [...m.querySelectorAll('.obr-share-icons a')].map((a) => a.dataset.target) };
    });
    expect(await inPop(page)).toEqual({ popOpen: true, menuOpen: true, actions: ['Copy link', 'Email'],
      targets: ['x', 'facebook', 'linkedin', 'reddit', 'whatsapp', 'telegram'] });
    await page.evaluate(() => [...document.getElementById('obr-host').shadowRoot
      .querySelectorAll('.obr-pop[data-for="more"] .obr-share-row > button')].find((b) => b.textContent === 'Copy link').click());
    await expect.poll(() => page.evaluate(() => window.__copied || '')).toMatch(/^https:\/\/openbook\.peach-studio\.com\/read#u=/);
    expect(readLinkParts(await page.evaluate(() => window.__copied)).u).toBe(page.url().split('#')[0]);
    // Escape folds it all away, and the next ⋯ starts with the share options closed.
    await page.keyboard.press('Escape');
    expect((await inPop(page)).popOpen).toBe(false);
    expect((await readState(page)).hostDisplay).not.toBe('none');
    await clickInReader(page, '[data-pop="more"]');
    expect((await inPop(page)).menuOpen).toBe(false);
    await page.evaluate(() => OBR.saveSettings({ colophon: true })); // restore for later tests
  });

  test('Copy link copies the read link and confirms in place', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await stubClipboard(page, true);
    await openReader(page);
    await page.keyboard.press('End');
    await clickShareArticle(page);
    await clickMenuAction(page, 'Copy link');
    await expect.poll(() => page.evaluate(() => window.__copied || '')).toMatch(/^https:\/\/openbook\.peach-studio\.com\/read#u=/);
    expect(readLinkParts(await page.evaluate(() => window.__copied)).u).toBe(page.url().split('#')[0]);
    expect((await shareMenu(page)).actions).toContain('✓ Link copied — paste it to a friend');
  });

  test('on a site routed by #/ the copied link leads to the article, not the front page', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await stubClipboard(page, true);
    await page.evaluate(() => { location.hash = '#/post/7'; });
    await openReader(page);
    await page.keyboard.press('End');
    await clickShareArticle(page);
    await clickMenuAction(page, 'Copy link');
    await expect.poll(() => page.evaluate(() => window.__copied || '')).not.toBe('');
    const { u } = readLinkParts(await page.evaluate(() => window.__copied));
    expect(u).toBe(page.url());
    expect(u).toMatch(/#\/post\/7$/);
  });

  test('Copy link hands over the link, selected, when the page refuses the clipboard', async ({ page }) => {
    await resetEngagement(page);
    await stubShareSheet(page, 'none');
    await stubClipboard(page, false);
    await openReader(page);
    await page.keyboard.press('End');
    await clickShareArticle(page);
    await clickMenuAction(page, 'Copy link');
    await expect.poll(() => page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const f = root.querySelector('.obr-colophon .obr-share-menu .obr-share-fallback .obr-share-field');
      if (!f) return null;
      return { link: f.value.startsWith('https://openbook.peach-studio.com/read#u='), focused: root.activeElement === f,
        selected: f.selectionStart === 0 && f.selectionEnd === f.value.length };
    })).toEqual({ link: true, focused: true, selected: true });
  });

  test('a local article can be read but has no outgoing article share actions', async ({ page }) => {
    await page.goto(new URL('./fixtures/article.html', import.meta.url).href);
    await injectReader(page);
    await openReader(page);
    expect((await readState(page)).contentText).toContain('unhurried act');
    await page.keyboard.press('End');
    await expect(page.locator('#obr-host .obr-colophon')).toHaveCount(1);
    await expect(page.locator('#obr-host :is([data-act="share"], .obr-colo-share-article, .obr-endmark-share)')).toHaveCount(0);
    expect(await page.evaluate(() => [OBR.shareableArticleUrl(location.href), OBR.sharedArticleLink(location.href, 'Local')]))
      .toEqual([null, null]);
  });

  test('the shared address drops tracking tags and the fragment; the read link round-trips', async ({ page }) => {
    const r = await page.evaluate(() => {
      const clean = OBR.shareableArticleUrl;
      const long = 'x'.repeat(300);
      const link = OBR.sharedArticleLink('https://a.test/p?q=1&r=a%26b#sec', 'Rock & Roll #1: 长 = 100%');
      const p = new URLSearchParams(new URL(link).hash.slice(1));
      return {
        tracking: clean('https://a.test/story?id=7&utm_source=x&UTM_Medium=y&fbclid=f&gclid=g#frag'),
        untouched: clean('https://a.test/story?b=2&a=1'),
        onlyTracking: clean('https://a.test/story?utm_campaign=z'),
        // A hash that is a path is the article's address on a site routed by it.
        routes: ['#/post/7', '#!/post/7', '?utm_source=x#/post/7', '#/post/7?b=2&a=x%20y', '#/post/7?a=1&utm_source=x&fbclid=f', '#/post/7?utm_source=x',
          // A mail tool adds its tags to the very end, whatever is there.
          '?lang=en#/post/7&utm_source=x&utm_medium=y', '#/post/7&b=2&fbclid=f', '#/post/7#utm_source=x', '#/post/7?id=1?utm_source=x', '#/post/7?utm_source=x&a=1#sec', '#/guide#source', '#/search?q=what?', '#/search?q=C#',
          '#a/b', '#comments', '#:~:text=x'].map((s) => clean('https://a.test/app' + s).slice('https://a.test/app'.length)),
        u: p.get('u'), t: p.get('t'),
        capped: new URLSearchParams(new URL(OBR.sharedArticleLink('https://a.test/', long)).hash.slice(1)).get('t').length,
        boundary: new URLSearchParams(new URL(OBR.sharedArticleLink('https://a.test/', 'a'.repeat(199) + '📚')).hash.slice(1)).get('t'),
        noTitle: OBR.sharedArticleLink('https://a.test/', '  '),
      };
    });
    expect(r.tracking).toBe('https://a.test/story?id=7');
    expect(r.untouched).toBe('https://a.test/story?b=2&a=1');
    expect(r.onlyTracking).toBe('https://a.test/story');
    expect(r.routes).toEqual(['#/post/7', '#!/post/7', '#/post/7', '#/post/7?b=2&a=x%20y', '#/post/7?a=1', '#/post/7',
      '?lang=en#/post/7', '#/post/7&b=2', '#/post/7', '#/post/7?id=1', '#/post/7?a=1#sec', '#/guide#source', '#/search?q=what?', '#/search?q=C#', '', '', '']);
    expect(r.u).toBe('https://a.test/p?q=1&r=a%26b#sec');
    expect(r.t).toBe('Rock & Roll #1: 长 = 100%');
    expect(r.capped).toBe(200);
    expect(r.boundary).toBe('a'.repeat(199));
    expect(r.noTitle).toBe('https://openbook.peach-studio.com/read#u=' + encodeURIComponent('https://a.test/'));
  });

  // Every article ends visibly. A free last page always gets the back cover: the full one for a
  // substantial article (300+ words, more than one spread), a light one — The End and Share, no
  // lifetime line, no rating ask — for a short or one-spread piece. With no free page, a small mark
  // follows the text: "The End" and Share for a substantial article, Share alone for a short one,
  // the word count alone where only that fits. From 300 words on, every one of them says the count.
  const endState = (page) => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot;
    const m = root.querySelector('.obr-endmark');
    const c = root.querySelector('.obr-colophon');
    const shown = (sel) => { const el = c && c.querySelector(sel); return !!el && !el.hidden; };
    const d = OBR._diagReader();
    const textCols = c ? d.cols - 1 : d.cols; // the back cover takes a column of its own
    return {
      colophon: !!c,
      light: !!c && c.classList.contains('obr-colo-light'),
      stats: ['.obr-colo-stats', '.obr-endmark-stats'].map((sel) => root.querySelector('.obr-content ' + sel))
        .filter((el) => el && el.getClientRects().length).map((el) => el.textContent),
      brief: !!m && m.isConnected && m.classList.contains('obr-endmark-brief'),
      coloStats: shown('.obr-colo-stats'), coloAsk: shown('.obr-colo-ask'), coloLife: shown('.obr-colo-life'),
      mark: !!m && m.isConnected,
      fin: m ? !!m.querySelector('.obr-endmark-fin') : false,
      share: m ? (m.querySelector('.obr-endmark-share') || {}).textContent || null : null,
      fullLastSpread: textCols % d.perSpread === 0,
      cols: d.cols, perSpread: d.perSpread,
    };
  });
  // Reader resize is debounced. Wait for the columns to have the new height before
  // comparing them, including on a busy machine where a frame can arrive late.
  async function atHeight(page, height) {
    await page.setViewportSize({ width: 1280, height });
    if (!(await page.evaluate(() => OBR._diagReader().active))) await openReader(page);
    await expect(page.locator('#obr-host .obr-viewport')).toHaveCSS('height', (height - 52) + 'px');
  }
  // The column parity follows the window (and the platform's fonts), so walk the height down and
  // keep every state: a rule is checked against all of them, never against the first one found.
  // `full`/`free` are the first full-spread state that kept its whole mark and the first free-page one.
  async function findEndings(page) {
    const all = [];
    for (let h = 800; h >= 300; h -= 16) {
      await atHeight(page, h);
      await page.keyboard.press('End');
      all.push({ h, ...(await endState(page)) });
    }
    return {
      all,
      full: all.find((st) => st.fullLastSpread && st.mark && !st.brief) || null,
      free: all.find((st) => !st.fullLastSpread) || null,
    };
  }

  test('a short one-page article gets a light back cover on its free right page', async ({ page }) => {
    await resetEngagement(page);
    await gotoFixture(page, 'short-article.html');
    // A lifetime the full back cover WOULD show: the light one must still leave it out.
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_lifetime: { articles: 11, ms: 4320000 } }, res)));
    await injectReader(page);
    await openReader(page);
    await page.keyboard.press('End');
    const st = await endState(page);
    expect(st).toMatchObject({ colophon: true, light: true, coloStats: false, coloAsk: false, coloLife: false, mark: false, stats: [] });
    expect(st.cols).toBe(st.perSpread); // on the free right page, not a spread of its own
    expect(await page.evaluate(() => {
      const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon');
      return { fin: c.querySelector('.obr-colo-fin').textContent, share: c.querySelector('.obr-colo-share-article').textContent };
    })).toEqual({ fin: '— The End —', share: 'Share this article' });
    // The light page asks for nothing, so it never counts as a rating-ask impression either.
    expect(await page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_engage', (d) => res((d.obr_engage || {}).colSeen || 0))))).toBe(0);
  });

  test('a substantial article: full back cover on a free page, The End and Share under the text otherwise', async ({ page }) => {
    await resetEngagement(page);
    const seen = await findEndings(page);
    // Every full last spread: no back cover, and a mark — when it fit — that says The End, or the
    // word count alone where only that fit.
    for (const st of seen.all.filter((x) => x.fullLastSpread)) {
      expect({ h: st.h, colophon: st.colophon, finIfMark: !st.mark || st.fin !== st.brief }).toEqual({ h: st.h, colophon: false, finIfMark: true });
    }
    // Every ending says the word count and the time once.
    for (const st of seen.all.filter((x) => x.colophon || x.mark)) {
      expect({ h: st.h, stats: st.stats }).toEqual({ h: st.h, stats: [expect.stringMatching(/^[\d,]+ words · 1 min$/)] });
    }
    expect(seen.all.filter((x) => x.brief).length, 'a full last spread with room for the count alone').toBeGreaterThan(0);
    // Every free last page: the full back cover, no mark.
    for (const st of seen.all.filter((x) => !x.fullLastSpread)) {
      expect({ h: st.h, colophon: st.colophon, light: st.light, mark: st.mark }).toEqual({ h: st.h, colophon: true, light: false, mark: false });
    }
    expect(seen.full, 'a full last spread whose mark fit').not.toBeNull();
    expect(seen.full).toMatchObject({ fin: true, share: 'Share this article' });
    expect(seen.free, 'a window height with a free last page').not.toBeNull();
  });

  test('a short article that fills its last spread ends with a Share link alone, which opens the ⋯ share options', async ({ page }) => {
    await resetEngagement(page);
    await gotoFixture(page, 'short-article.html');
    await injectReader(page);
    const seen = await findEndings(page);
    for (const st of seen.all.filter((x) => x.fullLastSpread)) {
      expect({ h: st.h, colophon: st.colophon, fin: st.fin, stats: st.stats }).toEqual({ h: st.h, colophon: false, fin: false, stats: [] });
    }
    expect(seen.full, 'a window height where the short text fills its spread and the mark fit').not.toBeNull();
    expect(seen.full).toMatchObject({ share: 'Share this article' });
    await atHeight(page, seen.full.h);
    await page.keyboard.press('End');
    await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-endmark-share').click());
    expect(await page.evaluate(() => {
      const pop = document.getElementById('obr-host').shadowRoot.querySelector('.obr-pop[data-for="more"]');
      return { popOpen: !pop.hidden, menuOpen: !pop.querySelector('.obr-share-menu').hidden };
    })).toEqual({ popOpen: true, menuOpen: true }); // the overlay's outside-click did not shut it
  });

  // long-article.html down to its first paragraphs, a little over 300 words.
  const cutTo320Words = (page) => page.evaluate(() => {
    const ps = [...document.querySelectorAll('p')];
    let n = 0;
    for (const p of ps) { if (n > 320) p.remove(); else n += p.textContent.trim().split(/\s+/).length; }
    document.querySelectorAll('h2, h3, blockquote, ul, ol, figure').forEach((e) => { if (!e.querySelector('p')) e.remove(); });
  });

  test('an article of 300 words that fits one spread says its word count too, with no ask', async ({ page }) => {
    await resetEngagement(page);
    await page.setViewportSize({ width: 2400, height: 1300 });
    await gotoFixture(page, 'long-article.html');
    await cutTo320Words(page);
    await injectReader(page);
    await openReader(page);
    await page.keyboard.press('End');
    const st = await endState(page);
    expect(st).toMatchObject({ colophon: true, light: true, coloAsk: false, coloLife: false });
    expect(st.cols).toBe(st.perSpread);
    expect(st.stats).toEqual([expect.stringMatching(/^3\d\d words · 1 min$/)]);
  });

  test('an article of one page that cannot be shared, as one opened from a file, still ends with its word count', async ({ page }) => {
    await resetEngagement(page);
    await page.setViewportSize({ width: 700, height: 2400 }); // single page, tall enough for all of it
    await gotoFixture(page, 'long-article.html');
    await cutTo320Words(page);
    await injectReader(page);
    await page.evaluate(() => { OBR.canShareArticle = () => false; });
    await openReader(page);
    const st = await endState(page);
    expect(st).toMatchObject({ perSpread: 1, cols: 1, colophon: false, mark: true, fin: false, share: null });
    expect(st.stats).toEqual([expect.stringMatching(/^3\d\d words · 1 min$/)]);
  });

  test('the time on the end mark is the time read so far, not the time at the last layout', async ({ page }) => {
    await resetEngagement(page);
    const seen = await findEndings(page);
    await atHeight(page, seen.full.h);
    await page.keyboard.press('Home');
    await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 100000; }); // under the idle cap
    await page.keyboard.press('End');
    await expect.poll(() => endState(page).then((st) => st.stats[0])).toMatch(/ words · 2 min$/);
  });

  // Single-page mode never has a free page: a short piece ends with the inline mark rather than
  // a page holding only "The End"; a substantial article keeps its full back cover page.
  test('on a single page a short piece ends with the inline mark, not a page of its own', async ({ page }) => {
    await resetEngagement(page);
    await page.setViewportSize({ width: 600, height: 800 }); // below singlePageBelow (720)
    await gotoFixture(page, 'short-article.html');
    await injectReader(page);
    await openReader(page);
    await page.keyboard.press('End');
    const st = await endState(page);
    expect(st).toMatchObject({ perSpread: 1, colophon: false, mark: true, fin: false, share: 'Share this article' });
  });

  test('the end mark never takes a page of its own', async ({ page }) => {
    await resetEngagement(page);
    const seen = await findEndings(page);
    await atHeight(page, seen.full.h);
    const before = await endState(page);
    expect(before.mark).toBe(true);
    // Stand in for a last page with no room left: a mark taller than any page.
    await page.evaluate(() => {
      const st = document.createElement('style');
      st.textContent = '.obr-endmark { height: 4000px; }';
      document.getElementById('obr-host').shadowRoot.appendChild(st);
    });
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    await expect(page.locator('#obr-host .obr-endmark')).toHaveCount(0);
    const after = await endState(page);
    expect({ mark: after.mark, cols: after.cols }).toEqual({ mark: false, cols: before.cols });
  });

  test('colophon setting off = the article just ends', async ({ page }) => {
    await resetEngagement(page);
    await page.evaluate(() => OBR.saveSettings({ colophon: false }));
    await openReader(page);
    await page.keyboard.press('End');
    expect(await page.evaluate(() =>
      !!document.getElementById('obr-host').shadowRoot.querySelector('.obr-colophon'))).toBe(false);
    expect(await page.evaluate(() =>
      !!document.getElementById('obr-host').shadowRoot.querySelector('.obr-endmark'))).toBe(false);
    await page.evaluate(() => OBR.saveSettings({ colophon: true })); // restore for later tests
  });

  // Pure parity guard for the "546 words -> blank facing page" report: the colophon may only
  // fill an ALREADY-blank trailing page, never open its own fresh spread. It fits iff the
  // content does NOT divide evenly into spreads; single-page mode (no facing page) always fits.
  test('_colophonFitsLastSpread: only fills an existing blank, never opens a blank spread', async ({ page }) => {
    const r = await page.evaluate(() => {
      const F = OBR._colophonFitsLastSpread;
      return {
        // 2-up: odd content columns leave a spare page -> fits; even fills spreads -> would blank.
        twoOdd: F(3, 2), twoOdd2: F(5, 2), twoOdd3: F(7, 2),
        twoEven: F(2, 2), twoEven2: F(4, 2), twoEven3: F(6, 2),
        // 3-up: fits unless content is a multiple of 3.
        threeSpare: F(4, 3), threeSpare2: F(5, 3), threeFull: F(6, 3), threeFull2: F(3, 3),
        // single-page: no facing page can go blank -> always fits, any parity.
        singleEven: F(4, 1), singleOdd: F(5, 1),
      };
    });
    expect(r).toEqual({
      twoOdd: true, twoOdd2: true, twoOdd3: true,
      twoEven: false, twoEven2: false, twoEven3: false,
      threeSpare: true, threeSpare2: true, threeFull: false, threeFull2: false,
      singleEven: true, singleOdd: true,
    });
  });

  test('lifetime line appears for an established reader and hides via its inline link', async ({ page }) => {
    await resetEngagement(page);
    // 3 articles / 2h already on this device; finishing this one makes it the 4th.
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_lifetime: { articles: 3, ms: 7200000 } }, res)));
    await openReader(page);
    await page.keyboard.press('End');
    const life = await page.evaluate(() => {
      const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-life');
      return { hidden: el.hidden, text: el.querySelector('span').textContent };
    });
    expect(life.hidden).toBe(false);
    expect(life.text).toMatch(/4 articles finished/);
    expect(life.text).toMatch(/2 h/);
    // The inline "hide" is the promised off switch — flips the synced setting directly.
    await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-hide').click());
    expect(await page.evaluate(() =>
      document.getElementById('obr-host').shadowRoot.querySelector('.obr-colo-life').hidden)).toBe(true);
    await expect.poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_settings', (d) => res((d.obr_settings || {}).colophonLifetime))))).toBe(false);
    await page.evaluate(() => OBR.saveSettings({ colophonLifetime: true })); // restore
  });

  test('finishing an article counts once toward the device totals', async ({ page }) => {
    await resetEngagement(page);
    await openReader(page);
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    await page.keyboard.press('End'); // reaching the end twice must not double-count
    await expect.poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.local.get('obr_lifetime', (d) => res((d.obr_lifetime || {}).articles))))).toBe(1);
    // Re-open the same article and finish again: still one.
    await page.evaluate(() => OBR.close());
    await reopenReader(page);
    await page.keyboard.press('End');
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.get('obr_lifetime', (d) => res((d.obr_lifetime || {}).articles))))).toBe(1);
  });

  test('"Use full page" after a saved pick cannot double-count a finished article', async ({ page }) => {
    // Regression (review finding): reExtractWholePage resets the in-memory priorFin, so the
    // finish count must be gated on the STORED fin flag, not the session copy. Seed the
    // whole-page entry as already finished, read via a saved pick, then switch to full page
    // and press End — the lifetime count must stay 0.
    await resetEngagement(page);
    await page.evaluate(() => new Promise((res) => chrome.storage.local.set(
      { obr_positions: { [location.origin + location.pathname]: { f: 1, fin: 1, t: 1 } } }, res)));
    await page.evaluate(() => OBR.savePick(OBR.normalizeHost(location.href), 'article'));
    await openReader(page); // reads via the saved pick (its own #pick position key)
    await clickStatusAction(page, 'fullpage');
    await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
    await page.keyboard.press('End');
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.get('obr_lifetime', (d) => res((d.obr_lifetime || {}).articles || 0))))).toBe(0);
    await page.evaluate(() => OBR.clearPick(OBR.normalizeHost(location.href))); // clean up for later tests
  });
});

test.describe('engagement ask policy', () => {
  test('_shouldAskEngage: regulars only, capped, spaced, one channel at a time', async ({ page }) => {
    const r = await page.evaluate(() => {
      const now = Date.now();
      const P = OBR._shouldAskEngage;
      const DAY = 24 * 3600 * 1000;
      return {
        fresh: P({ opens: 1, days: 1 }, {}, now),
        regular: P({ opens: 5, days: 2 }, {}, now),
        oneBusyDay: P({ opens: 9, days: 1 }, {}, now),
        done: P({ opens: 9, days: 5 }, { done: true }, now),
        colophonUser: P({ opens: 9, days: 5 }, { colSeen: 1 }, now),
        capped: P({ opens: 9, days: 5 }, { asks: 2 }, now),
        tooSoon: P({ opens: 9, days: 5 }, { asks: 1, lastAsk: now - DAY }, now),
        spaced: P({ opens: 9, days: 5 }, { asks: 1, lastAsk: now - 91 * DAY }, now),
      };
    });
    expect(r).toEqual({
      fresh: false, regular: true, oneBusyDay: false, done: false,
      colophonUser: false, capped: false, tooSoon: false, spaced: true,
    });
  });

  test('the chip appears on a user close for an established profile, and the ask is recorded', async ({ page }) => {
    await resetEngagement(page);
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res)));
    await openReader(page);
    await page.evaluate(() => OBR.close()); // user-initiated close = the one ask moment
    await expect.poll(() => page.evaluate(() => {
      const h = document.getElementById('obr-engage-chip-host');
      return h ? (h.shadowRoot.querySelector('.msg')?.textContent || '') : '';
    })).toContain('Enjoying');
    // Recorded BEFORE showing — an ignored ask still counts toward the lifetime cap.
    const engage = await page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_engage', (d) => res(d.obr_engage || {}))));
    expect(engage.asks).toBe(1);
    expect(engage.lastAsk).toBeGreaterThan(0);
  });

  test('the chip\'s Share copies the chip-tagged invite and confirms in place', async ({ page }) => {
    await resetEngagement(page);
    await stubClipboard(page, true);
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res)));
    await openReader(page);
    await page.evaluate(() => OBR.close());
    await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-engage-chip-host'))).toBe(true);
    await page.evaluate(() => [...document.getElementById('obr-engage-chip-host').shadowRoot.querySelectorAll('button')]
      .find((b) => b.textContent === 'Share').click());
    await expect.poll(() => page.evaluate(() => window.__copied || '')).toContain('?ref=share-chip');
    expect(await page.evaluate(() =>
      document.getElementById('obr-engage-chip-host').shadowRoot.querySelector('.msg').textContent)).toContain('Invite copied');
    await expect.poll(() => engageDone(page)).toBe(true);
  });

  test('the chip\'s Share hands over the invite, selected, when the page refuses the clipboard', async ({ page }) => {
    await resetEngagement(page);
    await stubClipboard(page, false);
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res)));
    await openReader(page);
    await page.evaluate(() => OBR.close());
    await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-engage-chip-host'))).toBe(true);
    await page.evaluate(() => [...document.getElementById('obr-engage-chip-host').shadowRoot.querySelectorAll('button')]
      .find((b) => b.textContent === 'Share').click());
    await expect.poll(() => page.evaluate(() => {
      const root = document.getElementById('obr-engage-chip-host').shadowRoot;
      const f = root.querySelector('.obr-share-field');
      if (!f) return null;
      return { link: f.value.includes('?ref=share-chip'), focused: root.activeElement === f,
        selected: f.selectionStart === 0 && f.selectionEnd === f.value.length,
        closable: !!root.querySelector('.x') };
    })).toEqual({ link: true, focused: true, selected: true, closable: true });
  });

  test('a mode switch is not a dismissal — no chip on suppress:false closes', async ({ page }) => {
    await resetEngagement(page);
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res)));
    await openReader(page);
    await page.evaluate(() => OBR.close({ suppress: false })); // internal close path
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => !!document.getElementById('obr-engage-chip-host'))).toBe(false);
  });
});

const EDGE_FRAC = 0.28; // reader.js: the outer bands of the window that turn pages
const inBand = (x, vw) => x < vw * EDGE_FRAC || x > vw * (1 - EDGE_FRAC);

test.describe('picture viewer', () => {
  /** A point on the picture inside a page-turn band — where a click would otherwise turn the page. */
  const bandPoint = (r, vw) => ({ x: (r.left + r.right) / 2 < vw / 2 ? r.left + 3 : r.right - 3, y: (r.top + r.bottom) / 2 });

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); // instant turns; read when reader.js loads
    await gotoFixture(page, 'long-picture.html');
    await injectReader(page);
    await openReader(page);
  });

  async function openLong(page) {
    const vw = page.viewportSize().width;
    const r = await turnToPicture(page, 'Long infographic');
    expect(r.cut).toBe(true); // a click on a strip, which opens the whole picture
    const at = bandPoint(r, vw);
    expect(inBand(at.x, vw)).toBe(true); // otherwise this proves nothing about the band
    await page.mouse.move(at.x, at.y);
    expect((await readerPicture(page, 'Long infographic')).zoomable).toBe(true); // the zoom-in cursor
    const before = (await readState(page)).translateX;
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => zoomViewer(page).then((v) => v.open && v.loaded)).toBe(true);
    return before;
  }

  test('a long picture opens at its own width from inside the page-turn band, scrolls, and Esc returns to the same page', async ({ page }) => {
    const before = await openLong(page);
    const v = await zoomViewer(page);
    expect(v.src).toMatch(/long-picture\.svg$/);
    expect(v.long).toBe(true);
    expect(v.width).toBe(750); // its own width: neither the ~100px sliver nor enlarged
    expect((await readState(page)).translateX).toBe(before);

    // PageDown is the viewer's: it holds focus, can scroll, and the key reaches it with its
    // default (the browser's own scroll) intact, while the book does not turn. The scroll itself
    // is Chromium's and is not asserted: headless Chromium on a starved CPU drops keyboard
    // scrolls (ArrowDown, Space and PageDown alike) that nothing prevented.
    await page.evaluate(() => window.addEventListener('keydown', (e) => { window.__key = e; }, { capture: true, once: true }));
    await page.keyboard.press('PageDown');
    expect(await page.evaluate(() => {
      const z = document.getElementById('obr-host').shadowRoot.querySelector('.obr-zoom');
      return { focused: z.getRootNode().activeElement === z, prevented: window.__key.defaultPrevented,
        scrolls: getComputedStyle(z).overflowY === 'auto' && z.scrollHeight > z.clientHeight };
    })).toEqual({ focused: true, prevented: false, scrolls: true });
    expect((await readState(page)).translateX).toBe(before);
    await page.mouse.wheel(0, 600); // and it does scroll, while the book stays put
    await expect.poll(() => zoomViewer(page).then((z) => z.scrollTop)).toBeGreaterThan(0);
    expect((await readState(page)).translateX).toBe(before);

    await page.keyboard.press('Escape'); // closes the viewer, not the reader
    expect((await zoomViewer(page)).open).toBe(false);
    const s = await readState(page);
    expect(s.hostDisplay).not.toBe('none');
    expect(s.translateX).toBe(before);
  });

  test('a click on the viewer backdrop in the page-turn band closes it without turning the page', async ({ page }) => {
    const before = await openLong(page);
    const { width, height } = page.viewportSize();
    // The RIGHT band: the picture sits on the first spread, where a backward turn is a no-op
    // and would hide a click that leaked through to the page-turn handler. Inside the viewer's
    // client area: where scrollbars take room (Linux), the window's last pixels are its scrollbar.
    const inner = await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-zoom').clientWidth);
    expect(inner - 6).toBeGreaterThan(width * (1 - EDGE_FRAC));
    await page.mouse.click(inner - 6, Math.round(height / 2));
    expect((await zoomViewer(page)).open).toBe(false);
    expect((await readState(page)).translateX).toBe(before);
  });

  // A narrow long picture's strips sit centred in a box as wide as the page, so the space beside
  // them is that box: it hit the picture, and opened the viewer instead of turning the page.
  test('the empty margin beside a narrow picture\'s strips turns the page and shows no zoom cursor', async ({ page }) => {
    const vw = page.viewportSize().width;
    const r = await turnToPicture(page, 'Narrow long infographic');
    expect(r.cut).toBe(true);
    const at = { x: (r.left + r.right) / 2 < vw / 2 ? r.left - 15 : r.right + 15, y: (r.top + r.bottom) / 2 };
    expect(inBand(at.x, vw)).toBe(true);
    // The point is on the strips box itself, the element a click there lands on.
    expect(await page.evaluate(({ x, y }) => document.getElementById('obr-host').shadowRoot
      .elementFromPoint(x, y).classList.contains('obr-strips'), at)).toBe(true);
    await page.mouse.move(at.x, at.y);
    expect((await readerPicture(page, 'Narrow long infographic')).zoomable).toBe(false);
    const before = (await readState(page)).translateX;
    await page.mouse.click(at.x, at.y);
    expect((await zoomViewer(page)).open).toBe(false);
    expect((await readState(page)).translateX).not.toBe(before);
  });

  test('a picture already drawn at its own size still turns the page', async ({ page }) => {
    const vw = page.viewportSize().width;
    const r = await turnToPicture(page, 'Plain photo');
    expect(r.width).toBe(400); // drawn at its own size: the viewer would add nothing
    const at = bandPoint(r, vw);
    expect(inBand(at.x, vw)).toBe(true);
    await page.mouse.move(at.x, at.y);
    expect((await readerPicture(page, 'Plain photo')).zoomable).toBe(false);
    const before = (await readState(page)).translateX;
    await page.mouse.click(at.x, at.y);
    expect((await zoomViewer(page)).open).toBe(false);
    expect((await readState(page)).translateX).not.toBe(before);
  });

  test('a picture linked to a web page keeps its link, even though the viewer could enlarge it', async ({ page }) => {
    const r = await turnToPicture(page, 'Page-linked picture');
    expect(r.width).toBeLessThan(1200 / 1.15); // drawn small enough that only the link keeps it out of the viewer
    await Promise.all([
      page.waitForURL('**/elsewhere.html'),
      page.mouse.click((r.left + r.right) / 2, (r.top + r.bottom) / 2),
    ]);
  });

  // A modified click is the browser's: Cmd/Ctrl+click opens the link in a new tab, as anywhere.
  test('a Cmd/Ctrl-click on a picture linked to its own file opens a new tab, not the viewer', async ({ page, context }) => {
    await turnToPicture(page, 'Linked photo');
    const tab = context.waitForEvent('page');
    await page.locator('#obr-host').locator('img[alt="Linked photo"]').click({ modifiers: ['ControlOrMeta'] });
    expect((await tab).url()).toMatch(/\/photo-400\.png\?full$/);
    expect((await zoomViewer(page)).open).toBe(false);
  });

  test('a picture linked to its own file opens that file in the viewer instead of leaving the reader', async ({ page }) => {
    const r = await turnToPicture(page, 'Linked photo');
    const url = page.url();
    await page.mouse.click((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    await expect.poll(() => zoomViewer(page).then((v) => v.open && v.loaded)).toBe(true);
    const v = await zoomViewer(page);
    expect(v.src).toMatch(/\/photo-400\.png\?full$/); // the linked original, not the inline copy
    expect(v.long).toBe(false);
    expect(v.width).toBe(400);
    expect(page.url()).toBe(url);
  });
});

// A plate's box is the whole page and object-fit paints the picture inside it. A near-square
// picture on a narrower page paints at the page's width and leaves an empty band above and
// below, inside its own box: that band hit the picture and opened the viewer.
test.describe('picture viewer on a letterboxed plate', () => {
  test('the empty band above a plated picture turns the page; the picture itself opens the viewer', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoFixture(page, 'letterbox-plates.html');
    await injectReader(page);
    await openReader(page);
    const vw = page.viewportSize().width;
    const r = await turnToPicture(page, 'Square 1');
    const band = (r.bottom - r.top - r.width * 1000 / 900) / 2; // square-plate.svg is 900x1000
    expect(band).toBeGreaterThan(30); // otherwise there is no letterbox to click
    const x = (r.left + r.right) / 2 < vw / 2 ? r.left + 5 : r.right - 5;
    expect(inBand(x, vw)).toBe(true);
    const margin = { x, y: r.top + band / 2 }, picture = { x, y: (r.top + r.bottom) / 2 };

    await page.mouse.move(picture.x, picture.y);
    expect((await readerPicture(page, 'Square 1')).zoomable).toBe(true);
    await page.mouse.move(margin.x, margin.y);
    expect((await readerPicture(page, 'Square 1')).zoomable).toBe(false);

    const before = (await readState(page)).translateX;
    await page.mouse.click(picture.x, picture.y);
    await expect.poll(() => zoomViewer(page).then((v) => v.open)).toBe(true);
    await page.keyboard.press('Escape');
    expect((await readState(page)).translateX).toBe(before);
    await page.mouse.click(margin.x, margin.y);
    expect((await zoomViewer(page)).open).toBe(false);
    expect((await readState(page)).translateX).not.toBe(before);
  });
});

// MediaWiki links every picture to its file's DESCRIPTION PAGE (/wiki/File:X.jpg), a URL that
// only ends like an image. Taken for the picture's own file, it made every Wikipedia picture
// "zoomable" whatever its size, opened a viewer with nothing larger to show, and fetched an HTML
// page as an image.
test.describe('picture viewer on a wiki', () => {
  test('a picture linked to a MediaWiki file page keeps its link and is not zoomable', async ({ page }) => {
    await gotoFixture(page, 'wiki-picture.html');
    await injectReader(page);
    await openReader(page);
    const r = await turnToPicture(page, 'Wiki-linked photo');
    expect(r.zoomable).toBe(false);
    await Promise.all([
      page.waitForURL('**/wiki/File:Wiki_photo.jpg'),
      page.mouse.click((r.left + r.right) / 2, (r.top + r.bottom) / 2),
    ]);
  });
});

test.describe('long pictures cut into page-height strips', () => {
  const OVERLAP = 24; // reader.js STRIP_OVERLAP: repeated at each cut

  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'long-picture.html');
    await injectReader(page);
    await openReader(page);
  });

  /** A picture as the reader draws it: whole, or cut — and then each strip's page, size, and
   *  the band of the file it shows. */
  const drawn = (page, alt) => page.evaluate((alt) => {
    const root = document.getElementById('obr-host').shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const colW = parseFloat(pages.style.columnWidth), gap = parseFloat(pages.style.columnGap) || 0;
    const colH = parseFloat(pages.style.getPropertyValue('--obr-colh'));
    const whole = !!root.querySelector(`.obr-content img[alt="${alt}"]`);
    const box = root.querySelector(`.obr-content .obr-strips[aria-label="${alt}"]`);
    if (!box) return { cut: false, whole, colW, colH, strips: [] };
    const p = pages.getBoundingClientRect();
    const strips = [...box.children].map((el) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return { page: Math.round((r.left - p.left) / (colW + gap)), top: Math.round(r.top - p.top),
        w: r.width, h: r.height, from: -parseFloat(cs.backgroundPositionY), file: cs.backgroundImage };
    });
    return { cut: true, whole, colW, colH, strips };
  }, alt);

  test('a long picture is cut into strips a page tall, one per page, each repeating the last 24px of the one before', async ({ page }) => {
    const d = await drawn(page, 'Long infographic');
    expect(d.cut).toBe(true);
    expect(d.whole).toBe(false);
    const width = Math.min(d.colW, 750), height = width * 4600 / 750;
    expect(d.strips.length).toBeGreaterThan(2);
    d.strips.forEach((s, k) => {
      expect(s.w).toBeCloseTo(width, 0);
      expect(s.top).toBe(0);                           // each starts at the top of its page...
      expect(s.page).toBe(d.strips[0].page + k);       // ...one page each, in order
      expect(s.from).toBeCloseTo(k * (d.colH - OVERLAP), 0); // and shows the band after the last, less the repeat
      expect(s.file).toContain('long-picture.svg');
    });
    // Every strip but the last fills its page, so no page inside the picture is part-blank...
    d.strips.slice(0, -1).forEach((s) => expect(s.h).toBeCloseTo(d.colH, 0));
    // ...and the last ends exactly where the picture does: nothing lost off the end.
    const last = d.strips[d.strips.length - 1];
    expect(last.from + last.h).toBeCloseTo(height, 0);
  });

  test('never enlarged: a long picture narrower than the page is cut at its own width', async ({ page }) => {
    const d = await drawn(page, 'Narrow long infographic');
    expect(d.colW).toBeGreaterThan(300); // otherwise this proves nothing about enlarging
    expect(d.cut).toBe(true);
    d.strips.forEach((s) => expect(s.w).toBeCloseTo(300, 0));
  });

  test('a picture under 3:1 stays whole, however many pages tall it would be', async ({ page }) => {
    const d = await drawn(page, 'Tall photo');
    // Taller than two pages at page width, so only the 3:1 rule keeps it whole.
    expect(Math.min(d.colW, 600) * 1700 / 600).toBeGreaterThan(2 * d.colH);
    expect(d.cut).toBe(false);
    expect(d.whole).toBe(true);
  });

  test('the cut follows the window: a taller one re-cuts it, a tall enough one puts the picture back whole', async ({ page }) => {
    const before = (await drawn(page, 'Long infographic')).strips.length;
    await page.setViewportSize({ width: 1280, height: 1100 });
    await expect.poll(() => drawn(page, 'Long infographic').then((d) => d.colH > 1000 && d.cut
      && d.strips.every((s) => s.h <= d.colH + 0.5))).toBe(true);
    expect((await drawn(page, 'Long infographic')).strips.length).toBeLessThan(before);
    // Under two pages tall at this window: no longer a long picture, so back in one piece.
    await page.setViewportSize({ width: 1280, height: 2000 });
    await expect.poll(() => drawn(page, 'Long infographic').then((d) => !d.cut && d.whole)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => drawn(page, 'Long infographic').then((d) => d.strips.length)).toBe(before);
  });

  /** Strips one per page, each from the top of its page: what a reader sees when a cut picture
   *  flows freely, and what a one-page box around it would break. */
  const onePerPage = (d) => d.strips.every((s, k) => s.top === 0 && s.page === d.strips[0].page + k);

  test('strips fit the box they stand in: inside a list item they take the item\'s width, not the page\'s', async ({ page }) => {
    const d = await drawn(page, 'Listed long infographic');
    const item = await page.evaluate(() => {
      const li = document.getElementById('obr-host').shadowRoot
        .querySelector('.obr-strips[aria-label="Listed long infographic"]').closest('li');
      const cs = getComputedStyle(li);
      return li.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    });
    expect(item).toBeLessThan(d.colW); // otherwise this proves nothing
    expect(d.cut).toBe(true);
    d.strips.forEach((s) => expect(s.w).toBeLessThanOrEqual(item + 0.5));
  });

  test('a long picture is cut only once its file arrives, never on its size attributes', async ({ page }) => {
    // beforeEach registered the shims via addInitScript, which re-run on this navigation; stop at
    // DOMContentLoaded so the reader opens while the file is still on its way. The file is HELD
    // until the early look is done: a timed delay alone loses the race on a slow machine.
    let release, caught = 0;
    const held = new Promise((r) => { release = r; });
    await page.route(/long-picture\.svg\?delay=/, async (route) => { caught += 1; await held; await route.continue(); });
    await page.goto('/long-picture-late.html', { waitUntil: 'domcontentloaded' });
    await injectReader(page);
    await openReader(page);
    const early = await drawn(page, 'Late long infographic'); // its attributes alone qualify it
    expect(early.whole).toBe(true);
    expect(early.cut).toBe(false);
    expect(caught).toBeGreaterThan(0); // the file really was held, not merely late
    release();
    await expect.poll(() => drawn(page, 'Late long infographic').then((d) => d.cut), { timeout: 10_000 }).toBe(true);
    expect(onePerPage(await drawn(page, 'Late long infographic'))).toBe(true);
  });

  test('a picture plated at one window and cut at another sheds its one-page box', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 2000 });
    await gotoFixture(page, 'long-picture-run.html');
    await injectReader(page);
    await openReader(page);
    expect((await drawn(page, 'Part one')).whole).toBe(true); // under two pages tall here, so plated
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => drawn(page, 'Part one').then((d) => d.cut)).toBe(true);
    expect(onePerPage(await drawn(page, 'Part one'))).toBe(true);
    expect(onePerPage(await drawn(page, 'Part two'))).toBe(true);
  });

  test('a figure holding a cut picture and a photo is never squeezed into one page', async ({ page }) => {
    await gotoFixture(page, 'long-picture-run.html');
    await injectReader(page);
    await openReader(page);
    const d = await drawn(page, 'Part three');
    expect(d.cut).toBe(true);
    expect(onePerPage(d)).toBe(true);
  });

  test('switching the setting off puts a cut picture back whole while the reader is open, and on cuts it again', async ({ page }) => {
    expect((await drawn(page, 'Long infographic')).cut).toBe(true);
    await seedSettings(page, { splitLongPictures: false }); // what the Options page writes; the open reader applies it live
    await expect.poll(() => drawn(page, 'Long infographic').then((d) => !d.cut && d.whole)).toBe(true);
    await seedSettings(page, { splitLongPictures: true });
    await expect.poll(() => drawn(page, 'Long infographic').then((d) => d.cut)).toBe(true);
  });

  test('a long graphic in stacked parts reads on from part to part, and the photo after it keeps its page', async ({ page }) => {
    await gotoFixture(page, 'long-picture-run.html');
    await injectReader(page); // beforeEach injected into the previous page; this is a fresh document
    await openReader(page);
    const one = await drawn(page, 'Part one'), two = await drawn(page, 'Part two');
    expect(one.cut && two.cut).toBe(true); // a run is cut too: plating it would be the sliver again
    expect(two.strips[0].page).toBe(one.strips[one.strips.length - 1].page + 1);
    // The photo is a plate only while a cut picture still counts as its neighbour in the run.
    const frac = await page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const colH = parseFloat(root.querySelector('.obr-pages').style.getPropertyValue('--obr-colh'));
      const img = root.querySelector('.obr-content img[alt="Platform photo"]');
      const r = img.getBoundingClientRect();
      return Math.min(r.height, r.width * img.naturalHeight / img.naturalWidth, img.naturalHeight) / colH;
    });
    expect(frac).toBeGreaterThan(0.9); // a whole page, not the 72% cap
  });
});

/* ---------------------------------------------------------------- status pill geometry
 * The defect this replaced: two status bars floating bottom-centre over the article, each
 * unaware of the other. The pill's whole claim is a place, so the test is the geometry, taken
 * with the LONGEST state (auto-opened AND reading a saved pick) and the chrome up, at a wide
 * two-page window, the width where the centred footer row comes closest to the left corner,
 * and a phone. */
test.describe('status pill placement', () => {
  for (const [w, h] of [[1280, 800], [900, 700], [412, 915]]) {
    test(`covers no text and no footer item at ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await gotoArticle(page);
      await injectReader(page);
      await page.evaluate(() => OBR.savePick(OBR.normalizeHost(location.href), 'article'));
      await page.evaluate(() => OBR.open({ trigger: 'auto' }));
      await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
      const st = await readStatus(page);
      // Positive landmark: both states are in the label, so the widest pill is the one measured.
      expect(st.shown).toBe(true);
      expect(st.label).toContain('Saved pick');
      expect(st.label).toContain('Opened automatically');
      await holdReaderChrome(page);
      // The footer slides in with the chrome; measured mid-slide it would sit below the window
      // and clear the pill whatever the layout did.
      await expect.poll(() => page.evaluate(() => Math.round(document.getElementById('obr-host')
        .shadowRoot.querySelector('.obr-footer').getBoundingClientRect().bottom))).toBe(h);
      const g = await page.evaluate(() => {
        const sr = document.getElementById('obr-host').shadowRoot;
        const box = (sel) => {
          const r = sr.querySelector(sel).getBoundingClientRect();
          return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width };
        };
        return { pill: box('.obr-status-pill'), text: box('.obr-viewport'),
          indicator: box('.obr-indicator'), hint: box('.obr-hint') };
      });
      const meets = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
      expect(meets(g.pill, g.text)).toBe(false);
      expect(meets(g.pill, g.indicator)).toBe(false);
      if (g.hint.w > 0) expect(meets(g.pill, g.hint)).toBe(false);
      expect(g.indicator.r).toBeLessThanOrEqual(w); // the page count is not pushed off-screen
    });
  }
});

/* ------------------------------------------------------------ the letter shortcuts */

test.describe('letter shortcuts', () => {
  const spread = (page) => page.evaluate(() => OBR._diagReader().spread);
  const picking = (page) => page.evaluate(() => {
    const h = document.getElementById('obr-host');
    return h.style.display === 'none'; // the picker hides the reader to show the page
  });

  test('L and J turn to the next and the previous page, in either case', async ({ page }) => {
    await openReader(page);
    await page.keyboard.press('l');
    expect(await spread(page)).toBe(1);
    await page.keyboard.press('Shift+L');
    expect(await spread(page)).toBe(2);
    await page.keyboard.press('Shift+J');
    expect(await spread(page)).toBe(1);
    await page.keyboard.press('j');
    expect(await spread(page)).toBe(0);
  });

  test('I starts picking a block, and Esc brings the reader back', async ({ page }) => {
    await openReader(page);
    expect(await picking(page)).toBe(false);
    await page.keyboard.press('i');
    expect(await picking(page)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await picking(page)).toBe(false);
  });

  test('a letter with Ctrl, Alt or Cmd held is left to the browser', async ({ page }) => {
    await openReader(page);
    // Dispatched, not pressed: the browser itself would act on Ctrl+L or Cmd+H.
    const taken = await page.evaluate(() => ['ctrlKey', 'altKey', 'metaKey'].flatMap((mod) =>
      ['i', 'h', 'v', 'j', 'l'].filter((key) => !document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key, [mod]: true, bubbles: true, cancelable: true, composed: true })))));
    expect(taken).toEqual([]);
    expect(await spread(page)).toBe(0);
    expect(await picking(page)).toBe(false);
  });

  test('the letters are typed, not obeyed, while focus is in a field', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend',
        '<input id="t-input"><textarea id="t-area"></textarea><select id="t-select"><option>a</option></select><div id="t-edit" contenteditable="true"><b>x</b></div>');
    });
    for (const id of ['t-input', 't-area', 't-select', 't-edit']) {
      await page.evaluate((i) => document.getElementById(i).focus(), id);
      expect(await page.evaluate(() => document.activeElement.id)).toBe(id); // the premise
      for (const key of ['l', 'v', 'h', 'i']) await page.keyboard.press(key);
      expect(await spread(page)).toBe(0);
      expect(await picking(page)).toBe(false);
    }
    expect(await page.evaluate(() => document.getElementById('t-input').value)).toBe('lvhi');
    expect(await page.evaluate(() => document.getElementById('t-area').value)).toBe('lvhi');
    // Nor does a letter of another script stand for the Latin one on its key: this one sits on T.
    const typed = await page.evaluate(() => {
      const field = document.getElementById('t-input');
      field.focus();
      return field.dispatchEvent(new KeyboardEvent('keydown', { key: 'е', code: 'KeyT', bubbles: true, cancelable: true, composed: true }));
    });
    expect(typed).toBe(true);
    // Focus gone from the field, the same key turns the page.
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('l');
    expect(await spread(page)).toBe(1);
  });

  test('the letters still work with focus on a control that takes no text, and it keeps its own keys', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      for (const type of ['checkbox', 'radio', 'range', 'button', 'submit'])
        document.body.insertAdjacentHTML('beforeend', `<input type="${type}" id="t-${type}">`);
    });
    for (const type of ['checkbox', 'radio', 'range', 'button', 'submit']) {
      await page.evaluate((t) => document.getElementById('t-' + t).focus(), type);
      await page.keyboard.press('l');
      expect(await spread(page), type).toBe(1);
      await page.keyboard.press('j');
      expect(await spread(page), type).toBe(0);
    }
    // Aa's width slider: the letters turn the page, the arrows still move the slider.
    await holdReaderChrome(page);
    await clickInReader(page, '[data-pop="type"]');
    const slider = page.locator('#obr-host >> .obr-width');
    await slider.focus();
    await page.keyboard.press('l');
    expect(await spread(page)).toBe(1);
    const width = await slider.inputValue();
    await page.keyboard.press('ArrowLeft');
    expect(await slider.inputValue()).not.toBe(width);
  });

  test('a key with no Latin letter on it goes by its place on the keyboard, for every letter', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      window.__acts = [];
      OBR.toggleFullscreen = () => window.__acts.push('fullscreen');
      const de = document.documentElement, append = de.appendChild;
      de.appendChild = function (n) {
        const ret = append.call(this, n);
        if (n.tagName === 'IFRAME') { window.__acts.push('print'); n.contentWindow.print = () => {}; }
        return ret;
      };
    });
    const press = (key, code, mods = {}) => page.evaluate((init) => { document.body.dispatchEvent(
      new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, composed: true })); }, { key, code, ...mods });
    const acts = () => page.evaluate(() => window.__acts);
    const theme = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').className);

    // A Latin letter is what it says, wherever it sits, and Option + a letter types a symbol.
    await press('n', 'KeyL');
    await press('π', 'KeyP', { altKey: true });
    expect(await spread(page)).toBe(0);
    expect(await acts()).toEqual([]);

    await press('д', 'KeyL'); // Russian
    expect(await spread(page)).toBe(1);
    await press('ㅓ', 'KeyJ'); // Korean
    expect(await spread(page)).toBe(0);
    const before = await theme();
    await press('е', 'KeyT');
    expect(await theme()).not.toBe(before);
    await press('а', 'KeyF');
    await press('з', 'KeyP');
    expect(await acts()).toEqual(['fullscreen', 'print']);
    await press('ı', 'KeyI'); // Turkish
    expect(await picking(page)).toBe(true);
  });

  test('a named key, an accented Latin letter and an AltGr symbol are what they say, wherever they sit', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => { window.__full = 0; OBR.toggleFullscreen = () => { window.__full++; }; });
    const press = (key, code, mods = {}) => page.evaluate((init) => !document.body.dispatchEvent(
      new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, composed: true })), { key, code, ...mods });
    const theme = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').className);
    // A layout can put the arrows and Esc on letter keys (Neo).
    await press('ArrowRight', 'KeyF');
    expect(await page.evaluate(() => window.__full)).toBe(0);
    expect(await spread(page)).toBe(1);
    await press('ArrowUp', 'KeyI');
    expect(await picking(page)).toBe(false);
    expect(await spread(page)).toBe(0);
    const before = await theme();
    expect(await press('è', 'KeyT')).toBe(false); // French BÉPO
    expect(await theme()).toBe(before);
    expect(await press('ґ', 'KeyL', { modifierAltGraph: true })).toBe(false);
    expect(await press('→', 'KeyL')).toBe(false);
    expect(await press('Dead', 'KeyL')).toBe(false);
    expect(await spread(page)).toBe(0);
    // Autofill sends a keydown that is not a KeyboardEvent: no key, no modifiers to ask about.
    const thrown = [];
    page.on('pageerror', (err) => thrown.push(err.message));
    await page.evaluate(() => { document.body.dispatchEvent(new Event('keydown', { bubbles: true, composed: true })); });
    expect(await press('z', 'KeyZ')).toBe(false); // a round trip, so an error above has arrived
    expect(thrown).toEqual([]);
    await press('Escape', 'KeyV');
    expect(await page.evaluate(() => OBR._diagReader().active)).toBe(false);
  });

  test('the page underneath never sees a letter the reader used', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      window.__seen = [];
      // Both the focused shadow host and the page body bubble to document.
      document.addEventListener('keydown', (e) => window.__seen.push(e.key));
    });
    for (const key of ['l', 'j', 'z']) await page.keyboard.press(key);
    expect(await page.evaluate(() => window.__seen)).toEqual(['z']);
  });
});

/* ------------------------------------------- bold, italic and underline from styles */

test.describe('emphasis set with inline styles', () => {
  // Each paragraph's emphasised text by kind: what a <strong>, <em> or <u> in it holds.
  const kept = (page) => page.evaluate(() => {
    const root = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    const texts = (el, sel) => [...el.querySelectorAll(sel)].map((n) => n.textContent.trim());
    return Object.fromEntries(['lead', 'bold', 'weights', 'italic', 'underline', 'joined', 'link', 'whole-heading', 'code']
      .map((id) => [id, root.querySelector('#' + id)]).map(([id, el]) => [id, el && {
        text: el.textContent, strong: texts(el, 'strong, b'), em: texts(el, 'em, i'), u: texts(el, 'u') }]));
  });
  const openEmphasis = async (page, change) => {
    await gotoFixture(page, 'inline-emphasis.html');
    if (change) await page.evaluate(change);
    await injectReader(page);
    await openReader(page);
  };

  test('bold, italic and underline survive the extraction', async ({ page }) => {
    await openEmphasis(page);
    const k = await kept(page);
    expect(k.bold.strong).toEqual(['feed the soil']);
    expect(k.weights.strong).toEqual(['six hundred', 'leans on', 'at all']); // not 500, not the part set back to normal
    expect(k.italic.em).toEqual(['comfrey tea', 'nettle water']);
    expect(k.underline.u).toEqual(['write the date on every one', 'the variety as well']);
    // Readability folds a wrapper into its only child, copying the wrapper's attributes over it.
    expect(k.lead.strong).toEqual([k.lead.text.trim()]);
    // Shown so, not only marked so. No colour comes along.
    const look = await page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const word = root.querySelector('#bold strong'), para = root.querySelector('#bold');
      return { weight: Number(getComputedStyle(word).fontWeight), sameColour: getComputedStyle(word).color === getComputedStyle(para).color,
        slant: getComputedStyle(root.querySelector('#italic em')).fontStyle, notes: /data-obr-em/.test(root.querySelector('.obr-content').innerHTML) };
    });
    expect(look).toEqual({ weight: 700, sameColour: true, slant: 'italic', notes: false });
  });

  test('a link keeps the reader\'s own style, a heading its own, and code its text', async ({ page }) => {
    await openEmphasis(page);
    const k = await kept(page);
    expect(k.link).toMatchObject({ strong: [], em: [], u: ['a', 'indoors'] }); // the underline stops at the link
    expect(k['whole-heading']).toMatchObject({ strong: [], em: [], u: [] });
    expect(k.code).toMatchObject({ strong: [] });
  });

  test('an underline or italic on the page\'s own bold tag stays when it joins the bold around it', async ({ page }) => {
    await openEmphasis(page, () => {
      document.getElementById('bold').innerHTML = '<span style="font-weight: bold">Warning: <strong style="text-decoration: underline">do not</strong> open</span> '
        + 'the cold frame at night, <strong style="font-style: italic">not once</strong><span style="font-weight: bold"> before June</span>, however warm the afternoon was and whatever the neighbours are doing with theirs.';
    });
    const k = await kept(page);
    expect(k.bold.strong).toEqual(['Warning: do not open', 'not once before June']);
    expect(k.bold.u).toEqual(['do not']);
    expect(k.bold.em).toEqual(['not once']);
  });

  test('a style on most of the text is the page\'s own look, not emphasis', async ({ page }) => {
    // Bold throughout, one paragraph at a time; the italics stay the exception they were.
    await openEmphasis(page, () => document.querySelectorAll('#story p').forEach((p) => { p.style.fontWeight = 'bold'; }));
    const k = await kept(page);
    expect(k.bold.strong).toEqual([]);
    expect(k.weights.strong).toEqual([]);
    expect(k.joined.strong).toEqual(['warm soil']); // the page's own tag is not touched
    expect(k.italic.em).toEqual(['comfrey tea', 'nettle water']);
  });

  test('print and the Markdown export carry the emphasis, neighbouring runs as one', async ({ page }) => {
    await openEmphasis(page);
    const out = await page.evaluate(async () => {
      let blob = null;
      OBR.saveBlob = (b) => { blob = b; };
      document.getElementById('obr-host').shadowRoot.querySelector('[data-act="markdown"]').click();
      const de = document.documentElement, append = de.appendChild;
      const printing = new Promise((resolve) => {
        de.appendChild = function (n) {
          const ret = append.call(this, n);
          if (n.tagName === 'IFRAME') n.contentWindow.print = () => resolve(n.contentDocument.body.innerHTML);
          return ret;
        };
      });
      try { OBR.printReader(); } finally { de.appendChild = append; }
      return { md: await blob.text(), printed: await printing };
    });
    expect(out.md).toContain('The first rule is simple: **feed the soil**, and');
    expect(out.md).toContain('swear by *comfrey tea* and others by *nettle water*');
    expect(out.md).toContain('Seeds want **warm soil and patience, always**, which'); // never **a****b**
    expect(out.md).toContain('runs `if dry` and');
    expect(out.printed).toMatch(/<strong>.*feed the soil.*<\/strong>/);
    expect(out.printed).toMatch(/<em>.*comfrey tea.*<\/em>/);
    expect(out.printed).toMatch(/<u>.*write the date on every one.*<\/u>/);
  });
});

/* ------------------------------------------------- quotes a page draws with a left bar */

test.describe('a quote drawn only with a left bar', () => {
  const openBars = async (page, change) => {
    await gotoFixture(page, 'bar-quotes.html');
    if (change) await page.evaluate(change);
    await injectReader(page);
    await openReader(page);
  };
  // How many quotes each element of the fixture stands in (or is), by id; null when the reader
  // does not show it at all.
  const depths = (page, prefix) => page.evaluate((pre) => {
    const content = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    return Object.fromEntries([...document.querySelectorAll(`[id^="${pre}"]`)].map(({ id }) => {
      let n = 0;
      const el = content.querySelector('#' + id);
      for (let q = el && el.closest('blockquote'); q; q = q.parentElement.closest('blockquote')) n++;
      return [id, el ? n + el.querySelectorAll('blockquote').length : null];
    }));
  }, prefix);

  test('becomes one quote, with the reader\'s own bar beside it', async ({ page }) => {
    await openBars(page);
    expect(await depths(page, 'q-')).toEqual({
      'q-two': 1,   // paragraphs in a <section>
      'q-lines': 1, // short lines, none ending in a full stop
      'q-one': 1,   // one short sentence, in a <div> Readability drops
      'q-para': 1,  // the bar on the paragraph itself, in the longhand properties
      'q-text': 1,  // a <div> with bare text and inline tags
      'q-run': 1, 'q-run-2': 1, 'q-run-3': 1, 'q-run-4': 1, // a bar on each line and no box round them
      'q-outer': 1, 'q-inner': 1, // a bar inside a quote adds no second one
    });
    const look = await page.evaluate(() => {
      const content = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      const cs = getComputedStyle(content.querySelector('#q-two blockquote'));
      return { bar: cs.borderLeftStyle + ' ' + cs.borderLeftWidth, top: cs.borderTopWidth,
        run: content.querySelector('#q-run').closest('blockquote').textContent.trim().split(/\s*\n\s*/).length,
        inLine: content.querySelectorAll('p blockquote').length };
    });
    expect(look).toEqual({ bar: 'solid 3px', top: '0px', run: 4, inLine: 0 }); // never part of a line
  });

  test('anything else with a bar stays what it is', async ({ page }) => {
    await openBars(page);
    expect(await depths(page, 'no-')).toEqual({
      'no-heading': 0,    // a heading
      'no-title': 0,      // a short title line
      'no-long-title': 0, // a title of more than thirty characters
      'no-stack': 0,      // a number, a title and its translation
      'no-chapter': 0,    // a part of the article, heading and all
      'no-card': 0,       // a border on every side
      'no-accent': 0,     // the same, thicker on the left
      'no-both': 0,       // a bar on both sides
      'no-pre': 0, 'no-listing': 0, 'no-code': 0, // code
      'no-table': 0, 'no-cell': 0, 'no-in-cell': 0,
      'no-in-quote': 1,   // the page's own <blockquote>, and no other
      'no-links': 0,      // a menu of links
      'no-clear': 0, 'no-alpha': 0, // a transparent bar
      'no-width': 0, 'no-line': 0,  // no bar at all
    });
  });

  test('a box round most of the article is a column, not a quote, and a quote inside it is still one', async ({ page }) => {
    await openBars(page, () => {
      const story = document.getElementById('story'), column = document.createElement('section');
      column.id = 'no-column';
      column.style.borderLeft = '2px solid #ccc';
      // No heading or table in it: only its size says what it is.
      story.querySelectorAll('h2, h3, table, pre, blockquote, [id^="no-"]').forEach((n) => n.remove());
      column.append(...[...story.children].slice(1));
      story.append(column);
    });
    const d = await depths(page, 'q-');
    expect(d['q-two']).toBe(1);
    expect(d['q-one']).toBe(1);
    const outside = await page.evaluate(() => [...document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content p')]
      .filter((p) => !p.closest('blockquote')).length);
    expect(outside).toBeGreaterThan(5);
  });

  // The article with `html` in the middle of it (or nothing else in it), and `after` below it on the
  // page, read whole: the quotes, and all the words.
  const readMade = async (page, html, alone, after = '') => {
    await page.route('**/made.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made</title></head><body><article><h1>The Lamp Room</h1>${
        alone ? html : FILLER.repeat(3) + html + FILLER.repeat(3)}</article>${after}</body></html>` }));
    await gotoFixture(page, 'made.html');
    await injectReader(page);
    await openReader(page);
    await page.unroute('**/made.html');
    return page.evaluate(() => {
      const content = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
      const words = (el) => el.textContent.replace(/\s+/g, ' ').trim();
      return { quotes: [...content.querySelectorAll('blockquote')].map(words), text: words(content).replace(/ /g, '') };
    });
  };
  const FILLER = '<p>The boat comes on the first dry day of the month, and the keeper counts every crate twice before signing for it, because the board has never once believed him about the oil.</p>';
  const BAR = 'style="border-left: 3px solid #999"';

  const LINK = '<a href="/crane">Read also: why the harbour sold its old crane for scrap</a>';
  const SAID = 'The board never answered, and the keeper did not ask twice.';
  for (const [what, html, alone] of [
    ['a link beside a paragraph', `<div><div ${BAR}>${LINK}</div><p>${SAID}</p></div>`],
    ['a link beside bare text', `<div><div ${BAR}>${LINK}</div>${SAID}</div>`],
    ['a link after its label', `<div><div ${BAR}><strong>Read also:</strong> ${LINK}</div><p>${SAID}</p></div>`],
    // Read only when the page has little else, so this one is the whole article.
    ['a class Readability holds against a box', `<div class="post-comment" ${BAR}><span>The board met.<br><br>${SAID}</span> ${FILLER.slice(3, -4)} ${FILLER.slice(3, -4)}</div><blockquote><div>So it was, before the crane.</div></blockquote>`, true],
    ['a class it takes for share buttons', `<div class="share" ${BAR}>${SAID}</div>`],
  ]) {
    test(`a bar costs the article no words: ${what}`, async ({ page }) => {
      const plain = await readMade(page, html.replace(BAR, ''), alone);
      expect(plain.text).toContain(SAID.replace(/ /g, '')); // the words are there to lose
      expect((await readMade(page, html, alone)).text).toBe(plain.text);
    });
  }

  test('bars down most of an article are its look: no quotes, on many boxes as on one', async ({ page }) => {
    const barred = (tag, inside) => `<${tag} ${BAR}>${inside}</${tag}>`, prose = FILLER.slice(3, -4);
    for (const html of [
      ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n) => barred('p', `${n}. ${prose}`)).join(''),
      barred('section', FILLER.repeat(2)).repeat(3),
      ['One', 'Two', 'Three'].map((h) => `<h2>${h}</h2>` + barred('div', FILLER.repeat(2))).join(''),
    ]) expect((await readMade(page, html, true)).quotes).toEqual([]);
  });

  test('a quote is whole or not there: line breaks in a <span>, a picture in the line, a bar on every line', async ({ page }) => {
    const all = 'We had fog for eleven days, and the bell. On the twelfth I heard a gull.';
    const halves = '<span>We had fog for eleven days, and the bell.<br><br> On the twelfth I heard a gull.</span>';
    for (const [html, quote] of [
      [`<div ${BAR}>${halves}</div>`, all],
      [`<p ${BAR}>${halves}</p>`, all],
      [`<div ${BAR}>We had fog for eleven days, <img src="/icons/icon16.png" width="16" height="16" alt="">and the bell.</div>`, 'We had fog for eleven days, and the bell.'],
      [`<div ${BAR}><p>We had fog for eleven days.</p><!-- second half --><p>On the twelfth I heard a gull.</p></div>`,
        'We had fog for eleven days.On the twelfth I heard a gull.'],
      [`<p ${BAR}>We had fog for eleven days.</p><!-- second half --><p ${BAR}>On the twelfth I heard a gull.</p>`,
        'We had fog for eleven days.On the twelfth I heard a gull.'],
      [['We had fog for eleven days.', 'Why?', 'Nobody ever told us.', '— The keeper'].map((t) => `<div ${BAR}>${t}</div>`).join('\n'),
        'We had fog for eleven days. Why? Nobody ever told us. — The keeper'],
    ]) expect((await readMade(page, html)).quotes).toEqual([quote]);
  });

  test('a sentence is told by its full stop in any script, and a section number is not one', async ({ page }) => {
    const lines = {
      '등대는 아무 말도 하지 않는다.': 1, 'لا أحد يخبرك أن الضوء صاخب.': 1, 'The harbour light was last lit in 1987.': 1,
      'They heard it first at the BBC.': 1, 'Nobody tells you that the light is loud.<sup>[1]</sup>': 1, 'Nobody.': 1,
      '3.': 0, 'IV.': 0, 'A.': 0, 'Chapter 3.': 0, 'To be continued...': 0,
    };
    const got = {};
    for (const line of Object.keys(lines)) got[line] = (await readMade(page, `<div ${BAR}><p>${line}</p></div>`)).quotes.length;
    expect(got).toEqual(lines);
  });

  test('a paragraph with the same words as a barred one is not made a quote', async ({ page }) => {
    expect((await readMade(page, `<p>${SAID}</p>${FILLER}<div ${BAR}><p>${SAID}</p></div>`)).quotes).toEqual([]);
    expect((await readMade(page, `<div ${BAR}><p>${SAID}</p></div>${FILLER}<p>And so it went. ${SAID}</p>`)).quotes).toEqual([SAID]);
  });

  const COPY = `<div ${BAR}>${SAID}</div>`;
  for (const [where, after] of [
    ['a reader comment', `<div class="comments"><div class="comment">${COPY}<p>So true.</p></div></div>`],
    ['an <aside>', `<aside>${COPY}</aside>`],
    ['a <footer>', `<footer>${COPY}</footer>`],
    ['a hidden box', `<div style="display: none">${COPY}</div>`],
  ]) {
    test(`the author's own paragraph is not made a quote by a barred copy of it in ${where}`, async ({ page }) => {
      const read = await readMade(page, `<p>${SAID}</p>`, false, after);
      expect(read.text.split(SAID.replace(/ /g, '')).length - 1).toBe(1); // only the author's is read
      expect(read.quotes).toEqual([]);
    });
  }

  // The quotes, and what the section's label and the picture's caption stand in.
  const shape = (page) => page.evaluate(() => {
    const content = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
    const label = content.querySelector('summary'), caption = content.querySelector('figcaption');
    return { quotes: content.querySelectorAll('blockquote').length,
      label: label && label.parentElement.localName + ' in ' + label.parentElement.parentElement.localName, caption: caption && caption.parentElement.localName };
  });
  const PICTURE = '<img src="/icons/icon128.png" width="400" height="300" alt="">';

  test('a barred section keeps its label, and a barred picture its caption', async ({ page }) => {
    await readMade(page, `<div ${BAR}><details><summary>What the board said</summary><p>${SAID}</p></details></div>`);
    expect(await shape(page)).toEqual({ quotes: 1, label: 'details in blockquote', caption: null });
    await readMade(page, `<div ${BAR}><figure>${PICTURE}<figcaption>${SAID}</figcaption></figure></div>`);
    expect(await shape(page)).toEqual({ quotes: 0, label: null, caption: 'figure' });
  });

  test('a bar inside a caption is the caption\'s look, not a quote', async ({ page }) => {
    await readMade(page, `<figure>${PICTURE}<figcaption>${COPY}</figcaption></figure>`);
    expect(await shape(page)).toEqual({ quotes: 0, label: null, caption: 'figure' });
  });

  test('a pick or a selection keeps the quotes in it, and a quote picked by itself is only its text', async ({ page }) => {
    await openBars(page);
    const quotes = await page.evaluate(() => {
      const count = (article) => {
        const box = document.createElement('div');
        box.innerHTML = article.content;
        return { quotes: [...box.querySelectorAll('blockquote')].map((q) => q.textContent.trim().slice(0, 11)), text: box.textContent.includes('fog for eleven days') };
      };
      const range = document.createRange();
      range.setStartBefore(document.querySelector('#story p'));
      range.setEndAfter(document.getElementById('q-lines'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return { picked: count(OBR._extractFromNode(document.getElementById('story'))).quotes.length,
        selected: count(OBR._extractFromSelection(getSelection())), alone: count(OBR._extractFromNode(document.getElementById('q-two'))) };
    });
    expect(quotes.picked).toBe(8); // the seven above and the page's own
    expect(quotes.selected).toEqual({ quotes: ['We had fog ', 'Hello!Alive'], text: true });
    expect(quotes.alone).toEqual({ quotes: [], text: true });
  });

  test('print and the Markdown export carry the quote', async ({ page }) => {
    await openBars(page);
    const out = await page.evaluate(async () => {
      let blob = null;
      OBR.saveBlob = (b) => { blob = b; };
      document.getElementById('obr-host').shadowRoot.querySelector('[data-act="markdown"]').click();
      const printed = document.createElement('div');
      printed.innerHTML = OBR._buildPrintDoc(OBR._extractFromNode(document.getElementById('story')));
      return { md: await blob.text(), printed: [...printed.querySelectorAll('blockquote')].map((q) => q.textContent.trim().slice(0, 11)) };
    });
    expect(out.md).toMatch(/^> We had fog for eleven days, and the bell for all of them\.\n>\s*\n> On the twelfth/m);
    expect(out.md).toMatch(/^\*{0,2}What the board wrote back/m);
    expect(out.printed).toContain('We had fog ');
  });
});

/* The picker from the keyboard: the page it runs on is what the keys must never reach. */
test.describe('picking a block with the keyboard', () => {
  // The id of the block shown, read from the box itself: the element whose edges it is drawn on.
  const shown = (page) => page.evaluate(() => {
    const sr = document.getElementById('obr-pick-host').shadowRoot, box = sr.querySelector('.obr-pickbox');
    if (box.hidden) return null;
    const near = (a, b) => Math.abs(parseFloat(a) - b) < 1;
    const el = Array.from(document.querySelectorAll('main, main *, header *, nav *, #cookies *')).find((e) => {
      const r = e.getBoundingClientRect();
      return near(box.style.top, r.top) && near(box.style.left, r.left) && near(box.style.height, r.height) && near(box.style.width, r.width);
    });
    return el ? el.id || el.localName : 'no element';
  });
  const start = async (page) => {
    await openReader(page);
    await page.keyboard.press('i');
    await expect.poll(() => page.evaluate(() => {
      const h = document.getElementById('obr-pick-host');
      return !!h && getComputedStyle(h).display !== 'none';
    })).toBe(true);
    await page.evaluate(() => { heard.length = 0; }); // the I that opened the picker is not under test
  };
  const press = async (page, key, times = 1) => { for (let i = 0; i < times; i++) await page.keyboard.press(key); };

  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'picker-keys.html');
    await injectReader(page);
  });

  test('it opens on the first paragraph in view, not on a menu, a sticky header or a cookie bar', async ({ page }) => {
    await start(page);
    expect(await shown(page)).toBe('one');
  });

  test('further down the page it opens on the paragraph that is there', async ({ page }) => {
    await page.evaluate(() => window.scrollTo(0, document.getElementById('far').offsetTop - 300));
    await start(page);
    expect(await shown(page)).toBe('far');
  });

  test('→ and ← walk the blocks in page order and back, each scrolled into view', async ({ page }) => {
    await start(page);
    const walk = async (key, n) => {
      const seen = [];
      for (let i = 0; i < n; i++) {
        await page.keyboard.press(key);
        const id = await shown(page);
        const r = await page.evaluate((x) => { const b = document.getElementById(x).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight }; }, id);
        expect(r.top, id + ' starts below the bar').toBeGreaterThanOrEqual(40);
        expect(id === 'tall' || r.bottom <= r.vh, id + ' ends in view').toBe(true);
        seen.push(id);
      }
      return seen;
    };
    expect(await walk('ArrowRight', 9)).toEqual(['two', 'li2', 'li3', 'code', 'table', 'fig', 'far', 'tall', 'last']);
    await press(page, 'ArrowRight');
    expect(await shown(page)).toBe('last');                      // the end: it stays
    expect(await walk('ArrowLeft', 11)).toEqual(['tall', 'far', 'fig', 'table', 'code', 'li3', 'li2', 'two', 'one', 'short', 'title']);
  });

  test('↑ widens, → from the wide box goes past all of it, ↓ narrows', async ({ page }) => {
    await start(page);
    await press(page, 'ArrowRight', 2);
    expect(await shown(page)).toBe('li2');
    await press(page, 'ArrowUp', 2);
    expect(await shown(page)).toBe('li1');
    await press(page, 'ArrowRight');
    expect(await shown(page)).toBe('li3');
    await press(page, 'ArrowUp', 2);
    expect(await shown(page)).toBe('story');
    await press(page, 'ArrowDown');
    expect(await shown(page)).toBe('title');
  });

  test('in a narrow window the hint takes the lines it needs, and no block hides under it', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 700 });
    await start(page);
    const bar = await page.evaluate(() => {
      const b = document.getElementById('obr-pick-host').shadowRoot.querySelector('.obr-pickbar'), t = b.querySelector('span').getBoundingClientRect();
      return { bottom: b.getBoundingClientRect().bottom, textTop: t.top, textBottom: t.bottom };
    });
    expect(bar.textTop).toBeGreaterThanOrEqual(0);
    expect(bar.textBottom).toBeLessThanOrEqual(bar.bottom);
    expect(bar.bottom).toBeGreaterThan(48); // it did wrap
    await press(page, 'ArrowRight', 8);
    for (let i = 0; i < 8; i++) {
      const id = await shown(page);
      expect(await page.evaluate((x) => document.getElementById(x).getBoundingClientRect().top, id), id).toBeGreaterThanOrEqual(bar.bottom);
      await press(page, 'ArrowLeft');
    }
  });

  test('in a narrow window the block\'s name stays clear of the hint too', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 700 });
    await start(page);
    const at = await page.evaluate(() => { // a block that runs up under the bar
      const tall = document.getElementById('tall');
      window.scrollTo(0, tall.getBoundingClientRect().top + scrollY + 100);
      const r = tall.getBoundingClientRect();
      return { x: r.left + 40, y: 300 };
    });
    await page.mouse.move(at.x, at.y);
    expect(await shown(page)).toBe('tall');
    const box = await page.evaluate(() => {
      const sr = document.getElementById('obr-pick-host').shadowRoot;
      return { bar: sr.querySelector('.obr-pickbar').getBoundingClientRect().bottom, name: sr.querySelector('.obr-picklabel').getBoundingClientRect().top };
    });
    expect(box.bar).toBeGreaterThan(48); // the hint did wrap
    expect(box.name).toBeGreaterThanOrEqual(box.bar);
  });

  test('Enter held down on ⌖ Pick opens the picker and picks nothing', async ({ page }) => {
    await openReader(page);
    await page.locator('#obr-host >> .obr-controls [data-act="pick"]').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter'); // the first press, then its repeats
    expect(await shown(page)).toBe('one');
    expect((await readState(page)).hostDisplay).toBe('none');
    await page.keyboard.up('Enter');
    await press(page, 'Enter'); // a press of its own reads the block
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect((await readState(page)).contentText).not.toContain('The bells are older');
  });

  test('Enter reads the block shown', async ({ page }) => {
    await start(page);
    await press(page, 'ArrowRight');
    await press(page, 'Enter');
    await expect.poll(() => readState(page).then((s) => s.contentText)).toContain('The bells are older');
    const s = await readState(page);
    expect(s.contentText).not.toContain('Every Sunday');
    expect(s.hostDisplay).not.toBe('none');
  });

  test('Esc brings the reader back unchanged', async ({ page }) => {
    await start(page);
    await press(page, 'ArrowRight');
    await press(page, 'Escape');
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect((await readState(page)).contentText).toContain('Every Sunday');
  });

  test('the page hears none of the keys, down, pressed or up', async ({ page }) => {
    await start(page);
    // A landmark: the listeners do hear a key the picker has no use for.
    await press(page, 'x');
    expect(await page.evaluate(() => heard.splice(0))).toContain('keydown x');
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Escape']) await press(page, key);
    expect(await page.evaluate(() => heard)).toEqual([]);
    await start(page);
    await press(page, 'Enter');
    expect(await page.evaluate(() => heard)).toEqual([]);
  });

  test('moving the mouse takes over, and the keys go on from there', async ({ page }) => {
    await start(page);
    const at = await page.evaluate(() => { const r = document.getElementById('li3').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; });
    await page.mouse.move(at.x, at.y);
    expect(await shown(page)).toBe('li3');
    await press(page, 'ArrowRight');
    expect(await shown(page)).toBe('code');
  });

  test('with Alt, Ctrl or Cmd held the keys stay the browser\'s, and Enter on Cancel cancels', async ({ page }) => {
    await start(page);
    // Dispatched, not pressed: the browser itself would go back a page on Alt+←.
    expect(await page.evaluate(() => ['altKey', 'ctrlKey', 'metaKey'].map((mod) => document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', [mod]: true, bubbles: true, cancelable: true, composed: true }))))).toEqual([true, true, true]);
    expect(await shown(page)).toBe('one');
    await page.evaluate(() => document.getElementById('obr-pick-host').shadowRoot.querySelector('.obr-pickcancel').focus());
    await press(page, 'Enter');
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect((await readStatus(page)).label).toBe(''); // cancelled: nothing was picked
  });
});

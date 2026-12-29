/* Auto-open sentinel + engine integration tests, in real Chromium.
 *
 * The harness injects settings.js + sentinel.js the same way the SW's registered
 * content script would load them (and seeds rules through the storage shim), because
 * headless Playwright can't drive a real registerContentScripts round-trip or a
 * permission prompt. Everything past injection is the production ladder, unmodified.
 * The SW-side slices (registration sync, the obr-auto-open handler) are covered by the
 * manual checklist in docs/auto-open-spec.md §10.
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
      await auto(page);
      expect(await shown(page)).toBe(false);
      expect((await readState(page)).present).toBe(false);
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

  test('that finds no pictures still confirms the switch you just flipped', async ({ page }) => {
    await pageOf(page, AUTO_AUTO, list(12, (i) => `<img ${BOX} data-src="/files/blocked/${i}.png">`));
    await page.evaluate(() => { globalThis.OBR._justEnabled = true; });
    await injectSentinel(page);
    expect(await waitSentinelDone(page)).toMatchObject({ outcome: 'opened', mode: 'images' });
    await auto(page);
    expect(await page.evaluate(() => document.getElementById('obr-auto-chip-host')?.shadowRoot.textContent)).toContain('Auto-open is on for localhost');
    await page.evaluate(() => { history.pushState({}, '', '?next'); document.body.append('x'); }); // the next page here was not where you flipped it
    await waitSentinelDone(page, 2);
    await page.evaluate(() => globalThis.OBR._hideAutoChip());
    await auto(page);
    expect(await page.evaluate(() => !!document.getElementById('obr-auto-chip-host'))).toBe(false);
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
  // re-arm key is origin+pathname+search, hash excluded) — otherwise a hash-churning page
  // would perpetually reset the 0–5s window and never open.
  await page.evaluate(() => { location.hash = '#section-2'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => OBR._sentinelState.armCount)).toBe(armsBefore);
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

  // Closing it without Stop leaves the Stop on the page: the pill went with the reader.
  await page.evaluate(() => OBR.close());
  await expect.poll(() => autoChip(page)).toEqual({ text: expect.stringContaining('Auto-open is on for localhost'), stop: true });

  // A reopen takes it down: the chip rides above every overlay, so it would sit on the text.
  await page.evaluate(() => OBR.open());
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(2);
  expect(await autoChip(page)).toBe(null);
  const manual = await readStatus(page);
  expect(manual.label).not.toContain('Opened automatically');
  expect(manual.acts).not.toContain('stop-auto');

  // Closing a manual open offers no Stop, though auto-open is on for the site.
  await page.evaluate(() => OBR.close());
  await expectNoAutoChip(page);
});

// Stopped from the context menu or Options during the read: the stored rule changed, this
// open's flag did not, and the chip would claim auto-open is still on.
test('closing an auto-open stopped elsewhere meanwhile shows no chip', async ({ page }) => {
  await gotoFixture(page, 'forum-topic.html');
  await seedSettings(page, AUTO_TEXT);
  await injectAll(page);
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
  await seedSettings(page, { siteRules: [{ match: 'localhost', mode: 'text', auto: false }] });
  await page.evaluate(() => OBR.close());
  await expectNoAutoChip(page);
});

// Someone who read it wanted it: no Stop chip after every article on a site read daily.
test('closing an auto-open after a page turn shows no chip', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await seedSettings(page, AUTO_TEXT);
  await injectAll(page);
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
  const before = (await readState(page)).indicator;
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => readState(page).then((s) => s.indicator)).not.toBe(before);
  await page.evaluate(() => OBR.close());
  await expectNoAutoChip(page);
});

// Choosing the content is reading it too, and a rating ask due at that close is not crowded.
test('closing an auto-open after choosing its content shows no chip, and the rating ask may come', async ({ page }) => {
  await gotoFixture(page, 'article.html');
  await seedSettings(page, AUTO_TEXT);
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_engage: {} }, () =>
    chrome.storage.local.set({ obr_usage: { opens: 6, days: 3, lastDay: '2020-01-01' } }, res))));
  await injectAll(page);
  await page.evaluate(() => OBR.savePick(OBR.normalizeHost(location.href), 'article'));
  await page.evaluate(() => OBR.open({ trigger: 'auto' }));
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toContain('fullpage');
  // Use full page: the session may now ask like a manual one, and it stays an un-stopped auto-open.
  await clickStatusAction(page, 'fullpage');
  await expect.poll(() => readStatus(page).then((st) => st.acts)).toEqual(['stop-auto']);
  await page.evaluate(() => OBR.close());
  await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-engage-chip-host'))).toBe(true);
  await expectNoAutoChip(page);
});

function autoChip(page) {
  return page.evaluate(() => {
    const h = document.getElementById('obr-auto-chip-host');
    return h ? { text: h.shadowRoot.textContent, stop: !!h.shadowRoot.querySelector('.stop') } : null;
  });
}

// The chip arrives after a storage read, so its absence is only seen after a wait: the reader
// is closed (the landmark), then a wrongly shown chip gets time to land.
async function expectNoAutoChip(page) {
  expect(await page.evaluate(() => document.getElementById('obr-host').style.display)).toBe('none');
  await page.waitForTimeout(300);
  expect(await autoChip(page)).toBe(null);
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
  // Nor on the page after the close.
  await page.evaluate(() => OBR.close());
  await expectNoAutoChip(page);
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
  await page.evaluate(() => OBR.close());
  await expectNoAutoChip(page);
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
      OBR._showAutoChip('closed', 'localhost');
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

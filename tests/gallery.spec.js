/* Feature integration tests for the image-gallery mode, in real Chromium.
 * The harness injects settings.js + gallery.js (mirroring background.js), then
 * drives the unmodified gallery against an image-heavy fixture page. */

import { test, expect } from './fixtures.js';
import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  preparePageOverflow, pageOverflow, gotoImages, injectGallery, openGallery, galleryState, clickInGallery, sentMessages,
  gotoArticle, injectAll, readState, clickInReader, gotoIllustratedArticle, gotoLazyImages,
  gotoGrowNoImages, gotoFixture, openReader, holdReaderChrome, CONTENT_FILES, GALLERY_FILES,
} from './helpers.js';

// Headless Chromium refuses every requestFullscreen, from any button, with "TypeError: not
// granted" (measured), so the full-screen tests stand in for the Fullscreen API: a request sets
// the document's fullscreenElement and fires fullscreenchange, as the browser does. What they pin
// is the extension's wiring; the browser's own full screen is checked by hand.
function fullscreenShim() {
  let el = null;
  const set = (next) => { el = next; document.dispatchEvent(new Event('fullscreenchange')); };
  Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get: () => el });
  Element.prototype.requestFullscreen = function () { set(this); return Promise.resolve(); };
  Document.prototype.exitFullscreen = function () {
    if (!el) return Promise.reject(new TypeError('Document not active'));
    set(null);
    return Promise.resolve();
  };
}

test.describe('image gallery', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page);
  });

  test('collects page images and filters out tiny ones', async ({ page }) => {
    await openGallery(page);
    const s = await galleryState(page);
    // fixture: 5 large <img> + 1 background-image kept; 2 tiny (<80px) filtered.
    expect(s.tiles).toBe(6);
    expect(s.selCount).toBe('0 / 6 selected'); // the total rides in the selection count
  });

  // Perf split (REFACTOR-PLAN 1.2): the costly getComputedStyle('*') background-image scan
  // runs only on initial render and at the end of a full "Load all" — NOT on the per-step
  // progressive merges. So a CSS background-image that appears AFTER open is folded in by
  // "Load all" (_galleryRescan), not by a progressive chunk (_galleryLoadMore). This pins
  // both halves: that the cheap path skips it, and that the Load-all fold-in still catches it.
  test('a CSS background-image added after open is folded in by "Load all", not a progressive chunk', async ({ page }) => {
    // Auto-load OFF so open()'s maybePreload doesn't leave a hydration sweep in flight that
    // would make the explicit _galleryLoadMore/_galleryRescan hooks below no-op (sweeping guard).
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    const before = (await galleryState(page)).tiles; // 6, incl. the fixture's 1 background

    // Mount a NEW element carrying a valid (loadable) CSS background-image. A bare <div> is
    // not an <img>, so the MutationObserver's containsImg() never auto-merges it — it can only
    // enter the gallery via a full background scan. A data:image/png URL keeps it deterministic
    // (loads instantly, no network) and isn't dropped by the gif/svg data-URI filter.
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 200; c.height = 200;
      const x = c.getContext('2d'); x.fillStyle = '#33aa77'; x.fillRect(0, 0, 200, 200);
      const d = document.createElement('div');
      d.style.width = '200px';
      d.style.height = '200px';
      d.style.backgroundImage = "url('" + c.toDataURL('image/png') + "')"; // quoted (data URL has commas)
      document.body.appendChild(d);
    });

    // Progressive chunk = cheap <img>/<picture> walk → the new background is NOT collected.
    // (images.html is static, so a chunk mounts no real <img> either: the count holds.)
    await page.evaluate(() => globalThis.OBR._galleryLoadMore());
    expect((await galleryState(page)).tiles).toBe(before);

    // "Load all" runs the full background scan at the end and folds the new background in.
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(before + 1);
  });

  test('a <picture> with multiple <source>s counts as one image, not one per source', async ({ page }) => {
    // Same photo expressed as a loaded <img> + 2 <source> variants (avif/webp). The <img>
    // represents the picture; its <source> siblings must NOT each become their own tile.
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 160; c.height = 120;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#0a7'; ctx.fillRect(0, 0, 160, 120);
      const pic = document.createElement('picture');
      // unsupported types so the browser falls back to the <img>'s data-URL (and doesn't
      // try to load the bogus source URLs); the engine still sees the <img> as loaded.
      pic.innerHTML = '<source type="image/x-nope" srcset="hero.avif"><source type="image/x-nope" srcset="hero.webp">';
      const img = document.createElement('img');
      img.width = 160; img.height = 120; img.src = c.toDataURL('image/png');
      pic.appendChild(img);
      document.body.appendChild(pic);
      window.__picImg = img;
    });
    await page.waitForFunction(() => window.__picImg?.complete && window.__picImg.naturalWidth > 0);

    // _imageCount sees the 5 large fixture <img> (skips the CSS background) + the
    // <picture>'s ONE <img> = 6. If the 2 <source>s were counted it would read 8.
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(6);
    // collect() (the gallery) adds the CSS background too: 6 fixture + the <picture> = 7
    // tiles. The 2 <source>s add nothing.
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(7);
  });

  test('a <picture> whose <img> fallback is below the size filter still collects the larger <source>', async ({ page }) => {
    // The opposite edge of the dedup: a small placeholder <img> (40x40, under the 80px
    // filter) with a larger <source>. eachGalleryMedia drops the tiny <img>, so the <source>
    // is the only usable URL and must NOT be skipped — otherwise the image vanishes.
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 40; c.height = 40;
      c.getContext('2d').fillRect(0, 0, 40, 40);
      const pic = document.createElement('picture');
      // unsupported type => the browser keeps the small <img> fallback (doesn't fetch the source)
      // The source URL must load: a tile whose image fails removes itself, which raced the poll below.
      pic.innerHTML = '<source type="image/x-nope" srcset="/photo-400.png?big-source 800w">';
      const img = document.createElement('img');
      img.width = 40; img.height = 40; img.src = c.toDataURL('image/png');
      pic.appendChild(img);
      document.body.appendChild(pic);
      window.__tinyImg = img;
    });
    await page.waitForFunction(() => window.__tinyImg?.complete && window.__tinyImg.naturalWidth === 40);

    await openGallery(page);
    // POLL, don't read once: the <picture> is appended last, so its tile is the last the grid
    // hydrates, and a single read races that chunk — the test then fails only under load (it
    // did, in a full suite run, while passing every time the file ran alone).
    await expect.poll(() => page.evaluate(() =>
      [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile img')]
        .some((im) => (im.getAttribute('src') || '').includes('big-source'))))
      .toBe(true); // the larger <source> survived; the picture isn't lost
  });

  test('lightbox uses the largest srcset variant while the grid keeps the thumbnail', async ({ page }) => {
    // A <picture> whose <img> displays a small data-URL thumbnail, with larger variants in
    // a <source srcset>. The grid tile should show the thumbnail; the lightbox should load
    // the largest variant (the same URL downloads would use).
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 160; c.height = 120;
      c.getContext('2d').fillStyle = '#147'; c.getContext('2d').fillRect(0, 0, 160, 120);
      const pic = document.createElement('picture');
      // unsupported type => the browser keeps the small <img> as the displayed thumbnail
      pic.innerHTML = '<source type="image/x-nope" srcset="https://obr.test/small-200.jpg 200w, https://obr.test/huge-2000.jpg 2000w">';
      const img = document.createElement('img');
      img.width = 160; img.height = 120; img.src = c.toDataURL('image/png');
      pic.appendChild(img);
      document.body.appendChild(pic);
      window.__thumb = img.src;
    });
    await page.waitForFunction(() => { const i = document.querySelector('picture img'); return i && i.complete && i.naturalWidth > 0; });

    await openGallery(page);
    const idx = await page.evaluate(() => {
      const tiles = [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile')];
      return tiles.findIndex((t) => t.getAttribute('href') === window.__thumb);
    });
    expect(idx).toBeGreaterThanOrEqual(0);

    await clickInGallery(page, `.tile >> nth=${idx}`); // opens the lightbox on our picture
    const lb = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const tile = [...root.querySelectorAll('.tile')].find((t) => t.getAttribute('href') === window.__thumb);
      return {
        lightboxSrc: root.querySelector('.lb-img').getAttribute('src'),
        tileThumbSrc: tile.querySelector('img').getAttribute('src'),
      };
    });
    expect(lb.lightboxSrc).toContain('huge-2000.jpg');  // lightbox = largest variant
    expect(lb.tileThumbSrc.startsWith('data:')).toBe(true); // grid = small displayed thumbnail
  });

  test('lays tiles out in masonry columns', async ({ page }) => {
    await openGallery(page);
    const s = await galleryState(page);
    expect(s.cols).toBeGreaterThan(1); // JS masonry: multiple flex columns at 1280px wide
    expect(s.tiles).toBe(6);           // all images distributed across them
  });

  // The grid's counterpart to the reader's page indicator: the images reached over the total, and
  // a hairline that fills as the grid scrolls, ending at N / N and full at the bottom.
  for (const layout of ['wall', 'ordered']) test(`the ${layout} grid shows how far through the images the reader is`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 420 });
    await openGallery(page);
    if (layout === 'ordered') {
      await clickInGallery(page, '.lay-ordered');
      await expect.poll(() => page.evaluate(() => !!document.getElementById('obr-gallery-host').shadowRoot.querySelector('.grid .row'))).toBe(true);
    }
    const pos = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const sc = r.querySelector('.scroll'), p = r.querySelector('.pos');
      return { text: p.hidden ? '' : p.textContent, fill: r.querySelector('.prog-fill').style.width,
        line: !r.querySelector('.prog').hidden, scrolls: sc.scrollHeight > sc.clientHeight + 1 };
    });
    // Every picture is there at open, so the total is final: no "+", and the line shows, although
    // the page below the window has not been swept yet.
    await expect.poll(() => pos().then((p) => p.text)).toMatch(/^\d+ \/ 6$/);
    const top = await pos();
    expect(top.scrolls).toBe(true); // otherwise the top reading proves nothing
    expect(top.line).toBe(true);
    expect(top.fill).toBe('0%');
    expect(parseInt(top.text, 10)).toBeLessThan(6);
    await page.evaluate(() => {
      const sc = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll');
      sc.scrollTop = sc.scrollHeight;
    });
    await expect.poll(pos).toMatchObject({ text: '6 / 6', fill: '100%' });
  });

  // The resize guard skips a relayout only for the gallery's OWN fullscreen element (a tile
  // player). The full-screen button makes <html> the document's, and a grid that stopped
  // following the window then would keep the columns of a window size that is gone.
  test('the grid still re-lays out on resize while the page is full screen', async ({ page }) => {
    await page.evaluate(fullscreenShim);
    await openGallery(page);
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
    const wide = (await galleryState(page)).cols;
    await page.setViewportSize({ width: 560, height: 800 });
    await expect.poll(() => galleryState(page).then((s) => s.cols)).toBeLessThan(wide);
  });

  // The grid keys skip a focused button, so a button keeping focus after its click would take
  // Space for itself: here that leaves full screen again. A real click focuses the button.
  test('after the full-screen button is clicked, Space no longer reaches it', async ({ page }) => {
    await page.evaluate(fullscreenShim);
    await openGallery(page);
    const fsOn = () => page.evaluate(() => document.fullscreenElement === document.documentElement);
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(fsOn).toBe(true);
    await page.keyboard.press(' ');
    await page.keyboard.press('PageDown');
    expect(await fsOn()).toBe(true);
  });

  test.describe('the bar gets out of the way', () => {
    // A short window, so the fixture's few pictures scroll.
    test.use({ viewport: { width: 1280, height: 420 } });
    const bar = (page) => page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const b = root.querySelector('.bar').getBoundingClientRect(), sc = root.querySelector('.scroll');
      return { bottom: Math.round(b.bottom), grid: sc.clientHeight, tile: root.querySelector('.tile').getBoundingClientRect().top + sc.scrollTop };
    });
    const shown = (page) => bar(page).then((b) => b.bottom > 0);
    const IDLE = 2600; // past CHROME_HIDE_MS
    // Enough pictures, all of one size, for several screens and rows.
    const manyPictures = (page) => page.evaluate(() => {
      document.body.innerHTML = Array.from({ length: 24 }, (_, n) => `<img width="400" height="300" src="/photo-400.png?n=${n}">`).join('');
      return globalThis.OBR.saveSettings({ galleryColumns: 3, galleryOrderedCols: 4, galleryAutoLoad: false });
    });
    async function openInWindow(page) {
      await openGallery(page);
      await page.mouse.move(640, 300); // off the bar
    }
    async function openFull(page) {
      await page.evaluate(fullscreenShim);
      await openGallery(page);
      await clickInGallery(page, '.btn.fullscreen');
      await page.mouse.move(640, 300); // off the bar
    }

    test('in a window a scroll down hides it, a scroll up brings it back to stay, and no picture moves', async ({ page }) => {
      await openInWindow(page);
      const up = await bar(page);
      expect(up.grid).toBe(420); // the grid has the whole window, bar shown or not
      expect(up.tile).toBe(up.bottom + 12); // and starts below the bar
      await page.waitForTimeout(IDLE);
      expect(await shown(page)).toBe(true); // left alone it stays: someone may be looking for a control
      await page.mouse.wheel(0, 60);
      await expect.poll(() => shown(page)).toBe(false);
      expect(await bar(page)).toEqual({ ...up, bottom: 0 });
      await page.mouse.wheel(0, -40);
      await expect.poll(() => bar(page)).toEqual(up);
      await page.waitForTimeout(IDLE);
      expect(await shown(page)).toBe(true);
    });

    test('in a window the top edge and Tab bring it back, and it stays until the next scroll down', async ({ page }) => {
      await openInWindow(page);
      for (const back of [() => page.mouse.move(640, 6), () => page.keyboard.press('Tab')]) {
        await page.mouse.wheel(0, 30);
        await expect.poll(() => shown(page)).toBe(false);
        await back();
        await expect.poll(() => shown(page)).toBe(true);
        await page.mouse.move(640, 300);
        await page.waitForTimeout(IDLE);
        expect(await shown(page)).toBe(true);
      }
    });

    test('a wheel turned over the bar moves the grid', async ({ page }) => {
      await openInWindow(page);
      await page.mouse.move(640, 8);
      await page.mouse.wheel(0, 50);
      await expect.poll(() => galleryState(page).then((g) => g.scrollTop)).toBe(50);
      expect(await shown(page)).toBe(true); // the pointer holds it
    });

    test('a relayout that keeps your place is no scroll: the bar stays as it was', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      const relayout = async (ordered) => {
        const was = (await galleryState(page)).scrollTop;
        await page.evaluate((on) => globalThis.OBR._gallerySetLayout(on), ordered);
        await page.waitForTimeout(400); // a scroll event and the slide
        return (await galleryState(page)).scrollTop - was;
      };
      await page.mouse.wheel(0, 900); // far enough down that both relayouts move the grid
      await expect.poll(() => shown(page)).toBe(false);
      await page.waitForTimeout(700); // the wheel no longer explains what follows
      expect(await relayout(true)).toBeLessThan(-8); // smaller pictures, so the grid moved up
      expect(await shown(page)).toBe(false);
      await page.mouse.move(640, 6);
      await expect.poll(() => shown(page)).toBe(true);
      await page.mouse.move(640, 300);
      expect(await relayout(false)).toBeGreaterThan(8); // and back down
      expect(await shown(page)).toBe(true);
    });

    // Chrome moves the grid itself to hold its place when a picture above takes its real height.
    test('a picture loading above the view is no scroll: the bar stays as it was', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      const growAbove = (px) => page.evaluate(async (px) => {
        const r = document.getElementById('obr-gallery-host').shadowRoot, sc = r.querySelector('.scroll');
        const was = sc.scrollTop, t = r.querySelector('.tile');
        t.style.height = t.offsetHeight + px + 'px';
        await new Promise((ok) => setTimeout(ok, 400)); // a scroll event and the slide
        return sc.scrollTop - was;
      }, px);
      await page.mouse.wheel(0, 900);
      await expect.poll(() => shown(page)).toBe(false);
      await page.waitForTimeout(250); // the wheel's own scroll is over, and it was a moment ago
      expect(await growAbove(-60)).toBeLessThan(-8); // the case under test: the grid did move
      expect(await shown(page)).toBe(false);
      await page.mouse.wheel(0, -60);
      await expect.poll(() => shown(page)).toBe(true);
      await page.waitForTimeout(250);
      expect(await growAbove(200)).toBeGreaterThan(8); // the other way from the wheel
      expect(await shown(page)).toBe(true);
      await page.mouse.wheel(0, 60);
      await expect.poll(() => shown(page)).toBe(false);
      await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll')
        .dispatchEvent(new WheelEvent('wheel', { deltaY: -60, ctrlKey: true }))); // a zoom
      expect(await growAbove(-60)).toBeLessThan(-8);
      expect(await shown(page)).toBe(false);
      await page.mouse.move(640, 6);
      await expect.poll(() => shown(page)).toBe(true);
      await page.mouse.move(640, 300);
      await page.waitForTimeout(700); // no wheel explains this one, though the last went the same way
      expect(await growAbove(200)).toBeGreaterThan(8);
      expect(await shown(page)).toBe(true);
    });

    test('at the fastest auto-scroll the top edge still brings the bar back, and Enter in the speed box lets it go', async ({ page }) => {
      await manyPictures(page);
      await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoScrollSpeed: 400, galleryColumns: 2 })); // long enough not to run out
      await openInWindow(page);
      await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
      await expect.poll(() => shown(page)).toBe(false);
      await page.mouse.move(640, 2);
      await page.waitForTimeout(700);
      expect(await shown(page)).toBe(true);
      await page.locator('#obr-gallery-host >> .autospeed-in').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('90');
      await page.mouse.move(640, 300);
      await page.waitForTimeout(700);
      expect(await shown(page)).toBe(true); // still typing
      await page.keyboard.press('Enter');
      await expect.poll(() => shown(page)).toBe(false);
      expect(await page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(true); // the case under test
      await expect.poll(() => page.evaluate(() => globalThis.OBR.loadSettings().then((x) => x.galleryAutoScrollSpeed))).toBe(90);
    });

    test('a bar that takes another row while away moves no picture', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      await page.mouse.wheel(0, 500);
      await expect.poll(() => shown(page)).toBe(false);
      const moved = await page.evaluate(async () => {
        const r = document.getElementById('obr-gallery-host').shadowRoot, b = r.querySelector('.bar'), t = r.querySelector('.tile');
        const at = t.getBoundingClientRect().top, was = b.offsetHeight;
        b.insertAdjacentHTML('beforeend', '<div style="flex: 0 0 100%; height: 40px"></div>');
        await new Promise((ok) => setTimeout(ok, 300));
        return { grew: b.offsetHeight - was, by: t.getBoundingClientRect().top - at };
      });
      expect(moved.grew).toBeGreaterThan(40);
      expect(Math.abs(moved.by)).toBeLessThanOrEqual(1);
      // Giving the row back moves the grid up, even as it is being scrolled down: no reason to return.
      await page.mouse.wheel(0, 60);
      await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.bar').lastElementChild.remove());
      await page.waitForTimeout(400);
      expect(await shown(page)).toBe(false);
    });

    test('the page keys hide it while a button has the focus', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile-dl').focus());
      await page.keyboard.press('PageDown'); // the browser's own scroll
      await expect.poll(() => shown(page)).toBe(false);
    });

    test('in full screen a mouse that left the top edge over the big view does not hold the bar', async ({ page }) => {
      await openFull(page);
      await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile').click());
      await page.mouse.move(640, 2);
      await page.waitForTimeout(IDLE); // the usual wait runs out at the edge
      await page.mouse.move(640, 300);
      await page.keyboard.press('Escape');
      expect(await shown(page)).toBe(true); // the case under test
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
    });

    // Headless hides native scrollbars, so a border stands in for one: 15px the grid cannot use.
    const drawScrollbar = async (page) => {
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet(), r = document.getElementById('obr-gallery-host').shadowRoot;
        sheet.replaceSync('.scroll { border-right: 15px solid red; }');
        r.adoptedStyleSheets = [...r.adoptedStyleSheets, sheet];
        r.querySelector('.bar').insertAdjacentHTML('beforeend', '<div style="flex: 0 0 100%; height: 1px"></div>'); // measured again
      });
      await expect.poll(() => page.evaluate(() => // the bar ends where it begins
        document.getElementById('obr-gallery-host').shadowRoot.querySelector('.bar').getBoundingClientRect().right)).toBe(1265);
    };

    test('the bar leaves the scrollbar free, and a drag of it from the top edge hides the bar', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      await drawScrollbar(page);
      await page.mouse.move(1272, 6);
      await page.mouse.down();
      await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop += 300; });
      await expect.poll(() => shown(page)).toBe(false);
      await page.mouse.up();
    });

    test('in full screen the message of an empty gallery is not under the bar', async ({ page }) => {
      await page.evaluate(fullscreenShim);
      await page.evaluate(() => { document.body.innerHTML = '<p>no pictures</p>'; return globalThis.OBR.openGallery(); });
      await clickInGallery(page, '.btn.fullscreen');
      const at = await page.evaluate(() => {
        const r = document.getElementById('obr-gallery-host').shadowRoot, range = document.createRange();
        range.selectNodeContents(r.querySelector('.empty')); // the words, not the box's padding
        return { words: range.getBoundingClientRect().top, bar: r.querySelector('.bar').offsetHeight };
      });
      expect(at.words).toBeGreaterThan(at.bar);
    });

    test('a tile the keyboard walks back up to lands below the bar', async ({ page }) => {
      await manyPictures(page);
      await openInWindow(page);
      const top = await page.evaluate(() => {
        const r = document.getElementById('obr-gallery-host').shadowRoot, sc = r.querySelector('.scroll');
        const t = r.querySelectorAll('.tile')[1], at = () => t.getBoundingClientRect().top;
        sc.scrollTop = at() + 60; // its top is above the window's
        const before = at();
        t.focus();
        return { before, below: at() - r.querySelector('.bar').offsetHeight };
      });
      expect(top.before).toBeLessThan(0); // the case under test
      // The browser rounds the tile and the scroll to whole pixels, each its own way. Under the bar would be
      // its whole height.
      expect(top.below).toBeGreaterThan(-2);
    });

    test('in full screen a scroll down hides it and a scroll up brings it back; no picture moves', async ({ page }) => {
      await openFull(page);
      const up = await bar(page);
      expect(up.grid).toBe(420);
      expect(up.tile).toBe(12); // the grid starts at the window's top, under the bar while it is up
      await page.mouse.wheel(0, 60);
      await expect.poll(() => shown(page), { timeout: 1500 }).toBe(false); // the scroll, not the timer
      expect(await bar(page)).toEqual({ ...up, bottom: 0 });
      await page.mouse.wheel(0, -40);
      await expect.poll(() => bar(page)).toEqual(up);

      await clickInGallery(page, '.btn.fullscreen'); // back in a window: the grid starts below it, and it stays
      await page.mouse.move(640, 300);
      await page.waitForTimeout(IDLE);
      expect(await bar(page)).toEqual({ ...up, tile: up.bottom + 12 });
    });

    test('in full screen, left alone, it hides; the top edge brings it back and the pointer holds it', async ({ page }) => {
      await openFull(page);
      expect(await shown(page)).toBe(true);
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
      await page.mouse.move(640, 6);
      await expect.poll(() => shown(page)).toBe(true);
      await page.waitForTimeout(3000);
      expect(await shown(page)).toBe(true); // a pointer that never moved again still rests on it
      await page.mouse.move(640, 300);
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
      expect((await galleryState(page)).scrollTop).toBe(0); // the grid's top: a wheel turned up scrolls nothing
      await page.mouse.wheel(0, -60);
      await expect.poll(() => shown(page)).toBe(true);
    });

    test('in full screen Tab brings it back, and it stays while the keyboard is on it', async ({ page }) => {
      await openFull(page);
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
      await page.keyboard.press('Tab');
      await expect.poll(() => shown(page)).toBe(true);
      expect(await page.evaluate(() => !!document.getElementById('obr-gallery-host').shadowRoot.activeElement.closest('.bar'))).toBe(true);
      await page.waitForTimeout(2600);
      expect(await shown(page)).toBe(true);
      await page.mouse.click(4, 300); // the grid's margin takes the focus off the bar
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
    });

    test('a hidden bar still shows its messages, and hiding a picture brings it back with Undo', async ({ page }) => {
      await openFull(page);
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
      const toast = await page.evaluate(() => {
        const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.status');
        el.textContent = 'Saved 3';
        const r = el.getBoundingClientRect();
        return { top: r.top, height: r.height, seen: el.checkVisibility({ checkOpacity: true }) };
      });
      expect(toast.top).toBeGreaterThanOrEqual(0);
      expect(toast.height).toBeGreaterThan(0);
      expect(toast.seen).toBe(true);
      await page.evaluate(() => {
        const root = document.getElementById('obr-gallery-host').shadowRoot;
        return OBR._galleryHide(OBR.hidePatternsFor(root.querySelector('.tile img').src)?.image || 'nothing-matches');
      });
      await expect.poll(() => shown(page)).toBe(true);
      await page.mouse.move(640, 6);
      await page.mouse.move(640, 300); // on the bar and off it, which starts the usual wait anew
      await page.waitForTimeout(3000); // past that wait: it stays as long as Undo is offered
      expect(await shown(page)).toBe(true);
      await expect.poll(() => shown(page), { timeout: 6000 }).toBe(false);
    });

    test.describe('by touch', () => {
      test.use({ hasTouch: true });
      test('a swipe down brings it back even at the top, where the grid cannot scroll', async ({ page }) => {
        await openFull(page);
        await expect.poll(() => shown(page), { timeout: 8000 }).toBe(false);
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y == null ? [] : [{ x: 640, y }] });
        await touch('touchStart', 150);
        for (const y of [170, 200, 240]) await touch('touchMove', y);
        await touch('touchEnd');
        await expect.poll(() => shown(page)).toBe(true);
        expect((await bar(page)).tile).toBeLessThan(20); // the grid never left its top
      });

      for (const full of [false, true]) {
        test(`tapping Next row ${full ? 'in full screen' : 'in a window'} keeps the bar up for the next tap, with the row below it`, async ({ page }) => {
          await manyPictures(page);
          await (full ? openFull : openInWindow)(page);
          await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
          const at = await page.evaluate(() => {
            const b = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.next-row').getBoundingClientRect();
            return [b.x + b.width / 2, b.y + b.height / 2];
          });
          for (const n of [1, 2]) {
            await page.touchscreen.tap(...at);
            await page.waitForTimeout(400); // a scroll event and the slide
            const b = await bar(page);
            expect(b.bottom).toBeGreaterThan(0);
            const row = await page.evaluate((n) => document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.row')[n].getBoundingClientRect().top, n);
            expect(Math.abs(row - (b.bottom + 12))).toBeLessThanOrEqual(1);
          }
          const tops = () => page.evaluate(() => [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.row')].map((r) => r.getBoundingClientRect().top));
          const was = await tops();
          await page.keyboard.press('ArrowDown'); // the arrows go on from there, one whole row
          expect(Math.abs((await tops())[3] - was[2])).toBeLessThanOrEqual(1);
        });
      }

      test('in full screen a finger on Size holds the bar', async ({ page }) => {
        await openFull(page);
        const [x, y] = await page.evaluate(() => {
          const b = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range').getBoundingClientRect();
          return [b.x + b.width / 2, b.y + b.height / 2];
        });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(IDLE);
        expect(await shown(page)).toBe(true);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(() => shown(page), { timeout: 8000 }).toBe(false);
      });
    });
  });

  test('toolbar labels stay on one line in a narrow window (no per-character wrap)', async ({ page }) => {
    // Regression: without white-space:nowrap the flex bar dumped all its shrink onto
    // the only shrinkable items (the text labels), collapsing "Images" / "Select all" /
    // "Size" to one character per line. They must stay single-line; the bar wraps instead.
    // The selection count carries the image total ("0 / 6 selected").
    await page.setViewportSize({ width: 560, height: 800 });
    await openGallery(page);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const m = (sel) => {
        const el = root.querySelector(sel);
        const cs = getComputedStyle(el);
        return { h: el.offsetHeight, line: parseFloat(cs.lineHeight) || 18, ws: cs.whiteSpace };
      };
      return { selcount: m('.selcount'), selall: m('.selall'), size: m('.bar label:not(.selall)') };
    });
    for (const part of [r.selcount, r.selall, r.size]) {
      expect(part.ws).toBe('nowrap');
      expect(part.h).toBeLessThan(part.line * 2); // one line tall, not a stacked column
    }
  });

  test('lightbox opens, navigates with arrows (wrapping), and Escape closes it', async ({ page }) => {
    await openGallery(page);

    await clickInGallery(page, '.tile >> nth=0');
    expect((await galleryState(page)).lbCounter).toBe('1 / 6');

    await page.keyboard.press('ArrowRight');
    expect((await galleryState(page)).lbCounter).toBe('2 / 6');

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft'); // 1 -> wrap to last
    expect((await galleryState(page)).lbCounter).toBe('6 / 6');

    await page.keyboard.press('Escape');
    expect((await galleryState(page)).lbOpen).toBe(false);
    expect((await galleryState(page)).hostDisplay).not.toBe('none'); // gallery still open
  });

  test('closing the lightbox carries the just-viewed image back onto the grid', async ({ page }) => {
    await openGallery(page);
    // Force the wall to overflow so there's a scroll position worth restoring.
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').style.maxHeight = '120px'; });

    // Open at the first image (grid parked at the top), then page to the LAST image.
    await clickInGallery(page, '.tile >> nth=0');
    const before = (await galleryState(page)).scrollTop;
    await page.keyboard.press('ArrowLeft'); // 1 -> wrap to the last image
    expect((await galleryState(page)).lbCounter).toBe('6 / 6');

    await page.keyboard.press('Escape');
    expect((await galleryState(page)).lbOpen).toBe(false);

    // Without the fix the grid stays where the lightbox opened (the top). It should now have
    // scrolled down so the last image — the one just viewed — is on screen.
    const after = (await galleryState(page)).scrollTop;
    expect(after).toBeGreaterThan(before);
    const lastVisible = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const s = r.querySelector('.scroll');
      const tiles = r.querySelectorAll('.tile');
      const t = tiles[tiles.length - 1];
      const sr = s.getBoundingClientRect(), tr = t.getBoundingClientRect();
      return tr.bottom > sr.top && tr.top < sr.bottom; // the last tile intersects the viewport
    });
    expect(lastVisible).toBe(true);
  });

  test('filmstrip renders one thumb per image and is shown on open', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    const s = await galleryState(page);
    expect(s.filmstrip).toBe(6);          // one thumb per image (fixture has 6)
    expect(s.filmstripHidden).toBe(false); // revealed when the lightbox opens
    expect(s.filmstripActive).toBe(0);     // current image's thumb is highlighted
  });

  test('filmstrip active thumb tracks navigation (wrapping)', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    expect((await galleryState(page)).filmstripActive).toBe(0);

    await page.keyboard.press('ArrowRight');
    expect((await galleryState(page)).filmstripActive).toBe(1);

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft'); // 0 -> wrap to last
    expect((await galleryState(page)).filmstripActive).toBe(5);
  });

  test('clicking a filmstrip thumb jumps to it without closing the lightbox', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    await clickInGallery(page, '.lb-strip .lb-thumb >> nth=3');
    const s = await galleryState(page);
    expect(s.lbOpen).toBe(true);          // backdrop-close guard: a thumb click must NOT close
    expect(s.lbCounter).toBe('4 / 6');
    expect(s.filmstripActive).toBe(3);
  });

  test('filmstrip and top controls auto-hide when idle and reappear on mouse move', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    let s = await galleryState(page);
    expect(s.filmstripHidden).toBe(false);
    expect(s.controlsHidden).toBe(false);

    await page.waitForTimeout(2900); // STRIP_IDLE_MS (2500) + buffer, no mouse movement
    s = await galleryState(page);
    expect(s.filmstripHidden).toBe(true);  // bottom filmstrip clears the image
    expect(s.controlsHidden).toBe(true);   // top control pill clears the image too

    await page.mouse.move(300, 200);
    await page.mouse.move(320, 220); // two points so a real mousemove fires
    await expect.poll(() => galleryState(page).then((x) => x.filmstripHidden)).toBe(false);
    expect((await galleryState(page)).controlsHidden).toBe(false);
  });

  test('slideshow auto-advances the big image and the filmstrip follows', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ gallerySlideSeconds: 1 }));
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    expect((await galleryState(page)).lbCounter).toBe('1 / 6');

    await page.keyboard.press('a'); // start the slideshow (A key)
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(true);

    await expect.poll(() => galleryState(page).then((s) => s.lbCounter)).toBe('2 / 6');
    expect((await galleryState(page)).filmstripActive).toBe(1); // highlight tracks the auto-advance

    await page.keyboard.press('a'); // pause
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(false);
  });

  test('slideshow plays once and auto-pauses on the last image', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ gallerySlideSeconds: 1 }));
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0'); // 1 / 6
    await page.keyboard.press('ArrowLeft');        // wrap -> 6 / 6
    await page.keyboard.press('ArrowLeft');        // 5 / 6
    expect((await galleryState(page)).lbCounter).toBe('5 / 6');

    await page.keyboard.press('a'); // play from the second-to-last image
    await expect.poll(() => galleryState(page).then((s) => s.lbCounter)).toBe('6 / 6');
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(false); // stopped at the end
  });

  test('the play button toggles the slideshow and closing the lightbox stops it', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    await clickInGallery(page, '.lb-play');
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(true);
    expect((await galleryState(page)).lbOpen).toBe(true); // a control click must NOT close the lightbox
    await page.keyboard.press('Escape');
    expect((await galleryState(page)).lbOpen).toBe(false);
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(false); // closing stops it
  });

  test('the slideshow seconds field persists and survives a reopen', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    await page.evaluate(() => {
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-secs-in');
      el.value = '7';
      el.dispatchEvent(new Event('input', { bubbles: true }));  // real browsers fire input before change
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.evaluate(() => globalThis.OBR.closeGallery()); // close() flushes the debounced persist
    expect(await page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.gallerySlideSeconds))).toBe(7);
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    const secs = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-secs-in').value);
    expect(secs).toBe('7');
  });

  test('the +/- keys nudge the slideshow speed while it is playing (without stalling it)', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ gallerySlideSeconds: 5 }));
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    await page.keyboard.press('a'); // play (5s dwell — long enough that it won't advance mid-test)
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(true);

    await page.keyboard.press('-');
    await page.keyboard.press('-');
    const secs = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-secs-in').value);
    expect(secs).toBe('3'); // 5 -> 3, applied live in the field
    expect(await page.evaluate(() => globalThis.OBR._gallerySlideshowOn())).toBe(true); // still playing, not stalled
    await expect.poll(() => page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.gallerySlideSeconds))).toBe(3);
  });

  test('the lightbox × button closes it (not obscured by the next-nav zone)', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    expect((await galleryState(page)).lbOpen).toBe(true);
    // Playwright hit-tests the click target: if .lb-next overlaps the ×, this times out.
    await clickInGallery(page, '.lb-close');
    expect((await galleryState(page)).lbOpen).toBe(false);
    expect((await galleryState(page)).hostDisplay).not.toBe('none'); // gallery itself stays open
  });

  test('PageDown / Home scroll the grid (page is scroll-locked, scroller is unfocused)', async ({ page }) => {
    await openGallery(page);
    // Force the scroller to overflow regardless of image count so there's room to scroll.
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').style.maxHeight = '120px'; });
    const top = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop);
    expect(await top()).toBe(0);
    await page.keyboard.press('PageDown');
    expect(await top()).toBeGreaterThan(0);
    await page.keyboard.press('Home');
    expect(await top()).toBe(0);
  });

  test('Escape closes the gallery', async ({ page }) => {
    await openGallery(page);
    await page.keyboard.press('Escape');
    expect((await galleryState(page)).hostDisplay).toBe('none');
  });

  test('the ⚙ settings button asks the SW to open the options page', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.settings');
    const msgs = await sentMessages(page);
    expect(msgs.some((m) => m && m.type === 'obr-open-options')).toBe(true);
  });

  test('the ⚠ Report button builds a feedback mailto carrying the gallery image count', async ({ page }) => {
    await openGallery(page);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const hasBtn = !!root.querySelector('.btn.report');
      const url = globalThis.OBR._buildReportMailto({
        source: 'gallery-toolbar', mode: 'images', imageCount: globalThis.OBR._imageCount(),
      });
      const body = decodeURIComponent((url.split('&body=')[1] || ''));
      let meta = null; try { meta = JSON.parse(body.split('[feedback-meta v1]\n')[1] || ''); } catch (e) {}
      return { hasBtn, meta, to: url.split('?')[0] };
    });
    expect(r.hasBtn).toBe(true);
    expect(r.to).toBe('mailto:studio.peach.go+open-book-reader@gmail.com');
    expect(r.meta).toMatchObject({ app: 'open-book-reader', mode: 'images', reportSource: 'gallery-toolbar' });
    expect(r.meta.imageCount).toBeGreaterThan(0);
  });

  test('the Size slider changes column count and persists it (as a count, not px)', async ({ page }) => {
    await openGallery(page);
    const before = (await galleryState(page)).cols; // the default (4, clamped to the screen)
    expect(before).toBeGreaterThan(2);              // sanity: the default isn't already the minimum
    await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
      r.value = r.max; // fully right = biggest images = fewest columns
      r.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((await galleryState(page)).cols).toBe(2); // 2-up at the top of the range

    // The persist is debounced (dragging fires `input` repeatedly, which would otherwise
    // spam chrome.storage.sync) — poll for the write to land rather than reading it
    // synchronously. Same approach as the auto-scroll-speed persistence tests.
    await expect
      .poll(() => page.evaluate(() => new Promise((r) =>
        chrome.storage.sync.get('obr_settings', (d) => r((d.obr_settings || {}).galleryColumns)))))
      .toBe(2);
  });

  test('the Size slider preserves scroll position (does not snap to top)', async ({ page }) => {
    await openGallery(page);
    // Force overflow and scroll into the wall so there's a position worth protecting.
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').style.maxHeight = '160px'; });
    await page.evaluate(() => { const s = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll'); s.scrollTop = s.scrollHeight; });
    const before = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop);
    expect(before).toBeGreaterThan(0);
    const colsBefore = (await galleryState(page)).cols;

    // Drag to the fewest columns (largest tiles) to force a column-count change -> a full relayout.
    await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
      r.value = r.max;
      r.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Guard against a false pass: the relayout must actually have fired (column
    // count changed). Otherwise the slider skips layoutAll and scroll is trivially kept.
    expect((await galleryState(page)).cols).toBeLessThan(colsBefore);
    const after = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop);
    expect(after).toBeGreaterThan(0); // did NOT snap back to the top
  });

  test('the Size slider tops out at a 2-column grid on any screen width', async ({ page }) => {
    // The ceiling is derived from the viewport, so "biggest" always means 2-up — not a fixed
    // px cap that lands on 3-4 columns on a wide monitor (or a single full-width image).
    for (const width of [820, 1400, 2200]) {
      await page.setViewportSize({ width, height: 900 });
      await openGallery(page);
      const cols = await page.evaluate(() => {
        const r = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
        r.value = r.max; // drag the knob fully to the right
        r.dispatchEvent(new Event('input', { bubbles: true }));
        return document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.col').length;
      });
      expect(cols, `${width}px viewport`).toBe(2);
      await page.evaluate(() => globalThis.OBR.closeGallery());
    }
  });

  test('the Size slider bottoms out at 8 columns on a wide monitor', async ({ page }) => {
    // MIN_TILE alone would offer ~16 columns at 2560px; the cap keeps the smallest end usable.
    await page.setViewportSize({ width: 2560, height: 900 });
    await openGallery(page);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const el = root.querySelector('.range');
      el.value = el.min; // fully left = smallest images = most columns
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { min: +el.min, max: +el.max, cols: root.querySelectorAll('.col').length };
    });
    expect(r.cols).toBe(8);
    expect(r.max - r.min + 1).toBe(7); // 8..2 columns, one notch each
  });

  test('every Size notch changes the column count (no dead zone)', async ({ page }) => {
    // The old px-width slider wasted its whole low-count end on the "2 columns" plateau. A
    // count slider must move the layout by exactly one column per notch across the range.
    await page.setViewportSize({ width: 1400, height: 900 });
    await openGallery(page);
    const counts = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      const r = root.querySelector('.range');
      const seen = [];
      for (let v = +r.min; v <= +r.max; v++) {
        r.value = v; r.dispatchEvent(new Event('input', { bubbles: true }));
        seen.push(root.querySelectorAll('.col').length);
      }
      return seen;
    });
    // Filling the bar drops the count by exactly one each notch, ending at a 2-up grid.
    expect(counts[0]).toBeGreaterThan(2); // leftmost = most columns (smallest images)
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBe(counts[i - 1] - 1);
    expect(counts[counts.length - 1]).toBe(2); // fully right = biggest = 2 columns
  });
});

// A relayout that makes every tile again lets go of pictures already on screen: if the browser
// has freed them by the time the new tiles ask, the grid goes black and downloads them all a
// second time. With the browser's cache off, every new <img> has to ask the network, so a
// picture that was let go shows up as a request.
test.describe('a relayout keeps the pictures it has loaded', () => {
  let asked; // every picture request, in order
  test.beforeEach(async ({ page }) => {
    asked = [];
    await page.route('**/pics/*.png', (r) => { asked.push(r.request().url()); return r.fulfill({ path: 'tests/fixtures/photo-400.png' }); });
    await gotoFixture(page, 'thin-page.html');
  });
  async function openPictures(page, n, attrs) {
    await page.evaluate(({ n, attrs }) => {
      document.body.innerHTML = Array.from({ length: n }, (_, i) => `<img ${attrs}="/pics/${i}.png" width="400" height="300">`).join('');
    }, { n, attrs });
    await injectGallery(page);
    await openGallery(page);
  }
  const grid = (page) => page.evaluate(() => {
    const root = document.getElementById('obr-gallery-host').shadowRoot;
    const box = root.querySelector('.scroll').getBoundingClientRect();
    const tiles = [...root.querySelectorAll('.tile')], isLoaded = (t) => t.querySelector('img').naturalWidth > 0;
    const seen = tiles.filter((t) => { const r = t.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; });
    return { n: tiles.length, loaded: tiles.filter(isLoaded).length, blank: seen.filter((t) => !isLoaded(t)).length,
      cols: root.querySelectorAll('.col').length, rows: root.querySelectorAll('.row').length };
  });
  const sizeTo = (page, end) => page.evaluate((end) => {
    const r = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
    r.value = r[end];
    r.dispatchEvent(new Event('input', { bubbles: true }));
  }, end);

  test('a Size step, a layout switch and a hide download nothing again', async ({ page }) => {
    const N = 12;
    // The page's own loader never swaps these in, so the grid alone holds the pictures.
    await openPictures(page, N, 'src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" data-src');
    await expect.poll(() => grid(page).then((g) => g.loaded)).toBe(N);
    expect((await grid(page)).cols).toBeGreaterThan(2);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    asked.length = 0;

    await sizeTo(page, 'max');
    expect(await grid(page), 'Size').toMatchObject({ n: N, loaded: N, cols: 2 });

    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
    expect(await grid(page), 'Ordered').toMatchObject({ n: N, loaded: N, cols: 0, rows: N / 2 });
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(false));
    expect(await page.evaluate(() => { // back in Wall, a tile fills its column whatever its row had it at
      const col = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.col');
      return Math.round(col.clientWidth - col.querySelector('.tile').getBoundingClientRect().width);
    })).toBe(0);

    await clickInGallery(page, '.tile[data-idx="0"] >> .tile-hide');
    await page.evaluate(() => {
      const opts = [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.hm-opt')];
      opts.find((b) => b.querySelector('.hm-s').textContent.endsWith('/pics/0.png')).click(); // "Hide this image"
    });
    expect(await grid(page), 'Hide').toMatchObject({ n: N - 1, loaded: N - 1 });
    await page.waitForTimeout(300); // a request any of the four made would be out by now
    expect(asked).toEqual([]);

    // The hide renumbered the tiles it kept: each still opens its own picture.
    await clickInGallery(page, '.tile[href$="/pics/5.png"]');
    expect(await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-img').src)).toMatch(/\/pics\/5\.png$/);
  });

  // An unloaded page copy with a width and no height measures 700x0. The tile's own picture has the
  // real shape, and a tile that is kept fires no second load to put a wrong one right.
  test('a hide leaves Ordered rows level when the page never loaded its own copies', async ({ page }) => {
    const SHAPES = ['vpic-wide-900x590', 'vpic-tall-480x700', 'vpic-square-600x600']; // none narrow enough for its tile to be capped
    await page.route('**/shapes/*.png', (r) => r.fulfill({ path: `tests/fixtures/${SHAPES[parseInt(r.request().url().split('/shapes/')[1], 10) % 3]}.png` }));
    await page.evaluate(() => {
      document.body.innerHTML = '<div style="width:700px">' + Array.from({ length: 13 }, (_, i) => `<div style="height:1500px"></div>
        <img loading="lazy" style="width:100%" sizes="700px" srcset="/shapes/${i}-s.png 700w, /shapes/${i}-l.png 1600w">`).join('') + '</div>';
    });
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveGalleryPref(globalThis.OBR.normalizeHost(location.href), { ordered: true, cols: 3 }));
    await openGallery(page);
    await expect.poll(() => grid(page).then((g) => g.loaded)).toBe(13);
    const tilt = () => page.evaluate(() => Math.max(...[...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.row')].map((r) => {
      const h = [...r.children].map((t) => t.getBoundingClientRect().height);
      return Math.max(...h) - Math.min(...h);
    })));
    expect(await tilt()).toBeLessThan(4); // whole-pixel widths leave a row a pixel or two apart
    await page.evaluate(() => globalThis.OBR._galleryHide(globalThis.OBR.hidePatternsFor(new URL('/shapes/12-l.png', location.href).href).image));
    expect(await grid(page)).toMatchObject({ n: 12, loaded: 12 });
    expect(await tilt()).toBeLessThan(4);
  });

  test('a picture not loaded yet when the Size changes still loads once it is scrolled to', async ({ page }) => {
    await openPictures(page, 200, 'loading="lazy" src'); // sized, so a tile holds its place unloaded
    await expect.poll(() => grid(page).then((g) => g.blank)).toBe(0);
    expect((await grid(page)).loaded).toBeLessThan(200); // the far end is still waiting to load
    await sizeTo(page, 'max');
    await page.evaluate(() => { const s = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll'); s.scrollTop = s.scrollHeight; });
    await expect.poll(() => grid(page).then((g) => g.blank)).toBe(0);
  });
});

// Counted at a real server: page.route turns the browser's cache off, and with it the sharing between
// the page's pictures and the grid's that these tests are about.
test.describe('asking for pictures', () => {
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  const PNG = fs.readFileSync('tests/fixtures/photo-400.png');
  let server, html, answer, asked; // answer(url, headers, nth) -> a status; asked: every picture request
  test.beforeEach(async ({ page }) => {
    asked = []; answer = () => 200;
    server = http.createServer((q, r) => {
      if (!q.url.startsWith('/pics/')) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(html); }
      const status = answer(q.url, q.headers, asked.filter((a) => a.url === q.url).length + 1);
      asked.push({ url: q.url, status, referer: q.headers.referer || '' });
      r.writeHead(status, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      r.end(status === 200 ? PNG : '');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    await gotoFixture(page, 'thin-page.html'); // installs the shims for every later page
  });
  test.afterEach(() => { server.closeAllConnections(); server.close(); });
  const openPics = (page, n, img) => openHtml(page, Array.from({ length: n }, (_, i) => `<p><img ${img(i)} width="400" height="300"></p>`).join(''));
  async function openHtml(page, body) {
    html = '<!doctype html>' + body;
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(() => globalThis.chrome.storage.sync.set({ obr_settings: { galleryAutoLoad: false } }, () => {}));
    await injectGallery(page);
    await openGallery(page);
  }
  const tiles = (page) => page.evaluate(() => {
    const all = [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile img')];
    return { n: all.length, loaded: all.filter((i) => i.naturalWidth > 0 && getComputedStyle(i).visibility === 'visible').length };
  });
  const downloads = () => { // url -> how many times it was sent in full
    const out = {};
    for (const a of asked) if (a.status === 200) out[a.url] = (out[a.url] || 0) + 1;
    return out;
  };
  const once = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/pics/${i}.png`, 1]));
  // Everything that shows a picture again: both layouts, a Size step, the big view and its strip, a reopen.
  async function useEverything(page) {
    await page.evaluate(async (steps) => {
      const root = document.getElementById('obr-gallery-host').shadowRoot, pause = () => new Promise((r) => setTimeout(r, 40));
      globalThis.OBR._gallerySetLayout(true); await pause();
      globalThis.OBR._gallerySetLayout(false); await pause();
      const size = root.querySelector('.range');
      size.value = size.max; size.dispatchEvent(new Event('input', { bubbles: true })); await pause();
      root.querySelector('.tile').click();
      for (let i = 1; i < steps; i++) { await pause(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); }
      globalThis.OBR.closeGallery();
      await globalThis.OBR.openGallery();
    }, (await tiles(page)).n);
    await page.waitForTimeout(400); // a request any of it made would be out by now
  }

  test('a picture refused once comes back by itself, and none is downloaded twice', async ({ page }) => {
    const N = 12;
    answer = (url, h, nth) => (nth === 1 && parseInt(url.slice(6), 10) % 2 ? 503 : 200);
    await openPics(page, N, (i) => `src="${BLANK}" data-src="/pics/${i}.png"`);
    await expect.poll(() => tiles(page)).toEqual({ n: N, loaded: N });
    await useEverything(page);
    expect(await tiles(page)).toEqual({ n: N, loaded: N });
    expect(downloads()).toEqual(once(N));
    expect(asked.length).toBe(N + N / 2); // and only the refused ones were asked for again
  });

  test('a picture the page has loaded is not downloaded again, whichever way the page asked for it', async ({ page }) => {
    const N = 12, WAYS = ['', 'crossorigin="anonymous"', 'referrerpolicy="no-referrer"', 'crossorigin="use-credentials" referrerpolicy="origin"'];
    await openPics(page, N, (i) => `${WAYS[i % 4]} src="/pics/${i}.png"`);
    await expect.poll(() => tiles(page)).toEqual({ n: N, loaded: N });
    await useEverything(page);
    expect(downloads()).toEqual(once(N));
    expect(asked.length).toBe(N);
  });

  test('a host that refuses a referrer serves the grid and the big view as it serves the page', async ({ page }) => {
    answer = (url, h) => (/hot/.test(url) && h.referer ? 403 : 200);
    await openPics(page, 6, (i) => i % 2 ? `src="${BLANK}" data-src="/pics/${i}.png"`
      : `referrerpolicy="no-referrer" src="/pics/hot-${i}.png" srcset="/pics/hot-${i}.png 400w, /pics/hot-${i}-big.png 1600w" sizes="400px"`);
    await expect.poll(() => tiles(page)).toEqual({ n: 6, loaded: 6 });
    await useEverything(page);
    expect(asked.filter((a) => a.status !== 200)).toEqual([]);
    expect(asked.filter((a) => /-big/.test(a.url)).length).toBe(3); // the big view's own files
    const plain = asked.filter((a) => !/hot/.test(a.url));
    expect(plain.length).toBe(3);
    expect(plain.every((a) => a.referer)).toBe(true); // a picture the page did not mark keeps its referrer
  });

  test('a picture the page asked for in a way its host refuses still shows in the grid', async ({ page }) => {
    // Another origin, and no Access-Control-Allow-Origin: the page's own copies fail, a plain request does not.
    await openPics(page, 3, (i) => `crossorigin="anonymous" src="http://localhost:${server.address().port}/pics/${i}.png"`);
    await expect.poll(() => tiles(page)).toEqual({ n: 3, loaded: 3 });
    expect(await page.evaluate(() => [...document.images].filter((i) => i.naturalWidth).length)).toBe(0);
  });

  test('a crossorigin picture the page has not loaded yet, which its host refuses, still shows in the grid and the big view', async ({ page }) => {
    const N = 60, FAR = 48;
    await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: N }, (_, i) => `<img crossorigin="anonymous" loading="lazy" src="http://localhost:${server.address().port}/pics/${i}.png" width="400" height="300">`).join(''));
    await press(page, `.tile[data-idx="${FAR}"]`); // its tile is too far down to have loaded
    await expect.poll(() => bigView(page)).toEqual({ file: `${FAR}.png`, shown: true });
    await expect.poll(() => thumbLoaded(page, FAR)).toBe(true);
    await page.keyboard.press('Escape');
    await seeAll(page);
    await expect.poll(() => tiles(page)).toEqual({ n: N, loaded: N });
  });

  const seeAll = (page) => page.evaluate(async () => {
    for (const t of document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile')) { t.scrollIntoView(); await new Promise((r) => setTimeout(r, 30)); }
  });
  const atDpr = async (page, context, deviceScaleFactor, width = 1280, height = 720) => (await context.newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width, height, screenWidth: 1280, screenHeight: 720, deviceScaleFactor, mobile: false });
  const bigView = (page) => page.evaluate(() => { const im = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-img'); return { file: im.src.replace(/.*\//, ''), shown: im.naturalWidth > 0 }; });
  // Scrolled to first: the strip's own scroll can stop short while the thumbs before this one are still growing.
  const thumbLoaded = (page, i) => page.evaluate((i) => { const t = document.getElementById('obr-gallery-host').shadowRoot.querySelector(`.lb-thumb[data-idx="${i}"]`); t.scrollIntoView(); return t.naturalWidth > 0; }, i);
  const press = (page, sel) => page.evaluate((sel) => document.getElementById('obr-gallery-host').shadowRoot.querySelector(sel).click(), sel);
  const loadPage = async (page) => {
    await page.evaluate(() => { for (const i of document.images) i.loading = 'eager'; });
    await page.waitForFunction(() => [...document.images].every((i) => i.naturalWidth > 0));
  };
  const ticked = (page) => page.evaluate(() => [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.sel')].map((t) => t.href.replace(/.*\//, '')).sort());
  // The pictures asked for more than once, by their number, whatever the size.
  const twice = () => { const pics = asked.map((a) => parseInt(a.url.slice(6), 10)); return pics.filter((n, i) => pics.indexOf(n) !== i); };

  // A page that offers a picture in sizes loads the one its slot needs. The grid takes that same file,
  // before the page has loaded it or after; the big view takes the next one as wide as the screen, 1600,
  // and not the largest. (A tile here is about 300 pixels wide: by its own width it would pick the 320 one.)
  const sizes = (i) => [200, 320, 400, 1600, 3200].map((w) => `/pics/${i}-${w}.png ${w}w`).join(', ');
  // What lazysizes does: "auto" is the slot's width, or that of what holds it while the slot is under 40.
  const LAZY_JS = `<script>addEventListener('scroll', () => document.querySelectorAll('img[data-sizes]').forEach((i) => {
    if (i.done || i.getBoundingClientRect().top > innerHeight + 300) return;
    let slot = i; while (slot.offsetWidth < 40) slot = slot.parentElement;
    for (const e of [...i.closest('p').querySelectorAll('source'), i]) if (e.dataset.srcset) { e.sizes = slot.offsetWidth + 'px'; e.srcset = e.dataset.srcset; }
    if (i.dataset.src) i.src = i.dataset.src;
    i.done = true;
  }));</script>`;
  for (const [how, img] of [
    ['srcset and sizes', (i) => `<img loading="lazy" sizes="400px" srcset="${sizes(i)}" src="/pics/${i}-1600.png" width="400" height="300">`],
    ['sizes="auto"', (i) => `<img loading="lazy" sizes="auto" srcset="${sizes(i)}" width="400" height="300">`],
    ['sizes that calculate', (i) => `<img loading="lazy" sizes="(max-width: 300px) 100vw, min(430px - 30px, 700px)" srcset="${sizes(i)}" width="400" height="300">`],
    ['1.5x and 2x beside a src', (i) => `<img loading="lazy" src="/pics/${i}-400.png" srcset="/pics/${i}-800.png 1.5x, /pics/${i}-1600.png 2x" width="400" height="300">`],
    ['1x and 2x', (i) => `<img loading="lazy" srcset="/pics/${i}-400.png 1x, /pics/${i}-1600.png 2x" width="400" height="300">`],
    ['a <picture>, by type and screen', (i) => `<picture><source type="image/x-nope" srcset="/pics/${i}-1600.png"><source media="(max-width: 300px)" srcset="/pics/${i}-200.png">`
      + `<source type="image/webp" sizes="400px" srcset="${sizes(i)}"><img loading="lazy" src="/pics/${i}-1600.png" width="400" height="300"></picture>`],
    ['a lazy script\'s data-srcset', (i) => `<img src="${BLANK}" data-sizes="auto" data-srcset="${sizes(i)}" width="400" height="300">`],
    ['a lazy script\'s data-src and data-srcset', (i) => `<img src="${BLANK}" data-sizes="auto" data-src="/pics/${i}-320.png" data-srcset="${sizes(i)}" width="400" height="300">`],
    ['a lazy script\'s stand-in a pixel wide', (i) => `<span style="display:block;width:400px"><img src="${BLANK}" data-sizes="auto" data-srcset="${sizes(i)}"></span>`],
    ['a lazy script\'s <picture> in two formats', (i) => `<picture><source type="image/webp" data-srcset="${sizes(i)}"><img src="${BLANK}" data-sizes="auto" data-srcset="/pics/${i}-1600.png 1600w" width="400" height="300"></picture>`],
    ['a lazy script\'s <picture> over a data-src', (i) => `<picture><source data-srcset="${sizes(i)}"><img src="${BLANK}" data-sizes="auto" data-src="/pics/${i}-old.png" width="400" height="300"></picture>`],
    ['crossorigin', (i) => `<img crossorigin="anonymous" loading="lazy" sizes="400px" srcset="${sizes(i)}" width="400" height="300">`],
  ]) test(`the grid shows a picture in the size the page picks: ${how}`, async ({ page }) => {
    const N = 16;
    await openHtml(page, LAZY_JS + Array.from({ length: N }, (_, i) => `<p style="margin-bottom:300px">${img(i)}</p>`).join(''));
    await page.evaluate(() => globalThis.OBR._galleryRescan()); // the page loads its own copies as the sweep passes them
    await expect.poll(() => page.evaluate(() => [...document.images].filter((i) => i.naturalWidth > 1).length)).toBe(N);
    await seeAll(page);
    await expect.poll(() => tiles(page)).toEqual({ n: N, loaded: N });
    const files = () => asked.map((a) => a.url).sort();
    expect(files()).toEqual(Array.from({ length: N }, (_, i) => `/pics/${i}-400.png`).sort());
    await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile').click());
    await expect.poll(() => files().filter((u) => !/-400/.test(u))).toEqual(['/pics/0-1600.png']); // the one enlarged
    await page.waitForTimeout(300);
    expect(asked.length).toBe(N + 1); // the strip's thumbs asked for nothing new
  });

  // Hiding one collects the page again while the others' tiles still wait for theirs.
  for (const dpr of [1, 2]) for (const hide of [false, true]) test(`pictures picked by size are drawn at their file's width, not at their slot's on the page, at ${dpr}x${hide ? ', after a hide' : ''}`, async ({ page, context }) => {
    const N = 48, errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await atDpr(page, context, dpr);
    await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: N }, (_, i) => `<img loading="lazy" sizes="120px" srcset="/pics/${i}.png 400w" width="120" height="90">`).join(''));
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true)); // Ordered: a tile is never wider than its picture
    if (hide) await page.evaluate(() => globalThis.OBR._galleryHide(globalThis.OBR.hidePatternsFor(new URL('/pics/0.png', location.href).href).image));
    await seeAll(page);
    const n = N - (hide ? 1 : 0);
    await expect.poll(() => tiles(page)).toEqual({ n, loaded: n });
    await expect.poll(() => page.evaluate(() => [...new Set([...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile')].map((t) => Math.round(t.getBoundingClientRect().width)))])).toEqual([402]); // 400 and its border
    await page.setViewportSize({ width: 2400, height: 720 });
    await page.waitForTimeout(300);
    expect(twice()).toEqual([]);
    expect(errors).toEqual([]);
  });

  const setSize = (page, end) => page.evaluate((end) => { const size = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range'); size.value = size[end]; size.dispatchEvent(new Event('input', { bubbles: true })); }, end);
  for (const [how, grow] of [['by Size', (page) => setSize(page, 'max')], ['by a wider window', (page) => page.setViewportSize({ width: 2560, height: 720 })]]) {
    test(`tiles made larger ${how} before their pictures load get files for the larger size`, async ({ page }) => {
      const FAR = 40;
      await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: 60 }, (_, i) => `<img loading="lazy" sizes="120px" srcset="${sizes(i)}" width="120" height="90">`).join(''));
      await grow(page);
      await page.waitForTimeout(400); // a resize lays the grid out after a pause
      await page.evaluate((i) => document.getElementById('obr-gallery-host').shadowRoot.querySelector(`.tile[data-idx="${i}"]`).scrollIntoView(), FAR);
      await expect.poll(() => asked.map((a) => a.url).filter((u) => u.startsWith(`/pics/${FAR}-`))).toEqual([`/pics/${FAR}-1600.png`]); // a tile here is about 600 pixels wide
    });
  }

  test('tiles made smaller while a picture is on its way do not ask for a smaller file too', async ({ page }) => {
    answer = (url, h, nth) => (nth === 1 ? 503 : 200); // its retry comes after the change
    await page.setViewportSize({ width: 1600, height: 720 });
    await openHtml(page, `<p style="height:6000px"></p><img loading="lazy" sizes="90px" srcset="${sizes(0)}" width="90" height="90">`);
    await expect.poll(() => asked.length).toBe(1);
    await setSize(page, 'min');
    await expect.poll(() => tiles(page)).toEqual({ n: 1, loaded: 1 });
    expect(new Set(asked.map((a) => a.url)).size).toBe(1);
    const wide = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile').getBoundingClientRect().width);
    expect(wide).toBeLessThan(parseInt(asked[0].url.split('-')[1], 10) / 1.5); // a smaller one would have done
  });

  // The page's copies load meanwhile, and a picture then goes by the URL of the size it loaded.
  for (const [how, img] of [
    ['', (i) => `<img loading="lazy" sizes="400px" srcset="${sizes(i)}" width="400" height="300">`],
    [' (a <picture> over a plain src)', (i) => `<picture><source type="image/webp" sizes="400px" srcset="${sizes(i)}"><img loading="lazy" src="/pics/${i}-old.png" width="400" height="300"></picture>`],
  ]) test(`ticked pictures stay ticked when another is hidden${how}`, async ({ page }) => {
    await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: 6 }, (_, i) => img(i)).join(''));
    await expect.poll(() => tiles(page)).toEqual({ n: 6, loaded: 6 });
    await press(page, '.tile[data-idx="1"] .check');
    await press(page, '.tile[data-idx="2"] .check');
    await loadPage(page);
    await page.evaluate(() => globalThis.OBR._galleryHide(globalThis.OBR.hidePatternsFor(new URL('/pics/5-400.png', location.href).href).image));
    expect((await galleryState(page)).selCount).toBe('2 / 5 selected');
    expect(await ticked(page)).toEqual(['1-400.png', '2-400.png']);
  });

  test('a tick stays with its picture when the page adds a small copy of it', async ({ page }) => {
    await openHtml(page, '<img src="/pics/0-800.png" width="400" height="300"><img src="/pics/1.png" width="400" height="300">');
    await expect.poll(() => tiles(page)).toEqual({ n: 2, loaded: 2 });
    await press(page, '.tile[data-idx="0"] .check');
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<picture><source sizes="120px" srcset="/pics/0-200.png 200w"><img src="/pics/0-800.png" width="120" height="90"></picture>'));
    await loadPage(page);
    await page.evaluate(() => globalThis.OBR._galleryHide(globalThis.OBR.hidePatternsFor(new URL('/pics/1.png', location.href).href).image));
    await expect.poll(() => tiles(page)).toEqual({ n: 2, loaded: 2 }); // the picture and its small copy
    expect((await galleryState(page)).selCount).toBe('1 / 2 selected');
    expect(await ticked(page)).toEqual(['0-800.png']);
  });

  // The last is page zoom at 50%: a window 2560 of its pixels wide, on a screen of 1280.
  for (const [dpr, big, width] of [[1, 1280], [2, 2560], [3, 5000], [0.5, 2560, 2560]]) test(`the big view takes a file as wide as the screen, a download the largest, at ${dpr}x`, async ({ page, context }) => {
    await atDpr(page, context, dpr, width);
    // Two crops of one picture, as a page offers for a wide and a narrow screen: the big view stays with the one shown.
    const list = (name, widths) => widths.map((w) => `/pics/${name}-${w}.png ${w}w`).join(', ');
    await openHtml(page, [0, 1].map((i) => `<picture><source media="(min-width: 600px)" sizes="400px" srcset="${list(i, [400, 800, 1200, 5000, 2560, 1280])}"><img sizes="400px" srcset="${list(i + '-narrow', [1300, 2600, 4000])}" width="400" height="300"></picture>`).join(''));
    await expect.poll(() => tiles(page)).toEqual({ n: 2, loaded: 2 });
    await page.evaluate(() => { globalThis.sent = []; globalThis.chrome.runtime.sendMessage = (m, cb) => { globalThis.sent.push(m); if (cb) cb({ ok: true }); };
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile').click(); });
    await expect.poll(() => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-img').src.replace(/.*\//, ''))).toBe(`0-${big}.png`);
    await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-dl').click());
    expect(await page.evaluate(() => globalThis.sent.filter((m) => m.type === 'obr-download-one').map((m) => m.url.replace(/.*\//, '')))).toEqual(['0-5000.png']);
  });

  test('the big view stays with the crop the page shows, for a picture not loaded yet too', async ({ page }) => {
    const N = 60;
    // An odd one has no file as wide as the screen; the crop for narrow screens has.
    await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: N }, (_, i) => `<picture><source media="(min-width: 600px)" sizes="400px" srcset="/pics/${i}-400.png 400w, /pics/${i}-1200.png 1200w${i % 2 ? '' : `, /pics/${i}-1300.png 1300w, /pics/${i}-3200.png 3200w`}"><img loading="lazy" sizes="400px" srcset="/pics/${i}-narrow.png 5000w" width="400" height="300"></picture>`).join(''));
    await press(page, '.tile[data-idx="0"]');
    await expect.poll(() => bigView(page)).toEqual({ file: '0-1300.png', shown: true });
    for (const file of [`${N - 1}-1200.png`, `${N - 2}-1300.png`]) { // round to the last ones, which nothing has asked for yet
      await page.keyboard.press('ArrowLeft');
      await expect.poll(() => bigView(page)).toEqual({ file, shown: true });
    }
  });

  test('the big view keeps the file on show when it is wider than the screen', async ({ page }) => {
    await openHtml(page, [0, 1].map((i) => `<img sizes="200vw" srcset="/pics/${i}-400.png 400w, /pics/${i}-1600.png 1600w, /pics/${i}-2560.png 2560w" width="400" height="300">`).join(''));
    await expect.poll(() => tiles(page)).toEqual({ n: 2, loaded: 2 });
    await press(page, '.tile');
    await expect.poll(() => bigView(page)).toEqual({ file: '0-2560.png', shown: true });
    expect(twice()).toEqual([]);
  });

  // The page's own file would be enlarged there. The next size up is enough: the largest stays unasked.
  for (const dpr of [1, 2]) test(`a picture whose slot is smaller than a tile comes in the size a tile needs, at ${dpr}x`, async ({ page, context }) => {
    await atDpr(page, context, dpr);
    await openHtml(page, `<p style="height:6000px"></p><img loading="lazy" sizes="(max-width: 400px) 50vw, calc(90px + 0px)" srcset="${sizes(0)}" width="90" height="90">`);
    await expect.poll(() => tiles(page)).toEqual({ n: 1, loaded: 1 });
    const wide = await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile').getBoundingClientRect().width);
    expect(wide).toBeGreaterThan(200); // the page's own file is too narrow for it at 1x and at 2x
    expect(wide).toBeLessThanOrEqual(320);
    expect(asked.map((a) => a.url)).toEqual(['/pics/0-320.png']);
  });

  test('widening the window asks for no picture again, in the grid or in the big view\'s strip', async ({ page }) => {
    const N = 60, FAR = 48, { width, height } = page.viewportSize();
    const loaded = (sel) => page.evaluate((sel) => document.getElementById('obr-gallery-host').shadowRoot.querySelector(sel).naturalWidth > 0, sel);
    const tile = `.tile[data-idx="${FAR}"]`;
    await openHtml(page, `<p style="height:6000px"></p>` + Array.from({ length: N }, (_, i) => `<img loading="lazy" sizes="${Math.floor(38000 / width)}vw" srcset="${sizes(i)}" width="400" height="300">`).join(''));
    expect(await loaded(`${tile} img`)).toBe(false); // too far down to have loaded: its thumb is first to ask
    await press(page, tile);
    await expect.poll(() => bigView(page)).toEqual({ file: `${FAR}-1600.png`, shown: true }); // as wide as the screen, not the largest
    await expect.poll(() => thumbLoaded(page, FAR)).toBe(true);
    await page.setViewportSize({ width: width * 2, height });
    await page.keyboard.press('Escape');
    await expect.poll(() => loaded(`${tile} img`)).toBe(true); // back in the grid, at that picture
    await page.waitForTimeout(500);
    expect(twice()).toEqual([FAR]); // the one enlarged: a second, wider file
  });

  test('a blurred set with the real one waiting beside it is not what the tile shows', async ({ page }) => {
    await openHtml(page, `<p style="height:6000px"></p><picture><source srcset="/pics/blur.png" data-srcset="${sizes(0)}"><img loading="lazy" src="/pics/0-400.png" width="400" height="300"></picture>`);
    await expect.poll(() => tiles(page)).toEqual({ n: 1, loaded: 1 });
    expect(asked.map((a) => a.url)).toEqual(['/pics/0-400.png']);
  });

  test('a leftover data-srcset of another picture does not change what the tile shows', async ({ page }) => {
    await openHtml(page, `<img src="${BLANK}" data-src="/pics/mine.png" data-srcset="/pics/other-400.png 400w, /pics/other-800.png 800w" width="400" height="300">`);
    await expect.poll(() => tiles(page)).toEqual({ n: 1, loaded: 1 });
    expect(asked.map((a) => a.url)).toEqual(['/pics/mine.png']);
  });

  test('a picture picked by size is tried again in that size', async ({ page }) => {
    answer = (url, h, nth) => (nth === 1 ? 503 : 200);
    await openHtml(page, `<p style="height:6000px"></p><img loading="lazy" sizes="400px" srcset="${sizes(0)}" width="400" height="300">`);
    await expect.poll(() => tiles(page)).toEqual({ n: 1, loaded: 1 });
    expect(asked.map((a) => a.url)).toEqual(['/pics/0-400.png', '/pics/0-400.png']);
  });

  // One asked for with CORS is asked for once more, at once, without: that is none of its retries.
  for (const cors of [false, true]) test(`a picture that is gone is asked for four times, then its tile goes${cors ? ' (crossorigin)' : ''}`, async ({ page }) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    answer = (url) => (url === '/pics/1.png' ? 404 : 200);
    if (cors) await openHtml(page, `<p style="height:6000px"></p>` + [0, 1, 2].map((i) => `<img crossorigin="anonymous" loading="lazy" src="/pics/${i}.png" width="400" height="300">`).join(''));
    else await openPics(page, 3, (i) => `src="${BLANK}" data-src="/pics/${i}.png"`);
    const tries = () => asked.filter((a) => a.url === '/pics/1.png').length - (cors ? 1 : 0);
    if (cors) await expect.poll(tries).toBe(1);
    const slot = () => page.evaluate(() => {
      const t = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile[href$="/pics/1.png"]');
      return t && getComputedStyle(t.querySelector('img')).visibility;
    });
    let n = 1;
    for (const ms of [1000, 3000, 8000]) {
      await expect.poll(slot).toBe('hidden'); // the slot is kept, without the browser's broken icon
      expect(tries()).toBe(n);
      await page.clock.runFor(ms - 100);
      expect(tries()).toBe(n);
      await page.clock.runFor(100);
      await expect.poll(tries).toBe(++n);
      await page.waitForTimeout(100); // its answer reaches the tile
    }
    await expect.poll(() => tiles(page)).toEqual({ n: 2, loaded: 2 });
    await page.clock.runFor(30000);
    expect(tries()).toBe(4);
  });

  test('a closed gallery stops asking for a picture that failed', async ({ page }) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    answer = () => 503;
    await openPics(page, 3, (i) => `src="${BLANK}" data-src="/pics/${i}.png"`);
    await expect.poll(() => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.retrying').length)).toBe(3);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await page.clock.runFor(30000);
    await page.waitForTimeout(200);
    expect(asked.length).toBe(3);
  });

  test('a reopen while a picture waits starts its tries over, and the old tile asks no more', async ({ page }) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    answer = () => 503;
    await openPics(page, 3, (i) => `src="${BLANK}" data-src="/pics/${i}.png"`);
    const waiting = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.retrying').length);
    await expect.poll(waiting).toBe(3);
    await page.evaluate(() => { globalThis.OBR.closeGallery(); return globalThis.OBR.openGallery(); });
    await expect.poll(() => asked.length).toBe(6);
    await expect.poll(waiting).toBe(3);
    for (const ms of [1000, 3000, 8000, 30000]) { await page.clock.runFor(ms); await page.waitForTimeout(250); }
    expect(asked.length).toBe(3 * (1 + 4)); // the first open's one try, then a full set
  });
});

test.describe('gallery downloads', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page);
    await openGallery(page);
  });

  test('selecting tiles updates the count and enables the download buttons', async ({ page }) => {
    expect((await galleryState(page)).selCount).toBe('0 / 6 selected');
    expect((await galleryState(page)).dlSelDisabled).toBe(true);

    await clickInGallery(page, '.tile >> nth=0 >> .check');
    const s = await galleryState(page);
    expect(s.selCount).toBe('1 / 6 selected');
    expect(s.dlSelDisabled).toBe(false);
  });

  test('per-tile download button asks the SW to download that image', async ({ page }) => {
    await clickInGallery(page, '.tile >> nth=1 >> .tile-dl');
    const msgs = await sentMessages(page);
    const one = msgs.find((m) => m.type === 'obr-download-one');
    expect(one).toBeTruthy();
    expect(one.url).toMatch(/^data:image\//);
    expect(one.filename).toMatch(/\.(png|jpg)$/);
  });

  // The grid keys skip a focused control so it can take Space, and a real click focuses the
  // control: had it kept focus, the next Space would toggle the selection back or download
  // again, PageDown would move the Size slider, and the arrows would stop scrolling the grid.
  test('a clicked control lets go of focus, so Space and the arrows still scroll the grid', async ({ page }) => {
    const sc = 'document.getElementById("obr-gallery-host").shadowRoot.querySelector(".scroll")';
    const top = () => page.evaluate(`${sc}.scrollTop`);
    const home = () => page.keyboard.press('Home'); // brings the toolbar back too, as a scroll from script does not
    // Measured from where the click left the grid: clicking a tile control scrolls it into view.
    const scrolls = async (key) => { const before = await top(); await page.keyboard.press(key); return (await top()) > before; };
    const selCount = async () => (await galleryState(page)).selCount;
    const downloads = async () => (await sentMessages(page)).filter((m) => m.type === 'obr-download-one').length;
    await page.evaluate(`${sc}.style.maxHeight = '120px'`);

    await clickInGallery(page, '.selall'); // the label, where a reader clicks it
    expect(await selCount()).toBe('6 / 6 selected');
    expect(await scrolls(' ')).toBe(true);
    expect(await selCount()).toBe('6 / 6 selected');

    await home();
    await clickInGallery(page, '.tile >> nth=0 >> .check');
    expect(await selCount()).toBe('5 / 6 selected');
    expect(await scrolls('ArrowDown')).toBe(true);
    expect(await scrolls(' ')).toBe(true);
    expect(await selCount()).toBe('5 / 6 selected');

    await home();
    await clickInGallery(page, '.tile >> nth=1 >> .tile-dl');
    await expect.poll(downloads).toBe(1);
    expect(await scrolls(' ')).toBe(true);
    expect(await downloads()).toBe(1);

    await home();
    const cols = (await galleryState(page)).cols;
    const size = page.locator('#obr-gallery-host >> label:has(.range)');
    await size.click({ position: { x: 4, y: (await size.boundingBox()).height / 2 } }); // its word, not the slider
    expect(await scrolls('PageDown')).toBe(true);
    expect((await galleryState(page)).cols).toBe(cols);
  });

  test('every image of a Save-selected batch survives, not just one', async ({ page }) => {
    // The per-image path fires N requests in parallel, and it is the one that meets the prompt
    // first — `downloads` is the permission not held at install. Each retry must carry its own
    // URL; keying the wait per TAB is what silently dropped N-1 of them.
    await page.evaluate(() => { window.__obrDeadChannel = true; });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-sel');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Waiting');

    await page.evaluate(() => { window.__obrDeadChannel = false; });
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 15000 }).toMatch(/Sent \d/);

    const tiles = (await galleryState(page)).tiles;
    const retried = await page.evaluate(
      () => window.__obrMsgs.filter((m) => m.type === 'obr-download-one' && m.noPrompt).map((m) => m.url)
    );
    expect(new Set(retried).size).toBe(tiles);
  });

  test('lightbox download button asks the SW to download the shown image', async ({ page }) => {
    await clickInGallery(page, '.tile >> nth=0');
    await clickInGallery(page, '.lb-dl');
    const msgs = await sentMessages(page);
    expect(msgs.some((m) => m.type === 'obr-download-one')).toBe(true);
  });

  test('a failed download is readable above the open lightbox and stays visible on return', async ({ page }) => {
    await page.evaluate(() => { OBR.sendSW = async () => ({ ok: false }); });
    await clickInGallery(page, '.tile >> nth=0');
    await clickInGallery(page, '.lb-dl');
    const status = page.locator('#obr-gallery-host .status');
    await expect(status).toHaveText('Download failed');
    // Text and layout boxes exist even behind the nearly opaque lightbox.
    expect(await status.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      el.style.pointerEvents = 'auto';
      const hit = el.getRootNode().elementFromPoint(x + width / 2, y + height / 2);
      el.style.removeProperty('pointer-events');
      return hit === el;
    })).toBe(true);
    await clickInGallery(page, '.lb-close');
    await expect(status).toBeVisible();
    await expect(status).toHaveText('Download failed');
  });
});

test.describe('gallery ZIP worker requests', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await page.evaluate(() => {
      document.body.replaceChildren(...Array.from({ length: 6 }, (_, i) =>
        Object.assign(document.createElement('img'), { src: `/photo-400.png?i=${i}` })));
    });
    await page.waitForFunction(() => [...document.images].every((image) => image.naturalWidth > 0));
    await injectGallery(page);
    await openGallery(page);
  });

  test('Select all + ZIP fetches every image and builds the archive', async ({ page }) => {
    await clickInGallery(page, '.selall-cb');
    expect((await galleryState(page)).selCount).toBe('6 / 6 selected');

    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('saved');

    const msgs = await sentMessages(page);
    const fetchMsg = msgs.find((m) => m.type === 'obr-fetch-bytes');
    expect(fetchMsg).toBeTruthy();
    expect(fetchMsg.urls).toHaveLength(6); // all collected images
  });

  test('ZIP names stay distinct when a suffix is also a filename, in either order', async ({ page }, testInfo) => {
    const names = ['photo.jpg', 'photo.jpg', 'PHOTO-1.jpg', 'tile-1.jpg', 'tile.jpg', 'tile.jpg'];
    await page.evaluate((names) => {
      OBR.fetchPictures = (urls, use) => Promise.all(urls.map((_, i) =>
        use(new Uint8Array([i]), new URL('/' + i + '/' + names[i], location.href).href)));
      OBR.saveBlob = (blob) => { window.archive = blob; };
    }, names);
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await page.waitForFunction(() => window.archive);
    const zip = testInfo.outputPath('images.zip');
    fs.writeFileSync(zip, Buffer.from(await page.evaluate(async () => [...new Uint8Array(await window.archive.arrayBuffer())])));
    const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
    expect(entries).toHaveLength(names.length);
    expect(new Set(entries.map((name) => name.toLowerCase())).size).toBe(names.length);
    entries.forEach((name, i) => expect([...execFileSync('unzip', ['-p', zip, name])]).toEqual([i]));
  });

  test('the ZIP anchor never enters the page DOM', async ({ page }) => {
    // The blob URL saveBlob mints belongs to the PAGE's origin, so an <a download>
    // carrying it in the page's light DOM is a readable handle on an archive the worker
    // built with host permissions the page does not have. The regression lives in the
    // DELIVERY step, not in the ZIP writer, so the assertion watches the document —
    // a test on _buildZip could never fail on this.
    await page.evaluate(() => {
      globalThis.__obrSeenAnchors = [];
      new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.addedNodes) {
            if (n.nodeType !== 1) continue;
            const hits = n.tagName === 'A' ? [n] : Array.from(n.querySelectorAll ? n.querySelectorAll('a') : []);
            for (const a of hits) {
              globalThis.__obrSeenAnchors.push({ download: a.getAttribute('download'), href: (a.getAttribute('href') || '').slice(0, 5) });
            }
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    });

    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('saved');

    const anchors = await page.evaluate(() => globalThis.__obrSeenAnchors);
    // The archive was really built and delivered (guards against a vacuously green
    // assertion if the ZIP path stopped running at all).
    const msgs = await sentMessages(page);
    expect(msgs.some((m) => m.type === 'obr-fetch-bytes')).toBe(true);
    expect(anchors.filter((a) => a.download !== null || a.href === 'blob:')).toEqual([]);
  });

  /* R1 — a download that outlives the worker that asked for permission.
   *
   * A permission prompt is a human pause, an MV3 worker idles out at ~30s, and when it dies it
   * takes the sendResponse channel with it. The old code read that null as "Download failed"
   * and told the user so while the request was perfectly alive.
   *
   * The real trigger can't be reproduced here — Playwright's CDP attachment keeps workers
   * alive — but what the PAGE sees can be, exactly: sendMessage answering undefined.
   * __obrDeadChannel does that, then flips off to stand for the fresh worker. */

  test('a dead channel is retried, not reported as a failure', async ({ page }) => {
    await page.evaluate(() => { window.__obrDeadChannel = true; });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Waiting');

    await page.evaluate(() => { window.__obrDeadChannel = false; }); // the grant lands
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 15000 }).toContain('saved');

    const sent = await page.evaluate(() => window.__obrMsgs.filter((m) => m.type === 'obr-fetch-bytes'));
    expect(sent.length).toBeGreaterThan(1);                    // it asked again
    expect(sent[0].noPrompt).toBeUndefined();                  // the FIRST ask may open the prompt
    expect(sent.slice(1).every((m) => m.noPrompt)).toBe(true); // no retry opens a second one
    const retries = sent.filter((m) => m.askOnly).slice(1);
    expect(retries.length).toBeGreaterThan(0);
    for (const r of retries) expect(r.urls).toEqual(sent[0].urls); // same ask, re-sent verbatim
  });

  test('once a waited-for grant lands, the status stops saying it is waiting', async ({ page }) => {
    // The pictures download after the grant; "Waiting for permission…" over that would be wrong.
    await page.evaluate(() => {
      window.__obrDeadChannel = true;
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.status');
      window.__obrStatuses = [];
      new MutationObserver(() => window.__obrStatuses.push(el.textContent))
        .observe(el, { childList: true, characterData: true, subtree: true });
    });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Waiting');
    await page.evaluate(() => { window.__obrDeadChannel = false; }); // the grant lands
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 15000 }).toContain('saved');
    const seen = await page.evaluate(() => window.__obrStatuses);
    expect(seen.slice(seen.lastIndexOf('Waiting for permission…') + 1)).toContain('Zipping…');
  });

  test('a page sweep that ends during a download leaves the download\'s message up', async ({ page }) => {
    await page.evaluate(async () => {
      window.__obrDeadChannel = true;
      const $ = (sel) => document.getElementById('obr-gallery-host').shadowRoot.querySelector(sel);
      $('.selall-cb').click();
      // Load all, disabled while its sweep runs. In one go: on a page this short the sweep is over
      // before a second click could come from the test.
      while (!$('.rescan').disabled) { $('.rescan').click(); await new Promise((r) => setTimeout(r, 0)); }
      $('.dl-zip').click();
    });
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Waiting');
    const sweeping = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.rescan').disabled);
    await expect.poll(sweeping, { timeout: 20000 }).toBe(false);
    expect((await galleryState(page)).status).toContain('Waiting');
  });

  test('a page sweep that ends just after a download leaves its result up', async ({ page }) => {
    const seen = await page.evaluate(async () => {
      const $ = (sel) => document.getElementById('obr-gallery-host').shadowRoot.querySelector(sel);
      const until = async (ok) => { while (!ok()) await new Promise((r) => setTimeout(r, 0)); };
      $('.selall-cb').click();
      while (!$('.rescan').disabled) { $('.rescan').click(); await new Promise((r) => setTimeout(r, 0)); }
      $('.dl-zip').click();
      await until(() => $('.status').textContent.includes('saved'));
      const during = $('.rescan').disabled; // the download did finish first
      await until(() => !$('.rescan').disabled);
      return { during, status: $('.status').textContent };
    });
    expect(seen).toEqual({ during: true, status: expect.stringContaining('6 saved') });
  });

  test('a pending answer keeps waiting — only a real answer ends the wait', async ({ page }) => {
    // The worker replies {pending:true} while the prompt is still on screen. Without the
    // pending check that reads as a successful response carrying no results, i.e. a failure.
    await page.evaluate(() => { window.__obrDeadChannel = true; window.__obrPendingSends = 2; });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Waiting');

    await page.evaluate(() => { window.__obrDeadChannel = false; });
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 20000 }).toContain('saved');
  });

  test('a fetch that fails with the permission held is a failure, not a wait for permission', async ({ page }) => {
    // The permission ask was answered, so no prompt is on screen; the pictures then never came
    // back. Nothing is waiting on a human: the download ends as failed, and no picture is asked
    // for twice.
    await page.evaluate(() => {
      window.__obrFetchDies = true;
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.status');
      window.__obrStatuses = [];
      new MutationObserver(() => window.__obrStatuses.push(el.textContent))
        .observe(el, { childList: true, characterData: true, subtree: true });
    });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 5000 }).toBe('Download failed');
    expect(await page.evaluate(() => window.__obrStatuses)).not.toContain('Waiting for permission…');
    const fetches = (await sentMessages(page)).filter((m) => m.type === 'obr-fetch-bytes' && !m.askOnly);
    expect(fetches.flatMap((m) => m.urls)).toHaveLength(6); // each picture asked for once
  });

  test('a picture that arrives empty, or not at all, is counted as failed and the ZIP is still saved', async ({ page }) => {
    // The first answer has no bytes in it. The second site refuses the worker, then starts to
    // answer the page's own request and never ends.
    await page.evaluate(() => {
      OBR.PAGE_FETCH_MS = 400; // 30 seconds for real
      const real = chrome.runtime.sendMessage, urls = [];
      chrome.runtime.sendMessage = (msg, cb) => {
        if (msg.type !== 'obr-fetch-bytes' || msg.askOnly) return real(msg, cb);
        const url = msg.urls[0];
        if (urls.indexOf(url) < 0) urls.push(url);
        const n = urls.indexOf(url);
        if (n > 1) return real(msg, cb);
        setTimeout(() => cb({ results: [n ? { url, ok: false, refused: true } : { url, ok: true, b64: '' }] }), 0);
      };
      const fetched = window.__obrFetched = [], net = globalThis.fetch;
      globalThis.fetch = async (u, o) => {
        fetched.push(u);
        return Object.defineProperty(await net('/epub/wide.jpg?stall', o), 'url', { value: u });
      };
    });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toBe('Done — 4 saved, 2 failed');
    expect(await page.evaluate(() => window.__obrFetched.length)).toBe(1); // an empty answer is no refusal: not tried again
    expect(await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.dl-zip').disabled)).toBe(false);
  });

  test('a selection past the ZIP cap stops with a plain "too large", and saves nothing', async ({ page }) => {
    // The cap comes down below one stubbed picture (8 bytes), so the first answer crosses it.
    await page.evaluate(() => {
      globalThis.OBR.ZIP_MAX_BYTES = 4;
      globalThis.OBR.saveBlob = () => { window.__obrSaved = true; };
    });
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status))
      .toBe('Selection too large to ZIP (over 0 MB) — select fewer pictures');
    expect(await page.evaluate(() => window.__obrSaved)).toBeUndefined();
    // Past the cap it stops asking: fetching the rest is the memory the cap is there to spare.
    // Six pictures, more than are asked for at once, so a sixth send means it kept going.
    const fetches = (await sentMessages(page)).filter((m) => m.type === 'obr-fetch-bytes' && !m.askOnly);
    expect(fetches.length).toBeLessThan(6);
  });

});

test.describe('mode switching', () => {
  for (const delayedRead of ['loadSettings', 'loadGalleryPref', 'loadHidden']) {
    test(`a gallery waiting on ${delayedRead} cannot replace a newer reader`, async ({ page }) => {
      await gotoArticle(page);
      await injectAll(page);
      await page.evaluate((method) => {
        const original = OBR[method];
        OBR[method] = function (...args) {
          OBR[method] = original;
          return new Promise((resolve) => {
            window.__releaseGalleryRead = () => resolve(original.apply(OBR, args));
          });
        };
        window.__pendingGallery = OBR.openGallery();
      }, delayedRead);
      await page.waitForFunction(() => typeof window.__releaseGalleryRead === 'function');

      // A repeated request within one mode does not start a rival initialization.
      // It gets the open already under way, so whoever awaits it (the click handler) waits for that one.
      await page.evaluate(() => { window.__secondEnded = false; OBR.openGallery().then(() => { window.__secondEnded = true; }); });
      expect(await page.locator('#obr-gallery-host').count()).toBe(0);
      expect(await page.evaluate(() => window.__secondEnded)).toBe(false);
      await page.evaluate(() => OBR.open());
      const opened = await readState(page);
      expect(opened.present).toBe(true);
      expect(opened.title).toContain('Slow Reading');
      expect(opened.hostDisplay).not.toBe('none');

      await page.evaluate(async () => {
        window.__releaseGalleryRead();
        await window.__pendingGallery;
      });
      expect((await readState(page)).hostDisplay).not.toBe('none');
      expect(await page.locator('#obr-gallery-host').count()).toBe(0);
    });
  }

  test('a newer reader still waiting on settings wins over an earlier gallery', async ({ page }) => {
    await gotoArticle(page);
    await injectAll(page);
    await page.evaluate(() => {
      const original = OBR.loadGalleryPref;
      OBR.loadGalleryPref = (...args) => {
        OBR.loadGalleryPref = original;
        return new Promise((resolve) => {
          window.__releaseGalleryRead = () => resolve(original.apply(OBR, args));
        });
      };
      window.__pendingGallery = OBR.openGallery();
    });
    await page.waitForFunction(() => typeof window.__releaseGalleryRead === 'function');
    await page.evaluate(() => {
      const original = OBR.loadSettings;
      OBR.loadSettings = (...args) => {
        OBR.loadSettings = original;
        return new Promise((resolve) => {
          window.__releaseReaderRead = () => resolve(original.apply(OBR, args));
        });
      };
      window.__pendingReader = OBR.open();
    });
    await page.waitForFunction(() => typeof window.__releaseReaderRead === 'function');
    await page.evaluate(async () => {
      window.__releaseGalleryRead();
      await window.__pendingGallery;
      window.__releaseReaderRead();
      await window.__pendingReader;
    });

    const reader = await readState(page);
    expect(reader.present).toBe(true);
    expect(reader.hostDisplay).not.toBe('none');
    expect(reader.title).toContain('Slow Reading');
    expect(await page.locator('#obr-gallery-host').count()).toBe(0);
  });

  test('switches text <-> images and only one mode shows at a time', async ({ page }) => {
    await gotoArticle(page);
    await injectAll(page);

    // Open the text reader.
    await page.evaluate(() => globalThis.OBR.open());
    expect((await readState(page)).hostDisplay).not.toBe('none');

    // Reader -> gallery via the 🖼 Images segment of the mode toggle.
    await clickInReader(page, '.obr-seg-btn[data-act="images"]');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect((await readState(page)).hostDisplay).toBe('none'); // reader hidden

    // Gallery -> reader via the 📖 button.
    await clickInGallery(page, '.switch');
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect((await galleryState(page)).hostDisplay).toBe('none'); // gallery hidden
  });

  // Full screen belongs to the page, not to one overlay: the switch keeps it, each toolbar's
  // button reads it, and a user's close of either mode ends it.
  test('full screen survives the Text <-> Images switch and ends when reading does', async ({ page }) => {
    // Software rendering (Linux CI) can drop to a frame a second once the page idles, and each
    // click then waits about 2s on its stability check.
    test.slow();
    await gotoArticle(page);
    await page.evaluate(fullscreenShim);
    await injectAll(page);
    await openReader(page);
    const fsOn = () => page.evaluate(() => document.fullscreenElement === document.documentElement);
    const btn = (hostId, sel) => page.evaluate(([h, s]) => {
      const b = document.getElementById(h).shadowRoot.querySelector(s);
      return { label: b.getAttribute('aria-label'), hidden: b.hidden };
    }, [hostId, sel]);
    const READER_FS = '.obr-controls [data-act="fullscreen"]';
    expect(await btn('obr-host', READER_FS)).toEqual({ label: 'Full screen (F)', hidden: false });

    await holdReaderChrome(page);
    await clickInReader(page, READER_FS);
    await expect.poll(fsOn).toBe(true);
    await expect.poll(() => btn('obr-host', READER_FS)).toMatchObject({ label: 'Exit full screen (F)' });
    await page.keyboard.press('f');               // F leaves it, and takes it back
    await expect.poll(fsOn).toBe(false);
    await page.keyboard.press('f');
    await expect.poll(fsOn).toBe(true);

    await holdReaderChrome(page);
    await clickInReader(page, '.obr-seg-btn[data-act="images"]');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect(await fsOn()).toBe(true);              // the switch kept it
    expect(await btn('obr-gallery-host', '.btn.fullscreen')).toEqual({ label: 'Exit full screen', hidden: false });
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(fsOn).toBe(false);
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(fsOn).toBe(true);
    await clickInGallery(page, '.switch');        // and back the other way
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect(await fsOn()).toBe(true);

    await holdReaderChrome(page);
    await clickInReader(page, '.obr-controls [data-act="close"]');
    await expect.poll(fsOn).toBe(false);          // a user's close ends it
    await page.evaluate(() => OBR.openGallery());
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(fsOn).toBe(true);
    await clickInGallery(page, '.close');
    await expect.poll(fsOn).toBe(false);
  });

  // The browser's OWN full screen (the green button, Ctrl+Cmd+F, F11) leaves fullscreenElement
  // null, and a page cannot leave it: only the worker reads and changes a window. A stand-in
  // worker answers obr-window with the state the test sets, and 'fullscreen' while the page's own
  // full screen is on, as Chrome does; the real handler is pinned in extension-load.spec.js. The
  // Fullscreen API shim makes a wrong requestFullscreen visible.
  test("the browser's own full screen flips both buttons, and each button leaves it", async ({ page }) => {
    test.slow(); // the same per-click frame wait as the test above
    await gotoArticle(page);
    await page.evaluate(fullscreenShim);
    await page.evaluate(() => {
      window.__win = 'maximized';
      window.__winAsks = [];
      window.__winSilent = false; // the worker never answers
      chrome.runtime = {
        lastError: null,
        sendMessage(m, cb) {
          if (m && m.type === 'obr-window') {
            window.__winAsks.push(m);
            if (window.__winSilent) return;
            if (m.exitFullscreen && window.__win === 'fullscreen') window.__win = m.restore;
          }
          const state = document.fullscreenElement ? 'fullscreen' : window.__win;
          const resp = m && m.type === 'obr-window' ? { state } : { ok: true };
          if (cb) setTimeout(() => cb(resp), 0);
        },
      };
    });
    await injectAll(page);
    await openReader(page);
    const pageFs = () => page.evaluate(() => document.fullscreenElement !== null);
    const label = (hostId, sel) => page.evaluate(([h, s]) =>
      document.getElementById(h).shadowRoot.querySelector(s).getAttribute('aria-label'), [hostId, sel]);
    const enterBrowserFs = () => page.evaluate(() => { window.__win = 'fullscreen'; dispatchEvent(new Event('resize')); });
    const lastAsk = () => page.evaluate(() => window.__winAsks[window.__winAsks.length - 1]);
    const READER_FS = '.obr-controls [data-act="fullscreen"]';
    await expect.poll(() => label('obr-host', READER_FS)).toBe('Full screen (F)');

    await enterBrowserFs();
    await expect.poll(() => label('obr-host', READER_FS)).toBe('Exit full screen (F)');
    await holdReaderChrome(page);
    await clickInReader(page, READER_FS);
    await expect.poll(() => page.evaluate(() => window.__win)).toBe('maximized'); // the state it had before
    expect(await lastAsk()).toEqual({ type: 'obr-window', exitFullscreen: true, restore: 'maximized' });
    expect(await pageFs()).toBe(false);           // never a page full screen on top of it
    await expect.poll(() => label('obr-host', READER_FS)).toBe('Full screen (F)');

    await enterBrowserFs();
    await expect.poll(() => label('obr-host', READER_FS)).toBe('Exit full screen (F)');
    await page.keyboard.press('f');               // F takes the same way out
    await expect.poll(() => page.evaluate(() => window.__win)).toBe('maximized');
    expect(await pageFs()).toBe(false);

    // The browser's own full screen replacing the page's at the same size (F11 over it): no
    // resize, so only the fullscreenchange can tell the button.
    await holdReaderChrome(page);
    await clickInReader(page, READER_FS);
    await expect.poll(pageFs).toBe(true);
    await page.evaluate(() => { window.__win = 'fullscreen'; return document.exitFullscreen(); });
    await expect.poll(() => label('obr-host', READER_FS)).toBe('Exit full screen (F)');
    await holdReaderChrome(page);
    await clickInReader(page, READER_FS);
    await expect.poll(() => page.evaluate(() => window.__win)).toBe('maximized');

    // Closed during the page's own full screen, whose 'fullscreen' answer was not the browser's:
    // with the worker silent from then on, the reopened button still offers to enter.
    const asked = await page.evaluate(() => window.__winAsks.length);
    await holdReaderChrome(page);
    await clickInReader(page, READER_FS);
    await expect.poll(pageFs).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__winAsks.length)).toBeGreaterThan(asked);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0))); // its answer is delivered
    await page.evaluate(() => { window.__winSilent = true; });
    await holdReaderChrome(page);
    await clickInReader(page, '.obr-controls [data-act="close"]');
    await expect.poll(pageFs).toBe(false);
    await openReader(page);
    expect(await label('obr-host', READER_FS)).toBe('Full screen (F)');
    await page.evaluate(() => { window.__winSilent = false; });

    await page.evaluate(() => { window.__win = 'fullscreen'; }); // no resize: the gallery asks on open
    await holdReaderChrome(page);
    await clickInReader(page, '.obr-seg-btn[data-act="images"]');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
    await expect.poll(() => label('obr-gallery-host', '.btn.fullscreen')).toBe('Exit full screen');
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(() => page.evaluate(() => window.__win)).toBe('maximized');
    expect(await pageFs()).toBe(false);
    await expect.poll(() => label('obr-gallery-host', '.btn.fullscreen')).toBe('Full screen');
    await enterBrowserFs();                        // and while the gallery is open
    await expect.poll(() => label('obr-gallery-host', '.btn.fullscreen')).toBe('Exit full screen');
    // Enabling auto-open injects the sentinel, which runs settings.js again in this same world.
    await page.addScriptTag({ path: CONTENT_FILES[0] });
    await clickInGallery(page, '.btn.fullscreen');
    await expect.poll(() => page.evaluate(() => window.__win)).toBe('maximized');
    expect(await pageFs()).toBe(false);
  });

  test('the reader mode toggle advertises the page image count on the Images segment', async ({ page }) => {
    await gotoImages(page); // image fixture: 5 large <img> + 2 tiny + 1 CSS background
    await injectAll(page);  // both engines, so OBR._imageCount is available

    await page.evaluate(() => globalThis.OBR.open());
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');

    // The lightweight badge count walks <img> + <source srcset> with the tiny
    // filter but deliberately SKIPS the background-image scan — so it sees the 5
    // large <img> (2 tiny filtered) and not the 1 CSS background the gallery keeps.
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 5');
  });

  test('the Images badge leaves out the images this site hides', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveHidden(
      globalThis.OBR.normalizeHost(location.href), ['css:#imgs img:first-child']));
    await page.evaluate(() => globalThis.OBR.open()); // the gallery has never opened in this tab
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 4');
  });

  test('the Images badge and the open grid both follow an address a lazy loader fills in later', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<img class="w1" width="300" height="300"><img class="w2" width="300" height="300">'));
    await page.evaluate(() => globalThis.OBR.open());
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 5');
    await page.waitForTimeout(700); // the open's own recount is over: only the change can move the number now
    await page.evaluate(() => document.querySelector('.w1').setAttribute('data-src', '/later/1.png'));
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 6');
    await page.evaluate(() => globalThis.OBR.openGallery());
    const tiles = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile').length);
    const before = await tiles();
    await page.waitForTimeout(2000); // past the sweeps that follow every open
    expect(await tiles()).toBe(before);
    await page.evaluate(() => document.querySelector('.w2').setAttribute('data-srcset', '/later/2.png 800w'));
    await expect.poll(tiles).toBe(before + 1);
  });

  test('the Images badge counts avatars for a user who shows them', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => { document.querySelector('#imgs img').className = 'avatar'; return globalThis.OBR.saveSettings({ galleryHideAvatars: false }); });
    await page.evaluate(() => globalThis.OBR.open()); // the gallery has never opened in this tab
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 5');
  });

  test('a longer count in the Images badge leaves the title its room', async ({ page }) => {
    await gotoImages(page);
    await page.evaluate(() => { document.title = 'A headline long enough to use whatever room the toolbar can give it'; });
    await injectAll(page);
    await page.evaluate(() => { const n = globalThis.OBR._imageCount; globalThis.OBR._imageCount = (s) => (window.__many ? 1284 : n(s) && 0); });
    await openReader(page);
    const title = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-doc-title').clientWidth);
    // Narrow the window until the title is down to about the least it keeps (TITLE_MIN), whatever the fonts here.
    for (let width = 1000, spare = 8; spare > 0 && width > 600; spare = await title() - 106) {
      await page.setViewportSize({ width: width -= spare, height: 800 });
      await page.waitForTimeout(250); // past the resize debounce
    }
    expect(await title()).toBeLessThanOrEqual(106);
    await page.evaluate(() => { window.__many = true; document.body.appendChild(document.createElement('img')); });
    await expect.poll(() => readState(page).then((s) => s.imagesBadge)).toBe(' · 1284');
    expect(await title()).toBeGreaterThanOrEqual(96);
  });

  // The page goes on loading under the reader, and image mode counts what is there when it opens.
  test('the Images badge follows the pictures the page loads while the reader is open', async ({ page }) => {
    await page.route('**/late/*.png', async (r) => {
      const tiny = r.request().url().includes('tiny');
      if (tiny) await page.waitForTimeout(900); // still loading, its size unknown, when it is first counted
      await r.fulfill({ path: tiny ? 'icons/icon16.png' : 'tests/fixtures/photo-400.png' });
    });
    await gotoImages(page); // 5 pictures
    await page.evaluate(() => { // a stand-in with nothing naming its picture: no count until its src is swapped
      document.body.insertAdjacentHTML('beforeend', '<img id="standin" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==">');
    });
    await injectAll(page);
    await page.evaluate(() => { // a lazy picture the page adds after the open's own count, before the reader is up: no load event tells of it
      const count = globalThis.OBR._imageCount;
      globalThis.OBR._imageCount = (s) => {
        globalThis.OBR._imageCount = count;
        const n = count(s);
        document.body.insertAdjacentHTML('beforeend', '<img id="early" data-src="/late/early.png">');
        return n;
      };
    });
    await openReader(page);
    const badge = () => readState(page).then((s) => s.imagesBadge);
    await expect.poll(badge, 'one that came while the reader was opening').toBe(' · 6');
    await page.evaluate(() => document.getElementById('early').remove());
    await expect.poll(badge).toBe(' · 5');

    await page.evaluate(() => { const i = document.getElementById('standin'); i.removeAttribute('width'); i.removeAttribute('height'); i.src = '/late/swapped.png'; });
    await expect.poll(badge, 'a swapped src').toBe(' · 6');
    await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div id="more">' + [1, 2, 3, 4, 5, 6].map((n) => `<p><img src="/late/${n}.png"></p>`).join('') + '</div>'); });
    await expect.poll(badge, 'pictures the page added').toBe(' · 12');
    await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<img src="/late/tiny.png">'); });
    await expect.poll(badge, 'one of unknown size').toBe(' · 13');
    await expect.poll(badge, 'dropped once it loads as an icon').toBe(' · 12');
    await page.evaluate(() => document.getElementById('more').remove());
    await expect.poll(badge, 'pictures the page took away').toBe(' · 6');
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="deep" style="padding-top:20000px"><img loading="lazy"></div>'));
    await page.waitForTimeout(700); // past the recount its arrival asked for
    expect(await badge()).toBe(' · 6');
    await page.evaluate(() => { document.querySelector('#deep img').src = '/late/deep.png'; });
    await expect.poll(badge, 'a src given off screen, where nothing loads').toBe(' · 7');
    expect(await page.evaluate(() => document.querySelector('#deep img').naturalWidth)).toBe(0);
    await page.evaluate(() => document.getElementById('deep').remove());
    await expect.poll(badge).toBe(' · 6');

    // The number is what image mode opens with, bar the one CSS background only it collects.
    await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelector('.obr-seg-btn[data-act="images"]').click());
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7);
    // A closed reader counts nothing.
    await page.evaluate(() => { globalThis.OBR.closeGallery(); const n = globalThis.OBR._imageCount; window.__counts = 0; globalThis.OBR._imageCount = () => { window.__counts++; return n(); }; });
    await page.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<img src="/late/after.png">'); });
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => window.__counts)).toBe(0);
  });
});

// The toolbar icon calls OBR._autoToggle (background.js); the keyboard commands
// bypass it. The fixture has 5 gallery-worthy <img>, so the threshold straddles it.
test.describe('toolbar auto-mode', () => {
  test('opens the gallery when the page has at least autoGalleryMin images', async ({ page }) => {
    await gotoImages(page); // 5 gallery-worthy images
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 3 }));
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
  });

  /* Runs on the SHIPPED defaults, and the ABSENT saveSettings call is the whole test.
   *
   * It used to pass `autoGalleryMin: 10` explicitly — which is that setting's own default — and
   * that one line was the reason the shipped default could be changed to anything with the whole
   * suite still green. Do not re-add it: the explicit-value paths are already
   * covered by the `3` test above and the `0` test below, and this is the only test where the
   * image threshold gets a vote at all. `images.html` carries no prose, so `_autoToggle`'s
   * ladder can only reach a verdict through the count — lower the default to 3 and this
   * turns red, which is exactly what it could not do before. */
  test('opens the text reader when images are below the threshold, on the shipped defaults', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);

    // Fixture preconditions first: images.html is shared by many tests, so if someone changes
    // its image count this fails HERE, naming the cause, rather than as a mystery verdict flip.
    const n = await page.evaluate(() => globalThis.OBR._imageCount());
    expect(n).toBeGreaterThan(2);  // enough that a LOWERED autoGalleryMin would open the gallery
    expect(n).toBeLessThan(10);    // and below the shipped 10, so the reader is the right answer
    expect(await page.evaluate(() => globalThis.OBR._proseStats().words)).toBe(0); // prose can't decide

    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
    // `present`, not `hostDisplay`: readState returns {present:false} with no host, so
    // `hostDisplay` is undefined there and an `undefined !== 'none'` check can never fail.
    await expect.poll(() => readState(page).then((s) => s.present)).toBe(true);
  });

  /* The count must be the one the gallery would show: images the site's Hide rules drop don't
   * vote. Those rules live in storage and the gallery has never opened in this tab, so this also
   * pins that the auto-pick loads them itself. A URL rule needs an http image (a data: URL has
   * no URL scope), hence the served one. */
  test('images this site hides do not count toward autoGalleryMin', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    const url = await page.evaluate(() => new Promise((res) => {
      const img = document.createElement('img');
      img.src = '/pic.png?hide=1'; // fixture PNG, 128x128 — clears the min-size filter
      img.onload = () => res(img.src);
      document.body.appendChild(img);
    }));
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 6 }));
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(6); // 5 fixture + served: at the threshold
    await page.evaluate((u) => globalThis.OBR.saveHidden(
      globalThis.OBR.normalizeHost(location.href), [globalThis.OBR.hiddenTarget(u)]), url);
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text'); // 5 visible < 6
  });

  test('off (0) always opens the text reader regardless of image count', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 0 }));
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
  });

  test('a substantial article does NOT win when its paragraphs are divs', async ({ page }) => {
    // From the A4 real-site sweep: OBR._proseStats counts only p/blockquote/li leaf blocks, so
    // an article whose body copy sits in <div>s reports ZERO prose words. paulgraham.com is a
    // live example — 11,619 words extracted, `_proseStats().words === 0`.
    //
    // This pins the CONSEQUENCE, not the count: with 0 < autoTextMinWords the "not a real
    // article" half of the auto-pick is satisfied, so an image-bearing page of this shape opens
    // the GALLERY on a long read. CLAUDE.md said "a substantial article always wins"; it wins
    // only if its paragraphs are paragraphs. Change the rule and this test should change with
    // it — it is documenting a known limit, not blessing it.
    await gotoFixture(page, 'div-paragraph-article.html');
    await injectAll(page);
    const words = await page.evaluate(() => globalThis.OBR._proseStats().words);
    const readable = await page.evaluate(() => globalThis.OBR._countWords(document.body.textContent));
    expect(words).toBe(0);                 // the heuristic sees nothing
    expect(readable).toBeGreaterThan(200); // a reader sees a long article

    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 10, autoTextMinWords: 200 }));
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
  });

  test('a long text with no paragraph worth counting stays in the reader despite many images', async ({ page }) => {
    await gotoFixture(page, 'div-paragraph-article.html');
    await injectAll(page);
    await page.evaluate(() => {
      const div = document.createElement('div');
      div.innerHTML = Array.from({ length: 80 }, (_, i) => `word${i} `.repeat(14)).join('<br>');
      document.body.append(div);
    });
    expect(await page.evaluate(() => globalThis.OBR._proseStats().words)).toBe(0);
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
  });

  test('a second toolbar click closes the open mode (toggle-off)', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 3 }));
    await page.evaluate(() => globalThis.OBR._autoToggle()); // opens gallery
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('closed-images'); // closes it
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).toBe('none');
  });

  /* Image count alone is unreliable: a long article can carry many figures. This pins the
   * autoTextMinWords half of the ladder — the fixture's ~300 prose words are what decide, and
   * the image count never gets a vote. So this test is INSENSITIVE to autoGalleryMin by
   * construction; the sibling above is the one that covers that default. Keep the
   * pair, and don't merge them: between them they exercise both arms of the branch. */
  test('a long illustrated article stays in the reader despite many images', async ({ page }) => {
    await gotoIllustratedArticle(page); // 12 figures + ~300 words, on the shipped defaults
    await injectAll(page);
    expect(await page.evaluate(() => globalThis.OBR._proseStats().words)).toBeGreaterThan(200);
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
    await expect.poll(() => readState(page).then((s) => s.present)).toBe(true);
  });

  test('_articleWordCount counts the page\'s real prose (live DOM, not Readability)', async ({ page }) => {
    await gotoIllustratedArticle(page);
    await injectAll(page);
    expect(await page.evaluate(() => globalThis.OBR._articleWordCount())).toBeGreaterThan(200);
  });

  test('prose signal counts large paragraphs but ignores tiny caption-sized ones', async ({ page }) => {
    await gotoImages(page); // 5 images, no real prose
    await injectAll(page);
    // An image board's "text": many short captions — none should count.
    await page.evaluate(() => {
      for (let i = 0; i < 20; i++) {
        const p = document.createElement('p');
        p.textContent = 'short caption number ' + i; // ~4 words, below MIN_PARA_WORDS
        document.body.appendChild(p);
      }
    });
    expect(await page.evaluate(() => globalThis.OBR._articleWordCount())).toBe(0);

    // A few real paragraphs (>= 20 words each) DO count.
    await page.evaluate(() => {
      const para = Array(40).fill('word').join(' '); // 40-word paragraph
      for (let i = 0; i < 3; i++) {
        const p = document.createElement('p'); p.textContent = para; document.body.appendChild(p);
      }
    });
    expect(await page.evaluate(() => globalThis.OBR._articleWordCount())).toBe(120); // 3 x 40
  });

  test('prose signal counts CJK text (no spaces) per character, not as one word', async ({ page }) => {
    await gotoImages(page); // 5 images, no real prose
    await injectAll(page);
    // A real Chinese paragraph: 33 characters, no spaces. Whitespace tokenizing would
    // see ONE word and drop it; per-character counting sees 33 and keeps it.
    await page.evaluate(() => {
      const p = document.createElement('p');
      p.textContent = '这是一段真正的中文文章正文内容用来验证按字符计数的逻辑是否正确有效'; // 33 chars
      document.body.appendChild(p);
    });
    expect(await page.evaluate(() => globalThis.OBR._articleWordCount())).toBe(33);
  });

  test('with the text check off (0), the same illustrated article opens the gallery', async ({ page }) => {
    await gotoIllustratedArticle(page);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoTextMinWords: 0 })); // count-only
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
  });
});

// The auto-pick counts before anything is on screen, so it must not count what image mode cannot show.
// Every page here has 12 candidates and no prose: over the shipped threshold of 10.
test.describe('the auto-pick never lands on an empty image mode', () => {
  const svg = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="teal"/></svg>`;
  const twelve = (html) => Array.from({ length: 12 }, (_, i) => html(i)).join('');
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  let release; // the /slow/ files answer once this is called
  // /icon/ and /big/ are drawn; /slow/icon/, /slow/big/ too, but later; /blocked/ is cut off, as by an ad blocker.
  async function pageOf(page, html) {
    const held = new Promise((r) => { release = r; });
    await page.route('**/files/**', async (r) => {
      const url = r.request().url();
      if (url.includes('/blocked/')) return r.abort('blockedbyclient');
      if (url.includes('/slow/')) await held;
      await r.fulfill({ contentType: 'image/svg+xml', body: url.includes('/icon/') ? svg(24, 24) : svg(400, 300) }).catch(() => {});
    });
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate((h) => { document.body.innerHTML = h; }, html);
  }
  const pick = (page) => page.evaluate(() => globalThis.OBR._autoToggle());
  const loaded = (page) => page.waitForFunction(() => [...document.images].every((i) => i.complete));
  const readerIsUp = (page) => expect.poll(() => readState(page).then((s) => s.present && s.hostDisplay !== 'none')).toBe(true);

  test('pictures an ad blocker cut off and hid do not count', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img style="display:none" src="/files/blocked/${i}.png">`));
    await loaded(page);
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(12); // the case under test: the walk does see them
    expect(await pick(page)).toBe('text');
    await readerIsUp(page);
  });

  for (const [what, html] of [
    ['whose lazy attribute is still there', (i) => `<img src="/files/blocked/${i}.png" data-src="/files/blocked/${i}.png">`],
    ['in a <picture>', (i) => `<picture><source srcset="/files/blocked/${i}.webp"><img alt="A photo" src="/files/blocked/${i}.png"></picture>`],
  ]) {
    test(`blocked pictures ${what} do not count`, async ({ page }) => {
      await pageOf(page, twelve(html));
      await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.currentSrc));
      expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(12); // the case under test: the walk does see them
      expect(await pick(page)).toBe('text');
      await readerIsUp(page);
    });
  }

  test('a placeholder that failed says nothing about the picture behind it', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/blocked/wait.gif?${i}" data-src="/files/big/${i}.svg">`));
    await loaded(page);
    expect(await pick(page)).toBe('images');
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(12);
  });

  test('videos whose files fail do not count', async ({ page }) => {
    await pageOf(page, twelve((i) => (i % 2 ? `<video width="320" height="180" src="/files/blocked/${i}.mp4"></video>`
      : `<video width="320" height="180"><source src="/files/blocked/${i}.mp4"></video>`)));
    await page.waitForFunction(() => [...document.querySelectorAll('video')].every((v) => v.networkState === 3));
    expect(await pick(page)).toBe('text');
  });

  for (const [what, folder, mode] of [['icons', 'icon', 'text'], ['pictures', 'big', 'images']]) {
    test(`${what} still loading at the click are waited for, then open ${mode === 'text' ? 'the reader' : 'image mode'}`, async ({ page }) => {
      await pageOf(page, twelve((i) => `<img src="/files/slow/${folder}/${i}.svg">`));
      await page.evaluate(() => { window.__picks = [globalThis.OBR._autoToggle(), globalThis.OBR._autoToggle()]; }); // an impatient second click
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => [...document.images].some((i) => i.complete))).toBe(false); // the case under test
      release();
      expect(await page.evaluate(() => Promise.all(window.__picks))).toEqual([mode, mode]);
      if (mode === 'text') await readerIsUp(page);
      else await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(12);
    });
  }

  test('files that never answer hold the click for a moment only, and a shortcut meanwhile wins', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/slow/big/${i}.svg">`));
    expect(await pick(page)).toBe('images'); // as far as anyone can tell, they are pictures
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await page.evaluate(() => { window.__pick = globalThis.OBR._autoToggle(); });
    await page.evaluate(() => globalThis.OBR.toggle());
    await readerIsUp(page);
    expect(await page.evaluate(() => window.__pick)).toBe('overtaken');
    await readerIsUp(page);
  });

  for (const first of ['click', 'shortcut']) {
    test(`a ${first} first, then the ${first === 'click' ? 'shortcut' : 'click'}: the shortcut wins, and a click closes it for good`, async ({ page }) => {
      await pageOf(page, twelve((i) => `<img src="/files/slow/big/${i}.svg">`));
      await page.evaluate((shortcutFirst) => {
        if (shortcutFirst) globalThis.OBR.toggle(); // its mode is not up yet when the click comes
        window.__pick = globalThis.OBR._autoToggle();
        if (!shortcutFirst) globalThis.OBR.toggle();
      }, first === 'shortcut');
      expect(await page.evaluate(() => window.__pick)).toBe('overtaken');
      await readerIsUp(page);
      expect(await pick(page)).toBe('closed-text');
      expect((await readState(page)).hostDisplay).toBe('none');
      expect(await page.evaluate(() => globalThis.OBR._diagGallery().active)).toBe(false);
    });
  }

  test('a click that closes the reader during the wait leaves nothing to open after it', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/slow/big/${i}.svg">`));
    const got = await page.evaluate(async () => {
      const first = globalThis.OBR._autoToggle();
      await globalThis.OBR.open();
      return [await globalThis.OBR._autoToggle(), await first];
    });
    expect(got).toEqual(['closed-text', 'overtaken']);
    expect((await readState(page)).hostDisplay).toBe('none');
    expect(await page.evaluate(() => globalThis.OBR._diagGallery().active)).toBe(false);
  });

  test('a page that moves to another address during the wait is judged by the rule there', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/slow/big/${i}.svg">`));
    await page.evaluate(() => globalThis.OBR.saveSettings({ siteRules: [{ match: location.hostname + '/story/*', mode: 'text' }] }));
    await page.evaluate(() => { window.__pick = globalThis.OBR._autoToggle(); setTimeout(() => history.pushState({}, '', '/story/1'), 300); });
    expect(await page.evaluate(() => window.__pick)).toBe('text');
    await readerIsUp(page);
  });

  test('native lazy pictures further down open image mode at once', async ({ page }) => {
    await pageOf(page, '<p style="height: 20000px"></p>' + twelve((i) => `<img loading="lazy" src="/files/big/${i}.svg">`));
    const took = await page.evaluate(async () => { const t = performance.now(); return [await globalThis.OBR._autoToggle(), performance.now() - t]; });
    expect(took[0]).toBe('images');
    const why = await page.evaluate(() => [...document.images].filter((i) => i.complete).length);
    expect(why).toBe(0); // never loaded, so nothing to wait for
    expect(took[1]).toBeLessThan(1400); // under PICK_WAIT_MS: it did not wait
  });

  for (const revoked of [true, false]) {
    test(`blob: pictures ${revoked ? 'the page has revoked lead to the reader' : 'that can still be loaded open image mode'}`, async ({ page }) => {
      await pageOf(page, twelve(() => '<img>'));
      await page.evaluate(async ([svg, revoke]) => {
        for (const img of document.images) {
          const u = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
          img.src = u;
          await img.decode();
          if (revoke) URL.revokeObjectURL(u);
        }
      }, [svg(400, 300), revoked]);
      expect(await page.evaluate(() => [...document.images].every((i) => i.naturalWidth === 400))).toBe(true); // the page shows them either way
      expect(await pick(page)).toBe(revoked ? 'text' : 'images');
    });
  }

  test('blocked pictures do not outvote the ones the page shows', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/big/${i}.svg">`) + twelve((i) => `<img src="/files/blocked/${i}.png">`) + twelve((i) => `<img src="${BLANK}" data-src="/files/blocked/x${i}.png">`));
    await loaded(page);
    expect(await pick(page)).toBe('images');
  });

  test('the check asks for the file a tile will show, not a smaller or a larger one', async ({ page }) => {
    const asked = new Set();
    page.on('request', (r) => { const m = /big\/(\w)\d+\.svg/.exec(r.url()); if (m) asked.add(m[1]); });
    await pageOf(page, '<p style="height: 20000px"></p>' + twelve((i) => `<img loading="lazy" width="150" height="112" sizes="150px" src="/files/big/s${i}.svg" srcset="/files/big/s${i}.svg 150w, /files/big/m${i}.svg 600w, /files/big/l${i}.svg 3000w">`));
    expect(await pick(page)).toBe('images');
    await expect.poll(() => page.evaluate(() => [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile > img')].filter((i) => i.naturalWidth).length)).toBeGreaterThan(3);
    expect([...asked]).toEqual(['m']);
  });

  test('a page that moves to an article during the check opens the reader there', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="${BLANK}" data-src="/files/slow/big/${i}.svg">`));
    const asked = page.waitForRequest('**/files/slow/**');
    await page.evaluate(() => { window.__pick = globalThis.OBR._autoToggle(); });
    await asked;
    await page.evaluate(() => { history.pushState({}, '', '/story/1'); document.body.innerHTML = '<h1>Story</h1>' + `<p>${'word '.repeat(120)}</p>`.repeat(4)
      + Array.from({ length: 12 }, (_, i) => `<img src="/files/big/s${i}.svg" width="400" height="300">`).join(''); });
    expect(await page.evaluate(() => window.__pick)).toBe('text');
    await readerIsUp(page);
  });

  for (const [what, html] of [
    ['native lazy pictures the page has yet to try', (i) => (i ? '' : '<p style="height: 20000px"></p>') + `<img loading="lazy" src="/files/blocked/${i}.png">`],
    ['pictures in a lazy attribute', (i) => `<img src="${BLANK}" data-src="/files/blocked/${i}.png">`],
    ['all but a logo', (i) => (i ? '' : '<img src="/files/big/logo.svg">') + `<img src="${BLANK}" data-src="/files/blocked/${i}.png">`],
  ]) {
    test(`blocked files nobody could know of lead to the reader: ${what}`, async ({ page }) => {
      await pageOf(page, twelve(html));
      const was = await page.evaluate(() => { // image mode must not show, not even for a moment
        window.__seen = false;
        const look = () => { const h = document.getElementById('obr-gallery-host'); if (h && getComputedStyle(h).display !== 'none') window.__seen = true; else requestAnimationFrame(look); };
        look();
        return globalThis.OBR._autoToggle();
      });
      expect(was).toBe('text');
      await readerIsUp(page);
      expect(await page.evaluate(() => window.__seen)).toBe(false);
    });
  }

  test('a click that ends in the reader is done once the reader is up, and image mode can be asked for until then', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="${BLANK}" data-src="/files/blocked/${i}.png">`));
    await page.evaluate(() => { // the reader's own slow part: image mode never reads a saved place
      const load = globalThis.OBR.loadPositionEntry;
      globalThis.OBR.loadPositionEntry = (...a) => new Promise((r) => { window.__goOn = () => r(load(...a)); });
      window.__pickOnce = () => { window.__goOn = null; window.__pick = globalThis.OBR._autoToggle().then((mode) => (window.__ended = mode)); };
      window.__pickOnce();
    });
    await page.waitForFunction(() => window.__goOn);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__ended)).toBeUndefined(); // the reader is still opening
    expect(await page.evaluate(async () => { window.__goOn(); return [await window.__pick, globalThis.OBR._diagReader().active]; })).toEqual(['text', true]);
    await page.evaluate(() => { globalThis.OBR.close(); window.__pickOnce(); });
    await page.waitForFunction(() => window.__goOn);
    await page.evaluate(() => globalThis.OBR.toggleGallery());
    await expect.poll(() => page.evaluate(() => globalThis.OBR._diagGallery().active)).toBe(true);
    await page.evaluate(() => window.__goOn());
    expect(await page.evaluate(() => window.__pick)).toBe('images');
    expect(await page.evaluate(() => [globalThis.OBR._diagReader().active, globalThis.OBR._diagGallery().active])).toEqual([false, true]);
  });

  test('pictures gone between the count and the open lead to the reader; image mode by name stays', async ({ page }) => {
    await pageOf(page, twelve((i) => `<img src="/files/big/${i}.svg">`));
    await loaded(page);
    await page.evaluate(() => { // the last wait before image mode collects
      const load = globalThis.OBR.loadGalleryPref;
      globalThis.OBR.loadGalleryPref = (...a) => { document.body.innerHTML = '<p>gone</p>'; return load(...a); };
    });
    await page.evaluate(() => { window.__opens = 0; const b = globalThis.OBR.bumpUsage; globalThis.OBR.bumpUsage = () => { window.__opens++; return b(); }; });
    expect(await pick(page)).toBe('text');
    await readerIsUp(page);
    expect(await page.evaluate(() => globalThis.OBR._diagGallery().active)).toBe(false);
    expect(await page.evaluate(() => window.__opens)).toBe(1); // one click, one open
    await page.evaluate(() => { globalThis.OBR.close(); return globalThis.OBR.openGallery(); });
    expect((await galleryState(page)).hostDisplay).not.toBe('none');
  });

  test('a gallery whose every file fails says so, and shows what comes later', async ({ page }) => {
    test.setTimeout(60_000); // in real time, the three retries take 12 seconds
    await pageOf(page, twelve((i) => `<img src="${BLANK}" data-src="/files/blocked/${i}.png">`)); // nobody can know yet
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await page.evaluate(() => globalThis.OBR.openGallery());
    const state = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot, e = r.querySelector('.empty');
      return { tiles: r.querySelectorAll('.tile').length, said: e ? e.textContent : '', pill: !r.querySelector('.pos').hidden };
    });
    await expect.poll(state).toEqual({ tiles: 12, said: '', pill: true }); // still trying
    await expect.poll(state, { timeout: 40_000 }).toEqual({ tiles: 0, said: expect.stringContaining('could be loaded'), pill: false });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<img src="/files/big/late.svg" width="400" height="300">'));
    await expect.poll(state).toMatchObject({ said: '', pill: true });
    expect((await state()).tiles).toBeGreaterThan(0);
  });

  test('a picture that fails after it was hidden does not change what the empty grid says', async ({ page }) => {
    await pageOf(page, '<img src="/files/big/0.svg">');
    await loaded(page);
    await page.evaluate(() => globalThis.OBR.openGallery());
    await page.evaluate(() => { window.__im = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile > img'); });
    await clickInGallery(page, '.tile[data-idx="0"] >> .tile-hide');
    await page.locator('#obr-gallery-host >> .hide-menu .hm-opt').first().click();
    const said = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.empty')?.textContent || '');
    await expect.poll(said).toContain('No images found yet');
    await page.evaluate(() => { for (let i = 0; i < 4; i++) window.__im.dispatchEvent(new Event('error')); }); // past its last retry
    expect(await said()).toContain('No images found yet');
  });
});

// A per-site rule overrides the auto-pick ladder for the toolbar icon (only).
test.describe('per-site rules', () => {
  // Store a rule whose glob matches the host:path the fixtures are served under.
  // `matchTpl` may contain {host} / {path}, resolved in-page from location.
  const setRule = (page, matchTpl, mode, extra = {}) => page.evaluate(([matchTpl, mode, extra]) => {
    const host = globalThis.OBR.normalizeHost(location.hostname);
    const match = matchTpl.replace('{host}', host).replace('{path}', location.pathname);
    return globalThis.OBR.saveSettings(Object.assign({ siteRules: [{ match, mode }] }, extra));
  }, [matchTpl, mode, extra]);

  test('a whole-site rule forces the gallery even below the image threshold', async ({ page }) => {
    await gotoImages(page); // 5 images
    await injectAll(page);
    await setRule(page, '{host}', 'images', { autoGalleryMin: 99 }); // ladder alone → text
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
    await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
  });

  test('a path-glob rule matches the current path and forces the reader', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    // images.html served under the fixture host; '{host}/images*' should match it.
    await setRule(page, '{host}/images*', 'text', { autoGalleryMin: 1 }); // ladder alone → images
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
    await expect.poll(() => readState(page).then((s) => s.hostDisplay)).not.toBe('none');
  });

  test('mode "auto" falls through to the normal ladder', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await setRule(page, '{host}', 'auto', { autoGalleryMin: 3 });
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
  });

  test('a rule for a different host does not apply', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 99, siteRules: [{ match: 'other.example', mode: 'images' }] }));
    expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text');
  });
});

test.describe('matchSiteRule (glob, most-specific-wins)', () => {
  test('matches host / path / subdomain and resolves specificity', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    const out = await page.evaluate(() => {
      const m = (url, rules) => globalThis.OBR.matchSiteRule(url, rules);
      return {
        wholeSite: m('https://example.com/x/y', [{ match: 'example.com', mode: 'images' }]),
        pathHit: m('https://example.com/blog/post', [{ match: 'example.com/blog/*', mode: 'text' }]),
        pathMiss: m('https://example.com/news/x', [{ match: 'example.com/blog/*', mode: 'text' }]),
        subdomain: m('https://news.example.com/x', [{ match: '*.example.com/*', mode: 'images' }]),
        // A "*.host" wildcard ALSO matches the apex + www (Chrome's match-pattern semantics),
        // so a subdomain-wildcard auto rule isn't silently dead on example.com itself.
        subdomainApex: m('https://example.com/x', [{ match: '*.example.com/*', mode: 'images' }]),
        subdomainWww: m('https://www.example.com/x', [{ match: '*.example.com/*', mode: 'images' }]),
        www: m('https://www.example.com/x', [{ match: 'example.com', mode: 'text' }]),
        otherHost: m('https://other.com/x', [{ match: 'example.com', mode: 'images' }]),
        mostSpecific: m('https://example.com/gallery/a', [
          { match: 'example.com', mode: 'text' },
          { match: 'example.com/gallery/*', mode: 'images' },
        ]),
        none: m('https://example.com/', []),
      };
    });
    expect(out).toEqual({
      wholeSite: 'images', pathHit: 'text', pathMiss: null, subdomain: 'images',
      subdomainApex: 'images', subdomainWww: 'images',
      www: 'text', otherHost: null, mostSpecific: 'images', none: null,
    });
  });
});

test.describe('legacy sites migration', () => {
  test('migrates a legacy sites map to siteRules — and a cleared rule does not resurrect', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    // Seed the OLD storage shape (exact-host map) directly.
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.set({ obr_settings: { sites: { 'example.com': { mode: 'images' } } } }, res)));
    let s = await page.evaluate(() => globalThis.OBR.loadSettings());
    expect(s.siteRules).toEqual([{ match: 'example.com', mode: 'images' }]); // migrated on read
    expect(s.sites).toBeUndefined(); // legacy key dropped from the returned object

    // Clear all rules and persist — this must purge the legacy map for good.
    await page.evaluate(() => globalThis.OBR.saveSettings({ siteRules: [] }));
    s = await page.evaluate(() => globalThis.OBR.loadSettings());
    expect(s.siteRules).toEqual([]); // stays empty: no resurrection from the old map
  });
});

test.describe('normalizeHost', () => {
  test('lowercases, strips leading www., accepts URLs and bare hosts', async ({ page }) => {
    await gotoImages(page);
    await injectAll(page);
    const out = await page.evaluate(() => {
      const n = globalThis.OBR.normalizeHost;
      return [n('WWW.Example.COM'), n('https://www.foo.com/p?x=1'), n('Bar.org'), n('sub.example.com')];
    });
    expect(out).toEqual(['example.com', 'foo.com', 'bar.org', 'sub.example.com']);
  });
});

test.describe('lazy image identity', () => {
  async function openWithStaleCandidate(page) {
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      document.body.style.cssText = 'margin:0;min-height:4000px';
      document.body.innerHTML = '<img id="larger-photo" class="feature-photo" src="/pic-700.png?n=A" data-src="/pic-700.png?n=A" data-original="/photo-400.png?n=B" style="position:absolute;top:100px;left:0;width:640px;height:480px">'
        + '<img id="viewed-photo" class="inline-photo" src="/photo-400.png?n=B" style="position:absolute;top:2000px;left:0;width:200px;height:150px">';
    });
    await page.waitForFunction(() => Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0));
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(2);
  }

  test('closing a viewed photo ignores another image\'s stale lazy candidate', async ({ page }) => {
    await openWithStaleCandidate(page);
    await page.locator('#obr-gallery-host >> .tile:has(img[src$="?n=B"])').click();
    expect((await galleryState(page)).lbOpen).toBe(true);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    const viewedTop = await page.evaluate(() => document.getElementById('viewed-photo').getBoundingClientRect().top);
    expect(Math.abs(viewedTop)).toBeLessThan(2);
  });

  test('a Hide preview ignores another image\'s stale lazy candidate', async ({ page }) => {
    await openWithStaleCandidate(page);
    const featureTile = page.locator('#obr-gallery-host >> .tile:has(img[src$="?n=A"])');
    await featureTile.hover();
    await featureTile.locator('.tile-hide').click();
    const scope = page.locator('#obr-gallery-host >> .hide-menu .hm-opt').first();
    await expect(scope).toContainText('img.feature-photo');
    await scope.hover();
    const marked = await page.evaluate(() => Array.from(document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile.hide-preview img')).map((img) => new URL(img.src).searchParams.get('n')));
    expect(marked).toEqual(['A']);
  });
});

test.describe('lazy / late images', () => {
  // Open with auto-load OFF so hydration only happens when we drive it explicitly.
  async function openManual(page) {
    await gotoLazyImages(page);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
  }

  test('captures a lazy image\'s real data-src, not its tiny placeholder', async ({ page }) => {
    await openManual(page);
    // 3 normal + 1 lazy (rescued from data-src despite a 2x2 placeholder showing).
    expect((await galleryState(page)).tiles).toBe(4);
  });

  test('reader and gallery keep a data-lazy-srcset-only picture', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const prose = '<p>' + 'A complete paragraph with enough readable text to keep this illustrated article in extraction. '.repeat(8) + '</p>';
      document.body.innerHTML = '<article>' + prose
        + '<img class="lazyload" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-lazy-srcset="/photo-400.png?w=300 300w, /pic-700.png?w=700 700w">'
        + prose + '</article>';
    });
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth === 1);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openReader(page);
    const readerImages = page.locator('#obr-host >> .obr-content img');
    await expect(readerImages).toHaveCount(1);
    await expect(readerImages).toHaveAttribute('src', /\/pic-700\.png\?w=700$/);
    await page.evaluate(() => globalThis.OBR.openGallery());
    expect((await galleryState(page)).tiles).toBe(1);
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(1);
    await expect(page.locator('#obr-gallery-host >> .tile img')).toHaveAttribute('src', /\/pic-700\.png\?w=700$/);
  });

  // Placeholder src, real URL under a name no lazy convention fixes, and no page script to swap
  // it in: the reader recovers these by scanning attributes, so the gallery must too.
  test('reader and gallery keep pictures whose URL sits under an unconventional attribute', async ({ page }) => {
    // A placeholder can also be a real file (here a 1px gif): the scan counts once it has loaded tiny.
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    await page.route('**/img/loading.gif', (route) => route.fulfill({ contentType: 'image/gif', body: gif }));
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const ph = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      const prose = '<p>' + 'A complete paragraph with enough readable text to keep this illustrated article in extraction. '.repeat(8) + '</p>';
      document.body.innerHTML = '<article>' + prose
        + `<p><img src="${ph}" data-echo="/pic-700.png?c=echo"></p>` + prose
        + `<p><img src="${ph}" data-actualsrc="/pic-700.png?c=actualsrc"></p>` + prose
        + `<p><img src="${ph}" file="/pic-700.png?c=file"></p>` + prose
        + '<p><img src="/img/loading.gif" data-echo="/pic-700.png?c=gif"></p>' + prose + '</article>';
    });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth === 1));
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    const want = [/c=echo$/, /c=actualsrc$/, /c=file$/, /c=gif$/];
    await openReader(page);
    const readerSrcs = await page.locator('#obr-host >> .obr-content img').evaluateAll((els) => els.map((e) => e.getAttribute('src')));
    expect(readerSrcs).toHaveLength(4);
    want.forEach((re, i) => expect(readerSrcs[i]).toMatch(re));
    await page.evaluate(() => globalThis.OBR.openGallery());
    expect((await galleryState(page)).tiles).toBe(4);
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(4);
    const tileSrcs = await page.locator('#obr-gallery-host >> .tile img').evaluateAll((els) => els.map((e) => e.getAttribute('src')));
    want.forEach((re, i) => expect(tileSrcs[i]).toMatch(re));
  });

  // The attribute scan is a last resort: beside a real src or srcset that simply has not loaded
  // yet (native loading=lazy, far below the fold), another image URL is a thumbnail, not the
  // picture, even when the real file's name carries a placeholder-like word (c=gray).
  test('an attribute-scanned URL never replaces a real src or srcset that has not loaded yet', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const ph = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      document.body.innerHTML = '<div style="height:30000px;position:relative">'
        + '<img loading="lazy" src="/pic-700.png?c=real" data-thumb="/pic.png?c=thumb" style="position:absolute;top:25000px;width:320px;height:240px">'
        + `<img loading="lazy" src="${ph}" srcset="/pic-700.png?c=set 700w" data-thumb="/pic.png?c=thumb2" style="position:absolute;top:26000px;width:320px;height:240px">`
        + '<img loading="lazy" src="/pic-700.png?c=gray" data-thumb="/pic.png?c=thumb3" style="position:absolute;top:27000px;width:320px;height:240px">'
        + '</div>';
    });
    expect(await page.evaluate(() => [...document.images].map((i) => i.complete))).toEqual([false, false, false]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await page.evaluate(() => globalThis.OBR.openGallery());
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(3);
    // A tile exists before its srcset has loaded. settlePick replaces the fallback
    // GIF with the chosen file on load, so check the final sources of all three.
    const tiles = page.locator('#obr-gallery-host .tile img');
    await expect.poll(() => tiles.evaluateAll((els) => els.map((e) => e.getAttribute('src')))).toEqual([
      expect.stringMatching(/c=real$/), expect.stringMatching(/c=set$/), expect.stringMatching(/c=gray$/),
    ]);
  });

  // Pictures whose URL only the page's own loader knows (built in script from an id), one per
  // screen: the gallery gets them only by scrolling the page. Its first chunk surfaces too few to
  // fill the screen, so the grid has nothing to scroll; the next chunk must not wait for a scroll.
  // n pictures one screen apart; then, optionally, `gap` screens with none, and `more` pictures.
  const JS_ONLY_PAGE = ([ph, n, gap = 0, more = 0]) => {
    const pic = (k) => `<div style="height:${innerHeight}px"><img data-id="${k}" src="${ph}" style="width:320px;height:240px"></div>`;
    let html = '';
    for (let k = 0; k < n; k++) html += pic(k);
    if (gap) html += `<div style="height:${gap * innerHeight}px"><p>No pictures here.</p></div>`;
    for (let k = n; k < n + more; k++) html += pic(k);
    document.body.innerHTML = '<article>' + html + '</article>';
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) { e.target.src = '/pic-700.png?k=' + e.target.dataset.id; io.unobserve(e.target); }
    }));
    document.querySelectorAll('img[data-id]').forEach((i) => io.observe(i));
  };
  const GIF_1PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  // n pictures one screen apart, loaded by a scroll listener debounced `ms`: it fires only once
  // scrolling pauses, and loads just the pictures on screen at that moment.
  const DEBOUNCED_PAGE = ([ph, n, ms]) => {
    let html = '';
    for (let k = 0; k < n; k++) html += `<div style="height:${innerHeight}px"><img data-id="${k}" src="${ph}" style="width:320px;height:240px"></div>`;
    document.body.innerHTML = '<article>' + html + '</article>';
    const load = () => document.querySelectorAll('img[data-id]').forEach((i) => {
      const r = i.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && i.src.startsWith('data:')) i.src = '/pic-700.png?k=' + i.dataset.id;
    });
    let t = 0;
    addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(load, ms); }, { passive: true });
    load();
  };

  test('auto-load keeps sweeping while the grid is too short to scroll', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(JS_ONLY_PAGE, [GIF_1PX, 8]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.openGallery());
    await expect.poll(() => galleryState(page).then((s) => s.tiles), { timeout: 15000 }).toBe(8);
  });

  test('reaching the end of the grid sweeps on past a stretch of the page with no pictures', async ({ page }) => {
    test.slow(); // three empty chunks of page sweeping before the last pictures
    await gotoFixture(page, 'article.html');
    await page.evaluate(JS_ONLY_PAGE, [GIF_1PX, 15, 5, 6]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.openGallery());
    // Scroll the grid to its end as a reader would, until every picture below the gap is in.
    await expect.poll(() => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const s = r.querySelector('.scroll');
      s.scrollTop = s.scrollHeight;
      return r.querySelectorAll('.tile').length;
    }), { timeout: 40000 }).toBe(21);
  });

  test('Load all asked for while a chunk runs waits it out, then sweeps the whole page', async ({ page }) => {
    test.slow();
    await gotoFixture(page, 'article.html');
    await page.evaluate(JS_ONLY_PAGE, [GIF_1PX, 3, 5, 3]);
    await injectGallery(page);
    // The grid opens too short to scroll, so a chunk is already sweeping when Load all arrives.
    await page.evaluate(async () => { await globalThis.OBR.openGallery(); await globalThis.OBR._galleryRescan(); });
    expect((await galleryState(page)).tiles).toBe(6);
  });

  test('Load all waits out a loader that fires only once scrolling pauses', async ({ page }) => {
    test.slow();
    await gotoFixture(page, 'article.html');
    await page.evaluate(DEBOUNCED_PAGE, [GIF_1PX, 8, 400]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(8);
  });

  // The second wait is only for a picture's slot on screen that nothing has given a real URL yet.
  // Pictures already loaded, a stretch with none, and the shapes ordinary pages carry beside
  // them never qualify, so none of them slows a sweep.
  test('Load all never waits twice over pictures already loaded or a stretch with none', async ({ page }) => {
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    await page.route('**/px.gif', (route) => route.fulfill({ contentType: 'image/gif', body: gif }));
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const ph = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      const box = 'width:320px;height:240px';
      // Each picture has a broken image beside it (a real src that failed).
      const pic = (k) => `<div style="height:${innerHeight}px"><img src="/pic-700.png?k=${k}" style="${box}"><img src="/missing-${k}.png" style="${box}"></div>`;
      const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>';
      document.body.innerHTML = '<article>'
        // a site header pinned on screen, its logo an inline 24px icon
        + `<header style="position:fixed;top:0;left:0"><img src="data:image/svg+xml,${encodeURIComponent(icon)}" width="24" height="24"></header>`
        // a placeholder that never loads, at the top: off screen for every step of the sweep
        + `<img src="${ph}" style="display:block;${box}">`
        // a carousel slide parked off to the side
        + `<img src="${ph}" style="position:absolute;left:-2000px;top:${innerHeight}px;${box}">`
        + pic(0) + pic(1)
        // a stretch whose only image is a loaded 1px tracker
        + `<div style="height:${5 * innerHeight}px"><p>No pictures here.<img src="/px.gif"></p></div>`
        // a placeholder whose real URL the gallery reads from data-src, with no loader to swap it in
        + `<div style="height:${innerHeight}px"><img src="${ph}" data-src="/pic-700.png?k=ds" style="${box}"></div>`
        + pic(2) + pic(3) + '</article>';
    });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    const photos = await page.locator('#obr-gallery-host >> .tile img').evaluateAll((els) => els.filter((e) => e.src.includes('/pic-700.png?k=')).length);
    expect(photos).toBe(5);
    expect(await page.evaluate(() => globalThis.OBR._gallerySweepRewaits())).toBe(0);
  });

  // A stand-in that never turns into a picture (a blur-up layer, a stuck spinner) is paid for
  // twice at most per open, however long the page.
  test('a stand-in that never turns into a picture stops the second waits after two', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const ph = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      const pic = (k) => `<div style="height:${innerHeight}px"><img src="/pic-700.png?k=${k}" style="width:320px;height:240px"></div>`;
      document.body.innerHTML = '<article>'
        + `<img src="${ph}" style="position:fixed;top:0;left:0;width:320px;height:240px;opacity:0">`
        + pic(0) + `<div style="height:${5 * innerHeight}px"><p>No pictures here.</p></div>` + pic(1) + '</article>';
    });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect(await page.evaluate(() => globalThis.OBR._gallerySweepRewaits())).toBe(2);
  });

  // 300ms, not 400: the src swap then lands early enough for the page observer's own merge to
  // collect it during the second wait, before the step's merge runs, so the step reads nothing new.
  test('auto-load waits out a loader that fires only once scrolling pauses', async ({ page }) => {
    test.slow();
    await gotoFixture(page, 'article.html');
    await page.evaluate(DEBOUNCED_PAGE, [GIF_1PX, 8, 300]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.openGallery());
    await expect.poll(() => galleryState(page).then((s) => s.tiles), { timeout: 40000 }).toBe(8);
  });

  test('Load all after every picture loaded pages through again for ones the page added since', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(JS_ONLY_PAGE, [GIF_1PX, 2]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await page.evaluate(async () => { await globalThis.OBR.openGallery(); await globalThis.OBR._galleryRescan(); });
    expect((await galleryState(page)).tiles).toBe(2);
    // Two more pictures mounted above, each loaded only once scrolled into view.
    await page.evaluate(([ph]) => {
      const io = new IntersectionObserver((es) => es.forEach((e) => {
        if (e.isIntersecting) { e.target.src = '/pic-700.png?k=new' + e.target.dataset.n; io.unobserve(e.target); }
      }));
      for (const n of [1, 2]) {
        const div = document.createElement('div');
        div.style.height = innerHeight + 'px';
        div.innerHTML = `<img data-n="${n}" src="${ph}" style="width:320px;height:240px">`;
        document.querySelector('article').prepend(div);
        io.observe(div.firstChild);
      }
    }, [GIF_1PX]);
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(4);
  });

  test('switching to the reader during a sweep leaves the page scroll-locked', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const prose = '<p>' + 'A complete paragraph with enough readable text to keep this article in extraction. '.repeat(12) + '</p>';
      document.body.innerHTML = '<article><h1>T</h1><p><img src="/pic-700.png?k=a" width="320" height="240"></p>'
        + prose.repeat(40) + '</article>';
    });
    await injectAll(page);
    const originalPage = await preparePageOverflow(page);
    await page.evaluate(() => OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    const sweepY = await page.evaluate(async () => {
      const sweep = OBR._galleryLoadMore();
      const y = window.scrollY;
      await OBR.open(); // switch before giving the sweep's first dwell a chance to finish
      await sweep;
      return y;
    });
    expect(sweepY).toBeGreaterThan(originalPage.scroll[1]);
    await expect(page.locator('#obr-host .obr-overlay')).toBeVisible();
    expect(await page.evaluate(() => {
      const { overflowX, overflowY } = getComputedStyle(document.documentElement);
      return [overflowX, overflowY];
    })).toEqual(['hidden', 'hidden']);
    await page.evaluate(() => OBR.close());
    expect(await pageOverflow(page)).toEqual(originalPage);
  });

  test('merges a picture whose src the page swaps in after every scheduled merge', async ({ page }) => {
    await gotoFixture(page, 'article.html');
    await page.evaluate(([ph]) => {
      document.body.innerHTML = '<img src="/pic-700.png?k=first" style="width:320px;height:240px">'
        + `<img id="late" src="${ph}" style="width:320px;height:240px">`;
    }, [GIF_1PX]);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false })); // no sweep merges
    await openGallery(page);
    await page.waitForTimeout(2200); // past the open-time merges at 600 and 1800ms
    expect((await galleryState(page)).tiles).toBe(1);
    await page.evaluate(() => { document.getElementById('late').src = '/pic-700.png?k=late'; });
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(2);
  });

  test('lazy-image source priority stays specific to each mode', async ({ page }) => {
    const png = fs.readFileSync(new URL('./fixtures/photo-400.png', import.meta.url));
    await page.route('**/media/**', (route) => route.fulfill({ contentType: 'image/png', body: png }));
    await gotoFixture(page, 'article.html');
    await page.evaluate(() => {
      const prose = '<p>' + 'An illustrated article keeps its source selection when several lazy conventions coexist. '.repeat(8) + '</p>';
      document.body.innerHTML = '<article>' + prose
        + '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-original="/media/original" data-lazy-src="/media/lazy">'
        + prose + '</article>';
    });
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth === 1);
    await injectAll(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openReader(page);
    await expect(page.locator('#obr-host >> .obr-content img')).toHaveAttribute('src', /\/media\/lazy$/);
    await page.evaluate(() => globalThis.OBR.openGallery());
    await expect(page.locator('#obr-gallery-host >> .tile img')).toHaveAttribute('src', /\/media\/original$/);
  });

  test('live-merges an image inserted into the page after the gallery is open', async ({ page }) => {
    await openManual(page);
    expect((await galleryState(page)).tiles).toBe(4);
    // A script inserts a new image (SPA / async hydration) — the MutationObserver grabs it.
    await page.evaluate(() => {
      const cv = document.createElement('canvas');
      cv.width = 200; cv.height = 150;
      const x = cv.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, 200, 150);
      const im = document.createElement('img');
      im.width = 200; im.height = 150; im.src = cv.toDataURL('image/png');
      document.body.appendChild(im);
    });
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(5);
  });

  // The bug: CSS multi-column re-flowed every tile on append. JS masonry must keep
  // each already-placed tile in the exact same column:position when new ones append.
  test('appending new images never moves already-placed tiles', async ({ page }) => {
    const positions = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const map = {};
      [...r.querySelectorAll('.col')].forEach((col, ci) => {
        [...col.querySelectorAll('.tile')].forEach((t, ri) => { map[t.getAttribute('href')] = ci + ':' + ri; });
      });
      return map;
    });
    await openManual(page); // 4 tiles, auto-load off
    const before = await positions();
    expect(Object.keys(before).length).toBe(4);
    await page.evaluate(() => globalThis.OBR._galleryLoadMore()); // appends +3
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7);
    const after = await positions();
    for (const url of Object.keys(before)) expect(after[url]).toBe(before[url]); // unchanged
  });

  test('Load more pulls the next chunk only (not the whole page)', async ({ page }) => {
    await openManual(page);
    expect((await galleryState(page)).tiles).toBe(4);
    await page.evaluate(() => globalThis.OBR._galleryLoadMore()); // one chunk, shallow scroll
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7); // +3 shallow batch
    // The deep batch (only reachable near the bottom) is NOT loaded yet.
    expect(await page.evaluate(() => window.__obrInjected())).toBe(1);
  });

  // A total that can still grow says so: once the page has added pictures, the total carries a
  // "+" and the line hides until a sweep reaches the page's end; a dot pulses while a sweep runs.
  test('the position pill marks a total that can still grow, and pulses while loading', async ({ page }) => {
    await openManual(page); // 4 tiles up front on a 3500px page, auto-load off
    const pill = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot, p = r.querySelector('.pos');
      return { text: p.textContent, busy: p.classList.contains('busy'), line: !r.querySelector('.prog').hidden };
    });
    // Nothing has arrived since the open: as far as anyone knows, the total is final.
    await expect.poll(pill).toMatchObject({ busy: false, line: true, text: expect.stringMatching(/^\d+ \/ 4$/) });
    const chunk = page.evaluate(() => globalThis.OBR._galleryLoadMore()); // shallow batch only
    await expect.poll(() => pill().then((p) => p.busy)).toBe(true);
    await chunk;
    // The page grew and is still unswept below (the deep batch is not reached): + and no line.
    await expect.poll(pill).toMatchObject({ busy: false, line: false, text: expect.stringMatching(/ \/ 7\+$/) });
    await page.evaluate(() => globalThis.OBR._galleryRescan()); // Load all, to the page's end
    await expect.poll(pill).toMatchObject({ busy: false, line: true, text: expect.stringMatching(/ \/ 10$/) });
  });

  // The end-of-grid chunks alone (no Load all, so nothing sets fullyHydrated) reaching the page's
  // end must drop the + and bring the line back, or an auto-load page keeps both for good.
  test('the + drops once auto-load alone has swept to the page\'s end', async ({ page }) => {
    await gotoLazyImages(page);
    await injectGallery(page);
    await openGallery(page); // auto-load on, the default
    const atEnd = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot, sc = r.querySelector('.scroll');
      sc.scrollTop = sc.scrollHeight; // the grid's end: what asks for the next chunk
      return { text: r.querySelector('.pos').textContent, line: !r.querySelector('.prog').hidden };
    });
    await expect.poll(atEnd, { timeout: 15_000 }).toMatchObject({ line: true, text: expect.stringMatching(/ \/ 10$/) });
    expect(await page.evaluate(() => window.__obrInjected())).toBe(2); // both batches: the page grew
  });

  test('Load all sweeps to the bottom and pulls every batch', async ({ page }) => {
    await openManual(page);
    expect((await galleryState(page)).tiles).toBe(4);
    await page.evaluate(() => globalThis.OBR._galleryRescan()); // scroll to bottom
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(10); // +3 +3 both batches
    expect(await page.evaluate(() => window.__obrInjected())).toBe(2);
  });

  for (const auto of [false, true]) {
    test(`${auto ? 'Auto-load' : 'Load all'} reaches the bottom when body overflow normally scrolls the viewport`, async ({ page }) => {
      await gotoLazyImages(page);
      await page.evaluate(() => {
        document.body.style.cssText = 'height:100vh;overflow-y:auto;margin:0';
        document.getElementById('more').style.minHeight = '3500px';
      });
      await injectGallery(page);
      await page.evaluate((galleryAutoLoad) => OBR.saveSettings({ galleryAutoLoad }), auto);
      await openGallery(page);
      if (!auto) {
        expect((await galleryState(page)).tiles).toBe(4);
        await page.evaluate(() => OBR._galleryRescan());
      }
      await expect.poll(() => page.evaluate(() => {
        const root = document.getElementById('obr-gallery-host').shadowRoot;
        const grid = root.querySelector('.scroll');
        grid.scrollTop = grid.scrollHeight;
        return [window.__obrInjected(), root.querySelectorAll('.tile').length, getComputedStyle(document.documentElement).overflow];
      }), { timeout: 15000 }).toEqual([2, 10, 'hidden']);
    });
  }

  test('auto-load prefetches a chunk on open when the grid is short', async ({ page }) => {
    await gotoLazyImages(page);
    await injectGallery(page);
    await openGallery(page); // galleryAutoLoad defaults to true → maybePreload pulls a chunk
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7); // 4 + shallow batch
  });

  for (const exit of ['closing', 'retiring an orphan']) {
    test(`${exit} mid-Load-all restores the page position and inline overflow`, async ({ page }) => {
      await gotoLazyImages(page);
      if (exit !== 'closing') {
        await page.evaluate(() => {
          chrome.runtime = Object.assign({}, chrome.runtime, { id: 'test-extension-id' });
        });
      }
      await injectGallery(page);
      const originalPage = await preparePageOverflow(page);
      await page.evaluate(() => OBR.saveSettings({ galleryAutoLoad: false }));
      await openGallery(page);
      const during = await page.evaluate(async (exit) => {
        const sweep = OBR._galleryRescan();
        const y = window.scrollY;
        if (exit === 'closing') {
          OBR.closeGallery();
        } else {
          delete chrome.runtime.id;
          document.getElementById('obr-gallery-host').click();
        }
        await sweep;
        return y;
      }, exit);
      expect(during).not.toBe(originalPage.scroll[1]);
      if (exit === 'closing') await expect(page.locator('#obr-gallery-host')).toBeHidden();
      else await expect(page.locator('#obr-gallery-host')).toHaveCount(0);
      expect(await pageOverflow(page)).toEqual(originalPage);
    });
  }

  test('an interrupted Load all cannot scroll a reopened gallery or block the next scan', async ({ page }) => {
    await openManual(page);
    await page.evaluate(async () => {
      const old = OBR._galleryRescan();
      OBR.closeGallery();
      document.getElementById('obr-gallery-host').remove();
      await OBR.openGallery();
      await old;
    });
    await expect(page.locator('#obr-gallery-host .rescan')).toBeVisible();
    await expect(page.locator('#obr-gallery-host .rescan')).toBeEnabled();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect((await galleryState(page)).tiles).toBe(4);
    await page.evaluate(() => OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(10);
  });

  // Regression: an infinite-scroll page that keeps GROWING but mounts no new gallery
  // image must not make progressive hydration (and thus auto-scroll) loop forever
  // pulling chunks. A progressive chunk that surfaces nothing now arms the soft-done
  // pause, so the NEXT progressive pull short-circuits instead of scrolling again.
  // Without the fix the second pull runs and grows the page once more (test goes red).
  test('a progressive chunk that finds no new images stops the next pull (no endless Load-more)', async ({ page }) => {
    await gotoGrowNoImages(page);
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(4);

    // First progressive pull: it scrolls the page (which grows it), but no new image mounts.
    const added1 = await page.evaluate(() => globalThis.OBR._galleryLoadMore());
    const growsAfter1 = await page.evaluate(() => window.__grows);
    expect(added1).toBe(0);
    expect(growsAfter1).toBeGreaterThan(0); // the sweep really did scroll/grow the page

    // Second progressive pull: soft-done is armed, so this must short-circuit — no further
    // scrolling, no further growth. (Pre-fix it kept sweeping and growsAfter2 > growsAfter1.)
    const added2 = await page.evaluate(() => globalThis.OBR._galleryLoadMore());
    const growsAfter2 = await page.evaluate(() => window.__grows);
    expect(added2).toBe(0);
    expect(growsAfter2).toBe(growsAfter1);
    expect((await galleryState(page)).tiles).toBe(4); // still no new images
  });
});

test.describe('gallery auto-scroll', () => {
  // Open on a short viewport so the masonry wall overflows the scroller (auto-scroll has room).
  // Auto-load OFF so the only loading is the binge path; speed is tunable per test.
  async function openAuto(page, speed = 600) {
    await page.setViewportSize({ width: 520, height: 300 });
    await gotoLazyImages(page);
    await injectGallery(page);
    await page.evaluate((s) => globalThis.OBR.saveSettings({ galleryAutoLoad: false, galleryAutoScrollSpeed: s }), speed);
    await openGallery(page);
  }

  const scrollMax = (page) => page.evaluate(() => {
    const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll');
    return el.scrollHeight - el.clientHeight;
  });
  const clickAuto = (page) => page.evaluate(() =>
    document.getElementById('obr-gallery-host').shadowRoot.querySelector('.autoscroll').click());

  test('toggling auto-scroll advances the scroll position', async ({ page }) => {
    await openAuto(page);
    expect((await galleryState(page)).scrollTop).toBe(0);
    await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
    await expect.poll(() => galleryState(page).then((s) => s.scrollTop)).toBeGreaterThan(0);
  });

  test('the toolbar Auto-scroll button toggles the .on state and aria-pressed', async ({ page }) => {
    await openAuto(page, 20); // slow so it won't reach the bottom and auto-stop mid-test
    await clickAuto(page);
    await expect.poll(() => galleryState(page).then((s) => s.autoOn)).toBe(true);
    expect(await page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.autoscroll').getAttribute('aria-pressed'))).toBe('true');
    await clickAuto(page);
    await expect.poll(() => galleryState(page).then((s) => s.autoOn)).toBe(false);
  });

  test('a wheel gesture over the grid cancels auto-scroll', async ({ page }) => {
    await openAuto(page, 60);
    await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(true);
    await page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll')
        .dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true })));
    expect(await page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(false);
  });

  test('the speed field shows the persisted value, and +/- change it (no numpad needed)', async ({ page }) => {
    await openAuto(page, 100);
    expect((await galleryState(page)).autoSpeed).toBe('100'); // field reflects the persisted speed on open
    await page.keyboard.press('Equal'); // the main-row "=" / "+" key — no numpad
    await expect.poll(() => galleryState(page).then((s) => s.autoSpeed)).toBe('120');
    await page.keyboard.press('Minus');
    await page.keyboard.press('Minus');
    await expect.poll(() => galleryState(page).then((s) => s.autoSpeed)).toBe('80');
    // The persisted value tracks the field (persist is debounced, so poll for it).
    await expect.poll(() => page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.galleryAutoScrollSpeed))).toBe(80);
  });

  test('the +/- keys work even when the size slider has focus', async ({ page }) => {
    await openAuto(page, 100);
    await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range').focus());
    await page.keyboard.press('Equal');
    await expect.poll(() => galleryState(page).then((s) => s.autoSpeed)).toBe('120');
  });

  test('typing a speed in the field persists it and it survives a reopen', async ({ page }) => {
    await openAuto(page, 60);
    await page.evaluate(() => {
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.autospeed-in');
      el.value = '250';
      el.dispatchEvent(new Event('input', { bubbles: true }));  // real browsers fire input before change
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // close() flushes the debounced persist, so the value is saved before the reopen reads storage.
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect(await page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.galleryAutoScrollSpeed))).toBe(250);
    await openGallery(page);
    expect((await galleryState(page)).autoSpeed).toBe('250');
  });

  test('an out-of-range typed value is clamped on change', async ({ page }) => {
    await openAuto(page, 60);
    await page.evaluate(() => {
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.autospeed-in');
      el.value = '9000'; el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect.poll(() => galleryState(page).then((s) => s.autoSpeed)).toBe('400'); // clamped to max
  });

  test('a manual nav key (PageDown) cancels auto-scroll', async ({ page }) => {
    await openAuto(page, 60);
    await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(true);
    await page.keyboard.press('PageDown');
    expect(await page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(false);
  });

  test('auto-scroll stops itself at the genuine bottom after Load all', async ({ page }) => {
    await openAuto(page, 4000); // fast: reach the bottom quickly
    await page.evaluate(() => globalThis.OBR._galleryRescan()); // sweep → fullyHydrated, 10 tiles
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(10);
    const max = await scrollMax(page);
    expect(max).toBeGreaterThan(150); // the wall genuinely overflows — so reaching the bottom means a real descent
    await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
    // Descends to the end and turns itself off.
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryAutoScrollOn()), { timeout: 8000 }).toBe(false);
    expect((await galleryState(page)).scrollTop).toBeGreaterThanOrEqual(max - 3); // parked at the bottom
  });
});

/* Ordered layout (Wall <-> Ordered) + the lightbox fit-width toggle. The Wall packs into the
 * shortest column, which SCRAMBLES reading order; Ordered fills row-major so 1,2,3... reads
 * top-to-bottom, left-to-right. These pin the property the feature actually moves — ORDER —
 * plus the toggle, the strip (Size 1), per-site memory, and fit-width. */
test.describe('ordered gallery layout', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page);
  });

  // Read the Ordered layout's structure + reading order out of the shadow DOM.
  const orderedState = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const tiles = [...r.querySelectorAll('.tile')];
    const rowEls = [...r.querySelectorAll('.row')];
    return {
      ordered: globalThis.OBR._galleryLayoutOrdered(),
      cols: r.querySelectorAll('.col').length,
      rowCount: rowEls.length,
      rows: rowEls.map((row) => [...row.querySelectorAll('.tile')].map((t) => +t.dataset.idx)),
      idxOrder: tiles.map((t) => +t.dataset.idx),
      tops: tiles.map((t) => Math.round(t.getBoundingClientRect().top)),
      firstRowLefts: rowEls.length
        ? [...rowEls[0].querySelectorAll('.tile')].map((t) => Math.round(t.getBoundingClientRect().left))
        : [],
    };
  });

  test('Ordered renders row-major, strictly in reading order', async ({ page }) => {
    await openGallery(page); // Wall by default
    expect((await galleryState(page)).cols).toBeGreaterThan(0); // Wall = flex .col columns
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
    const s = await orderedState(page);
    expect(s.ordered).toBe(true);
    expect(s.cols).toBe(0);                 // no masonry columns in Ordered
    expect(s.rowCount).toBeGreaterThan(0);  // stacked rows instead
    // Tiles are in DOM order 0..n-1 — reading order == visual order (the thing Wall scrambles).
    expect(s.idxOrder).toEqual([...s.idxOrder].sort((a, b) => a - b));
    // Visual tops never go backwards as index rises (row-major, top to bottom).
    for (let i = 1; i < s.tops.length; i++) expect(s.tops[i]).toBeGreaterThanOrEqual(s.tops[i - 1] - 1);
    // The first row reads left to right.
    for (let i = 1; i < s.firstRowLefts.length; i++) expect(s.firstRowLefts[i]).toBeGreaterThan(s.firstRowLefts[i - 1]);
  });

  test('Wall <-> Ordered toggle swaps the layout and marks the active button', async ({ page }) => {
    await openGallery(page);
    const activeLay = () => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.seg.layout .seg-btn.is-active')?.dataset.lay);
    expect(await activeLay()).toBe('wall');
    await clickInGallery(page, '.lay-ordered');
    expect(await page.evaluate(() => globalThis.OBR._galleryLayoutOrdered())).toBe(true);
    expect(await activeLay()).toBe('ordered');
    expect((await orderedState(page)).cols).toBe(0);
    await clickInGallery(page, '.lay-wall');
    expect(await page.evaluate(() => globalThis.OBR._galleryLayoutOrdered())).toBe(false);
    expect(await activeLay()).toBe('wall');
    expect((await galleryState(page)).cols).toBeGreaterThan(0);
  });

  test('Size slider at max makes Ordered a single-page strip (one tile per row)', async ({ page }) => {
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
    // Drag the Size slider to its max — in Ordered that maps to a 1-column reading strip.
    await page.evaluate(() => {
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
      el.value = el.max; el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect.poll(() => orderedState(page).then((s) => s.rows.every((row) => row.length === 1))).toBe(true);
    const s = await orderedState(page);
    expect(s.rowCount).toBe(s.idxOrder.length);                    // one row per image
    expect(s.idxOrder).toEqual([...s.idxOrder].sort((a, b) => a - b)); // still in reading order
  });

  test('layout choice is remembered per-site across a reopen', async ({ page }) => {
    await openGallery(page);
    expect(await page.evaluate(() => globalThis.OBR._galleryLayoutOrdered())).toBe(false); // Wall is the default
    await clickInGallery(page, '.lay-ordered');
    expect(await page.evaluate(() => globalThis.OBR._galleryLayoutOrdered())).toBe(true);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page); // reopen the same host
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryLayoutOrdered())).toBe(true);
  });

  test('lightbox fit-width toggles the fill-and-scroll mode and persists', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="0"]'); // open the lightbox on the first tile
    await expect.poll(() => galleryState(page).then((s) => s.lbOpen)).toBe(true);
    const fitClass = () => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb').classList.contains('lb-fit'));
    expect(await fitClass()).toBe(false);
    await clickInGallery(page, '.lb-fit-btn');
    expect(await page.evaluate(() => globalThis.OBR._galleryFitWidthOn())).toBe(true);
    expect(await fitClass()).toBe(true);
    const saved = await page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.galleryFitWidth));
    expect(saved).toBe(true); // persisted to storage.sync
  });

  // Open the Ordered layout on the portrait-pages fixture, pages `w` px wide.
  async function openOrderedPages(page, w) {
    await page.goto('about:blank'); // leave the beforeEach page; this needs portrait pages
    await gotoFixture(page, `ordered-pages.html?w=${w}`);
    await page.waitForFunction(() => document.images.length === 4
      && [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    await injectGallery(page);
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
  }
  async function setOrderedCols(page, n) {
    await page.evaluate((cols) => { // the slider is inverted: value = min + max - columns
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
      el.value = String(+el.min + +el.max - cols); el.dispatchEvent(new Event('input', { bubbles: true }));
    }, n);
    await expect.poll(() => orderedState(page).then((s) => s.rows[0].length)).toBe(n);
  }
  // The first row's tiles against the scroller's content box, plus each picture's drawn width.
  const firstRowBox = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const sc = r.querySelector('.scroll');
    const left = sc.getBoundingClientRect().left + sc.clientLeft + 12; // .scroll padding
    const tiles = [...r.querySelector('.row').children];
    const rects = tiles.map((t) => t.getBoundingClientRect());
    return { left, right: left + sc.clientWidth - 24,
      tileLeft: Math.min(...rects.map((b) => b.left)), tileRight: Math.max(...rects.map((b) => b.right)),
      imgWidths: tiles.map((t) => Math.round(t.querySelector('img').getBoundingClientRect().width)) };
  });

  // Fewer columns = larger images: with pages wider than any slot, a full row spans the
  // scroller's whole content width at 1, 2 and 3 columns, never a box narrower than the column
  // with the rest of the row left empty.
  test('a full Ordered row spans the available width at few columns', async ({ page }) => {
    await openOrderedPages(page, 1400);
    for (const cols of [1, 2, 3]) {
      await setOrderedCols(page, cols);
      const m = await firstRowBox(page);
      expect(m.tileLeft).toBeGreaterThanOrEqual(m.left - 2);   // nothing clipped on the left
      expect(m.tileRight).toBeLessThanOrEqual(m.right + 2);    // ...or on the right
      expect(m.tileRight - m.tileLeft).toBeGreaterThanOrEqual(m.right - m.left - 4); // fills the row
    }
  });

  // ...but never past the picture's own pixels: an enlarged picture goes soft. A 480px page
  // stays 480px at 1 and 2 columns, centered in the row, though the slot is far wider.
  test('Ordered never draws a picture wider than its own pixels', async ({ page }) => {
    await openOrderedPages(page, 480);
    for (const cols of [1, 2]) {
      await setOrderedCols(page, cols);
      await expect.poll(() => firstRowBox(page).then((m) => m.imgWidths)).toEqual(Array(cols).fill(480));
      const m = await firstRowBox(page);
      const slack = (m.tileLeft - m.left) - (m.right - m.tileRight);
      expect(Math.abs(slack)).toBeLessThanOrEqual(2); // centered: equal space either side
    }
  });

  // Ordered over pictures a test supplies in place of the fixture's pages, opened without
  // waiting for them to load.
  async function openOrderedWith(page, html) {
    await page.goto('about:blank');
    await gotoFixture(page, 'ordered-pages.html');
    await page.evaluate((h) => { document.getElementById('pages').innerHTML = h; }, html);
    await injectGallery(page);
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
  }

  // A picture still loading when its row is laid out has no cap yet; its load re-justifies the
  // row, so it ends at its own pixels rather than at the full width it was first given.
  test('a picture that loads after its row is laid out still stops at its own pixels', async ({ page }) => {
    await openOrderedWith(page, [1, 2].map((n) =>
      `<img width="400" height="300" src="/photo-400.png?delay=3000&n=${n}">`).join(''));
    await setOrderedCols(page, 1);
    expect((await firstRowBox(page)).imgWidths[0]).toBeGreaterThan(400); // still loading: uncapped
    await expect.poll(() => firstRowBox(page).then((m) => m.imgWidths), { timeout: 10_000 }).toEqual([400]);
  });

  // A vector never goes soft, so it is not capped: these 500px-wide SVGs still fill wider slots.
  // (Chrome reports a viewBox-only SVG at a made-up 300x150, so a cap there would be wrong outright.)
  test('an SVG fills its Ordered slot past its own width', async ({ page }) => {
    await openOrderedWith(page, [1, 2].map((n) => `<img src="/wide-small.svg?n=${n}">`).join(''));
    await setOrderedCols(page, 2);
    await page.waitForFunction(() => [...document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile img')].every((i) => i.complete && i.naturalWidth > 0));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // past the load handlers
    const m = await firstRowBox(page);
    expect(Math.min(...m.imgWidths)).toBeGreaterThan(502);
  });

  // Each Ordered row's top and bottom, measured from the grid's top (the bar's lower edge).
  const rowView = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot, sc = r.querySelector('.scroll');
    const top = r.querySelector('.bar').offsetHeight;
    return { ch: sc.clientHeight - top, st: sc.scrollTop,
      rows: [...r.querySelectorAll('.row')].map((x) => { const b = x.getBoundingClientRect(); return [b.top - top, b.bottom - top]; }) };
  });
  const near = (a, b) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);

  // Rows shorter than the window: one press, one row, landing where the first row sat at the start.
  test('Next row and the arrow keys step Ordered one row at a time', async ({ page }) => {
    await openOrderedWith(page, Array.from({ length: 15 }, (_, n) =>
      `<img width="400" height="300" src="/photo-400.png?n=${n}">`).join(''));
    await setOrderedCols(page, 3);
    await page.waitForFunction(() => [...document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile img')].every((i) => i.complete && i.naturalWidth > 0));
    const start = await rowView(page);
    expect(start.rows.length).toBe(5);
    expect(start.rows[2][1] - start.rows[2][0]).toBeLessThan(start.ch); // the case under test
    const r0 = start.rows[0][0];
    await page.evaluate(() => globalThis.OBR._galleryAutoScroll(true));
    await clickInGallery(page, '.next-row');
    expect(await page.evaluate(() => globalThis.OBR._galleryAutoScrollOn())).toBe(false); // a step is a manual scroll
    near((await rowView(page)).rows[1][0], r0);
    await page.keyboard.press('ArrowDown');
    near((await rowView(page)).rows[2][0], r0);
    await page.keyboard.press('ArrowUp');
    near((await rowView(page)).rows[1][0], r0);
  });

  // A row taller than the window shows down to its bottom before the next row comes up, in both
  // directions; at 1 column a page over two windows tall takes more than one step to get there,
  // and no step moves past what was on screen.
  test('a row taller than the window is shown to its bottom before the next row', async ({ page }) => {
    await openOrderedPages(page, 1400);
    await setOrderedCols(page, 2);
    let v = await rowView(page);
    const r0 = v.rows[0][0];
    expect(v.rows[0][1] - v.rows[0][0]).toBeGreaterThan(v.ch); // the case under test
    await page.keyboard.press('ArrowDown');
    near((await rowView(page)).rows[0][1], v.ch - r0);          // row 1's bottom, one padding above the window's
    await page.keyboard.press('ArrowDown');
    near((await rowView(page)).rows[1][0], r0);                 // row 2 at the top
    await page.keyboard.press('ArrowUp');
    near((await rowView(page)).rows[0][1], v.ch - r0);
    await page.keyboard.press('ArrowUp');
    near((await rowView(page)).rows[0][0], r0);

    await setOrderedCols(page, 1);
    await page.keyboard.press('Home');
    v = await rowView(page);
    expect(v.rows[0][1] - v.rows[0][0]).toBeGreaterThan(2 * v.ch);
    const steps = [];
    let bottomShown = false;
    for (let k = 0; k < 8 && Math.abs(v.rows[1][0] - r0) > 1; k++) {
      await page.keyboard.press('ArrowDown');
      const w = await rowView(page);
      steps.push(w.st - v.st);
      if (Math.abs(w.rows[0][1] - (w.ch - r0)) <= 1) bottomShown = true;
      v = w;
    }
    near(v.rows[1][0], r0);  // reached page 2
    expect(bottomShown).toBe(true);
    expect(steps.length).toBeGreaterThan(2);
    for (const d of steps) { expect(d).toBeGreaterThan(0); expect(d).toBeLessThanOrEqual(v.ch); }
  });

  // The arrows also work straight after a click on the layout switch, with no click elsewhere first.
  test('Next row shows only in Ordered, and the arrows in Wall still scroll 80px', async ({ page }) => {
    await openGallery(page);
    const hidden = () => page.evaluate(() => getComputedStyle(
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.next-row')).display === 'none');
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').style.maxHeight = '120px'; });
    expect(await hidden()).toBe(true);
    await clickInGallery(page, '.lay-ordered');
    expect(await hidden()).toBe(false);
    await page.keyboard.press('ArrowDown');
    expect((await rowView(page)).st).toBeGreaterThan(0);
    await page.keyboard.press('Home');
    await clickInGallery(page, '.lay-wall');
    expect(await hidden()).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect((await rowView(page)).st).toBe(80);
  });
});

/* Image filter — the avatar auto-filter + the manual per-site ⊘ Hide (obr_hidden). Forums flood
 * the gallery with profile pics (a distinct URL per user, so dedup can't merge them); this drops
 * that noise. Pins the pattern derivation, the auto-filter, hide/reveal/unhide, and per-site memory. */
test.describe('gallery image filter', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page);
  });

  test('hidePatternsFor snaps the folder to an avatar path token; urlMatchesHidden globs it', async ({ page }) => {
    const r = await page.evaluate(() => ({
      p: globalThis.OBR.hidePatternsFor('https://cdn.forum.com/user_avatar/example.com/alice/90.png'),
      hit: globalThis.OBR.urlMatchesHidden('https://cdn.forum.com/user_avatar/bob/120.png', ['cdn.forum.com/user_avatar/*']),
      miss: globalThis.OBR.urlMatchesHidden('https://cdn.forum.com/photos/sunset.jpg', ['cdn.forum.com/user_avatar/*']),
    }));
    expect(r.p.folder).toBe('cdn.forum.com/user_avatar/*'); // snapped to the /user_avatar/ token, not per-user
    expect(r.p.host).toBe('cdn.forum.com');
    expect(r.hit).toBe(true);
    expect(r.miss).toBe(false);
  });

  test('data:/blob: URLs get NO URL scopes (their pathname is the payload — sync-quota poison)', async ({ page }) => {
    const r = await page.evaluate(() => ({
      pats: globalThis.OBR.hidePatternsFor('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg'),
      target: globalThis.OBR.hiddenTarget('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg'),
      httpTarget: globalThis.OBR.hiddenTarget('https://x.com/a/b.png?v=1#f'),
    }));
    expect(r.pats).toBe(null);       // hide menu offers only the element scope for these
    expect(r.target).toBe(null);
    expect(r.httpTarget).toBe('x.com/a/b.png'); // http(s) still works, query/hash dropped
  });

  test('the avatar auto-filter drops avatar-marked images; toggling it off keeps them', async ({ page }) => {
    await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 100; c.height = 100;
      c.getContext('2d').fillStyle = '#0a7'; c.getContext('2d').fillRect(0, 0, 100, 100);
      const img = document.createElement('img');
      img.className = 'avatar'; img.width = 100; img.height = 100; img.id = 'inject-av';
      img.src = c.toDataURL('image/png');
      document.body.appendChild(img);
    });
    await page.waitForFunction(() => { const a = document.getElementById('inject-av'); return a && a.complete && a.naturalWidth > 0; });
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(6); // avatar excluded (class token), content unchanged
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryHideAvatars: false }));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(7); // filter off → the avatar is collected
  });

  // A served (http) image — URL scopes need a real URL (data: images are element-scope only).
  const addServedImg = (page, query) => page.evaluate((q) => {
    const img = document.createElement('img');
    img.src = '/pic.png' + q; // fixture PNG, 128x128 — clears the min-size filter
    img.id = 'served-img';
    document.body.appendChild(img);
    return new Promise((res) => { img.onload = () => res(img.src); });
  }, query || '?v=1');

  for (const action of ['Hide', 'Unhide']) {
    test(`${action} at the site limit keeps the picture and all saved rules unchanged`, async ({ page }) => {
      const url = await addServedImg(page);
      const seed = await page.evaluate(async (unhide) => {
        if (unhide) document.getElementById('served-img').className = 'avatar';
        const rules = Array.from({ length: OBR.HIDDEN_PER_HOST_MAX }, (_, i) => 'css:.old-' + i);
        await OBR.saveHidden(OBR.normalizeHost(location.href), rules);
        return rules;
      }, action === 'Unhide');
      await openGallery(page);
      expect(await page.evaluate(() => OBR._galleryHiddenPatterns())).toEqual(seed);
      if (action === 'Unhide') {
        await clickInGallery(page, '.hidden-toggle');
        await clickInGallery(page, '.tile-is-hidden .tile-unhide');
      } else {
        await clickInGallery(page, `.tile:has(img[src="${url}"]) .tile-hide`);
        await page.locator('#obr-gallery-host .hm-opt').filter({ hasText: 'Just this image' }).click();
      }
      await expect.poll(() => galleryState(page).then((s) => s.status)).toBe("Couldn't save — try again");
      expect((await galleryState(page)).tiles).toBe(7);
      expect(await page.evaluate(() => OBR._galleryHiddenPatterns())).toEqual(seed);
      expect(await page.evaluate(() => OBR.loadHidden(OBR.normalizeHost(location.href)))).toEqual(seed);
    });
  }

  test('a Hide confirmed under the lightbox keeps Download on the displayed picture', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    await page.evaluate(() => {
      const edit = OBR.editHidden;
      OBR.editHidden = (...args) => new Promise((done) => { window.finishHide = () => done(edit(...args)); });
      document.images[0].classList.add('first-photo');
      window.save = OBR._galleryHide('css:img.first-photo');
    });
    await clickInGallery(page, '.tile[href="' + url + '"]');
    await page.evaluate(() => { window.finishHide(); return window.save; });
    await clickInGallery(page, '.lb-dl');
    expect(await sentMessages(page)).toContainEqual(expect.objectContaining({ type: 'obr-download-one', url }));
    await page.keyboard.press('Escape');
    expect((await galleryState(page)).tiles).toBe(6);
    await clickInGallery(page, '.tile[data-idx="0"]');
    const first = page.locator('#obr-gallery-host .lb-thumb').first();
    expect(await first.getAttribute('src')).toBe(await page.locator('#obr-gallery-host .lb-img').getAttribute('src'));
  });

  test('a hide retried after Options freed a slot uses the remaining rules', async ({ page }) => {
    const url = await addServedImg(page);
    const old = await page.evaluate(() => Array.from({ length: OBR.HIDDEN_PER_HOST_MAX }, (_, i) => 'css:.old-' + i));
    const replace = (rules) => page.evaluate((r) => OBR.saveHidden(OBR.normalizeHost(location.href), r), rules);
    const hide = () => page.evaluate((u) => OBR._galleryHide(OBR.hiddenTarget(u)), url);
    await replace(old);
    await openGallery(page);
    await hide();
    expect((await galleryState(page)).status).toBe("Couldn't save — try again");
    await replace(old.slice(1));
    await hide();
    expect(await galleryState(page)).toMatchObject({ tiles: 6, status: '' });
    const saved = await page.evaluate(() => OBR.loadHidden(OBR.normalizeHost(location.href)));
    expect(saved).toEqual([...old.slice(1), new URL(url).hostname + '/pic.png']);
  });

  test('⊘ Hide drops the image + persists per-site; reveal→unhide restores it', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(7); // 6 fixture + the served image
    await page.evaluate((u) => globalThis.OBR._galleryHide(globalThis.OBR.hiddenTarget(u)), url);
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(6);
    expect((await page.evaluate(() => globalThis.OBR._galleryHiddenPatterns())).length).toBe(1);
    const saved = await page.evaluate(() => globalThis.OBR.loadHidden(globalThis.OBR.normalizeHost(location.href)));
    expect(saved.length).toBe(1); // persisted under the host
    // Peek at hidden → the tile returns, tagged; unhide it → fully restored, pattern cleared.
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7);
    expect(await page.evaluate(() => !!document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile.tile-is-hidden'))).toBe(true);
    await clickInGallery(page, '.tile.tile-is-hidden .tile-unhide');
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryHiddenPatterns().length)).toBe(0);
  });

  test('a count taken while the gallery is open keeps its visible filter', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    await page.evaluate((u) => globalThis.OBR._galleryHide(globalThis.OBR.hiddenTarget(u)), url);
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(6);
    // Another view cleared the rule. A count must still reflect the current grid.
    await page.evaluate(() => {
      globalThis.OBR.loadHidden = () => Promise.resolve([]);
      return globalThis.OBR._loadImageFilter();
    });
    expect(await page.evaluate(() => globalThis.OBR._galleryHiddenPatterns().length)).toBe(1);
  });

  test('Unhide survives a close, removes new matches and keeps unrelated edits from another tab', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    await page.evaluate(async (url) => {
      const pattern = OBR.hiddenTarget(url);
      await OBR._galleryHide(pattern);
      await OBR.saveHidden(OBR.normalizeHost(location.href), [pattern, 'css:#served-img', 'css:.other']);
      OBR._galleryRevealHidden(true);
      const read = OBR.loadHidden;
      OBR.loadHidden = (host) => new Promise((resolve) => {
        OBR.loadHidden = read;
        window.finishRead = () => resolve(read(host));
      });
    }, url);
    await clickInGallery(page, '.tile.tile-is-hidden .tile-unhide');
    await page.evaluate(() => { OBR.closeGallery(); window.finishRead(); });
    await expect.poll(() => page.evaluate(() => OBR.loadHidden(OBR.normalizeHost(location.href)))).toEqual(['css:.other']);
  });

  test('a failed read while matching Unhide leaves the filter in place and reports the failure', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    await page.evaluate(async (url) => {
      await OBR._galleryHide(OBR.hiddenTarget(url));
      OBR._galleryRevealHidden(true);
      const sync = chrome.storage.sync;
      const read = sync.get;
      sync.get = (key, cb) => {
        if (key !== OBR.HIDDEN_KEY) return read(key, cb);
        sync.get = read;
        cb(undefined);
      };
    }, url);
    await clickInGallery(page, '.tile.tile-is-hidden .tile-unhide');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toBe("Couldn't save — try again");
    expect(await page.evaluate(() => OBR.loadHidden(OBR.normalizeHost(location.href)))).toEqual([new URL(url).hostname + '/pic.png']);
  });

  test('a hidden image stays hidden across a reopen (per-site memory)', async ({ page }) => {
    const url = await addServedImg(page);
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(7);
    await page.evaluate((u) => globalThis.OBR._galleryHide(globalThis.OBR.hiddenTarget(u)), url);
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(6);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(6); // still filtered on reopen
  });

  test('an avatar-filter false positive is visible via Show and recoverable via Unhide (allow entry)', async ({ page }) => {
    // A served image the auto-filter flags (class token) — auto-hidden, but never invisible:
    // it rides the "N hidden · Show" toggle, and Unhide stores a per-image '+' allow.
    await page.evaluate(() => {
      const img = document.createElement('img');
      img.className = 'avatar'; img.src = '/pic.png?av=1'; img.id = 'served-av';
      document.body.appendChild(img);
      return new Promise((res) => { img.onload = res; });
    });
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(6); // auto-filtered out
    const toggleVisible = () => page.evaluate(() => {
      const b = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.hidden-toggle');
      return !!b && b.style.display !== 'none';
    });
    expect(await toggleVisible()).toBe(true); // "1 hidden · Show" is offered — not silent loss
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7);
    await page.locator('#obr-gallery-host >> .tile.tile-is-hidden .tile-unhide').click();
    // The allow entry persists and overrides the auto-filter from now on.
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryHiddenPatterns()))
      .toEqual(['+' + new URL(page.url()).hostname.replace(/^www\./, '') + '/pic.png']);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false));
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(7); // allowed → stays
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(7); // allow survives a reopen
  });
});

/* A forum thread as a logged-out reader gets it: avatars and emoticons are lazy <img>s carrying
 * only data-src. A rescued lazy image skips the size filter, so the avatar filter has to catch them
 * by URL: it reads the lazy URL (there is no src yet), an avatar CDN host and an emoticon folder.
 * Fixture markup follows a large forum's thread page. */
test.describe('lazy forum noise', () => {
  test('lazy avatars and emoticons stay out of the wall, counted as hidden; the posted photos stay', async ({ page }) => {
    const svg = (f) => fs.readFileSync(new URL('./fixtures/' + f, import.meta.url));
    await page.route('http://avatar2.forum.test/**', (route) => route.fulfill({
      contentType: 'image/svg+xml',
      body: svg(/_s\.png$/.test(route.request().url()) ? 'forum-avatar-40.svg' : 'forum-avatar-110x160.svg'),
    }));
    await gotoFixture(page, 'forum-lazy-noise.html');
    await page.waitForFunction(() => ['loaded-photo', 'avatar_fpath101'].every((id) => { const i = document.getElementById(id); return i && i.complete && i.naturalWidth > 0; }));
    await injectGallery(page);
    await openGallery(page);
    const tileUrls = await page.evaluate(() =>
      [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile img')]
        .map((i) => { const u = new URL(i.src); return u.pathname + u.search; }).sort());
    expect(tileUrls).toEqual(['/photo-400.png?n=1', '/photo-400.png?n=2', '/photo-400.png?n=3', '/pic-700.png']);
    expect((await galleryState(page)).selCount).toBe('0 / 4 selected');
    // 4 avatars + 4 emoticons ride the "N hidden" toggle: recoverable, never silently dropped.
    const hiddenLabel = await page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelector('.hidden-toggle .lbl').textContent);
    expect(hiddenLabel).toBe('8 hidden');
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(4); // the badge agrees
  });

  test('an Unhide on a lazy image holds after the page loads another size of it', async ({ page }) => {
    const png = fs.readFileSync(new URL('./fixtures/photo-400.png', import.meta.url));
    await page.route('http://avatar2.forum.test/**', (route) => route.fulfill({ contentType: 'image/png', body: png }));
    await gotoFixture(page, 'forum-lazy-noise.html');
    // A false positive: a real photo on an avatar-named host, lazy, with a srcset.
    await page.evaluate(() => {
      const y = Object.assign(document.createElement('img'), { id: 'y', className: 'lazyload' });
      y.setAttribute('data-src', 'http://avatar2.forum.test/photos/p/600x');
      y.setAttribute('data-srcset', 'http://avatar2.forum.test/photos/p/300x 300w, http://avatar2.forum.test/photos/p/900x 900w');
      y.setAttribute('sizes', '300px');
      document.getElementById('floor-1').appendChild(y);
    });
    await injectGallery(page);
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await page.locator('#obr-gallery-host >> .tile:has(img[src$="/photos/p/600x"]) .tile-unhide').click();
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false));
    await page.evaluate(() => globalThis.OBR.closeGallery());
    // The page's lazy loader runs, and the browser picks the 300w size.
    await page.evaluate(() => { const y = document.getElementById('y'); y.srcset = y.getAttribute('data-srcset'); y.src = y.getAttribute('data-src'); });
    await page.waitForFunction(() => { const y = document.getElementById('y'); return y.complete && /\/300x$/.test(y.currentSrc); });
    await openGallery(page);
    const photoTiles = await page.evaluate(() => [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile img')]
      .filter((i) => i.src.includes('/photos/p/')).length);
    expect(photoTiles).toBe(1);
  });

  test('an Unhide given while the image is loaded holds when it is lazy again', async ({ page }) => {
    const png = fs.readFileSync(new URL('./fixtures/photo-400.png', import.meta.url));
    await page.route('http://avatar2.forum.test/**', (route) => route.fulfill({ contentType: 'image/png', body: png }));
    await gotoFixture(page, 'forum-lazy-noise.html');
    const SIZES = 'http://avatar2.forum.test/photos/p/300x 300w, http://avatar2.forum.test/photos/p/900x 900w';
    // Loaded the way a lazy loader leaves it: the data-* attributes stay beside src/srcset.
    await page.evaluate((sizes) => {
      const y = Object.assign(document.createElement('img'), { id: 'y', sizes: '300px', srcset: sizes, src: 'http://avatar2.forum.test/photos/p/600x' });
      y.setAttribute('data-src', 'http://avatar2.forum.test/photos/p/600x');
      y.setAttribute('data-srcset', sizes);
      document.getElementById('floor-1').appendChild(y);
    }, SIZES);
    await page.waitForFunction(() => { const y = document.getElementById('y'); return y.complete && /\/300x$/.test(y.currentSrc); });
    await injectGallery(page);
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await page.locator('#obr-gallery-host >> .tile:has(img[src$="/photos/p/300x"]) .tile-unhide').click();
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false));
    await page.evaluate(() => globalThis.OBR.closeGallery());
    // A later visit: the same picture, not loaded yet.
    await page.evaluate((sizes) => {
      const y = Object.assign(document.createElement('img'), { id: 'y', className: 'lazyload' });
      y.setAttribute('data-src', 'http://avatar2.forum.test/photos/p/600x');
      y.setAttribute('data-srcset', sizes);
      document.getElementById('y').replaceWith(y);
    }, SIZES);
    await openGallery(page);
    const photoTiles = await page.evaluate(() => [...document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile img')]
      .filter((i) => i.src.includes('/photos/p/')).length);
    expect(photoTiles).toBe(1);
  });

  test('an Unhide from a data-lazy-srcset candidate holds while lazy', async ({ page }) => {
    const png = fs.readFileSync(new URL('./fixtures/photo-400.png', import.meta.url));
    await page.route('http://avatar2.forum.test/**', (route) => route.fulfill({ contentType: 'image/png', body: png }));
    await gotoFixture(page, 'forum-lazy-noise.html');
    const sizes = 'http://avatar2.forum.test/photos/p/300x 300w, http://avatar2.forum.test/photos/p/900x 900w';
    await page.evaluate((srcset) => {
      const img = Object.assign(document.createElement('img'), { id: 'lazy-srcset-photo', sizes: '300px', srcset });
      img.setAttribute('data-src', 'http://avatar2.forum.test/photos/p/600x');
      img.setAttribute('data-lazy-srcset', srcset);
      document.getElementById('floor-1').appendChild(img);
    }, sizes);
    await page.waitForFunction(() => {
      const img = document.getElementById('lazy-srcset-photo');
      return img.complete && /\/300x$/.test(img.currentSrc);
    });
    await injectGallery(page);
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await page.locator('#obr-gallery-host >> .tile:has(img[src$="/photos/p/300x"]) .tile-unhide').click();
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false));
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await page.evaluate((srcset) => {
      const img = Object.assign(document.createElement('img'), { id: 'lazy-srcset-photo', className: 'lazyload' });
      img.setAttribute('data-src', 'http://avatar2.forum.test/photos/p/600x');
      img.setAttribute('data-lazy-srcset', srcset);
      document.getElementById('lazy-srcset-photo').replaceWith(img);
    }, sizes);
    await openGallery(page);
    await expect(page.locator('#obr-gallery-host >> .tile img[src$="/photos/p/600x"]')).toHaveCount(1);
  });
});

/* Element-selector hides (`css:` entries) — the 4th Hide scope, for when the URL can't
 * discriminate (same-CDN avatars vs content) but the noise sits in a distinct container.
 * Pins derivation (own class / ancestor class), the popover option, end-to-end hide →
 * reveal → unhide, and that URL-glob matching ignores css: entries. */
test.describe('gallery element-selector hide', () => {
  test.beforeEach(async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page);
  });

  // Two same-class SERVED images + their URLs, appended to the fixture page (same file,
  // distinct query strings → distinct collected URLs; 128px natural size clears the filter;
  // http URLs so the hide menu offers the URL scopes alongside the element scope).
  const addClassedImgs = (page) => page.evaluate(() => {
    const mk = (q) => new Promise((res) => {
      const img = document.createElement('img');
      img.className = 'promo-tile'; img.src = '/pic.png?promo=' + q;
      img.onload = () => res(img.src);
      document.body.appendChild(img);
    });
    return Promise.all([mk(1), mk(2)]);
  });

  test('urlMatchesHidden ignores css: entries', async ({ page }) => {
    expect(await page.evaluate(() =>
      globalThis.OBR.urlMatchesHidden('https://x.com/a.png', ['css:img.promo-tile']))).toBe(false);
  });

  test('derives the selector from the image class, or a stable ancestor class', async ({ page }) => {
    const [u1] = await addClassedImgs(page);
    await page.evaluate(() => { // class-less img inside a stable-classed container
      const c = document.createElement('canvas'); c.width = 110; c.height = 110;
      c.getContext('2d').fillRect(0, 0, 110, 110);
      const box = document.createElement('div'); box.className = 'comment-author';
      const img = document.createElement('img'); img.width = 110; img.height = 110;
      img.src = c.toDataURL('image/png'); img.id = 'wrapped-img';
      box.appendChild(img); document.body.appendChild(box);
    });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await openGallery(page);
    const sels = await page.evaluate((u) => ({
      own: globalThis.OBR._gallerySelectorFor(u),
      wrapped: globalThis.OBR._gallerySelectorFor(document.getElementById('wrapped-img').src),
    }), u1);
    expect(sels.own).toBe('img.promo-tile');       // the image's own semantic class
    expect(sels.wrapped).toBe('.comment-author img'); // ancestor container class
  });

  test('the Hide menu offers the element scope, and picking it hides ALL images in that spot', async ({ page }) => {
    const [u1] = await addClassedImgs(page);
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(8); // 6 fixture + 2 promo-tile
    // Open the ⊘ menu on the first promo-tile image's tile.
    const idx = await page.evaluate((u) => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      return +[...r.querySelectorAll('.tile')].find((t) => t.getAttribute('href') === u).dataset.idx;
    }, u1);
    await page.locator(`#obr-gallery-host >> .tile[data-idx="${idx}"]`).hover();
    await page.locator(`#obr-gallery-host >> .tile[data-idx="${idx}"] .tile-hide`).click();
    const menu = await page.evaluate(() => {
      const m = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.hide-menu');
      const first = m.querySelectorAll('.hm-opt')[0]; // (not :first-child — the header div precedes the options)
      return { opts: m.querySelectorAll('.hm-opt').length, first: first.querySelector('.hm-s').textContent, rec: first.classList.contains('rec') };
    });
    expect(menu.opts).toBe(4);                          // element scope + image / folder / host
    expect(menu.first).toContain('img.promo-tile');     // element scope LEADS, showing the selector + count
    expect(menu.first).toContain('2');                  // ...and the count reflects both same-class images
    expect(menu.rec).toBe(true);                        // ...and carries the recommendation
    // Hovering the element option live-marks the tiles that scope would hide.
    await page.locator('#obr-gallery-host >> .hide-menu .hm-opt').first().hover();
    await expect.poll(() => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.hide-preview').length)).toBe(2);
    await page.locator('#obr-gallery-host >> .hide-menu .hm-opt').first().click();
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(6); // BOTH promo tiles gone
    expect(await page.evaluate(() => // preview marks cleared with the menu
      document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.hide-preview').length)).toBe(0);
    expect(await page.evaluate(() => globalThis.OBR._galleryHiddenPatterns())).toEqual(['css:img.promo-tile']);
    // Reveal → both come back tagged; unhide one → the css entry is dropped, both restored.
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    await expect.poll(() => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.tile-is-hidden').length)).toBe(2);
    await page.locator('#obr-gallery-host >> .tile.tile-is-hidden .tile-unhide').first().click();
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryHiddenPatterns().length)).toBe(0);
    await expect.poll(() => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.tile-is-hidden').length)).toBe(0);
  });

  test('a css: hide persists per-site across a reopen', async ({ page }) => {
    await addClassedImgs(page);
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(8);
    await page.evaluate(() => globalThis.OBR._galleryHide('css:img.promo-tile'));
    await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBe(6);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(6); // still element-filtered on reopen
  });
});

test.describe('gallery videos (plain-source <video>)', () => {
  // gallery-video.html: p1, loop video, p2, clip video (poster), p3 — plus a blob: stream and a
  // data: file the gallery must skip. clip.webm runs 6s.
  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'gallery-video.html');
    await injectGallery(page);
  });

  const lb = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const v = r.querySelector('.lb-video');
    return {
      open: r.querySelector('.lb').classList.contains('open'),
      isVideo: r.querySelector('.lb').classList.contains('lb-is-video'),
      counter: r.querySelector('.lb-counter').textContent,
      src: v.getAttribute('src'), paused: v.paused, controls: v.controls, time: v.currentTime,
    };
  });
  // Off-centre: the centre of a video tile is its play badge, which plays it in place instead.
  const openTile = async (page, idx) => {
    const tile = page.locator(`#obr-gallery-host >> .tile[data-idx="${idx}"]`);
    const box = await tile.boundingBox();
    await tile.click({ position: { x: box.width * 0.2, y: box.height * 0.8 } });
  };

  test('collects plain-source videos in page order and skips blob: streams and data: files', async ({ page }) => {
    await openGallery(page);
    const kinds = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      return [...r.querySelectorAll('.tile')].sort((a, b) => a.dataset.idx - b.dataset.idx)
        .map((t) => t.querySelector('img, video').tagName + ':' + t.getAttribute('href').split('?')[1]);
    });
    expect(kinds).toEqual(['IMG:a', 'VIDEO:loop', 'IMG:b', 'VIDEO:clip', 'IMG:c']);
    // The toolbar's auto-pick and the reader's badge still count pictures only.
    expect(await page.evaluate(() => globalThis.OBR._imageCount())).toBe(3);
  });

  test('a video tile is a still with a play badge: nothing plays in the grid', async ({ page }) => {
    await openGallery(page);
    await page.waitForTimeout(600); // long enough for an autoplaying tile to have started
    const tiles = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      return [...r.querySelectorAll('.tile video')].map((v) => ({
        paused: v.paused, muted: v.muted, preload: v.preload, poster: !!v.getAttribute('poster'),
        badge: !!v.parentElement.querySelector('.tile-play'),
      }));
    });
    expect(tiles).toEqual([
      { paused: true, muted: true, preload: 'metadata', poster: false, badge: true },
      { paused: true, muted: true, preload: 'none', poster: true, badge: true }, // a poster: nothing loads yet
    ]);
  });

  test('a video tile plays in the big view with native controls, and clicking the video keeps it open', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await expect.poll(() => lb(page).then((s) => s.time)).toBeGreaterThan(0);
    const s = await lb(page);
    expect(s).toMatchObject({ open: true, isVideo: true, controls: true, counter: '2 / 5' });
    expect(s.src).toContain('clip.webm?loop');
    // Native controls report the <video> as the click target; that must not read as "outside".
    await clickInGallery(page, '.lb-video');
    expect((await lb(page)).open).toBe(true);
  });

  test('Space plays and pauses a video slide; on a picture it still goes next', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await expect.poll(() => lb(page).then((s) => s.paused)).toBe(false);
    await page.keyboard.press(' ');
    expect((await lb(page)).paused).toBe(true);
    await page.keyboard.press(' ');
    await expect.poll(() => lb(page).then((s) => s.paused)).toBe(false);
    await page.keyboard.press('ArrowRight'); // to p2, a picture
    expect((await lb(page)).counter).toBe('3 / 5');
    await page.keyboard.press(' ');
    expect((await lb(page)).counter).toBe('4 / 5');
  });

  test('leaving a video stops and unloads it: the next slide, and closing the big view', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await expect.poll(() => lb(page).then((s) => s.paused)).toBe(false);
    await page.keyboard.press('ArrowRight');
    expect(await lb(page)).toMatchObject({ isVideo: false, src: null, paused: true });
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => lb(page).then((s) => s.paused)).toBe(false);
    await page.keyboard.press('Escape');
    expect(await lb(page)).toMatchObject({ open: false, src: null, paused: true });
  });

  test('a slideshow waits for a video to end, and a speed change does not cut it off', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ gallerySlideSeconds: 1 }));
    await openGallery(page);
    await openTile(page, 3); // the 6s clip, with p3 after it
    await expect.poll(() => lb(page).then((s) => s.time)).toBeGreaterThan(0);
    await page.evaluate(() => globalThis.OBR._gallerySlideshow(true));
    await page.waitForTimeout(1400); // past the 1s dwell
    expect((await lb(page)).counter).toBe('4 / 5');
    // A dwell re-aimed from the slide's start would be overdue now and fire at once.
    await page.keyboard.press('-');
    await page.waitForTimeout(300);
    expect((await lb(page)).counter).toBe('4 / 5');
    // Run the clip to its end: the slideshow moves on.
    await page.evaluate(() => {
      const v = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-video');
      v.currentTime = v.duration - 0.2;
    });
    await expect.poll(() => lb(page).then((s) => s.counter)).toBe('5 / 5');
  });

  const tileVideo = (page, idx) => page.evaluate((i) => {
    const t = document.getElementById('obr-gallery-host').shadowRoot.querySelector(`.tile[data-idx="${i}"]`);
    const v = t.querySelector('video');
    return { player: t.classList.contains('is-player'), href: t.getAttribute('href'), badge: !!t.querySelector('.tile-play'),
      controls: v.controls, paused: v.paused, muted: v.muted, time: v.currentTime };
  }, idx);

  test('the play badge turns a tile into a player in the grid', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.time)).toBeGreaterThan(0);
    // A player: native controls, sound on, no link left to navigate to the file, no badge.
    expect(await tileVideo(page, 3)).toMatchObject({ player: true, href: null, badge: false, controls: true, muted: false, paused: false });
    expect((await lb(page)).open).toBe(false);
  });

  test('a click on a playing tile opens the big view at its moment; its control bar and a tap stay with the player', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.time)).toBeGreaterThan(0.5);
    const video = page.locator('#obr-gallery-host >> .tile[data-idx="3"] >> video');
    await video.scrollIntoViewIfNeeded();
    const box = await video.boundingBox();
    const play = { x: box.x + 24, y: box.y + box.height - 48 }; // Chrome's own play / pause button
    const cursorAt = async (up) => { // `up` px above the tile's bottom edge, between the bar's buttons
      await page.mouse.move(box.x + box.width / 2, box.y + box.height - up);
      return video.evaluate((v) => getComputedStyle(v).cursor);
    };
    expect(await cursorAt(48)).toBe('default'); // the plus shows only where a click enlarges
    expect(await cursorAt(100)).toBe('zoom-in');
    await page.mouse.click(play.x, play.y);
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(true); // the bar was really hit
    expect((await lb(page)).open).toBe(false);
    await page.mouse.click(play.x, play.y);
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    await video.evaluate((v) => v.dispatchEvent(new PointerEvent('click', { bubbles: true, composed: true, cancelable: true, pointerType: 'touch' })));
    expect((await lb(page)).open).toBe(false);

    const at = (await tileVideo(page, 3)).time;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.4);
    await expect.poll(() => lb(page).then((s) => s.open && !s.paused && s.time > 0)).toBe(true);
    expect(await lb(page)).toMatchObject({ isVideo: true, counter: '4 / 5' });
    expect((await lb(page)).time).toBeGreaterThanOrEqual(at);
    expect((await tileVideo(page, 3)).paused).toBe(true); // not toggled back on behind the big view
    expect(page.url()).toContain('gallery-video.html');
  });

  test('a Size step turns a tile player back into a still', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.player && !s.paused)).toBe(true);
    await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.range');
      r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((await galleryState(page)).cols).toBe(2); // it did lay the grid out again
    expect(await tileVideo(page, 3)).toMatchObject({ player: false, badge: true, controls: false, paused: true, muted: true });
    expect((await tileVideo(page, 3)).href).toMatch(/clip\.webm/);
  });

  test('Space pauses and resumes the tile player instead of scrolling the grid away from it', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    const scrollTop = () => page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop);
    const before = await scrollTop();
    await page.keyboard.press(' ');
    expect((await tileVideo(page, 3)).paused).toBe(true);
    expect(await scrollTop()).toBe(before);
    await page.keyboard.press(' ');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
  });

  test('fit width leaves a video slide whole, its control bar clear of the thumbnail strip', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryFitWidth: true }));
    await openGallery(page);
    await openTile(page, 3);
    await expect.poll(() => lb(page).then((s) => s.isVideo)).toBe(true);
    const r = await page.evaluate(() => {
      const root = document.getElementById('obr-gallery-host').shadowRoot;
      return { fit: root.querySelector('.lb').classList.contains('lb-fit'),
        bottom: root.querySelector('.lb-video').getBoundingClientRect().bottom, vh: innerHeight };
    });
    expect(r.fit).toBe(true);
    expect(r.bottom).toBeLessThanOrEqual(r.vh - 200 + 1);
  });

  test('in pause mode only one tile plays at a time', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOtherVideos: 'pause' }));
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 1).then((s) => s.paused)).toBe(false);
    // Start tile 3 and read tile 1 in the SAME task: a hand-over that waits for the queued `play`
    // event cannot have run yet, so only one made at once passes. (Linux CI hit that gap.)
    const firstPaused = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      r.querySelector('.tile[data-idx="3"] .tile-play').click();
      return r.querySelector('.tile[data-idx="1"] video').paused;
    });
    expect(firstPaused).toBe(true);
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    expect((await tileVideo(page, 1)).paused).toBe(true);
  });

  test('a late play event from a tile already handed over does not take the slot back', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOtherVideos: 'pause' }));
    // `play` is queued while `paused` flips at once, so tile 1's event can run after tile 3 has
    // taken over and paused it. Claiming on that late event would pause tile 3 and leave nothing
    // playing. The late event is replayed here in that order.
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 1).then((s) => s.paused)).toBe(false);
    await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      r.querySelector('.tile[data-idx="3"] .tile-play').click();
      r.querySelector('.tile[data-idx="1"] video').dispatchEvent(new Event('play'));
    });
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    expect((await tileVideo(page, 1)).paused).toBe(true);
  });

  test('resuming a paused tile from its own player takes the slot from the tile playing', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOtherVideos: 'pause' }));
    // Space on a focused player plays it without the badge's immediate claim, so the `play`
    // listener is what hands the slot over here.
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 1).then((s) => s.paused)).toBe(false);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    expect((await tileVideo(page, 1)).paused).toBe(true);
    await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot
      .querySelector('.tile[data-idx="1"] video').focus());
    await page.keyboard.press(' ');
    await expect.poll(() => tileVideo(page, 1).then((s) => s.paused)).toBe(false);
    // Paused before its 6s clip could end on its own: only the hand-over stops it that early.
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused && s.time < 5)).toBe(true);
  });

  const startTile = async (page, idx) => {
    await clickInGallery(page, `.tile[data-idx="${idx}"] >> .tile-play`);
    await expect.poll(() => tileVideo(page, idx).then((s) => s.paused)).toBe(false);
  };
  const tileEl = (idx) => `document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile[data-idx="${idx}"] video')`;

  test('by default a second tile mutes the first, which keeps playing', async ({ page }) => {
    await openGallery(page);
    await startTile(page, 1);
    await startTile(page, 3);
    expect(await tileVideo(page, 3)).toMatchObject({ paused: false, muted: false });
    expect(await tileVideo(page, 1)).toMatchObject({ paused: false, muted: true });
  });

  test('in mute mode the sound follows the tile you unmute or resume', async ({ page }) => {
    await openGallery(page);
    await startTile(page, 1);
    await startTile(page, 3);
    // Unmuting tile 1 from its own controls takes the sound from tile 3.
    await page.evaluate(`${tileEl(1)}.muted = false`);
    await expect.poll(() => tileVideo(page, 3).then((s) => s.muted)).toBe(true);
    expect(await tileVideo(page, 1)).toMatchObject({ paused: false, muted: false });
    expect((await tileVideo(page, 3)).paused).toBe(false);
    // Pause tile 3, which was muted for tile 1, and resume it: it is heard again.
    await page.evaluate(`${tileEl(3)}.pause(); ${tileEl(3)}.focus()`);
    await page.keyboard.press(' ');
    await expect.poll(() => tileVideo(page, 1).then((s) => s.muted)).toBe(true);
    expect(await tileVideo(page, 3)).toMatchObject({ paused: false, muted: false });
  });

  test('a mute you chose holds for the next tile and for one you resume', async ({ page }) => {
    await openGallery(page);
    await startTile(page, 3);
    await page.evaluate(`${tileEl(3)}.muted = true; ${tileEl(3)}.pause()`);
    await expect.poll(() => page.evaluate(() => globalThis.OBR.loadSettings().then((s) => s.galleryVideoMuted))).toBe(true);
    await startTile(page, 1);
    // Added after the gallery's own `play` listener, so this one runs once the claim has.
    await page.evaluate(`${tileEl(3)}.addEventListener('play', () => { globalThis.__resumed3 = true; }); ${tileEl(3)}.focus()`);
    await page.keyboard.press(' ');
    await expect.poll(() => page.evaluate(() => !!globalThis.__resumed3)).toBe(true);
    expect(await tileVideo(page, 3)).toMatchObject({ paused: false, muted: true });
    expect(await tileVideo(page, 1)).toMatchObject({ paused: false, muted: true });
  });

  test('in mute mode a tile you paused is left alone', async ({ page }) => {
    await openGallery(page);
    await startTile(page, 1);
    await page.evaluate(`${tileEl(1)}.pause()`);
    await startTile(page, 3);
    expect(await tileVideo(page, 1)).toMatchObject({ paused: true, muted: false });
  });

  test('in mute mode two tiles started back to back leave the second heard and never muted', async ({ page }) => {
    await openGallery(page);
    // A real click first, so the plays below may have sound, then both starts in the SAME task:
    // tile 1's queued `play` event runs after tile 3 has taken over.
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.selall-cb');
    await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const v3 = r.querySelector('.tile[data-idx="3"] video');
      globalThis.__mutedTile3 = 0;
      v3.addEventListener('volumechange', () => { if (v3.muted) globalThis.__mutedTile3++; });
      r.querySelector('.tile[data-idx="1"] .tile-play').click();
      r.querySelector('.tile[data-idx="3"] .tile-play').click();
    });
    await expect.poll(() => tileVideo(page, 3).then((s) => s.time)).toBeGreaterThan(0);
    expect(await tileVideo(page, 3)).toMatchObject({ paused: false, muted: false });
    expect(await tileVideo(page, 1)).toMatchObject({ paused: false, muted: true });
    expect(await page.evaluate(() => globalThis.__mutedTile3)).toBe(0);
  });

  test('in mute mode the big view and a close pause every playing tile', async ({ page }) => {
    await openGallery(page);
    await startTile(page, 1);
    await startTile(page, 3);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-open');
    expect((await tileVideo(page, 1)).paused).toBe(true);
    expect((await tileVideo(page, 3)).paused).toBe(true);
    await page.keyboard.press('Escape'); // closes the big view
    await expect.poll(() => lb(page).then((s) => s.open)).toBe(false);
    await page.evaluate(`${tileEl(1)}.play(); ${tileEl(3)}.play()`);
    await expect.poll(() => tileVideo(page, 1).then((s) => s.paused)).toBe(false);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect((await tileVideo(page, 1)).paused).toBe(true);
    expect((await tileVideo(page, 3)).paused).toBe(true);
  });

  test('in play mode the others keep playing with sound', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOtherVideos: 'play' }));
    await openGallery(page);
    await startTile(page, 1);
    await startTile(page, 3);
    expect(await tileVideo(page, 1)).toMatchObject({ paused: false, muted: false });
    expect(await tileVideo(page, 3)).toMatchObject({ paused: false, muted: false });
  });

  test('"open large" pauses the tile and the big view picks up where it stopped', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.time)).toBeGreaterThan(1);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-open');
    const tile = await tileVideo(page, 3);
    expect(tile.paused).toBe(true);
    await expect.poll(() => lb(page).then((s) => s.paused)).toBe(false);
    const big = await lb(page);
    expect(big).toMatchObject({ open: true, isVideo: true, counter: '4 / 5' });
    expect(big.time).toBeGreaterThanOrEqual(tile.time - 0.1);
  });

  test('closing the gallery pauses a playing tile', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await expect.poll(() => tileVideo(page, 3).then((s) => s.paused)).toBe(false);
    await page.keyboard.press('Escape');
    expect((await galleryState(page)).hostDisplay).toBe('none');
    expect((await tileVideo(page, 3)).paused).toBe(true);
  });

  test('a close right after starting a tile still pauses it', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play'); // a real click: lets later plays have sound
    // Start tile 3 and close in the SAME task, before its queued `play` event can run.
    const paused = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      r.querySelector('.tile[data-idx="3"] .tile-play').click();
      globalThis.OBR.closeGallery();
      return r.querySelector('.tile[data-idx="3"] video').paused;
    });
    expect(paused).toBe(true);
    await page.waitForTimeout(500); // nothing (a late event, a retried play) starts it again
    expect((await tileVideo(page, 3)).paused).toBe(true);
  });

  test('ZIP leaves selected videos out and says so; a single video download keeps its own name', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status)).toContain('Videos skipped: 2');
    const fetchMsg = (await sentMessages(page)).find((m) => m.type === 'obr-fetch-bytes');
    expect(fetchMsg.urls).toHaveLength(3);
    expect(fetchMsg.urls.every((u) => u.includes('photo-400.png'))).toBe(true);

    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-dl');
    const one = (await sentMessages(page)).find((m) => m.type === 'obr-download-one');
    expect(one.url).toContain('clip.webm?clip');
    expect(one.filename).toBe('clip.webm');
  });
});

test.describe('ZIP download SSRF hardening (service-worker fetchBytesBase64)', () => {
  // The ZIP "download all" fetches page-supplied <img> URLs in the SW after an
  // on-demand <all_urls> grant. A hostile page can seed those URLs, so the fetch
  // is hardened (http(s)-only + no credentials). These tests exercise the SW
  // helper directly via a test hook, because the real message path needs an
  // interactive permission grant headless Chromium can't produce.

  test('exposes the fetch helper as a test hook', async ({ serviceWorker }) => {
    const hasHook = await serviceWorker.evaluate(
      () => typeof self.__obrFetchBytesBase64 === 'function'
    );
    expect(hasHook).toBe(true);
  });

  test('rejects non-http(s) URLs so a hostile <img src> cannot pull local/other-scheme resources', async ({ serviceWorker }) => {
    const out = await serviceWorker.evaluate(async () => {
      const urls = [
        'file:///etc/passwd',
        'data:text/plain;base64,aGk=',
        'chrome://version/',
        'ftp://host/f.png',
        'blob:https://x.test/abc',
      ];
      const r = {};
      for (const u of urls) {
        try { await self.__obrFetchBytesBase64(u); r[u] = 'resolved'; }
        catch (e) { r[u] = 'rejected'; }
      }
      return r;
    });
    for (const [u, verdict] of Object.entries(out)) {
      expect(verdict, `${u} must be rejected`).toBe('rejected');
    }
  });

  test('rejects every bare IP literal and local name, in every notation', async ({ serviceWorker }) => {
    // Asserted through the helper rather than through fetch: a fetch-level test can only
    // cover hosts it is willing to dial, and the point is what gets rejected WITHOUT a
    // request. The notation cases matter because a page writes the URL — 0x7f000001 and
    // 2130706433 are 127.0.0.1 to Chrome's URL parser and to nothing else. The `allowed`
    // half is the one that can silently rot: it pins that the rule matches a HOST, not a
    // substring, so a real CDN never gets caught by it.
    const out = await serviceWorker.evaluate(() => {
      const probe = (u) => {
        try { return self.__obrIsBlockedHost(new URL(u).hostname); }
        catch (e) { return 'unparseable'; }
      };
      return {
        blocked: [
          'http://localhost/x.png', 'http://LOCALHOST./x.png', 'http://dev.localhost/x.png',
          'http://printer.local/x.png', 'http://metadata.google.internal/x.png',
          'http://127.0.0.1/x.png', 'http://127.1/x.png', 'http://0x7f000001/x.png',
          'http://2130706433/x.png', 'http://0.0.0.0/x.png',
          'http://10.0.0.5/x.png', 'http://172.16.0.1/x.png', 'http://172.31.255.254/x.png',
          'http://192.168.1.1/x.png', 'http://169.254.169.254/latest/meta-data',
          'http://100.100.0.1/x.png', 'http://198.18.0.1/x.png', 'http://239.1.1.1/x.png',
          'http://[::1]/x.png', 'http://[::ffff:127.0.0.1]/x.png', 'http://[::ffff:10.0.0.1]/x.png',
          'http://[fd00::1]/x.png', 'http://[FE80::1]/x.png',
          // A range table has to enumerate these correctly; the blanket IP-literal rule does
          // not have to know they exist. Each was a live hole in the table this replaced.
          'http://[fec0:0:0:ffff::1]/x.png',   // site-local IPv6
          'http://[::127.0.0.1]/x.png',        // IPv4-compatible, serializes to [::7f00:1]
          'http://[::ffff:0:7f00:1]/x.png',    // IPv4-translated
          // Public IP literals are refused too — see isBlockedHost. A page that hosts its
          // images on a bare IP loses the ZIP; the tab's own host is exempt (isBlockedTarget).
          'https://8.8.8.8/x.png', 'https://172.32.0.1/x.png', 'https://100.63.0.1/x.png',
          'https://[2606:4700::1111]/x.png', 'https://[::ffff:8.8.8.8]/x.png',
        ].map((u) => [u, probe(u)]),
        allowed: [
          'https://example.com/x.png', 'https://cdn.example.co.uk/x.png',
          // Named hosts that merely LOOK local or numeric — the rule matches the whole host,
          // so a suffix or a leading digit run must not drag these in.
          'https://localhostage.example/x.png', 'https://192.168.1.1.example.com/x.png',
          'https://10.0.0.5.nip.io/x.png', 'https://local.example.com/x.png',
        ].map((u) => [u, probe(u)]),
      };
    });
    for (const [u, verdict] of out.blocked) expect(verdict, `${u} must be BLOCKED`).toBe(true);
    for (const [u, verdict] of out.allowed) expect(verdict, `${u} must be ALLOWED`).toBe(false);
  });

  test('a blocked host is refused before any request leaves the worker', async ({ serviceWorker }) => {
    // The table test above proves isBlockedHost; this proves fetchBytesBase64 actually CALLS
    // it, and that the rejection happens pre-flight — a guard that rejected only the response
    // would still have poked the internal endpoint.
    const out = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      let calls = 0;
      self.fetch = () => { calls++; return Promise.resolve(new Response(new Uint8Array([1]), { status: 200 })); };
      let verdict;
      try { await self.__obrFetchBytesBase64('http://169.254.169.254/latest/meta-data'); verdict = 'resolved'; }
      catch (e) { verdict = 'rejected'; }
      finally { self.fetch = realFetch; }
      return { verdict, calls };
    });
    expect(out.verdict).toBe('rejected');
    expect(out.calls).toBe(0);
  });

  test('exempts the tab\'s OWN host, and only that host', async ({ serviceWorker }) => {
    // A page can already read images on its own host (<img> needs no permission and no
    // CORS), so blocking them buys nothing and breaks reading a page served from localhost
    // or an intranet. The exemption must not widen past that one host.
    const out = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      self.fetch = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      const run = async (url, ownHost) => {
        try { await self.__obrFetchBytesBase64(url, ownHost); return 'ok'; }
        catch (e) { return 'rejected'; }
      };
      try {
        return {
          ownLoopback:   await run('http://127.0.0.1:8080/a.png', '127.0.0.1'),
          ownIntranet:   await run('http://192.168.1.50/a.png', '192.168.1.50'),
          ownLocalhost:  await run('http://localhost:3000/a.png', 'localhost'),
          ownTrailingDot: await run('http://192.168.1.50/a.png', '192.168.1.50.'),
          otherPrivate:  await run('http://192.168.1.1/a.png', '127.0.0.1'),
          metadata:      await run('http://169.254.169.254/x', '127.0.0.1'),
          noOwnHost:     await run('http://127.0.0.1/a.png', ''),
        };
      } finally { self.fetch = realFetch; }
    });
    expect(out.ownLoopback).toBe('ok');       // the dev-server case, ports ignored
    expect(out.ownIntranet).toBe('ok');
    expect(out.ownLocalhost).toBe('ok');
    expect(out.ownTrailingDot).toBe('ok');    // both sides go through one normaliser
    expect(out.otherPrivate).toBe('rejected'); // no pivot to a neighbour
    expect(out.metadata).toBe('rejected');
    expect(out.noOwnHost).toBe('rejected');    // no sender host = no exemption
  });

  test('the same-host exemption does not survive a redirect to a different private host', async ({ serviceWorker }) => {
    const verdict = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      self.fetch = () => {
        const r = new Response(new Uint8Array([1]), { status: 200 });
        Object.defineProperty(r, 'url', { value: 'http://192.168.0.5/admin' });
        return Promise.resolve(r);
      };
      try { await self.__obrFetchBytesBase64('http://127.0.0.1/a.png', '127.0.0.1'); return 'ok'; }
      catch (e) { return 'rejected'; }
      finally { self.fetch = realFetch; }
    });
    expect(verdict).toBe('rejected');
  });

  test('the exemption host comes from the sender, never from the message body', async ({ serviceWorker }) => {
    // senderHost IS the trust boundary: a page controls msg, so an ownHost read off the
    // body would let it exempt any host it named.
    const out = await serviceWorker.evaluate(() => ({
      fromTab: self.__obrSenderHost({ tab: { url: 'http://192.168.1.50:3000/page' } }),
      urlWins: self.__obrSenderHost({ url: 'http://a.example/p', tab: { url: 'http://b.example/p' } }),
      normalised: self.__obrSenderHost({ url: 'http://EXAMPLE.com./p' }),
      ipv6: self.__obrSenderHost({ url: 'http://[::1]:9000/p' }),
      garbage: self.__obrSenderHost({ url: 'not a url' }),
      empty: self.__obrSenderHost(null),
    }));
    expect(out.fromTab).toBe('192.168.1.50');   // port dropped
    expect(out.urlWins).toBe('a.example');
    expect(out.normalised).toBe('example.com'); // lowercased, trailing dot gone
    expect(out.ipv6).toBe('::1');               // brackets gone, matching the target side
    expect(out.garbage).toBe('');
    expect(out.empty).toBe('');
  });

  test('re-checks the landing host, so a public URL cannot 302 into the private range', async ({ serviceWorker }) => {
    // fetch follows redirects by default and redirect:'manual' hands back an opaque
    // response with no readable Location, so the pre-flight check alone is bypassable.
    const verdict = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      self.fetch = () => {
        const r = new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        Object.defineProperty(r, 'url', { value: 'http://127.0.0.1:8080/admin' });
        return Promise.resolve(r);
      };
      try { await self.__obrFetchBytesBase64('https://example.test/pic.png'); return 'resolved'; }
      catch (e) { return 'rejected'; }
      finally { self.fetch = realFetch; }
    });
    expect(verdict).toBe('rejected');
  });

  test('says a site refused only for the site\'s own answer, never for an address the worker will not touch', async ({ serviceWorker }) => {
    // `refused` is what lets the page try the picture itself (settings.js fetchPictures).
    const out = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      const ask = (url, status, landed) => {
        self.fetch = () => {
          const r = new Response('no', { status });
          Object.defineProperty(r, 'url', { value: landed || url });
          return Promise.resolve(r);
        };
        return new Promise((ok) => runDownload({ type: 'obr-fetch-bytes', urls: [url] }, (resp) => ok(resp.results[0]), null));
      };
      try {
        return [
          await ask('https://example.test/pic.png', 403),
          await ask('http://192.168.1.1/pic.png', 403),
          await ask('https://example.test/moved.png', 404, 'http://127.0.0.1:8080/admin'),
        ];
      } finally { self.fetch = realFetch; }
    });
    expect(out).toEqual([
      { url: 'https://example.test/pic.png', ok: false, refused: true },
      { url: 'http://192.168.1.1/pic.png', ok: false, refused: false },
      { url: 'https://example.test/moved.png', ok: false, refused: false },
    ]);
  });

  test('rejects an HTML body so a document cannot be archived as an image', async ({ serviceWorker }) => {
    const verdict = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      self.fetch = () => Promise.resolve(
        new Response('<!doctype html><title>admin</title>', {
          status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      );
      try { await self.__obrFetchBytesBase64('https://example.test/pic.png'); return 'resolved'; }
      catch (e) { return 'rejected'; }
      finally { self.fetch = realFetch; }
    });
    expect(verdict).toBe('rejected');
  });

  test('still accepts an image served as application/octet-stream', async ({ serviceWorker }) => {
    // The guard above is deliberately NOT a positive image/* requirement — S3 and several
    // CDNs serve real images with this type, and demanding image/* would fail them.
    const b64 = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      // The chunk boundary must not introduce padding in the middle of the image.
      self.fetch = async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          controller.enqueue(new Uint8Array([2, 3]));
          controller.close();
        },
      }), { headers: { 'content-type': 'application/octet-stream' } });
      try { return await self.__obrFetchBytesBase64('https://example.test/pic.png'); }
      finally { self.fetch = realFetch; }
    });
    expect(b64).toBe('AQID'); // btoa of bytes 1,2,3
  });

  test('fetches image URLs without credentials (no cookies to authenticated endpoints)', async ({ serviceWorker }) => {
    const creds = await serviceWorker.evaluate(async () => {
      const realFetch = self.fetch;
      let captured = 'MISSING';
      // Spy on the actual fetch to capture the credentials mode, returning a tiny
      // fake image body so fetchBytesBase64 completes without a real network hit.
      self.fetch = (_url, opts) => {
        captured = opts && 'credentials' in opts ? opts.credentials : 'MISSING';
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      };
      try { await self.__obrFetchBytesBase64('https://example.test/pic.png'); }
      finally { self.fetch = realFetch; }
      return captured;
    });
    expect(creds).toBe('omit');
  });
});

test.describe('the worker half of the permission retry (R1)', () => {
  // The page-side tests above drive a shimmed worker. This drives the REAL one, from a real
  // extension page, because `noPrompt` is a contract between two files and a shim can only
  // ever confirm the half that wrote it. No grant is needed: the assertion is what the worker
  // does while the permission is still MISSING.
  const send = (page, msg) =>
    page.evaluate((m) => new Promise((r) => chrome.runtime.sendMessage(m, (resp) => {
      void chrome.runtime.lastError; r(resp === undefined ? null : resp);
    })), msg);

  test('answers a noPrompt request {pending:true} instead of opening a second popup', async ({ page, extensionId, serviceWorker }) => {
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    // Count real popup windows, so "it did not prompt" is asserted rather than assumed.
    const opened = await serviceWorker.evaluate(() => {
      self.__obrWinCreates = 0;
      const real = chrome.windows.create;
      chrome.windows.create = (...a) => { self.__obrWinCreates++; return real.apply(chrome.windows, a); };
      return self.__obrWinCreates;
    });
    expect(opened).toBe(0);

    // example.test is not granted, so permsFor yields an origin permissions.contains rejects.
    const resp = await send(page, {
      type: 'obr-fetch-bytes', urls: ['https://example.test/a.png'], noPrompt: true,
    });
    expect(resp).toEqual({ pending: true });
    expect(await serviceWorker.evaluate(() => self.__obrWinCreates)).toBe(0);
  });

  test('drops a host it would refuse anyway out of the permission ask', async ({ serviceWorker }) => {
    // permission.js RENDERS this list, so an unfiltered one lets a page put a private address
    // in front of the user inside the extension's own prompt — and buys a useless grant.
    const need = await serviceWorker.evaluate(() => self.__obrPermsFor(
      { type: 'obr-fetch-bytes', urls: ['https://cdn.example.test/a.png', 'http://192.168.1.1/b.png'] },
      'news.example.test'
    ));
    expect(need).toEqual({ origins: ['*://cdn.example.test/*'] });
  });

  test('keeps the tab\'s own host in the ask, since that one IS fetchable', async ({ serviceWorker }) => {
    // The NAS case: filtering by isBlockedHost instead of isBlockedTarget would silently skip
    // the grant the exemption needs, and the fetch would then fail with no prompt shown.
    const need = await serviceWorker.evaluate(() => self.__obrPermsFor(
      { type: 'obr-fetch-bytes', urls: ['http://192.168.1.5/a.png'] },
      '192.168.1.5'
    ));
    expect(need).toEqual({ origins: ['*://192.168.1.5/*'] });
  });
});

async function loadGalleryOnExtensionPage(page, extensionId) {
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  // The options page already loads settings.js. Its CSP requires evaluating the other scripts.
  for (const file of GALLERY_FILES.slice(1)) await page.evaluate(fs.readFileSync(file, 'utf8'));
}

test.describe('gallery exports through the real worker', () => {
  const imagePath = new URL('./fixtures/photo-400.png', import.meta.url);
  const image = fs.readFileSync(imagePath);
  const remoteURL = 'https://img.example.test/pic.png';
  // Trailing bytes distinguish the fixtures while leaving the PNGs decodable by the browser.
  const picture = (i) => Buffer.concat([image, Buffer.from([i])]);

  test.beforeEach(async ({ page, context, extensionId, serviceWorker }) => {
    await context.route('https://img.example.test/**', (route) =>
      route.fulfill({ path: imagePath.pathname, contentType: 'image/png' }));
    await serviceWorker.evaluate(({ url, bytes }) => {
      self.permissionChecks = [];
      chrome.permissions.contains = (need, cb) => {
        self.permissionChecks.push(need);
        cb(true);
      };
      self.pictureFetches = [];
      self.fetch = async (request) => {
        self.pictureFetches.push(request);
        if (request !== url) throw new Error('Unexpected worker fetch');
        return new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'image/png' } });
      };
    }, { url: remoteURL, bytes: [...picture(2)] });
    await loadGalleryOnExtensionPage(page, extensionId);
  });

  for (const variant of ['all data', 'mixed', 'over combined ZIP budget']) {
    test(`${variant} picture selection uses the appropriate ZIP fetch paths`, async ({ page, serviceWorker }, testInfo) => {
      const mixed = variant !== 'all data';
      const budget = variant === 'over combined ZIP budget' ? 2 * picture(1).length : null;
      await page.evaluate(({ base64, mixed, remoteURL, budget }) => {
        const data = (i) => 'data:image/png;base64,' + base64[i];
        const blob = (i) => URL.createObjectURL(new Blob(
          [Uint8Array.from(atob(base64[i]), (c) => c.charCodeAt(0))], { type: 'image/png' }));
        const urls = mixed ? [data(1), remoteURL, blob(3), blob(4)] : [data(1), data(3)];
        document.body.replaceChildren(...urls.map((src) => Object.assign(document.createElement('img'), { src })));
        window.expiringBlob = mixed ? urls.at(-1) : null;
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        window.exportMessages = [];
        chrome.runtime.sendMessage = (msg, cb) => {
          if (msg.type === 'obr-fetch-bytes') window.exportMessages.push(msg);
          return send(msg, cb);
        };
        OBR.saveBlob = (blob) => { window.archive = blob; };
        if (budget !== null) OBR.ZIP_MAX_BYTES = budget;
      }, { base64: [0, 1, 2, 3, 4].map((i) => picture(i).toString('base64')), mixed, remoteURL, budget });
      await page.waitForFunction(() => [...document.images].every((img) => img.naturalWidth > 0));
      await openGallery(page);
      expect((await galleryState(page)).tiles).toBe(mixed ? 4 : 2);
      await page.evaluate(() => { if (window.expiringBlob) URL.revokeObjectURL(window.expiringBlob); });
      await clickInGallery(page, '.selall-cb');
      await clickInGallery(page, '.dl-zip');

      await expect(page.locator('#obr-gallery-host .dl-zip')).toBeEnabled();
      const { status } = await galleryState(page);
      if (budget !== null) {
        expect(status).toContain('Selection too large to ZIP');
        expect(await page.evaluate(() => !!window.archive)).toBe(false);
        return;
      }

      expect(status).toBe(mixed ? 'Done — 3 saved, 1 failed' : 'Done — 2 saved');
      const zipPath = testInfo.outputPath('images.zip');
      fs.writeFileSync(zipPath, Buffer.from(await page.evaluate(async () =>
        [...new Uint8Array(await window.archive.arrayBuffer())])));
      const entries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).trim().split('\n');
      const expected = mixed ? [1, 2, 3] : [1, 3];
      expect(entries).toEqual(mixed ? ['image-001.png', 'pic.png', 'image-003.png'] : ['image-001.png', 'image-002.png']);
      entries.forEach((name, i) => expect(execFileSync('unzip', ['-p', zipPath, name])).toEqual(picture(expected[i])));
      const messages = await page.evaluate(() => window.exportMessages.map((msg) => msg.urls));
      const worker = await serviceWorker.evaluate(() => ({ checks: self.permissionChecks, fetches: self.pictureFetches }));
      expect(messages).toEqual(mixed ? [[remoteURL], [remoteURL]] : []);
      expect(worker).toEqual(mixed
        ? { checks: Array(2).fill({ origins: ['*://img.example.test/*'] }), fetches: [remoteURL] }
        : { checks: [], fetches: [] });
    });
  }

  test('Save selected counts only accepted downloads and distinguishes failure from denial', async ({ page, context, serviceWorker }) => {
    await serviceWorker.evaluate(() => {
      // Simulate the Downloads API and the user's grant. The final prompt is cancelled.
      self.downloadGrant = true;
      self.acceptFirst = true;
      self.downloadTries = [];
      chrome.permissions.contains = (_need, cb) => cb(self.downloadGrant);
      chrome.downloads = {
        download: ({ url }, cb) => {
          self.downloadTries.push(url);
          if (url.endsWith('/throw.png')) throw new Error('Download service failed');
          if (url.endsWith('/error.png')) {
            Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: 'Rejected' } });
            try { cb(17); } finally { delete chrome.runtime.lastError; }
          } else {
            cb(self.acceptFirst && url.endsWith('/accept.png') ? 17 : undefined);
          }
        },
      };
    });
    const urls = ['accept', 'reject', 'throw', 'error'].map((name) => `https://img.example.test/${name}.png`);
    await page.evaluate((urls) => {
      document.body.replaceChildren(...urls.map((src) => Object.assign(document.createElement('img'), { src })));
    }, urls);
    await page.waitForFunction(() => [...document.images].every((img) => img.naturalWidth > 0));
    await openGallery(page);

    // The worker throws on one URL. A structured failure reply allows the caller to distinguish
    // it from a dead message channel during a permission prompt.
    const send = (url) => page.evaluate((url) => new Promise((resolve) => chrome.runtime.sendMessage(
      { type: 'obr-download-one', url }, (reply) => { void chrome.runtime.lastError; resolve(reply ?? null); })), url);
    const replies = await Promise.all(urls.map(send));
    expect.soft(replies[0]).toMatchObject({ ok: true });
    expect.soft(replies[1]).toMatchObject({ ok: false });
    expect.soft(replies[2]).toMatchObject({ ok: false });
    expect.soft(replies[3]).toMatchObject({ ok: false });

    const batch = async () => {
      await clickInGallery(page, '.dl-sel');
      await expect(page.locator('#obr-gallery-host .dl-sel')).toBeEnabled();
    };
    const status = () => galleryState(page).then((state) => state.status);
    await clickInGallery(page, '.tile >> nth=1 >> .tile-dl');
    await expect.soft.poll(status, { timeout: 2000 }).toBe('Download failed');
    await clickInGallery(page, '.tile >> nth=0 >> .check');
    await clickInGallery(page, '.tile >> nth=1 >> .check');
    await batch();
    expect.soft(await status()).toBe('Sent 1');

    await serviceWorker.evaluate(() => { self.acceptFirst = false; });
    await batch();
    expect.soft(await status()).toBe('Download failed');

    await serviceWorker.evaluate(() => { self.downloadGrant = false; });
    const popup = context.waitForEvent('page', (p) => p.url().includes('/src/permission.html?'));
    await clickInGallery(page, '.dl-sel');
    await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(2);
    await (await popup).locator('#cancel').click();
    await expect.poll(status).toBe('Downloads permission needed');
    expect(await serviceWorker.evaluate(() => self.downloadTries.sort())).toEqual(
      [...urls, urls[1], urls[0], urls[1], urls[0], urls[1]].sort());
  });
});

/* A ZIP bigger than one extension message.
 *
 * Chrome refuses an extension message over 64 MiB, and the worker hands the pictures back as
 * base64, 4 characters for every 3 bytes. The selection below crosses that ceiling only when it
 * travels as ONE reply; no picture alone comes near it. Everything between the button and the
 * ceiling runs for real: the unmodified gallery in an extension page, the real worker, Chrome's
 * own message limit. Two edges the harness cannot reach are stood in for: the network (the
 * worker's fetch answers generated bytes) and the host grant (headless cannot click Allow). */
test.describe('a ZIP larger than one extension message', () => {
  const PICS = 5;
  const PIC_BYTES = 12 * 1024 * 1024; // 60 MiB in all, 80 MiB once base64

  // Drive the real gallery from an extension page, where sendMessage reaches the real worker.
  async function galleryOnExtensionPage(page, context, extensionId, serviceWorker) {
    await context.route('https://img.example.test/**', (route) =>
      route.fulfill({ path: new URL('./fixtures/photo-400.png', import.meta.url).pathname, contentType: 'image/png' }));
    await serviceWorker.evaluate((bytes) => {
      chrome.permissions.contains = (_need, cb) => cb(true); // as if the image host were granted
      const realFetch = self.fetch;
      self.__obrFetches = 0;
      self.fetch = (url, opts) => {
        if (!String(url).startsWith('https://img.example.test/')) return realFetch(url, opts);
        self.__obrFetches++;
        return Promise.resolve(new Response(new Uint8Array(bytes).fill(7),
          { status: 200, headers: { 'content-type': 'image/jpeg' } }));
      };
    }, PIC_BYTES);
    await loadGalleryOnExtensionPage(page, extensionId);
    await page.evaluate((n) => {
      document.body.replaceChildren(...Array.from({ length: n }, (_, i) =>
        Object.assign(document.createElement('img'), { src: `https://img.example.test/pic-${i + 1}.png` })));
      globalThis.OBR.saveBlob = (blob, name) => { globalThis.__obrSaved = { size: blob.size, name }; };
    }, PICS);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(PICS);
    // Every status the gallery shows, so one that flashes past between two polls is seen too.
    await page.evaluate(() => {
      const el = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.status');
      globalThis.__obrStatuses = [];
      new MutationObserver(() => globalThis.__obrStatuses.push(el.textContent))
        .observe(el, { childList: true, characterData: true, subtree: true });
    });
  }

  test('Chrome refuses a message over 64 MiB, and nothing smaller', async ({ page, extensionId }) => {
    // The premise of this block, measured in this browser rather than taken on trust.
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    const send = (chars) => page.evaluate((n) => {
      try {
        chrome.runtime.sendMessage({ type: 'obr-none', pad: 'x'.repeat(n) }, () => void chrome.runtime.lastError);
        return 'sent';
      } catch (e) { return String(e && e.message); }
    }, chars);
    expect(await send(64 * 1024 * 1024 - 64)).toBe('sent');
    expect(await send(64 * 1024 * 1024)).toMatch(/exceeded maximum allowed/i);
  });

  test('every picture arrives in the archive, and no wait for permission is shown', async ({ page, context, extensionId, serviceWorker }) => {
    test.slow(); // 60 MiB through base64 twice
    await galleryOnExtensionPage(page, context, extensionId, serviceWorker);
    await clickInGallery(page, '.selall-cb');
    await clickInGallery(page, '.dl-zip');
    await expect.poll(() => galleryState(page).then((s) => s.status), { timeout: 60000 })
      .toBe(`Done — ${PICS} saved`);
    const saved = await page.evaluate(() => globalThis.__obrSaved);
    expect(saved.name).toBe('images.zip');
    expect(saved.size).toBeGreaterThan(PICS * PIC_BYTES); // every picture's bytes, plus the headers
    expect(await page.evaluate(() => globalThis.__obrStatuses)).not.toContain('Waiting for permission…');
    expect(await serviceWorker.evaluate(() => self.__obrFetches)).toBe(PICS); // each picture fetched once
  });

  test('the worker cancels on the first byte over the picture limit and replies with failure', async ({ page, extensionId, serviceWorker }) => {
    await serviceWorker.evaluate(() => {
      chrome.permissions.contains = (_need, cb) => cb(true);
      const chunk = new Uint8Array(1024 * 1024);
      const state = self.__pictureRead = { pulls: 0, cancelled: false };
      // 36 MiB fills the 48 MiB base64 allowance. No Content-Length or queued read-ahead.
      self.fetch = async () => new Response(new ReadableStream({
        pull(controller) {
          if (++state.pulls <= 36) controller.enqueue(chunk);
          else if (state.pulls === 37) controller.enqueue(new Uint8Array(1));
          else controller.error(new Error('read past the limit'));
        },
        cancel() { state.cancelled = true; },
      }, { highWaterMark: 0 }));
    });
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
    const ask = (urls) => page.evaluate((urls) => new Promise((r) => chrome.runtime.sendMessage(
      { type: 'obr-fetch-bytes', urls, noPrompt: true },
      (resp) => { void chrome.runtime.lastError; r(resp === undefined ? null : resp); })), urls);
    const response = await ask(['https://img.example.test/huge.jpg']);
    expect(await serviceWorker.evaluate(() => self.__pictureRead)).toEqual({ pulls: 37, cancelled: true });
    expect(response).toEqual({ results: [{ url: 'https://img.example.test/huge.jpg', ok: false }] });
  });
});

/* The hand-rolled ZIP writer, read back by a real archive reader.
 *
 * `zip.js` writes the archive byte by byte — local headers, the central directory, the EOCD —
 * and until this test nothing ever read those bytes back as an archive. `packaging.spec.js`
 * does run `unzip`, but against `dist.zip`, which **archiver** builds; the download tests assert
 * a blob was produced and delivered, never that it opens. So the one piece of format-critical
 * code written by hand here had no oracle.
 *
 * EXTRACT AND LIST ARE DIFFERENT ORACLES, and the extract half alone is not enough. A STORE
 * entry extracts from its LOCAL header, so `unzip -t`/`-p`/`-x` are all clean on an archive
 * whose CENTRAL-directory sizes are wrong, and a test that only extracts passes on it.
 * `unzip -Z` lists FROM the central directory, so the same archive shows the wrong sizes there. Both halves are load-bearing and neither is
 * redundant: drop the listing and a wrong central directory ships; drop the extraction and a
 * wrong CRC or local header does. That split is also why one binary suffices — the difference is
 * which subcommand you ask, not which tool.
 *
 * Builds in the page, which is the environment the code ships into (its own TextEncoder and
 * DataView), then hands the bytes to a reader that had no part in writing them. */
test.describe('ZIP writer output is a real archive', () => {
  /* Entries chosen for what they can break, not for realism:
   *  - a binary payload carrying 0x00 and 0xFF, so a byte-count slip corrupts the CRC
   *  - a long name, so the per-entry name length feeds the local-header offsets several times
   *  - a zero-length entry, the classic off-by-one victim in the size and offset fields
   *
   * All names are ASCII because that is the only kind the caller can produce: filenameFromUrl
   * (gallery.js) runs every name through /[^\w.\-]+/g, and JS `\w` without the `u` flag is
   * ASCII, so a CJK filename arrives here as underscores. Do not "improve" this test with a
   * multi-byte name — zip.js declares `version made by` = MS-DOS/FAT, which makes Info-ZIP put
   * non-ASCII names through an OEM code-page translation and then refuse to match them, UTF-8
   * flag or not. */
  const ENTRIES = [
    { name: 'photo-001.png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10, 0x2a, 0x00, 0x01] },
    { name: 'a_long-image.name.with.dots-0123456789.jpg', bytes: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46] },
    { name: 'empty.bin', bytes: [] },
  ];

  /* One row per CENTRAL-DIRECTORY record, from zipinfo's long listing:
   *   -rw----  2.0 fat  <uncompressed> b- <compressed> stor 80-Jan-01 00:00 <name>
   * Ten whitespace-separated fields; the entry names here contain no spaces, so a plain split
   * is exact. Rows are kept only when the last field is a name we wrote, so the banner and the
   * summary line cannot be mistaken for entries — and if the format ever drifts this yields an
   * EMPTY list, which fails the name comparison loudly instead of passing on nothing. */
  const centralDirectory = (zipPath, names) =>
    execFileSync('unzip', ['-Zl', zipPath], { encoding: 'utf8' })
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((t) => t.length === 10 && names.includes(t[9]))
      .map((t) => ({ name: t[9], uncompressed: Number(t[3]), compressed: Number(t[5]), method: t[6] }));

  test('the archive opens, every CRC checks out, and each entry reads back byte for byte', async ({ page }) => {
    await gotoImages(page);
    await injectGallery(page); // settings.js + zip.js + gallery.js, as background.js injects them

    const b64 = await page.evaluate((entries) => {
      const files = entries.map((e) => ({ name: e.name, bytes: new Uint8Array(e.bytes) }));
      const out = globalThis.OBR._buildZip(files);
      let s = '';
      for (let i = 0; i < out.length; i++) s += String.fromCharCode(out[i]);
      return btoa(s);
    }, ENTRIES);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obr-zip-'));
    const zipPath = path.join(dir, 'images.zip');
    try {
      fs.writeFileSync(zipPath, Buffer.from(b64, 'base64'));

      // 1. EXTRACT. Does it open at all, do the CRCs match, are the local headers and the
      //    central directory's offsets into them consistent? `unzip -t` exits non-zero on any
      //    of those, which execFileSync turns into a throw — so "no output" is not an outcome
      //    that can pass here.
      expect(execFileSync('unzip', ['-t', zipPath], { encoding: 'utf8' })).toContain('No errors detected');
      for (const e of ENTRIES) {
        // `unzip -p` exits 11 on a name it cannot match (verified), so this is a name check too.
        expect(Array.from(execFileSync('unzip', ['-p', zipPath, e.name])), `payload of ${e.name}`)
          .toEqual(e.bytes);
      }

      // 2. LIST. The same archive as the CENTRAL DIRECTORY describes it — the half step 1
      //    cannot see, because a STORE entry is extracted from the local header and the
      //    central copy of its sizes is never consulted.
      const central = centralDirectory(zipPath, ENTRIES.map((e) => e.name));
      expect(central.map((r) => r.name)).toEqual(ENTRIES.map((e) => e.name)); // count, order, names
      for (let i = 0; i < ENTRIES.length; i++) {
        const want = ENTRIES[i], got = central[i];
        expect(got.uncompressed, `central uncompressed size of ${want.name}`).toBe(want.bytes.length);
        // STORE, so the two sizes are equal by definition — asserting both covers both fields.
        expect(got.compressed, `central compressed size of ${want.name}`).toBe(want.bytes.length);
        // A central directory claiming deflate over stored bytes extracts fine under Info-ZIP
        // (it reads the LOCAL method) and fails in every central-directory-first reader.
        expect(got.method, `central compression method of ${want.name}`).toBe('stor');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* Page scroll <-> grid position: an accidental quit and a reopen land on the same tiles, the way
 * the reader's page sync works. image-stream.html is 40 photos of differing heights, one per row
 * of the page; a photo's number is its place on the page. */
test.describe('page scroll and the grid follow each other', () => {
  test.beforeEach(async ({ page }) => {
    await gotoFixture(page, 'image-stream.html');
    await page.waitForFunction(() => document.images.length === 40 && Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await injectGallery(page);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false })); // no hydration sweep moving the page
  });
  // The tile nearest the grid's top edge: its photo, how far it is scrolled past, the scroll.
  const gridTop = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const s = r.querySelector('.scroll'), st = r.querySelector('.bar').offsetHeight; // up or away, the bar's lower edge
    const n = (src) => Array.from(document.images).findIndex((i) => i.src === src) + 1;
    let best = null;
    for (const t of r.querySelectorAll('.tile')) {
      const d = t.getBoundingClientRect().top - st;
      if (!best || Math.abs(d) < Math.abs(best.d)) best = { d: d, src: t.querySelector('img').src };
    }
    return { n: n(best.src), offset: Math.round(-best.d), scrollTop: s.scrollTop };
  });
  // How far photo n's tile sits below the grid's top edge.
  const tileBelowTop = (page, n) => page.evaluate((n) => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.querySelector('img').src === document.images[n - 1].src);
    return Math.round(t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight);
  }, n);
  // The first photo on the page's screen, and where its top sits.
  const pageTop = (page) => page.evaluate(() => {
    const i = Array.from(document.images).findIndex((x) => x.getBoundingClientRect().bottom > 0);
    return { n: i + 1, top: Math.round(document.images[i].getBoundingClientRect().top), scrollY: window.scrollY };
  });
  const scrollGridBy = (page, px) => page.evaluate((px) => {
    document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop += px;
  }, px);

  test('closing after scrolling the grid scrolls the page to the photo at its top', async ({ page }) => {
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(40);
    await scrollGridBy(page, await tileBelowTop(page, 18));
    const grid = await gridTop(page);
    expect(grid.n).toBe(18);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    const top = await pageTop(page);
    expect(top.n).toBe(18);
    expect(Math.abs(top.top)).toBeLessThan(2);
  });

  test('a reopen right after a close lands on the same tiles, offset and all', async ({ page }) => {
    await openGallery(page);
    await scrollGridBy(page, (await tileBelowTop(page, 22)) + 37); // mid-tile, not on an edge
    const left = await gridTop(page);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    const back = await gridTop(page);
    expect(back.n).toBe(left.n);
    expect(Math.abs(back.scrollTop - left.scrollTop)).toBeLessThan(2);
    // ...and again after a close that did not move the grid.
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect(Math.abs((await gridTop(page)).scrollTop - left.scrollTop)).toBeLessThan(2);
  });

  test('opening with the page scrolled to a photo starts the grid on it', async ({ page }) => {
    await page.evaluate(() => document.images[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    await openGallery(page);
    expect(Math.abs(await tileBelowTop(page, 20))).toBeLessThan(1);
  });

  test('a grid closed without moving puts the page back exactly; a page at its top opens the grid at its top', async ({ page }) => {
    await openGallery(page);
    expect((await galleryState(page)).scrollTop).toBe(0);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.evaluate(() => { document.images[29].scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy(0, 57); });
    const y = await page.evaluate(() => window.scrollY);
    await openGallery(page);
    expect((await galleryState(page)).scrollTop).toBeGreaterThan(0); // a positive landmark: it moved to the page's photo
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect(await page.evaluate(() => window.scrollY)).toBe(y);
  });

  test('closing from the big view scrolls the page to the photo it showed', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile >> nth=0');
    for (let i = 0; i < 26; i++) await page.keyboard.press('ArrowRight');
    expect((await galleryState(page)).lbCounter).toBe('27 / 40');
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect((await pageTop(page)).n).toBe(27);
  });

  for (const [shell, css] of [
    ['a hidden body', 'html, body { height: 100%; overflow: hidden; } main { height: 100vh; overflow-y: auto; }'],
    ['a fixed shell', 'main { position: fixed; inset: 0; overflow-y: auto; }'],
  ]) test('in an app shell (' + shell + ' around a scrolling box) a reopen follows the box, not the old spot', async ({ page }) => {
    await page.addStyleTag({ content: css });
    await openGallery(page);
    await scrollGridBy(page, await tileBelowTop(page, 18));
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect((await pageTop(page)).n).toBe(18); // the box followed; the window never scrolls here
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.evaluate(() => document.images[29].scrollIntoView({ block: 'start', behavior: 'instant' }));
    await openGallery(page);
    expect(Math.abs(await tileBelowTop(page, 30))).toBeLessThan(1);
  });

  test('scrolling within one tall tile still counts: the reopen keeps that offset', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOrderedCols: 1 })); // one tile per row
    await openGallery(page);
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
    // Part-way into the first tile, as a fraction of its height: a tile is never drawn wider than
    // its picture, so how tall it is follows the fixture's pixels, not the window.
    const firstTileH = await page.evaluate(() => document.getElementById('obr-gallery-host')
      .shadowRoot.querySelector('.tile').getBoundingClientRect().height);
    await scrollGridBy(page, Math.round(firstTileH * 0.4)); // still the first tile, scrolled part-way
    const left = (await galleryState(page)).scrollTop;
    expect((await gridTop(page)).n).toBe(1); // a positive landmark: the same tile is at the top
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect(Math.abs((await galleryState(page)).scrollTop - left)).toBeLessThan(2);
  });

  test('closing scrolls to the photo itself, not to a thumbnail strip reusing its URL', async ({ page }) => {
    await page.evaluate(() => {
      const strip = Object.assign(document.createElement('div'), { id: 'strip' });
      strip.style.cssText = 'display:flex;gap:4px;overflow-x:auto;padding:8px';
      for (const img of document.querySelectorAll('main img')) {
        const th = Object.assign(document.createElement('img'), { src: img.src, alt: 'thumb' });
        th.style.cssText = 'width:60px;height:auto;flex:0 0 auto';
        strip.appendChild(th);
      }
      document.body.prepend(strip);
    });
    const main18 = () => page.evaluate(() => Math.round(document.querySelectorAll('main img')[17].getBoundingClientRect().top));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(40); // a thumbnail is the same picture: one tile
    const src18 = await page.evaluate(() => document.querySelectorAll('main img')[17].src);
    await scrollGridBy(page, await page.evaluate((src) => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.querySelector('img').src === src);
      return t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight;
    }, src18));
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect(Math.abs(await main18())).toBeLessThan(2);
  });

  test('the grid lands on the page\'s photo even when its tiles have not decoded yet', async ({ page }) => {
    // Page images fetched in CORS mode: the tiles' plain fetches cannot reuse them, so at
    // placement no tile has a picture yet, only the box its known size reserves.
    await page.evaluate(() => {
      const main = document.querySelector('main');
      main.textContent = '';
      for (let i = 1; i <= 40; i++) {
        const fig = document.createElement('figure');
        const img = Object.assign(document.createElement('img'), { crossOrigin: 'anonymous', src: 'pic.png?n=' + i, alt: 'Photo ' + i });
        fig.append(img, Object.assign(document.createElement('figcaption'), { textContent: 'Photo ' + i }));
        main.appendChild(fig);
      }
    });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await page.evaluate(() => document.images[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    await page.evaluate(() => globalThis.OBR.openGallery());
    expect(Math.abs(await tileBelowTop(page, 20))).toBeLessThan(1);
  });

  // Lazy srcset photos: below the screen they stay unloaded, so each is collected as its largest
  // candidate; once loaded, its own URL is the candidate its sizes picked. The URL a tile was collected
  // with is its link; its <img> shows the size the page picks.
  const lazySrcsetPhotos = (page) => page.evaluate(() => {
    const main = document.querySelector('main');
    main.textContent = '';
    for (let i = 1; i <= 40; i++) {
      // A reserved box, as real markup has, so the lazy ones below the screen stay unloaded.
      const img = Object.assign(document.createElement('img'), { loading: 'lazy', alt: 'Photo ' + i, width: 600, height: 600 });
      img.sizes = '600px';
      img.srcset = ['300', '700', '2000'].map((w) => 'pic.png?n=' + i + '&w=' + w + ' ' + w + 'w').join(','); // no space: legal
      img.src = 'pic.png?n=' + i + '&w=700';
      const fig = Object.assign(document.createElement('figure'), { className: 'photo' });
      fig.append(img, Object.assign(document.createElement('figcaption'), { textContent: 'Photo ' + i }));
      main.appendChild(fig);
    }
  });
  const tileUrl = (page, n) => page.evaluate((n) => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    return Array.from(r.querySelectorAll('.tile')).map((t) => t.href).find((u) => u.includes('n=' + n + '&'));
  }, n);
  const loadLazyPhotos = async (page) => {
    await page.evaluate(() => { for (const i of document.images) i.loading = 'eager'; });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.currentSrc));
    expect(await page.evaluate(() => document.images[19].currentSrc)).not.toContain('w=2000');
  };

  test('closing finds the photo after it loaded a different srcset candidate than the tile was collected with', async ({ page }) => {
    // The one-column Ordered strip keeps the square photos' tiles from sharing a top edge.
    await lazySrcsetPhotos(page);
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryOrderedCols: 1 }));
    await openGallery(page); // the photos below the screen are still unloaded
    await page.evaluate(() => globalThis.OBR._gallerySetLayout(true));
    const tile20 = await tileUrl(page, 20);
    expect(tile20).toContain('w=2000');
    await loadLazyPhotos(page);
    await page.evaluate((src) => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const s = r.querySelector('.scroll');
      const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.href === src);
      s.scrollTop += t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight;
    }, tile20);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    expect(Math.abs(await page.evaluate(() => Math.round(document.images[19].getBoundingClientRect().top)))).toBeLessThan(2);
  });

  test('a photo that loads another srcset candidate after the open stays one tile, and its hide menu still finds it', async ({ page }) => {
    await lazySrcsetPhotos(page);
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
    await openGallery(page); // the photos below the screen are still unloaded
    expect((await galleryState(page)).tiles).toBe(40);
    const tile1 = await tileUrl(page, 1), tile20 = await tileUrl(page, 20);
    expect(tile20).toContain('w=2000');
    await loadLazyPhotos(page);
    await page.evaluate(() => globalThis.OBR._galleryRescan()); // merges what the page shows now
    expect((await galleryState(page)).tiles).toBe(40);
    // A loaded photo's tile names its container; so must the one collected before it loaded.
    expect(await page.evaluate((u) => globalThis.OBR._gallerySelectorFor(u), tile1)).toBe('.photo img');
    expect(await page.evaluate((u) => globalThis.OBR._gallerySelectorFor(u), tile20)).toBe('.photo img');
    // ...and hovering "Images in this spot" marks every tile that scope would hide.
    const idx = await page.evaluate((u) => +Array.from(document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile')).find((t) => t.href === u).dataset.idx, tile20);
    await page.locator('#obr-gallery-host >> .tile[data-idx="' + idx + '"]').hover();
    await page.locator('#obr-gallery-host >> .tile[data-idx="' + idx + '"] .tile-hide').click({ force: true });
    await page.locator('#obr-gallery-host >> .hide-menu .hm-opt').first().hover();
    await expect.poll(() => page.evaluate(() =>
      document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile.hide-preview').length)).toBe(40);
  });

  // Photo 20 as a lazy image below the screen, unloaded at open: `attrs` are its attributes.
  const lazyPhoto20 = (page, attrs) => page.evaluate((attrs) => {
    const img = Object.assign(document.createElement('img'), { alt: 'Photo 20', width: 600, height: 600 });
    for (const [k, v] of Object.entries(attrs)) img.setAttribute(k, v);
    document.images[19].replaceWith(img);
  }, attrs);
  const tileUrls = (page) => page.evaluate(() => Array.from(document.getElementById('obr-gallery-host').shadowRoot
    .querySelectorAll('.tile')).map((t) => t.href));

  test('hiding "this image" on a photo collected before it loaded hides the photo, and Unhide brings it back', async ({ page }) => {
    // Candidates that differ by path, as WordPress's do (photo.jpg, photo-1024x683.jpg): a hide
    // pattern ignores the query, so query variants would all be one image to it.
    await lazyPhoto20(page, { loading: 'lazy', sizes: '600px', srcset: 'pic.png 2000w, pic-700.png 700w' });
    await openGallery(page);
    const tile = (await tileUrls(page)).find((u) => /\/pic(-700)?\.png$/.test(u));
    expect(tile).toMatch(/\/pic\.png$/); // collected unloaded, as its largest candidate
    await page.evaluate(() => { document.images[19].loading = 'eager'; });
    await page.waitForFunction(() => document.images[19].complete && /pic-700\.png$/.test(document.images[19].currentSrc));
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false)); // re-collects: the photo under its loaded URL
    expect((await tileUrls(page)).filter((u) => /\/pic(-700)?\.png$/.test(u)).map((u) => u.replace(/^.*\//, ''))).toEqual(['pic-700.png']);
    await page.evaluate((u) => globalThis.OBR._galleryHide(globalThis.OBR.hidePatternsFor(u).image), tile);
    expect((await tileUrls(page)).filter((u) => /\/pic(-700)?\.png$/.test(u))).toEqual([]);
    expect((await galleryState(page)).tiles).toBe(39);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(true));
    expect(await page.evaluate(() => Array.from(document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile.tile-is-hidden img')).map((i) => i.src.replace(/^.*\//, '')))).toEqual(['pic-700.png']); // peeking: back, tagged
    await page.locator('#obr-gallery-host >> .tile.tile-is-hidden .tile-unhide').click();
    await expect.poll(() => page.evaluate(() => globalThis.OBR._galleryHiddenPatterns())).toEqual([]);
    await page.evaluate(() => globalThis.OBR._galleryRevealHidden(false));
    expect((await galleryState(page)).tiles).toBe(40);
  });

  test('photos sharing a lazy loader\'s placeholder each get a tile once they load', async ({ page }) => {
    // A srcset swapped in on load, beside a src that is one placeholder file for every photo.
    await page.evaluate(() => {
      for (const [i, img] of Array.from(document.images).entries()) {
        img.removeAttribute('src');
        img.setAttribute('data-srcset', ['300', '700'].map((w) => 'pic.png?n=' + (i + 1) + '&w=' + w + ' ' + w + 'w').join(', '));
        img.sizes = '600px';
        img.src = 'pic.png?placeholder';
      }
    });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBe(1); // a positive landmark: one placeholder tile
    await page.evaluate(() => { for (const i of document.images) i.srcset = i.getAttribute('data-srcset'); });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && /n=/.test(i.currentSrc)));
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(41);
  });

  test('a photo that loads a larger variant than its lazy attribute shows that variant in the big view', async ({ page }) => {
    // lazysizes' markup: the real URLs wait in data-src / data-srcset, and nothing loads until it
    // copies them over.
    await lazyPhoto20(page, { 'data-src': 'tall.png?w=600', 'data-srcset': 'tall.png?w=300 300w, tall.png?w=600 600w, pic.png?w=900 900w', sizes: '900px' });
    await openGallery(page);
    const tile = (await tileUrls(page)).find((u) => /\/(pic|tall)\.png/.test(u));
    expect(tile).toMatch(/tall\.png\?w=600$/); // collected as its data-src
    await page.evaluate(() => {
      const img = document.images[19];
      img.srcset = img.getAttribute('data-srcset'); img.src = img.getAttribute('data-src');
    });
    await page.waitForFunction(() => document.images[19].complete && /pic\.png\?w=900$/.test(document.images[19].currentSrc));
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(40);
    const idx = await page.evaluate((u) => +Array.from(document.getElementById('obr-gallery-host').shadowRoot
      .querySelectorAll('.tile')).find((t) => t.href === u).dataset.idx, tile);
    await clickInGallery(page, '.tile[data-idx="' + idx + '"]');
    expect(await page.evaluate(() => document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-img').src)).toMatch(/pic\.png\?w=900$/);
  });

  test('a sticky header picture does not hold the grid at its top', async ({ page }) => {
    await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 240, height: 100 });
      c.getContext('2d').fillRect(0, 0, 240, 100);
      const bar = document.createElement('header');
      bar.style.cssText = 'position: sticky; top: 0; background: #fff; z-index: 1';
      bar.appendChild(Object.assign(document.createElement('img'), { src: c.toDataURL('image/png'), width: 240, height: 100, alt: 'Masthead' }));
      document.body.prepend(bar);
    });
    await page.evaluate(() => document.querySelectorAll('main img')[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    await openGallery(page);
    const below = await page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      const src = document.querySelectorAll('main img')[19].src;
      const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.querySelector('img').src === src);
      return Math.round(t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight);
    });
    expect(Math.abs(below)).toBeLessThan(1);
  });

  test('"Load all" from a grid opened mid-feed still loads the feed above the open point', async ({ page }) => {
    // A feed that mounts each picture only while it is near the screen, and unmounts it after.
    await page.evaluate(() => {
      const main = document.querySelector('main');
      main.textContent = '';
      const c = Object.assign(document.createElement('canvas'), { width: 200, height: 300 });
      // A wide margin: under software rendering (CI) a page mounting pictures from its observer
      // draws a frame or two a second, the observer runs once a frame, and a picture must stay
      // mounted across the sweep steps that pass it.
      const io = new IntersectionObserver((es) => {
        for (const e of es) {
          const slot = e.target;
          if (e.isIntersecting && !slot.firstChild) {
            const x = c.getContext('2d'); x.fillStyle = 'hsl(' + slot.dataset.i * 37 + ',50%,50%)'; x.fillRect(0, 0, 200, 300);
            slot.appendChild(Object.assign(document.createElement('img'), { src: c.toDataURL('image/png'), width: 200, height: 300 }));
          } else if (!e.isIntersecting && slot.firstChild) slot.firstChild.remove();
        }
      }, { rootMargin: '2000px 0px' });
      for (let i = 1; i <= 40; i++) {
        const slot = document.createElement('div'); slot.dataset.i = i; slot.style.height = '320px';
        main.appendChild(slot); io.observe(slot);
      }
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo(0, 320 * 25));
    await page.waitForTimeout(400);
    await openGallery(page);
    expect((await galleryState(page)).tiles).toBeLessThan(40); // a positive landmark: only what is mounted near the screen
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    expect((await galleryState(page)).tiles).toBe(40);
  });

  test('a grid opened mid-page loads more of the page from where it stands, not from its top', async ({ page }) => {
    await page.evaluate(() => document.images[29].scrollIntoView({ block: 'start', behavior: 'instant' }));
    const y = await page.evaluate(() => window.scrollY);
    await openGallery(page);
    await page.evaluate(() => {
      window.__sweepYs = [];
      window.addEventListener('scroll', () => window.__sweepYs.push(window.scrollY));
    });
    await page.evaluate(() => globalThis.OBR._galleryLoadMore());
    const ys = await page.evaluate(() => window.__sweepYs);
    expect(ys.length).toBeGreaterThan(0); // a positive landmark: the sweep ran
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(y);
  });

  // Open, and read each tile on the grid's screen straight away: which photo, whether the page had
  // it on screen or scrolled past it (photos in main; a strip above reuses their URLs), and
  // whether the open cue is dimming it.
  const openWithCue = (page) => page.evaluate(async () => {
    const photos = Array.from(document.querySelectorAll('main img')), at = (f) => new Set(photos.filter((i) => f(i.getBoundingClientRect())).map((i) => i.src));
    const seen = at((r) => r.bottom > 0 && r.top < innerHeight), past = at((r) => r.bottom <= 0);
    await globalThis.OBR.openGallery();
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const sr = { top: r.querySelector('.bar').offsetHeight, bottom: innerHeight };
    const cue = (t) => t.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
    return Array.from(r.querySelectorAll('.tile')).filter((t) => {
      const b = t.getBoundingClientRect();
      return b.bottom > sr.top && b.top < sr.bottom;
    }).map((t) => {
      const src = t.querySelector('img').src;
      return {
        n: photos.findIndex((i) => i.src === src) + 1, seen: seen.has(src), past: past.has(src),
        dim: cue(t).length > 0, opacity: +getComputedStyle(t).opacity,
        frames: cue(t).length ? cue(t)[0].effect.getKeyframes().map((k) => +k.opacity) : [],
      };
    });
  });

  test('opening on the page\'s photo dims the photos the page scrolled past, then fades them back', async ({ page }) => {
    await page.evaluate(() => document.images[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    const tiles = await openWithCue(page);
    // Positive landmarks: the grid's screen holds photos from before, at and after the page's screen.
    expect(tiles.some((t) => t.past)).toBe(true);
    expect(tiles.some((t) => !t.past && !t.seen)).toBe(true);
    expect(tiles.find((t) => t.n === 20)).toMatchObject({ seen: true, dim: false });
    expect(tiles.map((t) => [t.n, t.dim])).toEqual(tiles.map((t) => [t.n, t.past]));
    for (const t of tiles.filter((x) => x.dim)) expect(t.opacity).toBeLessThan(0.5);
    await expect.poll(() => openWithCueState(page), { timeout: 5000 }).toEqual({ dimmed: 0, minOpacity: 1 });
  });

  test('a thumbnail strip above, reusing every photo\'s URL, does not gray the photos still ahead', async ({ page }) => {
    await page.evaluate(() => {
      const strip = document.createElement('div');
      strip.style.cssText = 'display:flex;gap:4px;overflow-x:auto;padding:8px';
      for (const img of document.querySelectorAll('main img')) {
        const th = Object.assign(document.createElement('img'), { src: img.src, alt: 'thumb' });
        th.style.cssText = 'width:60px;height:auto;flex:0 0 auto';
        strip.appendChild(th);
      }
      document.body.prepend(strip);
    });
    await page.evaluate(() => document.querySelectorAll('main img')[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    const tiles = await openWithCue(page);
    expect(tiles.some((t) => t.past)).toBe(true); // a positive landmark: the cue has something to gray
    expect(tiles.map((t) => [t.n, t.dim])).toEqual(tiles.map((t) => [t.n, t.past]));
  });
  const openWithCueState = (page) => page.evaluate(() => {
    const ts = Array.from(document.getElementById('obr-gallery-host').shadowRoot.querySelectorAll('.tile'));
    return {
      dimmed: ts.filter((t) => t.getAnimations().some((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))).length,
      minOpacity: Math.min(...ts.map((t) => +getComputedStyle(t).opacity)),
    };
  });

  test('no cue when the page shows its first photo, or on an exact reopen after a close synced the page', async ({ page }) => {
    let tiles = await openWithCue(page);
    expect(tiles.find((t) => t.n === 1)).toMatchObject({ seen: true }); // the page is at its top
    expect(tiles.filter((t) => t.dim)).toEqual([]);
    await page.evaluate(() => globalThis.OBR.closeGallery());

    await page.evaluate(() => document.images[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    tiles = await openWithCue(page);
    expect(tiles.some((t) => t.dim)).toBe(true); // a positive landmark: this open cues
    await scrollGridBy(page, await tileBelowTop(page, 24)); // the grid moves, so the close syncs the page
    await page.evaluate(() => globalThis.OBR.closeGallery());
    tiles = await openWithCue(page);
    expect((await page.evaluate(() => globalThis.OBR._diagGallery().openAt))).toMatch(/^back:/);
    expect(tiles.filter((t) => t.dim)).toEqual([]);
  });

  test('reduced motion holds the cue\'s dim and drops it, with no fade', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => document.images[19].scrollIntoView({ block: 'start', behavior: 'instant' }));
    const dimmed = (await openWithCue(page)).filter((t) => t.dim);
    expect(dimmed.length).toBeGreaterThan(0);
    for (const t of dimmed) expect(t.frames).toEqual([0.34, 0.34]);
  });
});

test('switching from the grid to the reader keeps the place', async ({ page }) => {
  await gotoFixture(page, 'long-article.html');
  // A tall picture of its own height after every second paragraph, so the grid and the page
  // both scroll, and no two tiles share a top edge.
  await page.evaluate(() => {
    const parts = [...document.querySelectorAll('article p')];
    for (let k = 1; k <= 29; k++) {
      const h = 300 + (k * 53) % 240;
      const c = Object.assign(document.createElement('canvas'), { width: 200, height: h });
      const x = c.getContext('2d'); x.fillStyle = 'hsl(' + k * 31 + ', 50%, 50%)'; x.fillRect(0, 0, 200, h);
      const fig = document.createElement('figure');
      fig.appendChild(Object.assign(document.createElement('img'), { src: c.toDataURL('image/png'), width: 200, height: h, alt: 'Plate ' + k }));
      parts[k * 2 - 1].after(fig);
    }
  });
  await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0));
  await injectAll(page);
  await page.evaluate(() => globalThis.OBR.saveSettings({ galleryAutoLoad: false }));
  await openGallery(page);
  // Grid on plate 16, which follows Part 32 on the page.
  await page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const s = r.querySelector('.scroll');
    const src = document.querySelectorAll('article img')[15].src;
    const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.querySelector('img').src === src);
    s.scrollTop += t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight;
  });
  expect(await page.evaluate(() => { // a positive landmark: the grid really is on plate 16
    const r = document.getElementById('obr-gallery-host').shadowRoot;
    const src = document.querySelectorAll('article img')[15].src;
    const t = Array.from(r.querySelectorAll('.tile')).find((x) => x.querySelector('img').src === src);
    return Math.round(Math.abs(t.getBoundingClientRect().top - r.querySelector('.bar').offsetHeight));
  })).toBeLessThan(1);
  await page.evaluate(() => globalThis.OBR.open()); // the reader takes over from the grid
  await expect.poll(() => page.evaluate(() => {
    const root = document.getElementById('obr-host') && document.getElementById('obr-host').shadowRoot;
    const vp = root && root.querySelector('.obr-viewport');
    if (!vp) return [];
    const v = vp.getBoundingClientRect();
    return [...root.querySelectorAll('.obr-content p')].filter((p) => {
      const rg = document.createRange(); rg.selectNodeContents(p);
      return [...rg.getClientRects()].some((r) => r.width > 0 && r.left >= v.left - 2 && r.right <= v.right + 2);
    }).map((p) => Number((p.textContent.match(/^Part (\d+) of/) || [])[1])).filter(Boolean);
  })).toContain(33);
});

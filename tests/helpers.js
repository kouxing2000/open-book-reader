/* Shared helpers for the reader feature tests. */

import path from 'path';
import { fileURLToPath } from 'url';
import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTENT = path.resolve(__dirname, '..', 'src', 'content');

// The default-locale message catalog, injected into the page so OBR.t (chrome.i18n)
// resolves to real English text in the test's MAIN world — which, unlike a real
// content-script world, has no chrome.i18n. Same reason the storage shim exists.
export const EN_MESSAGES = JSON.parse(
  readFileSync(path.resolve(__dirname, '..', '_locales', 'en', 'messages.json'), 'utf8')
);

// Exported because the double-injection test re-injects this ONE engine file into a live
// page — the case background.js's `_engineLoaded` probe exists to prevent.
export const READER_JS = path.join(CONTENT, 'reader.js');
const GALLERY_JS = path.join(CONTENT, 'gallery.js');

export const CONTENT_FILES = [
  path.join(CONTENT, 'settings.js'),
  path.join(CONTENT, 'readability.js'),
  path.join(CONTENT, 'reader.style.js'),
  path.join(CONTENT, 'qrcode.js'),   // vendored QR encoder (print branding); loads before reader.js
  path.join(CONTENT, 'turndown.js'), // vendored HTML-to-Markdown converter (⤓ Markdown export)
  READER_JS,
  path.join(CONTENT, 'zip.js'),    // the EPUB is a ZIP
  path.join(CONTENT, 'epub.js'),   // the ⤓ EPUB export
  path.join(CONTENT, 'notice.js'), // OBR._notice — the page-level banner reader.js falls back to
];

// Image-gallery mode needs settings + zip (for ZIP downloads) + gallery.
export const GALLERY_FILES = [
  path.join(CONTENT, 'settings.js'),
  path.join(CONTENT, 'zip.js'),
  GALLERY_JS,
];

// All modes together (for cross-mode switching tests).
export const ALL_FILES = [...CONTENT_FILES, GALLERY_JS];

// The auto-open sentinel loads with ONLY settings.js beside it (mirrors the SW's
// registered-script list and the enable-time injection).
export const SENTINEL_FILES = [
  path.join(CONTENT, 'settings.js'),
  path.join(CONTENT, 'sentinel.js'),
];

/**
 * A minimal chrome.storage.sync shim backed by localStorage, injected into the
 * page before the reader scripts run. The reader normally runs in a content-script
 * world where chrome.storage exists; this test harness injects it into the page's
 * main world (because headless Playwright can't grant activeTab via a real toolbar
 * gesture), so we provide storage here. localStorage backing makes settings survive
 * a page reload, which lets us test persistence end-to-end.
 */
export function storageShim() {
  const listeners = [];
  // One localStorage-backed area (own backing key + change-event area name).
  const makeArea = (backingKey, areaName) => {
    const read = () => JSON.parse(localStorage.getItem(backingKey) || '{}');
    const write = (all) => localStorage.setItem(backingKey, JSON.stringify(all));
    return {
      get(keys, cb) {
        const all = read();
        const list = keys == null ? Object.keys(all) : Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of list) if (k in all) out[k] = all[k];
        cb(out);
      },
      set(items, cb) {
        const before = read();
        write({ ...before, ...items });
        const changes = {};
        for (const k of Object.keys(items)) changes[k] = { oldValue: before[k], newValue: items[k] };
        listeners.forEach((fn) => fn(changes, areaName));
        if (cb) cb();
      },
    };
  };
  globalThis.chrome = globalThis.chrome || {};
  globalThis.chrome.storage = {
    sync: makeArea('__obr_test_store', 'sync'),
    local: makeArea('__obr_test_store_local', 'local'), // reading positions live here
    onChanged: { addListener: (fn) => listeners.push(fn) },
  };
}

/**
 * chrome.i18n shim for the page's main world (no chrome.i18n there). Resolves keys
 * from the passed default-locale catalog and replicates getMessage's placeholder
 * substitution ($NAME$ -> subs[n], per the entry's placeholders block), so OBR.t
 * returns the real localized text the assertions expect instead of throwing.
 */
export function i18nShim(messages) {
  globalThis.chrome = globalThis.chrome || {};
  globalThis.chrome.i18n = {
    getUILanguage: () => 'en',
    getMessage(key, subs) {
      if (key === '@@ui_locale') return 'en';
      const entry = messages[key];
      if (!entry) return '';
      let msg = entry.message;
      const args = subs == null ? [] : Array.isArray(subs) ? subs : [subs];
      for (const [name, def] of Object.entries(entry.placeholders || {})) {
        const idx = parseInt(String(def.content).replace(/^\$/, ''), 10) - 1;
        msg = msg.replace(new RegExp('\\$' + name + '\\$', 'gi'), args[idx] != null ? String(args[idx]) : '');
      }
      return msg;
    },
  };
}

/** Navigate to the fixture article with the storage shim installed. */
export async function gotoArticle(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/article.html');
}

/** Load the responsive-image article (a <picture> lead figure whose real image lives in
 *  <source srcset> behind a grey placeholder, plus a genuinely-empty placeholder figure). */
export async function gotoPictureArticle(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/picture-article.html');
}

/** Load the "wrong content" fixture: a genuine short article (#real-article, REAL-MARKER)
 *  plus a much larger decoy block (#decoy, DECOY-MARKER) that whole-page extraction latches
 *  onto. Used to exercise the selection / element-picker / saved-pick override paths. */
export async function gotoWrongContent(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/wrong-content.html');
}

/** Load the "thin extraction" fixture: a short real article plus a big comment thread that
 *  Readability strips (#comments) — so the whole-page parse keeps far less than half the page's
 *  prose and reads as "suspect", firing the Wrong content? banner. */
export async function gotoThinPage(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/thin-page.html');
}

/** Load the tall-figures fixture: prose interleaved with 420x880 portrait figures, each taller
 *  than the space left in its column, so break-inside: avoid bumps it and strands a blank tail.
 *  Drives reader.js's fitTallFigures() shrink-to-slack pass. */
export async function gotoTallFigures(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/tall-figures.html');
}

/** Load the illustrated-article fixture (real prose + 12 figures) and wait for the
 *  figures to decode, so OBR._imageCount and OBR._articleWordCount both see real data. */
export async function gotoIllustratedArticle(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.goto('/illustrated-article.html');
  await page.waitForFunction(
    () => document.images.length >= 12 && Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0)
  );
}

/** Inject the content scripts (mirrors background.js FILES order). */
export async function injectReader(page) {
  for (const file of CONTENT_FILES) {
    await page.addScriptTag({ path: file });
  }
}

/** Open the reader and wait until pagination has been computed. open() resolves once its
 *  init is done, but the first layout runs in a requestAnimationFrame after it — and on a
 *  REOPEN the indicator still holds the previous session's text, so polling it alone returns
 *  before this session has laid out. */
export async function openReader(page) {
  await page.evaluate(() => globalThis.OBR.open());
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await expect.poll(() => readState(page).then((s) => s.indicator)).toContain('pages');
}

export const pageOverflow = (page) => page.evaluate(() => {
  const style = document.documentElement.style;
  return {
    scroll: [window.scrollX, window.scrollY],
    computed: getComputedStyle(document.documentElement).overflow,
    overflow: ['overflow-x', 'overflow-y'].map((axis) => [style.getPropertyValue(axis), style.getPropertyPriority(axis)]),
  };
});

export async function preparePageOverflow(page) {
  await page.evaluate(() => {
    document.body.style.minWidth = 'calc(100vw + 600px)';
    document.body.style.minHeight = 'calc(100vh + 400px)';
    const style = document.documentElement.style;
    style.setProperty('overflow-x', 'scroll', 'important');
    style.setProperty('overflow-y', 'auto');
    window.scrollTo({ left: 260, top: 80, behavior: 'instant' });
  });
  const original = { scroll: [260, 80], computed: 'scroll auto', overflow: [['scroll', 'important'], ['auto', '']] };
  expect(await pageOverflow(page)).toEqual(original);
  return original;
}

/** Open the reader on the fixture article loaded as an EXTENSION page, with the engine injected
 *  from the extension's own files, so it runs on the real chrome.storage and chrome.i18n the
 *  Options page uses — an http fixture has only the per-page shims, which no other tab sees.
 *  The unpacked extension is the repo root, so the fixture is reachable at its repo path. */
export async function openReaderInExtension(page, extensionId, fixture = 'article.html') {
  const base = `chrome-extension://${extensionId}/`;
  const root = path.resolve(__dirname, '..');
  await page.goto(base + 'tests/fixtures/' + fixture);
  for (const file of CONTENT_FILES) {
    await page.addScriptTag({ url: base + path.relative(root, file).split(path.sep).join('/') });
  }
  await openReader(page);
}

/** Read the reader's observable state out of the open shadow DOM. */
export function readState(page) {
  return page.evaluate(() => {
    const host = document.getElementById('obr-host');
    if (!host) return { present: false };
    const root = host.shadowRoot;
    const pages = root.querySelector('.obr-pages');
    const overlay = root.querySelector('.obr-overlay');
    const indicator = root.querySelector('.obr-indicator')?.textContent || '';
    const m = indicator.match(/\/\s*(\d+)\s*pages/);
    const transform = pages?.style.transform || '';
    const tx = (transform.match(/-?\d+(\.\d+)?/) || [0])[0];
    return {
      present: true,
      hostDisplay: getComputedStyle(host).display,
      theme: ['paper', 'light', 'dark'].find((t) => overlay?.classList.contains(t)) || '',
      title: root.querySelector('.obr-doc-title')?.textContent || '',
      imagesBadge: root.querySelector('.obr-seg-badge')?.textContent || '',
      contentText: root.querySelector('.obr-content')?.textContent || '',
      indicator,
      totalColumns: m ? Number(m[1]) : 0,
      fontSize: parseFloat(pages?.style.fontSize || '0'),
      translateX: Number(tx),
      meta: root.querySelector('.obr-doc-meta')?.textContent || '',
      progressWidth: root.querySelector('.obr-progress-fill')?.style.width || '',
    };
  });
}

/** Click a control/zone inside the reader's shadow DOM (Playwright pierces open roots). */
export async function clickInReader(page, selector) {
  await page.locator(`#obr-host >> ${selector}`).click();
}

/** The reader's status pill: whether it is up, its label, and the actions its menu offers. */
export async function readStatus(page) {
  return page.evaluate(() => {
    const el = document.getElementById('obr-host').shadowRoot.querySelector('.obr-status');
    return {
      shown: !el.hidden,
      label: el.querySelector('.obr-status-label').textContent,
      acts: Array.from(el.querySelectorAll('.obr-status-menu [data-pick]')).map((b) => b.dataset.pick),
    };
  });
}

/** Run one action from the status pill the way a user does: open its menu, click the item. */
export async function clickStatusAction(page, act) {
  await clickInReader(page, '.obr-status-pill');
  await clickInReader(page, `.obr-status-menu [data-pick="${act}"]`);
}

/** Hold the reader's toolbar up the way a user does before reaching for it: the desktop bar hides
 *  after a short idle (CHROME_HIDE_MS), and a slow machine can spend that long between opening
 *  the reader and the click, or let the hide fire mid-click, leaving the button off-screen.
 *  Moving to the top edge shows the bar; a pointer moved onto the bar
 *  keeps it up (overControls). The move waits for the bar to finish sliding in: a pointer that
 *  arrives while the bar is still above it never enters it, and the bar hides again on schedule. */
export async function holdReaderChrome(page) {
  const hidden = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot
    .querySelector('.obr-overlay').classList.contains('obr-chrome-hidden'));
  const barTop = () => page.evaluate(() => document.getElementById('obr-host').shadowRoot
    .querySelector('.obr-topbar').getBoundingClientRect().top);
  const { width } = page.viewportSize();
  await page.mouse.move(Math.round(width / 2), 2);
  await page.mouse.move(Math.round(width / 2) + 1, 2);
  await expect.poll(hidden).toBe(false);
  await expect.poll(barTop).toBeGreaterThanOrEqual(0);
  await page.mouse.move(Math.round(width / 2), 20);
}

/** Run a reader toolbar action wherever the width-aware toolbar put it: inline in the bar, in
 *  the Aa popover (font / theme / columns, `val` picks a segment), or in the ⋯ menu — opening
 *  the popover first when it is closed. */
export async function clickReaderAction(page, act, val) {
  await holdReaderChrome(page);
  const sel = `[data-act="${act}"]` + (val != null ? `[data-val="${val}"]` : '');
  const home = await page.evaluate((s) => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const inline = sr.querySelector('.obr-controls ' + s);
    if (inline && !inline.hidden) return { pop: null };
    const item = [...sr.querySelectorAll('.obr-pop ' + s)].find((el) => !el.hidden);
    const pop = item && item.closest('.obr-pop');
    return { pop: pop ? pop.dataset.for : 'missing', open: !!pop && !pop.hidden };
  }, sel);
  if (home.pop === 'missing') throw new Error(`no reachable toolbar control for ${sel}`);
  if (home.pop && !home.open) await clickInReader(page, `[data-pop="${home.pop}"]`);
  await page.locator(`#obr-host >> ${home.pop ? `.obr-pop[data-for="${home.pop}"] ` : '.obr-controls '}${sel}`).click();
}

/** Click inside the gallery's shadow DOM. */
export async function clickInGallery(page, selector) {
  await page.locator(`#obr-gallery-host >> ${selector}`).click();
}

/* ----------------------------------------------------------------- gallery */

/**
 * Stub the background service worker the gallery talks to for downloads. The
 * main-world test harness has no extension SW, so we record outgoing messages on
 * window.__obrMsgs and answer obr-fetch-bytes with dummy bytes so the ZIP path runs.
 */
export function downloadShim() {
  window.__obrMsgs = [];
  // Two switches that let a test drive the permission-retry path (settings.js
  // retryUntilAnswered) without a real worker:
  //   __obrDeadChannel  — answer with undefined, the way a channel closed by a worker that
  //                       idled out mid-prompt does. Flip it back off to "restart" the worker.
  //   __obrPendingSends — answer the next N sends {pending:true}, which is what a live worker
  //                       says while the prompt is still on screen.
  //   __obrFetchDies    — answer every request that carries pictures with undefined, while the
  //                       permission ask itself is answered: the permission is held and the
  //                       failure is something else.
  window.__obrDeadChannel = false;
  window.__obrPendingSends = 0;
  window.__obrFetchDies = false;
  globalThis.chrome = globalThis.chrome || {};
  globalThis.chrome.runtime = {
    lastError: null,
    sendMessage(msg, cb) {
      window.__obrMsgs.push(msg);
      const fetchDies = window.__obrFetchDies && msg && msg.type === 'obr-fetch-bytes' && !msg.askOnly;
      if (window.__obrDeadChannel || fetchDies) { if (cb) setTimeout(() => cb(undefined), 0); return; }
      let resp = { ok: true };
      if (window.__obrPendingSends > 0) {
        window.__obrPendingSends--;
        resp = { pending: true };
      } else if (msg && msg.type === 'obr-fetch-bytes') {
        resp = msg.askOnly ? { ok: true } // the permission ask fetches nothing
          : { results: (msg.urls || []).map((url) => ({ url, ok: true, b64: 'iVBORw0KGgo=' })) };
      }
      if (cb) setTimeout(() => cb(resp), 0);
    },
  };
}

/** Load the image-heavy fixture and wait for its <img>s to decode (natural size set). */
export async function gotoImages(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.addInitScript(downloadShim);
  await page.goto('/images.html');
  await page.waitForFunction(
    () => document.images.length >= 7 && Array.from(document.images).every((i) => i.complete && i.naturalWidth > 0)
  );
}

/** Load the lazy / infinite-scroll fixture (3 normal + 1 placeholder-lazy image;
 *  2 more appear only once the page is scrolled). Waits for the initial images. */
export async function gotoLazyImages(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.addInitScript(downloadShim);
  await page.goto('/lazy-images.html');
  await page.waitForFunction(() => document.images.length >= 4 && Array.from(document.images).every((i) => i.complete));
}

/** Load the "grows on scroll but never mounts a new image" fixture (4 initial tiles;
 *  every downward scroll appends an image-less spacer and bumps window.__grows). Used to
 *  pin the progressive-hydration / auto-scroll stop behaviour on infinite-scroll pages. */
export async function gotoGrowNoImages(page) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.addInitScript(downloadShim);
  await page.goto('/grow-no-images.html');
  await page.waitForFunction(() => document.images.length >= 4 && Array.from(document.images).every((i) => i.complete));
}

/** Messages the gallery sent to the (stubbed) service worker. */
export function sentMessages(page) {
  return page.evaluate(() => window.__obrMsgs || []);
}

export async function injectGallery(page) {
  for (const file of GALLERY_FILES) await page.addScriptTag({ path: file });
}

/* ----------------------------------------------------------------- auto-open */

/** Navigate to any fixture with the storage + i18n + message-capture shims installed
 *  (the generic sibling of gotoArticle/gotoImages, for the auto-open fixtures). */
export async function gotoFixture(page, file) {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.addInitScript(downloadShim); // captures chrome.runtime.sendMessage on __obrMsgs
  await page.goto('/' + file.replace(/^\/+/, ''));
}

/** Seed the shimmed chrome.storage.sync obr_settings (e.g. siteRules with auto flags). */
export function seedSettings(page, settings) {
  return page.evaluate(
    (s) => new Promise((res) => chrome.storage.sync.set({ obr_settings: s }, res)),
    settings
  );
}

/** Inject settings.js + sentinel.js the way the SW registers them, with FAST probe
 *  delays (the production 0/1s/2.5s/5s schedule would make every negative test crawl). */
export async function injectSentinel(page, { delays = [0, 60, 140, 240] } = {}) {
  await page.evaluate((d) => { (globalThis.OBR = globalThis.OBR || {})._sentinelDelays = d; }, delays);
  for (const file of SENTINEL_FILES) await page.addScriptTag({ path: file });
}

/** Poll the sentinel's test hook until the schedule of arm #minArm (or later) has
 *  concluded, then return a snapshot of its observable state. `minArm` matters for
 *  SPA re-arm tests: polling bare `done` right after triggering a re-arm could catch
 *  the PREVIOUS arm's done flag before arm() resets it. */
export async function waitSentinelDone(page, minArm = 1) {
  await expect
    .poll(() => page.evaluate((min) => {
      const s = globalThis.OBR && globalThis.OBR._sentinelState;
      return !!(s && s.done && s.armCount >= min);
    }, minArm), { timeout: 8000 })
    .toBe(true);
  return page.evaluate(() => Object.assign({}, globalThis.OBR._sentinelState));
}

export async function injectAll(page) {
  for (const file of ALL_FILES) await page.addScriptTag({ path: file });
}

export async function openGallery(page) {
  await page.evaluate(() => globalThis.OBR.openGallery());
  await expect.poll(() => galleryState(page).then((s) => s.tiles)).toBeGreaterThan(0);
}

/** Read the gallery's observable state out of its shadow DOM. */
export function galleryState(page) {
  return page.evaluate(() => {
    const host = document.getElementById('obr-gallery-host');
    if (!host) return { present: false, tiles: 0 };
    const r = host.shadowRoot;
    const lb = r.querySelector('.lb');
    const strip = r.querySelector('.lb-strip');
    const controls = r.querySelector('.lb-slideshow');
    const activeThumb = strip && strip.querySelector('.lb-thumb.is-active');
    return {
      present: true,
      hostDisplay: getComputedStyle(host).display,
      tiles: r.querySelectorAll('.tile').length,
      lbOpen: lb?.classList.contains('open') || false,
      lbCounter: r.querySelector('.lb-counter')?.textContent || '',
      filmstrip: strip ? strip.querySelectorAll('.lb-thumb').length : 0,
      filmstripActive: activeThumb ? +activeThumb.dataset.idx : -1,
      filmstripHidden: strip ? strip.classList.contains('is-hidden') : true,
      controlsHidden: controls ? controls.classList.contains('is-hidden') : true,
      cols: r.querySelectorAll('.col').length,
      selCount: r.querySelector('.selcount')?.textContent || '',
      status: r.querySelector('.status')?.textContent || '',
      dlSelDisabled: r.querySelector('.dl-sel') ? r.querySelector('.dl-sel').disabled : true,
      scrollTop: r.querySelector('.scroll')?.scrollTop || 0,
      autoOn: r.querySelector('.autoscroll')?.classList.contains('on') || false,
      autoSpeed: r.querySelector('.autospeed-in')?.value || '',
    };
  });
}

/** A picture in the reader by its alt text (a cut one by its strips' label): its on-screen box, and whether the spread the
 *  reader is turning to holds it. `onSpread` is read from the picture's offset in the flow
 *  against the target transform, so it is right even while a turn is still animating;
 *  `onScreen` is whether the box is inside the visible page NOW, which only a landed turn gives. */
export function readerPicture(page, alt) {
  return page.evaluate((alt) => {
    const root = document.getElementById('obr-host').shadowRoot;
    // A cut picture is its strips; its box is the first strip.
    const at = root.querySelector(`.obr-content img[alt="${alt}"]`)
      || root.querySelector(`.obr-content .obr-strips[aria-label="${alt}"]`);
    if (!at) return null;
    const cut = at.classList.contains('obr-strips');
    const pages = root.querySelector('.obr-pages');
    const view = root.querySelector('.obr-viewport').getBoundingClientRect();
    const viewW = view.width;
    const r = (cut ? at.firstElementChild : at).getBoundingClientRect(), p = pages.getBoundingClientRect();
    const tx = -Number((pages.style.transform.match(/-?\d+(\.\d+)?/) || [0])[0]);
    const x = r.left - p.left;
    return { cut, onSpread: x >= tx - 1 && x + r.width <= tx + viewW + 1, zoomable: at.classList.contains('obr-zoomable'),
      onScreen: r.left >= view.left - 1 && r.right <= view.right + 1,
      left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
  }, alt);
}

/** Turn forward until the picture is on screen and the turn has landed; returns its box. Landed =
 *  inside the visible page and still there 80ms later: an animation a busy machine has not
 *  started yet also holds still for 80ms, but off the page. */
export async function turnToPicture(page, alt) {
  for (let i = 0; i < 40 && !(await readerPicture(page, alt)).onSpread; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => {
    const a = await readerPicture(page, alt);
    await page.waitForTimeout(80);
    const b = await readerPicture(page, alt);
    return a.onSpread && a.onScreen && a.left === b.left;
  }).toBe(true);
  return readerPicture(page, alt);
}

/** The reader's picture viewer: open or not, and what it shows once its picture has loaded. */
export function zoomViewer(page) {
  return page.evaluate(() => {
    const z = document.getElementById('obr-host').shadowRoot.querySelector('.obr-zoom');
    const img = z.querySelector('.obr-zoom-img');
    return { open: !z.hidden, long: z.classList.contains('obr-zoom-long'),
      loaded: img.complete && img.naturalWidth > 0, src: img.getAttribute('src') || '',
      width: Math.round(img.getBoundingClientRect().width), scrollTop: z.scrollTop };
  });
}

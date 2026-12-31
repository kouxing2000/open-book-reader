/* Open Book Reader — image gallery mode
 * A second reading mode: collects every image on the page and lays them out as a
 * Pinterest-style masonry wall with a lightbox + keyboard nav. Rendered in an open
 * Shadow DOM so strict-CSP sites can't block it. Pure view: no network requests
 * beyond the <img> loads the page already makes (no downloads).
 *
 * Collection logic adapted from the masonry-image-gallery userscript.
 * Exposes globalThis.OBR.openGallery / closeGallery / toggleGallery.
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});
  if (OBR._galleryLoaded) return; // guard against double injection
  OBR._galleryLoaded = true;

  const DL_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>';
  // Mode-switch glyphs (open book + framed picture) — shared with reader.js, defined once
  // on the OBR namespace in settings.js (loads first).
  const ICON_BOOK = OBR.ICONS.book;
  const ICON_IMAGES = OBR.ICONS.images;
  const RESCAN_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  // Hands-free auto-scroll toggle glyphs (filled play / pause).
  const PLAY_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M7 4.5v15l12-7.5z"/></svg>';
  const PAUSE_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
  // Next row (Ordered only): a double chevron pointing down.
  const NEXT_ROW_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 6 6 6 6-6"/><path d="m6 13 6 6 6-6"/></svg>';
  // One video after another (Play N videos, Auto-next): a list with a play glyph, apart from the
  // bare one that auto-scroll and the slideshow carry on the same bars.
  const PLAY_LIST_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h14"/><path d="M3 12h9"/><path d="M3 18h7"/><path d="M15 12v8l6.5-4z" fill="currentColor"/></svg>';
  // The previous and the next video in the big view: a play glyph against a bar.
  const PREV_VIDEO_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M19 4.5v15L8 12z"/><rect x="4" y="4.5" width="3" height="15" rx="1"/></svg>';
  const NEXT_VIDEO_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M5 4.5v15l11-7.5z"/><rect x="17" y="4.5" width="3" height="15" rx="1"/></svg>';
  // Videos only, beside the shared picture glyph for Pictures only: a film camera.
  const VIDEO_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 11 6-4v10l-6-4z"/></svg>';
  const VIDEO_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; // the speeds of Chrome's own player menu
  // Layout-toggle glyphs: a 2x2 grid (Wall / masonry) and stacked rows (Ordered / in-order).
  const GRID_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
  const ROWS_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1"/><rect x="3" y="13" width="18" height="5" rx="1"/></svg>';
  // Lightbox "fit to width" glyph (a horizontal double-arrow).
  // Open large: four corners pointing out, for a video tile that has become a player.
  const EXPAND_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';
  const FIT_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18"/><path d="m7 8-4 4 4 4"/><path d="m17 8 4 4-4 4"/></svg>';
  // Hide (eye-off) + Show (eye) glyphs for the image filter.
  const HIDE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.67 2.68"/><path d="M6.6 6.6A13 13 0 0 0 2 12s3 8 10 8a9 9 0 0 0 5.4-1.6"/><path d="M14.1 14.1a3 3 0 0 1-4.2-4.2"/><path d="m2 2 20 20"/></svg>';
  // Report (alert triangle) + Settings (gear) glyphs: those two buttons are icon-only, named by
  // aria-label and tooltip.
  const ALERT_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
  const GEAR_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>';
  const EYE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z"/><circle cx="12" cy="12" r="3"/></svg>';

  /* -------------------------------------------------- pure helpers (DOM-free) */
  // Whitespace-anchored srcset parser (handles comma-bearing CDN/data URLs); defined once
  // on the shared OBR namespace in settings.js, which always loads before this file.
  const bestFromSrcset = OBR.bestFromSrcset;

  function parseBackgroundImageUrls(bg) {
    if (!bg || bg === 'none') return [];
    const out = [];
    const re = /url\((['"]?)(.*?)\1\)/g;
    let m;
    while ((m = re.exec(bg)) !== null) if (m[2]) out.push(m[2]);
    return out;
  }

  function resolveUrl(url, base) {
    try { return new URL(url, base).href; } catch (e) { return null; }
  }

  function isSkippableDataUri(url) {
    return /^data:image\/(gif|svg)/i.test(url || '');
  }

  // Derive a safe download filename from an image (or, with `video`, a video) URL.
  function filenameFromUrl(url, index = 0, video = false, type = '') {
    const ordinal = String(index + 1).padStart(3, '0');
    let name = '';
    try {
      const u = new URL(url);
      if (u.protocol === 'data:' || u.protocol === 'blob:') {
        // A blob URL ends in an opaque id. Only the response names the image format.
        const mime = u.protocol === 'data:' ? url.slice(5) : type;
        const format = TYPES_SHOWN.exec(mime);
        const ext = format ? format[1].toLowerCase().replace('jpeg', 'jpg').replace('svg+xml', 'svg').replace('x-icon', 'ico') : 'png';
        return `image-${ordinal}.${ext}`;
      }
      name = decodeURIComponent(u.pathname.split('/').pop() || '');
    } catch (e) {
      name = (url || '').split(/[?#]/)[0].split('/').pop() || '';
    }
    name = name.replace(/[^\w.\-]+/g, '_').replace(/^[_.]+|_+$/g, '');
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) {
      const stem = name.replace(/\.+$/, '') || `${video ? 'video' : 'image'}-${ordinal}`;
      name = `${stem}.${video ? 'mp4' : 'jpg'}`;
    }
    return name;
  }

  // Make filenames unique by suffixing -1, -2, … on (case-insensitive) collision.
  function uniquifyNames(names) {
    const next = new Map(); // every emitted name reserves its spelling, including generated ones
    return names.map((raw) => {
      const key = raw.toLowerCase();
      let n = next.get(key);
      if (!n) { next.set(key, 1); return raw; }
      const dot = raw.lastIndexOf('.');
      const stem = dot > 0 ? raw.slice(0, dot) : raw;
      const ext = dot > 0 ? raw.slice(dot) : '';
      let name;
      do { name = `${stem}-${n++}${ext}`; } while (next.has(name.toLowerCase()));
      next.set(key, n);
      next.set(name.toLowerCase(), 1);
      return name;
    });
  }

  // The background service worker has the downloads permission + host access for cross-origin fetches.
  const sendSW = (msg) => OBR.sendSW(msg);

  /* -------------------------------------------------- state */
  let settings = Object.assign({}, OBR.DEFAULTS);
  let host, root, wrap, gridEl, scrollerEl, rangeEl, autoSpeedEl, lbEl, lbImg, lbVideo, lbCounter, lbStrip, lbSecsEl, lbRateEl, lbControls, kindEl;
  let posEl, posNumEl, progEl, progFillEl; // the grid's reading position: the N / total pill + the bottom hairline
  let fsBtn; // the bar's full-screen toggle (OBR.syncFullscreenBtn keeps it current)
  const syncFs = () => {
    OBR.syncFullscreenBtn(fsBtn);
    const on = OBR.inFullscreen();
    if (on === wrap.classList.contains('fs')) return; // asked on every resize: only a change moves the bar
    wrap.classList.toggle('fs', on);
    showBar();
  };
  let active = false, built = false;
  let restoreFocus = null;
  let openedByAuto = false; // this session was sentinel-opened (tempers the chip's ask moment)
  let collected = [];        // [{url, full, w, h, ...}]; a video also carries {video: true, poster, loop}
  let images = [];           // the ones shown, in the same order: all of them, or one kind (showKind)
  let kind = 'all';          // what the grid's buttons picked: 'all', 'images' or 'videos'
  let lightboxIndex = -1;
  let busy = false;          // a batch download is in flight
  let sweeping = false;      // the sweep in flight: false, 'chunk' (progressive) or 'all' (Load all)
  let sweepRun = null;       // settles when that sweep ends, for a Load all that waits out a chunk
  let allWanted = false;     // a Load all is waiting: the running chunk stops at its next step
  let rewaits = 0;           // steps this open that waited twice (read by tests)
  let dryRewaits = 0;        // second waits in a row this open that brought no picture
  let sweepY = 0;            // how far down the page we've hydrated so far (px)
  let sweepHeight = 0;       // page height with its own overflow, before the root lock
  let topY = null;           // "Load all"'s own cursor through the page above where the grid
                             // opened (null = nothing owed)
  let fullyHydrated = false; // confirmed end of page (set by "Load all"); stop for good
  let pageGrew = false;      // images arrived after the open render: the total is a running count
  let softDone = false;      // chunk path hit the end with nothing new — pause auto-
                             // prefetch until more content appears (self-heals on merge)
  let endSweeps = 0;         // empty chunks swept in a row with the grid's last tiles on screen
  let savedPageX = 0, savedPageY = 0, unlockScroll = null;
  let domObserver = null;    // watches the page for late/inserted images
  let mergeTimer = null, hydrateTimers = [], resizeTimer = null; // debounced re-collect / relayout
  let cols = [], colHeights = []; // JS-masonry columns + their estimated heights
  let ordered = false;       // active layout: false = Wall (masonry), true = Ordered (row-major)
  let renderedCols = 0;      // column count of the CURRENTLY rendered layout (0 = empty state)
  let galleryHost = '';      // normalized host for the current page (per-site layout memory key)
  let fitWidth = false;      // lightbox: fit a tall page to width (fills + scrolls) vs shrink-to-fit
  let hiddenPatterns = [];   // per-site image-filter glob patterns (obr_hidden), loaded on open
  let revealHidden = false;  // session peek: show filtered images (dimmed + unhide) instead of dropping
  let hiddenSkipped = 0;     // how many images the hidden-pattern filter dropped this collect
  let lastHide = null;       // last pattern added, for one-tap Undo
  let hideMenuEl = null, undoTimer = 0;
  const selected = new Set(); // selected image URLs (survives re-render)
  let autoScroll = false;          // hands-free auto-scroll engaged
  let autoRaf = 0;                 // requestAnimationFrame handle (0 = idle)
  let autoPrevTs = 0;              // prev frame timestamp (ms); 0 = first frame, seed only
  let autoFrac = 0;                // sub-pixel accumulator (scrollTop applies integer deltas)
  let autoRetriedAtBottom = false; // one-shot: already pushed past a soft-stop at this bottom
  let slideOn = false;             // lightbox slideshow engaged (auto-advance images)
  let slideTimer = 0;              // per-image dwell timeout handle (0 = idle)
  let slideStartTs = 0;            // when the current image's dwell began (ms) — for elapsed-aware re-aim
  // Debounced, clamped numeric settings wired to their form fields (created in build()):
  // auto-scroll speed, slideshow seconds, masonry column width. See makeNumSetting.
  let speedSetting = null, slideSecsSetting = null, sizePersistTimer = null;
  let rateSetting = null, volumeSetting = null; // every video's speed and volume (applyRate, applySound)
  let chain = false;         // "Play N videos" is running: each video that ends starts the next

  const MIN = () => settings.galleryMinSize || 80;

  // One debounced, clamped numeric setting wired to a form field. Folds together the three
  // near-identical setter trios the gallery used to carry (auto-scroll speed, slideshow
  // seconds, masonry column width). Each clamps to [min,max], applies the value live, and
  // debounces the chrome.storage.sync write — dragging / key-repeat / typing fire many
  // updates, sync throttles writes, and a raw write-per-tick races its own read-modify-write.
  //   set(v)     normalize the field + apply live + (debounced) persist  — change / spinner / nudge
  //   setLive(v) apply live only; DON'T touch the field or persist        — while typing in the field
  //   flush()    write any pending value now                              — close(), before a reopen reads it
  //   nudge(d)   set(current + d)                                         — +/- keys
  function makeNumSetting({ key, min, max, fallback, field, applyLive }) {
    let timer = null;
    const clamp = (v) => Math.max(min, Math.min(max, Number.isFinite(v) ? v : (settings[key] || fallback)));
    const persist = (v) => { clearTimeout(timer); timer = setTimeout(() => { timer = null; OBR.saveSettings({ [key]: v }); }, 400); };
    const setLive = (v) => {
      if (!Number.isFinite(v)) return;
      settings[key] = clamp(v);
      if (applyLive) applyLive(settings[key]);
    };
    const set = (v) => {
      const next = clamp(v);
      if (field) field.value = next; // normalize the field (clamp / strip junk)
      settings[key] = next;
      if (applyLive) applyLive(next);
      persist(next); // always (re)schedule — same-value re-saves collapse anyway
    };
    const flush = () => { if (!timer) return; clearTimeout(timer); timer = null; OBR.saveSettings({ [key]: settings[key] }); };
    const nudge = (d) => set((settings[key] || fallback) + d);
    return { set, setLive, flush, nudge };
  }

  /* -------------------------------------------------- collection */
  // Gallery favors data-original before data-lazy-src when both conventions coexist.
  const LAZY_ATTRS = OBR.LAZY_IMAGE_ATTRS.slice().sort((a, b) => Number(a === 'data-lazy-src') - Number(b === 'data-lazy-src'));
  // The real image URL a lazy <img> defers into a non-standard attribute (data-src
  // and friends), or null if it has none. The supported names are shared with the reader;
  // past them, the reader's own scan (OBR.attrImageUrl) finds a URL under any other name
  // (data-echo, a forum's file=), so a page whose lazy loader never runs loses no picture
  // here that the reader keeps.
  // That scan takes a src with a placeholder-like word in it for a stand-in, and a real file
  // name can carry one (gray-hoodie.jpg). So it runs only once the src has shown itself a
  // stand-in: none, inline data, or loaded under the size filter. A src still loading may be
  // the real picture, and would land as a second tile once it loads.
  function lazyAttrUrl(img) {
    for (const name of LAZY_ATTRS) {
      const url = (img.getAttribute(name) || '').trim();
      if (url) return url;
    }
    for (const name of OBR.LAZY_IMAGE_SRCSET_ATTRS) {
      const url = bestFromSrcset(img.getAttribute(name));
      if (url) return url;
    }
    const src = (img.getAttribute('src') || '').trim();
    const standIn = !src || /^data:/i.test(src)
      || (img.complete && img.naturalWidth < MIN() && img.naturalHeight < MIN());
    return standIn ? OBR.attrImageUrl(img) : null;
  }

  // Walk every page <img> that passes the tiny-image filter, calling fn(url, w, h)
  // for each kept image. Shared by collect() and imageCount() so the gallery and the
  // badge/auto-mode count can never diverge. (Our own UI is in Shadow DOM, so
  // querySelectorAll never sees the gallery's own tiles.)
  //
  // Lazy handling: many sites show a tiny placeholder (1x1, blurhash, spinner) in
  // src/currentSrc while the real URL waits in a data-* attribute. When the element
  // is still a placeholder (undecoded, or only a sub-min stand-in is showing) and a
  // lazy attribute is present, we (a) take the lazy URL instead of the placeholder,
  // and (b) skip the size filter — the placeholder's box must not reject a real image
  // whose true dimensions aren't known yet. Otherwise we use the live src and apply
  // the normal filter (natural size when decoded, else the laid-out box), which drops
  // avatars/emoji/sprites/tracker pixels.
  // Every list of sizes the page offers an <img> in: its own srcset plus any sibling <source srcset>
  // in an enclosing <picture>; with `lazy`, also those still waiting in a lazy attribute. The widest
  // of them all is what downloads take, even when the grid thumbnail (currentSrc) is a small
  // responsive variant the browser picked for layout; the big view picks from them by screen (bigFile).
  function sizeLists(img, lazy) {
    const names = lazy ? ['srcset', ...OBR.LAZY_IMAGE_SRCSET_ATTRS] : ['srcset'];
    const pic = img.closest('picture');
    return [img, ...(pic ? pic.querySelectorAll('source') : [])].flatMap((el) => names.map((n) => el.getAttribute(n))).filter(Boolean);
  }

  // What an <img> that has not loaded picks its file from, or null when it names one file only: its
  // tile picks by the same { srcset, sizes } (showSmall), and so asks for the file the page will.
  // `lazy` is the URL a lazy attribute gave: the set is then still waiting in a lazy attribute too.
  const TYPES_SHOWN = /^image\/(avif|webp|apng|png|jpe?g|gif|bmp|svg\+xml|x-icon)\b/i; // a <source> of another type is passed over
  function choiceOf(img, lazy) {
    if (!lazy && img.currentSrc) return null; // loaded: that is its file
    const WAITING = OBR.LAZY_IMAGE_SRCSET_ATTRS;
    const attr = (el, names) => names.map((n) => el.getAttribute(n)).find(Boolean) || '';
    const setOf = (el) => attr(el, !lazy ? ['srcset'] : el === img ? [...WAITING, 'srcset'] : WAITING);
    const pic = img.closest('picture');
    const from = (pic && [...pic.querySelectorAll('source')].find((s) => setOf(s)
      && (!s.media || matchMedia(s.media).matches) && (!s.type || TYPES_SHOWN.test(s.type)))) || img;
    const srcset = setOf(from);
    if (!srcset) return null;
    // Not a set that may show something else: one an <img> keeps from another picture does not offer
    // the lazy URL, and one with a different set waiting beside it is a stand-in.
    if (lazy ? from === img && !OBR.srcsetUrls(srcset).includes(lazy) : ![srcset, ''].includes(attr(from, WAITING))) return null;
    let sizes = (lazy && (from.getAttribute('data-sizes') || img.getAttribute('data-sizes'))) || from.getAttribute('sizes') || '';
    if (/^\s*auto\b/i.test(sizes)) { // the width of the page's slot, not of the tile
      let slot = img;
      // A stand-in can be a pixel wide. Lazy scripts then measure what holds it, from 40 pixels up (lazysizes' minSize).
      while (lazy && slot.offsetWidth < 40 && slot.parentElement) slot = slot.parentElement;
      sizes = Math.round(slot.getBoundingClientRect().width) + 'px';
    }
    // Beside pixel densities (1.5x, 2x) an <img>'s own src is a candidate too: 1x.
    return { srcset, sizes, src: from === img ? lazy || img.getAttribute('src') : '', imgs: new Set() };
  }

  // The gallery entry a single <img> contributes — { url, full, w, h, ask, lazy } — or null if the
  // tiny-image filter drops it. `url` is the displayed thumbnail (currentSrc); `full` is the
  // best full-res variant (>= url) for downloads, and for the lightbox unless a narrower one fills the
  // screen (bigFile); `ask` is how the page asks for the picture (askAs) and in which sizes, `lazy`
  // that the URL came from a lazy attribute. Single source of truth for "what (if anything) does this
  // <img> yield", reused by eachGalleryMedia and the <picture> de-duplication below.
  function galleryImgEntry(img) {
    const min = MIN();
    const nw = img.naturalWidth, nh = img.naturalHeight;
    const lazy = lazyAttrUrl(img);
    const placeholder = !img.complete || !nw || (nw < min && nh < min);
    // Not the CORS mode of a picture that failed: it may be what failed it.
    const ask = { ref: img.referrerPolicy, cors: nw || !img.complete ? img.crossOrigin : null, src: img.getAttribute('src'), sets: sizeLists(img, lazy && placeholder) };
    if (lazy && placeholder) return { url: lazy, full: lazy, w: 0, h: 0, ask, lazy: true }; // rescued lazy image — keep regardless of placeholder size
    const url = img.currentSrc || (img.srcset && bestFromSrcset(img.srcset)) || lazy || img.src;
    const rect = img.getBoundingClientRect();
    const w = nw || rect.width, h = nh || rect.height;
    if (w && h && (w < min || h < min)) return null;
    return { url, full: bestFromSrcset(ask.sets.join(', ')) || url, w, h, ask };
  }

  // High-precision "is this an avatar / icon / badge?" test for the auto-filter (settings
  // .galleryHideAvatars). Deliberately NOT size-based (album art / product shots are small
  // squares too): a token match on the element's own class/id/alt/src, OR a profile-link
  // wrapper AROUND a small near-square image. Kept tight so it doesn't eat real content.
  // Plus two forum shapes matched on the URL alone: an avatar CDN host (`//avatar2.site/…`) and
  // an emoticon folder (`/emotion/`, `/smilies/`), whose lazy images skip the size filter.
  const AVATAR_TOKEN = /\bavatars?\b|user[_-]?avatars?|gravatar|profile[_-]?(pic|photo|image)s?|\buserpics?\b|\bemoji\b|\bbadges?\b|\bsprite\b|\/\/avatars?\d*\.|\/(emotions?|emoticons?|smil(ies|eys?))\//i;
  const PROFILE_HREF = /(^|\/)(u|user|users|profile|profiles|member|members|people)(\/|$)|\/@[\w.-]/i;
  function isAvatarish(img) {
    try {
      // The lazy URL too: an avatar the page never loaded has no src, only data-src.
      const hay = ((img.className || '') + ' ' + (img.id || '') + ' ' + (img.alt || '') + ' ' + (img.getAttribute('src') || '') + ' ' + (lazyAttrUrl(img) || '')).toLowerCase();
      if (AVATAR_TOKEN.test(hay)) return true;
      const a = img.closest && img.closest('a[href]');
      if (a && PROFILE_HREF.test(a.getAttribute('href') || '')) {
        const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
        if (nw && nh && Math.max(nw, nh) <= 180 && Math.abs(nw - nh) <= Math.max(nw, nh) * 0.25) return true; // small + near-square
      }
    } catch (e) { /* defensive */ }
    return false;
  }

  /* ---- element-selector hides (`css:` entries in obr_hidden) ----
   * The URL scopes can't discriminate when content and noise share an origin+path
   * (cdn.site.com/uploads/<hash>.jpg for both) but the noise sits in a distinct container
   * (.comment-author img). These entries match by PAGE STRUCTURE instead: `css:<selector>`,
   * tested with img.matches(). Only <img> elements can be element-matched; background-image
   * and <picture><source> entries have no element here and keep URL-only filtering. */
  function cssHiddenSelectors() {
    const out = [];
    for (const p of hiddenPatterns) if (typeof p === 'string' && p.startsWith('css:') && p.length > 4) out.push(p.slice(4));
    return out;
  }
  function matchesCssHidden(img, sels) {
    for (const s of sels) { try { if (img.matches(s)) return true; } catch (e) { /* bad selector — skip */ } }
    return false;
  }
  // A class that names WHAT the element is (usable as a hide anchor), not a state/utility flag.
  function stableClass(c) {
    return /^[a-zA-Z][\w-]{2,29}$/.test(c) && !/^(js-|is-|has-)/.test(c) &&
      !/(active|current|loaded|loading|lazy|shown|visible|hidden|hover|focus|open)/i.test(c);
  }
  // Derive the "images in this spot" selector for an <img>: its own semantic class
  // (`img.avatar-img`), else a stable-classed ancestor (`.comment-author img`, up to 4 levels),
  // else the reader's unique structural path (single-image; OBR._cssPathFor — reader.js loads
  // before gallery.js in the real injection order, guarded for the gallery-only test harness).
  function selectorScopeFor(img) {
    try {
      for (const c of img.classList) if (stableClass(c)) return 'img.' + CSS.escape(c);
      let el = img.parentElement, depth = 0;
      while (el && el !== document.body && depth < 4) {
        for (const c of el.classList) if (stableClass(c)) return '.' + CSS.escape(c) + ' img';
        el = el.parentElement; depth++;
      }
      if (OBR._cssPathFor) { const s = OBR._cssPathFor(img); if (s) return s; }
    } catch (e) { /* defensive */ }
    return null;
  }
  // The live page <img> a tile's `url` came from (for deriving/removing element hides): the one
  // collected under it, else one that answers to it since loading another of its candidates.
  // Null for background-image / <source>-only entries — those have no <img>.
  function findImgFor(url) {
    let found = null, alias = null;
    document.querySelectorAll('img').forEach((img) => {
      if (found) return;
      const e = galleryImgEntry(img);
      if (!e) return;
      if (resolveUrl(e.url, location.href) === url) found = img;
      else if (!alias && liveUrls(img, e).has(url)) alias = img;
    });
    return found || alias;
  }

  // Per-image ALLOW entries ('+<target>' in obr_hidden): the recovery path for an avatar
  // auto-filter false positive — "Unhide" on a revealed auto-hidden tile stores one, and the
  // filter then skips exactly that image. Exact-target compares (no globs).
  function isAllowed(url) {
    const t = OBR.hiddenTarget && OBR.hiddenTarget(url);
    if (!t) return false;
    for (const p of hiddenPatterns) if (typeof p === 'string' && p.startsWith('+') && p.slice(1) === t) return true;
    return false;
  }
  // An Unhide allow may name any loaded or lazy candidate URL the image answers to.
  function allowedAnyUrl(img, e) {
    if ([...liveUrls(img, e)].some(isAllowed)) return true;
    return OBR.lazyImageUrls(img).some((u) => isAllowed(resolveUrl(u, location.href)));
  }

  // A plain-source <video>: one whose file URL the gallery can load in its own element. A blob:
  // source is a MediaSource stream that only the page's own element can attach, and a data: one
  // would put the whole file into the hide patterns, so both yield null.
  function videoSrc(video) {
    const cands = [video.currentSrc, video.getAttribute('src')];
    video.querySelectorAll('source[src]').forEach((s) => { if (!s.type || video.canPlayType(s.type)) cands.push(s.getAttribute('src')); });
    for (const c of cands) {
      if (!c) continue;
      const u = resolveUrl(c, location.href);
      if (/^blob:/i.test(u || '')) return null; // the element is playing a stream: its <source>s are not what shows
      if (u && /^https?:/i.test(u)) return u;
    }
    return null;
  }
  // The gallery entry a <video> contributes, or null: the same tiny-box filter as an <img>, on
  // its intrinsic size once metadata loaded, else its laid-out box.
  function galleryVideoEntry(video) {
    const url = videoSrc(video);
    if (!url) return null;
    const min = MIN();
    const rect = video.getBoundingClientRect();
    const w = video.videoWidth || rect.width, h = video.videoHeight || rect.height;
    if (w && h && (w < min || h < min)) return null;
    return { url, w, h, poster: video.poster || '', loop: video.loop };
  }

  // The <img> walk, plus every <video> when `onVideo` is given, in document order, so a video
  // tile keeps its place among the pictures (the Ordered layout's reading order).
  function eachGalleryMedia(fn, onVideo) {
    const hideAv = settings.galleryHideAvatars;
    const sels = cssHiddenSelectors();
    document.querySelectorAll(onVideo ? 'img, video' : 'img').forEach((img) => {
      if (img.tagName === 'VIDEO') { const v = galleryVideoEntry(img); if (v) onVideo(v, img); return; }
      const e = galleryImgEntry(img);
      if (!e) return;
      // Avatar auto-filter: TAG, never silently vanish — tagged entries ride the same
      // hiddenSkipped count / "N hidden · Show" reveal as manual hides, so a false positive
      // is visible and recoverable (Unhide stores a per-image '+' allow entry).
      // The allow is checked against every URL the image answers to, lazy srcset sizes included:
      // an Unhide names whichever URL the tile had (the lazy one, or the size the page loaded),
      // and must hold in the other state too.
      if (hideAv && isAvatarish(img) && !allowedAnyUrl(img, e)) e.autoHidden = true;
      else if (sels.length && matchesCssHidden(img, sels)) e.elHidden = true; // tagged; collect() drops or (peeking) keeps it
      fn(e, img);
    });
  }

  // <picture><source srcset> URLs, calling fn(url, img) for each — but SKIPPING sources whose
  // <picture> has an <img> that eachGalleryMedia already collects (galleryImgEntry != null,
  // via its real src or a rescued lazy URL). That <img> represents the picture; its
  // <source> siblings are the SAME photo at other formats/widths, so counting them too
  // would show one image as several tiles. A <source> is only collected when the picture's
  // <img> yields nothing usable (no <img>, or a small/placeholder fallback that didn't
  // clear the filter) — there the <source> is the only real URL we have. Shared by
  // collect() + imageCount() so the gallery and the badge count de-duplicate identically.
  function eachPictureSource(fn) {
    document.querySelectorAll('source[srcset]').forEach((s) => {
      const pic = s.closest('picture');
      const img = pic && pic.querySelector('img');
      if (img && galleryImgEntry(img)) return;
      fn(bestFromSrcset(s.srcset), img);
    });
  }

  // Scan every element's computed background-image. This is the EXPENSIVE part of a full
  // collect: getComputedStyle on every node forces a synchronous style recalc, so it's kept
  // OUT of the per-merge hot path (see collect()) and only run on the initial render and at
  // the end of a "Load all" sweep.
  function eachBackgroundImage(push) {
    const min = MIN();
    document.querySelectorAll('*').forEach((el) => {
      const urls = parseBackgroundImageUrls(getComputedStyle(el).backgroundImage);
      if (!urls.length) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < min || rect.height < min) return;
      urls.forEach((u) => push(u, rect.width, rect.height));
    });
  }

  // Collect gallery entries from the page. `withBackgrounds` adds the costly CSS
  // background-image scan; merges pass false (the cheap <img> + <picture> walk) so an
  // incremental re-collect — which runs on every MutationObserver hit and once per
  // hydration step (~80x during "Load all") — never forces a whole-document style recalc.
  // `known` (a merge's tile entries by URL) turns an <img> already a tile under another URL it
  // loads as into { aliasOf, full, w, h }, for the merge to update that tile with.
  function collect(withBackgrounds, known) {
    const seen = new Set();
    const out = [];
    hiddenSkipped = 0; // recomputed each collect (drives the "N hidden" toggle)
    const push = (rawUrl, w, h, fullRaw, tagged, autoHidden, video, ask, pick) => {
      if (!rawUrl || isSkippableDataUri(rawUrl)) return;
      const url = resolveUrl(rawUrl, location.href);
      if (!url || seen.has(url)) return;
      seen.add(url);
      // Per-site image filter — URL globs here; element (`css:`) and avatar-auto matches, and a
      // URL glob matching another URL the <img> loads as, are tagged upstream: drop matches (or,
      // while peeking, keep them tagged).
      const hidden = !!tagged || !!autoHidden || urlHidden(url);
      if (hidden && !revealHidden) { hiddenSkipped++; return; }
      const full = (fullRaw && resolveUrl(fullRaw, location.href)) || url;
      const im = { url, full, w: w || 0, h: h || 0, hidden, auto: !!autoHidden, ask, pick };
      if (video) Object.assign(im, { video: true, poster: video.poster, loop: video.loop });
      out.push(im);
    };

    eachGalleryMedia((e, img) => {
      const url = resolveUrl(e.url, location.href);
      const alias = known && !known.has(url) ? loadedAs(img).find((u) => known.has(u)) : null;
      if (alias) return void out.push({ aliasOf: alias, full: resolveUrl(e.full, location.href) || url, w: e.w, h: e.h });
      push(e.url, e.w, e.h, e.full, imgTagged(e, img), e.autoHidden, null, e.ask, known && known.has(url) ? null : choiceOf(img, e.lazy && e.url));
    }, (v) => push(v.url, v.w, v.h, null, false, false, v));
    eachPictureSource((u) => push(u)); // <picture> fallback sources: full === url
    if (withBackgrounds) eachBackgroundImage(push);

    return out;
  }

  // The per-site filter's verdict, shared by collect() and imageCount() so the gallery and the
  // count drop the same images. An <img> is tagged for an element (`css:`) match upstream,
  // and a URL glob can match any URL it loads as.
  function urlHidden(url) {
    return !!(hiddenPatterns.length && OBR.urlMatchesHidden && OBR.urlMatchesHidden(url, hiddenPatterns));
  }
  function imgTagged(e, img) {
    return !!e.elHidden || (!!hiddenPatterns.length && loadedAs(img).some(urlHidden));
  }

  // Load this site's filter (obr_hidden) into hiddenPatterns. open() runs it, and so must any
  // count taken before the gallery opens (the toolbar auto-pick, the reader's badge) — without
  // it the count ignores the site's Hide rules and Unhide allows.
  function loadImageFilter() {
    // A count must agree with the open grid. open() loads before it sets `active`.
    if (active) return Promise.resolve();
    const h = OBR.normalizeHost ? OBR.normalizeHost(location.href) : '';
    const gen = openGen;
    return (OBR.loadHidden ? OBR.loadHidden(h) : Promise.resolve([]))
      .catch(() => []).then((p) => { if (gen === openGen && !active) hiddenPatterns = p || []; });
  }
  OBR._loadImageFilter = loadImageFilter;

  // Lightweight count of gallery-worthy images, for the toolbar auto-pick and the reader's
  // "Images · N" badge. Reuses the SAME <img> walk, tiny-image filter and per-site filter
  // as collect() (via eachGalleryMedia) plus the <source srcset> pass, but deliberately
  // SKIPS the per-element getComputedStyle background-image scan (the expensive part
  // of collect()) — a slight undercount on CSS-image galleries is fine for a hint;
  // full fidelity only matters once the gallery actually opens. Computed fresh each
  // call so it stays accurate across SPA navigations. Honors hides only once
  // loadImageFilter() has run.
  // `forPick` (the auto-pick) counts the videos the gallery shows too, where the badge names
  // pictures, and leaves out what the page itself failed to load: a blocked or missing file would
  // vote for a gallery it cannot fill. A lazy loader that ran leaves its attribute beside the src it
  // filled, so what counts as tried is the entry's own file: a failed placeholder says nothing about the
  // picture behind it. In a <picture>, the browser tried the one source it chose. `loading` is how many of the `n` are still on their way with no
  // size yet, and may turn out to be icons. A native lazy picture is not one of them: it loads only
  // once scrolled to, so nothing would come of waiting for it. `sure` is how many of the `n` the page
  // shows already, and `rest` the others, for picturesLoad to try. A blob: picture is one to try even
  // when it shows: the page may have revoked its address, and then no one else can load it.
  function countMedia(forPick) {
    const seen = new Set(), rest = [];
    let n = 0, loading = 0, sure = 0;
    const tally = (rawUrl, tagged, unsized, shown, e, img) => {
      if (!rawUrl || isSkippableDataUri(rawUrl)) return;
      const url = resolveUrl(rawUrl, location.href);
      if (!url || seen.has(url)) return;
      seen.add(url);
      if (tagged || urlHidden(url)) return;
      n++;
      if (unsized) loading++;
      if (shown) sure++; else rest.push({ url, e, img });
    };
    const failed = (img) => forPick && !!img && img.complete && !img.naturalWidth && !!img.currentSrc;
    eachGalleryMedia((e, img) => {
      if (failed(img) && [img.currentSrc, ...loadedAs(img)].includes(resolveUrl(e.url, location.href))) return;
      tally(e.url, e.autoHidden || imgTagged(e, img), !e.lazy && !img.complete && img.loading !== 'lazy' && !(e.w && e.h),
        !e.lazy && img.naturalWidth > 0 && !/^blob:/i.test(e.url), e, img);
    }, forPick ? (v, el) => { if (!el.error && el.networkState !== el.NETWORK_NO_SOURCE) tally(v.url, false, false, true); } : null);
    eachPictureSource((u, img) => { if (!failed(img)) tally(u); });
    return { n, loading, sure, rest };
  }
  const imageCount = () => countMedia(false).n;
  // The reader's badge passes its settings: until the gallery has opened, this module holds the
  // defaults, and would leave avatars out of the count for a user who switched that filter off.
  OBR._imageCount = (s) => {
    if (s && !active && !opening) settings = Object.assign({}, settings, s);
    return imageCount();
  };

  /* -------------------------------------------------- styles */
  function css() {
    return `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap, .lb { outline: none; } /* only the surfaces, never their controls */
    .wrap {
      /* CSS maximum — see the note in reader.style.js: one below it loses to any site layer
         that takes the max, and the gallery then opens invisibly. */
      position: fixed; inset: 0; z-index: 2147483647;
      background: #0d0d0f; color: #e8e8ea;
      font: 14px/1.4 -apple-system, system-ui, "PingFang SC", sans-serif;
      display: flex; flex-direction: column;
    }
    /* Floats over the grid, above the tiles' own controls (z-index up to 3), and slides away
       (hideBar). It moves by transform alone, never opacity, so the status toast that hangs from
       it stays readable at the window's top meanwhile. It ends at the grid's scrollbar, whose thumb
       would otherwise sit under it at the grid's top. */
    .bar { position: absolute; top: 0; left: 0; right: var(--sb-w, 0px); z-index: 5; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px;
      padding: 10px 16px; background: #16161a; border-bottom: 1px solid #26262c; transition: transform .25s ease; }
    .wrap.bar-off .bar { transform: translateY(-100%); }
    @media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
    .vh { position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap;
      clip-path: inset(50%); }
    .btn.icon-only { padding: 6px 9px; }
    .btn[hidden] { display: none; }
    /* Shrinks and wraps inside itself only when its own row is too narrow (a phone in a long
       locale), right-aligned, so Close stays on screen at the right end. */
    .end { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center;
      gap: 10px 12px; margin-left: auto; min-width: 0; }
    .bar label { display: flex; align-items: center; gap: 8px; color: #b8b8c0; white-space: nowrap; }
    .bar input[type=range] { width: 110px; accent-color: #7c6cff; }
    .btn { background: #26262c; color: #e8e8ea; border: 1px solid #34343c;
      border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 13px; font-family: inherit;
      display: inline-flex; align-items: center; gap: 6px; line-height: 1; white-space: nowrap; }
    .btn svg { width: 15px; height: 15px; flex: none; }
    .btn:hover { background: #34343c; }
    .btn:disabled { opacity: .4; cursor: default; }
    .btn .icon { display: inline-flex; align-items: center; }
    .btn.autoscroll.on, .btn.play-all.on { background: #7c6cff; color: #fff; border-color: #7c6cff; }
    .btn.autoscroll.on:hover, .btn.play-all.on:hover { background: #6a5aef; }
    /* .bar label.autospeed beats the generic ".bar label" so gap/size aren't overridden. */
    .bar label.autospeed { gap: 5px; font-size: 12px; }
    /* The speed box is only useful while scrolling (+/- nudge it live), so it rides along then. */
    .bar .autospeed { display: none; }
    .bar .autoscroll.on + .autospeed { display: flex; }
    .autospeed-in { width: 64px; background: #131318; color: #e8e8ea; border: 1px solid #34343c;
      border-radius: 6px; padding: 4px 8px; font: inherit; font-size: 12px; text-align: right;
      font-variant-numeric: tabular-nums; }
    .autospeed-in:focus { outline: none; border-color: #7c6cff; }
    /* Mode switch: recessed track holding a raised brand-accent "thumb" on the
       current side — reads as a physical toggle, matching the reader overlay. */
    .seg { display: inline-flex; padding: 3px; gap: 2px; background: #131318;
      border: 1px solid #34343c; border-radius: 9px;
      box-shadow: inset 0 1px 2px rgba(0,0,0,.55); }
    .seg-btn { display: inline-flex; align-items: center; gap: 6px;
      background: transparent; color: #b8b8c0; border: none; border-radius: 7px;
      padding: 5px 12px; cursor: pointer; font-size: 13px; font-family: inherit; line-height: 1;
      white-space: nowrap; transition: background .15s ease, color .15s ease; }
    .seg-btn svg { width: 15px; height: 15px; flex: none; }
    .seg-btn:not(.is-active):hover { color: #e8e8ea; background: rgba(124,108,255,.18); }
    .seg-btn.is-active { background: #7c6cff; color: #fff; cursor: default; font-weight: 600;
      box-shadow: 0 1px 2px rgba(0,0,0,.4), 0 2px 6px rgba(124,108,255,.45); }
    /* Pictures only / Videos only: on or off each, so the one that is on still takes a click. */
    .seg.kind[hidden] { display: none; }
    .kind .seg-btn { color: #e8e8ea; cursor: pointer; }
    .sep { width: 1px; align-self: stretch; background: #2c2c34; margin: 0 2px; }
    .selcount { color: #9a9aa2; min-width: 70px; white-space: nowrap; }
    /* Status is a toast under the bar's right end, so a message never re-wraps the toolbar. */
    .status { position: absolute; top: calc(100% + 8px); right: 16px; max-width: min(420px, 80vw);
      color: #e8e8ea; font-size: 12px; background: #26262c; border: 1px solid #34343c;
      border-radius: 8px; padding: 6px 10px; box-shadow: 0 6px 18px rgba(0,0,0,.45);
      pointer-events: none; }
    .status:empty { display: none; }
    .selall { display: flex; align-items: center; gap: 6px; color: #b8b8c0; cursor: pointer; white-space: nowrap; }
    /* Reading position over the grid, the gallery's counterpart to the reader's page indicator +
       progress hairline. Both sit above the tiles (their controls go up to z-index 3) and under
       the bar's status toast; the lightbox covers them. Neither takes a click. */
    .pos { position: absolute; right: 24px; bottom: 12px; z-index: 4; pointer-events: none;
      display: inline-flex; align-items: center; gap: 6px;
      color: #e8e8ea; font-size: 12px; line-height: 1; font-variant-numeric: tabular-nums;
      background: rgba(20,20,24,.82); border: 1px solid #34343c; border-radius: 999px;
      padding: 5px 10px; box-shadow: 0 2px 8px rgba(0,0,0,.4); }
    /* Pulses while a hydration sweep runs, where the eye is at the grid's end. */
    .pos-dot { display: none; width: 6px; height: 6px; border-radius: 50%; background: #7c6cff; }
    .pos.busy .pos-dot { display: block; animation: pos-pulse .8s ease-in-out infinite alternate; }
    @keyframes pos-pulse { from { opacity: .25; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .pos.busy .pos-dot { animation: none; } }
    .prog { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; z-index: 4;
      pointer-events: none; background: rgba(127,127,127,.14); }
    .prog-fill { height: 100%; width: 0; background: #7c6cff; transition: width .2s ease; }
    .pos[hidden], .prog[hidden] { display: none; }
    .scroll { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; padding: 12px;
      scroll-padding-top: var(--bar-h, 0px); /* a tile Tab walks back up to lands below the bar */
      scrollbar-gutter: stable; } /* reserve the scrollbar width so Ordered rows justify against a
                                     stable clientWidth (no over-justify + right-edge clip when the
                                     vertical scrollbar appears after images decode) */
    /* JS masonry: a flex row of equal columns; each new tile is APPENDED to the
       shortest column so already-placed tiles never move (CSS multi-column would
       re-balance and shuffle existing images on every append). */
    .grid { display: flex; align-items: flex-start; gap: 12px; }
    .wrap:not(.fs) .grid { margin-top: var(--bar-h, 0px); } /* the first row starts below the bar (barRoom) */
    .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
    /* Ordered layout: stacked justified ROWS, filled left->right / top->bottom so reading
       order == visual order. Each row is a horizontal flex; tile widths are set by
       justifyRow() (scaled to a shared row height, aspect preserved, no crop). A partial /
       single-column (strip) row centers. */
    .rows { flex: 1 1 auto; width: 100%; display: flex; flex-direction: column; gap: 12px; }
    .row { display: flex; gap: 12px; align-items: flex-start; justify-content: center; }
    .row .tile { flex: 0 0 auto; }
    .tile { position: relative; border-radius: 10px;
      overflow: hidden; background: #1a1a1f; cursor: zoom-in; display: block; line-height: 0;
      border: 1px solid #222228; transition: transform .12s ease, border-color .12s ease; }
    .tile:hover { transform: translateY(-2px); border-color: #7c6cff; }
    .tile.sel { border-color: #7c6cff; box-shadow: 0 0 0 2px #7c6cff inset; }
    .tile img, .tile video { width: 100%; height: auto; display: block; }
    /* A video tile is a still (poster or first frame) until its badge turns it into a player. */
    .tile-play { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); z-index: 1;
      width: 44px; height: 44px; border: none; border-radius: 50%; background: rgba(20,20,24,.7); color: #fff;
      display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
    .tile-play:hover { background: #7c6cff; }
    .tile-play svg { width: 20px; height: 20px; }
    .tile-open { right: 80px; width: 30px; height: 30px; border: none; border-radius: 8px; cursor: pointer;
      color: #fff; background: rgba(20,20,24,.75); display: none; align-items: center; justify-content: center; }
    .tile.is-player .tile-open { display: flex; }
    .tile-open:hover { background: #7c6cff; }
    .tile-open svg { width: 16px; height: 16px; }
    .tile-ctl { position: absolute; top: 8px; z-index: 2; opacity: 0; transition: opacity .12s ease; }
    .tile:hover .tile-ctl, .tile-ctl:focus-visible, .tile.sel .check { opacity: 1; }
    .check { left: 8px; width: 20px; height: 20px; margin: 0; cursor: pointer; accent-color: #7c6cff; }
    .tile-dl { right: 8px; width: 30px; height: 30px; border: none; border-radius: 8px; cursor: pointer;
      color: #fff; background: rgba(20,20,24,.78); padding: 0; display: flex; align-items: center; justify-content: center; }
    .tile-dl:hover { background: #7c6cff; }
    .tile-dl svg, .lb-dl svg { width: 16px; height: 16px; }
    /* ⊘ Hide button — sits left of the download button on hover. */
    .tile-hide { right: 44px; width: 30px; height: 30px; border: none; border-radius: 8px; cursor: pointer;
      color: #fff; background: rgba(20,20,24,.78); padding: 0; display: flex; align-items: center; justify-content: center; }
    .tile-hide:hover { background: #d05a6a; }
    .tile-hide svg { width: 16px; height: 16px; }
    /* Between tries of a picture that failed to load: the empty slot, not the browser's broken icon. */
    .tile.retrying img { visibility: hidden; }
    /* Revealed (peeking) hidden tile: dimmed image + an always-visible Unhide affordance. */
    .tile.tile-is-hidden img, .tile.tile-is-hidden video { opacity: .4; filter: grayscale(.6); }
    /* Blast-radius preview: tiles a hovered Hide scope would remove. */
    .tile.hide-preview { border-color: #d05a6a; box-shadow: 0 0 0 2px #d05a6a inset; }
    .tile.hide-preview img, .tile.hide-preview video { opacity: .45; }
    .tile-unhide { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); z-index: 3;
      display: inline-flex; align-items: center; gap: 6px; background: rgba(20,20,24,.9); color: #fff;
      border: 1px solid #7c6cff; border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 12px;
      font-family: inherit; opacity: .95; }
    .tile-unhide:hover { background: #7c6cff; opacity: 1; }
    .tile-unhide svg { width: 15px; height: 15px; }
    .hidden-toggle.on { background: #7c6cff; color: #fff; border-color: #7c6cff; }
    .hidden-toggle.on:hover { background: #6a5aef; }
    /* ⊘ Hide scope popover (floated over the overlay). */
    .hide-menu { position: fixed; z-index: 2147483647; width: 320px; max-width: 92vw;
      background: #1b1b20; border: 1px solid #34343c; border-radius: 12px; padding: 8px;
      box-shadow: 0 14px 44px rgba(0,0,0,.55); }
    .hm-h { color: #9a9aa2; font-size: 12px; padding: 6px 8px 8px; }
    .hm-opt { display: block; width: 100%; text-align: left; background: transparent; border: none;
      border-radius: 8px; padding: 8px 10px; margin-bottom: 2px; cursor: pointer; font-family: inherit; }
    .hm-opt:hover { background: #26262c; }
    .hm-opt.rec { background: rgba(124,108,255,.16); box-shadow: inset 0 0 0 1px rgba(124,108,255,.5); }
    .hm-t { display: block; font-size: 13px; font-weight: 600; color: #e8e8ea; }
    .hm-s { display: block; font-size: 11px; color: #9a9aa2; margin-top: 1px;
      font-family: ui-monospace, SFMono-Regular, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .empty { padding: 60px 0; text-align: center; color: #9a9aa2; width: 100%; }
    .wrap.fs .empty { margin-top: var(--bar-h, 0px); } /* it names a button on the bar */
    .lb { position: fixed; inset: 0; z-index: 2147483647; background: rgba(8,8,10,.94);
      display: none; align-items: center; justify-content: center; }
    .lb.open { display: flex; }
    .lb .status { position: fixed; top: 64px; z-index: 5; }
    .lb-img, .lb-video { max-width: 92vw; max-height: 88vh; object-fit: contain; border-radius: 6px;
      box-shadow: 0 12px 60px rgba(0,0,0,.6); }
    /* The big view shows one of the two: the picture, or a video with its native controls. The
       video sits above the prev/next click bands, which would otherwise swallow the play and
       fullscreen buttons at its edges, and stops short of the filmstrip, which would cover its
       control bar whenever the pointer moves. */
    .lb-video, .lb.lb-is-video .lb-img { display: none; }
    .lb.lb-is-video .lb-video { display: block; position: relative; z-index: 2; max-height: calc(100vh - 200px); }
    /* Fit-width reading: the page fills the width and the lightbox scrolls vertically for a
       tall page (manga/comic/scan) instead of shrinking it to fit. The chrome (arrows, close,
       counter, filmstrip, buttons) switches to position:fixed so it stays pinned while the
       image scrolls under it. */
    .lb.lb-fit { align-items: flex-start; overflow-y: auto; overflow-x: hidden; }
    .lb.lb-fit .lb-img { width: min(96vw, 1200px); max-width: none; max-height: none; height: auto;
      object-fit: fill; border-radius: 0; margin: 8px auto 88px; }
    /* Fit width is for reading a tall page; a video keeps its whole frame and control bar on screen. */
    .lb.lb-fit.lb-is-video { align-items: center; overflow-y: hidden; }
    .lb.lb-fit .lb-close, .lb.lb-fit .lb-dl, .lb.lb-fit .lb-fit-btn,
    .lb.lb-fit .lb-slideshow, .lb.lb-fit .lb-nav, .lb.lb-fit .lb-strip { position: fixed; }
    .lb-nav { position: absolute; top: 0; bottom: 0; width: 16vw; display: flex; align-items: center;
      cursor: pointer; color: #fff; font-size: 40px; opacity: .4; user-select: none; }
    .lb-nav:hover { opacity: 1; }
    .lb-prev { left: 0; justify-content: flex-start; padding-left: 20px; }
    .lb-next { right: 0; justify-content: flex-end; padding-right: 20px; }
    .lb-counter { color: #fff; font-size: 13px; white-space: nowrap; opacity: .92; font-variant-numeric: tabular-nums; }
    .lb-close { position: absolute; top: 10px; right: 16px; font-size: 34px; line-height: 1;
      cursor: pointer; color: #fff; opacity: .75; width: 44px; height: 44px; display: flex;
      align-items: center; justify-content: center; z-index: 5; }
    .lb-close:hover { opacity: 1; }
    .lb-dl { position: absolute; top: 16px; right: 70px; width: 40px; height: 40px; z-index: 4;
      cursor: pointer; color: #fff; background: rgba(20,20,24,.7); border: none; border-radius: 10px;
      opacity: .85; display: flex; align-items: center; justify-content: center; }
    .lb-dl:hover { opacity: 1; background: #7c6cff; }
    .lb-dl svg { width: 20px; height: 20px; }
    .lb-fit-btn { position: absolute; top: 16px; right: 124px; width: 40px; height: 40px; z-index: 4;
      cursor: pointer; color: #fff; background: rgba(20,20,24,.7); border: none; border-radius: 10px;
      opacity: .85; display: flex; align-items: center; justify-content: center; }
    .lb-fit-btn:hover { opacity: 1; background: #7c6cff; }
    .lb-fit-btn.on { opacity: 1; background: #7c6cff; }
    .lb-fit-btn svg { width: 20px; height: 20px; }
    .lb-strip { position: absolute; left: 0; right: 0; bottom: 0; z-index: 3;
      display: flex; gap: 8px; align-items: center; justify-content: center;
      padding: 12px 14px 14px; overflow-x: auto; overflow-y: hidden;
      background: linear-gradient(to top, rgba(8,8,10,.92), rgba(8,8,10,.5) 65%, rgba(8,8,10,0));
      opacity: 1; transition: opacity .25s ease; scrollbar-width: thin; }
    .lb-strip.is-hidden { opacity: 0; pointer-events: none; }
    .lb-strip::-webkit-scrollbar { height: 8px; }
    .lb-strip::-webkit-scrollbar-thumb { background: rgba(120,120,130,.6); border-radius: 4px; }
    .lb-thumb { flex: 0 0 auto; height: 60px; width: auto; max-width: 110px; object-fit: cover;
      border-radius: 6px; cursor: pointer; display: block; opacity: .5;
      border: 2px solid transparent; transition: opacity .12s, border-color .12s; }
    .lb-thumb:hover { opacity: .85; }
    .lb-thumb.is-active { opacity: 1; border-color: #7c6cff; }
    .lb-slideshow { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 4;
      display: flex; align-items: center; gap: 10px; max-width: 92vw;
      background: rgba(20,20,24,.72); border-radius: 22px; padding: 5px 14px;
      opacity: 1; transition: opacity .25s ease; }
    .lb-slideshow.is-hidden { opacity: 0; }
    /* Faded under a resting pointer, it still takes the click: skipping clip after clip without
       moving the mouse must not land on the backdrop, which closes the view. */
    .lb-slideshow.is-hidden:not(:hover) { pointer-events: none; }
    /* Too narrow for the pill beside the corner buttons (Fit width, Download, close): it goes under them. */
    @media (max-width: 860px) {
      .lb-slideshow { top: 64px; }
      .lb .status { top: 120px; }
    }
    .lb-play, .lb-skip { flex: 0 0 auto; width: 30px; height: 30px; cursor: pointer; color: #fff; background: transparent;
      border: none; border-radius: 50%; opacity: .9; display: flex; align-items: center; justify-content: center; }
    .lb-play:hover, .lb-skip:hover { opacity: 1; background: #7c6cff; }
    .lb-skip:disabled { opacity: .3; background: transparent; cursor: default; }
    .lb-play.on { opacity: 1; background: #7c6cff; }
    .lb-play svg, .lb-skip svg { width: 16px; height: 16px; }
    .lb-secs { display: flex; align-items: center; gap: 4px; color: #cfcfd6; font-size: 12px; white-space: nowrap; }
    .lb-secs-in { width: 42px; background: #131318; color: #e8e8ea; border: 1px solid #34343c;
      border-radius: 6px; padding: 3px 6px; font: inherit; font-size: 12px; text-align: right;
      font-variant-numeric: tabular-nums; }
    .lb-secs-in:focus { outline: none; border-color: #7c6cff; }
    /* A picture slide has the seconds it stays; a video slide has what follows it and its speed. */
    .lb-autonext, .lb-rate, .lb:not(.lb-is-video) .lb-skip, .lb.lb-is-video .lb-secs { display: none; }
    .lb.lb-is-video .lb-autonext { display: inline-flex; align-items: center; gap: 6px; }
    .lb.lb-is-video .lb-rate { display: block; }
    .lb-autonext, .lb-rate { background: #26262c; color: #e8e8ea; border: 1px solid #34343c;
      border-radius: 14px; padding: 5px 10px; font: inherit; font-size: 12px; line-height: 1.2;
      cursor: pointer; white-space: nowrap; }
    .lb-autonext:hover, .lb-rate:hover { background: #34343c; }
    .lb-autonext.on { background: #7c6cff; border-color: #7c6cff; color: #fff; }
    .lb-autonext svg { width: 14px; height: 14px; }
    /* Phone width: the longer languages' words would push the count out of the pill. */
    @media (max-width: 480px) { .lb-autonext span { display: none; } }
    `;
  }

  function applyStylesheet() {
    OBR.adoptStyles(root, css());
  }

  /* -------------------------------------------------- build */
  function build() {
    if (built) return;
    ({ host, root } = OBR.makeShadowHost('obr-gallery-host'));

    wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = `
      <div class="bar">
        <!-- View cluster, leading the bar: the PRIMARY mode switch (Text ⇄ Images, the
             same control the reader carries), then the gallery's own layout sub-switch
             (Wall ⇄ Ordered) + its column-count Size, grouped right beside it — the
             layout is a sub-mode of Images, so it sits under the mode switch, not off in
             a corner. A divider sets this "how it's shown" cluster off from the rest. -->
        <span class="seg" role="group" aria-label="${OBR.t('galleryReadingModeGroup')}">
          <button class="seg-btn switch" data-act="text" title="${OBR.t('gallerySwitchToReaderTitle')}">${ICON_BOOK}<span>${OBR.t('galleryModeText')}</span></button>
          <button class="seg-btn is-active" data-act="images" aria-current="true" title="${OBR.t('galleryCurrentModeTitle')}">${ICON_IMAGES}<span>${OBR.t('galleryModeImages')}</span></button>
        </span>
        <span class="seg layout" role="group" aria-label="${OBR.t('galleryLayoutGroup')}">
          <button class="seg-btn lay-wall is-active" data-lay="wall" aria-current="true" title="${OBR.t('galleryLayoutWallTitle')}">${GRID_ICON}<span>${OBR.t('galleryLayoutWall')}</span></button>
          <button class="seg-btn lay-ordered" data-lay="ordered" aria-current="false" title="${OBR.t('galleryLayoutOrderedTitle')}">${ROWS_ICON}<span>${OBR.t('galleryLayoutOrdered')}</span></button>
        </span>
        <label>${OBR.t('gallerySizeLabel')} <input type="range" class="range" min="2" step="1" aria-label="${OBR.t('gallerySizeAria')}"></label>
        <span class="seg kind" hidden role="group" aria-label="${OBR.t('galleryKindTitle')}">
          <button class="seg-btn" data-kind="images" aria-label="${OBR.t('galleryKindImages')}">${ICON_IMAGES}</button>
          <button class="seg-btn" data-kind="videos" aria-label="${OBR.t('galleryKindVideos')}">${VIDEO_ICON}</button>
        </span>
        <button class="btn play-all" hidden aria-pressed="false"><span class="icon">${PLAY_LIST_ICON}</span><span class="lbl"></span></button>
        <span class="sep"></span>
        <label class="selall"><input type="checkbox" class="selall-cb"> ${OBR.t('gallerySelectAll')}</label>
        <span class="selcount">${OBR.t('gallerySelectedCount', ['0'])}</span>
        <button class="btn dl-sel" disabled>${DL_ICON}<span>${OBR.t('galleryDownload')}</span></button>
        <button class="btn dl-zip" disabled>${DL_ICON}<span>${OBR.t('galleryZip')}</span></button>
        <button class="btn rescan icon-only" title="${OBR.t('galleryLoadAllTitle')}">${RESCAN_ICON}<span class="vh">${OBR.t('galleryLoadAll')}</span></button>
        <button class="btn autoscroll icon-only" aria-pressed="false" title="${OBR.t('galleryAutoScrollTitle')}"><span class="icon">${PLAY_ICON}</span><span class="lbl vh">${OBR.t('galleryAutoScroll')}</span></button>
        <label class="autospeed" title="${OBR.t('galleryAutoScrollSpeedTitle')}"><input type="number" class="autospeed-in" min="20" max="400" step="10" aria-label="${OBR.t('galleryAutoScrollSpeedAria')}"> ${OBR.t('gallerySpeedUnit')}</label>
        <button class="btn next-row icon-only" hidden title="${OBR.t('galleryNextRowTitle')}" aria-label="${OBR.t('galleryNextRowTitle')}">${NEXT_ROW_ICON}</button>
        <button class="btn hidden-toggle" aria-pressed="false" style="display:none" title="${OBR.t('galleryShowFilteredTitle')}"><span class="icon">${EYE_ICON}</span><span class="lbl"></span></button>
        <button class="btn undo-hide" style="display:none" title="${OBR.t('galleryUndoHideTitle')}">${OBR.t('galleryUndo')}</button>
        <span class="status" role="status"></span>
        <!-- One group, so a wrap moves Report / Settings / Close together and Close (Esc) never
             lands alone at the start of a new row. margin-left:auto keeps it at the right end. -->
        <span class="end">
          <button class="btn fullscreen icon-only"></button>
          <button class="btn report icon-only" data-act="report" title="${OBR.t('galleryReportTitle')}" aria-label="${OBR.t('galleryReportTitle')}">${ALERT_ICON}</button>
          <button class="btn settings icon-only" data-act="settings" title="${OBR.t('gallerySettingsTitle')}" aria-label="${OBR.t('gallerySettingsTitle')}">${GEAR_ICON}</button>
          <button class="btn close" data-act="close">${OBR.t('galleryClose')}</button>
        </span>
      </div>
      <div class="scroll"><div class="grid"></div></div>
      <span class="pos" hidden aria-hidden="true"><span class="pos-n"></span><span class="pos-dot"></span></span>
      <div class="prog" hidden><div class="prog-fill"></div></div>
      <div class="lb">
        <span class="lb-close">&times;</span>
        <button class="lb-fit-btn" aria-pressed="false" title="${OBR.t('galleryLightboxFitWidthTitle')}">${FIT_ICON}</button>
        <button class="lb-dl" title="${OBR.t('galleryLightboxDownloadTitle')}">${DL_ICON}</button>
        <div class="lb-slideshow">
          <button class="lb-play" aria-pressed="false" title="${OBR.t('gallerySlideshowStartTitle')}">${PLAY_ICON}</button>
          <label class="lb-secs" title="${OBR.t('gallerySlideSecondsTitle')}"><input type="number" class="lb-secs-in" min="1" max="30" step="1" aria-label="${OBR.t('gallerySlideSecondsAria')}"> ${OBR.t('gallerySecondsUnit')}</label>
          <button class="lb-skip lb-skip-prev" title="${OBR.t('galleryPrevVideoTitle')}" aria-label="${OBR.t('galleryPrevVideoTitle')}">${PREV_VIDEO_ICON}</button>
          <button class="lb-skip lb-skip-next" title="${OBR.t('galleryNextVideoTitle')}" aria-label="${OBR.t('galleryNextVideoTitle')}">${NEXT_VIDEO_ICON}</button>
          <button class="lb-autonext" aria-pressed="false" title="${OBR.t('galleryAutoNextTitle')}">${PLAY_LIST_ICON}<span>${OBR.t('galleryAutoNext')}</span></button>
          <select class="lb-rate" title="${OBR.t('galleryVideoSpeedTitle')}" aria-label="${OBR.t('galleryVideoSpeedTitle')}">${VIDEO_RATES.map((r) => `<option value="${r}">${r}×</option>`).join('')}</select>
          <span class="lb-counter"></span>
        </div>
        <div class="lb-nav lb-prev">&#8249;</div>
        <img class="lb-img" alt="">
        <video class="lb-video" controls playsinline></video>
        <div class="lb-nav lb-next">&#8250;</div>
        <div class="lb-strip is-hidden" aria-label="${OBR.t('galleryThumbnailsAria')}"></div>
      </div>`;
    root.appendChild(wrap);

    gridEl = wrap.querySelector('.grid');
    scrollerEl = wrap.querySelector('.scroll');
    rangeEl = wrap.querySelector('.range');
    autoSpeedEl = wrap.querySelector('.autospeed-in');
    lbEl = wrap.querySelector('.lb');
    lbEl.tabIndex = -1;
    lbImg = wrap.querySelector('.lb-img');
    lbVideo = wrap.querySelector('.lb-video');
    lbCounter = wrap.querySelector('.lb-counter');
    lbStrip = wrap.querySelector('.lb-strip');
    lbSecsEl = wrap.querySelector('.lb-secs-in');
    lbControls = wrap.querySelector('.lb-slideshow');
    posEl = wrap.querySelector('.pos');
    posNumEl = wrap.querySelector('.pos-n');
    progEl = wrap.querySelector('.prog');
    progFillEl = wrap.querySelector('.prog-fill');

    // The two debounced numeric settings. Speed has no live-apply (autoStep reads it each
    // frame); slideshow seconds re-aims the running dwell. (The Size slider is its own thing —
    // it picks a column COUNT, not a px width; see syncSizeSlider / sizeFromSlider below.)
    speedSetting = makeNumSetting({ key: 'galleryAutoScrollSpeed', min: 20, max: 400, fallback: 60, field: autoSpeedEl });
    slideSecsSetting = makeNumSetting({ key: 'gallerySlideSeconds', min: 1, max: 30, fallback: 3, field: lbSecsEl, applyLive: applySlideSecsLive });
    lbRateEl = wrap.querySelector('.lb-rate');
    rateSetting = makeNumSetting({ key: 'galleryVideoRate', min: VIDEO_RATES[0], max: VIDEO_RATES[VIDEO_RATES.length - 1], fallback: 1, field: lbRateEl, applyLive: () => players().forEach(applyRate) });
    volumeSetting = makeNumSetting({ key: 'galleryVideoVolume', min: 0, max: 1, fallback: 1, applyLive: () => players().forEach(applySound) });

    // One capture-phase guard ahead of every button below, rather than a check inside each: the
    // gallery wires its listeners individually, and the failure this stops (a click on a stale
    // overlay after an extension reload) can arrive at any of them.
    host.addEventListener('click', (e) => {
      if (!OBR._ctxDead()) return;
      e.stopPropagation(); e.preventDefault();
      OBR._ctxLost(hardTeardown);
    }, true);
    // A click never leaves focus on a button, a checkbox or the Size slider. The grid and
    // lightbox keys skip a focused control so it can take Space (isFormFocused), so a control
    // that kept focus would turn the next Space into a second click (another download, a
    // selection toggled back), and a focused slider takes PageDown and the arrows for itself.
    // The slider gets this click from its label; a drag lets go on pointerup. Capture phase,
    // because many controls stop their click's propagation. Number fields keep focus for typing.
    wrap.addEventListener('click', (e) => {
      const c = e.target.closest('button, input[type="checkbox"], input[type="range"]');
      if (c) c.blur();
    }, true);
    wrap.querySelector('.close').addEventListener('click', close);
    fsBtn = wrap.querySelector('.fullscreen');
    fsBtn.addEventListener('click', () => OBR.toggleFullscreen(syncFs));
    // The button follows full screen however it changed: its own click, the reader's F, or Esc.
    document.addEventListener('fullscreenchange', () => { if (active) OBR.refreshWindowFs(syncFs); });
    wrap.querySelector('.settings').addEventListener('click', () => { if (OBR.openOptions) OBR.openOptions(OBR.normalizeHost(location.href)); });
    wrap.querySelector('.report').addEventListener('click', () => {
      if (OBR.reportBroken) OBR.reportBroken({
        source: 'gallery-toolbar', mode: 'images',
        imageCount: OBR._imageCount ? OBR._imageCount() : undefined,
      });
    });
    wrap.querySelector('.switch').addEventListener('click', () => {
      close({ suppress: false }); // mode switch — still reading, not dismissing
      if (OBR.open) OBR.open(); // switch to the text reader
    });
    wrap.querySelector('.lb-close').addEventListener('click', (e) => { e.stopPropagation(); closeLightbox(); });
    wrap.querySelector('.lb-prev').addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
    wrap.querySelector('.lb-next').addEventListener('click', (e) => { e.stopPropagation(); step(1); });
    lbEl.addEventListener('click', (e) => {
      // The video's native controls report the <video> itself as the target.
      if (e.target !== lbImg && e.target !== lbVideo && !lbStrip.contains(e.target) && !lbControls.contains(e.target)) closeLightbox();
    });
    // A slideshow on a video slide moves on when the video ends. lbVideo plays only the current
    // slide, so an `ended` is always the current one's; the slideshow may have stopped since.
    lbVideo.addEventListener('ended', () => { if (!slideOn) playNextLarge(); else if (waitsForEnd(lightboxIndex)) advanceSlide(); });
    // A video that will not load would hold either one forever: the slideshow gives it the normal
    // dwell, auto-next goes straight on, the way the user was going.
    lbVideo.addEventListener('error', () => {
      if (!lbVideo.getAttribute('src')) return;
      if (!slideOn) return void playNextLarge(lbDir);
      if (!waitsForEnd(lightboxIndex)) return;
      clearTimeout(slideTimer); slideTimer = setTimeout(advanceSlide, slideDwellMs());
    });
    watchVideoPrefs(lbVideo);
    // Focus goes back at once, as with the speed menu below.
    kindEl = wrap.querySelector('.kind');
    for (const b of kindEl.children) b.addEventListener('click', () => setKind(b.dataset.kind === kind ? 'all' : b.dataset.kind));
    wrap.querySelector('.play-all').addEventListener('click', togglePlayAll);
    scrollerEl.addEventListener('scrollend', () => { arriving = false; });
    wrap.querySelector('.lb-skip-prev').addEventListener('click', (e) => { e.stopPropagation(); skipVideo(-1); });
    wrap.querySelector('.lb-skip-next').addEventListener('click', (e) => { e.stopPropagation(); skipVideo(1); });
    wrap.querySelector('.lb-autonext').addEventListener('click', (e) => { e.stopPropagation(); setAutoNext(!nextOn()); });
    // Focus goes back at once: a focused menu would keep Space, the arrows and A for itself.
    lbRateEl.addEventListener('change', () => { rateSetting.set(parseFloat(lbRateEl.value)); lbRateEl.blur(); });
    lbEl.addEventListener('mousemove', revealChrome);         // show controls + filmstrip on activity, fade when idle
    lbStrip.addEventListener('mouseenter', pinChrome);        // keep visible while hovering the strip...
    lbStrip.addEventListener('mouseleave', revealChrome);
    lbControls.addEventListener('mouseenter', pinChrome);     // ...or the top controls (e.g. editing the seconds)
    lbControls.addEventListener('mouseleave', revealChrome);
    lbControls.addEventListener('focusin', pinChrome);        // don't fade the controls out from under a focused field
    lbControls.addEventListener('focusout', revealChrome);
    wrap.querySelector('.lb-play').addEventListener('click', (e) => { e.stopPropagation(); toggleSlideshow(); });
    // Slideshow seconds: live while typing (setLive re-aims the running dwell; the field
    // isn't normalized so a partial entry like "1" before "12" isn't clobbered), clamp +
    // persist on change.
    lbSecsEl.addEventListener('input', () => slideSecsSetting.setLive(parseInt(lbSecsEl.value, 10)));
    lbSecsEl.addEventListener('change', () => slideSecsSetting.set(parseInt(lbSecsEl.value, 10)));

    // Size: pick a column count. Apply live + debounce-persist on every input tick (dragging
    // fires `input` dozens of times/sec — a raw save-per-tick would spam chrome.storage.sync
    // and race its own read-modify-write). Flush on release/change.
    rangeEl.addEventListener('input', sizeFromSlider);
    // Finish the drag: flush the pending persist so the final count lands in storage right
    // away (a reopen reads it), and drop focus so Page/Home/End/space drive the gallery
    // scroll again instead of nudging the slider value.
    rangeEl.addEventListener('pointerup', () => { flushSize(); rangeEl.blur(); });
    rangeEl.addEventListener('change', flushSize); // keyboard arrows / programmatic set

    wrap.querySelector('.lay-wall').addEventListener('click', () => setLayout(false));
    wrap.querySelector('.lay-ordered').addEventListener('click', () => setLayout(true));
    wrap.querySelector('.lb-fit-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleFit(); });
    wrap.querySelector('.hidden-toggle').addEventListener('click', () => toggleReveal());
    wrap.querySelector('.undo-hide').addEventListener('click', () => undoLastHide());
    // The ⊘ Hide scope popover, floated over the overlay (position:fixed → viewport coords).
    hideMenuEl = document.createElement('div');
    hideMenuEl.className = 'hide-menu';
    hideMenuEl.style.display = 'none';
    wrap.appendChild(hideMenuEl);
    // Close it on any click outside the menu (composedPath crosses the shadow boundary), and on
    // a grid scroll (a fixed popover would otherwise detach from its anchor tile).
    document.addEventListener('click', (e) => {
      if (!hideMenuOpen()) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(hideMenuEl) === -1) closeHideMenu();
    }, true);
    wrap.querySelector('.rescan').addEventListener('click', () => hydratePage(true));
    wrap.querySelector('.autoscroll').addEventListener('click', () => toggleAutoScroll());
    wrap.querySelector('.next-row').addEventListener('click', () => {
      stepRow(1);
      steerUntil = 0; showBar(); // no direction: the bar stays up for the next press
    });
    // Typing in the speed field applies live (autoStep reads settings each frame); persist
    // on change (blur / Enter / spinner) so a multi-keystroke entry isn't saved per keystroke.
    autoSpeedEl.addEventListener('input', () => speedSetting.setLive(parseInt(autoSpeedEl.value, 10)));
    autoSpeedEl.addEventListener('change', () => speedSetting.set(parseInt(autoSpeedEl.value, 10)));
    // Enter is done typing: a box that kept focus would hold the bar up for the rest of the scroll.
    autoSpeedEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') autoSpeedEl.blur(); });
    scrollerEl.addEventListener('scroll', onScrollerScroll, { passive: true });
    // Tiles decoding to their real height, a relayout and a viewport resize move the position
    // without a scroll event; the grid's and the scroller's boxes catch the ones that change the
    // grid's height or the window (a tile growing in a shorter Wall column waits for a scroll).
    const progObserver = new ResizeObserver(scheduleProgress);
    progObserver.observe(gridEl); progObserver.observe(scrollerEl);
    // Any real user scroll gesture takes over: cancel hands-free auto-scroll. Listen on
    // wheel/touchmove (user-gesture-only) NOT scroll — our own scrollTop writes fire scroll.
    scrollerEl.addEventListener('wheel', () => { if (autoScroll) stopAutoScroll(); }, { passive: true });
    scrollerEl.addEventListener('touchmove', () => { if (autoScroll) stopAutoScroll(); }, { passive: true });
    wireBar();
    // Re-lay-out on viewport resize when the column count changes. Anchor the
    // topmost visible tile (keepScroll) so a resize doesn't snap the wall to the
    // top — same reading-position protection as the column-width slider.
    addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!active || !built) return;
        OBR.refreshWindowFs(syncFs); // the browser's own full screen comes and goes with a resize
        // A tile player going fullscreen resizes the viewport; a re-layout would rebuild its tile
        // out from under it. Leaving fullscreen restores the size the layout was built for. The
        // shadow root's, not the document's: the full-screen button makes <html> the document's,
        // and that resize is one the grid must follow.
        if (root.fullscreenElement) return;
        fitBar();
        syncSizeSlider(); // the column ceiling (and the clamped count) move with the viewport
        if (!images.length) return;
        for (const im of images) if (im.pick) sizePick(im.pick);
        if (columnCount() !== renderedCols) relayoutActive(true);
        else if (ordered) rejustifyAll(); // same column count, new width — just resize Ordered tiles
      }, 150);
    });
    wrap.querySelector('.selall-cb').addEventListener('change', (e) => toggleSelectAll(e.target.checked));
    wrap.querySelector('.dl-sel').addEventListener('click', () => batchDownload(false));
    wrap.querySelector('.dl-zip').addEventListener('click', () => batchDownload(true));
    wrap.querySelector('.lb-dl').addEventListener('click', (e) => {
      e.stopPropagation();
      if (lightboxIndex >= 0) { const im = images[lightboxIndex]; downloadOne(im.full || im.url, lightboxIndex, im.video); }
    });

    applyStylesheet();
    built = true;
  }

  /* -------------------------------------------------- selection + download */
  function selectedUrls() {
    return images.map((im) => im.url).filter((u) => selected.has(u));
  }

  // One status line, one auto-clear timer. Writing a message CANCELS any pending clear:
  // the timers are scheduled by whoever wrote last, and without this a clear armed by an
  // earlier message wipes a later one mid-flight — hydration's 2.5s clear blanking a
  // download that is still running, which now matters because "Waiting for permission…"
  // can legitimately stay up for as long as someone takes to answer the prompt.
  let statusClear = 0;
  function setStatus(msg) {
    const el = wrap && wrap.querySelector('.status');
    if (el) el.textContent = msg || '';
    clearTimeout(statusClear);
    statusClear = 0;
  }
  function clearStatusIn(ms) { statusClear = setTimeout(() => setStatus(''), ms); }

  function updateSelUI() {
    if (!wrap) return;
    const n = selectedUrls().length;
    // "0 / 15 selected": the selection count also carries the gallery's image total.
    wrap.querySelector('.selcount').textContent = OBR.t('gallerySelectedCount', [n + ' / ' + images.length]);
    // Every change to the image set comes through here, and a tile added to a short Wall column
    // grows nothing the ResizeObserver watches, so the position's total is refreshed here too.
    scheduleProgress();
    const selBtn = wrap.querySelector('.dl-sel');
    const zipBtn = wrap.querySelector('.dl-zip');
    selBtn.disabled = busy || n === 0;
    zipBtn.disabled = busy || n === 0;
    selBtn.querySelector('span').textContent = n ? OBR.t('galleryDownloadCount', [String(n)]) : OBR.t('galleryDownload');
    zipBtn.querySelector('span').textContent = n ? OBR.t('galleryZipCount', [String(n)]) : OBR.t('galleryZip');
    const all = wrap.querySelector('.selall-cb');
    all.checked = images.length > 0 && n === images.length;
    all.indeterminate = n > 0 && n < images.length;
    updatePlayAllBtn(); // last: it fits the bar around the words above
  }

  function setSelected(url, on, tile) {
    if (on) selected.add(url); else selected.delete(url);
    if (tile) {
      tile.classList.toggle('sel', on);
      const cb = tile.querySelector('.check');
      if (cb) cb.checked = on;
    }
    updateSelUI();
  }

  function toggleSelectAll(on) {
    images.forEach((im) => (on ? selected.add(im.url) : selected.delete(im.url)));
    gridEl.querySelectorAll('.tile').forEach((tile) => {
      tile.classList.toggle('sel', on);
      const cb = tile.querySelector('.check');
      if (cb) cb.checked = on;
    });
    updateSelUI();
  }

  // Single download: the SW runs chrome.downloads.download (cross-origin OK). The
  // SW asks the user for the `downloads` permission the first time (resp.denied if
  // they decline). Returns the SW response so batch callers can tally results.
  // `downloads` is the permission NOT held at install, so the very first download anyone
  // makes is the one that meets the prompt — and therefore the likeliest to outlive its
  // worker. Retries on a dead channel for exactly that reason.
  function downloadOne(url, i, video) {
    const msg = { type: 'obr-download-one', url, filename: filenameFromUrl(url, i, video) };
    return sendSW(msg).then(async (resp) => {
      if (!resp) {
        setStatus(OBR.t('galleryWaitingPermission'));
        resp = await OBR.retryUntilAnswered(msg);
        if (resp && !resp.denied) setStatus(''); // answered: the wait message is done
        else if (!resp) clearStatusIn(6000);     // gave up waiting: let the message go
      }
      if (!resp || !resp.ok) {
        setStatus(OBR.t(resp && resp.denied ? 'galleryDownloadsPermissionNeeded' : 'galleryDownloadFailed'));
        clearStatusIn(6000);
      }
      return resp;
    });
  }

  async function batchDownload(asZip) {
    if (busy) return;
    // Selection identity is the displayed thumbnail (im.url); download the full-res variant.
    let items = images.filter((im) => selected.has(im.url));
    if (!items.length) return;
    // A ZIP holds pictures only: the worker hands each file back as a base64 message, and a
    // video's megabytes would ride in one. Selected videos are left out, and the status says so.
    const skipped = asZip ? items.filter((im) => im.video).length : 0;
    const skipNote = skipped ? OBR.t('galleryZipVideosSkipped', [String(skipped)]) : '';
    const withSkipped = (msg) => skipNote ? msg + ' · ' + skipNote : msg;
    if (skipped) {
      items = items.filter((im) => !im.video);
      if (!items.length) { setStatus(skipNote); clearStatusIn(6000); return; }
    }
    const urls = items.map((im) => im.full || im.url);
    busy = true;
    updateSelUI();
    setStatus(asZip ? OBR.t('galleryZipping') : OBR.t('galleryDownloading'));
    try {
      if (!asZip) {
        // Use each image's real index (not its position in the selected subset) so
        // fallback filenames (image-NNN) stay stable and meaningful. One permission
        // prompt covers the whole batch (later requests queue behind the first).
        const sent = await Promise.all(items.map((im) => downloadOne(im.full || im.url, images.indexOf(im), im.video)));
        const ok = sent.filter((r) => r && r.ok).length;
        const denied = sent.every((r) => r && r.denied);
        setStatus(ok ? OBR.t('gallerySentCount', [String(ok)])
          : OBR.t(denied ? 'galleryDownloadsPermissionNeeded' : 'galleryDownloadFailed'));
      } else {
        // Only remote pictures need the worker's host access.
        const resp = await OBR.askForPictures(urls, () => setStatus(OBR.t('galleryWaitingPermission')));
        if (resp && !resp.denied) setStatus(OBR.t('galleryZipping'));
        if (resp && resp.denied) { setStatus(withSkipped(OBR.t('galleryImageFetchPermissionNeeded'))); return; }
        const got = resp ? await OBR.fetchPictures(urls, (bytes, url, type) => ({ url, bytes, type })) : [];
        if (got.tooLarge) {
          const mb = String(Math.round(OBR.ZIP_MAX_BYTES / 1048576));
          setStatus(withSkipped(OBR.t('galleryZipTooLarge', [mb])));
          return;
        }
        const ok = got.filter(Boolean);
        if (!ok.length) {
          setStatus(withSkipped(OBR.t('galleryDownloadFailed')));
        } else {
          const names = uniquifyNames(ok.map((r, k) => filenameFromUrl(r.url, k, false, r.type)));
          const files = ok.map((r, k) => ({ name: names[k], bytes: r.bytes }));
          const zip = OBR._buildZip(files);
          OBR.saveBlob(new Blob([zip], { type: 'application/zip' }), 'images.zip');
          const failed = urls.length - ok.length;
          setStatus(withSkipped(failed ? OBR.t('galleryDoneSavedFailed', [String(ok.length), String(failed)]) : OBR.t('galleryDoneSaved', [String(ok.length)])));
        }
      }
    } catch (e) {
      setStatus(OBR.t('galleryDownloadFailed'));
    } finally {
      busy = false;
      updateSelUI();
      clearStatusIn(4000);
    }
  }

  /* -------------------------------------------------- render */
  const tiles = new WeakMap(); // images entry -> its tile
  // The waits before a picture that failed to load is asked for again. One failure is often passing:
  // a dropped connection, or a server turning away part of the burst a freshly opened grid sends.
  // The last wait outlasts a limit counted over several seconds.
  const RETRY_MS = [1000, 3000, 8000];
  // Make `img` ask for a picture the way the page's own <img> does; call it before setting src.
  // The referrer policy: a host that refuses requests naming another site has its <img>s marked
  // no-referrer, and an unmarked one gets a 403. The CORS mode: the browser does not share a
  // picture between two modes, and would download one the page already shows a second time.
  function askAs(img, im) {
    const { ref = '', cors = null } = im.ask || {}; // none for a CSS background or a <source>
    // A host can refuse the CORS request alone. Dropping the mode asks again at once, and is no retry:
    // a tile's own error listener, added after this one, does not hear of it.
    img.onerror = cors === null ? null : (e) => {
      e.stopImmediatePropagation();
      img.onerror = im.ask.cors = img.crossOrigin = null;
    };
    if (img.referrerPolicy === ref && img.crossOrigin === cors) return;
    img.removeAttribute('src'); // either change would ask again for the picture the big view is leaving
    img.referrerPolicy = ref;
    img.crossOrigin = cors;
  }
  // Show a picture in a tile or a filmstrip thumb in the size the page shows it, never the largest:
  // that is for a download, and the big view picks its own (bigFile). A picture the page has not loaded
  // yet is picked by the page's own rule, so whichever of the two asks first, the other shares the file.
  // Only where the page's slot is too narrow, and its file would be enlarged to fill a tile, is the slot
  // taken as wide as the tile needs: a file pixel for each CSS pixel, the line justifyRow draws too.
  function showSmall(img, im) {
    askAs(img, im);
    const pick = !im.shown && im.pick;
    if (!pick) return void (img.src = im.shown || im.url);
    pick.imgs.add(img);
    img.addEventListener('load', () => settlePick(img, im), { once: true });
    sizePick(pick);
    img.srcset = pick.srcset;
    if (pick.src) img.src = pick.src;
  }
  // Set how wide a picture still to load will be shown, for the grid's columns as they are now. Never
  // narrower than before: a wider file may be on its way, and a smaller one would be a second.
  function sizePick(pick) {
    const need = pick.need = Math.max(pick.need || 0, Math.ceil((scrollerEl.clientWidth - 24) / columnCount() / window.devicePixelRatio));
    const sizes = atLeast(pick.sizes, need);
    for (const el of pick.imgs) if (el.sizes !== sizes) el.sizes = sizes;
  }
  // Each width in the list: a function (its brackets one level deep), or a plain length.
  const atLeast = (sizes, px) => sizes.replace(/([\w-]+\((?:[^()]|\([^()]*\))*\)|[^\s,()]+)\s*(?=,|$)/g, `max($1, ${px}px)`);
  // The browser has picked: name that file alone, in the tile and the thumb both. Beside a srcset an
  // <img> picks again when the window widens, and measures as its slot, not its file (capWidthOf). All
  // three attributes go before the src comes back: left in place, the old measure sticks. The file is
  // still here, so nothing is asked for again.
  function settlePick(img, im) {
    if (im.shown) return;
    im.shown = img.currentSrc;
    for (const el of im.pick.imgs) {
      for (const name of ['src', 'srcset', 'sizes']) el.removeAttribute(name);
      el.src = im.shown;
    }
    im.pick = null;
  }
  // The tile for image `im`, now at index `i`. A relayout moves the tile an image has and never makes
  // it a second one: once an <img> is dropped the browser may free its picture before the replacement
  // asks for it, and then the whole grid is black until every picture downloads again. Only a video
  // being played in its tile is made anew, since a relayout turns it back into a still; the one a
  // "Play N videos" run is on moves too, and plays on (a video put back within the task never pauses).
  function tileFor(im, i) {
    let tile = tiles.get(im);
    if (tile && (!tile.classList.contains('is-player') || (chain && tile.contains(tileVideo)))) {
      tile.dataset.idx = i;
      tile.style.width = ''; // an Ordered row's; justifyRow sets it again
      if (im.pick) sizePick(im.pick); // the tiles may be wider now
      return tile;
    }
    tiles.set(im, tile = makeTile(im, i));
    return tile;
  }
  // Build one tile for image `im` at index `i` (its position in `images`). A hide renumbers the
  // tiles it keeps, so a handler reads the index off the tile.
  function makeTile(im, i) {
    const tile = document.createElement('a');
    tile.className = 'tile' + (selected.has(im.url) ? ' sel' : '');
    tile.dataset.idx = i; // stable anchor so a relayout can restore scroll position
    tile.href = im.url;
    tile.addEventListener('click', (e) => {
      // The browser keeps clicks on a player's control bar to itself, so one that gets here is on the
      // picture, and enlarges it like any other tile. A tap is what brings that bar up: left alone.
      if (tile.classList.contains('is-player') && e.pointerType === 'touch') return;
      e.preventDefault(); openLightbox(+tile.dataset.idx);
    });
    // A video tile is a still: its poster, else the first frame, until its badge makes it a
    // player (playInTile). With a poster, nothing of the file loads until then.
    const img = document.createElement(im.video ? 'video' : 'img');
    if (im.video) {
      img.muted = true;
      img.playsInline = true;
      img.preload = im.poster ? 'none' : 'metadata';
      if (im.poster) img.poster = im.poster;
    } else img.loading = 'lazy';
    if (im.w && im.h) { img.width = im.w; img.height = im.h; } // reserve the box before decode
    if (im.video) img.src = im.url; else showSmall(img, im);
    let tries = 0;
    img.addEventListener('error', () => {
      // A picture gets its retries before its tile goes. A closed gallery asks for nothing, nor does a
      // tile whose entry is gone: a reopen or a hide made another for the picture, with its own retries.
      if (!im.video && tries < RETRY_MS.length) {
        tile.classList.add('retrying');
        setTimeout(() => { if (active && collected.includes(im)) showSmall(img, im); }, RETRY_MS[tries++]);
        return;
      }
      // In the Ordered layout, removing a tile frees width its row was justified around —
      // re-justify (or drop an emptied row) so the row doesn't keep a permanent gap.
      const row = tile.parentElement && tile.parentElement.classList.contains('row') ? tile.parentElement : null;
      selected.delete(im.url);
      tiles.delete(im); // a relayout tries the picture again
      const wasUp = tile.isConnected; // a tile a hide or a relayout took away has no say in what the grid shows
      tile.remove();
      if (row) { if (row.children.length) justifyRow(row); else row.remove(); }
      if (wasUp && !gridEl.querySelector('.tile')) { // none is left: say so, or the grid is just black
        gridEl.innerHTML = '';
        renderEmpty('galleryNothingLoaded');
        scheduleProgress();
      }
      updateSelUI();
      if (img === tileVideo) playNextTile(tile, true); // a file that will not play: the run goes on
    });
    // Ordered layout sizes each tile from the image's aspect ratio; a lazy/late image collected
    // with unknown dimensions (w/h = 0) used the fallback aspect, so patch its real size on decode
    // and re-justify just that row (bounded — once per unknown-size image, no earlier row moves).
    img.addEventListener(im.video ? 'loadedmetadata' : 'load', () => {
      tile.classList.remove('retrying');
      // Also re-justify once when the decoded picture is narrower than its tile: justifyRow caps a
      // tile at its picture's own pixels, which are unknown until now.
      const nw = im.video ? img.videoWidth : img.naturalWidth, nh = im.video ? img.videoHeight : img.naturalHeight;
      const patch = (!im.w || !im.h) && nw && nh;
      if (patch) { im.w = nw; im.h = nh; }
      const row = tile.parentElement && tile.parentElement.classList.contains('row') ? tile.parentElement : null;
      const cap = capWidthOf(tile);
      if (ordered && row && (patch || (cap && cap + TILE_BORDER < parseFloat(tile.style.width)))) justifyRow(row);
    });
    tile.appendChild(img);
    if (im.video) {
      const badge = document.createElement('button');
      badge.className = 'tile-play';
      badge.title = OBR.t('galleryPlayHereTitle');
      badge.innerHTML = PLAY_ICON;
      badge.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); playInTile(tile, img); });
      tile.appendChild(badge);
      const open = document.createElement('button');
      open.className = 'tile-ctl tile-open';
      open.title = OBR.t('galleryOpenLargeTitle');
      open.innerHTML = EXPAND_ICON;
      open.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openLightbox(+tile.dataset.idx); });
      tile.appendChild(open);
    }

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'tile-ctl check';
    cb.checked = selected.has(im.url);
    cb.title = OBR.t('gallerySelectTile');
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', (e) => setSelected(im.url, e.target.checked, tile));
    tile.appendChild(cb);

    const dl = document.createElement('button');
    dl.className = 'tile-ctl tile-dl';
    dl.title = OBR.t('galleryDownload');
    dl.innerHTML = DL_ICON;
    dl.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); downloadOne(im.full || im.url, +tile.dataset.idx, im.video); });
    tile.appendChild(dl);

    const hb = document.createElement('button');
    hb.className = 'tile-ctl tile-hide';
    hb.title = OBR.t('galleryHide');
    hb.innerHTML = HIDE_ICON;
    hb.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openHideMenu(im, hb); });
    tile.appendChild(hb);

    if (im.hidden) { // shown only while peeking (revealHidden): mark it + offer to un-hide
      tile.classList.add('tile-is-hidden');
      // An auto-hidden (avatar-filter) image un-hides via a per-image '+' allow entry, which
      // needs an http(s) target — a data: avatar (rare) gets no button (Options toggle remains).
      const canUnhide = !im.auto || (OBR.hiddenTarget && OBR.hiddenTarget(im.url));
      if (canUnhide) {
        const uh = document.createElement('button');
        uh.className = 'tile-unhide';
        uh.innerHTML = EYE_ICON + '<span>' + OBR.t('galleryUnhide') + '</span>';
        uh.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); unhideImage(im); });
        tile.appendChild(uh);
      }
    }
    return tile;
  }

  // Turn a video tile into a player with the browser's own controls, playing with sound (the
  // badge click is the gesture Chrome wants; a refused play retries muted). The tile drops its
  // link, whose activation would otherwise navigate to the file on a tap; a click on the picture,
  // or the "open large" button, reaches the big view.
  // Starting one hands it the slot; what that does to the tiles already playing is the
  // galleryOtherVideos setting: 'pause' them, 'mute' them (they keep playing, one is heard), or
  // 'play' (left alone, sound and all).
  let tileVideo = null; // the tile player that was started, resumed or unmuted last
  const ownPlay = new WeakSet(); // tiles whose `play` event from playInTile's own play() is still queued
  // Players this code silenced, which get their sound back on a claim: a tile playing on behind
  // another ('mute'), and one Chrome would only start muted.
  const autoMuted = new WeakSet();
  function playInTile(tile, video) {
    if (!tile.classList.contains('is-player')) {
      tile.classList.add('is-player');
      tile.removeAttribute('href');
      const badge = tile.querySelector('.tile-play');
      if (badge) badge.remove();
      video.controls = true;
      video.preload = 'auto';
      // Claimed below as well as on `play`: the event is queued while `paused` flips at once, so another
      // tile, the big view or a close could otherwise act before this tile is the one they act on.
      // The listener covers a resume from the player's own controls. The event the play() below
      // queues is skipped: it can run after another tile has already taken over, and claiming then
      // would take the slot (and in mute mode the sound) back from the tile just started. A queued
      // `play` from a resume can be just as late, so one that finds the tile paused again is ignored.
      video.addEventListener('play', () => {
        if (ownPlay.delete(video)) return;
        if (!video.paused) claimTile(video);
      });
      applyRate(video);
      watchVideoPrefs(video);
      video.addEventListener('ended', () => { if (video === tileVideo) playNextTile(tile); });
      // No enlarge cursor over Chrome's control bar, 72px at the bottom, whose clicks do not enlarge.
      video.addEventListener('mousemove', (e) => {
        video.style.cursor = video.getBoundingClientRect().bottom - e.clientY < 72 ? 'default' : '';
      });
    }
    claimTile(video);
    startOwn(video).catch((e) => {
      // Retry muted only while this is still the tile in play: a retry that lands after a close,
      // the big view or another tile took over would start it again behind them.
      if (e && e.name === 'NotAllowedError' && tileVideo === video && active && lightboxIndex < 0) {
        autoMuted.add(video); video.muted = true; startOwn(video).catch(() => {});
      }
    });
    video.focus({ preventScroll: true }); // the badge that held focus is gone; Space should reach the player
  }
  function startOwn(video) {
    // play() queues a `play` event only when it flips `paused`; a refused play queues none.
    if (video.paused) ownPlay.add(video);
    return video.play().catch((e) => { ownPlay.delete(video); throw e; });
  }
  function claimTile(video) {
    const mode = settings.galleryOtherVideos;
    for (const v of tilePlayers()) {
      if (v === video || v.paused) continue;
      if (mode === 'mute') autoMuted.add(v);
      else if (mode !== 'play') v.pause();
    }
    autoMuted.delete(video);
    tileVideo = video;
    players().forEach(applySound);
  }

  /* ---- one setting for every video: speed, volume, mute ----
   * Every player, tile or big view, is set from `settings` (applyRate, applySound), and a change
   * made in any player's own controls becomes the setting and reaches the others (watchVideoPrefs).
   * What a player should read is always computable from here, so a value that differs is the
   * user's. The two are applied apart: a speed change must not put back a volume whose own event
   * is still queued. */
  function applyRate(video) {
    // The default too: loading a new file puts playbackRate back to defaultPlaybackRate.
    video.defaultPlaybackRate = video.playbackRate = settings.galleryVideoRate;
  }
  function applySound(video) {
    video.volume = settings.galleryVideoVolume;
    video.muted = settings.galleryVideoMuted || autoMuted.has(video);
  }
  const players = () => [lbVideo, ...tilePlayers()];
  function watchVideoPrefs(video) {
    video.addEventListener('ratechange', () => {
      const r = video.playbackRate;
      // A speed the menu does not list (another extension's) stays with that one video.
      if (r !== settings.galleryVideoRate && VIDEO_RATES.includes(r)) rateSetting.set(r);
    });
    video.addEventListener('volumechange', () => {
      const muted = video.muted, volume = video.volume; // read first: anything below may re-apply ours
      const theirs = muted !== (settings.galleryVideoMuted || autoMuted.has(video));
      if (theirs) {
        if (!muted) autoMuted.delete(video);
        if (settings.galleryVideoMuted !== muted) {
          settings.galleryVideoMuted = muted;
          OBR.saveSettings({ galleryVideoMuted: muted });
        }
        // Unmuting a tile that plays on behind another takes the sound from that one.
        if (!muted && video !== lbVideo && !video.paused) claimTile(video);
      }
      if (volume !== settings.galleryVideoVolume) volumeSetting.set(volume);
      else if (theirs) players().forEach(applySound);
    });
  }

  /* ---- "Play N videos": the grid's videos one after another, pictures skipped ----
   * A run plays each video in its tile and brings the next one into view. It ends after the last
   * video, on its button, on auto-scroll, and when a clip ends out of sight: whoever scrolled away
   * is looking at something else. Opening the big view on a video carries it over (nextOn). */
  const playable = (im) => !!im && !!im.video && !im.hidden;
  // The run's own scroll has not landed: a clip out of sight is then not one the user left. In a
  // background tab it does not move at all until the tab is back, and a very short clip outruns it.
  let arriving = false;
  const tileAt = (i) => gridEl.querySelector('.tile[data-idx="' + i + '"]');
  function inGridView(tile, whole) {
    const t = tile.getBoundingClientRect(), top = gridTop(), bottom = scrollerEl.getBoundingClientRect().bottom;
    return whole ? t.top >= top && t.bottom <= bottom : t.bottom > top && t.top < bottom;
  }
  function togglePlayAll() {
    if (chain) { stopChain(); pauseTiles(); return; }
    stopAutoScroll();
    pauseTiles();
    chain = true;
    updatePlayAllBtn();
    // From the first video on screen, else the first one further down, else the page's first.
    const at = images.map((im, i) => (playable(im) && tileAt(i) ? i : -1)).filter((i) => i >= 0);
    const seen = at.find((i) => inGridView(tileAt(i)));
    const below = at.find((i) => tileTop(tileAt(i)) >= scrollerEl.scrollTop);
    playTilesFrom(seen !== undefined ? seen : below !== undefined ? below : 0);
  }
  function playTilesFrom(i) {
    for (; i < images.length; i++) {
      const tile = playable(images[i]) ? tileAt(i) : null; // a file that failed has no tile left
      if (!tile) continue;
      arriving = !inGridView(tile, true) && 'onscrollend' in scrollerEl; // Chrome 114
      if (!inGridView(tile, true)) scrollGridToIndex(i, true);
      return void playInTile(tile, tile.querySelector('video'));
    }
    stopChain();
  }
  // The run's clip is over, or (`failed`) its file will not play and its tile is gone.
  function playNextTile(tile, failed) {
    if (!chain || !active || lightboxIndex >= 0) return;
    // In the browser's own full screen the next tile would play unseen behind the one that ended.
    if (!failed && (root.fullscreenElement || (!inGridView(tile) && !arriving))) return void stopChain();
    playTilesFrom(+tile.dataset.idx + 1);
  }
  function stopChain() {
    if (!chain) return;
    chain = false;
    updatePlayAllBtn();
    syncAutoNext();
  }
  function updatePlayAllBtn() {
    const btn = wrap && wrap.querySelector('.play-all');
    if (!btn) return;
    const n = images.filter(playable).length;
    btn.hidden = n < 2 && !chain;
    btn.classList.toggle('on', chain);
    btn.setAttribute('aria-pressed', chain ? 'true' : 'false');
    btn.querySelector('.icon').innerHTML = chain ? PAUSE_ICON : PLAY_LIST_ICON;
    btn.querySelector('.lbl').textContent = chain ? OBR.t('galleryAutoScrollStop') : OBR.t('galleryPlayAll', [String(n)]);
    btn.title = chain ? OBR.t('galleryPlayAllStopTitle') : OBR.t('galleryPlayAllTitle');
    fitBar();
  }
  // Words show only where they do not cost the bar another row; else the icon and tooltip stand for
  // them. The run button gives up its words first, then the layout switch, which does so only to
  // make room for the kind buttons. Measured, since every language needs a different width; whatever
  // changes how much the bar holds calls this after.
  function fitBar() {
    const btn = wrap.querySelector('.play-all'), lbl = btn.querySelector('.lbl'), bar = wrap.querySelector('.bar');
    const layout = wrap.querySelectorAll('.layout .seg-btn span');
    const drop = (n) => {
      btn.classList.toggle('icon-only', n > 0); lbl.classList.toggle('vh', n > 0);
      layout.forEach((w) => w.classList.toggle('vh', n > 1));
      return bar.offsetHeight;
    };
    const rows = (kindEl.hidden ? [0, 1] : [0, 1, 2]).map(drop);
    drop(rows.indexOf(Math.min(...rows))); // the fewest words dropped for the fewest rows
    measureBar();
  }

  function tilePlayers() { return gridEl ? gridEl.querySelectorAll('.tile.is-player video') : []; }
  // Pause every tile player. Needed where the overlay is only hidden (close) or covered (the big
  // view); a tile a re-layout removes from the page is paused by the browser.
  function pauseTiles() { for (const v of tilePlayers()) v.pause(); }
  // Where tile i's player stopped, for the big view to pick up from (0 if it never played or ended).
  function tileTime(i) {
    const v = gridEl && gridEl.querySelector('.tile.is-player[data-idx="' + i + '"] video');
    return v && !v.ended ? v.currentTime : 0;
  }

  function renderEmpty(key) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = OBR.t(key || 'galleryEmpty');
    gridEl.appendChild(e);
  }

  /* ---- JS masonry: columns we append into, never re-flowing placed tiles ---- */
  // The Size slider picks a COLUMN COUNT, not a px width — the columns are flex (`flex: 1 1 0`),
  // so within one count every width renders identically; only the count is visible. A count
  // slider makes every notch meaningful (a width slider wastes its whole low-count end on the
  // "2 columns" plateau). MIN_TILE caps how many columns fit, so the slider adapts per screen;
  // MAX_COLS caps it on a wide monitor, where MIN_TILE alone would offer 16 columns of postage stamps.
  const MIN_TILE = 140; // narrowest a tile may get before we stop offering more columns
  const MAX_COLS = 8;   // most columns the slider offers on any screen (matches the options page)
  const ORD_FALLBACK_ASPECT = 0.72; // w/h for unknown-dimension (lazy) images — portrait-ish
  const TILE_BORDER = 2;          // px — a tile's 1px border on each side (box-sizing: border-box)
  function maxCols() {
    const inner = ((scrollerEl && scrollerEl.clientWidth) || window.innerWidth) - 24; // .scroll padding; no width until it shows
    return Math.max(2, Math.min(MAX_COLS, Math.floor((inner + 12) / (MIN_TILE + 12))));
  }
  // Active-layout column setting + its slider floor. Wall spans 2..maxCols (a 2-up grid is the
  // biggest); Ordered spans 1..maxCols (1 = the single-page reading strip).
  function sizeKey() { return ordered ? 'galleryOrderedCols' : 'galleryColumns'; }
  function sizeLo() { return ordered ? 1 : 2; }
  function columnCount() {
    const lo = sizeLo();
    return Math.min(Math.max(lo, settings[sizeKey()] || (ordered ? 2 : 4)), maxCols());
  }
  // Reflect the stored count onto the slider for THIS screen + layout. The value is inverted so a
  // fuller bar = larger images = fewer columns; the floor moves with the layout (1 in Ordered).
  function syncSizeSlider() {
    if (!rangeEl) return;
    const mx = maxCols(), lo = sizeLo();
    rangeEl.min = lo;
    rangeEl.max = mx;
    rangeEl.value = lo + mx - columnCount();
  }
  // Slider moved: derive the count (inverse of syncSizeSlider), relayout if it changed, persist
  // the active-layout column setting AND the per-site pref.
  function sizeFromSlider() {
    const mx = maxCols(), lo = sizeLo();
    settings[sizeKey()] = Math.min(Math.max(lo, lo + mx - parseInt(rangeEl.value, 10)), mx);
    if (active && columnCount() !== renderedCols) relayoutActive(true);
    clearTimeout(sizePersistTimer);
    sizePersistTimer = setTimeout(() => { sizePersistTimer = null; persistSizeAndPref(); }, 400);
  }
  function flushSize() { if (!sizePersistTimer) return; clearTimeout(sizePersistTimer); sizePersistTimer = null; persistSizeAndPref(); }
  // Persist the active-layout column count globally (its default) and remember it (+ the layout)
  // for THIS site, so the host reopens the way you left it.
  function persistSizeAndPref() {
    OBR.saveSettings({ [sizeKey()]: settings[sizeKey()] });
    savePerSitePref();
  }
  function savePerSitePref() {
    // Store the RAW preference (settings[sizeKey()]), not the screen-clamped columnCount() — else
    // toggling layout on a narrow window would bake in a downgraded count that overrides the
    // preference on a wider screen. columnCount() re-clamps to the screen at render time.
    if (galleryHost && OBR.saveGalleryPref) OBR.saveGalleryPref(galleryHost, { ordered, cols: settings[sizeKey()] });
  }
  function columnPx(n) {
    const inner = (scrollerEl ? scrollerEl.clientWidth : 0) - 24;
    return Math.max(80, (inner - (n - 1) * 12) / n);
  }
  // Estimated rendered height of a tile, so we can append to the shortest column.
  // Uses the image's known aspect ratio; lazy images (size unknown) get a neutral
  // square estimate, which makes a run of them fill columns left-to-right (row order).
  function estHeight(im, px) {
    const ratio = im && im.w && im.h ? im.h / im.w : 1;
    return px * ratio + 14; // + border/caption slack
  }
  function buildColumns() {
    gridEl.innerHTML = '';
    const n = columnCount();
    cols = [];
    colHeights = new Array(n).fill(0);
    for (let c = 0; c < n; c++) {
      const col = document.createElement('div');
      col.className = 'col';
      gridEl.appendChild(col);
      cols.push(col);
    }
    renderedCols = n;
  }
  function placeTile(im, i) {
    const px = columnPx(cols.length);
    let idx = 0;
    for (let c = 1; c < colHeights.length; c++) if (colHeights[c] < colHeights[idx]) idx = c;
    cols[idx].appendChild(tileFor(im, i));
    colHeights[idx] += estHeight(im, px);
  }
  // In a window the grid starts below the bar, and every position in it is counted from the bar's
  // lower edge whether the bar is up or away. So a spot saved with it up is the same spot with it
  // away, and a picture put at the grid's top is never under it. In full screen the grid has the
  // whole window, and the bar passes over its top.
  let barH = 0;
  const barRoom = () => (wrap.classList.contains('fs') ? 0 : barH);
  const gridTop = () => scrollerEl.getBoundingClientRect().top + barRoom();
  const gridHeight = () => scrollerEl.clientHeight - barRoom();
  function measureBar() {
    const bar = wrap.querySelector('.bar');
    if (!bar.offsetHeight) return; // a closed gallery has no layout to measure
    wrap.style.setProperty('--sb-w', (scrollerEl.offsetWidth - scrollerEl.clientWidth) + 'px');
    const by = bar.offsetHeight - barH;
    if (!by) return;
    barH += by;
    wrap.style.setProperty('--bar-h', barH + 'px');
    // Away, it takes on another row unseen, so the pictures must not move for it.
    if (barRoom() && wrap.classList.contains('bar-off')) scrollerEl.scrollTop += by;
  }
  // Content-space top of a tile (independent of the current scrollTop).
  function tileTop(t) {
    return t.getBoundingClientRect().top - gridTop() + scrollerEl.scrollTop;
  }
  // Bring the tile at index i to (roughly) the middle of the grid viewport. Used when the
  // lightbox closes so paging through the big view carries the reading spot back to the wall —
  // the image you just looked at ends up on screen instead of the one you opened from.
  function scrollGridToIndex(i, smooth) {
    if (!active || i < 0 || !scrollerEl || !gridEl) return;
    const t = gridEl.querySelector('.tile[data-idx="' + i + '"]');
    if (!t) return; // tile not built yet (shouldn't happen — every image has one)
    const mid = tileTop(t) - Math.max(0, (gridHeight() - t.offsetHeight) / 2);
    if (smooth) steer(mid - scrollerEl.scrollTop); // a run of videos moves on; the big view's return keeps a place
    const glide = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    scrollerEl.scrollTo({ top: Math.max(0, mid), behavior: glide ? 'smooth' : 'instant' });
  }
  // Capture the topmost visible tile (by index) + its offset from the scroll top, so a rebuild
  // can restore the reading spot instead of snapping to the top. Layout-agnostic (reads .tile
  // data-idx), so Wall, Ordered, and a Wall<->Ordered switch all reuse it.
  function captureAnchor() {
    const a = { idx: -1, offset: 0 };
    if (!scrollerEl || !images.length) return a;
    const st = scrollerEl.scrollTop;
    let best = Infinity;
    gridEl.querySelectorAll('.tile').forEach((t) => {
      const d = Math.abs(tileTop(t) - st);
      if (d < best) { best = d; a.idx = +t.dataset.idx; a.offset = tileTop(t) - st; }
    });
    return a;
  }
  function restoreAnchor(a) {
    if (!a || a.idx < 0 || !scrollerEl) return;
    const t = gridEl.querySelector('.tile[data-idx="' + a.idx + '"]');
    if (t) scrollerEl.scrollTop = Math.max(0, tileTop(t) - a.offset);
  }

  /* ---- page scroll <-> grid position ----
   * The reader's rule (docs/reader.md), for pictures: the grid opens on the image the page is
   * scrolled to, and a close after the grid moved scrolls the page to the image the grid was
   * on, so a quit and a reopen land on the same tiles. A tile pairs with a live <img> by its
   * collected URL. */
  let openTopUrl = '';  // the tile at the grid's top once open() placed it ('' = an empty grid)
  let openTopOffset = 0; // ...and how far it was scrolled past
  let openBack = null;  // the close spot this open restored, if it restored one
  let closeSpot = null; // { url, offset, top }: the grid spot a page-syncing close left, and where
                        // on screen it left that image's live copy
  let openWhy = '', closeWhy = ''; // which way the last open and close went (debug line, _diagGallery)

  // The URLs an <img> loads as: its srcset candidates, else its src. Merges and URL hides pair a
  // tile with its image by these. Narrower than liveUrls, since either extra would pair different
  // pictures: a carousel can leave a lazy attribute stale, and a src beside a srcset can be a lazy
  // loader's placeholder that every image on the page shares.
  function loadedAs(img) {
    const own = OBR.srcsetUrls(img.srcset);
    return (own.length ? own : [img.getAttribute('src')]).filter(Boolean).map((u) => resolveUrl(u, location.href));
  }
  // Every URL a live <img> answers to. A tile keeps the URL collect() saw, and an image changes
  // its own as it loads: an unloaded srcset image is collected as its largest candidate, then
  // loads the one its sizes pick. Only the selected lazy URL belongs to this identity; other
  // lazy attributes can be stale URLs belonging to a different picture.
  function liveUrls(img, e) {
    const out = new Set();
    const add = (u) => { if (u) out.add(resolveUrl(u, location.href)); };
    if (e) add(e.url);
    add(img.currentSrc); add(img.getAttribute('src')); add(lazyAttrUrl(img));
    for (const u of OBR.srcsetUrls(img.srcset)) add(u);
    return out;
  }
  const pinned = (el) => OBR._pinned(el); // a sticky or fixed ancestor (settings.js)
  // The live <img> elements showing a gallery image, in page order, with their gallery entry.
  function eachLiveImage(fn) {
    for (const img of document.querySelectorAll('img')) {
      if (img.getBoundingClientRect().height <= 0) continue;
      const e = galleryImgEntry(img);
      if (e) fn(img, e);
    }
  }

  // Where the page stands, by its images: the URL sets of the ones on its screen, in page order,
  // and the URLs scrolled past, those with no copy on the screen or below it (a thumbnail strip at
  // the top reuses every photo's URL). Read before the scroll lock, which drops the scrollbar and
  // so can reflow the page, while it is still what the user sees.
  function pageImages() {
    const onScreen = [], above = new Set(), later = new Set(), vh = window.innerHeight;
    eachLiveImage((img, e) => {
      const r = img.getBoundingClientRect(), urls = liveUrls(img, e);
      for (const u of urls) (r.bottom <= 0 ? above : later).add(u);
      if (r.bottom > 0 && r.top < vh && !OBR._clipped(img) && !pinned(img)) onScreen.push(urls);
    });
    return { onScreen, past: new Set([...above].filter((u) => !later.has(u))) };
  }

  // Place the freshly rendered grid. Back on the spot a close left (the page has not moved
  // since): exactly there. Otherwise on the page's first on-screen image that has a tile — unless
  // that tile already starts in the top half of the grid's first screen, when the grid starts at
  // its top (a page at its top; a short window, where no tile fits whole).
  // Returns which way it went, for the debug line.
  function placeOpenGrid(urlSets, back) {
    const byUrl = new Map(images.map((im, i) => [im.url, i]));
    const tileOf = (u) => byUrl.has(u) ? gridEl.querySelector('.tile[data-idx="' + byUrl.get(u) + '"]') : null;
    const t = back && tileOf(back.url);
    if (t) { scrollerEl.scrollTop = Math.max(0, tileTop(t) - back.offset); return 'back:' + t.dataset.idx; }
    for (const urls of urlSets) {
      let tile = null;
      for (const u of urls) if ((tile = tileOf(u))) break;
      if (!tile) continue; // filtered out of the grid
      const top = tileTop(tile);
      if (top < gridHeight() / 2) return 'page:' + tile.dataset.idx + ' first-screen';
      scrollerEl.scrollTop = top;
      return 'page:' + tile.dataset.idx;
    }
    return 'top (on-screen images ' + urlSets.length + ', none a tile)';
  }
  // The reader's open spotlight, for tiles: on the grid's screen, the pictures the page had
  // scrolled past dim and fade back, so the edge of the gray is where the page stood. The ones on
  // the page's screen and everything after stay as they are.
  let cueAnims = [];
  function cueOpen(past) {
    clearCue();
    const top = gridTop(), bottom = scrollerEl.getBoundingClientRect().bottom;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const t of gridEl.querySelectorAll('.tile')) {
      const im = images[+t.dataset.idx];
      if (!im || !past.has(im.url) || !t.animate) continue;
      const r = t.getBoundingClientRect();
      if (r.bottom > top && r.top < bottom) cueAnims.push(t.animate(OBR._spotFade('opacity', 0.34, 1, still), OBR.SPOT_MS));
    }
    return cueAnims.length ? cueAnims.length + ' scrolled past dimmed' : 'none (nothing scrolled past on screen)';
  }
  function clearCue() {
    for (const a of cueAnims) a.cancel();
    cueAnims = [];
  }

  // The live copy of `url` a close scrolls to: the largest visible one, so a thumbnail strip
  // reusing the URL does not win over the picture itself. null when none is visible.
  function liveCopyOf(url) {
    let target = null, best = 0;
    eachLiveImage((img, e) => {
      if (!liveUrls(img, e).has(url) || OBR._clipped(img) || pinned(img)) return;
      const r = img.getBoundingClientRect(), a = r.width * r.height;
      if (a > best) { best = a; target = img; }
    });
    return target;
  }

  // Lay every known image into fresh columns (initial render, resize, column-width change).
  // `keepScroll` anchors the topmost visible tile so a rebuild doesn't snap to the top.
  function layoutAll(keepScroll) {
    const anchor = keepScroll ? captureAnchor() : null;
    if (!images.length) { gridEl.innerHTML = ''; cols = []; colHeights = []; renderedCols = 0; renderEmpty(); return; }
    buildColumns();
    images.forEach((im, i) => placeTile(im, i));
    restoreAnchor(anchor);
  }

  /* ---- Ordered layout: justified ROWS, row-major, in reading order ----
   * Row r holds images [r*N .. r*N+N-1] (N = columnCount), so image i is ALWAYS in row
   * floor(i/N) at position i%N — order == reading order, and appending never moves an earlier
   * tile (the no-reflow property Wall got from shortest-column packing). Each row's tiles are
   * scaled to a shared height (aspect preserved, no crop); a partial / single (strip) row is
   * centered. */
  function orderedRowsEl() {
    let r = gridEl.querySelector('.rows');
    if (!r) { gridEl.innerHTML = ''; r = document.createElement('div'); r.className = 'rows'; gridEl.appendChild(r); }
    return r;
  }
  // Size the tiles of one Ordered row. Neighbour-independent: a partial row (k<N) is scaled as
  // if it had N slots of the same average aspect, so it matches the height of full rows without
  // stretching a lone trailing image to full width. At 1 column (the strip) the same formula
  // gives the lone tile the full width. No tile is drawn wider than its picture's own pixels
  // (an enlarged picture goes soft; the reader and the lightbox's normal view never enlarge either): a small
  // picture sits at its real size and the row centers it, top-aligned beside fuller neighbours.
  function justifyRow(rowEl) {
    const tiles = rowEl.children;
    const k = tiles.length;
    if (!k || !scrollerEl) return;
    const GAP = 12;
    const innerW = Math.max(0, scrollerEl.clientWidth - 24); // .scroll padding
    const N = renderedCols || k;
    let sumA = 0;
    const aspects = [];
    for (let j = 0; j < k; j++) {
      const im = images[+tiles[j].dataset.idx];
      const a = im && im.w && im.h ? im.w / im.h : ORD_FALLBACK_ASPECT;
      aspects.push(a); sumA += a;
    }
    const avail = innerW - (N - 1) * GAP;
    // Divide by (sumA scaled to N slots) so full and partial rows land on the same height. No
    // height clamp: any bound on H breaks the fill — a ceiling leaves few-column rows narrower
    // than their columns, a floor pushes wide-aspect rows past both edges (the row centers).
    const H = avail / (sumA * (N / k));
    for (let j = 0; j < k; j++) {
      const w = Math.round(aspects[j] * H), cap = capWidthOf(tiles[j]);
      tiles[j].style.width = (cap ? Math.min(w, cap + TILE_BORDER) : w) + 'px';
    }
  }
  // The widest a tile's picture may be drawn, 0 for no cap: a raster <img>'s decoded width, 0
  // until it decodes (its load re-justifies). Read off the tile's own element, not the collected
  // entry: an entry's size can be the page's layout box, which is not the file's pixels. An SVG
  // is never capped: a vector does not go soft, and Chrome reports a viewBox-only one at a made-up
  // 300x150. Nor is a video tile: one with a poster learns its size only when it starts playing,
  // and capping it then would move the player out from under the click.
  function capWidthOf(tile) {
    const m = tile.querySelector('img');
    if (!m || !m.naturalWidth || m.srcset) return 0; // beside a srcset it measures as its slot (settlePick)
    const src = m.currentSrc || m.src;
    const svg = src.startsWith('data:') ? /^data:image\/svg\+xml/i.test(src) : /\.svg(\?|#|$)/i.test(src);
    return svg ? 0 : m.naturalWidth;
  }
  // Append tiles for images [startIdx..] into the Ordered rows, re-justifying only the rows the
  // append touched (the previously-partial last row + any new rows). Earlier rows never move.
  function appendOrderedTiles(startIdx) {
    const N = columnCount();
    if (renderedCols !== N) { layoutOrdered(true); return; } // column count drifted — full rebuild
    const rowsEl = orderedRowsEl();
    const firstRow = Math.floor(startIdx / N);
    for (let i = startIdx; i < images.length; i++) {
      const r = Math.floor(i / N);
      let row = rowsEl.children[r];
      if (!row) { row = document.createElement('div'); row.className = 'row'; rowsEl.appendChild(row); }
      row.appendChild(tileFor(images[i], i));
    }
    for (let r = firstRow; r < rowsEl.children.length; r++) justifyRow(rowsEl.children[r]);
  }
  function layoutOrdered(keepScroll) {
    const anchor = keepScroll ? captureAnchor() : null;
    if (!images.length) { gridEl.innerHTML = ''; renderedCols = 0; renderEmpty(); return; }
    const N = columnCount();
    renderedCols = N;
    gridEl.innerHTML = '';
    const rowsEl = document.createElement('div');
    rowsEl.className = 'rows';
    gridEl.appendChild(rowsEl);
    for (let i = 0; i < images.length; i++) {
      const r = Math.floor(i / N);
      let row = rowsEl.children[r];
      if (!row) { row = document.createElement('div'); row.className = 'row'; rowsEl.appendChild(row); }
      row.appendChild(tileFor(images[i], i));
    }
    for (let r = 0; r < rowsEl.children.length; r++) justifyRow(rowsEl.children[r]);
    restoreAnchor(anchor);
  }

  // Render (or re-render) the currently selected layout.
  function relayoutActive(keepScroll) {
    if (ordered) layoutOrdered(keepScroll); else layoutAll(keepScroll);
    if (chain && !tileVideo.isConnected) stopChain(); // the video the run was on has just been hidden
  }

  // Switch layout (toolbar Wall/Ordered toggle). Anchors the reading spot across the rebuild and
  // remembers the choice for this site.
  function setLayout(next) {
    if (ordered === !!next || !active) return;
    flushSize(); // commit any pending debounced size write to the CURRENT layout's key before switching
    ordered = !!next;
    updateLayoutToggle();
    syncSizeSlider();
    relayoutActive(true);
    savePerSitePref();
  }
  function updateLayoutToggle() {
    if (!wrap) return;
    const w = wrap.querySelector('.lay-wall'), o = wrap.querySelector('.lay-ordered');
    if (w) { w.classList.toggle('is-active', !ordered); w.setAttribute('aria-current', !ordered ? 'true' : 'false'); }
    if (o) { o.classList.toggle('is-active', ordered); o.setAttribute('aria-current', ordered ? 'true' : 'false'); }
    const n = wrap.querySelector('.next-row');
    if (n) n.hidden = !ordered; // Wall has no rows to step
    fitBar();
  }
  OBR._gallerySetLayout = (on) => setLayout(!!on); // drive (tests)
  OBR._galleryLayoutOrdered = () => ordered;       // state (tests)

  function render() {
    collected = collect(true); // initial render: include the CSS background-image scan
    showKind();
    if (scrollerEl) scrollerEl.scrollTop = 0;
    syncSizeSlider(); // reflect the stored column count (max + value) for this screen + layout
    relayoutActive(false);
    updateSelUI();
    updateHiddenToggle();
  }

  // Re-justify every Ordered row in place (widths depend on the viewport width). Cheap — style
  // writes only, no rebuild / image reload — so a resize at the same column count doesn't churn.
  function rejustifyAll() {
    const rowsEl = gridEl && gridEl.querySelector('.rows');
    if (!rowsEl) return;
    for (let r = 0; r < rowsEl.children.length; r++) justifyRow(rowsEl.children[r]);
  }

  /* -------------------------------------------------- image filter (Hide) */
  let filterPending = false;
  // Re-collect with the current filter state and re-lay-out, preserving scroll position. Used
  // after a hide / undo / unhide / reveal toggle (all infrequent, so a full re-collect is fine).
  function refreshFilter() {
    // A Hide can finish saving after a picture opened. The viewer and its download
    // button must keep the same index until the grid takes over again.
    if (lightboxIndex >= 0) { filterPending = true; return; }
    filterPending = false;
    const sy = scrollerEl ? scrollerEl.scrollTop : 0;
    // A picture that stays keeps its entry, and with it its tile (tileFor). One that turns hidden or
    // shown gets a new tile: only a hidden one carries the Unhide button. Width and height are taken
    // as a pair: an unloaded page copy can measure 700x0, and a kept tile fires no load to correct it.
    const had = new Map(collected.map((im) => [im.url, im]));
    const now = collect(true), taken = new Set(now.map((im) => im.url));
    collected = now.map((im) => {
      const old = had.get(im.url);
      // A picture the page has loaded since goes by another of its URLs now, and takes its tick along:
      // never the tick of another copy, whose tile still goes by that URL.
      if (!old && im.ask) for (const raw of [im.ask.src || '', ...im.ask.sets.flatMap((s) => OBR.srcsetUrls(s))]) {
        const u = resolveUrl(raw, location.href);
        if (!taken.has(u) && selected.delete(u)) selected.add(im.url);
      }
      if (!old || old.hidden !== im.hidden || old.auto !== im.auto) return im;
      return Object.assign(old, im, { pick: old.pick }, im.w && im.h ? {} : { w: old.w, h: old.h }); // its tile may still wait on that pick
    });
    showKind();
    relayoutActive(false);
    if (scrollerEl) scrollerEl.scrollTop = Math.min(sy, Math.max(0, scrollerEl.scrollHeight - scrollerEl.clientHeight));
    updateSelUI();
    updateHiddenToggle();
  }

  /* ---- pictures only / videos only ----
   * A view of `collected`, never a new page scan: a virtualized page has dropped what it showed
   * earlier, and switching back must still have it. Everything downstream reads `images`, so the
   * count, Select all, the downloads, the big view and the run of videos all follow the buttons.
   * It lasts until the gallery closes. */
  const ofKind = (im) => kind === 'all' || !!im.video === (kind === 'videos');
  // The buttons are there only while there are both kinds to choose from; without both, all is shown.
  function syncKind() {
    const both = collected.some((im) => im.video) && collected.some((im) => !im.video);
    if (!both) kind = 'all';
    for (const b of kindEl.children) {
      const on = b.dataset.kind === kind;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = on ? OBR.t('galleryKindAll') : b.getAttribute('aria-label'); // what a click does
    }
    if (kindEl.hidden === both) { kindEl.hidden = !both; fitBar(); } // the bar's room changed
  }
  function showKind() {
    syncKind();
    images = collected.filter(ofKind);
    lbStrip.replaceChildren(); // a filter can change the picture at every index
  }
  function setKind(next) {
    if (!active || next === kind) return;
    // Stay about where the grid was: at the tile on top, or the first one shown after it.
    const at = captureAnchor(), from = collected.indexOf(images[at.idx]);
    kind = next;
    showKind();
    relayoutActive(false);
    const near = collected.slice(Math.max(0, from)).find(ofKind);
    restoreAnchor({ idx: near ? images.indexOf(near) : images.length - 1, offset: at.offset });
    updateSelUI();
    endSweeps = 0; fillAhead(); // fewer tiles may not fill the screen
  }

  // Live blast-radius preview: while hovering a popover option, mark the grid tiles that
  // scope would hide, so "which images are the same type" is visible before choosing.
  function previewHide(pattern) {
    clearHidePreview();
    if (!pattern || !gridEl) return;
    const marks = new Set();
    if (pattern.startsWith('css:')) {
      const s = pattern.slice(4);
      document.querySelectorAll('img').forEach((img) => {
        if (!matchesCssHidden(img, [s])) return;
        const e = galleryImgEntry(img);
        if (e) for (const u of liveUrls(img, e)) marks.add(u); // its tile may hold any of them
      });
    } else {
      images.forEach((m) => { if (OBR.urlMatchesHidden && OBR.urlMatchesHidden(m.url, [pattern])) marks.add(m.url); });
    }
    gridEl.querySelectorAll('.tile').forEach((t) => {
      const m = images[+t.dataset.idx];
      if (m && marks.has(m.url)) t.classList.add('hide-preview');
    });
  }
  function clearHidePreview() {
    if (gridEl) gridEl.querySelectorAll('.tile.hide-preview').forEach((t) => t.classList.remove('hide-preview'));
  }

  // The ⊘ Hide popover. The ELEMENT scope ("images in this spot", by page structure) leads
  // and carries the recommendation — it's what discriminates when URLs can't — followed by
  // the URL scopes (this image / folder / host). URL scopes are absent for data:/blob:
  // images (hidePatternsFor → null: their "pathname" is the whole payload).
  function openHideMenu(im, anchorBtn) {
    if (!hideMenuEl) return;
    hideMenuEl.replaceChildren();
    const opts = [];
    const imgEl = findImgFor(im.url);
    const sel = imgEl && selectorScopeFor(imgEl);
    if (sel) {
      // Count only images the gallery would actually show, so the number matches the marks.
      let n = 0;
      try { n = [...document.querySelectorAll(sel)].filter((el) => el.tagName === 'IMG' && galleryImgEntry(el)).length; } catch (e) { n = 0; }
      opts.push({ t: OBR.t('galleryHideSelector'), s: sel + ' · ' + OBR.t('galleryImageCount', [String(n)]), p: 'css:' + sel, rec: true });
    }
    const pats = OBR.hidePatternsFor ? OBR.hidePatternsFor(im.url) : null;
    if (pats) {
      opts.push({ t: OBR.t('galleryHideThis'), s: pats.image, p: pats.image });
      opts.push({ t: OBR.t('galleryHideFolder'), s: pats.folder, p: pats.folder, rec: !sel });
      opts.push({ t: OBR.t('galleryHideHost'), s: pats.host, p: pats.host });
    }
    if (!opts.length) return; // data: image with no derivable selector (test harness only)
    const head = document.createElement('div'); head.className = 'hm-h'; head.textContent = OBR.t('galleryHideMenuTitle');
    hideMenuEl.appendChild(head);
    opts.forEach((o) => {
      const b = document.createElement('button'); b.className = 'hm-opt' + (o.rec ? ' rec' : '');
      const tt = document.createElement('span'); tt.className = 'hm-t'; tt.textContent = o.t;
      const ss = document.createElement('span'); ss.className = 'hm-s'; ss.textContent = o.s;
      b.appendChild(tt); b.appendChild(ss);
      b.addEventListener('mouseenter', () => previewHide(o.p)); // mark what this scope would hide
      b.addEventListener('mouseleave', clearHidePreview);
      b.addEventListener('click', (e) => { e.stopPropagation(); closeHideMenu(); if (o.p) applyHide(o.p); });
      hideMenuEl.appendChild(b);
    });
    hideMenuEl.style.display = 'block';
    const r = anchorBtn.getBoundingClientRect();
    const mw = hideMenuEl.offsetWidth, mh = hideMenuEl.offsetHeight;
    let left = Math.min(Math.max(8, r.right - mw), Math.max(8, innerWidth - 8 - mw));
    let top = r.bottom + 6; if (top + mh > innerHeight - 8) top = Math.max(8, r.top - 6 - mh);
    hideMenuEl.style.left = left + 'px';
    hideMenuEl.style.top = top + 'px';
  }
  function closeHideMenu() { if (hideMenuEl) hideMenuEl.style.display = 'none'; clearHidePreview(); }
  function hideMenuOpen() { return !!hideMenuEl && hideMenuEl.style.display === 'block'; }
  // The visible filter and its Undo belong to the gallery that started the save.
  async function persistHidden(edit, added) {
    const gen = openGen, site = galleryHost;
    // Only the page can match live elements. Include matching rules added in
    // another tab and send just the matches, so unrelated additions survive.
    if (typeof edit.remove === 'function') {
      const rules = await OBR.loadHidden(site);
      edit = rules && { remove: rules.filter(edit.remove) };
    }
    const saved = edit && await OBR.editHidden(site, edit);
    if (!active || gen !== openGen) return;
    if (!saved) {
      setStatus(OBR.t('optSaveFailed'));
      clearStatusIn(6000);
      return;
    }
    if (wrap.querySelector('.status').textContent === OBR.t('optSaveFailed')) setStatus('');
    hiddenPatterns = saved;
    if (added) {
      lastHide = added;
      revealHidden = false;
      flashUndo();
    } else if (lastHide && !saved.includes(lastHide)) {
      lastHide = null;
      hideUndo();
    }
    refreshFilter();
  }
  function applyHide(pattern) {
    if (!pattern) return;
    return persistHidden({ add: pattern }, pattern);
  }
  function undoLastHide() {
    const pattern = lastHide;
    if (pattern) return persistHidden({ remove: [pattern] });
  }
  // Un-hide a specific revealed image. Auto-hidden (avatar filter) → store a per-image '+'
  // allow entry; manual hides → drop every stored pattern that matches it (usually one) —
  // URL globs by URL, `css:` element entries by re-testing against the image's live <img>.
  function unhideImage(im) {
    if (im.auto) {
      const t = OBR.hiddenTarget && OBR.hiddenTarget(im.url);
      if (!t) return; // no stable key to allow (data: avatar) — the Options toggle remains
      return persistHidden({ add: '+' + t });
    }
    const imgEl = findImgFor(im.url);
    const remove = (p) => {
      if (typeof p === 'string' && p.startsWith('css:')) return imgEl && matchesCssHidden(imgEl, [p.slice(4)]);
      if (typeof p === 'string' && p.startsWith('+')) return false;
      return OBR.urlMatchesHidden(im.url, [p]) || (imgEl && loadedAs(imgEl).some((u) => OBR.urlMatchesHidden(u, [p])));
    };
    return persistHidden({ remove });
  }
  function toggleReveal() { revealHidden = !revealHidden; refreshFilter(); }
  function updateHiddenToggle() {
    const btn = wrap && wrap.querySelector('.hidden-toggle');
    if (!btn) return;
    const hiddenNow = revealHidden ? images.filter((im) => im.hidden).length : hiddenSkipped;
    const was = btn.style.display + btn.textContent;
    btn.style.display = (hiddenNow > 0 || revealHidden) ? '' : 'none';
    btn.classList.toggle('on', revealHidden);
    btn.setAttribute('aria-pressed', revealHidden ? 'true' : 'false');
    btn.title = revealHidden ? OBR.t('galleryHideFilteredTitle') : OBR.t('galleryShowFilteredTitle');
    const lbl = btn.querySelector('.lbl');
    if (lbl) lbl.textContent = revealHidden ? OBR.t('galleryShowingHidden') : OBR.t('galleryHiddenCount', [String(hiddenNow)]);
    if (btn.style.display + btn.textContent !== was) fitBar(); // every merge comes by here
  }
  const UNDO_MS = 6000;
  let undoEnds = 0; // until then showBar's timer waits for it
  function flashUndo() {
    const btn = wrap && wrap.querySelector('.undo-hide');
    if (!btn) return;
    btn.style.display = '';
    fitBar();
    undoEnds = performance.now() + UNDO_MS;
    showBar();
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, UNDO_MS);
  }
  function hideUndo() {
    clearTimeout(undoTimer);
    undoEnds = 0;
    const btn = wrap && wrap.querySelector('.undo-hide');
    if (btn) { btn.style.display = 'none'; fitBar(); }
  }
  OBR._galleryHide = (pat) => applyHide(pat);                 // drive (tests)
  OBR._galleryHiddenPatterns = () => hiddenPatterns.slice();  // state (tests)
  OBR._galleryRevealHidden = (on) => { revealHidden = !!on; refreshFilter(); };
  OBR._gallerySelectorFor = (url) => { const el = findImgFor(url); return el ? selectorScopeFor(el) : null; }; // derive (tests)

  // Re-collect and APPEND any images not already shown (lazy/late/inserted) to the
  // shortest column, without disturbing existing tiles or the user's selection.
  // `withBackgrounds` runs the costly CSS background-image scan too — passed only by the
  // end of a full "Load all" sweep; the frequent incremental merges skip it (cheap path).
  function mergeNewImages(withBackgrounds) {
    if (!active || !built) return 0;
    const have = new Map(collected.map((im) => [im.url, im]));
    const startIdx = images.length, before = collected.length;
    let added = 0; // tiles the grid gained: one of the kind that is filtered out is kept, not shown
    collect(withBackgrounds, have).forEach((im) => {
      if (im.aliasOf) { // the same picture, loaded since: it may offer a larger variant and its size
        const t = have.get(im.aliasOf);
        t.full = im.full;
        if (!t.w || !t.h) { t.w = im.w; t.h = im.h; }
        return;
      }
      if (have.has(im.url)) return;
      have.set(im.url, im);
      collected.push(im);
      if (ofKind(im)) { images.push(im); added++; }
    });
    if (collected.length > before) syncKind();
    if (added) {
      pageGrew = true;
      if (!renderedCols || !gridEl.querySelector('.tile')) relayoutActive(false); // was an empty state: a first real render
      else if (ordered) appendOrderedTiles(startIdx); // append rows; re-justify only touched rows
      else { if (!cols.length) buildColumns(); for (let i = startIdx; i < images.length; i++) placeTile(images[i], i); }
      updateSelUI();
      softDone = false; endSweeps = 0;
      if (lightboxIndex >= 0) { // keep the open lightbox's filmstrip + counter in sync as images hydrate
        buildFilmstrip();
        syncFilmstripActive(lightboxIndex);
        syncVideoNav();
        lbCounter.textContent = OBR.t('galleryLightboxCounter', [String(lightboxIndex + 1), String(images.length)]);
      }
    }
    // The collect() above recomputed hiddenSkipped — hydration can surface newly-filtered
    // images even when nothing visible was added, so the "N hidden · Show" toggle must
    // refresh here too (not just on render/hide/reveal), else it sits stale/invisible on
    // exactly the lazy-forum pages the filter is for.
    updateHiddenToggle();
    // A grid that grew may still not reach past the screen, and then nothing can scroll to ask
    // for the next chunk. Inside a sweep, the sweep re-checks once it ends.
    if (added && !sweeping) fillAhead();
    return added;
  }

  /* ---- live-merge: pick up images that load / get inserted after open ---- */
  function scheduleMerge() {
    clearTimeout(mergeTimer);
    mergeTimer = setTimeout(mergeNewImages, 250);
  }

  function startWatching() {
    // Catch images that finish decoding or get inserted by the page shortly after we
    // open (async hydration, JS-driven galleries) — non-intrusive, no scrolling.
    if (!domObserver && typeof MutationObserver === 'function') {
      const containsImg = (n) =>
        n.nodeType === 1 && (n.tagName === 'IMG' || n.tagName === 'VIDEO' || (n.querySelector && n.querySelector('img, video')));
      domObserver = new MutationObserver((muts) => {
        for (const m of muts) {
          // A lazy loader swapping the real URL into an <img> the page already had: it often
          // lands after a sweep step's merge (a debounced scroll handler fires only once the
          // scrolling stops), and no later merge may come.
          if (m.type === 'attributes') { if (m.target.tagName === 'IMG') { scheduleMerge(); return; } continue; }
          for (const n of m.addedNodes) if (containsImg(n)) { scheduleMerge(); return; }
        }
      });
      domObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', ...LAZY_ATTRS, ...OBR.LAZY_IMAGE_SRCSET_ATTRS] });
    }
    // A couple of delayed sweeps catch images still in flight at open time.
    hydrateTimers = [setTimeout(mergeNewImages, 600), setTimeout(mergeNewImages, 1800)];
  }

  function stopWatching() {
    if (domObserver) { domObserver.disconnect(); domObserver = null; }
    clearTimeout(mergeTimer);
    hydrateTimers.forEach(clearTimeout);
    hydrateTimers = [];
    filterPending = false;
    if (sweeping) {
      sweeping = allWanted = false;
      wrap.querySelector('.rescan').disabled = false;
      if (!busy) setStatus('');
    }
  }

  /* ---- progressive hydration: load the page's lazy images on demand ----
   * Rather than force-loading the whole page up front (wasteful — the user may only
   * want the first batch), we advance a cursor (sweepY) down the underlying page a
   * chunk at a time, only when needed: when the user nears the end of the gallery
   * (prefetched EARLY so tiles are ready before they arrive), or via "Load all".
   * Scrolling the page fires native loading="lazy" / IntersectionObserver loaders and
   * mounts virtualized rows; we merge cumulatively. The overlay covers the viewport so
   * the page-scroll is invisible; the user's real scroll position is restored on close. */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Each step dwells DWELL for the page's loaders. A loader debounced past that fires only once
  // scrolling pauses, and loads what is on screen then, so a step that found nothing while a
  // stand-in is on screen waits again in place, to SLOW_DWELL in all: the next step would scroll
  // that screen away. Nothing else waits twice: a stretch with no pictures, or pictures already
  // loaded, has nothing a longer wait could bring. A page whose stand-ins never turn into
  // pictures (a blur-up layer beside each photo) stops it after DRY_REWAITS fruitless second
  // waits in a row, for the rest of the open.
  const DWELL = 200, SLOW_DWELL = 600, DRY_REWAITS = 2;

  // A picture's slot on screen whose real URL nothing has given the gallery yet: picture-sized,
  // no lazy attribute naming its URL, and showing no src, an inline placeholder, or a placeholder
  // file loaded under the size filter. A real src still downloading is no stand-in (its tile is
  // already there), nor is a broken one, an icon, or a slide parked off to the side.
  function standInOnScreen() {
    const min = MIN(), vh = window.innerHeight, vw = window.innerWidth;
    for (const img of document.images) {
      const r = img.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      if (r.width < min && r.height < min) continue;
      const src = (img.getAttribute('src') || '').trim();
      const tiny = !img.complete || (img.naturalWidth < min && img.naturalHeight < min);
      const placeholder = !src || (/^data:/i.test(src) && tiny) || (img.complete && img.naturalWidth > 0 && tiny);
      if (placeholder && !lazyAttrUrl(img)) return true;
    }
    return false;
  }

  async function hydratePage(toBottom) {
    const gen = openGen;
    // Load all while a chunk runs (the end-of-grid chain runs them back to back for seconds):
    // stop that chunk at its next step, then sweep the whole page, rather than drop the click.
    if (toBottom && sweeping === 'chunk') {
      allWanted = true;
      await sweepRun;
      if (gen !== openGen) return 0;
      allWanted = false;
      return hydratePage(true);
    }
    if (!active || busy || sweeping) return 0;
    // Load all is explicit, so it is honoured even after "All images loaded": a loader slower than
    // the sweep can have left pictures behind, so page through the whole page again from the top.
    if (fullyHydrated) { if (!toBottom) return 0; fullyHydrated = false; topY = 0; }
    if (!toBottom && softDone) return 0;
    sweeping = toBottom ? 'all' : 'chunk';
    scheduleProgress(); // the position pill's busy dot
    let endRun;
    sweepRun = new Promise((r) => { endRun = r; });
    const btn = wrap && wrap.querySelector('.rescan');
    if (toBottom && btn) btn.disabled = true;
    const loading = toBottom ? OBR.t('galleryLoadingAll') : OBR.t('galleryLoadingMore');
    setStatus(loading);
    const de = document.documentElement;
    // A root lock can turn a viewport-height body into its own scroll box.
    // Measure and scroll with the page's own overflow for the entire sweep.
    unlockScroll();
    unlockScroll = null;
    // Small steps with a dwell at each: big jumps can skip a page's IntersectionObserver
    // triggers (and overshoot the content), so creep down letting loaders fire.
    const step = Math.max(150, Math.floor(window.innerHeight * 0.6));
    const maxSteps = toBottom ? 80 : 3; // a chunk is ~3 short steps; "all" sweeps the page
    let added = 0, noGrow = 0;
    try {
      for (let i = 0; i < maxSteps; i++) {
        if (allWanted) break; // a Load all is waiting (it is only ever set while a chunk runs)
        const h0 = de.scrollHeight;
        let y;
        if (toBottom && topY !== null) {
          // "All" means all: chunks sweep from where the grid opened, so "Load all" first pages
          // through what lies above, from the very top (a feed may never have mounted it), then
          // carries on from the chunks' frontier. Its cursor survives a budget that runs out.
          y = topY; topY += step;
          if (topY >= sweepY) topY = null;
        } else {
          sweepY = Math.min(sweepY + step, Math.max(0, h0 - 1));
          y = sweepY;
        }
        window.scrollTo({ top: y, behavior: 'instant' });
        await wait(DWELL); // let native lazy / IntersectionObserver loaders fire + mount
        if (gen !== openGen) return added;
        let got = mergeNewImages();
        const h1 = de.scrollHeight;
        const atBottom = y + window.innerHeight >= h1 - 2;
        // At the bottom, the two no-growth steps wait anyway.
        if (!got && !atBottom && dryRewaits < DRY_REWAITS && standInOnScreen()) {
          rewaits++;
          const had = collected.length; // the page observer's own merge may collect them first
          await wait(SLOW_DWELL - DWELL);
          if (gen !== openGen) return added;
          got = mergeNewImages();
          dryRewaits = collected.length > had ? 0 : dryRewaits + 1;
        }
        added += got;
        // Only conclude "the end" after consecutive bottom hits with no growth AND no
        // new images — otherwise a slow infinite-scroll page looks done before it is.
        if (atBottom && h1 <= h0) {
          if (++noGrow >= 2) { if (toBottom) fullyHydrated = true; else softDone = true; break; }
        } else {
          noGrow = 0;
        }
      }
      // A full "Load all" folds in CSS background-images once at the end (the per-step merges
      // skip the costly getComputedStyle scan), so the explicit "load everything" stays faithful.
      if (toBottom && active) added += mergeNewImages(true);
    } catch (e) {
      /* ignore — partial hydration is fine */
    } finally {
      endRun();
    }
    if (gen === openGen) {
      sweepHeight = de.scrollHeight;
      if (active) unlockScroll = OBR.lockPageScroll();
      sweeping = false;
      scheduleProgress(); // busy dot off; the sweep may have reached the page's end (drops the +)
      // A progressive chunk that surfaced NO new images means there's nothing more to
      // pull here right now — pause auto-prefetch and let auto-scroll reach its stop
      // condition. The atBottom/no-growth check inside the loop misses the nasty case
      // where an infinite-scroll page keeps GROWING (so it never looks "at bottom") yet
      // yields no gallery-worthy images: without this, auto-scroll would hammer
      // hydratePage forever ("keeps showing Load more"). Self-heals — mergeNewImages()
      // flips softDone back to false the instant late/inserted images actually arrive
      // (MutationObserver), and the explicit "give me more" gestures (PageDown,
      // auto-scroll's one bottom-retry) clear it too.
      if (!toBottom && active && added === 0) softDone = true;
      if (btn) btn.disabled = false;
      const shown = wrap.querySelector('.status').textContent;
      if (!shown || shown === loading) { // a download's message that came up meanwhile stays
        setStatus(added ? OBR.t('galleryAddedImages', [String(added)]) : (fullyHydrated ? OBR.t('galleryAllImagesLoaded') : ''));
        clearStatusIn(2500);
      }
    }
    // The chunk may not have filled the screen, or may have found nothing with the grid's end in view.
    if (!toBottom && active && !allWanted) setTimeout(() => { if (gen === openGen) fillAhead(); }, 0);
    return added;
  }

  // Prefetch the next chunk EARLY — while the user is still ~1.5 screens from the
  // bottom of the gallery — so the new tiles are there before they scroll to them.
  // Re-run whenever the grid grows, not only on scroll: a grid shorter than that buffer
  // has nothing to scroll, so a scroll-only trigger stops after the first chunk. Short of the
  // grid's end, a chunk that adds nothing sets softDone, which ends the chain.
  // At the grid's end the user has seen every tile, so an empty chunk is no reason to stop: the
  // page may only have a stretch with no pictures. Keep sweeping down until the page itself ends,
  // at most END_SWEEP_MAX empty chunks in a row (about Load all's reach) for a feed that grows
  // forever without a picture; scrolling away from the end re-arms it.
  const END_SWEEP_MAX = 26;
  // The hydration cursor has reached the page's bottom: no part of the page is left unswept. A
  // page that grows afterwards (infinite scroll) makes this false again.
  function sweptToEnd() {
    return sweepY + window.innerHeight >= Math.max(sweepHeight, document.documentElement.scrollHeight) - 2;
  }
  function fillAhead() {
    if (!scrollerEl || sweeping || fullyHydrated || !settings.galleryAutoLoad) return;
    const remaining = scrollerEl.scrollHeight - scrollerEl.scrollTop - scrollerEl.clientHeight;
    if (remaining <= 8) {
      if (sweptToEnd() || endSweeps >= END_SWEEP_MAX) return;
      endSweeps++; softDone = false; hydratePage(false);
      return;
    }
    endSweeps = 0;
    if (!softDone && remaining < scrollerEl.clientHeight * 1.5) hydratePage(false);
  }
  function onScrollerScroll() {
    if (hideMenuOpen()) closeHideMenu(); // a fixed popover would detach from its tile on scroll
    fillAhead();
    scheduleProgress();
    followScroll();
  }

  /* ---- the bar, up or away ----
   * It floats over the grid, as the reader's floats over its pages, and slides away once the grid
   * moves down. It takes no height from the grid, so no picture moves when it goes or comes. It
   * comes back when the grid moves up, for the pointer at the window's top edge, for Tab, and for a
   * wheel or a swipe that asks for more at the grid's top, where there is no scroll left to read.
   * In a window it then stays: its controls must not leave while someone looks for one. In full
   * screen it also goes once nothing has held it for a while. */
  const BAR_STEP = 8;  // px of grid travel that count as a direction; less is a trackpad's jitter
  const BAR_EDGE = 24; // px from the window's top, the reader's distance
  const STEER_MS = 500; // how long one wheel, swipe or key keeps explaining the scrolls that follow
  let barTimer = 0, barAt = 0;        // barAt: where the grid was when a direction was last read
  let overBar = false, atEdge = false; // a pointer is on the bar; the mouse is at the window's top edge
  let byTouch = false;                // the last press was a finger
  let steerDir = 0, steerUntil = 0;   // which way someone is moving the grid (1 down, -1 up), until when
  let gridPressed = false;            // its scrollbar is held, which goes either way

  // Someone is moving the grid that way: a wheel, a swipe, a key, auto-scroll, a run of videos. Only a
  // scroll that agrees moves the bar. The browser scrolls the grid by itself too, to hold its place as
  // late pictures load above, and a relayout writes the spot it kept.
  function steer(by, ms = STEER_MS) {
    if (!by) return;
    steerDir = Math.sign(by);
    steerUntil = performance.now() + ms;
  }
  function showBar() {
    clearTimeout(barTimer);
    wrap.classList.remove('bar-off');
    if (!wrap.classList.contains('fs')) return;
    const idle = byTouch ? OBR.CHROME_HIDE_TOUCH_MS : OBR.CHROME_HIDE_MS;
    barTimer = setTimeout(hideBar, Math.max(idle, undoEnds - performance.now()));
  }
  function hideBar() {
    const a = root.activeElement;
    if (overBar || atEdge) return;
    if (a && a.closest('.bar') && a.matches(':focus-visible')) return; // Tab, or typing a speed
    clearTimeout(barTimer);
    wrap.classList.add('bar-off');
  }
  function followScroll() {
    const at = scrollerEl.scrollTop, by = at - barAt, left = steerUntil - performance.now();
    if (!gridPressed && (left < 0 || by * steerDir < 0)) { barAt = at; return; }
    steer(by, Math.max(left, 100)); // a flick coasts on untouched: each scroll vouches for the next frame's
    if (Math.abs(by) < BAR_STEP) return;
    barAt = at;
    if (by > 0) hideBar(); else showBar();
  }
  function setEdge(on) {
    if (!on && !atEdge) return;
    atEdge = on;
    showBar(); // coming to the edge, or starting the wait on leaving it
  }
  function wireBar() {
    const bar = wrap.querySelector('.bar');
    bar.addEventListener('pointerenter', () => { overBar = true; });
    bar.addEventListener('pointerleave', () => { overBar = false; showBar(); }); // a finger leaves as it lifts
    bar.addEventListener('focusout', () => showBar());
    // It can come up under a resting pointer, so a wheel turned over it still moves the grid.
    bar.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.target === autoSpeedEl) return; // a zoom; the speed box takes its own wheel
      stopAutoScroll();
      steer(e.deltaY);
      scrollerEl.scrollTop += e.deltaY;
    }, { passive: true });
    new ResizeObserver(measureBar).observe(bar);
    // The edge holds the bar as the bar itself does: under auto-scroll the grid would otherwise send
    // it away again before it has slid down to the pointer.
    wrap.addEventListener('pointermove', (e) => {
      if (!e.buttons) gridPressed = false; // a scrollbar drag can end without a pointerup
      if (e.pointerType !== 'touch') setEdge(e.clientY <= BAR_EDGE);
    });
    wrap.addEventListener('pointerleave', () => setEdge(false));
    // A mouse left on the bar while a finger does the scrolling no longer holds it.
    wrap.addEventListener('pointerdown', (e) => {
      byTouch = e.pointerType === 'touch';
      if (byTouch) overBar = !!e.target.closest('.bar');
      gridPressed = e.target === scrollerEl; // its scrollbar, which reaches into the edge
      if (byTouch || gridPressed) setEdge(false);
    }, true);
    wrap.addEventListener('pointerup', () => { gridPressed = false; }, true);
    scrollerEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey) return; // a zoom
      steer(e.deltaY);
      if (scrollerEl.scrollTop <= 0 && e.deltaY < 0) showBar();
    }, { passive: true });
    let fromY = 0, lastY = 0;
    scrollerEl.addEventListener('touchstart', (e) => { fromY = lastY = e.touches[0].clientY; }, { passive: true });
    scrollerEl.addEventListener('touchmove', (e) => {
      const y = e.touches[0].clientY;
      steer(lastY - y);
      lastY = y;
      if (scrollerEl.scrollTop <= 0 && y - fromY > BAR_STEP) showBar();
    }, { passive: true });
  }

  // Reading position: the pill counts the images reached, every one but the tiles still wholly
  // below the grid's bottom edge, over the images collected so far, and the hairline is the
  // scroll fraction. The total is a running count, not the page's: hydration grows it, so both
  // can step back as a chunk lands, which is the truth about how much is left. The bottom of the
  // grid reads N / N (N / N+ on a page still loading pictures; see `more` below).
  let progRaf = 0;
  function scheduleProgress() {
    if (!progRaf) progRaf = requestAnimationFrame(() => { progRaf = 0; updateProgress(); });
  }
  function updateProgress() {
    if (!active || !posEl) return;
    const n = gridEl.querySelector('.tile') ? images.length : 0; // no tile left: every file failed
    posEl.hidden = !n;
    if (!n) { progEl.hidden = true; return; }
    const bottom = scrollerEl.getBoundingClientRect().bottom;
    // Counted from the end: an entry with no tile (a broken picture removes its own) is passed,
    // never pending, or the grid's bottom would read 6 / 7.
    let below = 0;
    gridEl.querySelectorAll('.tile').forEach((t) => { if (t.getBoundingClientRect().top >= bottom) below++; });
    const seen = n - below;
    // The total can still grow only on a page that has already added images since the open, and
    // only while part of it is unswept. Then the total carries a "+", since a bare N / N at the
    // grid's end would read as "that's all", and the hairline hides, since it would read full at
    // the end of what is loaded. A page that never grew (every picture collected at open) keeps
    // both as they are: flagging every page whose bottom is unswept puts a false "+" on plain pages.
    const more = pageGrew && !fullyHydrated && !sweptToEnd();
    posNumEl.textContent = OBR.t('galleryLightboxCounter', [String(Math.max(0, seen)), n + (more ? '+' : '')]);
    progEl.hidden = more;
    posEl.classList.toggle('busy', !!sweeping);
    const span = scrollerEl.scrollHeight - scrollerEl.clientHeight;
    progFillEl.style.width = (span <= 1 ? 100 : Math.round(Math.min(1, scrollerEl.scrollTop / span) * 100)) + '%';
  }

  // Explicit keyboard scroll toward the bottom: unlike the passive prefetch above this
  // ignores `softDone` (the user is actively asking to go further) and isn't gated by
  // galleryAutoLoad, so a stalled feed can always be advanced by paging down.
  function maybeHydrateOnDown() {
    if (!scrollerEl || sweeping || fullyHydrated) return;
    const remaining = scrollerEl.scrollHeight - scrollerEl.scrollTop - scrollerEl.clientHeight;
    if (remaining < scrollerEl.clientHeight * 1.5) { softDone = false; hydratePage(false); }
  }

  // A keyboard or toolbar scroll of the grid. It cancels hands-free auto-scroll, and one toward
  // the bottom is a clear "give me more": it overrides the soft stop (which otherwise pauses
  // auto-load and leaves the user stuck mid-feed) and pulls the next chunk directly.
  function scrollGridTo(top) {
    stopAutoScroll();
    steer(top - scrollerEl.scrollTop);
    const goingDown = top > scrollerEl.scrollTop;
    scrollerEl.scrollTop = top;
    if (goingDown) maybeHydrateOnDown();
  }

  // Ordered: the scrollTop one row on (dir 1) or one row back (dir -1). A row lands one padding
  // below the bar's lower edge, in full screen too: Next row and a step back leave the bar up, and
  // steps that landed in two places would add up to less than a row. A row taller than the window is
  // shown a window at a time first, down to its bottom, so a step never passes over part of a row.
  function rowStepTop(dir) {
    const st = scrollerEl.scrollTop, ch = scrollerEl.clientHeight - barH, pg = Math.max(40, ch * 0.9);
    const pad = parseFloat(getComputedStyle(scrollerEl).paddingTop) || 0;
    const origin = scrollerEl.getBoundingClientRect().top + barH - st;
    const rows = [...gridEl.querySelectorAll('.row')].map((r) => {
      const b = r.getBoundingClientRect();
      return { top: b.top - origin, bottom: b.bottom - origin };
    });
    if (!rows.length) return st;
    // The row being read: the first one still showing more than a sliver at the window's top.
    let i = rows.findIndex((r) => r.bottom > st + 2 * pad);
    if (dir > 0) {
      if (i < 0) return scrollerEl.scrollHeight;
      if (rows[i].bottom > st + ch + 1) return Math.min(rows[i].bottom + pad - ch, st + pg); // more of a tall row
      return i + 1 < rows.length ? rows[i + 1].top - pad : scrollerEl.scrollHeight;
    }
    if (i < 0) i = rows.length - 1;
    if (rows[i].top + pad < st) return Math.max(rows[i].top - pad, st - pg); // back up this row
    if (i === 0) return 0;
    // The row above: its top, or its bottom first when it is taller than the window.
    return Math.max(rows[i - 1].top - pad, rows[i - 1].bottom + pad - ch);
  }
  function stepRow(dir) {
    if (!active || !ordered || !scrollerEl) return;
    scrollGridTo(rowStepTop(dir));
  }

  // After the initial render, if the grid doesn't even fill the viewport there's
  // nothing to scroll — pull one chunk so the experience isn't a dead end.
  function maybePreload() {
    if (!scrollerEl || sweeping || fullyHydrated || softDone || !settings.galleryAutoLoad) return;
    if (scrollerEl.scrollHeight <= scrollerEl.clientHeight + 8) hydratePage(false);
  }

  OBR._galleryLoadMore = () => hydratePage(false); // progressive chunk (tests)
  OBR._galleryRescan = () => hydratePage(true);    // "Load all" (button + tests)
  OBR._gallerySweepRewaits = () => rewaits; // state (tests)

  /* ---- hands-free auto-scroll: rAF-driven smooth descent of the masonry wall ----
   * Toggle on and the wall scrolls down by itself; near the bottom it keeps pulling more
   * lazy images (explicit-gesture semantics: ignores galleryAutoLoad, pushes once past a
   * soft-stop) so you can passively browse. Stops at the genuine end, on toggle, on any
   * manual scroll/key/wheel, on lightbox open, and on close. */
  const AUTO_DT_CAP = 0.05; // s — cap per-frame delta so a backgrounded/janky tab can't lurch
  const AUTO_PIN    = 2;    // px from true bottom that counts as "pinned"

  function autoStep(ts) {
    if (!autoScroll || !active || !scrollerEl) { autoRaf = 0; return; }
    if (lightboxIndex >= 0) { stopAutoScroll(); return; }
    if (!autoPrevTs) { autoPrevTs = ts; autoRaf = requestAnimationFrame(autoStep); return; }
    let dt = (ts - autoPrevTs) / 1000; autoPrevTs = ts;
    if (dt > AUTO_DT_CAP) dt = AUTO_DT_CAP; if (dt < 0) dt = 0;

    const speed = Math.max(1, settings.galleryAutoScrollSpeed || 60); // px/sec, read live
    autoFrac += speed * dt;
    const whole = Math.floor(autoFrac);
    if (whole >= 1) { autoFrac -= whole; steer(1); scrollerEl.scrollTop += whole; } // browser clamps to range

    const remaining = scrollerEl.scrollHeight - scrollerEl.scrollTop - scrollerEl.clientHeight;
    const near = scrollerEl.clientHeight * 1.5;
    if (remaining >= near) autoRetriedAtBottom = false; // re-arm soft-stop retry when buffer returns

    // Binge feed near the bottom — ignore galleryAutoLoad, push past a soft stop ONCE per arrival.
    if (remaining < near && !sweeping && !fullyHydrated) {
      if (!softDone) hydratePage(false);
      else if (!autoRetriedAtBottom) { autoRetriedAtBottom = true; softDone = false; hydratePage(false); }
    }
    // Genuine end: pinned, nothing loading, feed exhausted (hard end or our soft retry came up empty).
    if (remaining <= AUTO_PIN && !sweeping && (fullyHydrated || (softDone && autoRetriedAtBottom))) {
      stopAutoScroll(); return;
    }
    autoRaf = requestAnimationFrame(autoStep);
  }

  function startAutoScroll() {
    if (!active || autoScroll) return;
    closeLightbox();
    autoScroll = true; autoPrevTs = 0; autoFrac = 0; autoRetriedAtBottom = false;
    updateAutoBtn();
    autoRaf = requestAnimationFrame(autoStep);
  }
  function stopAutoScroll() {
    if (!autoScroll && !autoRaf) return;
    autoScroll = false;
    if (autoRaf) { cancelAnimationFrame(autoRaf); autoRaf = 0; }
    autoPrevTs = 0; autoFrac = 0; autoRetriedAtBottom = false;
    updateAutoBtn();
  }
  function toggleAutoScroll() { autoScroll ? stopAutoScroll() : startAutoScroll(); }

  function updateAutoBtn() {
    const btn = wrap && wrap.querySelector('.autoscroll');
    if (!btn) return;
    btn.classList.toggle('on', autoScroll);
    btn.setAttribute('aria-pressed', autoScroll ? 'true' : 'false');
    btn.querySelector('.icon').innerHTML = autoScroll ? PAUSE_ICON : PLAY_ICON;
    btn.querySelector('.lbl').textContent = autoScroll ? OBR.t('galleryAutoScrollStop') : OBR.t('galleryAutoScroll');
    btn.title = autoScroll ? OBR.t('galleryAutoScrollStopTitle') : OBR.t('galleryAutoScrollTitle');
    fitBar(); // the speed box comes and goes with it
  }

  OBR._galleryAutoScroll = (on) => { on ? startAutoScroll() : stopAutoScroll(); }; // drive (tests)
  OBR._galleryAutoScrollOn = () => autoScroll;                                     // state (tests)

  /* -------------------------------------------------- lightbox */
  const STRIP_IDLE_MS = 2500;
  let stripTimer = 0;

  // Filmstrip thumbnails under the big image. Append-only by count (mirrors mergeNewImages)
  // so hydration growth never churns existing nodes or restarts their lazy-load.
  function buildFilmstrip() {
    if (!lbStrip) return;
    if (images.length <= 1) { lbStrip.replaceChildren(); lbStrip.style.display = 'none'; return; }
    lbStrip.style.display = 'flex';
    for (let idx = lbStrip.childElementCount; idx < images.length; idx++) {
      const im = images[idx];
      // A video's thumb is its poster, else a still <video> showing the first frame.
      const still = im.video && !im.poster;
      const t = document.createElement(still ? 'video' : 'img');
      t.className = 'lb-thumb';
      if (still) { t.muted = true; t.preload = 'metadata'; t.setAttribute('aria-label', OBR.t('galleryThumbnailAlt', [String(idx + 1)])); }
      else {
        t.loading = 'lazy';          // off-screen thumbs stay undecoded
        t.alt = OBR.t('galleryThumbnailAlt', [String(idx + 1)]);
      }
      if (im.video) t.src = im.poster || im.url;
      else showSmall(t, im); // the file the grid tile already loaded -> no new request
      t.dataset.idx = idx;
      t.addEventListener('click', (e) => { e.stopPropagation(); openLightbox(idx); });
      lbStrip.appendChild(t);
    }
    while (lbStrip.childElementCount > images.length) lbStrip.lastElementChild.remove();
  }
  function syncFilmstripActive(i) {
    if (!lbStrip || lbStrip.style.display === 'none') return;
    const thumbs = lbStrip.children;
    for (let k = 0; k < thumbs.length; k++) thumbs[k].classList.toggle('is-active', k === i);
    const el = thumbs[i];
    if (el) el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }
  function revealChrome() {          // show the filmstrip + top controls, then fade both after idle
    if (lightboxIndex < 0) return;
    if (lbStrip) lbStrip.classList.remove('is-hidden');
    if (lbControls) lbControls.classList.remove('is-hidden');
    clearTimeout(stripTimer);
    stripTimer = setTimeout(() => {
      if (root.activeElement?.matches(':focus-visible') && root.activeElement.closest('.lb-slideshow, .lb-strip')) return;
      if (lbStrip) lbStrip.classList.add('is-hidden');
      if (lbControls) lbControls.classList.add('is-hidden');
    }, STRIP_IDLE_MS);
  }
  function pinChrome() { clearTimeout(stripTimer); } // keep visible while the pointer is over a control

  /* ---- slideshow: auto-advance the big image, play once, stop at the end ---- */
  function slideDwellMs() { return Math.max(1, Math.min(30, settings.gallerySlideSeconds || 3)) * 1000; }
  function advanceSlide() {
    if (slideOn && lightboxIndex >= 0 && lightboxIndex < images.length - 1) openLightbox(lightboxIndex + 1, true);
  }
  // A video slide holds the slideshow until it ends (lbVideo's `ended` listener advances it). One
  // the page loops ends too: syncAutoNext takes its loop off while anything moves on after it.
  function waitsForEnd(i) { const im = images[i]; return !!im && !!im.video; }
  function scheduleSlide() {
    clearTimeout(slideTimer); slideTimer = 0;
    if (!slideOn || lightboxIndex < 0) return;
    if (lightboxIndex >= images.length - 1) { stopSlideshow(); return; } // reached the end -> auto-pause
    slideStartTs = Date.now();
    if (waitsForEnd(lightboxIndex)) {
      // Already over, or failed: it will not end (again), so it gets the dwell.
      if (lbVideo.ended || lbVideo.error) slideTimer = setTimeout(advanceSlide, slideDwellMs());
      return;
    }
    slideTimer = setTimeout(advanceSlide, slideDwellMs());
  }
  // Speed changed mid-play: re-aim the CURRENT image's timer at the new dwell measured from when
  // the image started — so +/- responds now without resetting the clock (repeated taps can't stall
  // it). A reduction below the elapsed time advances right away. A video waiting to end has no dwell.
  function applySlideSecsLive() {
    if (!slideOn || lightboxIndex < 0 || lightboxIndex >= images.length - 1 || waitsForEnd(lightboxIndex)) return;
    clearTimeout(slideTimer);
    const remaining = Math.max(0, slideDwellMs() - (Date.now() - slideStartTs));
    slideTimer = setTimeout(advanceSlide, remaining);
  }
  function startSlideshow() {
    if (lightboxIndex < 0 || slideOn) return;
    if (lightboxIndex >= images.length - 1) return; // nothing to advance to from the last image
    slideOn = true;
    updatePlayBtn();
    syncAutoNext();
    scheduleSlide();
  }
  function stopSlideshow() {
    if (!slideOn && !slideTimer) return;
    slideOn = false;
    clearTimeout(slideTimer); slideTimer = 0;
    updatePlayBtn();
    syncAutoNext();
  }
  function toggleSlideshow() { slideOn ? stopSlideshow() : startSlideshow(); }
  function updatePlayBtn() {
    const btn = wrap && wrap.querySelector('.lb-play');
    if (!btn) return;
    btn.classList.toggle('on', slideOn);
    btn.setAttribute('aria-pressed', slideOn ? 'true' : 'false');
    btn.innerHTML = slideOn ? PAUSE_ICON : PLAY_ICON;
    btn.title = slideOn ? OBR.t('gallerySlideshowPauseTitle') : OBR.t('gallerySlideshowStartTitle');
  }
  OBR._gallerySlideshow = (on) => { on ? startSlideshow() : stopSlideshow(); }; // drive (tests)
  OBR._gallerySlideshowOn = () => slideOn;                                      // state (tests)

  /* ---- auto-next: when the big view's video ends, play the next one (pictures are skipped) ---- */
  // On by its own button, which is remembered, or carried over from the grid's run.
  function nextOn() { return chain || !!settings.galleryVideoNext; }
  function setAutoNext(on) {
    settings.galleryVideoNext = on;
    OBR.saveSettings({ galleryVideoNext: on });
    if (!on) stopChain();
    syncAutoNext();
    if (on && lbVideo.ended) playNextLarge(); // switched on after the clip was already over
  }
  // The button, and the clip's own loop: a looping clip never ends, so it loops only while nothing
  // is to follow it. Read again whenever the slide, either switch or the set of videos changes.
  function syncAutoNext() {
    const im = images[lightboxIndex];
    if (!im || !im.video) return;
    const btn = wrap.querySelector('.lb-autonext');
    btn.classList.toggle('on', nextOn());
    btn.setAttribute('aria-pressed', nextOn() ? 'true' : 'false');
    lbVideo.loop = !!im.loop && !slideOn && !(nextOn() && nearVideo(1) >= 0);
  }
  // The nearest video after this slide (dir 1) or before it (-1), or -1.
  function nearVideo(dir) {
    let i = lightboxIndex + dir;
    while (images[i] && !playable(images[i])) i += dir;
    return images[i] ? i : -1;
  }
  function playNextLarge(dir = 1) {
    if (slideOn || !nextOn() || lightboxIndex < 0) return;
    const n = nearVideo(dir);
    if (n >= 0) openLightbox(n, true, dir);
  }
  // The skip buttons: that same next video, or the one before, now, whatever Auto-next and the
  // slideshow are set to.
  function skipVideo(dir) {
    const n = nearVideo(dir);
    if (lightboxIndex >= 0 && n >= 0) openLightbox(n, false, dir);
  }
  // Skipping and Auto-next need a second video in the grid, and a skip one on its side.
  function syncVideoNav() {
    const several = images.filter(playable).length > 1;
    wrap.querySelectorAll('.lb-skip, .lb-autonext').forEach((b) => { b.style.display = several ? '' : 'none'; });
    wrap.querySelector('.lb-skip-prev').disabled = nearVideo(-1) < 0;
    wrap.querySelector('.lb-skip-next').disabled = nearVideo(1) < 0;
    syncAutoNext();
  }

  /* ---- fit-width: read a tall page at full width (scrolls) vs shrink the page to fit ---- */
  function applyLightboxFit() {
    if (lbEl) lbEl.classList.toggle('lb-fit', fitWidth);
    updateFitBtn();
  }
  function updateFitBtn() {
    const btn = wrap && wrap.querySelector('.lb-fit-btn');
    if (!btn) return;
    btn.classList.toggle('on', fitWidth);
    btn.setAttribute('aria-pressed', fitWidth ? 'true' : 'false');
    btn.title = fitWidth ? OBR.t('galleryLightboxFitPageTitle') : OBR.t('galleryLightboxFitWidthTitle');
  }
  function toggleFit() {
    fitWidth = !fitWidth;
    settings.galleryFitWidth = fitWidth;
    applyLightboxFit();
    if (lbEl) lbEl.scrollTop = 0; // start a freshly-fit page at the top
    OBR.saveSettings({ galleryFitWidth: fitWidth });
  }
  OBR._galleryFitWidth = (on) => { fitWidth = !!on; settings.galleryFitWidth = fitWidth; applyLightboxFit(); OBR.saveSettings({ galleryFitWidth: fitWidth }); }; // drive (tests)
  OBR._galleryFitWidthOn = () => fitWidth; // state (tests)

  let lbDir = 1; // which way the slide on show was reached: -1 back, else 1
  function openLightbox(i, fromAuto, dir = 1) {
    lbDir = dir;
    stopAutoScroll(); // opening the lightbox is a manual interaction
    if (!images[i].video) stopChain(); // a picture is not part of the grid's run of videos
    lightboxIndex = i;
    if (fitWidth && lbEl) lbEl.scrollTop = 0; // each page starts at the top in fit-width reading
    const from = tileTime(i);
    pauseTiles();
    showLbMedia(images[i], i, from);
    lbCounter.textContent = OBR.t('galleryLightboxCounter', [String(i + 1), String(images.length)]);
    if (!lbEl.classList.contains('open')) lbEl.append(wrap.querySelector('.status'));
    lbEl.classList.add('open');
    if (!lbEl.contains(root.activeElement)) lbEl.focus({ preventScroll: true });
    const multi = images.length > 1;                          // a slideshow needs >1 image
    const play = wrap.querySelector('.lb-play');
    const secs = wrap.querySelector('.lb-secs');
    if (play) play.style.display = multi ? '' : 'none';
    if (secs) secs.style.display = multi ? '' : 'none';
    syncVideoNav();
    buildFilmstrip();
    syncFilmstripActive(i);
    if (!fromAuto) revealChrome(); // don't pop the controls/filmstrip up on every auto-advance
    if (slideOn) scheduleSlide();  // (re)arm the dwell after any navigation while playing
  }
  // The file the big view shows: the narrowest one as wide as the screen, since a wider one looks the
  // same there; the widest when none is. The one on show already, if that is wide enough. Only from the
  // list that one is in: another of the page's can be another crop, or a format the browser cannot show.
  // Page zoom below 100% makes the window wider than the screen, counted in the pixels a file is drawn in.
  function bigFile(im) {
    const here = im.pick ? null : im.shown || im.url, at = (u) => resolveUrl(u, location.href);
    const set = im.pick ? im.pick.srcset : ((im.ask && im.ask.sets) || []).find((s) => OBR.srcsetUrls(s).some((u) => at(u) === here));
    const wide = OBR.srcsetFrom(set, Math.max(screen.width, window.innerWidth) * Math.max(1, window.devicePixelRatio)).map(at);
    return (wide.includes(here) ? here : wide[0] || (set && at(bestFromSrcset(set)))) || im.full || im.url;
  }
  // Put slide `im` in the big view: the picture, or the video with its native controls, started
  // at `from` seconds (where its tile player stopped, else the beginning). The click (or key) that
  // got here is the gesture Chrome wants before it plays sound; a slideshow advance may have
  // none, so a refused play retries muted, and the controls can unmute it.
  function showLbMedia(im, i, from) {
    lbEl.classList.toggle('lb-is-video', !!im.video);
    if (!im.video) {
      stopLbVideo();
      askAs(lbImg, im);
      lbImg.src = bigFile(im);
      lbImg.alt = OBR.t('galleryImageAlt', [String(i + 1)]);
      return;
    }
    if (im.poster) lbVideo.poster = im.poster; else lbVideo.removeAttribute('poster');
    lbVideo.setAttribute('aria-label', OBR.t('galleryVideoAlt', [String(i + 1)]));
    // The same slide shown again (its filmstrip thumb, an arrow in a one-item gallery) keeps its place.
    if (lbVideo.getAttribute('src') !== im.url) {
      autoMuted.delete(lbVideo); // a mute we chose ends with its video
      applyRate(lbVideo); applySound(lbVideo);
      lbVideo.src = im.url;
      lbVideo.currentTime = from || 0; // before the metadata loads, this sets where playback starts
    }
    const p = lbVideo.play();
    if (p) p.catch((e) => {
      if (e && e.name === 'NotAllowedError' && !lbVideo.muted && lightboxIndex === i) {
        autoMuted.add(lbVideo); lbVideo.muted = true;
        lbVideo.play().catch(() => {});
      }
    });
  }
  // Pause and unload the big view's video, so leaving it (or the gallery, whose close only hides
  // the overlay) stops the sound and the download.
  function stopLbVideo() {
    if (!lbVideo || !lbVideo.getAttribute('src')) return;
    lbVideo.pause();
    lbVideo.removeAttribute('src');
    lbVideo.load();
  }
  function toggleLbVideo() {
    if (lbVideo.paused) lbVideo.play().catch(() => {});
    else lbVideo.pause();
  }
  function closeLightbox() {
    const lastIdx = lightboxIndex; // remember where paging through the big view left off
    if (lastIdx >= 0) wrap.querySelector('.bar').append(lbEl.querySelector('.status'));
    lbEl.classList.remove('open');
    stopLbVideo();
    lightboxIndex = -1;
    clearTimeout(stripTimer);
    if (active && lastIdx >= 0) wrap.focus({ preventScroll: true });
    stopSlideshow();
    stopChain();
    scrollGridToIndex(lastIdx); // carry that position back so the just-viewed image is on screen
    if (filterPending) refreshFilter();
  }
  function step(dir) {
    if (lightboxIndex < 0 || !images.length) return;
    lightboxIndex = (lightboxIndex + dir + images.length) % images.length;
    openLightbox(lightboxIndex, false, dir);
  }

  /* -------------------------------------------------- open / close */
  // opts.trigger === 'auto': opened by the auto-open sentinel (no gesture) — show the
  // transient "Auto-opened" chip with its escape hatch.
  // First trigger wins within one mode, except over a Smart pick (`unsure`), which may yet open nothing:
  // there a trigger of the user's wins. A close or a switch to the reader invalidates the
  // generation, so a delayed storage read cannot finish an open the user has left behind.
  let opening = null; // the open under way; its `done` is the promise a second trigger gets too
  let openGen = 0;
  async function open(opts) {
    // Door 0: never BUILD into a dead world. background.js dispatches even after its probe
    // detects the orphan (it only records the failure), so a trigger after the banner would
    // otherwise re-open an overlay that nothing in this world can drive — the state the
    // teardown then has to rescue. Refusing here means there is nothing to rescue.
    if (OBR._ctxDead()) return void OBR._ctxLost(hardTeardown);
    const auto = !!opts && opts.trigger === 'auto';
    if (active || (auto && picking)) return; // the user has just clicked the icon: that pick decides
    if (opening && !(opening.unsure && !auto) && (!opening.autoKey || opening.autoKey === OBR._autoPageKey())) return opening.done;
    const attempt = { autoKey: auto && OBR._autoPageKey(), unsure: auto || !!(opts && opts.orText) };
    opening = attempt;
    attempt.done = (async () => {
      try {
        if (OBR.close && !attempt.unsure) OBR.close({ suppress: false });
        return await openInner(opts, attempt);
      } finally { if (opening === attempt) opening = null; }
    })();
    return attempt.done;
  }

  // Do the page's pictures really load? A blocked or missing file promises as much as a good one, so
  // where Smart pick chose image mode, three must have loaded (half, on a page of fewer): more than the
  // logos a page of blocked pictures still shows. Those the page shows count, and for the rest it asks
  // for a few, spread over the page, each the file its tile would ask for. Slow is not blocked, so `ms`
  // without a verdict is a yes, and so is an address the page's own script has yet to fill in. Fewer
  // than `min` without the known failures is a no: the sentinel counted before those had failed.
  // Auto-open has its later looks to wait with, so there (`sized`) one still coming with no size yet, an
  // icon as likely as not, is no picture either.
  // Resolves to '' for a yes, else to what was wrong, for the console.
  const LOAD_SAMPLE = 8;
  function picturesLoad(ms, min, sized) {
    const { n: all, loading, sure, rest } = countMedia(true);
    const n = sized ? all - loading : all;
    if (n < min) return Promise.resolve(`only ${n} of the ${min} pictures needed (avatars and small, hidden or failed ones do not count)`);
    const need = Math.min(3, Math.ceil(n / 2));
    const list = rest.filter((r) => !/[{}]|%7B/i.test(r.url));
    const k = Math.min(LOAD_SAMPLE, list.length);
    let came = sure, left = k;
    return new Promise((done) => {
      const tell = () => {
        if (came >= need) done('');
        else if (came + left + rest.length - list.length < need) done(`the pictures here do not load (${came} came, ${need} needed, ${n} on the page)`);
        else if (!left) done('');
      };
      tell();
      if (came >= need) return;
      const px = Math.ceil((window.innerWidth - 24) / columnCount() / window.devicePixelRatio);
      for (let i = 0; i < k; i++) {
        const { url, e, img } = list[Math.round(i * (list.length - 1) / Math.max(1, k - 1))];
        const el = new Image();
        askAs(el, e || {});
        el.addEventListener('load', () => { came++; left--; tell(); });
        el.addEventListener('error', () => { left--; tell(); });
        const pick = img && choiceOf(img, e.lazy && e.url);
        if (pick) { el.sizes = atLeast(pick.sizes, px); el.srcset = pick.srcset; }
        if (!pick || pick.src) el.src = pick ? pick.src : url;
      }
      setTimeout(() => done(''), ms);
    });
  }

  async function openInner(opts, attempt) {
    if (active) return;
    const autoKey = attempt.autoKey;
    const gen = ++openGen;
    const trigger = opts && opts.trigger;
    const t = OBR._timer ? OBR._timer('[OBR gallery]') : null; // local debug timing (see settings.js)
    const loaded = await OBR.loadSettings();
    if (gen !== openGen || (autoKey && !OBR._autoOpenCurrent(autoKey))) return;
    settings = loaded;
    await OBR.uiLanguageOnce(settings); // the overlay is drawn once per page, in this language
    if (gen !== openGen) return;
    // Per-site layout memory: a host reopens in the layout (+ column count) you left it in. Wall
    // is the default; a site only opens Ordered if it was remembered that way.
    galleryHost = OBR.normalizeHost ? OBR.normalizeHost(location.href) : '';
    let pref = null;
    try { pref = OBR.loadGalleryPref ? await OBR.loadGalleryPref(galleryHost) : null; } catch (e) { pref = null; }
    if (gen !== openGen) return;
    ordered = pref ? !!pref.ordered : false;
    if (pref && typeof pref.cols === 'number') settings[ordered ? 'galleryOrderedCols' : 'galleryColumns'] = pref.cols;
    fitWidth = !!settings.galleryFitWidth;
    // Per-site image filter (hidden patterns). Fresh filter state each open.
    revealHidden = false; lastHide = null;
    kind = 'all';
    await loadImageFilter();
    if (gen !== openGen || (autoKey && !OBR._autoOpenCurrent(autoKey))) return;
    if (t) t.mark('settings'); // settings + per-site layout/filter storage reads
    if (attempt.unsure) {
      // Smart pick chose image mode: the icon's (`orText`, how long it may still take), or auto-open's.
      const orText = opts.orText;
      const bad = !(orText || OBR.matchSiteRule(location.href, settings.siteRules) === 'auto') ? ''
        : await picturesLoad(orText || PICK_WAIT_MS, orText ? 1 : settings.autoGalleryMin || OBR.DEFAULTS.autoGalleryMin, !orText)
          || (countMedia(true).n ? '' : 'the page took its pictures away meanwhile');
      if (gen !== openGen || (autoKey && (!OBR._autoOpenCurrent(autoKey) || shown('obr-host')))) return; // left, or the user is reading
      if (opts.from && opts.from !== OBR._autoPageKey()) return 'moved';
      attempt.unsure = false;
      if (t) t.mark('check');
      if (bad) {
        try { console.info(`[OpenBookReader] image mode not opened: ${bad}${orText ? ' → text' : ''}`); } catch (e) { /* */ }
        if (orText) {
          opening = null; // the reader's open now, so image mode can still be asked for over it
          await OBR.open();
        } else if (OBR._sentinelAgain) OBR._sentinelAgain(); // the page may still be filling in
        return;
      }
      if (OBR.close) OBR.close({ suppress: false });
    }
    build();
    applyStylesheet();
    updateLayoutToggle();  // reflect the resolved layout on the Wall/Ordered switch
    applyLightboxFit();    // reflect the persisted lightbox fit-width preference
    if (autoSpeedEl) autoSpeedEl.value = settings.galleryAutoScrollSpeed || 60; // reflect the persisted speed
    if (lbSecsEl) lbSecsEl.value = settings.gallerySlideSeconds || 3;           // reflect the persisted slideshow secs
    lbRateEl.value = settings.galleryVideoRate;                                 // and the videos' speed
    savedPageX = window.scrollX; savedPageY = window.scrollY; // restored on close
    let pageUrls = [], pastUrls = new Set(), scanWhy = '';
    try { ({ onScreen: pageUrls, past: pastUrls } = pageImages()); } catch (e) { pageUrls = []; scanWhy = 'page scan threw: ' + e.message + ' -> '; } // never break an open
    // Unmoved since a page-syncing close: the image it revealed is still where it left it. Its
    // own top, not scrollY, so an article in its own scroll box counts too.
    let back = null;
    try {
      const el = closeSpot && liveCopyOf(closeSpot.url);
      if (el && Math.abs(el.getBoundingClientRect().top - closeSpot.top) < 1) back = closeSpot;
    } catch (e) { back = null; }
    // Fresh hydration cursor per open, from where the page stands: the grid can open mid-way, and
    // a first chunk swept from the page's top would find nothing new and pause loading.
    sweepHeight = document.documentElement.scrollHeight;
    sweepY = savedPageY; topY = savedPageY > 0 ? 0 : null; fullyHydrated = false; softDone = false; endSweeps = 0; rewaits = 0; dryRewaits = 0; pageGrew = false;
    autoScroll = false; autoFrac = 0; autoRetriedAtBottom = false; // fresh auto-scroll state
    slideOn = false; clearTimeout(slideTimer); slideTimer = 0; // fresh slideshow state
    if (!host.isConnected) document.documentElement.appendChild(host);
    host.style.display = '';
    unlockScroll = OBR.lockPageScroll();
    watchCtx();
    active = true;
    restoreFocus = OBR.focusOverlay(wrap);
    OBR.refreshWindowFs(syncFs); // the reader, or the browser, may have changed it while this was closed
    openedByAuto = trigger === 'auto';
    if (t) t.mark('build');
    measureBar(); // the host shows again, so there is a layout; render's own fitBar measures the rest
    render();        // collect() scans the DOM for images, then lays out the grid
    if (OBR.bumpUsage) OBR.bumpUsage(); // engagement counters: opens + distinct days (local)
    let placed = '';
    try { placed = placeOpenGrid(pageUrls, back); } catch (e) { placed = 'placement threw: ' + e.message; } // the grid's top
    let cue = 'none';
    if (placed.startsWith('page:')) { try { cue = cueOpen(pastUrls); } catch (e) { clearCue(); cue = 'threw: ' + e.message; } }
    openWhy = scanWhy + placed + ' cue: ' + cue;
    // Up on every open, wherever the grid was placed.
    overBar = atEdge = gridPressed = false; steerUntil = undoEnds = 0; barAt = scrollerEl.scrollTop; showBar();
    openBack = placed.startsWith('back:') ? back : null;
    const top = captureAnchor();
    openTopUrl = top.idx >= 0 && images[top.idx] ? images[top.idx].url : '';
    openTopOffset = top.offset;
    if (t) t.mark('render');
    startWatching(); // pick up late/lazy/inserted images without user action
    maybePreload();  // if the grid is shorter than the viewport, pull one chunk now
    if (t) { t.mark('watch'); t.flush('imgs=' + (images ? images.length : 0) + ' at=' + openWhy); }
    if (trigger === 'auto') OBR._showAutoChip('opened'); else OBR._hideAutoChip();
  }
  // Records a USER-initiated dismissal into the shared auto-open suppression set —
  // internal close paths (mode switch, the reader's defensive cross-close) pass
  // { suppress: false }. Mirrors reader.js close(); see there for the why.
  /* Same watchdog as reader.js — an extension reload leaves this overlay live and dead at once.
   * Poll rather than hold a port open: a port would keep the service worker alive for the whole
   * session, against the on-demand premise. See the note in reader.js. */
  let ctxTimer = 0;
  function watchCtx() {
    clearInterval(ctxTimer);
    ctxTimer = setInterval(() => {
      if (!active) return void clearInterval(ctxTimer);
      if (!OBR._ctxDead()) return;
      clearInterval(ctxTimer);
      OBR._ctxLost(hardTeardown);
    }, 3000);
  }

  /* Close without touching chrome.*: the normal close() flushes three settings through
   * chrome.storage, which is exactly what is broken here. */
  function hardTeardown() {
    openGen++;
    const wasActive = active;
    active = false;
    clearInterval(ctxTimer);
    try { stopAutoScroll(); } catch (e) { /* */ }
    try { stopWatching(); } catch (e) { /* */ }
    try { clearCue(); } catch (e) { /* */ }
    // closeLightbox stops the slideshow, which otherwise keeps re-arming itself against a
    // DETACHED tree and pulling full-size images off the network long after the gallery is gone.
    try { closeLightbox(); } catch (e) { /* */ }
    try { unlockScroll?.(); } catch (e) { /* */ }
    unlockScroll = null;
    try { OBR.leaveFullscreen(); } catch (e) { /* */ }
    try { if (host) host.remove(); } catch (e) { /* */ }
    OBR._hideAutoChip();
    restoreFocus?.();
    restoreFocus = null;
    // Progressive hydration physically scrolls the host page; without this the user is left
    // hundreds of screens down a page they never scrolled. Pure DOM — nothing stops us doing it.
    if (wasActive) window.scrollTo({ left: savedPageX, top: savedPageY, behavior: 'instant' });
  }

  function close(opts) {
    openGen++; // invalidate pending reads even before the gallery becomes active
    if (!active) return;
    clearInterval(ctxTimer);
    if (!(opts && opts.suppress === false)) {
      if (OBR._autoSuppress) OBR._autoSuppress();
      OBR.leaveFullscreen(); // done browsing ends full screen; a mode switch keeps it
    }
    stopAutoScroll(); // cancel the rAF before hiding the host (no orphan scrollTop writes)
    speedSetting.flush();     // persist a just-edited speed before a reopen reads storage
    slideSecsSetting.flush(); // persist a just-edited slideshow dwell too
    rateSetting.flush(); volumeSetting.flush(); // and the videos' speed and volume
    flushSize();              // persist a just-dragged size (column count) too
    stopWatching();
    clearCue();
    pauseTiles(); // close only hides the overlay: a playing tile would keep its sound
    const lbIdx = lightboxIndex;
    closeLightbox();
    // Where the grid is, measured while it is still shown: the picture open in the big view,
    // else the tile at the top.
    const at = lbIdx >= 0 ? { idx: lbIdx, offset: 0 } : captureAnchor();
    const atUrl = at.idx >= 0 && images[at.idx] ? images[at.idx].url : '';
    const gridScrolled = !!scrollerEl && scrollerEl.scrollTop > 0;
    host.style.display = 'none';
    OBR._hideAutoChip();
    unlockScroll?.(); // a sweep already released it
    unlockScroll = null;
    // Only a grid that moved moves the page: untouched, it still shows what the page did. Moved
    // means the big view is open, or the top tile or its offset is not what open placed. A grid
    // empty at open moved if it scrolled at all.
    const sameOffset = Math.abs(at.offset - openTopOffset) < 2;
    let target = null, why = '';
    const unmovedFast = lbIdx < 0 && !!openTopUrl && atUrl === openTopUrl && sameOffset;
    try { target = atUrl && !unmovedFast ? liveCopyOf(atUrl) : null; } catch (e) { why = 'scan threw: ' + e.message; }
    // Hiding an image re-collects, and the same picture can come back under a new URL.
    const samePicture = atUrl === openTopUrl || (!!target && !!openTopUrl && liveUrls(target, galleryImgEntry(target)).has(openTopUrl));
    const moved = lbIdx >= 0 || (openTopUrl ? !(samePicture && sameOffset) : gridScrolled);
    const url = moved ? atUrl : '';
    if (!moved) target = null;
    if (target) { try { OBR._revealOnPage(target); } catch (e) { target = null; why = 'reveal threw: ' + e.message; } }
    // Else back where it was: the page may have been scrolled to hydrate.
    if (!target) window.scrollTo({ left: savedPageX, top: savedPageY, behavior: 'instant' });
    // An unmoved close puts the page back where this open found it, so a spot it restored stays good.
    closeSpot = target ? { url: url, offset: at.offset, top: target.getBoundingClientRect().top } : !moved ? openBack : null;
    closeWhy = (target ? 'synced:' : why ? why + ' at ' : url ? 'no live copy:' : 'unmoved:') + at.idx;
    active = false;
    restoreFocus?.();
    restoreFocus = null;
    // Engagement chip moment — user-initiated closes only, mirroring reader.js close().
    // An AUTO-opened gallery the user closes is skipped outright (the gallery has no
    // "finished" signal to tell a satisfied close from a dismissal — err quiet).
    if (!openedByAuto
      && !(opts && opts.suppress === false) && OBR._maybeEngageAsk) OBR._maybeEngageAsk();
  }
  function toggle() { return active ? close() : open(); }

  OBR.openGallery = open;

  // Debug-mode state snapshot — the gallery half of OBR._diagReader (see reader.js).
  OBR._diagGallery = function () {
    return { active: active, opening: !!opening, unsure: !!opening && opening.unsure, picking: !!picking, built: built, openAt: openWhy, closeAt: closeWhy };
  };
  OBR.closeGallery = close;
  OBR.toggleGallery = toggle;

  // Toolbar-icon auto-mode (background.js calls this on action click). If a mode is
  // already open, just close it (predictable toggle-off). Otherwise auto-pick by a
  // two-signal rule: open the gallery only when the page is image-heavy
  // (>= autoGalleryMin images and videos) AND NOT a substantial article — i.e. fewer than
  // autoTextMinWords words of real prose (OBR._articleWordCount, live-DOM, not
  // Readability) and no long stretch of text (OBR._textRun). A real article always wins (you came
  // to read), so a figure-rich long read opens in the reader, not the gallery. Image
  // count alone is unreliable; the text signal is what disambiguates a photo board
  // from an illustrated essay. The keyboard commands bypass this entirely.
  // A page still loading can be all icons whose sizes nobody knows yet. Where those would decide, the
  // pick waits for them, PICK_WAIT_MS at most. A second click meanwhile joins the first, unless a
  // shortcut has opened a mode by then: that click closes it, like any other.
  // Resolves once the mode is on screen (or closed), to
  // 'closed-text' | 'closed-images' | 'images' | 'text' | 'overtaken'.
  const PICK_WAIT_MS = 1500;
  let picking = null;
  const shown = (id) => {
    const h = document.getElementById(id);
    return !!h && getComputedStyle(h).display !== 'none';
  };
  OBR._autoToggle = () => {
    if (picking && !shown('obr-host') && !shown('obr-gallery-host')) return picking;
    const mine = autoToggle().finally(() => { if (picking === mine) picking = null; });
    return (picking = mine);
  };
  function autoToggle(again) {
    const gen = openGen; // either mode opening moves it on
    const from = OBR._autoPageKey();
    if (shown('obr-host')) { if (OBR.close) OBR.close(); return Promise.resolve('closed-text'); }
    if (shown('obr-gallery-host')) { close(); return Promise.resolve('closed-images'); }
    const load = OBR.loadSettings ? OBR.loadSettings() : Promise.resolve(OBR.DEFAULTS);
    return Promise.all([load, loadImageFilter()]).then(async ([s]) => {
      // Sync the module-local settings (imageCount()'s avatar filter reads them) so a
      // pre-open auto-mode decision honors the user's galleryHideAvatars, not DEFAULTS;
      // loadImageFilter() above does the same for the site's hidden images.
      if (s) settings = Object.assign({}, settings, s);
      // Per-site rule wins over the auto-pick ladder (toolbar icon only; keyboard commands
      // and context-menu submodes bypass _autoToggle entirely). Most-specific rule wins.
      const ruled = () => {
        const m = OBR.matchSiteRule ? OBR.matchSiteRule(location.href, s && s.siteRules) : null;
        return m === 'images' || m === 'text' ? m : null;
      };
      const min = (s && s.autoGalleryMin) || 0;
      const minWords = (s && s.autoTextMinWords) || 0;
      let n = 0, loading = 0, waited = 0;
      const count = () => { try { ({ n, loading } = countMedia(true)); } catch (e) { n = loading = 0; } };
      const undecided = () => min > 0 && n >= min && n - loading < min;
      if (!ruled()) {
        count();
        if (undecided() && !(minWords > 0 && safeWordCount() >= minWords)) {
          const from = performance.now();
          while (undecided() && waited < PICK_WAIT_MS) {
            await new Promise((r) => setTimeout(r, 100));
            // A shortcut wins, closed again by now or not. One pressed just before the click has moved
            // openGen already, and shows here once its mode is up.
            if (gen !== openGen || shown('obr-host') || shown('obr-gallery-host')) return 'overtaken';
            count();
            waited = Math.round(performance.now() - from);
          }
        }
      }
      const override = ruled(); // read after the wait: an app-style page may have moved to another address
      if (override) {
        try { console.info(`[OpenBookReader] auto-mode → ${override}: per-site rule matched ${location.host}${location.pathname}`); } catch (e) { /* */ }
        await (override === 'images' ? open() : OBR.open && OBR.open());
        return override;
      }
      // Only scan the page's prose when image count alone would send us to the gallery.
      let words = -1; // -1 = not computed; else = words in substantial prose paragraphs
      let mode, reason;
      if (min <= 0) {
        mode = 'text'; reason = 'auto-gallery off (autoGalleryMin=0)';
      } else if (n < min) {
        mode = 'text'; reason = `only ${n} image(s) and video(s), below autoGalleryMin ${min}`;
      } else if (minWords > 0 && (words = safeWordCount()) >= minWords) {
        mode = 'text'; reason = `${words} words of real prose (>= autoTextMinWords ${minWords}) — article wins`;
      } else {
        mode = 'images';
        reason = minWords > 0
          ? `${n} images and videos, and only ${words} words of prose (< autoTextMinWords ${minWords})`
          : `${n} images and videos (>= ${min}); prose check off (autoTextMinWords=0)`;
      }
      // Why this mode was picked — open the page's DevTools console to see it.
      try {
        console.info(`[OpenBookReader] auto-mode → ${mode}: ${reason}  ` +
          `{media:${n}, proseWords:${words < 0 ? 'n/a' : words}, autoGalleryMin:${min}, autoTextMinWords:${minWords}, waitedMs:${waited}}`);
      } catch (e) { /* console may be unavailable */ }
      if (mode === 'images') {
        // An app-style page that moved to another address meanwhile is judged afresh, once.
        const how = await open({ orText: Math.max(300, PICK_WAIT_MS - waited), from: again ? '' : from });
        return how === 'moved' ? autoToggle(true) : active ? 'images' : 'text';
      }
      if (OBR.open) await OBR.open();
      return 'text';
    });
  }
  // A long stretch of text counts too, as it does for auto-open: an article is one whatever its tags.
  function safeWordCount() {
    try {
      const words = OBR._articleWordCount(), run = OBR._textRun();
      return run >= OBR.RUN_WORDS ? Math.max(words, run) : words;
    } catch (e) { return 0; }
  }

  /* -------------------------------------------------- keyboard */
  // True when a form control inside the gallery holds focus — then leave scroll/space keys
  // to it (e.g. the column-width slider's PageUp/Down, the select-all checkbox's Space).
  function isFormFocused() {
    const a = root && root.activeElement;
    return !!a && /^(input|select|textarea|button)$/i.test(a.tagName);
  }

  document.addEventListener('keydown', (e) => {
    if (!active) return;
    if (OBR._ctxDead()) return void OBR._ctxLost(hardTeardown); // same three doors as reader.js
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (hideMenuOpen()) return OBR.tabWithin(e, hideMenuEl);
      if (lightboxIndex >= 0) revealChrome(); else showBar();
      return OBR.tabWithin(e, lightboxIndex >= 0 ? lbEl : wrap);
    }
    if (e.key === 'Enter' && !root.activeElement) { e.preventDefault(); e.stopPropagation(); return; }
    if (hideMenuOpen()) { // the Hide popover owns keys while it's up
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeHideMenu(); }
      return;
    }
    if (lightboxIndex >= 0) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLightbox(); }
      else if (isFormFocused()) { /* editing the seconds field — leave caret/typing keys to it */ }
      // Space plays/pauses a video, as in every player; on a picture it is "next". Taking it
      // here also keeps the focused video's own Space handling from toggling it a second time.
      else if (e.key === ' ' && images[lightboxIndex] && images[lightboxIndex].video) { e.preventDefault(); e.stopPropagation(); toggleLbVideo(); }
      else if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); step(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); step(-1); }
      // F toggles fit-width reading (fill the width + scroll a tall page vs shrink-to-fit).
      else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); toggleFit(); }
      // A toggles the slideshow; +/- nudge its per-image dwell (guard ctrl/meta so browser zoom still works).
      else if ((e.key === 'a' || e.key === 'A') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); toggleSlideshow(); }
      else if ((e.key === '+' || e.key === '=') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); slideSecsSetting.nudge(+1); }
      else if ((e.key === '-' || e.key === '_') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); slideSecsSetting.nudge(-1); }
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); close();
    } else if (scrollerEl && (e.key === 'a' || e.key === 'A') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Auto-scroll toggle + speed nudge work regardless of focus — the gallery's only form
      // controls (size slider, select-all checkbox) don't use a / + / -, so there's no clash.
      e.preventDefault(); e.stopPropagation(); toggleAutoScroll();
    } else if (scrollerEl && (e.key === '+' || e.key === '=') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation(); speedSetting.nudge(+20); // guard ctrl/meta so browser zoom still works
    } else if (scrollerEl && (e.key === '-' || e.key === '_') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation(); speedSetting.nudge(-20);
    } else if (e.key === ' ' && root && root.activeElement && root.activeElement.tagName === 'VIDEO') {
      // A focused tile player owns Space, as in the big view. Taking it here (rather than letting
      // it through) also stops the grid scrolling the player away while it keeps playing.
      e.preventDefault(); e.stopPropagation();
      const v = root.activeElement;
      if (v.paused) v.play().catch(() => {}); else v.pause();
    } else if (scrollerEl && !isFormFocused()) {
      // The overlay scroll-locks the page and the grid scrolls inside its own (unfocused)
      // container, so PageUp/Down/Home/End/space/arrows have no native target — drive it.
      const pg = Math.max(40, gridHeight() * 0.9);
      let top = null;
      if (e.key === 'PageDown') top = scrollerEl.scrollTop + pg;
      else if (e.key === 'PageUp') top = scrollerEl.scrollTop - pg;
      else if (e.key === ' ') top = scrollerEl.scrollTop + (e.shiftKey ? -pg : pg);
      // The arrows step one row in Ordered, as the toolbar's Next row does; Wall has no rows.
      else if (e.key === 'ArrowDown') top = ordered ? rowStepTop(1) : scrollerEl.scrollTop + 80;
      else if (e.key === 'ArrowUp') top = ordered ? rowStepTop(-1) : scrollerEl.scrollTop - 80;
      else if (e.key === 'Home') top = 0;
      else if (e.key === 'End') top = scrollerEl.scrollHeight;
      if (top !== null) {
        e.preventDefault(); e.stopPropagation();
        scrollGridTo(top);
      }
    } else if (scrollerEl) { // a control has focus: the browser itself scrolls the grid on these
      steer(/^(PageDown|ArrowDown|End)$/.test(e.key) ? 1 : /^(PageUp|ArrowUp|Home)$/.test(e.key) ? -1 : 0);
    }
  }, true);
})();

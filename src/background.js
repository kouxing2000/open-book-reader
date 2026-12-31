/* Open Book Reader — background service worker (MV3)
 *
 * Injects the reader on demand (toolbar click or Alt+B command).
 * Nothing runs against a page until the user explicitly invokes it.
 */

// Reuse the shared settings helpers (host normalization + the legacy sites→siteRules
// migration) instead of re-implementing them here. settings.js touches no DOM at load
// time, so a classic service worker can importScripts it. Leading slash = resolve from
// the extension root (this worker lives in src/, so a bare 'src/…' path would double up).
// MV3 evicts this worker after ~30s idle, so a trigger arriving cold pays for this whole
// top-level evaluation before ANY listener can run — the usual cause of "the first press did
// nothing, the next one was instant". performance.now() in a worker is measured from the
// worker's own creation, so these two readings ARE the cold-start cost, reported by swLog().
const SW_IMPORT_T0 = performance.now();
importScripts('/src/content/settings.js');
const SW_IMPORT_MS = Math.round(performance.now() - SW_IMPORT_T0);
const OBR = globalThis.OBR;

const FILES = [
  'src/content/settings.js',     // defines globalThis.OBR.DEFAULTS
  'src/content/readability.js',  // bundled Mozilla Readability (Apache-2.0)
  'src/content/reader.style.js', // reader stylesheet (OBR._readerCSS); loads before reader.js
  'src/content/qrcode.js',       // vendored qrcode-generator (MIT); the print branding QR
  'src/content/turndown.js',     // vendored Turndown (MIT); the ⤓ Markdown export
  'src/content/reader.js',       // text engine; exposes OBR.toggle()
  'src/content/zip.js',          // OBR._buildZip (the gallery's ZIP download and the EPUB)
  'src/content/epub.js',         // the ⤓ EPUB export's book and pictures (OBR._buildEpub)
  'src/content/gallery.js',      // image-gallery mode; exposes OBR.toggleGallery()
  'src/content/notice.js'        // OBR._notice — the page-level banner (reader.js paint check)
];

// The banner alone, for a page where the ENGINE cannot be trusted to draw anything (an orphaned
// isolated world). Self-contained by design — see the constraints at the top of notice.js.
const NOTICE_FILES = ['src/content/notice.js'];

/* The schemes the injection guard refuses to even attempt. Deliberately NARROW: file:// is not
 * here because it WORKS once the user grants file access, and widening this would take that away. */
const RESTRICTED_SCHEME = /^(chrome|edge|about|chrome-extension|edge-extension|view-source):/i;

/* Is this failure the browser's rule rather than our fault? A different, WIDER question than the
 * guard above, and it decides one thing only: whether the blocked popup offers a Report link.
 * It has to match what that popup's own bullet list already tells the user — the Web Store and
 * local files are named there, so classifying them as our fault would have the popup contradict
 * itself one line apart and invite reports about something no release can change.
 * Not knowable from the URL, and therefore deliberately failing CLOSED (report offered) rather
 * than open: a page that is scriptable in principle but failed transiently. */
function isHardBlock(url) {
  if (!url) return true;                       // a restricted tab reports no URL to a worker holding no host access
  if (RESTRICTED_SCHEME.test(url)) return true;
  if (/^(file|blob|data|filesystem|devtools|chrome-untrusted):/i.test(url)) return true;
  if (/^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)) return true;
  if (/\.pdf($|[?#])/i.test(url)) return true; // Chrome's inline PDF viewer is not scriptable
  return false;
}

/* Trigger tracing (only when OBR.debugTiming(true) — see settings.js). Answers "did my click
 * even reach the worker?", which is the question a silent first trigger raises. `swAge` is
 * performance.now() in the WORKER, i.e. ms since this service worker started. Close to `boot` (the
 * line says COLD-START), it means the trigger started the worker — MV3 evicts it after ~30s idle, and
 * that boot (plus importScripts of settings.js) is the usual reason a first press feels dead while the
 * next one is instant. Far past `boot`, the worker was already warm, so a failure there is NOT cold
 * start and the reason will be in the lines that follow. */
// Trace emitted BEFORE the debug flag finished hydrating from storage. Without this the very
// trigger that cold-started the worker — the case this instrumentation exists for — would be
// dropped, because the queued event and the async storage read are in flight simultaneously,
// and the reader would then wrongly conclude "the worker never woke". Bounded so a debug-off
// session can never accumulate.
const SW_PENDING = [];
const SW_PENDING_MAX = 40;
// "Worth building a trace line for": debug is on, OR the flag hasn't resolved yet so we can't
// tell — in which case swLog buffers it and the flush decides. Callers use this to avoid the
// eager JSON.stringify on the hot path once we KNOW debug is off.
const swWant = () => OBR._debug || !OBR._debugReady;
OBR._onDebugReady = function () {
  if (OBR._debug) { for (let i = 0; i < SW_PENDING.length; i++) { try { console.info.apply(console, SW_PENDING[i]); } catch (e) { /* */ } } }
  SW_PENDING.length = 0;
};

function swLog() {
  // Not resolved yet: buffer rather than drop, and decide once the flag lands.
  if (!OBR._debug && !OBR._debugReady) {
    if (SW_PENDING.length < SW_PENDING_MAX) SW_PENDING.push(swLogArgs(arguments));
    return;
  }
  if (!OBR._debug) return;
  try {
    // The tag (swAge / boot / import) is built by swLogArgs below. boot = how long the worker
    // took to become READY (top-level evaluated, listeners registered); import = the settings.js
    // importScripts slice of that. A trigger whose swAge is close to boot waited out a cold start
    // — that IS the delay you felt. When swAge >> boot the worker was already warm, so a failure
    // there is NOT cold start; look further down the trace instead.
    console.info.apply(console, swLogArgs(arguments));
  } catch (e) { /* */ }
}

// Build the tagged argument list once, so a buffered line keeps the swAge/boot reading from
// WHEN IT HAPPENED rather than from when it was eventually flushed.
function swLogArgs(args) {
  const age = Math.round(performance.now());
  const ready = typeof SW_BOOT_MS === 'number' ? SW_BOOT_MS : -1;
  const tag = '[OBR sw] (swAge=' + age + 'ms boot=' + ready + 'ms import=' + SW_IMPORT_MS + 'ms'
    + (ready >= 0 && age - ready < 250 ? ' COLD-START' : '') + ')';
  return [tag].concat(Array.prototype.slice.call(args));
}

/* A "working on it" badge on the toolbar icon. Injecting the content scripts happens BEFORE any
 * content script exists to draw an in-page toast, so that feedback has to come from the worker.
 * chrome.action badges need no permission and work on any tab. DELAYED (see BADGE_DELAY_MS) so a
 * normal fast open never flashes it; only an open slow enough to look broken gets a visible signal.
 *
 * ACCEPTED LIMITATION — this badge covers the injection and the open, never the worker's own cold
 * start, which is the dominant cost of a slow open. showWorking() is called from invokeReader, which runs
 * from a listener, and Chrome dispatches no listener until top-level evaluation has finished — so
 * the silent phase is precisely the phase nothing can paint. Closed WONTFIX 2026-07-24; the
 * reasons and every rejected alternative (default_popup, an alarms keepalive) are in
 * docs/background-worker.md — read that before re-opening it. */
const BADGE_DELAY_MS = 350;
const badgeTimers = new Map();
// Returns what clearWorking() needs to end this badge and no later one.
function showWorking(tabId) {
  clearTimeout(badgeTimers.get(tabId));
  try { chrome.action.setBadgeText({ tabId, text: '' }, () => void chrome.runtime.lastError); } catch (e) { /* */ }
  const timer = setTimeout(() => {
    try {
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#7c6cff' }, () => void chrome.runtime.lastError);
      chrome.action.setBadgeText({ tabId, text: '...' }, () => void chrome.runtime.lastError);
    } catch (e) { /* tab gone */ }
  }, BADGE_DELAY_MS);
  badgeTimers.set(tabId, timer);
  return timer;
}
// A second click has its own badge by the time the first one's open ends: that one stays.
function clearWorking(tabId, timer) {
  if (badgeTimers.get(tabId) !== timer) return;
  clearTimeout(timer);
  badgeTimers.delete(tabId);
  try { chrome.action.setBadgeText({ tabId, text: '' }, () => void chrome.runtime.lastError); } catch (e) { /* */ }
}

/* ------------------------------------------------------------ failure states
 * The two ways a trigger can do NOTHING from the user's seat: the page forbids injection
 * ('blocked'), or the page carries an orphaned engine that only a reload can replace
 * ('reload'). Both used to report to the service-worker console alone, so all the user saw
 * was a dead click — indistinguishable from a broken extension.
 *
 * Painted on the ACTION (badge + tooltip) because that is the only surface that survives the
 * failure: on a restricted page we cannot inject anything, so an in-page toast is impossible
 * exactly where it is most needed, while chrome.action needs no permission and works on any
 * tab. The badge is one glyph (Chrome shows ~4 characters) — the TOOLTIP carries the message. */
const FAILURE_BADGE = '!';
const FAILURE_COLOR = '#c5221f'; // red; must not read as the '...' working badge (#7c6cff)
// Key + English fallback, read the way src/permission.js reads its strings: a missing catalog
// entry still says something usable instead of surfacing a bare key.
const FAILURE_TEXT = {
  blocked: ['actionCannotRunHere',
    "Open Book Reader can't run on this page — the browser blocks extensions here. Try it on an article page."],
  reload: ['actionReloadNeeded',
    'Reload this page to use Open Book Reader — the extension was updated while this tab was open.'],
};
function i18nOr(key, fallback) {
  const m = OBR.t(key); // OBR.t never throws; it answers a missing key with the key itself
  return m && m !== key ? m : fallback;
}

/* ---------------------------------------------------------------- UI language
 * The menus, the toolbar title and the failure tooltips are drawn in the uiLanguage setting's
 * language (settings.js, "UI language"). uiReady() is that language, loaded once per worker
 * start: anything that draws a string awaits it, or a click that woke the worker would paint in
 * Chrome's language. The menus are rebuilt only where they can be stale (install, browser start,
 * a change of the setting), since Chrome keeps them, titles included, across a worker restart.
 * The title is one cheap call, so it is set on every worker start: Chrome puts the manifest's
 * title back when the extension is re-enabled, an event no listener here hears. */
let uiReadyP = null;
function uiReady() {
  if (!uiReadyP) uiReadyP = OBR.loadSettings().then((s) => OBR.useUiLanguage(s.uiLanguage)).catch(() => '');
  return uiReadyP;
}
function setActionTitle() {
  try { chrome.action.setTitle({ title: OBR.t('actionTitle') }, () => void chrome.runtime.lastError); } catch (e) { /* */ }
}
uiReady().then(setActionTitle);

/* NOTHING CLEARS THIS STATE, on purpose. Chrome drops tab-specific badge text AND title on a
 * cross-document navigation of that tab (reloads included), so the '!' expires exactly when
 * its diagnosis does, with no listener of ours — and a tabs.onUpdated listener is the one
 * thing that would wake this worker on every navigation in every tab, which for an on-demand
 * extension is a real cost for nothing. Same-document (SPA) navigation does NOT clear it, and
 * must not: neither state can be fixed without a real load, so the message stays true. Both
 * halves are pinned by a test in tests/extension-load.spec.js — if a future Chrome stops
 * clearing, that test goes red and this comment is the thing to revisit. */
function showFailure(tabId, state, url) {
  const msg = FAILURE_TEXT[state];
  if (!msg) return;
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color: FAILURE_COLOR }, () => void chrome.runtime.lastError);
    chrome.action.setBadgeText({ tabId, text: FAILURE_BADGE }, () => void chrome.runtime.lastError);
    chrome.action.setTitle({ tabId, title: i18nOr(msg[0], msg[1]) }, () => void chrome.runtime.lastError);
    // The badge is invisible to anyone who has not PINNED the icon (an unpinned extension lives
    // behind the puzzle menu), and its message needs a hover to read. So each state also gets a
    // surface that survives that: a click target here, and — where the page allows drawing at
    // all — the in-page banner below.
    if (state === 'blocked') armBlockedPopup(tabId, url);
  } catch (e) { /* tab gone */ }
}

/* A page auto-open left closed (sentinel.js, tellClosed): a grey mark on the icon, whose tooltip says
 * why, because the icon is where the page can still be opened. Chrome drops it with the page, like the
 * failure badge; an app-style page that changes address, and an open by hand, clear it here. */
const SKIPPED_BADGE = '\u2013';
const SKIPPED_COLOR = '#6b7280'; // grey: nothing failed
const skippedTitle = () => i18nOr('actionSkipped',
  "Not opened automatically: this doesn't look like an article or a picture page. Click to open it anyway.");
async function showSkipped(tabId) {
  await uiReady();
  if (badgeTimers.has(tabId)) return false; // the user has clicked, and the page is opening
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color: SKIPPED_COLOR }, () => void chrome.runtime.lastError);
    chrome.action.setBadgeText({ tabId, text: SKIPPED_BADGE }, () => void chrome.runtime.lastError);
    chrome.action.setTitle({ tabId, title: skippedTitle() }, () => void chrome.runtime.lastError);
  } catch (e) { /* tab gone */ }
  return true;
}
async function clearSkipped(tabId) {
  try {
    // Asked for before any wait: an open by hand starts the working badge at once, which blanks this one.
    const badge = chrome.action.getBadgeText({ tabId });
    await uiReady();
    if (await badge !== SKIPPED_BADGE) return; // another state's, or none
    await chrome.action.setBadgeText({ tabId, text: '' });
    await chrome.action.setTitle({ tabId, title: OBR.t('actionTitle') });
  } catch (e) { /* tab gone */ }
}
// Whether this is the site's first skipped page since the browser started: the page then shows a note
// too. Kept in memory only (storage.session). An incognito tab's sites are kept apart and go with the
// last incognito window: nothing of private browsing may outlive it. One at a time, or two tabs of a
// site would both be the first.
const NOTED_KEY = 'obr_skip_noted';
const NOTED_PRIVATE_KEY = 'obr_skip_noted_private';
let noting = Promise.resolve();
function firstSkipOnSite(url, incognito) {
  const key = incognito ? NOTED_PRIVATE_KEY : NOTED_KEY;
  return (noting = noting.then(async () => {
    try {
      const site = OBR.normalizeHost(url);
      const noted = (await chrome.storage.session.get(key))[key] || [];
      if (noted.includes(site)) return false;
      await chrome.storage.session.set({ [key]: [...noted, site] });
      return true;
    } catch (e) { return false; }
  }));
}
function forgetPrivateSkips() {
  return (noting = noting.then(async () => {
    try {
      if ((await chrome.windows.getAll()).some((w) => w.incognito)) return;
      await chrome.storage.session.remove(NOTED_PRIVATE_KEY);
    } catch (e) { /* the browser is closing, and the memory with it */ }
  }));
}
chrome.windows.onRemoved.addListener(forgetPrivateSkips);

/* A popup armed for ONE TAB. Clicking the icon there opens a small bundled page instead of
 * firing action.onClicked, so the dead click gets an answer — while every other tab keeps the
 * direct one-click-to-read path (a manifest `default_popup` would end that everywhere, which is
 * why the global popup was rejected: docs/background-worker.md). Chrome drops the per-tab popup
 * on navigation exactly as it drops the badge, so nothing here needs cleaning up (verified;
 * tests/extension-load.spec.js pins it — if it ever stopped, a restricted tab would keep a popup
 * after navigating to a real article and the icon would never open the reader again). */
function armBlockedPopup(tabId, url) {
  // SOFT block: the URL is a page we should have been able to open, so this is our fault, not
  // Chrome's — the popup offers a Report link and carries the page URL for it. HARD block (a
  // restricted scheme, or no URL at all, which is how a restricted tab looks to a worker holding
  // no host access): the explanation only, since inviting reports about a browser rule we cannot
  // change buys nothing and costs a reply each. The url rides in the popup's own query string
  // rather than worker memory so it survives the worker being evicted; it is a first-party
  // extension page and _buildReportMeta strips the query and fragment before anything is sent.
  const soft = !isHardBlock(url);
  // Stripped to origin+pathname HERE, not just at report time: the query and fragment are thrown
  // away by _buildReportMeta anyway, so carrying them through the popup URL is surface for nothing.
  let clean = '';
  try { const u = new URL(url); clean = u.origin + u.pathname; } catch (e) { clean = ''; }
  const popup = 'src/blocked.html' + (soft && clean ? '?soft=1&u=' + encodeURIComponent(clean) : '');
  try {
    chrome.action.setPopup({ tabId, popup }, () => void chrome.runtime.lastError);
  } catch (e) { /* tab gone */ }
  // First time ever, open the explanation instead of waiting to be found: the badge may be
  // hidden and the popup needs a click nobody knows to make. Once per profile, never again.
  try {
    chrome.storage.local.get('obr_blocked_seen', (d) => {
      void chrome.runtime.lastError;
      if (d && d.obr_blocked_seen) return;
      chrome.storage.local.set({ obr_blocked_seen: 1 }, () => void chrome.runtime.lastError);
      try { chrome.tabs.create({ url: chrome.runtime.getURL('src/blocked.html') + '?first=1' }); } catch (e) { /* */ }
    });
  } catch (e) { /* storage unavailable — the popup still explains it */ }
}

/* The orphaned-engine case, where the badge is the weakest possible answer: the page is a normal
 * one we CAN draw on (the probe just ran there), and the fix is a single click. So inject the
 * banner and offer the reload. notice.js is injected on its own — the engine files would hit
 * their own double-injection guards, and everything in that world's chrome.* is dead anyway. */
async function showReloadNotice(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: NOTICE_FILES });
    await chrome.scripting.executeScript({
      target: { tabId },
      // Strings are resolved HERE: chrome.i18n is part of the same invalidated context on that
      // page, so the injected function must not look anything up.
      func: (text, reload, dismiss) => {
        const O = globalThis.OBR;
        if (O && O._notice) O._notice({ text, actions: [{ label: reload, act: 'reload' }, { label: dismiss, act: 'dismiss' }] });
      },
      args: [
        i18nOr('noticeReload', 'Open Book Reader was updated. Reload this page to use it here.'),
        i18nOr('noticeReloadBtn', 'Reload page'),
        i18nOr('noticeDismiss', 'Dismiss'),
      ],
    });
  } catch (e) {
    console.warn('[OpenBookReader] could not show the reload notice:', (e && e.message) || e);
  }
}

// mode: 'text' (reader), 'images' (masonry gallery), or 'auto' (toolbar icon —
// pick the mode by how many images the page has; see the func below).
// opts.auto: the auto-open sentinel triggered this (no gesture): dispatch calls
// OBR.open/openGallery DIRECTLY with { trigger: 'auto' } — never the toggles, which
// could CLOSE a just-opened overlay on a rare double fire — and the engine says it was
// opened by auto-open (the reader in its status pill, the gallery in a chip).
async function invokeReader(tabId, url, mode, opts) {
  if (!tabId) { swLog('invokeReader: NO TAB ID — nothing to inject into'); return; }
  stampUninstallSurvey(url, opts ? opts.incognito : undefined);
  // Before the page is asked to open: image mode can decline, and the page then marks the icon itself.
  const cleared = clearSkipped(tabId);
  const failure = await runInvoke(tabId, url, mode, opts);
  await cleared;
  if (!failure) return;
  // Show the state only for a real user GESTURE — an auto-open has nobody waiting on a click,
  // so an unprompted error badge there is wrong (the console.warn still fires either way).
  // And only HERE, after runInvoke's `finally` has cleared the working badge: setting it any
  // earlier would hand the cleanup the very state it is meant to leave behind.
  if (opts && opts.auto) return;
  await uiReady();
  showFailure(tabId, failure, url);
  if (failure === 'reload') showReloadNotice(tabId); // …and say it IN the page, where it is unmissable
}

// The actual work. Returns the user-visible failure state ('blocked' | 'reload'), or null when
// the trigger landed — invokeReader above owns painting it, so each state has ONE call site.
async function runInvoke(tabId, url, mode, opts) {
  // Don't try to inject into restricted pages.
  if (url && RESTRICTED_SCHEME.test(url)) {
    swLog('invokeReader: restricted page, skipping —', url);
    return 'blocked';
  }
  swLog('invokeReader: mode=' + mode, 'tab=' + tabId, 'url=' + (url ? 'visible' : 'HIDDEN (restricted or no activeTab yet)'));

  // Local debug-timing flag (see settings.js). Read off the in-memory OBR._debug — hydrated at
  // importScripts and kept fresh by the storage.onChanged listener below — so the normal path
  // adds NO per-invoke storage read (which would slow the very thing we're measuring).
  const dbg = !!OBR._debug;
  const t = dbg && OBR._timer ? OBR._timer('[OBR sw]') : null;
  let failure = null; // 'reload' / 'blocked' — returned to the caller, which paints it

  // Only for a real user gesture: an auto-open has no one waiting on a click, so a badge
  // there would appear unprompted (and could stick if the worker is evicted mid-timer).
  const badge = opts && opts.auto ? null : showWorking(tabId); // cleared in the finally below, whatever happens
  try {
    // The sentinel's decision belongs to one document. A same-document navigation
    // also needs the route check at dispatch, even when the document id still matches.
    const target = opts && opts.documentId ? { tabId, documentIds: [opts.documentId] } : { tabId };
    const autoKey = opts && opts.auto && !opts.trigger ? OBR._autoPageKey(new URL(url)) : null;
    // Probe the tab. Returns the full page-side STATE, not just "is the engine loaded": a
    // trigger that silently does nothing on a page the reader already worked on is a state
    // problem, not an injection one, and the bare boolean could never show which.
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const O = globalThis.OBR;
        let ctxAlive = false;
        // An extension reload/update ORPHANS already-injected content scripts: they keep
        // running, so _engineLoaded stays true, but their extension context is dead and every
        // chrome.* call throws "Extension context invalidated". chrome.runtime.id going
        // undefined is the canonical tell.
        try { ctxAlive = !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { ctxAlive = false; }
        return {
          engine: !!(O && O._engineLoaded),
          gallery: !!(O && O._galleryLoaded),
          ctxAlive: ctxAlive,
          reader: O && O._diagReader ? O._diagReader() : null,
          gal: O && O._diagGallery ? O._diagGallery() : null,
        };
      },
    });
    const st = result || {};
    if (t) t.mark(st.engine ? 'probe(warm)' : 'probe');
    if (swWant()) swLog('page state:', JSON.stringify(st));
    // The one failure the user cannot diagnose unaided, and cannot fix by re-triggering: the
    // engine is present so we skip injection, but it is a corpse from a previous extension
    // instance. Re-injecting can't revive it either — reader.js/gallery.js bail on their own
    // _engineLoaded/_galleryLoaded guards. Only a PAGE RELOAD gives a fresh isolated world.
    if (st.engine && !st.ctxAlive) {
      // UNCONDITIONAL (console.warn, never console.error — the Errors-badge rule): this is the
      // one failure the user cannot diagnose unaided, and gating it behind debug mode would be
      // circular, since turning debug on needs a working extension. Warn is also correct because
      // it IS a real fault, unlike the benign restricted-page no-op.
      console.warn('[OpenBookReader] ORPHANED ENGINE: content scripts survive from a previous '
        + 'extension instance (chrome.runtime.id is undefined). Injection is skipped and every '
        + 'dispatch is a no-op. RELOAD THE PAGE — re-injection cannot fix this '
        + '(the double-injection guards block it).');
      failure = 'reload'; // …and say the same thing on the toolbar, where the user will see it
    }
    if (!st.engine) {
      await chrome.scripting.executeScript({ target, files: FILES });
      if (t) t.mark('inject');
    }

    // Toggle the requested mode. Reports what it actually DID (and any throw) so a dispatch
    // that quietly does nothing is visible in the trace instead of looking like a dead trigger.
    // After a click or a key it returns once the reader is on screen, not once the open has started:
    // the working badge is cleared when this call ends, and the open itself can be the slow part.
    // An open nobody clicked for (auto-open, a shared link) has no badge, so it is not waited for.
    const [{ result: acted } = {}] = await chrome.scripting.executeScript({
      target,
      func: async (m, auto, debug, incognito, trigger, autoKey) => {
        const OBR = globalThis.OBR;
        if (!OBR) return { did: 'NO OBR IN PAGE — injection did not take' };
        if (autoKey && !OBR._autoOpenCurrent(autoKey)) {
          console.info('[OpenBookReader] auto-open dropped: the address changed, or you closed reading mode here');
          return { did: 'stale auto-open' };
        }
        OBR._debug = !!debug; // carry the flag BOTH ways, so turning debug off propagates too
        // A content script cannot tell an incognito tab from a normal one; only the SW can
        // (tab.incognito). Set BEFORE any open() so the very first position/usage write is
        // already suppressed. See the incognito note in settings.js.
        OBR._incognito = !!incognito;
        const snap = () => (OBR._diagReader ? OBR._diagReader() : null);
        const before = snap();
        let did = 'dispatched';
        // A hidden tab draws no frame and a broken page may never finish: never wait for good.
        const within = (ms, p) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
        try {
          let work = null; // the open a click or a key started
          if (trigger) {
            // A named non-gesture open (a shared link handed over by read.html): open once the page
            // shows its text, under its own name so it is not taken for the auto-open sentinel.
            if (OBR.openWhenReady) OBR.openWhenReady({ trigger: trigger }); else did = 'NO openWhenReady';
          } else if (auto) {
            // Sentinel-triggered: open directly (mode was resolved page-side).
            if (m === 'images') { if (OBR.openGallery) OBR.openGallery({ trigger: 'auto' }); else did = 'NO openGallery'; }
            else if (OBR.open) OBR.open({ trigger: 'auto' }); else did = 'NO open';
          } else if (m === 'images') {
            if (OBR.toggleGallery) work = OBR.toggleGallery(); else did = 'NO toggleGallery';
          } else if (m === 'text') {
            if (OBR.toggle) work = OBR.toggle(); else did = 'NO toggle';
          } else if (OBR._autoToggle) {
            work = OBR._autoToggle(); // 'auto' (toolbar icon): the engine picks the mode by image count
          } else if (OBR.toggle) {
            work = OBR.toggle();
          } else { did = 'NO entry point available'; }
          if (work) {
            // A page left meanwhile can be kept, frozen, for the Back button: it would not answer for as long.
            const left = new Promise((r) => addEventListener('pagehide', r, { once: true }));
            const drawn = () => within(1000, new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            await Promise.race([left, within(30000, work).then(drawn)]);
          }
        } catch (e) {
          // A dead (orphaned) engine throws here — "Extension context invalidated" — which is
          // exactly the silent no-op the user sees. Report it instead of swallowing it.
          did = 'THREW: ' + ((e && e.message) || e);
        }
        return { did: did, before: before, after: snap() };
      },
      args: [mode, !!(opts && opts.auto), dbg, !!(opts && opts.incognito), (opts && opts.trigger) || null, autoKey]
    }).catch((err) => {
      // The probe has just run on this page, so it is not one we cannot run on: the tab closed or moved
      // on while the reader was opening, and a 'blocked' mark would land on the page it moved to.
      swLog('dispatch: the page went away:', (err && err.message) || err);
      return [];
    });
    if (t) t.mark('dispatch');
    if (swWant()) swLog('dispatch:', JSON.stringify(acted));
    // Before this func caught its own exceptions, a throw (canonically "Extension context
    // invalidated" from an orphaned engine) rejected executeScript and printed via the outer
    // catch. Capturing it must not make it QUIETER, so surface any non-success unconditionally.
    if (acted && acted.did && acted.did !== 'dispatched' && acted.did !== 'stale auto-open') {
      console.warn('[OpenBookReader] trigger did not take effect:', acted.did);
    }
    if (t) t.flush('mode=' + mode);
  } catch (err) {
    // Injecting is EXPECTED to fail on a restricted page — chrome://, the Web Store, a
    // PDF viewer, another extension, the New Tab page. The toolbar icon and shortcut stay
    // clickable there but there's nothing we can open. The url guard above catches these
    // when the URL is visible, but it ISN'T always: a restricted tab reports an empty/
    // undefined `tab.url` to a worker that holds no host access, so the `url &&` guard
    // short-circuits to false and we reach the doomed executeScript anyway ("Cannot access
    // a chrome:// URL"). Log via console.WARN, never console.error — chrome://extensions
    // collects the worker's console.error into the card's red Errors list, and a red badge
    // for a benign no-op is misleading (same rule createMenus / syncSentinelRegistration
    // already follow). This is the backstop; the guard is the fast path.
    console.warn('[OpenBookReader] cannot open on this page:', (err && err.message) || err);
    swLog('invokeReader FAILED:', (err && err.message) || err);
    // Same user-facing state as the URL guard above — this IS that guard's miss (and any other
    // page we simply cannot inject into). The guard is the fast path; this is the backstop.
    failure = 'blocked';
  } finally {
    if (badge !== null) clearWorking(tabId, badge); // never leave a stuck badge, on success or failure
  }
  return failure;
}

chrome.action.onClicked.addListener((tab) => {
  swLog('trigger: toolbar icon', tab && tab.incognito ? '(incognito)' : '');
  invokeReader(tab.id, tab.url, 'auto', { incognito: tab && tab.incognito });
});

chrome.commands.onCommand.addListener(async (command) => {
  swLog('trigger: keyboard command', command);
  const mode = command === 'toggle-gallery' ? 'images'
    : command === 'toggle-reader' ? 'text'
    : null;
  if (!mode) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) { swLog('command: tabs.query returned NO active tab — trigger dropped'); return; }
  invokeReader(tab.id, tab.url, mode, { incognito: tab.incognito });
});

/* --------------------------------------------------------- context menu
 * A third trigger surface (alongside the toolbar icon and keyboard commands).
 * A context-menu click grants activeTab, so invokeReader injects on the active tab
 * with no host permission — same model as the toolbar. Leaf items map to a mode;
 * the parent item never fires onClicked when it has children. */
// Builds are SERIALIZED on this chain. createMenus() can run twice in one worker lifetime
// (Chrome fires onStartup *and* onInstalled/'update' when an update is applied while the
// browser was closed), and two overlapping calls both queue their removeAll() before either
// one creates anything — so the second call's creates land on top of the first's items and
// every id collides ("Cannot create item with duplicate id obr-open", ...). Awaiting each
// step keeps a removeAll from ever being queued ahead of a previous batch's creates.
// A failed step is logged with console.WARN, never console.error: chrome://extensions
// collects the worker's console.error into the extension's Errors list — the very red badge
// this serialization exists to prevent. A warn keeps the failure visible in the SW console
// (and one failed parent means every child fails too, i.e. NO menu — worth seeing) without
// re-creating the symptom.
// Open the options page, optionally SCOPED to a site (its rules/picks/hidden lists filter
// to that host, with a "Show all" chip). Shared by the reader/gallery ⚙ relay and the
// context-menu "Settings…" item. Always routes through openOptionsPage() so an already-open
// options tab is FOCUSED, not duplicated (we can't dedupe via tabs.query without the `tabs`
// permission — a deliberate non-goal). The scope rides a one-shot chrome.storage.local key
// instead of a ?site= URL: options.js reads + clears it on load, and its storage.onChanged
// listener re-scopes a tab that's already open. The key is consumed at once.
// `focus` rides the same way: 'font' (the Aa menu's More fonts) lands on the reading-font
// setting. Only known values are passed on.
function openOptionsForSite(site, focus) {
  const s = site && String(site).trim();
  const stash = {};
  if (s) stash.obr_options_site = s;
  if (focus === 'font' || focus === 'removed') stash.obr_options_focus = focus;
  const openPage = () => { try { chrome.runtime.openOptionsPage(); } catch (e) { /* */ } };
  try {
    if (Object.keys(stash).length && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set(stash, openPage); // stash, THEN open
    } else {
      openPage();
    }
  } catch (e) { openPage(); }
}

// "Auto-open on pages like this…": stash a best-guess URL PATTERN (not the whole host) plus the
// auto flag, then open Options — which pre-fills the add-rule form with the pattern (editable),
// checks Auto-open, expands the Per-site data section, and scrolls to it, so the user reviews
// and adjusts the scope before saving. Same one-shot chrome.storage.local relay as the ⚙ scope.
function openOptionsPrefill(pattern) {
  const openPage = () => { try { chrome.runtime.openOptionsPage(); } catch (e) { /* */ } };
  const p = pattern && String(pattern).trim();
  try {
    if (p && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ obr_options_prefill: { pattern: p, auto: true } }, openPage);
    } else {
      openPage();
    }
  } catch (e) { openPage(); }
}

/* Open the bundled report page. The diagnostics wait for it in storage.session (memory only), and
 * its address carries nothing but their key: Chrome keeps every address in the browsing history, an
 * incognito page's report included, and replacing the address on load leaves the first one there.
 * The page removes them as it reads them. Nothing is sent until the user submits from it.
 * Takes EITHER a meta object a content script already built (the ⚠ Report relay) or a ctx to
 * build one from here — the context-menu entry has no content script to ask, and importScripts
 * has already given this worker the same shared builder. `pageUrl` must be passed in that case:
 * inside the worker `location` is the worker's own chrome-extension:// URL. */
function openReportPage(metaOrCtx) {
  const m = metaOrCtx || {};
  // A ctx carries `source`; a built meta carries `reportSource`. Only the former needs building.
  const meta = m.reportSource ? m : OBR._buildReportMeta(m);
  try {
    const key = OBR.REPORT_PREFIX + crypto.randomUUID();
    chrome.storage.session.set({ [key]: meta }, () => {
      // Without its diagnostics the page still opens: the user can describe the problem.
      if (chrome.runtime.lastError) console.warn('[OpenBookReader] report diagnostics not kept:', chrome.runtime.lastError.message);
      chrome.tabs.create({ url: chrome.runtime.getURL('src/report.html') + '#' + key });
    });
  } catch (e) { console.warn('[OpenBookReader] could not open the report page:', (e && e.message) || e); }
}

// The migrated siteRules from storage (a fresh array; [] on any failure). Used by
// createMenus() to tailor the menu to the current site's saved state.
function getSiteRules() {
  return new Promise((res) => {
    try {
      chrome.storage.sync.get('obr_settings', (d) => {
        void chrome.runtime.lastError;
        const raw = (d && d.obr_settings) || {};
        OBR.migrateSiteRules(raw);
        res(raw.siteRules || []);
      });
    } catch (e) { res([]); }
  });
}

let menuBuild = Promise.resolve();
function createMenus() {
  menuBuild = menuBuild.then(async () => {
    await uiReady();
    const ctx = ['page', 'image'];
    const removeAll = () => new Promise((res) => chrome.contextMenus.removeAll(() => {
      const err = chrome.runtime.lastError;
      if (err) console.warn('[OpenBookReader] contextMenus.removeAll:', err.message);
      res();
    }));
    const add = (props) => new Promise((res) => chrome.contextMenus.create(props, () => {
      const err = chrome.runtime.lastError;
      if (err) console.warn('[OpenBookReader] contextMenus.create', props.id + ':', err.message);
      res();
    }));

    // State-aware menu (docs/auto-open-spec.md): the menu reflects the current SITE's
    // saved rules. Chrome has no "menu about to open" event and we hold no `tabs`
    // permission, so we can't morph by the page under the cursor at click time — but
    // `documentUrlPatterns` makes an item appear only on matching sites (declarative,
    // permission-free), and we rebuild here on every siteRules change. Hard limit:
    // patterns only ADD an item, they can't HIDE a generic one (match patterns have no
    // negation), so a site's state shows as an ADDED "Stop"/"Clear" beside the
    // always-present actions — a pair, not a swap.
    const rules = await getSiteRules();
    const uniq = (a) => [...new Set(a)];
    // "Clear rule" (menu) removes only the WHOLE-SITE rule, so offer it only where one
    // exists (`match` with no path) — this kills the old no-op "Clear" on fresh sites.
    const clearPatterns = uniq(rules
      .filter((r) => r && r.match && r.mode && r.match.indexOf('/') === -1)
      .flatMap((r) => OBR.originsForRule(r.match)));
    // "Stop auto-opening" appears wherever an auto rule matches (path rules too; the
    // handler uses info.pageUrl to clear the exact one).
    const autoPatterns = OBR.autoRuleOrigins(rules);
    // The site's CURRENT whole-site default view, shown as a disabled info line (Chrome can't
    // radio-check a per-site item declaratively — no negation, no onShown — so we ADD the one
    // matching mode's line via documentUrlPatterns, exactly like Stop/Clear). Whole-site rules
    // only; path rules resolve to the host origin and would mislabel every page (they live in
    // Options, which shows them with a plain-English gloss).
    const modePatterns = (m) => uniq(rules
      .filter((r) => r && r.match && r.mode === m && r.match.indexOf('/') === -1)
      .flatMap((r) => OBR.originsForRule(r.match)));
    const currText = modePatterns('text');
    const currImages = modePatterns('images');
    const currAuto = modePatterns('auto');

    await removeAll();
    await add({ id: 'obr-open', title: OBR.t('ctxOpenTitle'), contexts: ctx });
    // Band 1 — "Open now:" — a one-shot open for THIS visit (the prefix flags the immediate action).
    await add({ id: 'obr-open-auto', parentId: 'obr-open', title: OBR.t('ctxAuto'), contexts: ctx });
    await add({ id: 'obr-open-text', parentId: 'obr-open', title: OBR.t('ctxReader'), contexts: ctx });
    await add({ id: 'obr-open-images', parentId: 'obr-open', title: OBR.t('ctxGallery'), contexts: ctx });
    // Band 2 — the site's DEFAULT VIEW (a persistent whole-site rule; path rules are
    // typed in Options). This is the "which view" axis.
    // Band 2 — Configure Default: the site's persistent default VIEW, in a submenu. Unlike the
    // old flat "Always open as…", choosing here does NOT open anything now (that's Band 1's job)
    // — it just writes the whole-site rule. The disabled "Current selection: …" line names the
    // active default, scoped per mode like Stop/Clear (Chrome can't radio-check declaratively —
    // no onShown, no negation — so it's simply omitted on a rule-less site).
    await add({ id: 'obr-sep', parentId: 'obr-open', type: 'separator', contexts: ctx });
    await add({ id: 'obr-configure-default', parentId: 'obr-open', title: OBR.t('ctxConfigureDefault'), contexts: ctx });
    if (currText.length) await add({ id: 'obr-def-current-text', parentId: 'obr-configure-default', title: OBR.t('ctxCurrentReader'), contexts: ctx, enabled: false, documentUrlPatterns: currText });
    if (currImages.length) await add({ id: 'obr-def-current-images', parentId: 'obr-configure-default', title: OBR.t('ctxCurrentGallery'), contexts: ctx, enabled: false, documentUrlPatterns: currImages });
    if (currAuto.length) await add({ id: 'obr-def-current-auto', parentId: 'obr-configure-default', title: OBR.t('ctxCurrentAuto'), contexts: ctx, enabled: false, documentUrlPatterns: currAuto });
    const anyCurr = uniq([...currText, ...currImages, ...currAuto]); // scope the divider too, so a rule-less site shows neither
    if (anyCurr.length) await add({ id: 'obr-def-sep', parentId: 'obr-configure-default', type: 'separator', contexts: ctx, documentUrlPatterns: anyCurr });
    await add({ id: 'obr-def-auto', parentId: 'obr-configure-default', title: OBR.t('optModeAuto'), contexts: ctx });   // Smart pick
    await add({ id: 'obr-def-text', parentId: 'obr-configure-default', title: OBR.t('optModeReader'), contexts: ctx });  // Reader
    await add({ id: 'obr-def-images', parentId: 'obr-configure-default', title: OBR.t('optModeGallery'), contexts: ctx }); // Gallery
    // Band 3 — AUTO-OPEN, a separate axis (whether the view opens with no click). Kept
    // apart from Band 2 by its own divider — the user asked not to conflate the two.
    await add({ id: 'obr-sep2', parentId: 'obr-open', type: 'separator', contexts: ctx });
    await add({ id: 'obr-rule-auto', parentId: 'obr-open', title: OBR.t('ctxAutoOpen'), contexts: ctx });
    // A path/URL-scoped variant: opens Options with a best-guess pattern pre-filled + editable
    // (the menu can't show the pattern in its label — it's built before the right-click, with no
    // way to read the URL — so it hands off to Options, where the user reviews it before saving).
    await add({ id: 'obr-rule-auto-url', parentId: 'obr-open', title: OBR.t('ctxAutoOpenUrl'), contexts: ctx });
    if (autoPatterns.length) {
      await add({ id: 'obr-rule-auto-stop', parentId: 'obr-open', title: OBR.t('ctxStopAutoOpen'), contexts: ctx, documentUrlPatterns: autoPatterns });
    }
    // Clear — only on sites that actually carry a whole-site rule.
    if (clearPatterns.length) {
      await add({ id: 'obr-sep3', parentId: 'obr-open', type: 'separator', contexts: ctx, documentUrlPatterns: clearPatterns });
      await add({ id: 'obr-rule-clear', parentId: 'obr-open', title: OBR.t('ctxClearRule'), contexts: ctx, documentUrlPatterns: clearPatterns });
    }
    // Footer — a jump to the full options page (scoped to this site), always available.
    await add({ id: 'obr-sep-opts', parentId: 'obr-open', type: 'separator', contexts: ctx });
    // "This page doesn't work" — the ONLY report path that survives the failures worth
    // reporting. Every in-overlay ⚠ Report button needs a reader that opened and is visible,
    // which is precisely what a broken site denies; this one needs no content script at all,
    // so it still works when the overlay is covered, deleted, or never drawn.
    await add({ id: 'obr-report-page', parentId: 'obr-open', title: OBR.t('ctxReportPage'), contexts: ctx });
    await add({ id: 'obr-open-options', parentId: 'obr-open', title: OBR.t('ctxOptions'), contexts: ctx });
  }).catch((e) => {
    // Swallow so a failed build can't poison the chain for the next one — but say so.
    console.warn('[OpenBookReader] context menu build failed:', e);
  });
  return menuBuild;
}

// Every site-rule write in the worker: `mutate` edits the raw settings (returning false skips
// the write), and once the write has landed the change hands back the site access it leaves
// unused (OBR.releaseRuleChange). Resolves the write's success after that release has run.
function writeRules(mutate) {
  let before = null, after = null;
  return OBR.updateSettings((raw) => {
    before = raw.siteRules.map((r) => Object.assign({}, r));
    const out = mutate(raw);
    after = raw.siteRules;
    return out;
  }).then((saved) => {
    if (!saved || !before) return saved;
    return OBR.releaseRuleChange(before, after).then(() => saved, () => saved);
  });
}

// Add/replace/remove the WHOLE-SITE rule for `host` (read-modify-write the raw settings
// object). OBR.upsertSiteRule folds in any legacy `sites` map and does the add/replace/
// remove — the same shared helper the read (loadSettings) and save paths use.
// `opts.auto` (optional) sets/clears the auto-open flag; absent preserves it.
// `then` (optional) receives whether the write committed.
function setSiteRule(host, mode, opts, then) {
  if (!host) return;
  return writeRules((raw) => {
    OBR.upsertSiteRule(raw, host, mode, opts);
  }).then((saved) => {
    if (then) then(saved);
    return saved;
  });
}

/* --------------------------------------------------------- auto-open sentinel
 * Per-site auto-open (docs/auto-open-spec.md): rules carrying `auto: true` get a tiny
 * REGISTERED content script (the sentinel) on their granted origins, which runs the
 * decision ladder on each page load / SPA navigation and messages back here to open.
 * Registration is DECLARATIVE state in Chrome — this block keeps it in sync with
 * the settings + the granted permissions. */
const SENTINEL_ID = 'obr-sentinel';
const SENTINEL_FILES = ['src/content/settings.js', 'src/content/sentinel.js'];

// Serialized + idempotent on a promise chain, exactly like createMenus(): onInstalled
// and onStartup can both fire in one worker activation, and two overlapping syncs would
// race the register/update/unregister diff. Failures log via console.warn, never
// console.error (the chrome://extensions red-badge rule).
let sentinelSync = Promise.resolve();
function syncSentinelRegistration() {
  sentinelSync = sentinelSync.then(async () => {
    const raw = await new Promise((resolve, reject) =>
      chrome.storage.sync.get(OBR.STORAGE_KEY, (d) => {
        if (chrome.runtime.lastError || !d) return reject(chrome.runtime.lastError || new Error('No settings response'));
        resolve(d[OBR.STORAGE_KEY] || {});
      }));
    OBR.migrateSiteRules(raw);
    // The union of origin patterns over all auto rules (the shared definition — the options
    // page's revoke guard reads the SAME function, so a grant is never released while this
    // registration still expects it)...
    const patterns = OBR.autoRuleOrigins(raw.siteRules);
    // ...filtered to what's actually granted. Registering an UNGRANTED (but valid)
    // pattern would merely never inject — this filter is hygiene, keeping the
    // registration equal to what can run. (Invalid globs never get here:
    // originsForRule returns [] for them, which matters — one invalid pattern
    // rejects a whole registerContentScripts call.)
    const granted = [];
    for (const p of patterns) {
      const has = await new Promise((resolve, reject) =>
        chrome.permissions.contains({ origins: [p] }, (held) => {
          if (chrome.runtime.lastError || typeof held !== 'boolean') return reject(chrome.runtime.lastError || new Error('No permission response'));
          resolve(held);
        }));
      if (has) granted.push(p);
    }
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SENTINEL_ID] });
    const current = existing && existing[0];
    if (!granted.length) {
      // No active auto rules → UNREGISTER entirely (an empty `matches` array is invalid).
      if (current) await chrome.scripting.unregisterContentScripts({ ids: [SENTINEL_ID] });
      return;
    }
    const desired = {
      id: SENTINEL_ID,
      js: SENTINEL_FILES,
      matches: granted,
      runAt: 'document_idle',
      persistAcrossSessions: true, // Chrome 96+; survives restarts so startup needs no re-registration
    };
    const same = current && JSON.stringify((current.matches || []).slice().sort()) === JSON.stringify(granted.slice().sort());
    if (!current) await chrome.scripting.registerContentScripts([desired]);
    else if (!same) await chrome.scripting.updateContentScripts([desired]);
  }).catch((e) => {
    console.warn('[OpenBookReader] sentinel registration sync failed:', e && e.message ? e.message : e);
  });
  return sentinelSync;
}

// Registration only affects FUTURE document loads — on an SPA forum the enabling tab
// would stay sentinel-less until a full reload (no auto-open on the very next topic
// click). So the enable flow also injects the sentinel straight into the current tab,
// then re-arms it with the one-shot "just enabled" flag (the ladder decides between
// opening right away and showing the confirmation chip; on a RE-enable the sentinel's
// own double-injection guard makes the file loads a no-op and the explicit arm is what
// restarts probing).
async function injectSentinelNow(tabId) {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { (globalThis.OBR = globalThis.OBR || {})._justEnabled = true; }
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: SENTINEL_FILES });
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { const O = globalThis.OBR; if (O && O._sentinelArm) O._sentinelArm(); }
    });
  } catch (e) {
    console.warn('[OpenBookReader] sentinel inject failed:', e && e.message ? e.message : e);
  }
}

// "Auto-open on this site", from the context menu or the share page: ensure the origin permission
// (via the permission popup when not yet granted — its click is the genuine gesture
// permissions.request needs), flag the rule, sync registration, arm the current tab (if any).
// A held grant permits a direct rule write. The popup for this host owns its rule write,
// since this worker may not outlive it. A request queued behind another prompt writes here
// when that prompt grants its access too; the other page cannot commit this host's rule.
// Returns false when the host cannot form a match pattern.
function enableAutoOpen(host, tab, owner = { tabId: tab?.id }) {
  const origins = OBR.originsForRule(host);
  if (!origins.length) return false; // host can't form a match pattern — options page explains this case
  const finish = async (saved) => {
    if (!saved) return;
    await syncSentinelRegistration(); // storage.onChanged also fires, but be explicit + ordered
    injectSentinelNow(tab && tab.id);
  };
  // A rule release can be in progress when we see a grant. Recheck inside
  // the write, watching for navigation even while waiting for the lock.
  const saveIfHeld = () => {
    permChecks.add(owner);
    watchPermOwners();
    let held;
    const stillGranted = async () => {
      held = await readPermission({ origins });
      return held && permChecks.has(owner);
    };
    OBR.storeAutoRule(host, (saved) => {
      const live = permChecks.delete(owner);
      watchPermOwners();
      if (!live) return;
      if (held === false) ask();
      else finish(saved);
    }, stillGranted);
  };
  const ask = () => requestPerm({ origins, reason: 'auto-open', host }, (granted, prompted) => {
    if (!granted) return;
    if (!(prompted && prompted.reason === 'auto-open' && prompted.host === host)) {
      return saveIfHeld();
    }
    chrome.storage.sync.get(OBR.STORAGE_KEY, (data) => {
      if (chrome.runtime.lastError) return;
      const raw = OBR.migrateSiteRules((data && data[OBR.STORAGE_KEY]) || {});
      finish(raw.siteRules.some((rule) => rule && rule.match === host && rule.auto === true));
    });
  }, owner);
  // Share choices already checked the article's grant before reaching here.
  if (owner.share) ask();
  else checkPerm({ origins }, owner, (has) => {
    if (has) saveIfHeld();
    else if (has === false) ask();
  });
  return true;
}

// Keep the registration honest across every input that feeds it: settings writes that
// actually change siteRules (every font nudge writes obr_settings — don't wake a
// re-diff for those), permission grants/revocations (a revoked origin deactivates that
// site's sentinel; the rule keeps its flag and re-arms if the permission comes back),
// and worker activations.
chrome.storage.onChanged.addListener((changes, area) => {
  // Keep the SW's in-memory debug flag in step with a toggle made from any other context
  // (a content-script or page console calling OBR.debugTiming). Local area, no rule work.
  if (area === 'local' && changes.obr_debug) { OBR._debug = !!changes.obr_debug.newValue; return; }
  if (area !== 'sync' || !changes.obr_settings) return;
  const { oldValue, newValue } = changes.obr_settings;
  const rulesOf = (v) => JSON.stringify((v && (v.siteRules || v.sites)) || []);
  const langOf = (v) => (v && v.uiLanguage) || '';
  const rulesChanged = rulesOf(oldValue) !== rulesOf(newValue);
  const langChanged = langOf(oldValue) !== langOf(newValue);
  if (langChanged) {
    uiReadyP = OBR.useUiLanguage(langOf(newValue)).catch(() => '');
    uiReadyP.then(setActionTitle);
  }
  if (rulesChanged) syncSentinelRegistration();
  // The state-aware menu (Stop / Clear visibility) follows the rules; every title follows the language.
  if (rulesChanged || langChanged) createMenus();
});
chrome.permissions.onAdded.addListener(() => { syncSentinelRegistration(); });
chrome.permissions.onRemoved.addListener(() => { syncSentinelRegistration(); });

// "Stop auto-opening on this site": clear the auto flag on whichever rule matches the page
// (path rules included), keeping its mode. Uses the page URL so a path-scoped auto rule is
// turned off precisely; the storage write re-syncs registration + rebuilds the menu. The site
// access goes back through writeRules, on the same terms as every other rule change; `remove`
// needs no user gesture (only `request` does), so the worker can do it itself.
function stopAutoOpen(src, done) {
  const finish = (ok) => { if (done) { try { done(ok); } catch (e) { /* receiver gone */ } } };
  return OBR.stopAutoRule(src, writeRules).then((saved) => {
    finish(saved);
    return saved;
  });
}

// Configure Default → set the site's default VIEW and STOP — it does NOT open now (Band 1's
// "Open now:" is the trigger). Reader/Gallery preserve any auto flag (no opts). "Smart pick"
// routes through _configureDefaultAction: clear the rule when auto-open is off (don't leave a
// no-op {mode:'auto'}), keep it at mode 'auto' when auto-open is on.
function configureDefault(host, mode) {
  if (!host) return;
  return writeRules((raw) => {
    const prev = raw.siteRules.find((r) => r && r.match === host);
    const act = OBR._configureDefaultAction(prev, mode);
    OBR.upsertSiteRule(raw, host, act.clear ? null : act.mode);
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  swLog('trigger: context menu', info.menuItemId);
  if (!tab) { swLog('menu: no tab in the click event — dropped'); return; }
  const act = OBR._menuAction(info.menuItemId); // pure id → descriptor; null = ignore (separators/parent)
  if (!act) { swLog('menu: id maps to no action (separator/parent) — ignored'); return; }
  const src = info.pageUrl || tab.url || '';
  // The gesture-only actions don't need a rule host.
  if (act.do === 'open') return void invokeReader(tab.id, tab.url, act.mode, { incognito: tab.incognito });
  if (act.do === 'stop-auto') return stopAutoOpen(src);
  if (act.do === 'report') return openReportPage({ source: 'context-menu', mode: 'none', pageUrl: src });
  if (act.do === 'auto-url') return void openOptionsPrefill(OBR._pathPatternForUrl(src));
  // Host-scoped actions. Gate on a parseable URL before normalizing: OBR.normalizeHost is lenient
  // (treats a non-URL as a bare host), so a garbage source would otherwise write a bogus rule.
  // (options is intentionally OUTSIDE this guard — it opens unscoped on a junk URL.)
  if (act.do === 'options') {
    let host = '';
    try { new URL(src); host = OBR.normalizeHost(src); } catch (e) { /* open unscoped */ }
    return openOptionsForSite(host);
  }
  let host = '';
  try { new URL(src); host = OBR.normalizeHost(src); } catch (e) { return; /* not a real URL — no-op */ }
  if (act.do === 'clear') return setSiteRule(host, null);
  if (act.do === 'enable-auto') return void (host && enableAutoOpen(host, tab));
  if (act.do === 'configure') return configureDefault(host, act.mode);
});

// The uninstall survey (a static GitHub Pages form) is our only window into WHY people
// leave — the extension itself collects nothing, so a churned user is otherwise invisible.
// Chrome opens this URL in a tab on uninstall; the page transmits only what the user submits
// (see site/uninstall.html). The one thing the extension adds is `#url=`: the last page the
// reader was opened on, cut to origin+pathname by the same rule ⚠ Report uses, because "it
// didn't work on the sites I read" cannot be acted on without the site. It rides the
// FRAGMENT, which the browser never sends to the server; the survey shows it as a checked,
// editable "Report the problem site" field, and it leaves the device only if the user submits
// with that box on. No version or usage data is ever appended.
const UNINSTALL_SURVEY_URL = 'https://openbook.peach-studio.com/uninstall.html';
const UNINSTALL_URL_MAX = 1023; // Chrome rejects a longer uninstall URL outright
const UNINSTALL_STAMP_KEY = 'obr_uninstall_stamp'; // storage.local: the encoded #url= value
let stampGen = 0; // bumped on every stamp; restoreUninstallSurvey yields to a newer one

// The survey URL naming `pageUrl`, or null to keep the current one: an incognito read must
// leave no trace (the stamp outlives the session, like a saved position would), and a
// non-web page has no site to report. Fails CLOSED — only an explicit `incognito === false`
// (every trigger passes `tab.incognito`) stamps, so a future caller that forgets the flag
// stamps nothing rather than a private page. A path too long for Chrome's cap degrades to
// the origin.
function uninstallSurveyUrl(pageUrl, incognito) {
  if (incognito !== false || !/^https?:/i.test(pageUrl || '')) return null;
  const withPage = UNINSTALL_SURVEY_URL + '#url=' + encodeURIComponent(OBR._reportPageUrl(pageUrl));
  if (withPage.length <= UNINSTALL_URL_MAX) return withPage;
  return UNINSTALL_SURVEY_URL + '#url=' + encodeURIComponent(new URL(pageUrl).origin + '/');
}

function stampUninstallSurvey(pageUrl, incognito) {
  let url = null;
  try { url = uninstallSurveyUrl(pageUrl, incognito); } catch (e) { /* a side effect must never block the open */ }
  swLog('survey stamp:', url ? 'page' : (incognito !== false ? 'skipped (incognito or unknown)' : 'skipped (not a web page)'));
  if (!url) return;
  stampGen++;
  try { chrome.runtime.setUninstallURL(url).catch((e) => console.warn('[OpenBookReader] setUninstallURL:', e && e.message)); }
  catch (e) { /* */ }
  // Kept so an extension update can re-apply it (restoreUninstallSurvey): Chrome holds the
  // uninstall URL itself, and the update reset below would otherwise blank the page.
  try {
    chrome.storage.local.set({ [UNINSTALL_STAMP_KEY]: url.slice(url.indexOf('#url=') + 5) })
      .catch((e) => console.warn('[OpenBookReader] save survey stamp:', e && e.message));
  } catch (e) { /* */ }
}

// The survey URL to set on install/update: always the CURRENT base (it has moved once, so an
// update must be able to change it), plus — on an update only — the stamp saved above, so an
// update does not lose the page. A fresh install has no reading history: bare URL. Idempotent;
// skips the set if invokeReader stamped a newer page while the saved one was being read.
async function restoreUninstallSurvey(reason) {
  const gen = stampGen;
  let url = UNINSTALL_SURVEY_URL;
  if (reason === 'update') {
    try {
      const saved = (await chrome.storage.local.get(UNINSTALL_STAMP_KEY))[UNINSTALL_STAMP_KEY];
      const withPage = UNINSTALL_SURVEY_URL + '#url=' + saved;
      if (typeof saved === 'string' && saved && withPage.length <= UNINSTALL_URL_MAX) url = withPage;
    } catch (e) { console.warn('[OpenBookReader] read survey stamp:', e && e.message); }
  }
  if (gen !== stampGen) return;
  try { await chrome.runtime.setUninstallURL(url); }
  catch (e) { console.warn('[OpenBookReader] setUninstallURL:', e && e.message); }
}

chrome.runtime.onInstalled.addListener((details) => {
  createMenus();
  syncSentinelRegistration(); // registration persists, but an update may change the rules/logic
  // Set on install AND extension update so a changed survey URL propagates with the next
  // version; an update carries the saved page stamp over. Not on 'chrome_update' /
  // 'shared_module_update': those cannot change the survey URL, so there is nothing to redo.
  if (details && (details.reason === 'install' || details.reason === 'update')) {
    restoreUninstallSurvey(details.reason);
  }
  // First install only: open a one-screen WELCOME page — pin the icon, the two shortcuts, a
  // sample article — so a brand-new user reaches first value in one glance. (Not on
  // updates/reloads — reason would be 'update'.) The old flow opened the OPTIONS page, i.e.
  // a settings form for a thing they hadn't used yet — configuration, not activation.
  if (details && details.reason === 'install') {
    try { chrome.tabs.create({ url: chrome.runtime.getURL('src/welcome.html') }); } catch (e) { /* */ }
  }
});
// Also recreate on browser startup — onInstalled does NOT fire on a plain launch, and
// createMenus serializes its builds so re-running (or racing onInstalled, which DOES fire
// at startup when an update was applied while the browser was closed) is safe.
// Belt-and-suspenders so the menu is always present whenever the worker is alive.
chrome.runtime.onStartup.addListener(() => { createMenus(); syncSentinelRegistration(); });

/* ---------------------------------------------------------------- downloads
 * The gallery (a content script) can't call chrome.downloads or fetch cross-origin
 * image bytes, so it delegates to the service worker. Those capabilities are
 * OPTIONAL permissions, requested on first use (not at install) — see the
 * permission flow below. */
const FETCH_CONCURRENCY = 5;

/* Hosts the worker must never fetch on a page's say-so.
 *
 * The worker holds host permissions and sits INSIDE the user's network, so a
 * page-supplied <img src> is an SSRF primitive: a router admin page, a dev server on
 * localhost, or a cloud metadata endpoint is reachable from here and not from the page.
 *
 * The rule is deliberately blunt — EVERY bare IP literal is refused, not just the
 * non-public ranges. A range table has to be right about CGNAT, unique-local, IPv4-mapped
 * IPv6, and each new IANA special-purpose block, and every gap is a hole; "is this an IP
 * literal at all" is one question with no such tail. It costs only the ability to ZIP
 * images a page hosts on a PUBLIC bare IP, which is close to nonexistent on the real web,
 * and it costs the intranet/NAS case nothing: the tab's own host is exempt below, which is
 * what actually carries that case.
 *
 * Matching on `parsed.hostname` is what makes this one comparison per address rather than
 * a notation zoo: Chrome's URL parser canonicalises every IPv4 spelling (0x7f000001,
 * 2130706433, 127.1, 127.000.000.001 all become 127.0.0.1). It does NOT unwrap IPv6 —
 * per the URL spec `hostname` serializes an IPv6 host WITH its brackets, so `[::1]` is
 * what arrives here and the brackets have to come off below. A colon can therefore only
 * mean IPv6: a DNS name never contains one, and userinfo/port are already stripped.
 *
 * NOT covered — DNS rebinding: a public hostname whose A record answers 127.0.0.1.
 * Blocking that needs the RESOLVED address, which no extension API exposes; the
 * post-fetch re-check below catches the redirect form of the same trick but not this one.
 */
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

// One normaliser for every host that gets compared, so the target side and the sender side
// can't drift: `EXAMPLE.com.` and `example.com` must reach the same string, or the same-host
// exemption below would silently miss and the rule would silently over-block.
function normHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function isBlockedHost(hostname) {
  const h = normHost(hostname);
  if (!h) return true;                                       // unparseable: fail closed
  if (h === 'localhost' || h === 'localhost.localdomain') return true;
  if (BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s))) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':'); // any IP literal, v4 or v6
}

/* The one exemption: the tab's OWN host.
 *
 * A page can already read images on its own host — <img> needs no permission and no CORS —
 * so refusing to fetch them buys no security and breaks the real case the blanket rule would
 * otherwise catch by accident: reading a page served from localhost, an intranet name, or a
 * NAS at a bare IP, then downloading its images as a ZIP. This exemption is what carries that
 * case, which is why isBlockedHost above can afford to be blunt. A hostile page gains only
 * the reach it already had.
 *
 * HOST-scoped, ports ignored, matching how host permissions themselves are scoped (see the
 * per-origin note in AGENTS.md). Port-scanning your own host was already possible from the
 * page via <img> load timing, so narrowing to a port would cost usability for nothing.
 *
 * `ownHost` MUST come from sender.url / sender.tab.url and never from the message body —
 * the page controls the body, so a payload-supplied ownHost would be the page granting
 * itself the exemption for any host it liked. No ownHost = no exemption (fail closed).
 */
function isBlockedTarget(hostname, ownHost) {
  if (!isBlockedHost(hostname)) return false;
  const own = normHost(ownHost);
  return !own || normHost(hostname) !== own;
}

// The trusted half of the pair above. Returns '' for anything unparseable, which reads as
// "no exemption" downstream.
function senderHost(sender) {
  const url = (sender && sender.url) || (sender && sender.tab && sender.tab.url) || '';
  try { return normHost(new URL(url).hostname); } catch (e) { return ''; }
}

async function fetchBytesBase64(url, ownHost) {
  // These URLs are page-supplied <img> src values, so a hostile/compromised page can
  // seed them. A ZIP or an EPUB fetches each in the service worker after the
  // on-demand host grant, so harden against SSRF:
  //   1. Protocol allowlist — only http(s). Blocks file:/blob:/data:/chrome:/ftp:, so
  //      a crafted <img src="file:///etc/passwd"> can't route a local file into the ZIP.
  //   2. No bare-IP or local-name targets EXCEPT the tab's own host (isBlockedTarget),
  //      checked BEFORE the request and again on res.url AFTER it — fetch follows redirects
  //      by default and `redirect:'manual'` yields an opaque response with no readable
  //      Location, so a public URL that 302s to 127.0.0.1 can only be caught on the far
  //      side. The bytes are discarded there, which is what keeps the response out of the
  //      archive. The exemption rides through the redirect check too, so a page on an
  //      intranet host still cannot pivot to a DIFFERENT one.
  //   3. No credentials — a seeded URL pointing at an authenticated same-site endpoint
  //      then gets no cookies, so no logged-in/private content is captured. (Trade-off:
  //      images strictly behind a login/session gate now 403 and land in the per-image
  //      "failed" count; the user can still single-download those via chrome.downloads,
  //      which uses the browser's own cookie jar.)
  //   4. No text/html bodies — nothing served as a document belongs in an image archive.
  //      Deliberately NOT a positive `image/*` requirement: S3 and several CDNs serve
  //      real images as application/octet-stream, so demanding image/* would fail
  //      legitimate downloads to close a gap that (2) already covers.
  let parsed;
  try { parsed = new URL(url); } catch (e) { throw new Error('invalid URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('unsupported protocol: ' + parsed.protocol);
  }
  if (isBlockedTarget(parsed.hostname, ownHost)) throw new Error('blocked host: ' + parsed.hostname);

  const res = await fetch(url, { credentials: 'omit' });
  let landed;
  try { landed = new URL(res.url); } catch (e) { landed = parsed; }
  if (isBlockedTarget(landed.hostname, ownHost)) throw new Error('blocked host after redirect: ' + landed.hostname);
  if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { refused: true });
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (ctype.startsWith('text/html')) throw new Error('not an image: ' + ctype);

  // Limit decoded bytes even for compressed responses and absent Content-Length.
  // Each four base64 characters carry at most three bytes.
  if (!res.body) return '';
  const reader = res.body.getReader();
  const maxBytes = Math.floor(REPLY_MAX / 4) * 3;
  let bin = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return btoa(bin);
    if (bin.length + value.byteLength > maxBytes) {
      reader.cancel().catch(() => {});
      return null;
    }
    // Keep each call below the argument limit. Encode once so only the final
    // bytes can get base64 padding, regardless of where the stream split.
    for (let i = 0; i < value.length; i += 0x8000) {
      bin += String.fromCharCode(...value.subarray(i, i + 0x8000));
    }
  }
}

// Test-only hook: exposes the ZIP-fetch helper so the e2e suite can assert the SSRF
// hardening above (protocol allowlist + credential-less fetch) directly, since the
// message path needs an interactive <all_urls> grant that headless tests can't drive.
// Mirrors the unconditional `OBR._*` test helpers the content scripts already expose.
if (typeof self !== 'undefined') {
  self.__obrFetchBytesBase64 = fetchBytesBase64;
  // isBlockedHost is exposed separately so the range table can be asserted without a
  // network round-trip — a fetch-level test can only ever cover the handful of hosts
  // it is willing to dial. senderHost is exposed because it IS the trust boundary for
  // the same-host exemption, and it is unreachable from a message-path test headlessly.
  self.__obrIsBlockedHost = isBlockedHost;
  self.__obrSenderHost = senderHost;
  // permsFor decides what the permission popup ASKS for and therefore what it shows the
  // user; a hoisted declaration, so referencing it here is safe above its definition.
  self.__obrPermsFor = permsFor;
}

// Run an async worker over items with bounded concurrency.
async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return results;
}

// Do the actual download work (assumes the needed permission is already granted).
// Takes the raw `sender` and resolves the host itself rather than accepting a host from its
// caller: that leaves no seam where the same-host exemption could be fed a value off `msg`,
// which the page controls. Hand it the wrong object and senderHost returns '' — no
// exemption, the strict path.
function runDownload(msg, sendResponse, sender) {
  const ownHost = senderHost(sender);
  if (msg.type === 'obr-download-one') {
    // Protocol allowlist only — NOT the host guard fetchBytesBase64 uses. This path hands the
    // URL to chrome.downloads, which fetches as the BROWSER with the user's own cookies, so an
    // http(s) target is exactly what right-click → Save image would already do and blocking a
    // bare-IP or .internal host would only break intranet galleries for no security gain. The
    // schemes are the gap that matters: `file:` is readable by the browser and not by the page,
    // and msg.url can come from a page-controlled attribute (data-src) that never had to render.
    let scheme;
    try { scheme = new URL(msg.url).protocol; } catch (e) { scheme = ''; }
    if (!/^(https?|data):$/.test(scheme)) return sendResponse({ ok: false });
    try {
      chrome.downloads.download(
        { url: msg.url, filename: msg.filename || undefined, conflictAction: 'uniquify' },
        (id) => sendResponse({ ok: !chrome.runtime.lastError && Number.isInteger(id) && id >= 0 })
      );
    } catch (e) { sendResponse({ ok: false }); }
  } else if (msg.type === 'obr-fetch-bytes') {
    // The first message only asks for the permission, over every picture at once.
    if (msg.askOnly) return sendResponse({ ok: true });
    runPool(msg.urls, FETCH_CONCURRENCY, async (url) => {
      try {
        const b64 = await fetchBytesBase64(url, ownHost);
        return b64 === null ? { url, ok: false } : { url, ok: true, b64 };
      } catch (e) { return { url, ok: false, refused: !!e.refused }; } // refused: the site itself said no
    }).then((results) => sendResponse({ results: fitReply(results) }), () => sendResponse({ results: [] }));
  }
}

// Chrome refuses an extension message over 64 MiB (measured in tests/gallery.spec.js), and a
// reply that size never reaches the page at all. So a picture that would push a reply past
// REPLY_MAX comes back as failed instead. The page asks for one picture per message, so in
// practice this turns away only a picture too big to travel alone (over 36 MiB).
const REPLY_MAX = 48 * 1024 * 1024; // characters of base64, with room left for the URLs and JSON
function fitReply(results) {
  let room = REPLY_MAX;
  return results.map((r) => {
    if (!r.b64) return r;
    if (r.b64.length > room) return { url: r.url, ok: false };
    room -= r.b64.length;
    return r;
  });
}

/* Optional-permission flow.
 * A content script can't call chrome.permissions.request (the API isn't exposed
 * there), and relaying to the SW loses the user-gesture context. So when a
 * download needs a permission we don't yet hold, we open a tiny extension page
 * (src/permission.html) where the user's click IS a genuine gesture that can call
 * permissions.request. Each action asks only for what it needs: a single download
 * needs `downloads`; a ZIP or an EPUB needs host access to fetch the bytes. */
function permsFor(msg, ownHost) {
  const type = msg && msg.type;
  if (type === 'obr-download-one') return { permissions: ['downloads'] };
  if (type === 'obr-fetch-bytes') {
    // LEAST PRIVILEGE: ask for the origins these images actually live on, not <all_urls>.
    // The exact URLs are right here in the message; the old code keyed off `type` alone and
    // threw them away, so downloading one album escalated to read access on every site the
    // user would ever visit — and that single broad grant then subsumes every per-site
    // auto-open grant, which is what made the options Site access card collapse to one
    // all-covering row. The popup still offers "all sites" as a deliberate opt-out for people
    // who download a lot (permission.js), so the escape hatch is a choice, not the default.
    // data:/blob: images need no host permission, so they contribute nothing here; a message
    // with only those yields null and skips the prompt entirely.
    const origins = [];
    (msg.urls || []).forEach((u) => {
      try {
        const url = new URL(u);
        if (!/^https?:$/.test(url.protocol)) return;
        // `*://host/*`, matching originsForRule's shape — host granularity, both schemes.
        // NOT scheme-pinned: nearly every host redirects http->https, and the SW fetch follows
        // redirects, so an `http://host/*` grant would fail the moment an http image URL
        // (still common in lazy-load `data-src` markup) 301s to https. NOT url.origin either:
        // that keeps the port, and a port belongs to neither originsForRule's shape nor the
        // documented match-pattern host grammar — port-less matches any port, which is what we
        // want anyway. A `*` inside the hostname can't form a valid pattern, and ONE invalid
        // entry fails the whole permissions.request, so drop it rather than sink the batch.
        if (url.hostname.includes('*')) return;
        // Don't ask for a host fetchBytesBase64 will refuse anyway. permission.js RENDERS this
        // list, so an unfiltered one lets a page put "192.168.1.1" in front of the user inside
        // the extension's own prompt, and buys a grant that can never be used. isBlockedTARGET,
        // not isBlockedHost: the tab's own host IS fetchable, and a NAS gallery needs the grant
        // that filtering it out would silently skip.
        if (isBlockedTarget(url.hostname, ownHost)) return;
        const o = '*://' + url.hostname + '/*';
        if (origins.indexOf(o) === -1) origins.push(o);
      } catch (e) { /* not an absolute http(s) URL — nothing to request */ }
    });
    return origins.length ? { origins } : null;
  }
  return null;
}

let permPopup = null;
const permWaiters = new Set(); // insertion order, with identity preserved across permission reads
const permChecks = new Set(); // initial grant reads that can lead to a prompt
let resolvingPerms = false;

/* Surviving the prompt: the PAGE holds the request, the worker holds nothing.
 *
 * A permission prompt is a HUMAN pause and an MV3 worker idles out at about 30s, so the
 * worker that opened the prompt is routinely dead before the answer arrives — taking
 * permWaiters and the caller's sendResponse channel with it. The grant still lands; the
 * archive does not, and the page is told "Download failed" while nothing was wrong.
 *
 * The only thing that has to cross that gap is the GRANT, and chrome.permissions already
 * stores it durably. The request itself does not, because its owner — the content script —
 * is still alive and can simply ask again. So a page that sees its channel die re-sends
 * with `noPrompt`, which means "answer from the permission state you have, never open a
 * second popup": each retry wakes a fresh worker, and the moment `contains` is true the
 * ordinary path runs and replies down a live channel.
 *
 * That keeps ONE delivery path, so there is nothing to de-duplicate, and every retry
 * carries its own payload and its own live `sender` — so N parallel downloads can't
 * collide and the same-host exemption is never re-derived from stored state.
 * `noPrompt` is page-controlled but can only SUPPRESS a prompt, never grant anything.
 */

// A `need` may carry routing extras (reason/host — which explanation the popup shows).
// chrome.permissions.* validates its schema strictly, so strip them before any API call.
function permsOnly(need) {
  const clean = {};
  if (need.permissions) clean.permissions = need.permissions;
  if (need.origins) clean.origins = need.origins;
  return clean;
}

// What the window asks for waits in storage.session, and its address carries only a random number:
// Chrome keeps every address in the browsing history, and these name sites. The number also tells
// apart two prompts in a row for the same access, before windows.create returns and across a worker
// restart. The page does not remove its entry as it reads it, so a reload still knows what to ask.
function openPermPopup() {
  if (permPopup || resolvingPerms || !permWaiters.size) return;
  const { need, owner } = permWaiters.values().next().value;
  const request = crypto.randomUUID();
  // A ZIP prompt carries an origins list + the "Allow all sites" escape link, so it needs more
  // room than a plain permission ask. Start close to the right size (permission.js fine-tunes to
  // the exact content height after load) so there's no visible jump — and so the escape link is
  // visible even if that resize ever no-ops.
  const isZip = need.origins && need.reason !== 'auto-open' && need.reason !== 'shared-links';
  const popup = { url: chrome.runtime.getURL('src/permission.html') + '?request=' + request,
    key: OBR.PERM_PREFIX + request, id: null, owner };
  permPopup = popup;
  chrome.storage.session.set({ [popup.key]: need }).then(() => {
    if (permPopup !== popup) return; // its tab left meanwhile
    chrome.windows.create({ url: popup.url, type: 'popup', width: 460, height: isZip ? 460 : 340 }, (win) => {
      void chrome.runtime.lastError;
      if (popup.replaced && win) chrome.windows.remove(win.id, () => void chrome.runtime.lastError);
      if (permPopup !== popup) return;
      if (win) popup.id = win.id;
      else resolveWaiters(false); // failure to open is not a refusal
    });
  }).catch(() => { if (permPopup === popup) resolveWaiters(false); });
}

function forgetPrompt(popup) {
  chrome.storage.session.remove(popup.key, () => void chrome.runtime.lastError);
}

function requestPerm(need, cb, owner) {
  permWaiters.add({ need, cb, owner });
  watchPermOwners();
  openPermPopup();
}

function readPermission(need) {
  return new Promise((resolve) => {
    try {
      chrome.permissions.contains(permsOnly(need), (has) => resolve(chrome.runtime.lastError ? null : has));
    } catch (e) { resolve(null); }
  });
}

// The tab can leave even before the first grant read returns. Keep the same
// request identity from that read through the queue and window creation.
function checkPerm(need, owner, cb) {
  permChecks.add(owner);
  watchPermOwners();
  readPermission(need).then((has) => {
    const live = permChecks.delete(owner);
    cb(live ? has : null);
    watchPermOwners();
  });
}

// Watch only while a request is live. A new document in the same tab does
// not inherit its predecessor's pending choices, even on a same-URL reload.
const permTabClosed = (id) => cancelPerms(id);
const permTabUpdated = (id, info) => { if (info.status === 'loading') cancelPerms(id); };
let watchingPerms = false;
function watchPermOwners() {
  const active = !!(permChecks.size || permWaiters.size);
  if (active === watchingPerms) return;
  watchingPerms = active;
  const method = active ? 'addListener' : 'removeListener';
  chrome.tabs.onRemoved[method](permTabClosed);
  chrome.tabs.onUpdated[method](permTabUpdated);
}

function cancelPerms(tabId, shareOnly = false) {
  const matches = (owner) => owner && owner.tabId === tabId && (!shareOnly || owner.share);
  for (const owner of permChecks) if (matches(owner)) permChecks.delete(owner);
  for (const w of permWaiters) if (matches(w.owner)) permWaiters.delete(w);
  if (permPopup && matches(permPopup.owner)) {
    const stale = permPopup;
    permPopup = null;
    stale.replaced = true;
    forgetPrompt(stale);
    if (stale.id != null) chrome.windows.remove(stale.id, () => void chrome.runtime.lastError);
    openPermPopup();
  }
  watchPermOwners();
}

// An auto-open popup also owns a rule write, even when a ZIP needs the same origins.
function samePrompt(a, b) {
  const sameSet = (x = [], y = []) => x.length === y.length && x.every((v) => y.includes(v));
  return a.reason === b.reason && a.host === b.host &&
    sameSet(a.permissions, b.permissions) && sameSet(a.origins, b.origins);
}

// A grant can satisfy other requests (e.g. all sites), but a decline answers only
// the prompt that was shown. Leave the queue in place during the permission reads
// so a new request cannot start a second popup or jump ahead of an earlier one.
async function resolveWaiters(shown = true) {
  if (!permPopup) return;
  forgetPrompt(permPopup);
  permPopup = null;
  resolvingPerms = true;
  const batch = [...permWaiters];
  const prompted = batch[0].need;
  const held = await Promise.all(batch.map(({ need }) => readPermission(need)));
  resolvingPerms = false;
  batch.forEach((w, i) => {
    if (held[i] === false && !samePrompt(w.need, prompted)) return;
    if (!permWaiters.delete(w)) return; // superseded during the reads
    w.cb(held[i] === false && !shown ? null : held[i], prompted);
  });
  watchPermOwners();
  openPermPopup();
}

// If the user closes the popup window without answering, treat it as a decline. Only this
// worker's own popup: a worker that started AFTER the popup opened has no window id
// and cannot recognise it, and guessing from any window close would decline a prompt that is
// still on screen. Such a page is retrying on its own timer and needs nothing from here.
chrome.windows.onRemoved.addListener((id) => {
  if (permPopup && id === permPopup.id) resolveWaiters();
});

// site/read.html (where every "Share this article" link lands) is the only web page that can
// talk to Open Book: externally_connectable admits that one site and the origin is re-checked
// here. It can ask four things, and nothing else:
// - obr-ping: "installed?", plus whether a grant already covers the shared article (autoRead):
//   the all-sites grant (the "every shared link" opt-in) or any grant for that site (auto-open
//   there, or one given for a ZIP or an EPUB). It is read from permission state, never stored:
//   revoking the grant in Options turns it off.
// - obr-allow-shared-links: show the permission page asking for all sites.
// - obr-auto-open-site: turn on auto-open for the shared article's site, the same flow as the
//   context menu's (the permission page asks for that site only). Refused ({ok:false}) when a
//   grant already covers the article: the page never offers the choice then, and the rule must
//   never be written without Chrome's prompt.
//   Neither reply says whether access was granted, because the worker routinely dies while the
//   prompt is up; the page re-pings until the grant shows. A second ask while the first one's
//   window is up replaces that tab's earlier choice.
// - obr-open-shared: the page is about to replace itself with the article; open the reader when
//   the sender's own tab has loaded it. Only with a grant that already covers the article (this
//   path never prompts) and only for http(s).
// Top-level pages only (frameId 0): any site could otherwise embed read.html in a frame and,
// through this worker, steer the tab around it.
const SITE_ORIGIN = new URL(OBR.SITE_URL).origin;
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!sender || sender.frameId !== 0 || sender.origin !== SITE_ORIGIN || !msg) return;
  if (msg.type === 'obr-ping') {
    const target = sharedTarget(msg.url);
    chrome.permissions.contains({ origins: [target ? articleOrigin(target) : '<all_urls>'] },
      (has) => {
        void chrome.runtime.lastError;
        const mine = (owner) => owner?.share && owner.tabId === sender.tab?.id;
        const pending = [...permChecks].some(mine) || [...permWaiters].some((w) => mine(w.owner));
        sendResponse({ ok: true, autoRead: !!has, pending });
      });
    return true;
  }
  if (msg.type === 'obr-allow-shared-links' || msg.type === 'obr-auto-open-site') {
    const tabId = sender.tab && sender.tab.id;
    const site = msg.type === 'obr-auto-open-site';
    const target = site && sharedTarget(msg.url);
    if (tabId == null || (site && !target)) { sendResponse({ ok: false }); return; }
    cancelPerms(tabId, true);
    const owner = { tabId, share: true };
    if (!site) {
      requestPerm({ origins: ['<all_urls>'], reason: 'shared-links' }, () => {}, owner);
      sendResponse({ ok: true });
      return;
    }
    checkPerm({ origins: [articleOrigin(target)] }, owner, (covered) => {
      // No tab: the share page gets no sentinel.
      sendResponse({ ok: covered === false && enableAutoOpen(OBR.normalizeHost(target.href), null, owner) });
    });
    return true;
  }
  if (msg.type === 'obr-open-shared') {
    openShared(msg.url, sender.tab, sendResponse);
    return true;
  }
});

// A shared article on its way into the reader. The page navigates itself (location.replace, so
// Back does not return to it); this only listens for THAT tab's next finished load, from the
// hand-off to the first such load or SHARED_OPEN_TTL — a permanent tabs.onUpdated would wake this
// worker on every navigation in every tab (see showFailure). A load still on (or back on) the
// share site is passed over, never read. If the worker is evicted before a very slow page loads,
// the friend presses Alt+B. The trigger is 'shared', not 'auto': the page must not show the
// auto-open chip, whose Stop has no rule to stop here.
const SHARED_OPEN_TTL = 60000;
// A listener still armed when Chrome evicts this worker stays registered with Chrome, which
// would then wake the worker on every navigation in every tab. Adding and removing one at
// startup clears that registration, at the cost of at most one stray wake.
for (const event of [chrome.tabs.onUpdated, chrome.tabs.onRemoved]) {
  const noop = () => {};
  event.addListener(noop);
  event.removeListener(noop);
}
// The shared article and the page that loaded: same host (www. aside) and path (a trailing
// slash aside). The scheme may differ (http upgraded to https) and so may the query and the hash.
function sameArticle(a, b) {
  const key = (u) => u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
  return key(a) === key(b);
}
// The article a share link names, or null: an http(s) URL only. The page is ours, but anyone can
// write a share link, so its address is checked here like any other input.
function sharedTarget(url) {
  let target = null;
  try { target = new URL(url); } catch (e) { return null; }
  return /^https?:$/.test(target.protocol) ? target : null;
}
// The one origin the ping and the hand-off both test, so the page's "a grant covers this article"
// and the worker's arm cannot disagree.
function articleOrigin(target) { return target.protocol + '//' + target.host + '/*'; }

function openShared(url, tab, sendResponse) {
  const target = sharedTarget(url);
  if (!tab || !tab.id || !target) { sendResponse({ armed: false }); return; }
  chrome.permissions.contains({ origins: [articleOrigin(target)] }, (has) => {
    if (!has) { sendResponse({ armed: false }); return; }
    const tabId = tab.id;
    let timer = 0;
    const stop = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpdated); };
    const onUpdated = (id, info, t) => {
      if (id !== tabId || info.status !== 'complete') return;
      let loaded = null;
      try { loaded = new URL((t && t.url) || ''); } catch (e) { /* no URL visible */ }
      if (loaded && loaded.origin === SITE_ORIGIN) return; // still on the share page
      // One shot: the first other page this tab finishes is the shared article or nothing —
      // never a page the friend went to instead (Back, a typed address, a redirect elsewhere).
      stop();
      if (!loaded || !sameArticle(loaded, target)) {
        swLog('shared link: tab', tabId, 'loaded another page — not opening the reader');
        return;
      }
      swLog('shared link loaded — opening the reader in tab', tabId);
      invokeReader(tabId, (t && t.url) || target.href, 'text',
        { auto: true, trigger: 'shared', incognito: !!(t && t.incognito) });
    };
    timer = setTimeout(stop, SHARED_OPEN_TTL);
    chrome.tabs.onUpdated.addListener(onUpdated);
    sendResponse({ armed: true });
  });
}

function handleMessage(msg, _sender, sendResponse) {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'obr-storage-write') {
    OBR._runStorageWrite(msg, _sender).then(
      (value) => sendResponse({ value }), () => sendResponse(null));
    return true;
  }

  // The permission page reports its result; re-evaluate everything waiting.
  // Respond so the page's close() is driven by a real reply, not a closed channel.
  if (msg.type === 'obr-perms-result') {
    if (permPopup && _sender.url === permPopup.url) resolveWaiters();
    sendResponse({ ok: true });
    return true;
  }

  // A content script's catalog for the uiLanguage setting (settings.js, OBR.loadUiCatalog). A
  // content script cannot read the package's files without web_accessible_resources, which
  // would hand them to every web page, so the worker reads them and passes them over. Only a
  // shipped locale code is read; anything else answers null.
  if (msg.type === 'obr-ui-catalog') {
    OBR.loadUiCatalog(msg.locale).then((messages) => {
      try { sendResponse({ messages }); } catch (e) { /* the asking page is gone */ }
    });
    return true;
  }

  // On pushState and replaceState the sender can still name the original document URL.
  // Only the top frame acts for a tab. Chrome's current tab URL selects the rule for
  // both opening and stopping. The page's key can only veto a stale request.
  // obr-auto-skipped marks the icon for a page left closed, or clears that (`off`); obr-open-skipped
  // is its note's Open anyway, which does what a click on the icon does.
  if (['obr-auto-open', 'obr-stop-auto', 'obr-auto-skipped', 'obr-open-skipped'].includes(msg.type)) {
    const tab = _sender && _sender.tab;
    const url = tab && (tab.url || _sender.url);
    if (!url || !tab.id || _sender.frameId !== 0) { sendResponse({ ok: false, why: 'not a page in a tab' }); return true; }
    if (_sender.url && new URL(_sender.url).origin !== new URL(url).origin) {
      sendResponse({ ok: false, why: 'the tab has moved to another site' });
      return true;
    }
    if (msg.type === 'obr-stop-auto') {
      stopAutoOpen(url, (ok) => sendResponse({ ok }));
      return true;
    }
    if (msg.type === 'obr-auto-skipped' && msg.off) {
      clearSkipped(tab.id).then(() => sendResponse({ ok: true }));
      return true;
    }
    const skip = msg.type !== 'obr-auto-open';
    const mode = msg.mode === 'images' ? 'images' : msg.mode === 'text' ? 'text' : null;
    if (!(skip || mode) || msg.pageKey !== OBR._autoPageKey(new URL(url))) { sendResponse({ ok: false, why: 'the address changed meanwhile' }); return true; }
    if (msg.type === 'obr-auto-skipped') {
      showSkipped(tab.id).then(async (drawn) => sendResponse(drawn
        ? { ok: true, first: msg.note ? await firstSkipOnSite(url, tab.incognito) : false }
        : { ok: false, why: 'a click is opening the page' }));
      return true;
    }
    if (skip) {
      invokeReader(tab.id, url, 'auto', { incognito: tab.incognito, documentId: _sender.documentId });
      sendResponse({ ok: true });
      return true;
    }
    // The worker authorizes the mode against fresh rules, even for a matching page key.
    chrome.storage.sync.get('obr_settings', (data) => {
      if (chrome.runtime.lastError || !data) { sendResponse({ ok: false, why: 'the settings could not be read' }); return; }
      const raw = data.obr_settings || {};
      OBR.migrateSiteRules(raw);
      const rule = OBR.matchSiteRuleEx(url, raw.siteRules);
      if (!rule || rule.auto !== true || (rule.mode !== 'auto' && rule.mode !== mode)) {
        sendResponse({ ok: false, why: 'no auto-open rule allows this mode here now' });
        return;
      }
      invokeReader(tab.id, url, mode, { auto: true, incognito: tab.incognito, documentId: _sender.documentId });
      sendResponse({ ok: true });
    });
    return true; // async response
  }

  // The reader/gallery overlay (a content script) can't call openOptionsPage itself —
  // that API exists only in the SW/extension pages. The ⚙ button relays here; the
  // context-menu "Settings…" item calls the same helper directly (see below).
  if (msg.type === 'obr-open-options') {
    openOptionsForSite(msg.site, msg.focus);
    sendResponse({ ok: true });
    return true;
  }

  // The full-screen button's view of the browser's OWN full screen (the green button, Ctrl+Cmd+F,
  // F11), which a page can neither see nor leave (settings.js: OBR.refreshWindowFs). Only the
  // sender's own window. Leaving takes the state the page saw before full screen: 'normal' would
  // un-maximize a window that was maximized before it (windows.update calls Restore()).
  if (msg.type === 'obr-window') {
    const tab = _sender && _sender.tab;
    if (!tab || tab.windowId == null) { sendResponse(null); return true; }
    chrome.windows.get(tab.windowId, (w) => {
      if (chrome.runtime.lastError || !w) { sendResponse(null); return; }
      if (!msg.exitFullscreen || w.state !== 'fullscreen') { sendResponse({ state: w.state }); return; }
      const state = msg.restore === 'maximized' ? 'maximized' : 'normal';
      chrome.windows.update(w.id, { state }, (u) => {
        if (chrome.runtime.lastError || !u) { sendResponse({ state: w.state }); return; }
        sendResponse({ state: u.state });
      });
    });
    return true; // async response
  }

  // The ⚠ Report button relays here — content scripts can't call chrome.tabs.create. Open the
  // bundled report page (first-party, offline), which offers email or a web form.
  if (msg.type === 'obr-open-report') {
    openReportPage(msg.meta || {});
    sendResponse({ ok: true });
    return true;
  }

  if ((msg.type === 'obr-download-one' && msg.url) ||
      (msg.type === 'obr-fetch-bytes' && Array.isArray(msg.urls))) {
    const denied = msg.type === 'obr-fetch-bytes' ? { results: [], denied: true } : { ok: false, denied: true };
    const need = permsFor(msg, senderHost(_sender));
    // Nothing host-scoped to ask for (e.g. every image is a data:/blob: URL) — no prompt.
    if (!need) { runDownload(msg, sendResponse, _sender); return true; }
    const owner = { tabId: _sender?.tab?.id };
    const checked = (has) => {
      if (has === null) return sendResponse({ ok: false });
      if (has) return runDownload(msg, sendResponse, _sender);
      // A retry from a page whose first attempt outlived its worker (see the prompt note
      // above). The prompt it opened is still on screen, so answer from permission state
      // alone and never open a second one.
      if (msg.noPrompt) return sendResponse({ pending: true });
      requestPerm(need, (granted) => (granted ? runDownload(msg, sendResponse, _sender)
        : sendResponse(granted === false ? denied : { ok: false })), owner);
    };
    if (msg.noPrompt) chrome.permissions.contains(need, checked);
    else checkPerm(need, owner, checked);
    return true; // async response
  }
}
chrome.runtime.onMessage.addListener(handleMessage);

/* Worker READY. Every listener above is now registered — this is the moment a queued trigger can
 * finally be handled, so this reading is the true cold-start cost the user waits out. Kept at the
 * very bottom on purpose: anything added below this line lands OUTSIDE the measurement. Reported
 * on every swLog() line as `boot=`, with `COLD-START` flagged when a trigger arrived within
 * 250ms of it. Assigned to a `var` so swLog() (defined earlier) can read it without a TDZ error
 * if it ever runs mid-evaluation. */
var SW_BOOT_MS = Math.round(performance.now());

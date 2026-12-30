/* Open Book Reader — auto-open sentinel
 * The ONLY extension code that ever runs on a page without a gesture — and only on
 * sites where the user explicitly enabled auto-open (a siteRules entry with auto:true
 * whose origin permission was granted; see docs/auto-open-spec.md). Registered by the
 * service worker via chrome.scripting.registerContentScripts (id 'obr-sentinel',
 * js: [settings.js, sentinel.js]) and ALSO injected straight into the enabling tab by
 * the enable flow (registration only affects future document loads).
 *
 * It watches the page, runs the decision ladder (suppression/state → rule → metadata
 * veto → content gate) over a short settle window, and when a probe passes asks the
 * SW to inject the engine and open the rule's mode. A Reader or Gallery rule is the
 * user's own choice and opens on every page it matches; only Smart pick judges the page,
 * and there every ambiguity resolves toward NOT opening — a miss costs one manual click,
 * a wrong open costs trust.
 * It only READS the page; the one thing it ever adds is a message at the bottom (its own shadow
 * host, via OBR._showAutoChip): still looking, left closed, or auto-open just switched on.
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});
  if (OBR._sentinelLoaded) return; // double-injection guard (enable-time executeScript + registered load)
  OBR._sentinelLoaded = true;

  // Shared with the engines (registered scripts and executeScript injections share the
  // extension's ONE isolated world per frame): pages the user dismissed reading mode on.
  OBR._autoSuppressed = OBR._autoSuppressed || new Set();

  // Probe schedule (ms after arm): forum posts and SPA content render late, so retry a
  // few times — Smart pick re-runs veto then gate on every probe — then give up (tellClosed
  // says so). Overridable before injection for tests (OBR._sentinelDelays).
  const DELAYS = OBR._sentinelDelays || [0, 1000, 2500, 5000];

  // Exact schema.org @type strings. A top-level list-ish node VETOES the open; a
  // top-level article-ish node alongside suspends the veto (the content gate then
  // decides — thresholds never drop). Exact string equality ONLY — BreadcrumbList is
  // schema.org's subtype of ItemList and rides on virtually every news article, so
  // substring/subtype matching would veto every news site.
  const LIST_TYPES = ['CollectionPage', 'ItemList', 'SearchResultsPage', 'ProfilePage'];
  const ARTICLE_TYPES = ['Article', 'NewsArticle', 'BlogPosting', 'DiscussionForumPosting', 'QAPage'];

  // px, both sides, for the image gate — deliberately above the gallery's 80px
  // collection floor (divergence fails toward NOT opening; strict bias).
  const IMG_MIN = 120;

  /* ------------------------------------------------------------- metadata veto */
  // The @type strings of TOP-LEVEL JSON-LD nodes only: each block's root object, the
  // members of a root array or @graph, and a root node's mainEntity. Types nested under
  // itemListElement/item deliberately do NOT count — Google's recommended carousel
  // markup for category pages is an ItemList whose itemListElement→item entries are
  // Articles, so a flat "article-ish anywhere" scan would suspend the veto on exactly
  // the list pages it exists for. Unparseable JSON-LD is ignored (neutral).
  function topLevelTypes() {
    const types = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      let j = null;
      try { j = JSON.parse(s.textContent); } catch (e) { return; }
      const nodes = [];
      (Array.isArray(j) ? j : [j]).forEach((r) => {
        if (!r || typeof r !== 'object') return;
        nodes.push(r);
        if (Array.isArray(r['@graph'])) r['@graph'].forEach((g) => { if (g && typeof g === 'object') nodes.push(g); });
      });
      nodes.slice().forEach((n) => { // one level of mainEntity (WebPage → Article is a common shape)
        const m = n.mainEntity;
        if (m && typeof m === 'object' && !Array.isArray(m)) nodes.push(m);
      });
      nodes.forEach((n) => {
        const t = n['@type'];
        if (typeof t === 'string') types.push(t);
        else if (Array.isArray(t)) t.forEach((x) => { if (typeof x === 'string') types.push(x); });
      });
    });
    return types;
  }

  // 'veto' | 'neutral'. One-directional by design: metadata is a CLAIM, not a
  // measurement — it may stop an open, never enable one. (og:type plays no role at
  // all: sloppy templates stamp it sitewide too often to trust in either direction.)
  function metadataVerdict() {
    let types;
    try { types = topLevelTypes(); } catch (e) { return 'neutral'; }
    if (!types.some((t) => LIST_TYPES.includes(t))) return 'neutral';
    return types.some((t) => ARTICLE_TYPES.includes(t)) ? 'neutral' : 'veto';
  }
  OBR._sentinelMetadataVerdict = metadataVerdict; // test hook

  /* ------------------------------------------------------------- content gates */
  // A lazy loader's picture, waiting its turn: an address where the two modes look for one, or any
  // data-* attribute carrying a URL-ish value.
  function lazyUrl(img) {
    if (OBR.lazyImageUrls(img).length || OBR.attrImageUrl(img)) return true;
    for (const a of img.attributes) {
      if (!a.name.startsWith('data-')) continue;
      const v = a.value || '';
      if (/^(https?:)?\/\//i.test(v) || /\.(jpe?g|png|webp|gif|avif)(\?|#|$)/i.test(v)) return true;
    }
    return false;
  }

  // Two counts, because the page's <img>es are judged for two questions. `large` are plainly there
  // at IMG_MIN or more, loaded or laid out for a lazy loader (a manga page has decoded almost nothing
  // yet; the lazy evidence keeps decorative and broken ones out). `maybe` is every picture and video
  // that image mode MIGHT count, never fewer than it does: its own count (countMedia, the icon's too:
  // avatars, hidden ones, duplicates) needs the engine, so past the bar the gallery has the last word
  // (OBR._sentinelAgain). `floor` is image mode's own size floor; `loading` have no size yet.
  function countImages(floor) {
    const c = { large: 0, maybe: document.querySelectorAll('video').length, loading: 0, total: 0 };
    for (const img of document.querySelectorAll('img')) {
      c.total++;
      const nw = img.naturalWidth, nh = img.naturalHeight, r = img.getBoundingClientRect();
      const w = nw || r.width, h = nh || r.height;
      const url = lazyUrl(img), native = img.loading === 'lazy';
      if ((nw >= IMG_MIN && nh >= IMG_MIN) || ((url || native) && r.width >= IMG_MIN && r.height >= IMG_MIN)) c.large++;
      if (!url && !native && !img.complete && !(w && h)) { c.loading++; continue; }
      const small = w && h && (w < floor || h < floor);
      const failed = img.complete && !nw;
      if (url || (!small && !failed) || (img.parentElement && img.parentElement.querySelector(':scope > source[srcset]'))) c.maybe++;
    }
    return c;
  }

  /* ------------------------------------------------------------- the ladder */
  // Observable state for tests (poll `done`) and for the SW console when debugging.
  const state = (OBR._sentinelState = {
    armedUrl: '', armedKey: '', armCount: 0, probesDone: 0, done: false, outcome: '', mode: '', byEnable: false,
  });

  let armToken = 0;       // bumping it cancels the in-flight schedule (SPA re-arm)
  let justEnabled = false; // one-shot: show the §3.1 confirmation chip if nothing opens

  // Every run ends in one console line on the page: what was decided, and the numbers that decided
  // it, so "why did this page not open?" has an answer without a debug mode. `seen` is what the
  // latest probe measured.
  let seen = {};
  let textBefore = -1;   // the look before's words
  let turnedDown = -1;   // the picture count image mode has already said no to
  const say = (text) => { try { console.info('[OpenBookReader] auto-open' + text); } catch (e) { /* */ } };
  function measured() {
    const { words, minWords, maxBlock, anchor, smart, run, runMin, pics, minImgs } = seen;
    if (words === undefined) return '';
    const byLarge = !smart || words >= minWords; // which of the two counts the ladder went by
    const stretch = run === null ? '' : `longest run of text ${run} (needs ${runMin}), `;
    return `${words} words (needs ${minWords}), longest paragraph ${maxBlock} (needs ${anchor}), ${stretch}`
      + `${byLarge ? `${pics.large} pictures of ${IMG_MIN}px or more` : `${pics.maybe} pictures`} (needs ${minImgs}; ${pics.total} on the page, ${pics.loading} still loading)`;
  }
  function whyClosed(outcome) {
    if (OBR._ctxDead()) return 'the extension was reloaded or updated since this page loaded; refresh the page';
    switch (outcome) {
      case 'suppressed': return 'you closed reading mode, or the message about it, on this page; a refresh allows it again';
      case 'overlay-open': return 'reading or image mode is already open';
      case 'no-rule': return 'no auto-open rule matches this address';
      case 'typing': return 'a text box has the focus';
      case 'no-pictures': return 'image mode looked and found too few pictures (the line above)';
      case 'vetoed': return 'the page declares itself a list: ' + topLevelTypes().filter((t) => LIST_TYPES.includes(t)).join(', ');
      default: return seen.error ? 'the check failed: ' + seen.error : 'not enough of an article or a picture page: ' + measured();
    }
  }

  function hostVisible(id) {
    const h = document.getElementById(id);
    return !!h && getComputedStyle(h).display !== 'none';
  }

  // One full ladder pass. Returns { mode } on a pass; otherwise a string outcome —
  // terminal ('suppressed' | 'overlay-open' | 'no-rule' | 'stale') or retryable
  // ('vetoed' | 'gate': content may still be rendering; 'no-pictures': image mode looked and stayed
  // away; 'typing': a text box has focus); the next probe re-checks, and the last probe's outcome is final. `isFinal` marks that probe.
  async function probe(token, isFinal) {
    if (seen.text !== undefined) textBefore = seen.text;
    seen = {};
    // Fresh settings each probe: the chip's Stop writes mid-window.
    const settings = await OBR.loadSettings();
    if (token !== armToken) return 'stale';
    // The address has moved on, so what is on screen may be the page being left: the re-arm gets its
    // moment (scheduleUrlCheck). None came: only the address changed, and this is the page.
    if (OBR._autoPageKey() !== state.armedKey) {
      do await wait(URL_CHECK_MS + 50); while (moPending && OBR._autoPageKey() !== state.armedKey);
      if (token !== armToken) return 'stale';
    }
    // Step 0 — suppression & state.
    if (OBR._autoSuppressed.has(OBR._autoPageKey())) return 'suppressed';
    if (hostVisible('obr-host') || hostVisible('obr-gallery-host')) return 'overlay-open';
    // Step 1 — the rule.
    const rule = OBR.matchSiteRuleEx(location.href, settings.siteRules);
    if (!rule || rule.auto !== true) return 'no-rule';
    // The confirmation chip is drawn the moment the ladder finishes, so its language is
    // loaded now, while the probes still have time to run (once per page).
    if (justEnabled && OBR.uiLanguageOnce) OBR.uiLanguageOnce(settings);
    // A 0 ("off") threshold falls back to the default: for the TOOLBAR auto-pick 0
    // disables a signal, but here it would make every page pass the content checks.
    const minWords = settings.autoTextMinWords > 0 ? settings.autoTextMinWords : OBR.DEFAULTS.autoTextMinWords;
    const anchor = settings.autoAnchorWords > 0 ? settings.autoAnchorWords : OBR.DEFAULTS.autoAnchorWords;
    const minImgs = settings.autoGalleryMin > 0 ? settings.autoGalleryMin : OBR.DEFAULTS.autoGalleryMin;
    const smart = rule.mode !== 'text' && rule.mode !== 'images';
    const look = () => {
      const { words, maxBlock } = OBR._proseStats({ divs: !smart });
      const pics = countImages(settings.galleryMinSize || 80);
      const byPara = words >= minWords && maxBlock >= anchor;
      // Smart pick only: no paragraph that long, but a long stretch of text.
      const run = smart && !byPara ? OBR._textRun() : null;
      const runMin = Math.max(OBR.RUN_WORDS, minWords); // the icon holds a stretch to its word limit too
      const long = run >= runMin;
      seen = { words, minWords, maxBlock, anchor, smart, run, runMin, pics, minImgs, text: Math.max(words, run >= minWords ? run : 0) };
      return {
        prose: long || words >= minWords,
        article: long || byPara,
        images: pics.large >= minImgs,
      };
    };
    // Reader or Gallery: the user picked the view, so it opens on every page the rule
    // matches, list pages included, and no veto applies. The content checks only time it:
    // a page that renders late opens once its content shows ({ divs: true } also sees a post
    // kept in one <div> split by <br>), and any page on the last probe. Never while a text box
    // has focus, on any probe: the reader would take the keys (what the user types would turn
    // pages, print or change the theme), or cover the editor they are typing in. Earlier probes
    // retry; on the last one it is final.
    if (!smart) {
      if (OBR._typingFocus()) return 'typing';
      const ready = look();
      return isFinal || ready.images || ready.article ? { mode: rule.mode } : 'gate';
    }
    // Smart pick. Step 2 — metadata veto, before the gate on every probe.
    if (metadataVerdict() === 'veto') return 'vetoed';
    // Step 3 — content gate: an article, else a picture page, else nothing. Between the two views
    // it picks as the toolbar icon does (_autoToggle; either of its two limits set to Off counts as the
    // default here), so enough prose means reading mode even where the pictures are what opens the page: image
    // mode is one click away there, with its count on it.
    // Without that prose the icon would count pictures, so the same count decides (`maybe`).
    const ready = look();
    if (ready.article || (ready.prose && ready.images)) return { mode: 'text' };
    if (ready.prose || seen.pics.maybe < minImgs) return 'gate';
    // An article's pictures can be there before its text is: while there is text and it still grows,
    // the pictures wait for the next look.
    if (seen.text && seen.text !== textBefore && !isFinal) return 'gate';
    return seen.pics.maybe === turnedDown ? 'no-pictures' : { mode: 'images' };
  }

  function requestOpen(mode) {
    say(` → ${mode} on ${location.host}${location.pathname}: ${measured()}`);
    try {
      if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'obr-auto-open', mode, pageKey: OBR._autoPageKey() }, (reply) => {
          const err = chrome.runtime.lastError;
          if (err || (reply && !reply.ok)) stopTelling();
          if (err || (reply && !reply.ok)) say(' refused by the extension: ' + (err ? err.message : reply.why || 'no reason given'));
        });
      }
    } catch (e) { say(' could not reach the extension: ' + e.message); }
  }

  function finish(outcome, mode) {
    state.done = true;
    state.outcome = outcome;
    state.mode = mode || '';
    if (outcome !== 'opened') {
      say(`: ${location.host}${location.pathname} stays closed, ${whyClosed(outcome)}. `
        + `Last look (${state.probesDone} of ${DELAYS.length}) ${(performance.now() / 1000).toFixed(1)}s after the page began to load.`);
    }
    const token = armToken;
    tellClosed(outcome, !justEnabled).then(() => { if (outcome !== 'opened' && token === armToken) stopTelling(); });
    if (justEnabled) {
      // The user just enabled auto-open from this page and it did not open (a list page
      // under Smart pick, or a text box in focus at the last probe): confirm the switch
      // flipped instead of silently doing nothing — but never by wrongly opening.
      justEnabled = false;
      state.byEnable = outcome === 'opened'; // still to confirm, if the gallery then stays away
      if (outcome !== 'opened') {
        try { OBR._showAutoChip('enabled', OBR.normalizeHost(location.href)); } catch (e) { /* */ }
      }
    }
  }

  // While there are looks left the page says so, or those seconds read as a broken extension. An open
  // takes the message down, and so does a last look that opens nothing.
  let telling = false;
  async function tellLooking(token, ms) {
    if (telling || OBR._ctxDead()) return;
    telling = true;
    await OBR.uiLanguageOnce();
    if (telling && !state.done && token === armToken && !hostVisible('obr-host') && !hostVisible('obr-gallery-host')) OBR._showAutoChip('checking', ms);
  }
  function stopTelling() {
    telling = false;
    OBR._hideAutoChip('checking');
  }

  // A page left closed for want of an article or pictures says so, or auto-open reads as broken: a grey
  // mark on the toolbar icon each time, and a note on the page the first time on a site (the worker
  // knows which). Nothing where the user knows why (closed here before, a text box in use), and no note
  // on a page that declares itself a list, or beside the confirmation chip.
  let marked = false;
  const markIcon = (note) => OBR.sendSW({ type: 'obr-auto-skipped', pageKey: OBR._autoPageKey(), note });
  async function tellClosed(outcome, mayNote) {
    if (outcome !== 'gate' && outcome !== 'no-pictures' && outcome !== 'vetoed') return;
    if (OBR._ctxDead()) return; // the line above says to refresh; nobody is there to mark the icon
    marked = true;
    const token = armToken;
    const shared = OBR._chipUp() === 'waiting'; // a shared link is about to open this page: no note
    const reply = await markIcon(mayNote && outcome !== 'vetoed' && !shared);
    if (!reply || !reply.ok) return say(': could not mark the toolbar icon, ' + (reply ? reply.why : 'the extension did not answer; refresh the page'));
    if (reply.first) {
      await OBR.uiLanguageOnce();
      if (token !== armToken || hostVisible('obr-host') || hostVisible('obr-gallery-host') || OBR._diagReader?.().opening) return;
      OBR._showAutoChip('skipped');
    }
    say(': grey mark on the toolbar icon' + (reply.first ? ', and a note at the bottom of the page for 5s'
      : shared ? '; no note, a shared link is about to open this page'
      : outcome === 'vetoed' ? '; no note on a page that declares itself a list'
        : mayNote ? '; no note, this site already had one since the browser or the extension started' : ', beside the message that auto-open is on'));
  }
  function unmark() {
    if (!marked) return;
    marked = false;
    OBR._hideAutoChip('skipped');
    OBR.sendSW({ type: 'obr-auto-skipped', off: true });
  }
  // Chrome drops a tab's mark when the tab leaves the page. Back can bring the page from memory, where
  // no look runs again, so the mark is put back.
  window.addEventListener('pageshow', (e) => { if (e.persisted && marked) markIcon(false); });

  const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  // Resolves when the document is (or becomes) visible — §3.2: never change state
  // behind the user's back in a hidden tab.
  const whenVisible = () => new Promise((resolve) => {
    if (!document.hidden) return resolve();
    const onVis = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onVis);
      resolve();
    };
    document.addEventListener('visibilitychange', onVis);
  });

  // `from` is the first look still to take, `last` what stands if none is left.
  async function runSchedule(token, from = 0, last = 'gave-up') {
    for (let i = from; i < DELAYS.length; i++) {
      // Someone typing knows what they are doing here, and nothing will open over it.
      if (last === 'typing') stopTelling(); else if (i) tellLooking(token, DELAYS[DELAYS.length - 1] - DELAYS[i - 1]);
      await wait(DELAYS[i] - (DELAYS[i - 1] || 0));
      if (token !== armToken) return;
      if (document.hidden) stopTelling(); // the looks pause here and its bar would not
      await whenVisible();
      if (token !== armToken) return;
      let res;
      try { res = await probe(token, i === DELAYS.length - 1); } catch (e) { res = 'gate'; seen = { error: e.message }; }
      if (token !== armToken || res === 'stale') return;
      state.probesDone = i + 1;
      if (res && typeof res === 'object') {
        finish('opened', res.mode);
        requestOpen(res.mode);
        return;
      }
      if (res === 'suppressed' || res === 'overlay-open' || res === 'no-rule') return finish(res, '');
      last = res; // 'vetoed' | 'gate' | 'typing' — the page may still change; next probe re-runs the full ladder
    }
    finish(last, '');
  }

  // Image mode took its own look (the count the icon goes by, and whether the pictures load) and
  // stayed away. The page may still be filling in, so the looks that are left go on, and image mode
  // is asked again once there are other pictures to count.
  OBR._sentinelAgain = function () {
    if (state.outcome !== 'opened' || OBR._autoPageKey() !== state.armedKey) return;
    turnedDown = seen.pics.maybe;
    justEnabled = state.byEnable;
    Object.assign(state, { done: false, outcome: '', mode: '', byEnable: false });
    runSchedule(++armToken, state.probesDone, 'no-pictures');
  };

  function arm(opts) {
    if (opts && opts.justEnabled) justEnabled = true;
    if (OBR._justEnabled) { justEnabled = true; OBR._justEnabled = false; } // set ahead of injection by the enable flow
    armToken++;
    unmark(); // an app-style page moved to another address, which Chrome does not count as leaving
    stopTelling();
    state.armCount++;
    state.armedUrl = location.href;      // full href, for debug visibility in the SW console
    state.armedKey = OBR._autoPageKey(); // the re-arm comparison key
    state.probesDone = 0;
    state.done = false;
    state.outcome = '';
    state.mode = '';
    state.byEnable = false;
    seen = {};
    textBefore = turnedDown = -1;
    runSchedule(armToken);
  }
  // The enable flow calls this after injecting the files: on a RE-enable the load-time
  // guard above means this file's IIFE never re-runs, so the explicit re-arm is what
  // restarts probing (and carries the confirmation-chip flag).
  OBR._sentinelArm = arm;

  /* ------------------------------------------------------- SPA URL-change re-arm */
  function onUrlChange() {
    // Compare the key the suppression set uses. It leaves out a hash that is a place on the page (a
    // scroll-spy or in-page anchor rewriting location.hash): that must not re-arm and perpetually
    // reset the settle window; only a real navigation does, a hash that is a path (#/post/7) included.
    if (OBR._autoPageKey() === state.armedKey) return;
    arm();
  }
  // Checked a moment later (scheduleUrlCheck): the site draws the new page from these same events,
  // and a look taken at once would judge the page being left.
  window.addEventListener('popstate', () => scheduleUrlCheck());
  window.addEventListener('hashchange', () => scheduleUrlCheck());
  // A list that loads more as you scroll rewrites its address in place (replaceState, a
  // 'replace' navigation): it is still the page the user closed, so a closed address hands its
  // suppression to the new one at the moment of the rewrite. A click into a topic ('push', also
  // right after Back) and back/forward ('traverse') are judged on their own.
  if (globalThis.navigation) {
    navigation.addEventListener('currententrychange', (e) => {
      if (e.navigationType !== 'replace' || !e.from || !e.from.url) return;
      if (OBR._autoSuppressed.has(OBR._autoPageKey(new URL(e.from.url)))) {
        OBR._autoSuppressed.add(OBR._autoPageKey());
      } else if (state.outcome === 'opened') {
        // A URL-only rewrite can invalidate a dispatched open without any DOM mutation.
        scheduleUrlCheck();
      }
    });
  }
  // A push still waits for the new route to render before probing its content.
  const URL_CHECK_MS = 200;
  let moPending = false;
  function scheduleUrlCheck() {
    if (moPending) return;
    moPending = true;
    setTimeout(() => { moPending = false; onUrlChange(); }, URL_CHECK_MS);
  }
  const mo = new MutationObserver(scheduleUrlCheck);
  try { mo.observe(document.documentElement, { childList: true, subtree: true }); } catch (e) { /* */ }

  arm(); // registered load (document_idle) or enable-time injection: start watching now
})();

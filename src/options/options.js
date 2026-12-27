/* Open Book Reader — options page logic */
(function () {
  const OBR = globalThis.OBR;

  // Localize the static HTML from the shared catalog. This is an extension page, so chrome.i18n
  // is available via OBR.t. Plain text -> [data-i18n] (textContent); strings with inline
  // <b>/<code>/<kbd> -> [data-i18n-html] (innerHTML, our own bundled strings); plus
  // [data-i18n-placeholder] / [data-i18n-title]. When a key doesn't resolve, OBR.t returns the
  // key itself, so the hardcoded English in options.html stays as the fallback. Re-run by
  // relocalize() when the Language setting changes.
  function localize() {
    const T = (k) => { const m = OBR.t(k); return m && m !== k ? m : ''; };
    document.querySelectorAll('[data-i18n]').forEach((el) => { const m = T(el.getAttribute('data-i18n')); if (m) el.textContent = m; });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => { const m = T(el.getAttribute('data-i18n-html')); if (m) el.innerHTML = m; });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { const m = T(el.getAttribute('data-i18n-placeholder')); if (m) el.setAttribute('placeholder', m); });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => { const m = T(el.getAttribute('data-i18n-title')); if (m) el.setAttribute('title', m); });
    const lang = OBR.uiLang();
    if (lang) document.documentElement.lang = lang;
  }
  localize();

  // The Language card: Follow Chrome, named with the language it resolves to, then every shipped
  // locale in its own language. Redrawn with the page, since "Follow Chrome" is in its words.
  const langSel = document.getElementById('uiLanguage');
  function renderLanguageSelect() {
    const value = langSel.value;
    langSel.textContent = '';
    const follow = document.createElement('option');
    follow.value = '';
    follow.textContent = OBR.t('optLanguageFollow', [OBR.uiLocaleName(OBR.resolveUiLocale(''))]);
    langSel.appendChild(follow);
    OBR.UI_LOCALES.forEach(([code, name]) => {
      const o = document.createElement('option');
      o.value = code;
      o.textContent = name;
      o.lang = OBR.uiLocaleTag(code);
      langSel.appendChild(o);
    });
    langSel.value = value;
  }
  renderLanguageSelect();

  try { OBR.bindShareLink(document.getElementById('share-link'), 'options'); } catch (e) { /* never block the page */ } // after localize(): it keeps the label

  const SLIDERS = ['fontSize', 'maxBookWidth', 'gutter', 'lineHeight', 'singlePageBelow', 'galleryColumns', 'galleryOrderedCols', 'autoGalleryMin', 'autoTextMinWords', 'galleryAutoScrollSpeed', 'gallerySlideSeconds'];
  const SELECTS = ['uiLanguage', 'theme', 'pageTurn', 'galleryOtherVideos'];
  const SEGMENTS = ['columns']; // a group of [data-val] buttons, one pressed
  const CHECKBOXES = ['spineShadow', 'verticalText', 'splitLongPictures', 'readSelection', 'markdownExport', 'galleryAutoLoad', 'galleryFitWidth', 'galleryHideAvatars', 'printSourceUrl', 'printBranding', 'colophon', 'colophonLifetime'];
  const savedEl = document.getElementById('saved');
  let saveTimer;

  // Optional ?site=<host> deep-link (the reader/gallery ⚙ pass the current site): scope the
  // site-rules + saved-picks lists to one site, with a "Show all" toggle. '' = show everything.
  let filterSite = (() => {
    try { const s = new URLSearchParams(location.search).get('site'); return s ? OBR.normalizeHost(s) : ''; }
    catch (e) { return ''; }
  })();

  // The shared status toast. `failed` styles it red and holds it longer.
  function flashNote(text, failed) {
    savedEl.textContent = text;
    savedEl.classList.toggle('error', !!failed);
    savedEl.classList.add('show');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => savedEl.classList.remove('show'), failed ? 2600 : 1200);
  }

  // `ok` is saveSettings' success boolean (undefined from legacy callers = assume ok). On a
  // failed write, say so instead of the dishonest "Saved ✓", and hold it a bit longer.
  function flashSaved(ok) {
    const failed = ok === false;
    flashNote(failed ? OBR.t('optSaveFailed') : OBR.t('optSaved'), failed);
  }

  /* ---- Site access (host permissions) --------------------------------------------------
   * Grant state lives in CHROME, not in our settings, so it changes behind this page's back
   * (chrome://extensions, or the list below). Two different SCOPES reach us:
   *   auto-open      -> OBR.originsForRule(match)  e.g. *://site.com/* + *://www.site.com/*
   *   ZIP or EPUB    -> the image origins themselves   (background.js permsFor(msg))
   * Neither is broad by default, but `<all_urls>` is still reachable via the permission popup's
   * explicit "Allow all sites instead", and it COVERS every per-site pattern — once held, a
   * per-rule contains() reports "granted" for EVERY site. That's why this card lists what
   * permissions.getAll() actually returns instead of testing each rule: the broad grant shows
   * up as ONE honest row rather than N false ones. */
  const ALL_URLS = '<all_urls>';

  // Whether a broad all-sites grant is currently held. Refreshed by renderSiteAccess (which
  // already calls getAll), and read SYNCHRONOUSLY by the Auto-open checkbox: permissions.request
  // must run inside the click's user gesture, so it cannot await a contains() round-trip first.
  let broadGrantHeld = false;

  function permsGetAll() {
    return new Promise((res) => {
      try {
        if (!chrome.permissions || !chrome.permissions.getAll) return res({ origins: [] });
        chrome.permissions.getAll((p) => { void chrome.runtime.lastError; res(p || { origins: [] }); });
      } catch (e) { res({ origins: [] }); }
    });
  }

  function permsContains(origins) {
    return new Promise((res) => {
      try {
        if (!chrome.permissions || !chrome.permissions.contains || !origins.length) return res(false);
        chrome.permissions.contains({ origins }, (h) => { void chrome.runtime.lastError; res(!!h); });
      } catch (e) { res(false); }
    });
  }

  // A grant that covers every site. background.js requests the literal '<all_urls>', but don't
  // assume getAll() echoes that exact string back — treat any all-host pattern the same, or the
  // card would label it a per-site grant and offer a Revoke that cannot work.
  function isBroadOrigin(o) {
    return o === ALL_URLS || /^(\*|https?):\/\/\*\/\*$/.test(String(o));
  }

  // The host a per-site origin pattern covers ('' for broad / unexpected shapes), used both as
  // the card's row label and its grouping key. A `*.` wildcard grant is KEPT as `*.example.com`
  // rather than collapsed to the apex: it covers strictly more, and merging it into a bare
  // `example.com` row would understate its reach on a card whose whole job is honest scope.
  function originHost(origin) {
    // Accept a scheme-specific pattern too, not just our own `*://` shape: Chrome's own Site
    // access box lets the user type one, and grants predating the per-origin download flow can
    // carry them. Failing to parse is not cosmetic — an unparsed grant loses its label, is
    // dropped by site scoping (the scoped view would claim no access while access exists), and
    // reads as "not used by any rule".
    const m = /^(?:\*|https?):\/\/([^/]+)\/\*$/.exec(String(origin));
    if (!m) return '';
    const host = m[1].toLowerCase();
    return host.startsWith('*.') ? host : host.replace(/^www\./, '');
  }

  function renderSiteAccess() {
    const wrap = document.getElementById('siteAccess');
    if (!wrap) return;
    permsGetAll().then((p) => {
      let origins = ((p && p.origins) || []).slice();
      broadGrantHeld = origins.some(isBroadOrigin); // read the UNfiltered set — scoping must not hide it
      // Scope to the focused site like the lists above, but ALWAYS keep the broad grant: it's
      // what explains why a scoped site still counts as granted. A `*.host` wildcard grant
      // covers the focused host too, so it belongs in that site's view.
      if (filterSite) origins = origins.filter((o) => isBroadOrigin(o)
        || originHost(o) === filterSite || originHost(o) === '*.' + filterSite);
      // One row per SITE, not per origin: auto-open grants a host as a PAIR
      // (`*://site.com/*` + `*://www.site.com/*`) and getAll reports each half separately, so
      // rendering raw origins would list the same site twice. Group by host — that also makes
      // each row's revoke target the whole pair, which is what actually frees the site.
      const groups = [];
      const byHost = new Map();
      origins.forEach((o) => {
        if (isBroadOrigin(o)) { groups.push({ broad: true, label: '', targets: [o] }); return; }
        const host = originHost(o) || o;
        let g = byHost.get(host);
        if (!g) { g = { broad: false, label: host, targets: [] }; byHost.set(host, g); groups.push(g); }
        g.targets.push(o);
      });
      // Broad grants first — they subsume every row under them, so their explanation reads
      // first. Two-key comparator (not a bare -1/1) so it stays consistent if Chrome ever
      // reports more than one all-host pattern.
      groups.sort((a, b) => (a.broad ? 0 : 1) - (b.broad ? 0 : 1) || a.label.localeCompare(b.label));

      wrap.textContent = '';
      const countEl = document.getElementById('accessCount');
      if (countEl) countEl.textContent = groups.length ? '(' + groups.length + ')' : '';
      if (!groups.length) {
        const empty = document.createElement('div');
        empty.className = 'site-empty';
        empty.textContent = filterSite ? OBR.t('optAccessNoneForSite', [filterSite]) : OBR.t('optAccessNone');
        wrap.appendChild(empty);
        return;
      }

      // Only claim a reason we can actually attribute. A per-site origin normally comes from an
      // auto-open rule — but Chrome lets the user type any site into its OWN Site access box,
      // and those arrive here with no rule behind them. Asserting "Granted for auto-open" for
      // one of those would be a plain lie on the card whose entire job is not misleading people.
      // Saying so also surfaces something useful: a grant nothing is using any more.
      const usedByRules = OBR.autoRuleOrigins(rules);

      groups.forEach((g) => {
        const row = document.createElement('div');
        row.className = 'acc-row';

        const org = document.createElement('span');
        org.className = 'acc-org' + (g.broad ? ' broad' : '');
        org.textContent = g.broad ? OBR.t('optAccessAllSites') : g.label;
        const why = document.createElement('span');
        why.className = 'acc-why';
        // A per-site row under a broad grant is REDUNDANT — the all-sites grant already covers
        // it, so removing this entry alone changes no access. Say so, rather than leaving the
        // user to discover it by clicking Revoke and getting a contradictory result.
        why.textContent = g.broad ? OBR.t('optAccessWhyAll')
          : broadGrantHeld ? OBR.t('optAccessRedundant')
            : OBR.t(g.targets.some((o) => usedByRules.indexOf(o) !== -1)
              ? 'optAccessWhySite' : 'optAccessWhyUnused');
        org.appendChild(why);

        const btn = document.createElement('button');
        btn.className = 'ghost acc-revoke';
        btn.textContent = OBR.t(g.broad ? 'optAccessRemove' : 'optAccessRevoke');
        btn.addEventListener('click', () => {
          btn.disabled = true;
          OBR.revokeOrigins(g.targets).then((gone) => {
            btn.disabled = false;
            // Removing a per-site entry under a broad grant DOES delete the entry (the row goes)
            // but cannot remove access (the broad grant still covers the site). Reporting only
            // "Still granted" while the row disappeared read as a contradiction — say both, and
            // don't colour it as a failure, because the part the user asked for did happen.
            const covered = !gone && !g.broad && broadGrantHeld;
            flashNote(OBR.t(gone ? 'optAccessRevoked'
              : covered ? 'optAccessRemovedStillCovered' : 'optAccessStillGranted'), !gone && !covered);
            renderSiteAccess();
            refreshPausedLines(); // a revoked site may now have paused auto-open rules
          });
        });

        row.append(org, btn);
        wrap.appendChild(row);
      });
    });
  }

  // maxBookWidth uses 0 = "Full" (fill window); the slider's top position represents it.
  function setSliderFromSetting(key, value) {
    const el = document.getElementById(key);
    if (key === 'maxBookWidth' && !value) el.value = el.max; // 0/undefined -> Full
    else el.value = value;
  }

  function settingFromSlider(key, el) {
    if (key === 'maxBookWidth' && el.value === el.max) return 0; // Full -> no cap
    return el.step && el.step.includes('.') ? parseFloat(el.value) : parseInt(el.value, 10);
  }

  function reflectValue(key) {
    const el = document.getElementById(key);
    const valEl = document.getElementById(key + 'Val');
    if (!valEl) return;
    if (key === 'maxBookWidth' && el.value === el.max) valEl.textContent = OBR.t('optValFull');
    else if ((key === 'autoGalleryMin' || key === 'autoTextMinWords') && el.value === '0') valEl.textContent = OBR.t('optValOff');
    else valEl.textContent = el.value;
  }

  function setSegment(key, value) {
    document.querySelectorAll('#' + key + ' [data-val]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.val === String(value)));
    });
  }

  function bind(settings) {
    SEGMENTS.forEach((key) => {
      setSegment(key, settings[key]);
      document.getElementById(key).addEventListener('click', (e) => {
        const b = e.target.closest('[data-val]');
        if (!b) return;
        const v = parseInt(b.dataset.val, 10);
        setSegment(key, v);
        OBR.saveSettings({ [key]: v }).then(flashSaved);
      });
    });
    SLIDERS.forEach((key) => {
      const el = document.getElementById(key);
      setSliderFromSetting(key, settings[key]);
      reflectValue(key);
      el.addEventListener('input', () => reflectValue(key));
      el.addEventListener('change', () => {
        OBR.saveSettings({ [key]: settingFromSlider(key, el) }).then(flashSaved);
      });
    });
    SELECTS.forEach((key) => {
      const el = document.getElementById(key);
      el.value = settings[key];
      el.addEventListener('change', () => OBR.saveSettings({ [key]: el.value }).then(flashSaved));
    });
    CHECKBOXES.forEach((key) => {
      const el = document.getElementById(key);
      el.checked = !!settings[key];
      el.addEventListener('change', () => OBR.saveSettings({ [key]: el.checked }).then(flashSaved));
    });
    syncVerticalRow();
    bindFonts(settings);
    setSiteFonts(settings);
  }

  // Vertical text needs column-wrap (Chrome 145+). Without it the reader stays horizontal, so the
  // row is disabled and unticked; its hint already ends by saying what it needs.
  function syncVerticalRow() {
    if (OBR.verticalSupported()) return;
    const box = document.getElementById('verticalText');
    box.checked = false;
    box.disabled = true;
  }

  /* ------------------------------------------------ reading font: Your fonts */
  // Your fonts (settings.fontList) is exactly what the reader's Aa menu offers, and the
  // Reading font dropdown offers the same entries. List edits are read-modify-writes
  // (OBR.updateSettings), so a font picked in a reader meanwhile is never overwritten by this
  // page's older copy. A typed value is added only once CSS takes it (OBR.fontEntry). Adding
  // never changes the reading font: the dropdown and Aa pick, the list only offers. The
  // installed-fonts list needs Chrome's local-fonts permission, asked only from the button's
  // click; refused, dismissed or unsupported, typing a name is the whole feature.
  const fontSel = document.getElementById('fontFamily');
  const fontChips = document.getElementById('fontChips');
  const fontAddBack = document.getElementById('fontAddBack');
  const fontInput = document.getElementById('fontInput');
  const fontAddBtn = document.getElementById('fontAddBtn');
  const fontInputError = document.getElementById('fontInputError');
  const fontFullNote = document.getElementById('fontFullNote');
  const fontListBtn = document.getElementById('fontListBtn');
  const fontListNote = document.getElementById('fontListNote');
  const fontList = document.getElementById('fontList');
  const fontPreview = document.getElementById('fontPreview');
  let fonts = { list: [], current: 'serif' }; // mirror of fontList + fontFamily
  let installedFonts = null; // family names, once Chrome has handed them over

  // A family name as a font-family value: bare when CSS takes it bare, else quoted.
  const familyValue = (f) => OBR.cssFontFamily(f) || '"' + f.replace(/["\\]/g, '\\$&') + '"';
  const sameFont = (a, b) => OBR.fontKey(a) === OBR.fontKey(b);
  const inList = (entry) => fonts.list.some((e) => sameFont(e, entry));
  const isFull = () => fonts.list.length >= OBR.FONT_LIST_MAX;

  function setFonts(s) {
    const next = { list: OBR.fontListOf(s), current: OBR.fontEntry(s.fontFamily) || 'serif' };
    if (JSON.stringify(next) === JSON.stringify(fonts)) return;
    fonts = next;
    renderFonts();
  }

  function renderFonts() {
    // The dropdown also carries the font in effect when it is no longer listed, so it never
    // claims a font other than the one the reader uses.
    const choices = fonts.list.slice();
    if (!inList(fonts.current)) choices.push(fonts.current);
    fontSel.textContent = '';
    choices.forEach((e) => {
      const o = document.createElement('option');
      o.value = e;
      o.textContent = OBR.fontLabel(e);
      if (sameFont(e, fonts.current)) o.selected = true;
      fontSel.appendChild(o);
    });

    fontChips.textContent = '';
    fonts.list.forEach((e) => {
      const chip = document.createElement('span');
      chip.className = 'font-chip';
      const name = document.createElement('span');
      name.textContent = OBR.fontLabel(e);
      name.style.fontFamily = OBR.fontStackFor(e);
      if (OBR.FONT_TOKENS.indexOf(e) < 0) chip.title = e;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '✕';
      remove.title = OBR.t('optFontRemove', [OBR.fontLabel(e)]);
      remove.setAttribute('aria-label', remove.title);
      remove.addEventListener('click', () => removeFont(e));
      chip.append(name, remove);
      fontChips.appendChild(chip);
    });

    fontAddBack.querySelectorAll('button').forEach((b) => b.remove());
    const missing = OBR.FONT_TOKENS.filter((t) => !inList(t));
    missing.forEach((t) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '+ ' + OBR.fontLabel(t);
      b.disabled = isFull();
      b.addEventListener('click', () => addFont(t));
      fontAddBack.appendChild(b);
    });
    fontAddBack.hidden = !missing.length;
    fontAddBtn.disabled = isFull();
    fontFullNote.hidden = !isFull();
    fontFullNote.textContent = OBR.t('optFontsFull', [String(OBR.FONT_LIST_MAX)]);
    syncFontInput();
  }

  // The preview draws the typed font while CSS takes it, else the reading font, with the
  // reader's own fallback, so a name matching no installed font shows as that fallback.
  function syncFontInput() {
    const typed = fontInput.value.trim();
    const value = OBR.fontEntry(typed);
    fontInputError.hidden = !typed || !!value;
    fontPreview.style.fontFamily = OBR.fontStackFor(value || fonts.current);
    if (installedFonts) renderFontList();
  }

  // One edit to Your fonts over the stored settings. `change(list, current)` returns the new
  // { list, current }, or null for no change.
  function editFonts(change) {
    let next = null;
    OBR.updateSettings((raw) => {
      const s = Object.assign({}, OBR.DEFAULTS, raw);
      const current = OBR.fontEntry(s.fontFamily) || 'serif';
      next = change(OBR.fontListOf(s), current);
      if (!next) return false;
      raw.fontList = next.list;
      if (next.current !== current) raw.fontFamily = next.current;
    }).then((ok) => {
      if (!next) return;
      if (ok) { fonts = next; renderFonts(); }
      flashSaved(ok);
    });
  }

  function addFont(value) {
    const e = OBR.fontEntry(value);
    if (!e) return syncFontInput(); // the error line says why
    editFonts((list, current) => {
      if (list.length >= OBR.FONT_LIST_MAX || list.some((x) => sameFont(x, e))) return null;
      return { list: list.concat(e), current };
    });
  }

  // Removing the font in effect moves the reader to the first one left. With none left, no
  // font of your own means the page keeps its own: This site's font.
  function removeFont(entry) {
    editFonts((list, current) => {
      const rest = list.filter((x) => !sameFont(x, entry));
      if (rest.length === list.length) return null;
      return { list: rest, current: sameFont(current, entry) ? rest[0] || 'site' : current };
    });
  }

  function addTyped() {
    const value = OBR.fontEntry(fontInput.value);
    if (!value) return syncFontInput();
    addFont(value);
    fontInput.value = '';
    syncFontInput();
  }

  // Shows the button while access can still be asked for, and the list at once when it was
  // granted before. The button's click is what asks.
  function checkFontAccess() {
    if (typeof window.queryLocalFonts !== 'function') return; // typing alone
    const state = navigator.permissions && navigator.permissions.query
      ? navigator.permissions.query({ name: 'local-fonts' }).then((p) => p.state, () => 'prompt')
      : Promise.resolve('prompt');
    state.then((st) => {
      if (st === 'granted') return loadInstalledFonts();
      fontListBtn.hidden = st === 'denied';
      fontListNote.hidden = st !== 'denied';
    });
  }

  function loadInstalledFonts() {
    return window.queryLocalFonts().then((faces) => {
      const names = [...new Set(faces.map((f) => f.family))]
        .filter((f) => f && f[0] !== '.') // macOS's hidden system faces (.SF NS …)
        .sort((a, b) => a.localeCompare(b));
      if (!names.length) throw new Error('no fonts');
      installedFonts = names;
      fontListBtn.hidden = true;
      fontListNote.hidden = true;
      fontList.hidden = false;
      renderFontList();
    }).catch(() => {
      fontListNote.hidden = false; // refused or dismissed: keep typing
      return navigator.permissions.query({ name: 'local-fonts' })
        .then((p) => { fontListBtn.hidden = p.state === 'denied'; }, () => {});
    });
  }

  // Filtered by what is typed. A click stars or unstars a font (adds it to Your fonts or
  // takes it off). The buttons are rebuilt only when the shown names change: a click on one
  // first blurs the box, whose change event lands here, and a rebuild then would swallow it.
  let shownKey = null;
  function renderFontList() {
    const typed = fontInput.value.trim().toLowerCase();
    const shown = typed ? installedFonts.filter((f) => f.toLowerCase().includes(typed)) : installedFonts;
    const key = shown.join('\n');
    if (key !== shownKey) {
      shownKey = key;
      fontList.textContent = '';
      shown.forEach((f) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'option');
        b.dataset.family = f;
        b.textContent = f;
        b.style.fontFamily = familyValue(f) + ', ' + OBR.FONT_STACKS.serif;
        b.addEventListener('click', () => {
          const v = familyValue(f);
          if (inList(v)) removeFont(v); else addFont(v);
        });
        fontList.appendChild(b);
      });
    }
    fontList.querySelectorAll('button').forEach((b) => {
      const on = inList(familyValue(b.dataset.family));
      b.setAttribute('aria-selected', String(on));
      b.disabled = !on && isFull();
    });
  }

  function bindFonts(settings) {
    fontSel.addEventListener('change', () => {
      fonts = { list: fonts.list, current: fontSel.value };
      syncFontInput();
      OBR.saveSettings({ fontFamily: fontSel.value }).then(flashSaved);
    });
    fontInput.addEventListener('input', syncFontInput);
    fontInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTyped(); });
    fontAddBtn.addEventListener('click', addTyped);
    fontListBtn.addEventListener('click', loadInstalledFonts);
    setFonts(settings);
    checkFontAccess();
  }

  // The reader's Aa "More fonts…" lands here: open the Reader card if it was left collapsed
  // and bring the font setting into view.
  function focusFontSetting() {
    const row = document.getElementById('fontRow');
    const card = row.closest('details');
    if (card) card.open = true;
    requestAnimationFrame(() => row.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  /* ------------------------------------------------ site fonts */
  // Sites with a reading font of their own (settings.siteFonts), set from the reader's Aa
  // "Only on this site". Listed with the per-site data; removing one reads that site in the
  // usual font again.
  let siteFontsMap = {};
  function setSiteFonts(s) {
    const next = s.siteFonts && typeof s.siteFonts === 'object' ? s.siteFonts : {};
    if (JSON.stringify(next) === JSON.stringify(siteFontsMap)) return;
    siteFontsMap = next;
    renderSiteFonts();
  }

  function renderSiteFonts() {
    renderFocus(); // the focus list and the per-site count include these hosts
    const wrap = document.getElementById('siteFonts');
    wrap.textContent = '';
    let hosts = Object.keys(siteFontsMap).filter((h) => OBR.fontEntry(siteFontsMap[h])).sort();
    if (filterSite) hosts = hosts.filter((h) => h === filterSite);
    document.getElementById('siteFontsCount').textContent = hosts.length ? '(' + hosts.length + ')' : '';
    if (!hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'site-empty';
      empty.textContent = filterSite ? OBR.t('optNoSiteFontsForSite', [filterSite]) : OBR.t('optNoSiteFonts');
      wrap.appendChild(empty);
      return;
    }
    hosts.forEach((host) => {
      const entry = OBR.fontEntry(siteFontsMap[host]);
      const row = document.createElement('div');
      row.className = 'pick-row';
      const head = document.createElement('div');
      head.className = 'pick-head';
      const h = document.createElement('span');
      h.className = 'pick-host'; h.textContent = host;
      const font = document.createElement('span');
      font.textContent = OBR.fontLabel(entry);
      font.style.fontFamily = OBR.fontStackFor(entry);
      const remove = document.createElement('button');
      remove.className = 'ghost site-remove'; remove.textContent = '✕';
      remove.title = OBR.t('optRemoveSiteFont');
      remove.setAttribute('aria-label', host + ': ' + remove.title);
      remove.addEventListener('click', () => {
        OBR.saveSiteFont(host, '').then((ok) => {
          if (ok) { siteFontsMap = OBR.withSiteFont(siteFontsMap, host, ''); renderSiteFonts(); }
          flashSaved(ok);
        });
      });
      head.append(h, font, remove);
      row.appendChild(head);
      wrap.appendChild(row);
    });
  }

  /* ------------------------------------------------ per-site rules */
  // Local mirror of settings.siteRules; always read-modify-WRITE a fresh clone (settings.js
  // shallow-merges, so a new array replaces the saved rules wholesale).
  let rules = [];
  const cloneRules = () => JSON.parse(JSON.stringify(rules || []));

  // Every rule edit on this page saves here, and so hands back the site access the edit leaves
  // unused (OBR.releaseRuleChange) — only AFTER the write is known to have landed. A release
  // running beside a failed write would report a green toast over "Save failed", with the rule
  // still auto in storage and its permission gone. `then` receives the save's success boolean.
  function persistRules(next, then) {
    const before = rules;
    rules = next;
    OBR.saveSettings({ siteRules: next }).then((ok) => {
      flashSaved(ok);
      const saved = ok !== false;
      if (then) then(saved);
      if (saved) OBR.releaseRuleChange(before, next).then(reportRelease);
    });
  }

  function modeSelect(value) {
    const sel = document.createElement('select');
    sel.className = 'site-mode';
    [['auto', OBR.t('optModeAuto')], ['images', OBR.t('optModeGallery')], ['text', OBR.t('optModeReader')]].forEach(([v, label]) => {
      const o = document.createElement('option');
      o.value = v; o.textContent = label; sel.appendChild(o);
    });
    sel.value = value || 'auto';
    return sel;
  }

  // Ask for the per-site origin permission an auto-open rule needs. This page is an
  // extension page and the change event runs in a click's gesture context, so
  // permissions.request can prompt directly — no popup relay needed here.
  function requestOrigins(origins, cb) {
    try {
      if (chrome.permissions && chrome.permissions.request) {
        chrome.permissions.request({ origins }, (granted) => { void chrome.runtime.lastError; cb(!!granted); });
        return;
      }
    } catch (e) { /* fall through */ }
    cb(false);
  }

  // The per-row Auto-open checkbox. Checking asks for the site permission first (a
  // denied prompt reverts the box); unchecking clears the flag, and persistRules hands the site
  // permission back. A ZIP or an EPUB asks for `*://host/*` per image host, the same string as
  // half of this pair, and `remove` is pattern-exact, so the release also takes back such a
  // grant for images on this host. The revoke is VERIFIED before it's reported: under a broad
  // <all_urls> grant the per-site removal is a no-op, and claiming "removed" then would lie.
  // Rules whose host part can't form a Chrome match pattern (a mid-host `*`) can't auto-open:
  // disabled box + a title explaining why.
  function autoCheckbox(rule, onCommit) {
    const label = document.createElement('label');
    label.className = 'site-auto';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = rule.auto === true;
    const text = document.createElement('span');
    text.textContent = OBR.t('optAutoCol');
    const origins = OBR.originsForRule(rule.match);
    if (!origins.length) {
      cb.disabled = true;
      label.title = OBR.t('optAutoNoPattern');
    } else {
      label.title = OBR.t('optAutoHint');
      cb.addEventListener('change', () => {
        // Persist the flag, then let the caller refresh the row's plain-English gloss.
        // `after` receives the save's success boolean (see persistRules).
        const commit = (on, after) => persistRules(
          OBR.setRuleAuto(cloneRules(), rule.match, on),
          (saved) => { if (onCommit) onCommit(on); if (after) after(saved); }
        );
        if (!cb.checked) { commit(false); return; } // persistRules releases once the write lands
        // Don't ask for access we already have. A broad all-sites grant (from a picture prompt)
        // already covers this site, and requesting anyway makes Chrome record a REDUNDANT
        // per-site entry that then shows up as its own Site access row beside "All sites" —
        // which is exactly what it looked like before this check.
        if (broadGrantHeld) { commit(true); return; }
        requestOrigins(origins, (granted) => {
          if (!granted) { cb.checked = false; return; }
          commit(true);
          renderSiteAccess();
        });
      });
    }
    label.append(cb, text);
    return label;
  }

  // A plain-language gloss of what a rule does, derived from its pattern scope +
  // mode + auto flag — nothing stored, so it always matches the live rule. Keeps
  // each row self-describing instead of an opaque "site + on/off".
  function ruleSummary(rule) {
    const pat = String(rule.match || '');
    const slash = pat.indexOf('/');
    const host = slash === -1 ? pat : pat.slice(0, slash);
    const path = slash === -1 ? '' : pat.slice(slash); // keeps the leading '/'
    const isSub = /^\*\./.test(host); // subdomain-wildcard rule (also matches the apex)
    const hasPath = path && path !== '/' && path !== '/*';
    let scope;
    if (hasPath) scope = OBR.t(isSub ? 'optRuleScopeSubsPath' : 'optRuleScopePath', [path]);
    else if (isSub) scope = OBR.t('optRuleScopeSubs');
    else scope = OBR.t('optRuleScopeSite');
    const specificMode = rule.mode === 'text' || rule.mode === 'images';
    const modeName = OBR.t(rule.mode === 'text' ? 'optModeReader'
      : rule.mode === 'images' ? 'optModeGallery' : 'optModeAuto');
    let act;
    if (rule.auto === true) act = specificMode ? OBR.t('optRuleActAutoMode', [modeName]) : OBR.t('optRuleActAutoSmart');
    else act = specificMode ? OBR.t('optRuleActManualMode', [modeName]) : OBR.t('optRuleActManualSmart');
    return scope + ' · ' + act;
  }

  // Deleting a rule releases its site permission too (persistRules), on the same terms as
  // unchecking Auto-open: otherwise the grant outlives the only thing that asked for it.
  function removeRule(i) {
    const next = cloneRules();
    next.splice(i, 1);
    persistRules(next, renderSites);
  }

  // Report a release + refresh the card. `null` = we deliberately kept the grant for a sibling
  // rule, which is not a failure and gets no toast at all.
  function reportRelease(gone) {
    if (gone !== null) flashNote(OBR.t(gone ? 'optAccessRevoked' : 'optAccessStillGranted'), !gone);
    renderSiteAccess();
  }

  // Add the "auto-open is on but has no site permission" line to a rule row, with an inline
  // re-grant. It's a SIBLING of the gloss, not a rewrite of it: the gloss says what the rule
  // does and stays true either way, while this line says whether it can currently run. The
  // click runs in a real user gesture, so it goes straight to the same requestOrigins path
  // the checkbox uses.
  function markPaused(row, origins) {
    // Guards a double-probe of the SAME row (render + a permission event landing together).
    // It does NOT catch a full re-render — that builds brand-new row nodes, so a probe still
    // in flight resolves onto a detached row and its warning is simply dropped. That's benign:
    // the new render fires its own probe. Don't "fix" it by holding a stale row reference.
    if (row.querySelector('.site-warn')) return;
    const warn = document.createElement('div');
    warn.className = 'site-warn';
    warn.textContent = OBR.t('optAutoPaused') + ' ';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = OBR.t('optAutoRegrant');
    btn.addEventListener('click', () => {
      requestOrigins(origins, (granted) => {
        if (!granted) return;
        warn.remove();
        renderSiteAccess();
      });
    });
    warn.appendChild(btn);
    row.appendChild(warn);
  }

  // Re-probe every rendered auto rule and add/remove its paused line IN PLACE. Used when
  // permissions change under an open page: a full renderSites() rebuilds every row from
  // storage, which would wipe an in-progress pattern edit and close an open <select> — and
  // permissions.onAdded fires for unrelated activity in other tabs (the gallery asking for
  // `downloads`), so that would be data loss triggered by something the user isn't even
  // looking at. Rows carry their rule's `match` in a data attribute to survive this lookup.
  function refreshPausedLines() {
    const wrap = document.getElementById('sites');
    if (!wrap) return;
    Array.from(wrap.querySelectorAll('.site-row')).forEach((row) => {
      const rule = (rules || []).find((r) => r && String(r.match || '') === (row.dataset.ruleMatch || ''));
      const drop = () => { const w = row.querySelector('.site-warn'); if (w) w.remove(); };
      if (!rule || rule.auto !== true) return drop();
      const origins = OBR.originsForRule(rule.match);
      if (!origins.length) return drop();
      permsContains(origins).then((has) => {
        if (has) drop();
        else markPaused(row, origins); // no-ops when the line is already there
      });
    });
  }

  function renderSites() {
    const wrap = document.getElementById('sites');
    wrap.textContent = '';
    // Keep each rule's ORIGINAL index (removeRule / mode-change splice by index) when the
    // site filter hides the rest. A rule matches the filtered site if its glob would apply.
    let list = rules.map((rule, i) => ({ rule, i }));
    if (filterSite) list = list.filter(({ rule }) =>
      // Show a rule if its glob matches the site host (whole-site / subdomain rules) OR its
      // pattern's host-part equals the site (so PATH-scoped rules like `host/blog/*` show too —
      // filterSite is always a bare host, which `host/blog/*` wouldn't otherwise match).
      OBR.matchSiteRule('http://' + filterSite + '/', [rule])
      || OBR.normalizeHost(String(rule.match).split('/')[0]) === filterSite);
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'site-empty';
      empty.textContent = filterSite ? OBR.t('optNoRuleForSite', [filterSite]) : OBR.t('optNoRules');
      wrap.appendChild(empty);
      renderFocus();
      return;
    }
    list.forEach(({ rule, i }) => {
      const row = document.createElement('div');
      row.className = 'site-row';
      row.dataset.ruleMatch = String(rule.match || ''); // lets refreshPausedLines find its rule

      // The muted gloss under the row; updated in place when mode / auto change
      // (no full re-render, so an open <select> keeps focus).
      const sub = document.createElement('div');
      sub.className = 'site-sub';
      sub.textContent = ruleSummary(rule);

      // Auto-open needs a site permission that lives outside our settings and can be revoked
      // without us (chrome://extensions, the Site access card). Checking it is async, so patch
      // the row when it resolves rather than blocking this synchronous render — same shape as
      // patCommit's check. The stored `auto` flag is deliberately KEPT (background.js re-arms
      // the sentinel if the permission comes back), so the box stays checked and only the
      // gloss tells the truth: on, but paused.
      if (rule.auto === true) {
        const gOrigins = OBR.originsForRule(rule.match);
        if (gOrigins.length) permsContains(gOrigins).then((has) => { if (!has) markPaused(row, gOrigins); });
      }

      // Editable URL pattern — mirrors the saved-pick selector editor (live ✓/✗, ↶ revert,
      // Esc to cancel). Committing renames the rule's `match`, so you can refine a whole-site
      // rule into a path one (e.g. host -> host/blog/*) without delete + re-add.
      const original = String(rule.match || '');
      const pat = document.createElement('input');
      pat.type = 'text'; pat.className = 'site-pat-input'; pat.spellcheck = false;
      pat.value = original;
      pat.setAttribute('aria-label', OBR.t('optRulePatternAria'));
      const mark = document.createElement('span');
      mark.className = 'pick-valid';
      const revert = document.createElement('button');
      revert.className = 'ghost pick-revert'; revert.textContent = '↶'; revert.title = OBR.t('optRevertTitle');

      // A pattern is invalid if it can't normalize OR it duplicates ANOTHER rule's `match`
      // (editing A to equal B would shadow-collide — matchSiteRuleEx keeps only the first —
      // and leave two identical, independently-editable rows). addRule dedups too.
      const patCollides = (norm) => rules.some((r, j) => j !== i && String(r.match || '') === norm);
      const patValidity = () => {
        const v = pat.value.trim();
        const norm = v ? OBR.normalizePattern(v) : '';
        const ok = !!norm && !patCollides(norm);
        mark.textContent = v ? (ok ? '✓' : '✗') : '';
        mark.className = 'pick-valid ' + (v ? (ok ? 'ok' : 'bad') : '');
        pat.classList.toggle('invalid', !!v && !ok);
        return ok;
      };
      const patRefresh = () => { patValidity(); revert.style.display = pat.value.trim() === original ? 'none' : ''; };
      const patCommit = () => {
        const norm = OBR.normalizePattern(pat.value);
        if (!norm || norm === original) { pat.value = norm || original; patRefresh(); return; } // empty/broken/unchanged
        if (patCollides(norm)) { patRefresh(); return; } // duplicate of another rule — keep ✗ shown, don't persist
        const next = cloneRules();
        next[i] = Object.assign({}, next[i], { match: norm });
        const finish = () => persistRules(next, renderSites); // structural change -> full re-render
        // Origins are HOST-scoped, so a path-only edit keeps the same grant. Only a HOST
        // change (or an un-grantable pattern) can leave an auto rule ungranted — turn auto
        // OFF then, so re-checking the box runs the tested permission prompt in a click gesture.
        if (next[i].auto === true) {
          const origins = OBR.originsForRule(norm);
          if (!origins.length) { delete next[i].auto; return finish(); }
          if (chrome.permissions && chrome.permissions.contains) {
            return chrome.permissions.contains({ origins }, (has) => {
              void chrome.runtime.lastError;
              if (!has) delete next[i].auto;
              finish();
            });
          }
        }
        finish();
      };
      pat.addEventListener('input', patRefresh);
      pat.addEventListener('change', patCommit); // blur / Enter when the value changed
      pat.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); pat.blur(); }           // commit
        else if (e.key === 'Escape') { e.preventDefault(); pat.value = original; patRefresh(); } // cancel
      });
      revert.addEventListener('click', () => { pat.value = original; patRefresh(); pat.focus(); });
      patRefresh();

      const mode = modeSelect(rule.mode);
      mode.addEventListener('change', () => {
        const next = cloneRules();
        next[i] = Object.assign({}, next[i], { mode: mode.value });
        persistRules(next);
        sub.textContent = ruleSummary(next[i]);
      });

      // persistRules sets rules = next before this runs, so rules[i] carries the latest MODE
      // (from an in-place mode change this row) as well as the new auto flag — read it rather
      // than rebuild from the stale render-time `rule`, which would repaint an old mode.
      const auto = autoCheckbox(rule, () => {
        sub.textContent = ruleSummary(rules[i]);
      });

      const remove = document.createElement('button');
      remove.className = 'ghost site-remove'; remove.textContent = '✕'; remove.title = OBR.t('optRemove');
      remove.addEventListener('click', () => removeRule(i));

      const top = document.createElement('div');
      top.className = 'site-top';
      top.append(pat, mark, revert, mode, auto, remove);

      row.append(top, sub);
      wrap.appendChild(row);
    });
    renderFocus();
  }

  function addRule() {
    const input = document.getElementById('siteHost');
    const match = OBR.normalizePattern(input.value);
    if (!match) return;
    const modeVal = document.getElementById('siteMode').value;
    const autoCb = document.getElementById('siteAuto');
    const finish = (auto) => {
      const next = cloneRules();
      const existing = next.find((r) => r.match === match); // update in place if same pattern
      if (existing) { existing.mode = modeVal; if (auto) existing.auto = true; }
      else { const r = { match, mode: modeVal }; if (auto) r.auto = true; next.push(r); }
      persistRules(next, renderSites);
      input.value = '';
      if (autoCb) autoCb.checked = false;
    };
    if (autoCb && autoCb.checked) {
      // Auto-open needs the site permission; a denied prompt (or an un-grantable
      // pattern) still adds the rule, just without the auto flag — the row's checkbox
      // shows the state and can retry.
      const origins = OBR.originsForRule(match);
      if (!origins.length) return finish(false);
      return requestOrigins(origins, (granted) => finish(granted));
    }
    finish(false);
  }

  document.getElementById('siteAddBtn').addEventListener('click', addRule);
  document.getElementById('siteHost').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addRule(); }
  });

  /* ------------------------------------------------ saved content picks */
  // The per-site "read THIS block" overrides (the ⌖ Pick result), stored separately
  // from settings under chrome.storage.sync's obr_picks. View + remove only here;
  // they're created in the reader.
  let picks = {}; // { host: { sel, t } }

  function renderPicks() {
    renderFocus(); // keep the "focus on a site" list in sync with pick hosts
    const wrap = document.getElementById('picks');
    wrap.textContent = '';
    let hosts = Object.keys(picks).sort();
    if (filterSite) hosts = hosts.filter((h) => h === filterSite); // picks are keyed by exact host
    const countEl = document.getElementById('picksCount');
    if (countEl) countEl.textContent = hosts.length ? '(' + hosts.length + ')' : '';
    if (!hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'site-empty';
      empty.textContent = filterSite
        ? OBR.t('optNoPickForSite', [filterSite])
        : OBR.t('optNoPicks');
      wrap.appendChild(empty);
      return;
    }
    hosts.forEach((host) => {
      const row = document.createElement('div');
      row.className = 'pick-row';

      // Head line: host + remove.
      const head = document.createElement('div');
      head.className = 'pick-head';
      const h = document.createElement('span');
      h.className = 'pick-host'; h.textContent = host;
      const remove = document.createElement('button');
      remove.className = 'ghost site-remove'; remove.textContent = '✕'; remove.title = OBR.t('optRemovePick');
      remove.addEventListener('click', () => {
        OBR.clearPick(host).then(() => { delete picks[host]; renderPicks(); flashSaved(); });
      });
      head.append(h, remove);

      // Edit line: an editable CSS selector + live ✓/✗ validity + a revert button.
      // `original` is the value when this page opened — the ↶ revert target, captured
      // once so it survives the in-place auto-saves below.
      const original = (picks[host] && picks[host].sel) || '';
      const editLine = document.createElement('div');
      editLine.className = 'pick-edit';
      const input = document.createElement('input');
      input.type = 'text'; input.className = 'pick-sel-input'; input.spellcheck = false;
      input.value = original;
      input.setAttribute('aria-label', OBR.t('optSelectorAria', [host]));
      input.placeholder = OBR.t('optSelectorPlaceholder');
      const mark = document.createElement('span');
      mark.className = 'pick-valid';
      const revert = document.createElement('button');
      revert.className = 'ghost pick-revert'; revert.textContent = '↶';
      revert.title = OBR.t('optRevertTitle');

      // Syntax-only check (this page isn't the target site, so we can't match-test):
      // a selector is "valid" if document.querySelector doesn't throw on it.
      const validity = () => {
        const v = input.value.trim();
        let ok = false;
        if (v) { try { document.querySelector(v); ok = true; } catch (e) { ok = false; } }
        mark.textContent = v ? (ok ? '✓' : '✗') : '';
        mark.className = 'pick-valid ' + (v ? (ok ? 'ok' : 'bad') : '');
        input.classList.toggle('invalid', !!v && !ok);
        return ok;
      };
      // Show ↶ only when the field differs from the load-time value (something to undo).
      const refresh = () => { validity(); revert.style.display = input.value.trim() === original ? 'none' : ''; };
      const save = (v) => { picks[host].sel = v; OBR.savePick(host, v).then((ok) => { if (ok !== false) flashSaved(); }); };
      const commit = () => {
        const v = input.value.trim();
        if (v && validity() && v !== (picks[host].sel || '')) save(v); // skip empty / broken / unchanged
        refresh();
      };
      input.addEventListener('input', refresh);
      input.addEventListener('change', commit); // fires on blur / Enter when the value changed
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); input.blur(); }           // commit
        else if (e.key === 'Escape') {                                          // cancel the in-progress edit
          e.preventDefault();
          input.value = (picks[host] && picks[host].sel) || ''; // back to last SAVED value
          refresh();
        }
      });
      revert.addEventListener('click', () => {
        input.value = original;
        if (original !== (picks[host].sel || '')) save(original); // re-persist the original
        refresh();
        input.focus();
      });
      refresh();

      editLine.append(input, mark, revert);
      row.append(head, editLine);
      wrap.appendChild(row);
    });
  }

  /* ------------------------------------------------ removed from articles */
  // The per-site rules of the reader's ⊘ Remove (settings.js, "pieces removed from articles"),
  // one per line. Made in the reader; edited and deleted here.
  let removedMap = {}; // { host: [rule,...] }
  let removedSaving = 0; // saves of this page still under way

  const shownRemoved = () => Object.keys(removedMap).sort().filter((h) => !filterSite || h === filterSite);
  function countRemoved() {
    const total = shownRemoved().reduce((n, h) => n + removedMap[h].length, 0);
    document.getElementById('removedCount').textContent = total ? '(' + total + ')' : '';
  }
  function renderRemoved() {
    renderFocus();
    const wrap = document.getElementById('removed');
    wrap.textContent = '';
    const hosts = shownRemoved();
    countRemoved();
    if (!hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'site-empty';
      empty.textContent = filterSite ? OBR.t('optNoRemovedForSite', [filterSite]) : OBR.t('optNoRemoved');
      wrap.appendChild(empty);
      return;
    }
    hosts.forEach((host) => {
      const row = document.createElement('div');
      row.className = 'pick-row';
      const head = document.createElement('div');
      head.className = 'pick-head';
      const h = document.createElement('span');
      h.className = 'pick-host'; h.textContent = host;
      const remove = document.createElement('button');
      remove.className = 'ghost site-remove'; remove.textContent = '✕'; remove.title = OBR.t('optRemoveRemoved');
      const line = document.createElement('div');
      line.className = 'pick-edit';
      const area = document.createElement('textarea');
      area.className = 'pick-sel-input'; area.spellcheck = false;
      area.value = removedMap[host].join('\n');
      area.rows = Math.min(8, removedMap[host].length + 1);
      area.setAttribute('aria-label', OBR.t('optRemovedAria', [host]));
      const mark = document.createElement('span');
      mark.className = 'pick-valid';
      const rulesIn = () => area.value.split('\n').map((r) => r.trim()).filter(Boolean);
      // Syntax only, as for a saved pick: this page is not the site. And what the store would drop.
      const check = () => {
        const bad = rulesIn().length > OBR.REMOVED_PER_HOST_MAX || rulesIn().some((r) => {
          if (r.length > OBR.REMOVED_RULE_MAX_LEN) return true;
          if (!r.startsWith('css:')) return false;
          try { document.querySelector(OBR.boxRule(r).sel); return false; } catch (e) { return true; }
        });
        area.classList.toggle('invalid', bad);
        mark.textContent = bad ? '✗' : '✓';
        mark.className = 'pick-valid ' + (bad ? 'bad' : 'ok');
        return !bad;
      };
      // Only this row changes: the caret may be in another site's list by now.
      const save = async (rules) => {
        removedSaving++;
        const ok = await OBR.saveRemoved(host, rules);
        if (ok) {
          removedMap = await OBR.loadRemovedMap();
          countRemoved();
          if (!removedMap[host]) row.remove();
          else if (document.activeElement !== area) area.value = removedMap[host].join('\n');
          if (!wrap.firstChild) renderRemoved(); // says that there are none
        }
        removedSaving--;
        flashSaved(ok); // on a failure the list keeps what is still stored
      };
      area.addEventListener('input', check);
      area.addEventListener('change', () => { if (check()) save(rulesIn()); });
      remove.addEventListener('click', () => save([]));
      check();
      head.append(h, remove);
      line.append(area, mark);
      row.append(head, line);
      wrap.appendChild(row);
    });
  }

  // "Edit rules for <site>…" in the reader's status menu lands here.
  function focusRemoved() {
    document.getElementById('perSiteSection').open = true;
    requestAnimationFrame(() => document.getElementById('removed').previousElementSibling.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  /* ------------------------------------------------ hidden images (per-site filter) */
  // The per-site image-filter glob patterns (the ⊘ Hide result), stored under obr_hidden.
  // View + remove only here; they're created in the gallery.
  let hiddenMap = {}; // { host: [pattern,...] }

  function renderHidden() {
    renderFocus(); // keep the "focus on a site" list in sync with hidden-image hosts
    const wrap = document.getElementById('hidden');
    if (!wrap) return;
    wrap.textContent = '';
    let hosts = Object.keys(hiddenMap).filter((h) => (hiddenMap[h] || []).length).sort();
    if (filterSite) hosts = hosts.filter((h) => h === filterSite); // hidden lists are keyed by exact host
    const countEl = document.getElementById('hiddenCount');
    const total = hosts.reduce((n, h) => n + hiddenMap[h].length, 0);
    if (countEl) countEl.textContent = total ? '(' + total + ')' : '';
    if (!hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'site-empty';
      empty.textContent = filterSite ? OBR.t('optNoHiddenForSite', [filterSite]) : OBR.t('optNoHidden');
      wrap.appendChild(empty);
      return;
    }
    hosts.forEach((host) => {
      const row = document.createElement('div');
      row.className = 'pick-row';
      const head = document.createElement('div');
      head.className = 'pick-head';
      const h = document.createElement('span');
      h.className = 'pick-host'; h.textContent = host;
      head.appendChild(h);
      row.appendChild(head);
      hiddenMap[host].forEach((pat) => {
        const line = document.createElement('div');
        line.className = 'pick-edit';
        const code = document.createElement('span');
        code.className = 'pick-sel-input'; code.textContent = pat;
        code.style.userSelect = 'text'; code.style.overflow = 'hidden'; code.style.textOverflow = 'ellipsis';
        const remove = document.createElement('button');
        remove.className = 'ghost site-remove'; remove.textContent = '✕'; remove.title = OBR.t('optRemoveHidden');
        remove.addEventListener('click', () => {
          const next = (hiddenMap[host] || []).filter((p) => p !== pat);
          OBR.saveHidden(host, next).then((ok) => {
            if (ok === false) return; // write failed (quota?) — keep the list truthful
            if (next.length) hiddenMap[host] = next; else delete hiddenMap[host];
            renderHidden(); flashSaved();
          });
        });
        line.append(code, remove);
        row.appendChild(line);
      });
      wrap.appendChild(row);
    });
  }

  document.getElementById('reset').addEventListener('click', () => {
    // Reset to defaults wipes the settings blob (incl. site rules), the saved-pick map, the removal
    // rules AND the hidden-images map — a full clear of the user's customizations.
    // The auto rules are about to vanish, so the site permissions they asked for would outlive
    // the only thing referencing them: an orphaned grant that nothing in the UI explains. The
    // rules are taken BEFORE the wipe (`rules` is emptied below) and their access handed back
    // after, through the same OBR.releaseRuleChange as every rule edit. Rule-derived only —
    // a broad <all_urls> grant belongs to the ZIP and EPUB pictures and to the opt-in to open
    // shared links in reading mode, not to any rule, so a settings reset is not the place to
    // revoke it.
    // The settings write goes first and must be confirmed: until it is, the rules are still
    // stored, so their site access stays and nothing on the page changes.
    const before = rules;
    chrome.storage.sync.set({ [OBR.STORAGE_KEY]: {} }, () => {
      if (chrome.runtime.lastError) return void flashSaved(false);
      chrome.storage.sync.remove([OBR.PICKS_KEY, OBR.HIDDEN_KEY, OBR.REMOVED_KEY], () => {
        const cleared = !chrome.runtime.lastError; // else those three lists are still stored
        OBR.loadSettings().then((s) => {
          SLIDERS.forEach((k) => { setSliderFromSetting(k, s[k]); reflectValue(k); });
          SEGMENTS.forEach((k) => setSegment(k, s[k]));
          SELECTS.forEach((k) => { document.getElementById(k).value = s[k]; });
          CHECKBOXES.forEach((k) => { document.getElementById(k).checked = !!s[k]; });
          syncVerticalRow();
          setFonts(s);
          setSiteFonts(s);
          rules = [];
          renderSites();
          if (cleared) { picks = {}; hiddenMap = {}; removedMap = {}; }
          renderPicks();
          renderRemoved();
          renderHidden();
          flashSaved(cleared);
          OBR.releaseRuleChange(before, []).then(renderSiteAccess);
        });
      });
    });
  });

  document.getElementById('shortcutsBtn').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // The "scope" bar announces the current filterSite and offers "Show all"; it also primes
  // the add-rule input. Re-run whenever the scope changes (?site, a stashed site, a live change).
  function setFilterBar() {
    const bar = document.getElementById('siteFilterBar');
    if (filterSite) {
      document.getElementById('siteFilterName').textContent = filterSite;
      bar.hidden = false;
      const hostInput = document.getElementById('siteHost');
      if (hostInput && !hostInput.value) hostInput.value = filterSite; // prime "add rule" for this site
      // The scoped lists (rules/picks/hidden) live inside the collapsed "Per-site data"
      // <details>; expand it so a ⚙ deep-link / stash / focus pick actually reveals them.
      const section = document.getElementById('perSiteSection');
      if (section) section.open = true;
    } else {
      bar.hidden = true;
    }
  }
  function applySiteFilter(site) {
    let h = '';
    if (site) { try { h = OBR.normalizeHost(site); } catch (e) { h = ''; } }
    filterSite = h;
    setFilterBar();
    renderSites();
    renderPicks();
    renderRemoved();
    renderHidden();
    renderSiteFonts();
    renderSiteAccess();
  }

  // The distinct sites that have any rule / saved pick / removal rule / hidden-image entry — the focus
  // dropdown's options. A rule host drops a leading "*." (a subdomain-wildcard rule focuses
  // under its base host) and is normalized to match the pick/hidden keys (bare hosts).
  function focusHosts() {
    const set = new Set();
    (rules || []).forEach((r) => {
      const h = OBR.normalizeHost(String(r.match || '').split('/')[0].replace(/^\*\./, ''));
      if (h) set.add(h);
    });
    Object.keys(picks || {}).forEach((h) => { if (h) set.add(h); });
    Object.keys(hiddenMap || {}).forEach((h) => { if ((hiddenMap[h] || []).length) set.add(h); });
    Object.keys(removedMap || {}).forEach((h) => set.add(h));
    Object.keys(siteFontsMap || {}).forEach((h) => { if (h) set.add(h); });
    return Array.from(set).sort();
  }
  // Populate + toggle the manual "focus on a site" control. The options page can't read the
  // current tab (no `tabs` permission), so it can't auto-scope like the ⚙ deep-link does —
  // this lets you pick a site by hand. Shown only when NOT already scoped and ≥1 site exists.
  function renderFocus() {
    const bar = document.getElementById('siteFocusBar');
    const sel = document.getElementById('siteFocus');
    const hosts = focusHosts();
    // Badge the (default-collapsed) "Per-site data" header with the distinct-site count, so a
    // returning user sees there's saved data inside without having to expand it. Runs on every
    // list render (renderSites/renderPicks/renderHidden all call renderFocus).
    const countEl = document.getElementById('perSiteCount');
    if (countEl) countEl.textContent = hosts.length ? '(' + hosts.length + ')' : '';
    if (!bar || !sel) return;
    if (filterSite || !hosts.length) { bar.hidden = true; return; }
    sel.textContent = '';
    const all = document.createElement('option');
    all.value = ''; all.textContent = OBR.t('optFocusAll');
    sel.appendChild(all);
    hosts.forEach((h) => {
      const o = document.createElement('option');
      o.value = h; o.textContent = h;
      sel.appendChild(o);
    });
    sel.value = '';
    bar.hidden = false;
  }
  document.getElementById('siteFocus').addEventListener('change', (e) => applySiteFilter(e.target.value));

  // Remember which settings sections the user left open. This is per-device UI state, so it
  // lives in localStorage — NOT chrome.storage.sync, whose 8KB is reserved for real settings.
  // A stored value overrides the HTML default (Reader open, the rest collapsed); an active
  // site-scope still force-opens Per-site data below via setFilterBar(). Sections are keyed by
  // their summary's data-i18n so no extra ids are needed and the key survives reordering.
  const OPEN_KEY = 'obr_options_open';
  const sectionCards = Array.from(document.querySelectorAll('details.card'));
  const cardKey = (d) => { const el = d.querySelector('summary [data-i18n]'); return el ? el.getAttribute('data-i18n') : ''; };
  try {
    const saved = JSON.parse(localStorage.getItem(OPEN_KEY) || '{}');
    sectionCards.forEach((d) => { const k = cardKey(d); if (k && k in saved) d.open = !!saved[k]; });
  } catch (e) { /* no/blocked localStorage — the HTML defaults stand */ }
  sectionCards.forEach((d) => d.addEventListener('toggle', () => {
    try {
      const map = {};
      sectionCards.forEach((c) => { const k = cardKey(c); if (k) map[k] = c.open; });
      localStorage.setItem(OPEN_KEY, JSON.stringify(map));
    } catch (e) { /* ignore write failures — persistence is best-effort */ }
  }));

  setFilterBar(); // initial ?site scope (the data renders below already respect filterSite)

  document.getElementById('siteFilterClear').addEventListener('click', () => {
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* drop the ?site param */ }
    applySiteFilter(''); // the one place that knows every per-site list
  });

  // The page in the saved language, and again whenever the setting changes: from the card, from
  // another tab, or by Reset to defaults. Every string this page draws is redrawn in place.
  let appliedLanguage = null; // the choice on screen; null until the saved one is applied
  function applyLanguage(choice) {
    choice = choice || '';
    if (choice === appliedLanguage) return;
    appliedLanguage = choice;
    OBR.useUiLanguage(choice).then(() => { if (choice === appliedLanguage) relocalize(); });
  }
  function relocalize() {
    localize();
    renderLanguageSelect();
    SLIDERS.forEach(reflectValue);
    renderFonts();
    renderSiteFonts();
    renderSites();
    renderSiteAccess();
    renderPicks();
    renderRemoved();
    renderHidden();
  }

  OBR.loadSettings().then((s) => {
    bind(s);
    applyLanguage(s.uiLanguage);
    rules = s.siteRules || [];
    renderSites();
    // Re-render the access card now that `rules` exists: its per-row "why" attributes each
    // grant to a rule, and the first render below runs before this resolves — so without
    // this a legitimately-used grant briefly reads "Not used by any auto-open rule".
    renderSiteAccess();
  });

  OBR.loadPicks().then((p) => { picks = p || {}; renderPicks(); });
  OBR.loadRemovedMap().then((m) => { removedMap = m; renderRemoved(); });
  OBR.loadHiddenMap().then((m) => { hiddenMap = m || {}; renderHidden(); });
  renderSiteAccess();

  // Grants can change while this page sits open — from chrome://extensions, or from a
  // permission prompt in another tab. Re-render both the access list and the rule rows so the
  // page never keeps claiming access it no longer has (or paused rows it no longer has).
  // Guard BOTH events: a partial shim carrying one but not the other would throw here at IIFE
  // top level and kill everything below it (the stashed-site consumption, storage.onChanged).
  if (chrome.permissions && chrome.permissions.onAdded && chrome.permissions.onRemoved) {
    const refreshAccess = () => { renderSiteAccess(); refreshPausedLines(); };
    chrome.permissions.onAdded.addListener(refreshAccess);
    chrome.permissions.onRemoved.addListener(refreshAccess);
  }

  // The reader/gallery ⚙ routes through openOptionsPage() (so an open options tab is focused,
  // not duplicated) and hands the site to scope via a one-shot chrome.storage.local key, not a
  // ?site= URL. Read + CLEAR it on load (an explicit ?site wins; clearing stops it lingering),
  // and re-scope live when it changes — that last part is what lets an already-open tab follow a
  // fresh ⚙ click instead of opening anew.
  const SITE_STASH = 'obr_options_site';
  const local = chrome.storage && chrome.storage.local;
  function consumeStashedSite() {
    if (!local) return;
    try {
      local.get(SITE_STASH, (d) => {
        const site = d && d[SITE_STASH];
        if (site) { local.remove(SITE_STASH); applySiteFilter(site); }
      });
    } catch (e) { /* local storage unavailable — ?site still works */ }
  }

  // The context menu's "Auto-open on pages like this…" stashes a best-guess URL PATTERN + the
  // auto flag here. Scope to the pattern's host (which opens the Per-site data section), then
  // pre-fill the add-rule form with the full pattern, tick Auto-open, and scroll + focus it so
  // the user lands right on the editable field to review/adjust the scope before adding.
  const PREFILL_STASH = 'obr_options_prefill';
  function applyPrefill(pf) {
    const pattern = OBR.normalizePattern((pf && pf.pattern) || '');
    if (!pattern) return;
    const host = OBR.normalizeHost(String(pattern).split('/')[0].replace(/^\*\./, ''));
    applySiteFilter(host); // scope the lists + auto-open the section + prime #siteHost with the host
    const hostInput = document.getElementById('siteHost');
    const autoCb = document.getElementById('siteAuto');
    if (hostInput) hostInput.value = pattern; // override the host-priming with the full URL pattern
    if (autoCb) autoCb.checked = pf.auto !== false;
    requestAnimationFrame(() => {
      if (!hostInput) return;
      hostInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      hostInput.focus();
      try { hostInput.select(); } catch (e) { /* */ }
    });
  }
  function consumePrefill() {
    if (!local) return;
    try {
      local.get(PREFILL_STASH, (d) => {
        const pf = d && d[PREFILL_STASH];
        if (pf && pf.pattern) { local.remove(PREFILL_STASH); applyPrefill(pf); }
      });
    } catch (e) { /* local storage unavailable */ }
  }

  // The Aa menu's "More fonts…" stashes 'font' here, the status menu's "Edit rules…" 'removed'
  // (background.js openOptionsForSite).
  const FOCUS_STASH = 'obr_options_focus';
  function consumeFocus() {
    if (!local) return;
    try {
      local.get(FOCUS_STASH, (d) => {
        const focus = { font: focusFontSetting, removed: focusRemoved }[d && d[FOCUS_STASH]];
        if (focus) { local.remove(FOCUS_STASH); focus(); }
      });
    } catch (e) { /* local storage unavailable */ }
  }

  if (!filterSite) consumeStashedSite();
  consumePrefill();
  consumeFocus();
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[SITE_STASH] && changes[SITE_STASH].newValue) consumeStashedSite();
      if (area === 'local' && changes[PREFILL_STASH] && changes[PREFILL_STASH].newValue) consumePrefill();
      if (area === 'local' && changes[FOCUS_STASH] && changes[FOCUS_STASH].newValue) consumeFocus();
      // Site rules can change under an open Options tab — a context-menu "Always open as…" on
      // another tab, or a sync from another device. Without this refresh, a later edit here would
      // write back a STALE rules array and silently drop those. Reload + re-render only when they
      // actually differ, so our own writes don't trigger a self re-render.
      if (area === 'sync' && changes[OBR.STORAGE_KEY]) {
        OBR.loadSettings().then((s) => {
          langSel.value = s.uiLanguage || ''; // picked here, in another tab, or cleared by Reset
          applyLanguage(s.uiLanguage);
          setFonts(s); // a font picked in a reader's Aa menu, or a list edited in another tab
          setSiteFonts(s);
          const next = s.siteRules || [];
          // renderSiteAccess too: the card attributes each grant to a rule, so a rule change
          // from another tab/device can flip a row between "for auto-open" and "unused".
          if (JSON.stringify(next) !== JSON.stringify(rules)) { rules = next; renderSites(); renderSiteAccess(); }
        });
      }
      // Our own saves come back here too, already on screen: a redraw would take the caret out of
      // a list being edited.
      if (area === 'sync' && changes[OBR.REMOVED_KEY] && !removedSaving) {
        OBR.loadRemovedMap().then((m) => {
          if (JSON.stringify(m) !== JSON.stringify(removedMap)) { removedMap = m; renderRemoved(); }
        });
      }
      // The hidden-images map can change from the gallery (another tab) or a device sync.
      if (area === 'sync' && changes[OBR.HIDDEN_KEY]) {
        OBR.loadHiddenMap().then((m) => { hiddenMap = m || {}; renderHidden(); });
      }
    });
  }
})();

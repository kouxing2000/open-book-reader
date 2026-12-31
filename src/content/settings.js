/* Open Book Reader — shared defaults
 * Loaded by the content script (injected), the options page (via <script>), AND the
 * background service worker (via importScripts in background.js). Attaches to globalThis.OBR
 * so all three share one namespace.
 * CONSTRAINT: touch NO DOM at load time (no top-level document/window/navigator/location) —
 * the service worker has no DOM, so a top-level DOM access throws at importScripts and the
 * worker never registers (killing the toolbar/commands/context-menus/downloads). Keep every
 * such access inside a function body, as reportBroken/makeShadowHost/_buildReportMailto do.
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});

  // i18n helper: resolve a localized UI string from _locales/<lang>/messages.json.
  // `subs` is an optional string or array of strings for $PLACEHOLDER$ slots.
  // Falls back to the key name if a message is missing (a visible signal of a
  // missing/misspelled key rather than a silent blank). chrome.i18n is available
  // in content scripts and the SW with no extra permission.
  OBR.t = function (key, subs) {
    // A language the user chose over Chrome's (see "UI language" below) is a catalog loaded
    // into OBR._ui; without one, chrome.i18n answers in Chrome's own language, as it always has.
    const ui = OBR._ui;
    if (ui) return OBR.formatMessage(ui.messages[key], subs) || key;
    // chrome.i18n is present in content scripts / the SW, but NOT in a plain page
    // main world (e.g. the test harness before its i18n shim loads) — guard so a
    // missing i18n degrades to the key name instead of a hard TypeError.
    // try/catch, not a truthiness test: after an extension reload the isolated world keeps a
    // chrome.i18n OBJECT and it is the CALL that throws "Extension context invalidated", so
    // testing whether the namespace exists checks the wrong thing and still crashes.
    try {
      var i18n = typeof chrome !== 'undefined' && chrome.i18n;
      return (i18n && i18n.getMessage(key, subs)) || key;
    } catch (e) { return key; }
  };

  /* Is this world's extension context dead? An extension reload or update ORPHANS an already
   * injected content script: it keeps running, its DOM stays on screen and its listeners still
   * fire, but every chrome.* call throws. chrome.runtime.id going undefined is the canonical
   * tell (background.js probes the same thing from the worker side). */
  var ctxAlive = function () {
    try { return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id); }
    catch (e) { return false; }
  };
  // Snapshotted at load: DIED requires having LIVED. Without this the check also reports "dead"
  // for a world that never had a context at all — the Playwright harness and the manual site
  // proxy both run these files in a plain page main world — and every guard downstream would
  // retire a perfectly healthy overlay on its first click.
  // Latched on the NAMESPACE, not in a file-local: settings.js is the one content file with no
  // re-entry guard, and the auto-open enable flow re-injects it into the current tab
  // (SENTINEL_FILES in background.js). A second evaluation in an already-dead world would
  // otherwise latch false and silently disable every guard downstream for that page.
  OBR._hadCtx = OBR._hadCtx || ctxAlive();
  OBR._ctxDead = function () { return !!OBR._hadCtx && !ctxAlive(); };

  /* The banner's words, snapshotted HERE while the context is still alive. OBR.t cannot run once
   * it is dead, so a banner resolved on demand would be raw keys in every locale but English. */
  OBR._deadStrings = {
    text: OBR.t('noticeReload'), reload: OBR.t('noticeReloadBtn'), dismiss: OBR.t('noticeDismiss'),
  };

  /* Retire a dead overlay and say why, in the page. `teardown` is the engine's own hard close —
   * hard because the normal close() writes the reading position through chrome.storage, which is
   * exactly what is broken. Everything from here on is pure DOM (notice.js is built for this),
   * so it works in a world where nothing else does. Runs once per page. */
  OBR._ctxLost = function (teardown) {
    // ALWAYS, before any one-shot: each overlay that reaches this must actually be retired.
    // Guarding the teardown behind the flag stranded the second one on screen — and the click
    // and keydown guards then swallowed every way of closing it, on a scroll-locked page.
    try { teardown && teardown(); } catch (e) { /* the banner matters more than a clean teardown */ }
    // The console line is the once-per-page part: the banner below is re-shown on each retire
    // (it replaces rather than stacks), because a user who just tried again deserves the answer
    // again, while a repeated warn is only noise.
    if (!OBR._ctxLostDone) {
      OBR._ctxLostDone = true;
      try { console.warn('[OpenBookReader] the extension was reloaded or updated; this page\'s '
        + 'reader is from the previous instance and has been retired. Reload the page to use it here.'); } catch (e) { /* */ }
    }
    var d = OBR._deadStrings || {};
    if (OBR._notice) OBR._notice({
      text: d.text || 'Open Book Reader was updated. Reload this page to use it here.',
      actions: [{ label: d.reload || 'Reload page', act: 'reload' },
                { label: d.dismiss || 'Dismiss', act: 'dismiss' }],
    });
    return true;
  };

  OBR.STORAGE_KEY = 'obr_settings';

  /* ---------------------------------------------------------------- UI language
   * The extension's own words follow the uiLanguage setting: '' follows Chrome, or one of the
   * shipped locales. chrome.i18n can only answer in Chrome's language, so any other language is
   * its _locales catalog, loaded here (merged over en: the chosen locale, then en, then the key)
   * and read by OBR.t with chrome.i18n.getMessage's rules. Following Chrome loads nothing where
   * Chrome already serves the right catalog, so a reader who never touches the setting runs the
   * same chrome.i18n path as before. A Hong Kong, Macau or Traditional-script Chinese browser
   * always gets zh_TW: Chrome maps zh-HK and zh-MO to zh_TW itself before it looks a catalog up,
   * and the rule here keeps that true whatever Chrome's own mapping does.
   * The manifest's own strings (the name, the description, the shortcut names) are drawn by
   * Chrome from Chrome's language, and nothing here can change them.
   * How the catalog gets read: an extension page and the worker fetch it from the package; a
   * content script cannot (a fetch from it counts as the page's, and reading a package file
   * would take web_accessible_resources, which exposes the file to every web page), so it asks
   * the worker, which fetches it and hands it over (background.js, obr-ui-catalog). */
  OBR.UI_LOCALES = [
    ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['ja', '日本語'],
    ['ko', '한국어'], ['pl', 'Polski'], ['pt_BR', 'Português (Brasil)'], ['ru', 'Русский'],
    ['tr', 'Türkçe'], ['zh_CN', '简体中文'], ['zh_TW', '繁體中文'],
  ];
  const UI_CODES = OBR.UI_LOCALES.map((l) => l[0]);
  /** A shipped locale's name in its own language. */
  OBR.uiLocaleName = (code) => (OBR.UI_LOCALES.find((l) => l[0] === code) || OBR.UI_LOCALES[0])[1];
  /** A locale code as a BCP 47 tag. */
  OBR.uiLocaleTag = (code) => String(code || 'en').replace('_', '-');
  /** The language the extension's words are drawn in, as a BCP 47 tag: for a document's lang
   *  attribute (which picks the glyph forms and the screen reader's voice) and number formats.
   *  Without a loaded catalog the words are chrome.i18n's: the browser's own tag where Chrome
   *  serves its language (en-GB, zh-HK), else the catalog it fell back to (an Italian browser
   *  reads English). */
  OBR.uiLang = function () {
    if (OBR._ui) return OBR.uiLocaleTag(OBR._ui.locale);
    const browser = browserUiLang();
    const served = OBR.chromeLocale(chromeUiLocale() || browser);
    const langOf = (t) => String(t).split(/[-_]/)[0].toLowerCase();
    return browser && langOf(browser) === langOf(served) ? browser : OBR.uiLocaleTag(served);
  };

  function browserUiLang() {
    try { return (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''; } catch (e) { return ''; }
  }
  // The locale Chrome looks catalogs up by, after its own mapping (zh-HK reads zh_TW, es-MX es_419).
  function chromeUiLocale() {
    try { return (chrome.i18n && chrome.i18n.getMessage('@@ui_locale')) || ''; } catch (e) { return ''; }
  }

  /** The catalog Chrome serves for a locale: the exact one, then its language alone, then en
   *  (the manifest's default_locale). */
  OBR.chromeLocale = function (locale) {
    const parts = String(locale || '').replace(/_/g, '-').split('-');
    const lower = UI_CODES.map((c) => c.toLowerCase());
    const pick = (c) => { const i = lower.indexOf(c.toLowerCase()); return i === -1 ? '' : UI_CODES[i]; };
    return pick(parts.slice(0, 2).join('_')) || pick(parts[0]) || 'en';
  };

  /** The locale a uiLanguage setting draws in: the chosen one, or Chrome's, where a Hong Kong,
   *  Macau or zh-Hant browser is zh_TW. `uiLang` is the browser's UI language and `uiLocale`
   *  Chrome's lookup locale; each defaults to the live one. */
  OBR.resolveUiLocale = function (choice, uiLang, uiLocale) {
    if (UI_CODES.indexOf(choice) !== -1) return choice;
    if (uiLang == null) uiLang = browserUiLang();
    if (uiLocale == null) uiLocale = chromeUiLocale();
    if (/^zh[-_](hk|mo|hant)\b/i.test(uiLang)) return 'zh_TW';
    return OBR.chromeLocale(uiLocale || uiLang);
  };

  /** One catalog entry as chrome.i18n.getMessage renders it: each $name$ (any case) becomes its
   *  placeholder's content, then $1 to $9 become the substitutions (a string or an array; a
   *  missing one is empty) and $$ a literal dollar sign. '' when there is no entry. */
  OBR.formatMessage = function (entry, subs) {
    if (!entry || typeof entry.message !== 'string') return '';
    const ph = {};
    const defs = entry.placeholders || {};
    for (const name in defs) {
      ph[name.toLowerCase()] = defs[name] && defs[name].content != null ? String(defs[name].content) : '';
    }
    const args = subs == null ? [] : (Array.isArray(subs) ? subs : [subs]).map(String);
    return entry.message
      .replace(/\$([A-Za-z0-9_@]+)\$/g, (m, name) => (Object.prototype.hasOwnProperty.call(ph, name.toLowerCase()) ? ph[name.toLowerCase()] : m))
      .replace(/\$(\$|[1-9])/g, (m, c) => (c === '$' ? '$' : (args[c - 1] != null ? args[c - 1] : '')));
  };

  function fetchCatalog(locale) {
    return fetch(chrome.runtime.getURL('_locales/' + locale + '/messages.json'))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  function askWorkerForCatalog(locale) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'obr-ui-catalog', locale }, (resp) => {
          void (chrome.runtime && chrome.runtime.lastError);
          resolve(resp && resp.messages && typeof resp.messages === 'object' ? resp.messages : null);
        });
      } catch (e) { resolve(null); } // no messaging here (a dead context, the test harness)
    });
  }
  // An extension page or the worker: the package is its own origin.
  function ownOrigin() {
    try { return location.protocol === 'chrome-extension:'; } catch (e) { return false; }
  }

  const uiCatalogs = {}; // locale -> Promise of the merged catalog, per realm
  /** A shipped locale's catalog merged over en's, or null when it cannot be read. */
  OBR.loadUiCatalog = function (locale) {
    if (UI_CODES.indexOf(locale) === -1) return Promise.resolve(null);
    if (!uiCatalogs[locale]) {
      const p = ownOrigin()
        ? Promise.all([fetchCatalog(locale), locale === 'en' ? null : fetchCatalog('en')])
          .then(([cat, en]) => (cat ? Object.assign({}, en || {}, cat) : null))
        : askWorkerForCatalog(locale);
      uiCatalogs[locale] = p.then((cat) => {
        if (!cat) delete uiCatalogs[locale]; // a failure is retried on the next call
        return cat;
      });
    }
    return uiCatalogs[locale];
  };

  let uiGen = 0;
  /** Draw in the language a uiLanguage setting names from now on. Resolves to the locale in
   *  effect: the chosen one, or Chrome's own when its catalog could not be read. The latest
   *  call wins. Strings already on screen stay as they are; the caller redraws them. */
  OBR.useUiLanguage = function (choice) {
    const uiLang = browserUiLang();
    const uiLocale = chromeUiLocale();
    const locale = OBR.resolveUiLocale(choice, uiLang, uiLocale);
    const native = OBR.chromeLocale(uiLocale || uiLang); // the catalog chrome.i18n answers from
    const gen = ++uiGen;
    const install = (cat) => {
      if (gen !== uiGen) return OBR._ui ? OBR._ui.locale : native;
      OBR._ui = cat ? { locale, messages: cat } : null;
      // The banner's words follow along while the context is alive to read them.
      OBR._deadStrings = { text: OBR.t('noticeReload'), reload: OBR.t('noticeReloadBtn'), dismiss: OBR.t('noticeDismiss') };
      return cat ? locale : native;
    };
    if (locale === native) return Promise.resolve(install(null));
    return OBR.loadUiCatalog(locale).then(install);
  };

  /** Content scripts: the saved language, applied once per page. The reader and the gallery
   *  build their overlay once, so a language changed later takes effect on the next page load
   *  rather than leaving an overlay half in one language and half in another. */
  OBR.uiLanguageOnce = function (settings) {
    if (!OBR._uiOnce) {
      OBR._uiOnce = (settings ? Promise.resolve(settings) : OBR.loadSettings())
        .then((s) => OBR.useUiLanguage(s && s.uiLanguage))
        .catch(() => '');
    }
    return OBR._uiOnce;
  };

  // The public Chrome Web Store listing (same URL as the README / landing "Add to Chrome"
  // button — no new exposure). Canonical here so the print-branding QR (reader.js), the
  // colophon's Rate link, and the engagement chip all point at ONE place.
  OBR.STORE_URL = 'https://chromewebstore.google.com/detail/kmcomogkbbdjhfocbncljmgcnfmaljca';
  OBR.STORE_REVIEWS_URL = OBR.STORE_URL + '/reviews';

  /* --------------------------------------------------------------- share invite
   * Every Share button (colophon, engagement chip, welcome + options footers) copies ONE
   * ready-to-paste invite. It links to the landing page rather than the store: the landing
   * page unfurls as a picture in chat apps (its Open Graph tags), and its Add to Chrome
   * button turns `?ref=share-<surface>` into store UTM tags (site/index.html), which is the
   * only attribution there is. `surface` names the button — the link carries nothing else,
   * never the page being read. Nothing is sent: the user pastes it, or doesn't. */
  OBR.SITE_URL = 'https://openbook.peach-studio.com/';
  OBR.shareInvite = (surface) => OBR.t('shareInvite', [OBR.SITE_URL + '?ref=share-' + surface]);

  // Resolves true once the text is on the clipboard, false when the page refused it
  // (a plain-http page has no async clipboard; a site's permissions policy can block it).
  // writeText runs synchronously inside the caller's click, where the user activation is.
  OBR.copyText = function (text) {
    try {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    } catch (e) { return Promise.resolve(false); }
  };
  OBR.copyInvite = (surface) => OBR.copyText(OBR.shareInvite(surface));

  /* "Share this article" (the colophon's permanent button) — unlike the invite, this link
   * DOES carry the page being read, because sending it is the whole point. It opens
   * site/read.html, which shows a friend without Open Book how to get it and a friend with it
   * how to open the article in it. The address and title ride after '#', which a browser
   * never sends to a server, so the site learns nothing of what is shared. Tracking tags and
   * the page's own #fragment are dropped: they are the sharer's click trail, not the article.
   * A fragment that is a path (hashPath: #/post/7) IS the article's address, so it stays, less
   * its own tags. */
  OBR.READ_URL = OBR.SITE_URL + 'read';
  // Campaign tags: also dropped from the reading-position key (OBR.positionKey).
  const TRACKING_PARAM = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|_ga|_gl|source|smid|cmp|ref_src|mibextid)$/i;
  // Only web addresses work on the receiving end. A local path is private even in a fragment.
  OBR.canShareArticle = (href) => /^https?:\/\//i.test(href);
  OBR.shareableArticleUrl = function (href) {
    if (!OBR.canShareArticle(href)) return null;
    const u = new URL(href);
    const drop = [...u.searchParams.keys()].filter((k) => TRACKING_PARAM.test(k));
    drop.forEach((k) => u.searchParams.delete(k)); // re-serializes the query only when needed
    // In a route the tags can also follow a bare & or a second #: a mail tool adds them to the end of
    // the address, whatever is there. Then the separators they leave behind.
    const route = hashPath(u);
    const clean = route.replace(/(?<=[?&#])([^=?&#]+)=[^?&#]*(&|(?=[?#])|$)/g, (pair, k) => (TRACKING_PARAM.test(k) ? '' : pair));
    u.hash = clean === route ? route : clean.replace(/[?&#]+(?=[?#]|$)/g, '');
    return u.href;
  };
  OBR.sharedArticleLink = function (url, title) {
    if (!OBR.canShareArticle(url)) return null;
    // A split surrogate pair makes encodeURIComponent throw.
    const t = String(title || '').trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
    return OBR.READ_URL + '#u=' + encodeURIComponent(url) + (t ? '&t=' + encodeURIComponent(t) : '');
  };

  /* Social targets for the colophon's share menu: each platform's own public share page — the
   * same table every share-button library wraps (those libraries look for their buttons in the
   * main document, which cannot see into the reader's shadow root). A plain link opened in a new
   * tab: nothing loads, and no third party sees the link, until it is clicked. Each takes only
   * the fields the platform honours; the title goes wherever one is accepted, because the shared
   * read link unfurls as the same generic card for every article. `langs` adds a regional
   * network for those UI languages (BCP 47 prefixes, matched case-insensitively). Icons: Simple
   * Icons (CC0), one 24x24 path each. */
  const enc = encodeURIComponent;
  OBR.SHARE_TARGETS = [
    { id: 'x', label: 'X', href: (u, t) => 'https://x.com/intent/tweet?text=' + enc(t) + '&url=' + enc(u),
      path: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z" },
    { id: 'facebook', label: 'Facebook', href: (u) => 'https://www.facebook.com/sharer/sharer.php?u=' + enc(u),
      path: "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z" },
    { id: 'linkedin', label: 'LinkedIn', href: (u) => 'https://www.linkedin.com/sharing/share-offsite/?url=' + enc(u),
      path: "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" },
    { id: 'reddit', label: 'Reddit', href: (u, t) => 'https://www.reddit.com/submit?url=' + enc(u) + '&title=' + enc(t),
      path: "M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z" },
    { id: 'whatsapp', label: 'WhatsApp', href: (u, t) => 'https://wa.me/?text=' + enc(t ? t + '\n' + u : u),
      path: "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" },
    { id: 'telegram', label: 'Telegram', href: (u, t) => 'https://t.me/share/url?url=' + enc(u) + '&text=' + enc(t),
      path: "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" },
    { id: 'line', label: 'LINE', langs: ['ja', 'zh-tw'],
      href: (u, t) => 'https://social-plugins.line.me/lineit/share?url=' + enc(u) + '&text=' + enc(t),
      path: "M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314" },
    { id: 'weibo', label: '微博', langs: ['zh-cn'],
      href: (u, t) => 'https://service.weibo.com/share/share.php?url=' + enc(u) + '&title=' + enc(t),
      path: "M10.098 20.323c-3.977.391-7.414-1.406-7.672-4.02-.259-2.609 2.759-5.047 6.74-5.441 3.979-.394 7.413 1.404 7.671 4.018.259 2.6-2.759 5.049-6.737 5.439l-.002.004zM9.05 17.219c-.384.616-1.208.884-1.829.602-.612-.279-.793-.991-.406-1.593.379-.595 1.176-.861 1.793-.601.622.263.82.972.442 1.592zm1.27-1.627c-.141.237-.449.353-.689.253-.236-.09-.313-.361-.177-.586.138-.227.436-.346.672-.24.239.09.315.36.18.601l.014-.028zm.176-2.719c-1.893-.493-4.033.45-4.857 2.118-.836 1.704-.026 3.591 1.886 4.21 1.983.64 4.318-.341 5.132-2.179.8-1.793-.201-3.642-2.161-4.149zm7.563-1.224c-.346-.105-.57-.18-.405-.615.375-.977.42-1.804 0-2.404-.781-1.112-2.915-1.053-5.364-.03 0 0-.766.331-.571-.271.376-1.217.315-2.224-.27-2.809-1.338-1.337-4.869.045-7.888 3.08C1.309 10.87 0 13.273 0 15.348c0 3.981 5.099 6.395 10.086 6.395 6.536 0 10.888-3.801 10.888-6.82 0-1.822-1.547-2.854-2.915-3.284v.01zm1.908-5.092c-.766-.856-1.908-1.187-2.96-.962-.436.09-.706.511-.616.932.09.42.511.691.932.602.511-.105 1.067.044 1.442.465.376.421.466.977.316 1.473-.136.406.089.856.51.992.405.119.857-.105.992-.512.33-1.021.12-2.178-.646-3.035l.03.045zm2.418-2.195c-1.576-1.757-3.905-2.419-6.054-1.968-.496.104-.812.587-.706 1.081.104.496.586.813 1.082.707 1.532-.331 3.185.15 4.296 1.383 1.112 1.246 1.429 2.943.947 4.416-.165.48.106 1.007.586 1.157.479.165.991-.104 1.157-.586.675-2.088.241-4.478-1.338-6.235l.03.045z" },
    { id: 'vk', label: 'VK', langs: ['ru'], href: (u, t) => 'https://vk.com/share.php?url=' + enc(u) + '&title=' + enc(t),
      path: "m9.489.004.729-.003h3.564l.73.003.914.01.433.007.418.011.403.014.388.016.374.021.36.025.345.03.333.033c1.74.196 2.933.616 3.833 1.516.9.9 1.32 2.092 1.516 3.833l.034.333.029.346.025.36.02.373.025.588.012.41.013.644.009.915.004.98-.001 3.313-.003.73-.01.914-.007.433-.011.418-.014.403-.016.388-.021.374-.025.36-.03.345-.033.333c-.196 1.74-.616 2.933-1.516 3.833-.9.9-2.092 1.32-3.833 1.516l-.333.034-.346.029-.36.025-.373.02-.588.025-.41.012-.644.013-.915.009-.98.004-3.313-.001-.73-.003-.914-.01-.433-.007-.418-.011-.403-.014-.388-.016-.374-.021-.36-.025-.345-.03-.333-.033c-1.74-.196-2.933-.616-3.833-1.516-.9-.9-1.32-2.092-1.516-3.833l-.034-.333-.029-.346-.025-.36-.02-.373-.025-.588-.012-.41-.013-.644-.009-.915-.004-.98.001-3.313.003-.73.01-.914.007-.433.011-.418.014-.403.016-.388.021-.374.025-.36.03-.345.033-.333c.196-1.74.616-2.933 1.516-3.833.9-.9 2.092-1.32 3.833-1.516l.333-.034.346-.029.36-.025.373-.02.588-.025.41-.012.644-.013.915-.009ZM6.79 7.3H4.05c.13 6.24 3.25 9.99 8.72 9.99h.31v-3.57c2.01.2 3.53 1.67 4.14 3.57h2.84c-.78-2.84-2.83-4.41-4.11-5.01 1.28-.74 3.08-2.54 3.51-4.98h-2.58c-.56 1.98-2.22 3.78-3.8 3.95V7.3H10.5v6.92c-1.6-.4-3.62-2.34-3.71-6.92Z" },
  ];
  OBR.shareTargetsFor = function (uiLang) {
    const tag = String(uiLang || '').toLowerCase();
    return OBR.SHARE_TARGETS.filter((tg) => !tg.langs
      || tg.langs.some((l) => tag === l || tag.startsWith(l + '-')));
  };

  // The in-page fallback when a copy resolves false: the text in a read-only field over a
  // visible "press Ctrl+C" line. Callers insert it, then focus `.obr-share-field`, which
  // selects all of it. Asking for the clipboardWrite permission instead would trip the
  // Web Store's permission gate for a corner case.
  OBR._shareFallback = function (text) {
    const box = document.createElement('span');
    box.className = 'obr-share-fallback';
    const f = document.createElement('input');
    f.readOnly = true;
    f.value = text;
    f.className = 'obr-share-field';
    f.setAttribute('aria-label', OBR.t('shareCopyManual'));
    f.addEventListener('focus', () => f.select());
    const hint = document.createElement('span');
    hint.textContent = OBR.t('shareCopyManual');
    box.append(f, hint);
    return box;
  };

  // Extension pages (welcome, options): a "Share with a friend" link that confirms on
  // itself. Bind AFTER the page localized the link — its current text is what comes back.
  // An extension page always has the clipboard, so the fallback is just a prompt() holding
  // the text.
  OBR.bindShareLink = function (el, surface) {
    const label = el.textContent;
    const key = el.getAttribute('data-i18n'); // a page that changes language redraws the label from it
    // role="button" on a link: Space must activate it the way it would a real button.
    el.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); el.click(); } });
    el.addEventListener('click', (e) => {
      e.preventDefault();
      OBR.copyInvite(surface).then((ok) => {
        if (!ok) { globalThis.prompt(OBR.t('shareCopyManual'), OBR.shareInvite(surface)); return; }
        el.textContent = OBR.t('shareCopied');
        setTimeout(() => { el.textContent = key && OBR.t(key) !== key ? OBR.t(key) : label; }, 3000);
      });
    });
  };

  /* ----------------------------------------------------- debug timing (LOCAL only)
   * A maintainer/field diagnostic for "why is opening slow?". OFF by default and invisible
   * to normal users: the flag lives in chrome.storage.LOCAL (never synced, never shown in
   * Options), and when on the reader/gallery/SW log per-phase performance.now() deltas to the
   * console. PURELY local — nothing is ever sent anywhere, so the "collects nothing" Web Store
   * disclosure stays true. Enable from any extension console (the service worker's, or the
   * page's content-script context):
   *   OBR.debugTiming(true)    // persists; reload the page so the inject phase is captured too
   *   OBR.debugTiming(false)   // off
   * then reproduce and read the `[OBR ...] ... total=Nms` lines. Field flow: enable in the SW
   * console (chrome://extensions -> service worker -> Inspect), reload the page, reproduce,
   * copy the console lines. */
  /* INCOGNITO: never write a passive record of what was read.
   * The manifest declares no `incognito` key, so Chrome's default "spanning" mode applies —
   * ONE service worker and ONE chrome.storage shared by normal and incognito windows. A content
   * script cannot tell which kind of tab it is in, so the SW (which can, via `tab.incognito`)
   * sets this on every dispatch. When true, the passive records of WHAT and HOW LONG you read —
   * obr_positions (keyed by page address, i.e. browsing history), obr_lifetime, obr_usage
   * — are skipped, because chrome.storage.local outlives the incognito session and would leave a
   * durable on-disk trace of private browsing. Reads still work (resuming from a position saved
   * earlier in a normal window creates no new trace), and DELIBERATE preference writes (theme,
   * font, saved picks, dismissing the rating ask) still persist — the user chose those. Only the
   * automatic "here is what you were reading" bookkeeping is suppressed.
   * Keep a value already set: enabling auto-open reinjects this file into a tab whose reader is
   * open, and no dispatch follows to set the flag again, so resetting it here re-enables those
   * writes for a private reader. */
  OBR._incognito = OBR._incognito === true;
  const skipPassiveWrite = () => OBR._incognito === true;

  OBR._debug = false;
  OBR.debugTiming = function (on) {
    OBR._debug = on !== false; // debugTiming() with no argument turns it ON
    try { chrome.storage.local.set({ obr_debug: OBR._debug }, function () { void chrome.runtime.lastError; }); } catch (e) { /* storage unavailable — in-memory only */ }
    try { console.info('[OBR] debug timing ' + (OBR._debug ? 'ON' : 'off')); } catch (e) { /* */ }
    return OBR._debug;
  };
  // Hydrate the in-memory flag from storage on load. Async, so the very first COLD open may
  // still miss it page-side — background.js hands the resolved flag into the open() dispatch
  // to cover exactly that gap. No DOM touched, so this is safe under importScripts in the SW.
  OBR._debugReady = false; // true once the async hydration below has settled
  try {
    chrome.storage.local.get('obr_debug', function (d) {
      void chrome.runtime.lastError;
      if (d && d.obr_debug) OBR._debug = true;
      OBR._debugReady = true;
      // The SW buffers any trace emitted before this resolves and flushes it here — otherwise
      // the trigger that COLD-STARTED the worker (the headline case) would log nothing, because
      // the queued event and this storage callback are both in flight at once.
      try { if (OBR._onDebugReady) OBR._onDebugReady(); } catch (e2) { /* */ }
    });
  } catch (e) { OBR._debugReady = true; /* storage unavailable (e.g. test main world) — stays off */ }
  // A lightweight phase timer. Cheap when debug is off: it snapshots `_debug` at creation and
  // every mark()/flush() no-ops, so instrumented call sites cost ~nothing in the normal path.
  //   const t = OBR._timer('[OBR reader]'); ... t.mark('extract'); ... t.flush('src=whole');
  // STREAMS each phase AS IT COMPLETES, not just a summary at the end — this is deliberate: if a
  // load HANGS mid-way, a summary-only line would never print and you'd never learn which phase
  // stuck. With streaming, the LAST line you see is the last phase that finished, so the stall is
  // in whatever runs next (docs/background-worker.md has the phase order). A missing FIRST line ('… start' absent)
  // means the hang is before the timer even ran (e.g. the SW never woke, or a wait for the page).
  OBR._timer = function (label) {
    var on = !!OBR._debug;
    var lbl = label || '[OBR timing]';
    var t0 = on ? performance.now() : 0;
    var last = t0;
    var parts = [];
    if (on) { try { console.info(lbl + ' start'); } catch (e) { /* */ } }
    return {
      on: on,
      mark: function (name) {
        if (!on) return;
        var n = performance.now();
        var dt = Math.round(n - last);
        parts.push(name + '=' + dt + 'ms');
        try { console.info(lbl + '   ' + name + ' ' + dt + 'ms'); } catch (e) { /* */ } // stream now, so a later hang still leaves this behind
        last = n;
      },
      flush: function (extra) {
        if (!on) return;
        try { console.info(lbl + ' done  ' + parts.join(' ') + (extra ? '  ' + extra : '') + '  total=' + Math.round(performance.now() - t0) + 'ms'); } catch (e) { /* */ }
      },
    };
  };

  // The reading font stacks. Shared so the Options page previews a font with the same
  // fallback the reader uses.
  OBR.FONT_STACKS = {
    serif: 'Georgia, "Songti SC", "STSong", "Noto Serif SC", serif',
    sans: '-apple-system, system-ui, "PingFang SC", "Noto Sans SC", sans-serif'
  };
  // The built-in reading fonts. Any other fontFamily / fontList entry is a CSS font-family value.
  OBR.FONT_TOKENS = ['serif', 'sans', 'site'];
  // fontList and siteFonts live in the one 8KB sync item with the site rules, so both are
  // bounded: this many entries, each no longer than OBR.cssFontFamily allows.
  OBR.FONT_LIST_MAX = 10;
  OBR.SITE_FONTS_MAX = 20;

  // Vertical text lays its pages out with column-wrap (Chrome 145+): plain multicol in a vertical
  // writing mode stacks the pages top to bottom instead of right to left. Called from the reader,
  // the Options page and the welcome page; never at load time (the worker has no CSS).
  OBR.verticalSupported = function () {
    try { return typeof CSS !== 'undefined' && CSS.supports('column-wrap', 'wrap'); } catch (e) { return false; }
  };

  OBR.DEFAULTS = {
    uiLanguage: '',        // '' follows Chrome's language; else a code from OBR.UI_LOCALES
    fontSize: 19,          // px
    theme: 'paper',        // 'auto' | 'paper' | 'light' | 'dark'. 'auto' follows the OS
                           // color scheme (paper in light mode, dark in dark mode); the
                           // resolution lives in reader.js resolveTheme().
    maxBookWidth: 0,       // 0 = fill the window (default). >0 caps the book width (px) for readability.
    gutter: 80,            // px, center spine width
    spineShadow: true,     // the shadow down the middle of an even-column spread. Off = no
                           // shadow; the gap between the pages stays `gutter` either way.
    lineHeight: 1.62,
    fontFamily: 'serif',   // the reading font: 'serif' | 'sans' | 'site' (the page's own text
                           // font) | a CSS font-family value (one name or a list)
    fontList: ['serif', 'sans', 'site'], // "Your fonts": exactly what the Aa menu offers, in
                           // order. Same entry forms as fontFamily; see OBR.fontListOf.
    siteFonts: {},         // { '<host>': entry } — a site's own reading font, set with Aa's
                           // "Only on this site"; it wins over fontFamily there. Keyed by
                           // OBR.normalizeHost; see OBR.withSiteFont for the bound.
    columns: 2,            // columns (pages) per spread: 2, 3, or 4
    singlePageBelow: 720,  // px viewport width → fall back to one page
    transitionMs: 340,     // page-flip animation duration
    pageTurn: 'curl',      // page-flip effect: 'curl' (soft paper bend - the page slices
                           // into strips that curve as it turns) | 'book' (rigid 3D page
                           // about the spine) | 'slide' (eased translateX) | 'off'
                           // (instant). prefers-reduced-motion forces instant regardless.
                           // 'curl'/'book' fall back to 'slide' for odd / single-page
                           // layouts (no center spine to hinge on).
    readSelection: true,   // text reader: if text is selected when the reader opens, read
                           // ONLY that selection instead of the whole page (a manual override
                           // for when auto-extraction picks the wrong content). The selection
                           // is read exactly as highlighted. Off = always read the whole page.
    markdownExport: true,  // text reader: show the ⤓ Markdown action (inline or in ⋯) that
                           // saves the article as a .md file. Off = no Markdown action
                           // anywhere in the toolbar.
    printSourceUrl: true,  // print / Save as PDF: append a footer with the full source URL
                           // so the saved copy links back to the article. Off = omit it
                           // (e.g. when sharing a PDF and you'd rather not expose the URL).
    printBranding: true,   // print / Save as PDF: append a small "Open Book Reader" footer with
                           // a QR code to the project page, so a shared PDF can lead readers back
                           // to the extension. Off = no branding block.
    colophon: true,        // text reader: when you reach the END of a substantial article, show
                           // a small back-cover page ("The End" + reading stats + a quiet
                           // rate/feedback line). It fills the final spread's blank page when one
                           // exists, else forms its own back-cover spread one flip past the end —
                           // it never covers article text. Off = the article just ends.
    colophonLifetime: true, // colophon: include the lifetime line (articles finished + total
                           // reading time, per device). The line carries its own inline "hide"
                           // link that flips this off — no options-hunting needed.
    splitLongPictures: true, // text reader: cut a very long picture (at least 3:1, more than two
                           // pages tall at page width) into page-height strips read page by page
                           // (reader.js cutLongPictures). Off = it stays one picture, shrunk to a page.
    verticalText: false,   // text reader: set a Chinese or Japanese article top to bottom, lines
                           // and pages running right to left (reader.js, "Vertical text"). Other
                           // pages stay horizontal. Needs column-wrap (OBR.verticalSupported).
    verticalAsked: false,  // the welcome page's vertical-text card was answered: it never shows again
    galleryColumns: 4,     // image-gallery WALL layout: masonry column COUNT (fewer = larger images;
                           // clamped per screen so "biggest" is a 2-up grid everywhere)
    galleryOrderedCols: 2, // image-gallery ORDERED layout: columns per row (1 = single-page reading
                           // strip). The first-flip landing; independent of galleryColumns (Wall).
    galleryMinSize: 80,    // image-gallery mode: ignore images smaller than this (px)
    galleryAutoLoad: true, // image-gallery mode: progressively hydrate the page's lazy
                           // images as you near the end of the grid (prefetch). Off =
                           // only load what's already there + the manual "Load all".
    galleryAutoScrollSpeed: 60, // image-gallery mode: hands-free auto-scroll speed (px/sec).
                                // Toggle via the toolbar Auto-scroll button or the "A" key;
                                // nudge live with +/-.
    gallerySlideSeconds: 3,     // image-gallery lightbox: slideshow dwell time per image (sec).
                                // Toggle via the lightbox play button or the "A" key; nudge live
                                // with +/-. Plays once and auto-pauses on the last image.
    galleryFitWidth: false, // image-gallery lightbox: fit a tall page to the WIDTH (fills across +
                            // scrolls down) instead of shrinking the whole page to fit the viewport
                            // — for reading manga/comic/scan pages one at a time. Toggle in the lightbox.
    galleryOtherVideos: 'mute', // image-gallery grid: what the tile videos already playing do when
                            // another one starts — 'mute' (keep playing, one is heard), 'pause',
                            // or 'play' (keep playing with sound). Close and the big view pause all.
    galleryVideoNext: false, // image-gallery lightbox: when a video ends, play the next one (pictures
                             // are skipped). Toggle in the lightbox, which remembers it.
    galleryVideoRate: 1,     // image-gallery: playback speed, volume and mute of EVERY video, in the
    galleryVideoVolume: 1,   // grid and the lightbox. Set from any player's own controls (the speed
    galleryVideoMuted: false, // also from the lightbox menu); gallery.js "one setting for every video".
    galleryHideAvatars: true, // image-gallery: high-precision auto-filter that drops avatar/icon
                            // images (profile pics, emoji, badges) — detected by profile-link wrapper
                            // + avatar/gravatar/emoji class/alt/src token, NOT by size, so album art /
                            // product shots stay. Complements the manual per-site Hide (obr_hidden).
    autoGalleryMin: 10,    // toolbar-icon auto-mode: open the gallery instead of the
                           // reader when the page has >= this many images and
                           // videos (0 = off).
                           // Only the toolbar icon auto-picks; Alt+B / Alt+Shift+B stay explicit.
    autoTextMinWords: 200, // ...but a real article still wins: if the page has >= this
                           // many words in substantial prose blocks (see OBR._proseStats —
                           // live-DOM, not Readability) or in one
                           // long stretch of text (OBR._textRun), open the
                           // reader even when image-heavy (so a figure-rich long read
                           // isn't dumped into the gallery). 0 = decide by image count alone.
    autoAnchorWords: 80,   // auto-open (sentinel) text gate: besides the total-words bar,
                           // at least ONE single prose block must carry this many words
                           // (or one element a long stretch of text: OBR._textRun).
                           // A forum index can accumulate 200 words of long topic titles,
                           // but only a real post has one substantial paragraph. Not
                           // surfaced in the options UI (MVP) — documented here.
    siteRules: []          // per-site rules: [{ match: '<glob>', mode: 'text'|'images'|'auto', auto?: true }]
                           // `auto: true` = auto-open: on a page matching this rule, the
                           // registered sentinel (src/content/sentinel.js) may open the
                           // rule's mode WITHOUT a gesture once the content gate passes.
                           // Needs a per-origin host permission, granted when the flag is
                           // set (context menu / options); see OBR.originsForRule.
                           // `match` is a glob (`*` wildcard) tested against `host + pathname`,
                           // e.g. 'example.com' (whole site), 'example.com/blog/*' (a path),
                           // '*.example.com/*' (all subdomains). It overrides the toolbar-icon
                           // auto-pick (the reader/gallery still only open on a gesture). When
                           // several rules match, the MOST SPECIFIC wins (longest literal). See
                           // OBR.matchSiteRule. ONE shared chrome.storage.sync item (8KB quota)
                           // holds everything. Always read-modify-WRITE a fresh siteRules array
                           // (saveSettings shallow-merges, so a new array replaces it wholesale).
  };

  // Widest URL in an HTML srcset string (by `w`/`x` descriptor), or null if empty.
  // Tokenizes on whitespace (NOT bare commas) so URLs that legitimately contain commas —
  // data: URIs, CDN transform params like Cloudinary's `.../w_400,c_fill/...` — aren't
  // shattered. Same whitespace-anchored approach the vendored Readability uses
  // (REGEXPS.srcsetUrl). Shared by reader.js (lazy-image rescue) and gallery.js (collection
  // + full-res variant) so both parse srcset identically.
  function srcsetCandidates(srcset) {
    const out = [], re = /(\S+)(\s+[\d.]+[wx])?(\s*(?:,|$))/g;
    let m;
    while (srcset && (m = re.exec(srcset)) !== null) out.push({ url: m[1], d: m[2] ? m[2].trim() : '' });
    return out;
  }
  OBR.bestFromSrcset = function (srcset) {
    let best = null, bestScore = -1;
    for (const c of srcsetCandidates(srcset)) {
      let score = 1;
      if (c.d.endsWith('w')) score = parseFloat(c.d) || 1;
      else if (c.d.endsWith('x')) score = (parseFloat(c.d) || 1) * 1000;
      if (score > bestScore) { bestScore = score; best = c.url; }
    }
    return best;
  };
  // The candidates a srcset lists as at least `px` pixels wide, narrowest first.
  OBR.srcsetFrom = (srcset, px) => srcsetCandidates(srcset).filter((c) => c.d.endsWith('w') && parseFloat(c.d) >= px)
    .sort((a, b) => parseFloat(a.d) - parseFloat(b.d)).map((c) => c.url);
  // Every candidate URL in a srcset, in order, by the same tokenizing.
  OBR.srcsetUrls = (srcset) => srcsetCandidates(srcset).map((c) => c.url);

  // Lazy attributes advertise real image URLs even when a CDN path has no file extension.
  // Candidate enumeration is shared; each mode keeps its own hydration/selection policy.
  OBR.LAZY_IMAGE_ATTRS = ['data-src', 'data-lazy-src', 'data-original'];
  OBR.LAZY_IMAGE_SRCSET_ATTRS = ['data-srcset', 'data-lazy-srcset'];
  OBR.lazyImageUrls = (img) => [
    ...OBR.LAZY_IMAGE_ATTRS.map((n) => (img.getAttribute(n) || '').trim()).filter(Boolean),
    ...OBR.LAZY_IMAGE_SRCSET_ATTRS.flatMap((n) => OBR.srcsetUrls(img.getAttribute(n) || '')),
  ];

  // Placeholder recovery shared by the reader's hydration and the gallery's collection, so both
  // modes recover the same pictures from a page whose own lazy loader has not run.
  // A bare image URL token (absolute, protocol-relative, or relative path), close to the shape
  // Readability's own _fixLazyImages recognises; it also takes anything after the extension,
  // which OBR._imageUrls matches with its own wider pattern.
  OBR.IMAGE_URL_RE = /^\S+\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]\S*)?$/i;
  // Generic placeholder / decoy signals (not tied to any one site): data URIs,
  // 1x1 / blank / spacer pixels, "loading" spinners, and anti-adblock bait.
  OBR.DECOY_URL_RE = /^data:|\b(?:blank|spacer|placeholder|loading|pixel|transparent|grey|gray|default|1x1)\b|ad-?blo/i;
  // A srcset's widest candidate, or null when that candidate is a placeholder.
  OBR.realSrcset = (v) => { const u = OBR.bestFromSrcset(v); return u && !OBR.DECOY_URL_RE.test(u) ? u : null; };
  // The real URL an <img>'s own srcset offers, else a sibling <source srcset> in its <picture>
  // (the responsive pattern whose <img> holds only a grey placeholder).
  OBR.srcsetImageUrl = (img) => {
    const own = OBR.realSrcset(img.getAttribute('srcset'));
    if (own) return own;
    const pic = img.closest('picture');
    if (pic) for (const s of pic.querySelectorAll('source[srcset]')) {
      const u = OBR.realSrcset(s.getAttribute('srcset'));
      if (u) return u;
    }
    return null;
  };
  // The real URL of an <img> with nothing real to show, kept in an attribute whose name no lazy
  // convention fixes (data-echo, data-actualsrc, a forum's file=): the first attribute other than
  // src/alt holding a bare image URL that is not itself a decoy. Scanning, rather than naming,
  // also gets past a page that orders an anti-adblock decoy ahead of the real URL. Beside a real
  // src, srcset or <picture> source such an attribute is a thumbnail or a zoom variant, never the
  // missing picture, so it then yields null.
  OBR.attrImageUrl = (img) => {
    const src = (img.getAttribute('src') || '').trim();
    if (src && !OBR.DECOY_URL_RE.test(src)) return null;
    if (OBR.srcsetImageUrl(img)) return null;
    for (const at of img.attributes) {
      if (at.name === 'src' || at.name === 'alt') continue;
      const v = (at.value || '').trim();
      if (OBR.IMAGE_URL_RE.test(v) && !OBR.DECOY_URL_RE.test(v)) return v;
    }
    return null;
  };

  // Mode-switch glyphs shared by the reader and gallery toolbars (an open book + a framed
  // picture). Defined once here — settings.js loads before both engines — so the two stay
  // visually identical instead of carrying byte-for-byte copies that can drift apart.
  OBR.ICONS = {
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4h6a3 3 0 0 1 3 3v13a2.5 2.5 0 0 0-2.5-2H2z"/><path d="M22 4h-6a3 3 0 0 0-3 3v13a2.5 2.5 0 0 1 2.5-2H22z"/></svg>',
    images: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="m21 15-5-5L5 21"/></svg>',
    // Corners out / corners in: the full-screen button's two states.
    fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
    fullscreenExit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>',
  };

  // Round-trip a message to the service worker. Resolves the reply, or null when there is none:
  // no worker, a dead extension context, a closed channel, or a test harness without one.
  OBR.sendSW = function (msg) {
    return new Promise((resolve) => {
      try {
        if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage(msg, (resp) => {
            void chrome.runtime.lastError; // swallow "no receiver" in tests
            resolve(resp || null);
          });
        } else resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  };

  /* Retrying across the worker's death.
   *
   * A permission prompt is a human pause; an MV3 worker idles out at ~30s and takes the
   * sendResponse channel of the request that opened the prompt down with it, so sendSW
   * resolves null while the prompt is still on screen. A null there means "ask again",
   * NOT "failed" — the grant, if the user gives one, outlives every worker.
   *
   * So re-send the same request with `noPrompt`, which tells the worker to answer from
   * permission state and never open a second popup: it replies {pending:true} until the
   * grant lands, then runs the download and answers down that live channel. The page is
   * the only thing that has to remember the request, and it was never at risk. */

  // Bounded because the caller is busy (its buttons do nothing) while this runs — long enough
  // to read a prompt and decide, short enough not to strand someone who walked away.
  const PERM_WAIT_MS = 120000;
  const PERM_POLL_MS = 2000;

  // Resolves the SW's real answer, or null if the wait ran out. `msg` is re-sent verbatim,
  // so each caller carries its own payload — parallel single-image downloads can't collide.
  OBR.retryUntilAnswered = async function (msg) {
    const deadline = Date.now() + PERM_WAIT_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, PERM_POLL_MS));
      const resp = await OBR.sendSW(Object.assign({}, msg, { noPrompt: true }));
      if (resp && !resp.pending) return resp;   // granted and finished, or a real denial
    }
    return null;
  };

  /* Pictures packed into a file, by the gallery's ZIP and the reader's EPUB, in two steps.
   *
   * First the permission, over every remote picture at once and fetching nothing: it is the one send
   * that can open the prompt, so the only one whose silence can mean a human is still deciding.
   * `onWait` runs when that happens. Resolves the worker's answer ({ok} or {denied}), or null
   * when the wait ran out. */
  const webPicture = (url) => /^https?:/i.test(url);
  OBR.askForPictures = async function (urls, onWait) {
    const remote = urls.filter(webPicture);
    if (!remote.length) return { ok: true };
    const ask = { type: 'obr-fetch-bytes', urls: remote, askOnly: true };
    const resp = await OBR.sendSW(ask);
    if (resp) return resp;
    onWait();
    return OBR.retryUntilAnswered(ask);
  };

  // Then the pictures, each remote one in its own message, FETCH_LANES at a time: Chrome refuses an extension
  // message over 64 MiB, so a selection sent back as one reply never arrives past about 48 MB.
  // Resolves what `use(bytes, url, type)` made of each picture, in order, or null for one that did not
  // arrive or that `use` threw on. These sends never prompt, so one with no answer is that picture
  // failing, never a wait. Past OBR.ZIP_MAX_BYTES it stops and marks the list `tooLarge`: an
  // archive is built in this page's memory, about three copies of the selection at once, and
  // zip.js is not ZIP64, so a far larger one would crash the tab or wrap past 4 GiB into a broken
  // file.
  function fromBase64(b64) {
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  // The second try, for a picture its site refused the worker: some picture hosts turn away a
  // request that names no page (no Referer), and a worker's never does. A fetch from here names
  // the page, as its <img> did, and needs the host to let any page read the file (CORS). Only when
  // the site itself said no: a "no" to the prompt, or an address the worker will not touch, is not
  // gone around, so a reply that a redirect brought from another host is thrown away. It gives up
  // when nothing has arrived for PAGE_FETCH_MS, the body included: the caller's button is dead
  // until the last picture has an answer. A slow line that keeps moving is waited for.
  OBR.PAGE_FETCH_MS = 30000;
  const NO_REPLY = new Error('no reply');
  OBR.readFromPage = async function (url, budget) {
    const stop = new AbortController();
    let timer, body;
    const cancel = () => {
      stop.abort();
      if (body) body.cancel().catch(() => {});
    };
    budget?.signal.addEventListener('abort', cancel);
    const wait = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), OBR.PAGE_FETCH_MS); };
    wait();
    try {
      const res = await fetch(url, { credentials: 'omit', signal: stop.signal })
        .catch((e) => { throw stop.signal.aborted ? NO_REPLY : e; });
      const type = res.headers.get('content-type') || '';
      if (!res.ok || /^text\/html/i.test(type)) throw new Error('refused: ' + res.status);
      if (hostOf(res.url) !== hostOf(url)) throw new Error('answered by another host');
      body = res.body.getReader();
      const parts = [];
      for (;;) {
        wait();
        const { done, value } = await body.read();
        if (budget?.signal.aborted) throw budget.signal.reason;
        if (done) break;
        budget?.charge(value.byteLength);
        parts.push(value);
      }
      return { bytes: new Uint8Array(await new Blob(parts).arrayBuffer()), type };
    } finally {
      clearTimeout(timer);
      budget?.signal.removeEventListener('abort', cancel);
    }
  };
  const hostOf = (url) => { try { return new URL(url, document.baseURI).hostname; } catch (e) { return ''; } };
  // The sites this page keeps its own address from, by a referrer policy on the page or on one of
  // their pictures. A request from here would give it away, in its Origin header if not in its
  // Referer, so they get no second try. Returns whether `host` is one.
  function sitesKeptFrom() {
    const hides = (policy, host) => /^(no-referrer|never)$/i.test(policy.trim())
      || (/^same-origin$/i.test(policy.trim()) && host !== location.hostname);
    const page = Array.from(document.querySelectorAll('meta[name="referrer" i]'), (m) => m.content).pop() || '';
    const hosts = new Set();
    document.querySelectorAll('img[referrerpolicy]').forEach((img) => {
      for (const url of [img.currentSrc || img.src, ...OBR.lazyImageUrls(img)].filter(Boolean)) {
        if (hides(img.referrerPolicy, hostOf(url))) hosts.add(hostOf(url));
      }
    });
    return (host) => hides(page, host) || hosts.has(host);
  }
  const FETCH_LANES = 5;
  OBR.ZIP_MAX_BYTES = 500 * 1024 * 1024;
  OBR.fetchPictures = async function (urls, use) {
    const out = new Array(urls.length).fill(null);
    const keptFrom = sitesKeptFrom();
    const silent = new Set(); // sites that sent a request from here no reply at all: asked once, not once per picture
    // All lanes spend the same budget. Stop in-flight page reads before a
    // second copy of an oversized picture is assembled from its chunks.
    const overflow = new AbortController();
    let next = 0, remaining = OBR.ZIP_MAX_BYTES;
    const budget = {
      signal: overflow.signal,
      charge(size) {
        remaining -= size;
        if (remaining < 0) {
          overflow.abort();
          throw overflow.signal.reason;
        }
      },
    };
    const lane = async () => {
      while (next < urls.length && !budget.signal.aborted) {
        const i = next++, url = urls[i];
        const host = hostOf(url);
        try {
          let picture;
          if (webPicture(url)) {
            const resp = await OBR.sendSW({ type: 'obr-fetch-bytes', urls: [url], noPrompt: true });
            if (budget.signal.aborted) return;
            const r = resp && resp.results && resp.results[0];
            if (r && r.ok) {
              picture = { bytes: fromBase64(r.b64 || '') };
              budget.charge(picture.bytes.length);
            } else if (r && r.refused && !keptFrom(host) && !silent.has(host)) picture = await OBR.readFromPage(url, budget);
            else continue;
          } else if (/^(data:image\/|blob:)/i.test(url)) {
            picture = await OBR.readFromPage(url, budget);
          } else continue;
          const { bytes, type } = picture;
          if (budget.signal.aborted) return;
          if (!bytes.length) continue; // an empty file is no picture
          out[i] = await use(bytes, url, type);
        } catch (e) { // refused, out of time, or no picture in it: null
          if (e === NO_REPLY) silent.add(host);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_LANES, urls.length) }, lane));
    out.tooLarge = budget.signal.aborted;
    return out;
  };

  // Full screen for both reading overlays (each toolbar's button; F in the reader). The PAGE goes
  // full screen, never an overlay host: both hosts sit under <html>, so the Text ⇄ Images switch
  // keeps it, and the page-level banner and chips stay on screen. Each engine's video checks read
  // its own shadow root's fullscreenElement, which this leaves null.
  OBR.isFullscreen = () => document.fullscreenElement === document.documentElement;
  // The browser's OWN full screen (the green button, Ctrl+Cmd+F, F11) belongs to the window, not
  // the page: document.fullscreenElement stays null in it and document.exitFullscreen cannot
  // leave it. Only the worker can read or change a window (chrome.windows, no permission), so the
  // page keeps the worker's last answer. A window goes in and out of full screen with a resize,
  // so each engine asks again on resize, on fullscreenchange and on open. A null answer (worker
  // unreachable, test harness) keeps the last value. Both survive a re-run of this file (the
  // sentinel's injection runs it again in a world where an engine is open).
  OBR._winFs = OBR._winFs === true;
  // The window's state before full screen, as last seen while an overlay was open. The worker
  // restores it on the way out: windows.update to 'normal' un-maximizes a maximized window.
  OBR._winPrior = OBR._winPrior === 'maximized' ? 'maximized' : 'normal';
  function noteWindow(r) {
    if (!r || typeof r.state !== 'string') return;
    if (r.state === 'normal' || r.state === 'maximized') OBR._winPrior = r.state;
    // During the page's own full screen the window reports 'fullscreen' too, so the answer cannot
    // tell whether the browser's is under it: keep the last value, and ask again once it ends.
    if (!document.fullscreenElement) OBR._winFs = r.state === 'fullscreen';
  }
  // sync draws the engine's button: now from what is known, again once the worker answers.
  OBR.refreshWindowFs = function (sync) {
    sync();
    return OBR.sendSW({ type: 'obr-window' }).then((r) => { noteWindow(r); sync(); });
  };
  OBR.toggleFullscreen = function (sync) {
    const refused = (e) => { try { console.warn('[OpenBookReader] full screen refused: ' + e.message); } catch (_) { /* */ } };
    if (OBR.isFullscreen()) return void document.exitFullscreen().catch(refused);
    if (OBR._winFs) {
      return void OBR.sendSW({ type: 'obr-window', exitFullscreen: true, restore: OBR._winPrior })
        .then((r) => {
          if (!r) refused({ message: 'the service worker did not answer' });
          noteWindow(r);
          if (sync) sync();
        });
    }
    document.documentElement.requestFullscreen().catch(refused);
  };
  // A user's close (✕, Esc, the toolbar icon) ends it too; a mode switch does not. Pure DOM, so the
  // orphaned-context teardowns can call it.
  OBR.leaveFullscreen = function () {
    if (OBR.isFullscreen()) document.exitFullscreen().catch(() => {});
  };
  // Full screen by either route: the page's own, or the browser's.
  OBR.inFullscreen = () => OBR.isFullscreen() || OBR._winFs;
  // How long an overlay's floating bars stay up before auto-hiding. Touch gets longer: a mouse
  // brings them back at the window's edge, a finger has no hover and pays a whole extra gesture
  // for every dismissal it did not mean.
  OBR.CHROME_HIDE_MS = 2200;
  OBR.CHROME_HIDE_TOUCH_MS = 5000;
  // Point a toolbar button at the current state. The label carries the state (no aria-pressed:
  // a toggle whose name also flips reads as "Exit full screen, pressed"). Hidden where the page
  // cannot go full screen (an iframe without allowfullscreen, a Permissions-Policy that forbids it).
  // The reader passes its own keys: their (F) hint takes each locale's own parentheses.
  OBR.syncFullscreenBtn = function (btn, enterKey, exitKey) {
    if (!btn) return;
    const on = OBR.inFullscreen();
    const label = OBR.t(on ? exitKey || 'fullscreenExit' : enterKey || 'fullscreenEnter');
    btn.hidden = !document.fullscreenEnabled;
    btn.innerHTML = on ? OBR.ICONS.fullscreenExit : OBR.ICONS.fullscreen;
    btn.title = label;
    btn.setAttribute('aria-label', label);
  };

  // Create an overlay host element with an open Shadow root (the build prologue both engines
  // share). Open mode so Playwright can pierce it in tests — and, load-bearing for users, so
  // the browser's built-in translator can reach the reader's text and translate it in place.
  // Returns { host, root }.
  OBR.makeShadowHost = function (id) {
    const host = document.createElement('div');
    host.id = id;
    document.documentElement.appendChild(host);
    return { host, root: host.attachShadow({ mode: 'open' }) };
  };

  // Lock with logical properties where available. Overwriting a physical
  // axis can destroy an unresolved overflow:var(...) that CSSOM can't read
  // back once the page overrides just one axis. Keep edits made under the lock.
  OBR.lockPageScroll = function () {
    const style = document.documentElement.style;
    const logical = CSS.supports('overflow-block', 'hidden');
    const axes = logical ? ['overflow-inline', 'overflow-block'] : ['overflow-x', 'overflow-y'].filter((key) =>
      // A pending longhand with no readable shorthand cannot be put back.
      style.overflow || style.getPropertyValue(key) || !Array.from(style).includes(key));
    const priority = logical ? 'important' : '';
    const read = (key) => [key, style.getPropertyValue(key), style.getPropertyPriority(key)];
    const saved = !logical && style.overflow ? [read('overflow')] : axes.map(read);
    for (const key of axes) style.setProperty(key, 'hidden', priority);
    return () => {
      const edits = axes.map(read).filter(([, value, level]) => value !== 'hidden' || level !== priority);
      if (edits.length === axes.length) return;
      for (const declaration of [...saved, ...edits]) style.setProperty(...declaration);
    };
  };

  // An overlay covers the page visually, but the page's last button still owns Enter
  // until focus moves. Restore the actual control (including one inside an open shadow)
  // without undoing either engine's page-scroll sync.
  OBR.focusOverlay = function (surface) {
    let previous = document.activeElement;
    while (previous?.shadowRoot?.activeElement) previous = previous.shadowRoot.activeElement;
    surface.tabIndex = -1;
    surface.focus({ preventScroll: true });
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  };

  // Tab stays on the frontmost surface. Find the next usable control lazily: a gallery
  // can have thousands of buttons, and the reader has links on other spreads.
  OBR.tabWithin = function (e, scope, inView) {
    e.preventDefault();
    e.stopPropagation();
    const controls = Array.from(scope.querySelectorAll('button, input, select, textarea, a[href], summary, video[controls], audio[controls], [tabindex], [contenteditable="true"]'));
    const n = controls.length;
    let i = controls.indexOf(scope.getRootNode().activeElement);
    if (i < 0 && e.shiftKey) i = n;
    for (let left = n; left > 0; left--) {
      i = (i + (e.shiftKey ? -1 : 1) + n) % n;
      const el = controls[i];
      if (el.tabIndex < 0 || el.matches(':disabled') || el.closest('[inert], [hidden]')) continue;
      if (!el.getClientRects().length || getComputedStyle(el).visibility !== 'visible' || (inView && !inView(el))) continue;
      el.focus({ preventScroll: !!inView });
      return;
    }
  };

  // The page-scroll helpers both engines use to put the page where the overlay was on close.
  // Is `el` cut off by an ancestor that clips without scrolling — a collapsed "Read more" box,
  // a carousel? Its box is real, so a height test cannot see it, but neither can the user.
  const clips = (v) => v === 'hidden' || v === 'clip';
  const scrolls = (v) => v === 'auto' || v === 'scroll';
  OBR._clipped = function clipped(el) {
    const r = el.getBoundingClientRect();
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const o = getComputedStyle(a);
      // A box that scrolls can bring `el` into view, so past it only the box's own clipping
      // counts — an app shell (a hidden body around a scrolling article) would otherwise clip
      // every paragraph scrolled out of the article box.
      if (scrolls(o.overflowY) || scrolls(o.overflowX)) return clipped(a);
      if (!clips(o.overflowX) && !clips(o.overflowY)) continue;
      const ar = a.getBoundingClientRect();
      if (clips(o.overflowY) && (r.bottom <= ar.top || r.top >= ar.bottom)) return true;
      if (clips(o.overflowX) && (r.right <= ar.left || r.left >= ar.right)) return true;
    }
    return false;
  };

  // Pinned to the screen (a sticky or fixed header): always on screen, so it says nothing about
  // where the page is. A box that scrolls the element vertically ends the walk: inside a fixed
  // app shell or a scrolling modal it moves like page content. The body is never a pin, since
  // pinning it is how a site locks its own scroll.
  OBR._pinned = function (el) {
    for (let a = el; a && a !== document.documentElement && a !== document.body; a = a.parentElement) {
      const o = getComputedStyle(a);
      if (a !== el && (o.overflowY === 'auto' || o.overflowY === 'scroll') && a.scrollHeight > a.clientHeight) return false;
      if (o.position === 'fixed' || o.position === 'sticky') return true;
    }
    return false;
  };

  // Every URL an <img> answers to, absolute: what it shows, its src and srcset, its <picture>'s
  // sources, and every attribute holding an image URL or a srcset. The reader's copy of a picture
  // can take its src from any of them: hydrateLazyImages rescues one, then Readability's lazy pass
  // copies EVERY image-like attribute into src on a class="lazy" image, the last one winning
  // (WordPress puts data-orig-file / data-medium-file / data-large-file on each). Inline data is
  // left out: a placeholder pixel is shared by every image waiting to load.
  const IMAGE_ATTR_RE = /^\S+\.(?:jpe?g|png|webp|gif|avif|bmp)\S*$/i;
  const SRCSET_ATTR_RE = /\.(?:jpe?g|png|webp|gif|avif)\S*\s+\d/i;
  OBR._imageUrls = function (img) {
    const out = new Set();
    const add = (u) => {
      u = (u || '').trim();
      if (!u || /^data:/i.test(u)) return;
      try { out.add(new URL(u, document.baseURI).href); } catch (e) { /* not a URL */ }
    };
    const sets = [img.getAttribute('srcset')];
    add(img.currentSrc);
    add(img.getAttribute('src'));
    OBR.lazyImageUrls(img).forEach(add);
    for (const at of img.attributes) {
      const v = (at.value || '').trim();
      if (IMAGE_ATTR_RE.test(v)) add(v);
      else if (SRCSET_ATTR_RE.test(v)) sets.push(v);
    }
    const pic = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null;
    if (pic) for (const s of pic.querySelectorAll('source[srcset]')) sets.push(s.getAttribute('srcset'));
    for (const s of sets) if (s) OBR.srcsetUrls(s).forEach(add);
    return out;
  };

  // Scroll the page so `el` sits at the top of the viewport, or the point `dy` px down it. Only
  // the window and boxes that scroll are moved: content inside its own scroll box still follows,
  // while a box that clips (a collapsed "Read more", a carousel) keeps the offset the page gave
  // it. Instant, so a site's smooth scroll-behavior cannot leave a measurement of the page
  // mid-animation.
  OBR._revealOnPage = function (el, dy) {
    const down = dy || 0;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const oy = getComputedStyle(a).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && a.scrollHeight > a.clientHeight) {
        a.scrollTo({ top: a.scrollTop + el.getBoundingClientRect().top + down - a.getBoundingClientRect().top, behavior: 'instant' });
      }
    }
    // The site's own scroll-padding-top is how it says "my sticky header is this tall".
    const pad = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top + down - pad, behavior: 'instant' });
  };

  // The cue both engines play when an open lands where the page was: what the page had scrolled
  // past dims, holds, then fades back, while its screen and everything after stay as they are.
  // `still` (reduced motion) holds the dim and drops it at once.
  OBR.SPOT_MS = 2200;
  OBR._spotFade = (prop, dim, full, still) => still
    ? [{ [prop]: dim }, { [prop]: dim }]
    : [{ [prop]: dim }, { [prop]: dim, offset: 0.45, easing: 'ease-out' }, { [prop]: full }];

  // Apply a stylesheet to a Shadow root via Constructable Stylesheets, so strict-CSP sites
  // (style-src) can't block the overlay's CSS. Replaces the per-engine applyStylesheet().
  OBR.adoptStyles = function (root, cssText) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    root.adoptedStyleSheets = [sheet];
  };

  // Hand a Blob to the browser as a download — the gallery's ZIP and the reader's Markdown.
  // No `downloads` permission: a plain <a download> click. The anchor is NEVER attached to
  // the page. A blob URL minted by a content script belongs to the PAGE's origin, so an
  // element carrying it in the page's light DOM hands page script a readable handle on the
  // bytes for as long as the URL lives — and a ZIP holds bytes the worker fetched with host
  // permissions the page does not have. A detached click downloads identically in Chromium
  // (both halves are pinned by tests/gallery.spec.js).
  OBR.saveBlob = function (blob, name) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 10000);
  };

  // Where "Report a problem" emails go. This is the ONLY developer-facing channel and
  // it is USER-INITIATED — see OBR.reportBroken. The address (and its Gmail label) live in
  // .meta/feedback.json.
  OBR.FEEDBACK_EMAIL = 'studio.peach.go+open-book-reader@gmail.com';

  // The extension version, or 'unknown' outside an extension context (test harness / proxy,
  // where chrome.runtime.getManifest is absent).
  OBR.version = function () {
    try {
      if (globalThis.chrome && chrome.runtime && chrome.runtime.getManifest)
        return chrome.runtime.getManifest().version || 'unknown';
    } catch (e) { /* not in an extension context */ }
    return 'unknown';
  };

  // The diagnostic block shared by the mailto and the report page. PURE — no side effects — so
  // it can be unit-tested. The `[feedback-meta v1]` marker is a machine-readable tail the
  // developer's feedback tooling reads: an unchanged placeholder line, a `---` divider, a
  // human-readable metadata block, then the marker + a one-line JSON that IS this object.
  // ctx: { source, mode, imageCount?, proseWords? }. The page URL is stripped to origin+pathname
  // (no query/hash) so session tokens can't leak even into a user-reviewed draft.
  // The ONE rule for what a page address may carry when it leaves the device — the report
  // page and the uninstall survey's "report the problem site" both go through it.
  OBR._reportPageUrl = function (src) {
    try {
      const u = new URL(src);
      // Allowlist the two schemes where origin+pathname IS a strip. Everywhere else it is the
      // opposite: for file: the pathname is the user's whole local path, for data: it is the
      // entire page payload, and for blob: it repeats the origin — so the "no session tokens can
      // leak" guarantee above silently inverts into mailing someone their own filesystem. The
      // scheme alone is all such a page can safely say, and it still tells them apart in triage.
      // Keyed on the PROTOCOL, never on `origin`: Chrome reports "file://" for a local file where
      // Node reports "null", so an origin-string test passes in a unit harness and leaks in the
      // browser (tests/extension-load.spec.js runs this one in a real service worker for exactly
      // that reason).
      return /^https?:$/.test(u.protocol)
        ? u.origin + u.pathname
        : (u.protocol === 'file:' ? '(local file)' : '(' + u.protocol.replace(':', '') + ' URL)');
    } catch (e) { return String(src || '').split(/[?#]/)[0]; }
  };

  // The worker keeps a report's diagnostics in storage.session under this plus a random id, for the
  // report page to pick up (openReportPage in background.js, report.js).
  OBR.REPORT_PREFIX = 'obr_report_';
  // The same for what a permission window asks (openPermPopup in background.js, permission.js).
  OBR.PERM_PREFIX = 'obr_perm_';

  OBR._buildReportMeta = function (ctx) {
    ctx = ctx || {};
    // ctx.pageUrl overrides the ambient location: the service worker builds this too (the
    // context-menu "report this page" entry, which must work with no content script alive),
    // and there `location` is the WORKER's own chrome-extension:// URL.
    const pageUrl = OBR._reportPageUrl(ctx.pageUrl || (globalThis.location ? location.href : 'about:blank'));

    const meta = {
      app: 'open-book-reader',
      version: OBR.version(),
      build: OBR.version(),
      platform: 'chrome',
      locale: (globalThis.navigator && navigator.language) || 'unknown',
      reportSource: ctx.source || 'unknown',
      mode: ctx.mode || 'unknown',
      pageUrl: pageUrl,
    };
    if (typeof ctx.imageCount === 'number') meta.imageCount = ctx.imageCount;
    if (typeof ctx.proseWords === 'number') meta.proseWords = ctx.proseWords;
    // The reader's own verdict on whether it is actually the thing on screen (reader.js
    // paintCheck), or the worker's on why it never ran at all. This is what turns "it doesn't
    // work on this site" into a report that names the cause — no reproduction needed.
    const fail = ctx.failure || (OBR._paintCheck && OBR._paintCheck.state !== 'ok' ? OBR._paintCheck : null);
    if (fail) meta.failure = fail;
    return meta;
  };

  OBR._buildReportMailto = function (ctx) {
    const meta = OBR._buildReportMeta(ctx);
    const pageUrl = meta.pageUrl;
    let host = '';
    try { host = new URL(pageUrl).hostname; } catch (e) { /* */ }

    // EXACT literal the developer's feedback tooling drops when left unchanged — do not reword.
    const PLACEHOLDER = '[Please describe the issue or feedback here]';
    const lines = [
      PLACEHOLDER, '', '---',
      'App: ' + meta.app,
      'Version: ' + meta.version,
      'Platform: ' + meta.platform,
      'Page: ' + (pageUrl || '(unknown)'),
      'Mode: ' + meta.mode,
    ];
    if ('imageCount' in meta) lines.push('Images detected: ' + meta.imageCount);
    if ('proseWords' in meta) lines.push('Prose words: ' + meta.proseWords);
    if (meta.failure) lines.push('Failure: ' + meta.failure.state + (meta.failure.by ? ' (' + meta.failure.by + ')' : ''));
    lines.push('', '[feedback-meta v1]', JSON.stringify(meta));

    const subject = 'Open Book Reader — problem' + (host ? ' on ' + host : '');
    return 'mailto:' + OBR.FEEDBACK_EMAIL +
      '?subject=' + encodeURIComponent(subject) +
      '&body=' + encodeURIComponent(lines.join('\n'));
  };

  // Open the bundled report page so the user can choose EMAIL or a WEB FORM. The page is a
  // first-party extension page (offline-capable; diagnostics never touch a third-party page),
  // opened via the SW relay because content scripts can't call chrome.tabs.create. The form
  // path exists because a `mailto:` silently fails for users with no configured mail client.
  // USER-INITIATED throughout: the extension only OPENS the page; nothing is sent until the
  // user submits from it. Falls back to a direct mailto when messaging is unavailable (e.g.
  // the test harness or an unexpected SW gap). Triggered by the ⚠ Report button.
  OBR.reportBroken = function (ctx) {
    const meta = OBR._buildReportMeta(ctx);
    try {
      if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'obr-open-report', meta: meta }, () => { void chrome.runtime.lastError; });
        return meta;
      }
    } catch (e) { /* fall through to mailto */ }
    const url = OBR._buildReportMailto(ctx);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.style.display = 'none';
      // Attach to the top document (not a Shadow root) so the mailto handoff fires.
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      try { globalThis.open && globalThis.open(url); } catch (_) { /* no mail handler */ }
    }
    return url;
  };

  // Ask the background service worker to open the options page. Content scripts can't
  // call chrome.runtime.openOptionsPage themselves (it's SW/extension-page only), so the
  // ⚙ button in the reader/gallery relays through a message. No-op in the test harness.
  // `site` (optional): a host to focus — the options page filters its site-rules + saved-picks
  // lists to that site (with a "Show all" toggle). The reader/gallery pass the current host so
  // opening settings from a page jumps straight to that site's overrides.
  // `focus` (optional): 'font' lands on the reading-font setting (the Aa menu's More fonts).
  OBR.openOptions = function (site, focus) {
    try {
      if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'obr-open-options', site: site || '', focus: focus || '' }, () => { void chrome.runtime.lastError; });
      }
    } catch (e) { /* messaging unavailable */ }
  };

  // Normalize a host (or URL) to a stable key: lowercase, strip leading "www.".
  OBR.normalizeHost = function (h) {
    try { h = new URL(String(h).includes('://') ? h : 'http://' + h).hostname; } catch (e) { /* bare host */ }
    return String(h).toLowerCase().replace(/^www\./, '');
  };

  // Normalize a site-rule pattern: lowercase + www-strip the HOST part, keep the path as
  // typed (matching is case-insensitive anyway, but display reads cleaner).
  OBR.normalizePattern = function (p) {
    p = String(p).trim();
    if (!p) return '';
    const slash = p.indexOf('/');
    const host = (slash === -1 ? p : p.slice(0, slash)).toLowerCase().replace(/^www\./, '');
    return host + (slash === -1 ? '' : p.slice(slash));
  };

  // Best-guess a PATH-scoped rule pattern from a full page URL — for the context menu's
  // "Auto-open on pages like this…" (the user reviews/edits it in Options before it saves, so
  // an imperfect guess is fine). Rules of thumb, in order:
  //  - a script/file endpoint (…/viewtopic.php?t=1) keeps the file so every topic matches but
  //    the index (…/viewforum.php) doesn't — path-less sites like phpBB route through one path;
  //  - a clean nested path (/forum/topic/123) drops the last, page-specific segment → /forum/topic/*
  //    so sibling pages match;
  //  - a root or single-segment path has no section to scope to → fall back to the whole host.
  OBR._pathPatternForUrl = function (url) {
    try {
      const u = new URL(url);
      const host = OBR.normalizeHost(u.hostname);
      const segs = (u.pathname || '/').split('/').filter(Boolean);
      if (!segs.length) return host;
      if (/\.[a-z0-9]{1,8}$/i.test(segs[segs.length - 1])) return host + u.pathname + '*';
      if (segs.length >= 2) return host + '/' + segs.slice(0, -1).join('/') + '/*';
      return host;
    } catch (e) { return ''; }
  };

  // The context-menu id → action mapping, as a PURE descriptor, so the dispatch in background.js
  // is a thin switch and the mapping itself is unit-testable — a wrong mode (e.g. obr-def-images
  // → 'text') surfaces in a test instead of only under a manual right-click. 'open' = one-shot
  // open now (Band 1); 'configure' = set the site's default view (Band 2); the rest name their
  // side effect. Returns null for ids we don't handle (separators, the parent item).
  OBR._menuAction = function (id) {
    switch (id) {
      case 'obr-open-text': return { do: 'open', mode: 'text' };
      case 'obr-open-images': return { do: 'open', mode: 'images' };
      case 'obr-open-auto':
      case 'obr-open': return { do: 'open', mode: 'auto' };
      case 'obr-def-text': return { do: 'configure', mode: 'text' };
      case 'obr-def-images': return { do: 'configure', mode: 'images' };
      case 'obr-def-auto': return { do: 'configure', mode: 'auto' };
      case 'obr-rule-clear': return { do: 'clear' };
      case 'obr-rule-auto': return { do: 'enable-auto' };
      case 'obr-rule-auto-url': return { do: 'auto-url' };
      case 'obr-rule-auto-stop': return { do: 'stop-auto' };
      case 'obr-open-options': return { do: 'options' };
      case 'obr-report-page': return { do: 'report' };
      default: return null;
    }
  };

  // What "Configure Default → <mode>" should WRITE for a site, given its current rule (or null).
  // Reader/Gallery just set the mode. "Smart pick" (mode 'auto') with auto-open OFF CLEARS the
  // rule — smart pick IS the global default, so leaving a no-op {mode:'auto'} would only add
  // menu noise ("Clear rule"/"Current selection") for a site with no real preference. With
  // auto-open ON we keep the rule at mode 'auto' (auto-open + smart-pick view). Returns
  // { mode } to upsert, or { clear: true } to remove the whole-site rule.
  OBR._configureDefaultAction = function (prevRule, mode) {
    if (mode !== 'auto') return { mode: mode };
    if (prevRule && prevRule.auto === true) return { mode: 'auto' };
    return { clear: true };
  };

  // Compile a glob (`*` = any run of chars) into an anchored, case-insensitive RegExp over
  // a `host + pathname` target. A pattern with no "/" is a whole-site rule, so it also
  // matches any path under that host (the trailing "(?:/.*)?"). The host is www-stripped to
  // match the www-stripped target (so a stray "www." in a hand-edited pattern still works).
  function globToRegExp(pattern) {
    try {
      let p = String(pattern).trim().toLowerCase().replace(/^www\./, '');
      // A leading "*." (subdomain wildcard) ALSO matches the apex, mirroring Chrome's
      // "*.example.com" match-pattern semantics (which includes example.com itself). So a
      // "*.example.com/*" rule fires on example.com and www.example.com too — not only on
      // dotted subdomains — keeping it consistent with the origin permission originsForRule()
      // grants for it (auto-open registers the sentinel on the apex/www as well, and the
      // target host is www-stripped before matching, so it arrives here as the bare apex).
      let sub = '';
      if (p.startsWith('*.')) { sub = '(?:[^/]*\\.)?'; p = p.slice(2); }
      const esc = p.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*');
      const tail = p.indexOf('/') === -1 ? '(?:/.*)?' : '';
      return new RegExp('^' + sub + esc + tail + '$');
    } catch (e) { return null; }
  }

  // The most-specific site rule OBJECT matching `url`, or null if none match.
  // Specificity = literal length of the pattern (wildcards removed); longest wins.
  // The auto-open paths need the whole rule (its `auto` flag and exact `match`, e.g.
  // for the chip's "stop auto-opening"), so this returns the entry itself;
  // OBR.matchSiteRule below stays the mode-only wrapper every older call site uses.
  OBR.matchSiteRuleEx = function (url, rules) {
    if (!Array.isArray(rules) || !rules.length) return null;
    let target;
    try {
      const u = new URL(url);
      target = (OBR.normalizeHost(u.hostname) + u.pathname).toLowerCase();
    } catch (e) { return null; }
    let best = null, bestScore = -1;
    for (const r of rules) {
      if (!r || !r.match || !r.mode) continue;
      const re = globToRegExp(r.match);
      if (re && re.test(target)) {
        const score = String(r.match).trim().replace(/\*/g, '').length;
        if (score > bestScore) { bestScore = score; best = r; }
      }
    }
    return best;
  };

  // Pick the MODE of the most-specific site rule matching `url`, or null if none match.
  OBR.matchSiteRule = function (url, rules) {
    const r = OBR.matchSiteRuleEx(url, rules);
    return r ? r.mode : null;
  };

  // Map a site-rule glob to the Chrome origin match patterns a sentinel registration (or a
  // permissions.request) needs to cover it. Origins are HOST-scoped — the path part of a
  // rule is enforced by the sentinel's own rule check, not the grant. Returns [] when the
  // host part can't form a valid match pattern (a mid-host `*`, an empty host): callers
  // MUST treat [] as "cannot auto-open" — one invalid pattern rejects a whole
  // registerContentScripts call. PURE + testable.
  //   'example.com'        -> ['*://example.com/*', '*://www.example.com/*']
  //   'example.com/t/*'    -> ['*://example.com/*', '*://www.example.com/*']
  //   '*.example.com/...'  -> ['*://*.example.com/*']  (already covers www)
  OBR.originsForRule = function (match) {
    const p = OBR.normalizePattern(match);
    if (!p) return [];
    const subdomains = p.startsWith('*.');
    const base = p.split('/')[0].replace(/^\*\./, '');
    // Validate even previously stored rules. A pasted URL leaves "https:" here,
    // which URL would accept as a host with an empty port.
    if (!base || base.endsWith(':') || /[\s?#@%\\]/.test(base)) return [];
    let host;
    try { host = new URL('https://' + base).hostname; } catch (e) { return []; }
    // A full-width asterisk can normalize to a wildcard or an escaped host byte.
    if (!host || /[*%]/.test(host)) return [];
    // IP literals have no www alias or subdomains. Chrome rejects www. followed by an IP.
    const ip = host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host);
    if (subdomains) return ip ? [] : ['*://*.' + host + '/*'];
    if (ip) return ['*://' + host + '/*'];
    return ['*://' + host + '/*', '*://www.' + host + '/*'];
  };

  // The de-duped origin patterns the AUTO rules collectively need. ONE definition, shared by
  // the sentinel registration + context-menu scoping (background.js) and the options page's
  // revoke guard — they MUST agree. If the registration thinks a rule needs an origin but the
  // revoke guard doesn't, the grant is handed back while the sentinel still expects it: a
  // silently dead auto rule. The reverse orphans a grant nothing uses. (Consolidated from two
  // identical unions in background.js plus per-rule computations in options.js that omitted the
  // `mode` filter — so the union and the release test could disagree on a modeless rule.)
  // A rule is live only with BOTH `match` and `mode` (matchSiteRuleEx ignores modeless rules);
  // originsForRule yields [] for globs that can't form a match pattern. PURE + testable.
  OBR.autoRuleOrigins = function (rules) {
    const out = [];
    (Array.isArray(rules) ? rules : []).forEach((r) => {
      if (!r || r.auto !== true || !r.match || !r.mode) return;
      OBR.originsForRule(r.match).forEach((o) => { if (out.indexOf(o) === -1) out.push(o); });
    });
    return out;
  };

  // Whether origin pattern `o` grants everything pattern `n` asks for. A `*://*.base/*` grant
  // covers base and every subdomain of it (Chrome's match-pattern rule); any other pattern
  // covers only itself.
  OBR.coversOrigin = function (o, n) {
    if (o === n) return true;
    const wild = /^\*:\/\/\*\.([^/]+)\/\*$/.exec(o);
    const host = (/^\*:\/\/(?:\*\.)?([^/]+)\/\*$/.exec(n) || [])[1];
    return !!(wild && host) && (host === wild[1] || host.endsWith('.' + wild[1]));
  };

  // The origins a rule can give back once it is no longer auto: its own, MINUS any that still
  // covers what a remaining auto rule needs. Origins are HOST-scoped (a rule's path is enforced
  // by the sentinel, not the grant), so `host/blog/*` and `host/forum/*` share ONE grant —
  // releasing for one would silently pause the other while its checkbox still read "on". And a
  // narrower rule under a `*.host` grant runs on that grant without one of its own (asking is
  // skipped while contains() says it is covered), so the wildcard stays while such a rule does.
  // `[]` means "keep the grant". `remainingRules` is the rule list AFTER the change. PURE.
  OBR.releasableOrigins = function (rule, remainingRules) {
    const mine = OBR.originsForRule(rule && rule.match);
    if (!mine.length) return [];
    const needed = OBR.autoRuleOrigins(remainingRules);
    return mine.filter((o) => !needed.some((n) => OBR.coversOrigin(o, n)));
  };

  // What a rule change hands back: everything an auto rule BEFORE the change could give back
  // against the rules AFTER it (OBR.releasableOrigins, per rule). PURE.
  OBR.releasedOrigins = function (before, after) {
    const out = [];
    (Array.isArray(before) ? before : []).forEach((r) => {
      if (!r || r.auto !== true || !r.match || !r.mode) return;
      OBR.releasableOrigins(r, after).forEach((o) => { if (out.indexOf(o) === -1) out.push(o); });
    });
    return out;
  };

  // Revoke, then VERIFY — resolves true only if access is genuinely gone. permissions.remove
  // resolves true even for origins never granted, and under a COVERING grant (<all_urls>) the
  // per-site entries vanish from getAll() while contains() stays true: the bookkeeping changes,
  // the access does not. contains() afterwards is the only honest signal. The worker and the
  // Options page have chrome.permissions. An API error leaves the result unknown.
  OBR.revokeOrigins = async function (origins) {
    if (!origins || !origins.length) return;
    try {
      const p = chrome.permissions;
      await new Promise((resolve, reject) => p.remove({ origins }, () =>
        chrome.runtime.lastError ? reject(chrome.runtime.lastError) : resolve()));
      // contains(pair) is false as soon as ONE half is gone.
      const gone = await Promise.all(origins.map((origin) => new Promise((resolve, reject) =>
        p.contains({ origins: [origin] }, (still) =>
          chrome.runtime.lastError ? reject(chrome.runtime.lastError) : resolve(still === false)))));
      return gone.every(Boolean);
    } catch (e) { return undefined; }
  };

  // THE owner of handing site access back: every site-rule write calls this with the rules
  // before and after it, once the write has landed (a failed write keeps the rule, so it keeps
  // the access). Resolves null when nothing is released — none to give back, or a remaining
  // auto rule still needs it — else revokeOrigins' verified boolean. A ZIP download asks for
  // `*://host/*` per image host, the same string as half a rule's pair, so a release here also
  // takes back a ZIP grant for images on that host.
  OBR.releaseRuleChange = function (before, after) {
    if (!OBR.releasedOrigins(before, after).length) return Promise.resolve(null);
    // A queued edit can re-enable a rule between its removal and this release.
    // Keep access needed by either the original survivors or the latest rules.
    return withStorageWrite(async () => {
      const raw = await readRawSettings();
      if (!raw) return undefined;
      const origins = OBR.releasedOrigins(before, after.concat(raw.siteRules));
      return origins.length ? OBR.revokeOrigins(origins) : null;
    });
  };

  // Migrate the legacy exact-host `sites` map ({host:{mode}}) into `siteRules` on a RAW
  // settings object (mutates in place) and guarantee `siteRules` is an array, so a user's
  // earlier per-host rules survive the model change. Shared by the read path (loadSettings)
  // AND the write path (OBR.upsertSiteRule, called from the service worker) — the one
  // migration rule lives here, not copied per call site. Only seeds from the legacy map
  // when siteRules hasn't been written yet (not-array or empty): once any siteRules write
  // has happened (saveSettings purges `sites` from storage), the map is gone — so a
  // deliberately-emptied siteRules stays empty (no resurrection).
  OBR.migrateSiteRules = function (s) {
    if (s.sites && typeof s.sites === 'object') {
      if (!Array.isArray(s.siteRules) || !s.siteRules.length) {
        s.siteRules = Object.keys(s.sites)
          .filter((h) => s.sites[h] && s.sites[h].mode)
          .map((h) => ({ match: h, mode: s.sites[h].mode }));
      }
      delete s.sites; // consumed — don't carry the legacy key around in memory
    }
    if (!Array.isArray(s.siteRules)) s.siteRules = [];
    return s;
  };

  // Add / replace / remove the WHOLE-SITE rule for `host` on a RAW settings object (mutates
  // `raw.siteRules` in place; the caller persists). Falsy `mode` removes the rule. Folds in
  // any legacy `sites` map first so old per-host rules survive the first touch. PURE aside
  // from mutating the passed object — no storage I/O — so the service worker's context-menu
  // rule handler (and tests) call it directly. `host` should be pre-normalized via
  // OBR.normalizeHost.
  // `opts.auto`: true sets the auto-open flag, false clears it, absent PRESERVES whatever
  // the replaced rule had — so "Always open as Gallery" on an auto-enabled site changes the
  // mode without silently killing auto-open.
  OBR.upsertSiteRule = function (raw, host, mode, opts) {
    OBR.migrateSiteRules(raw); // fold in any legacy map; guarantees raw.siteRules is an array
    const prev = raw.siteRules.find((r) => r && r.match === host);
    raw.siteRules = raw.siteRules.filter((r) => !(r && r.match === host)); // drop existing whole-site rule
    if (mode) {
      const rule = { match: host, mode };
      const auto = opts && 'auto' in opts ? !!opts.auto : !!(prev && prev.auto);
      if (auto) rule.auto = true; // absent (not `false`) when off — keeps sync bytes lean
      raw.siteRules.push(rule);
    }
    return raw;
  };

  // Turn auto-open ON for `host`'s whole-site rule in storage, keeping the rule's mode (else
  // 'auto': decide per page). Two places call it once the site's grant is held: the service
  // worker, and the permission page on its own Allow. The page is the one that cannot miss it:
  // the worker that asked routinely dies while the prompt is up, and its callback with it.
  OBR.storeAutoRule = function (host, done, stillGranted) {
    return OBR.updateSettings(async (raw) => {
      if (stillGranted && !await stillGranted()) return false;
      const prev = raw.siteRules.find((r) => r && r.match === host);
      OBR.upsertSiteRule(raw, host, (prev && prev.mode) || 'auto', { auto: true });
    }).then((saved) => {
      if (done) done(saved);
      return saved;
    });
  };

  // Set / clear the auto-open flag on the EXACT rule `match` in a fresh copy of `rules`
  // (no mutation — callers hand the result to saveSettings). Used by the auto chip's
  // "stop auto-opening" (which must clear `auto` on whichever rule matched — possibly a
  // path rule — while KEEPING its mode).
  OBR.setRuleAuto = function (rules, match, on) {
    return (Array.isArray(rules) ? rules : []).map((r) => {
      if (!r || r.match !== match) return r;
      const c = Object.assign({}, r);
      if (on) c.auto = true; else delete c.auto;
      return c;
    });
  };

  // A display can fall back to defaults. A write or permission release must
  // distinguish an unreadable item (null) from a successful read of no settings.
  function readRawSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.sync.get(OBR.STORAGE_KEY, (data) => {
          if ((chrome.runtime && chrome.runtime.lastError) || !data) return resolve(null);
          resolve(OBR.migrateSiteRules({ ...data[OBR.STORAGE_KEY] }));
        });
      } catch (e) { resolve(null); }
    });
  }
  OBR.loadSettings = async () => ({ ...OBR.DEFAULTS, ...await readRawSettings() });

  // Web Locks share an origin. The worker and extension pages hold this one from the
  // fresh read through the write callback, including a reset across several items.
  // A content script runs on the site's origin and must relay its edit to the worker.
  function withStorageWrite(run, failure = false) {
    if (ownOrigin()) return navigator.locks.request('obr-storage', run).catch(() => failure);
    if (OBR._hadCtx) return Promise.resolve(failure);
    // The standalone page harness has no extension. Retain its queue on reinjection.
    const tail = OBR._storageWrites || Promise.resolve();
    OBR._storageWrites = tail.then(run).catch(() => failure);
    return OBR._storageWrites;
  }

  // Only these data-only operations can arrive from a tab. Never replay a lost
  // response locally: the worker may already have committed an increment.
  const pageWrites = new Map();
  function registerWrite(name, apply, { passive = false, failure = false } = {}) {
    pageWrites.set(name, { apply, passive });
    OBR[name] = async (...args) => {
      if (passive && skipPassiveWrite()) return false;
      if (!OBR._hadCtx || ownOrigin()) return apply(...args);
      const reply = await OBR.sendSW({ type: 'obr-storage-write', name, args });
      return reply?.value ?? failure;
    };
  }

  OBR._runStorageWrite = async function ({ name, args }, sender) {
    const op = pageWrites.get(name);
    if (!op || !Array.isArray(args) || !sender?.tab || sender.frameId !== 0) return null;
    if (op.passive && sender.tab.incognito) return false;
    // A page can set individual preferences. Structured settings (in particular
    // auto-open rules and their grants) have their own writers.
    if (name === 'saveSettings' && (!args[0] || Object.keys(args[0]).some((k) =>
      !Object.hasOwn(OBR.DEFAULTS, k) || typeof OBR.DEFAULTS[k] === 'object'
      || typeof args[0][k] !== typeof OBR.DEFAULTS[k]))) return false;
    return op.apply(...args);
  };

  // Keep the lock through the final grant check and write. A mutation can
  // return false to abort. Never wait for a user prompt inside a mutation.
  async function writeSettings(mutate) {
    const raw = await readRawSettings();
    if (!raw || await mutate(raw) === false) return false;
    return new Promise((resolve) => {
      chrome.storage.sync.set({ [OBR.STORAGE_KEY]: raw },
        () => resolve(!(chrome.runtime && chrome.runtime.lastError)));
    });
  }
  OBR.updateSettings = function (mutate) {
    OBR._settingsWriteChain = withStorageWrite(() => writeSettings(mutate));
    return OBR._settingsWriteChain;
  };

  // Capture the rules actually cleared, even if another tab changed them since
  // Options rendered. A rejected settings write leaves the lists and grants alone.
  OBR.resetSettings = () => withStorageWrite(async () => {
    let before;
    const saved = await writeSettings((raw) => {
      before = raw.siteRules;
      for (const key of Object.keys(raw)) delete raw[key];
    });
    if (!saved) return null;
    const cleared = await new Promise((resolve) => {
      chrome.storage.sync.remove([OBR.PICKS_KEY, OBR.HIDDEN_KEY, OBR.REMOVED_KEY],
        () => resolve(!chrome.runtime.lastError));
    });
    return { before, cleared };
  }, null);

  // Persist only explicit changes over raw saved state, so unset keys still follow DEFAULTS.
  // Migration precedes the partial update, allowing siteRules:[] to deliberately clear rules.
  registerWrite('saveSettings', (partial) => OBR.updateSettings((raw) => { Object.assign(raw, partial); }));

  /* ---------------------------------------------------------- reading position
   * Per-article reading position so the reader resumes where you left off.
   * Stored in chrome.storage.LOCAL (not sync): positions are per-device, can be
   * many, and shouldn't burn the 8KB sync quota that holds the user's settings.
   * One bounded map `obr_positions` = { '<OBR.positionKey>': { f, t } } where `f`
   * is the progress FRACTION (not a spread index — pagination depends on font /
   * columns / viewport, which may differ next session, so we restore the fraction
   * and let the reader re-anchor it onto the new column count). LRU-pruned to
   * POSITIONS_MAX so a heavy reader never grows the map without bound. */
  OBR.POSITIONS_KEY = 'obr_positions';

  // FNV-1a, 32-bit, base 36: a short stable stand-in for a string the map should not hold
  // whole (the reader's top-paragraph key, a page's query).
  OBR.fingerprint = function (k) {
    let h = 2166136261;
    for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  };
  OBR.POSITIONS_MAX = 300;

  // Stable per-article key: origin + pathname, plus `?~` + a fingerprint of the query that
  // picks the page. Query-routed sites put every thread on one pathname
  // (news.ycombinator.com/item?id=, phpBB viewtopic.php?t=), so the query must count. Campaign
  // tags (TRACKING_PARAM, the list the shared-article link drops) are dropped and the rest
  // sorted before the fingerprint, so one article reached through different links resolves to
  // one position. Only the fingerprint is stored, never the query text: a query can carry a
  // session or sign-in token, and the map only ever looks a key up. A page with no query, or
  // tags only, keys as plain origin + pathname: positions already saved on users' devices sit
  // under that form, so it must not change. A hash that is a path (hashPath) picks the page too
  // and adds `#~` + its fingerprint, for the same reason; a bare `#/` is the site's front page and
  // adds nothing. With no key (the catch) no position is stored.
  const hashPath = (l) => (/^#!?\//.test(l.hash) ? l.hash : '');
  OBR.positionKey = function (loc) {
    const l = loc || (typeof location !== 'undefined' ? location : null);
    if (!l) return '';
    try {
      const params = new URLSearchParams(l.search);
      for (const k of [...params.keys()]) if (TRACKING_PARAM.test(k)) params.delete(k);
      params.sort();
      const q = params.toString();
      const h = hashPath(l).replace(/^#!?\/$/, '');
      return l.origin + l.pathname + (q ? '?~' + OBR.fingerprint(q) : '') + (h ? '#~' + OBR.fingerprint(h) : '');
    } catch (e) { return ''; }
  };

  function localArea() {
    try { return (globalThis.chrome && chrome.storage && chrome.storage.local) || null; }
    catch (e) { return null; }
  }
  function syncArea() {
    try { return (globalThis.chrome && chrome.storage && chrome.storage.sync) || null; }
    catch (e) { return null; }
  }

  /* ------------------------------------------------------------------ map stores
   * ONE factory for every LRU-bounded map this extension keeps in chrome.storage
   * (reading positions, saved picks, gallery layout prefs, hidden images, removed pieces):
   * serialized read-modify-write, timestamped entries, and bounds by entry
   * COUNT and (optionally) serialized BYTES.
   *   area:     () => storage area, resolved lazily (absent in the test harness)
   *   key:      the single storage item holding the whole map
   *   max:      LRU entry-count bound
   *   maxBytes: optional serialized-size bound (headroom under the 8KB sync quota)
   * API: read(k) → entry|null · readAll() → raw map · write(k, val, now?) → stores
   * {…val, t} (val == null deletes k), prunes, resolves TRUE only on a CONFIRMED
   * write / FALSE on failure (quota, unavailable, lastError) · remove(k). */
  function makeMapStore({ area, key, max, maxBytes }) {
    const read = (k, missing = null) => new Promise((resolve) => {
      const a = area();
      if (!a || !k) return resolve(null);
      try {
        a.get(key, (d) => {
          if ((chrome.runtime && chrome.runtime.lastError) || !d) return resolve(null);
          const map = d[key] || {};
          resolve(k in map ? map[k] : missing);
        });
      } catch (e) { resolve(null); }
    });
    const readAll = () => new Promise((resolve) => {
      const a = area();
      if (!a) return resolve({});
      try { a.get(key, (d) => resolve((d && d[key]) || {})); } catch (e) { resolve({}); }
    });
    // A replacement and a merge share the same queue and bounds. Returning null
    // deletes this entry, false rejects the edit without changing storage.
    const update = (k, fn, now) => {
      const run = () => new Promise((resolve) => {
        const a = area();
        if (!a || !k) return resolve(false);
        const stamp = typeof now === 'number' ? now : Date.now();
        try {
          a.get(key, (d) => {
            try {
              // A failed read is not an empty map: writing now would replace every saved entry.
              if ((chrome.runtime && chrome.runtime.lastError) || !d) return resolve(false);
              const map = d[key] || {};
              const next = fn(map[k] || {});
              if (next === false) return resolve(false);
              if (next == null) {
                if (!(k in map)) return resolve(true);
                delete map[k];
              } else {
                map[k] = Object.assign({}, next, { t: stamp });
                // A different device's clock can run ahead. Never prune the edit being saved.
                const oldest = Object.keys(map).filter((id) => id !== k)
                  .sort((x, y) => (map[x].t || 0) - (map[y].t || 0));
                while (oldest.length + 1 > max) delete map[oldest.shift()];
                if (maxBytes) {
                  // Sync charges the UTF-8 bytes of the key and serialized value.
                  const encoder = new TextEncoder();
                  const room = maxBytes - encoder.encode(key).length;
                  while (encoder.encode(JSON.stringify(map)).length > room) {
                    if (!oldest.length) return resolve(false); // even this entry alone cannot fit
                    delete map[oldest.shift()];
                  }
                }
              }
              a.set({ [key]: map }, () => resolve(!(chrome.runtime && chrome.runtime.lastError)));
            } catch (e) { resolve(false); }
          });
        } catch (e) { resolve(false); }
      });
      return withStorageWrite(run);
    };
    const write = (k, val, now) => update(k, () => val, now);
    return { read, readAll, write, update, remove: (k) => write(k, null) };
  }

  const positionsStore = makeMapStore({ area: localArea, key: OBR.POSITIONS_KEY, max: OBR.POSITIONS_MAX });

  // Resolve to the saved fraction [0,1] for `key`, or null when none/unavailable.
  OBR.loadPosition = (key) => positionsStore.read(key).then((e) => (e && typeof e.f === 'number' ? e.f : null));

  // The WHOLE entry for `key` ({ f, ms?, fin?, t }) or null — the colophon needs the
  // accumulated reading time (`ms`) and the finished flag (`fin`) beside the fraction.
  OBR.loadPositionEntry = (key) => positionsStore.read(key);

  // Persist the fraction for `key`, LRU-pruning the map to POSITIONS_MAX entries.
  // A merge-update, NOT a replace: the entry also carries the reading-time fields
  // (`ms`, `fin`), which a replace-write would silently drop. `pageKey` fingerprints the
  // paragraph at the top of the page (reader.js pageSpot), stored as `p` so the next open can
  // tell whether the page has moved since.
  registerWrite('savePosition', (key, fraction, now, pageKey) => {
    if (!key || typeof fraction !== 'number') return false;
    const f = Math.max(0, Math.min(1, fraction));
    // Always rewritten, even to nothing: a stale `p` could later match a page that has moved.
    return positionsStore.update(key, (e) => Object.assign({}, e, { f, p: pageKey || undefined }), now);
  }, { passive: true });

  // Add a session's active reading time to the article's entry. Capped per article (24h)
  // as a sanity backstop — the caller already pauses on tab-hide and caps idle gaps.
  registerWrite('addReadingTime', (key, deltaMs, now) => {
    if (!key || !(deltaMs > 0)) return false;
    return positionsStore.update(key,
      (e) => Object.assign({}, e, { ms: Math.min((e.ms || 0) + Math.round(deltaMs), 86400000) }), now);
  }, { passive: true });

  // Only the first confirmed finish counts. Complete the lifetime increment here
  // because the reader may close before the worker's reply reaches it.
  registerWrite('markPositionFinished', async (key, now) => {
    if (!key) return false;
    let fresh = false;
    const saved = await positionsStore.update(key, (e) => {
      fresh = !e.fin;
      return Object.assign({}, e, { fin: 1 });
    }, now);
    if (!saved || !fresh) return false;
    await OBR.bumpLifetime({ articles: 1 });
    return true;
  }, { passive: true });

  /* --------------------------------------------------------------- saved picks
   * Per-site "read THIS block" override — the result of the ⌖ element picker. A
   * small map keyed by normalized host -> { sel, t }, where `sel` is a CSS selector
   * for the chosen content node. Stored in chrome.storage.SYNC (like the site
   * mode-rules) so a site customization follows the user across devices; bounded by
   * BOTH entry count (PICKS_MAX) and serialized bytes (PICKS_MAX_BYTES), LRU-dropping
   * oldest, so it stays under the 8KB sync per-item quota even with long selectors. On
   * a later visit the reader resolves `sel` and extracts from that node; a stale
   * selector simply misses and falls back to whole-page. */
  OBR.PICKS_KEY = 'obr_picks';
  OBR.PICKS_MAX = 50;
  OBR.PICKS_MAX_BYTES = 7500; // headroom under chrome.storage.sync QUOTA_BYTES_PER_ITEM (8192)

  // Bounds cover BOTH entry count and serialized bytes (a long structuralPath selector
  // can be 100+ chars).
  const picksStore = makeMapStore({ area: syncArea, key: OBR.PICKS_KEY, max: OBR.PICKS_MAX, maxBytes: OBR.PICKS_MAX_BYTES });

  // The whole saved-pick map { host: { sel, t } } — for the Options list view.
  OBR.loadPicks = () => picksStore.readAll();

  // Resolve to the saved CSS selector string for `host`, or null when none/unavailable.
  OBR.loadPick = (host) => picksStore.read(host).then((e) => (e && typeof e.sel === 'string' ? e.sel : null));

  // Resolves to TRUE on a confirmed write, FALSE on any failure (quota, unavailable,
  // lastError) — so callers can tell the user instead of falsely reporting "saved".
  registerWrite('savePick', (host, sel, now) => {
    if (!host || !sel) return false;
    return picksStore.write(host, { sel: String(sel) }, now);
  });

  registerWrite('clearPick', (host) => (host ? picksStore.remove(host) : false));

  /* --------------------------------------------------------- gallery layout prefs
   * Per-site memory of the image-gallery LAYOUT (Wall masonry vs Ordered row-major) and
   * its column count, so a manga/comic host reopens in the reading layout you left it in
   * while a photo board stays on the wall. Map { host: { ordered, cols, t } } in
   * chrome.storage.SYNC (follows the user across devices, like saved picks / mode-rules),
   * bounded + LRU-pruned by entry count so it stays well under the 8KB sync per-item quota
   * (each entry is tiny). No new permission — `storage` already covers this. Mirrors the
   * saved-picks read-modify-write + serialization chain exactly. */
  OBR.GALLERY_KEY = 'obr_gallery';
  OBR.GALLERY_MAX = 60;

  const galleryStore = makeMapStore({ area: syncArea, key: OBR.GALLERY_KEY, max: OBR.GALLERY_MAX });

  // Resolve to { ordered, cols } for `host`, or null when none/unavailable. `cols` is
  // undefined when the stored entry has no numeric column count (caller falls back to defaults).
  OBR.loadGalleryPref = (host) => galleryStore.read(host).then((e) => (e && typeof e === 'object'
    ? { ordered: !!e.ordered, cols: typeof e.cols === 'number' ? e.cols : undefined }
    : null));

  // Persist { ordered, cols } for `host`, LRU-pruning to GALLERY_MAX entries. Resolves TRUE
  // on a confirmed write, FALSE on any failure.
  registerWrite('saveGalleryPref', (host, pref, now) => {
    if (!host || !pref) return false;
    return galleryStore.write(host, { ordered: !!pref.ordered, cols: typeof pref.cols === 'number' ? pref.cols : 2 }, now);
  });

  /* --------------------------------------------------------- hidden images
   * Per-site image filter: a list of URL glob patterns whose matches the gallery drops
   * (forum avatars, badges, emoji CDNs — noise a different-URL-per-user set that dedup and
   * the min-size filter can't catch). Map { host: { p:[pattern,...], t } } in
   * chrome.storage.SYNC (follows the user like saved picks / mode-rules), bounded by host
   * count AND per-host pattern count, LRU-pruned. Patterns are globs over `host+pathname`,
   * matched with the SAME globToRegExp compiler as the site-rules. No new permission. */
  OBR.HIDDEN_KEY = 'obr_hidden';
  OBR.HIDDEN_HOSTS_MAX = 80;
  OBR.HIDDEN_PER_HOST_MAX = 40;
  OBR.HIDDEN_MAX_BYTES = 7500;   // headroom under chrome.storage.sync QUOTA_BYTES_PER_ITEM (8192)
  OBR.HIDDEN_PAT_MAX_LEN = 500;  // quota-poison backstop: one giant pattern must not sink the map

  // The glob target for an image URL: normalized `host + pathname`, lowercased (query/hash
  // dropped so a pattern isn't defeated by cache-busting params). Null when unparseable —
  // and for non-http(s) URLs: a data:/blob: "pathname" is the whole payload (tens of KB of
  // base64), which would poison the 8KB sync quota; those images are hidden by the ELEMENT
  // (`css:`) scope instead.
  OBR.hiddenTarget = function (url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return (OBR.normalizeHost(u.hostname) + u.pathname).toLowerCase();
    } catch (e) { return null; }
  };

  // True when `url` matches any URL glob in `pats` (reuses the site-rule glob compiler).
  // Entries prefixed `css:` are ELEMENT selectors (matched in the gallery via img.matches,
  // for noise a URL can't discriminate — same-CDN avatars vs content), and entries prefixed
  // `+` are per-image ALLOWS (avatar-auto-filter overrides) — both skipped here.
  OBR.urlMatchesHidden = function (url, pats) {
    if (!Array.isArray(pats) || !pats.length) return false;
    const target = OBR.hiddenTarget(url);
    if (!target) return false;
    for (const p of pats) {
      if (typeof p === 'string' && (p.startsWith('css:') || p.startsWith('+'))) continue;
      const re = globToRegExp(p);
      if (re && re.test(target)) return true;
    }
    return false;
  };

  // Derive the three "hide like this" scope patterns from an image URL — { image, folder, host }.
  // PURE + testable. `folder` snaps to a known avatar/icon path token when present (so one rule
  // catches every user's avatar under `/user_avatar/<user>/...`), else the immediate parent dir.
  OBR.hidePatternsFor = function (url) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null; // data:/blob: → element scope only
    const host = OBR.normalizeHost(u.hostname);
    const path = u.pathname || '/';
    const image = host + path; // exact (no wildcard) — matches just this URL
    const AVT = /^(avatars?|user[_-]?avatars?|gravatars?|profiles?|userpics?|emojis?|badges?|icons?|thumbs?)$/i;
    const segs = path.split('/').filter(Boolean);
    let tokenIdx = -1;
    for (let i = 0; i < segs.length; i++) if (AVT.test(segs[i])) { tokenIdx = i; break; }
    let folder;
    if (tokenIdx >= 0) folder = host + '/' + segs.slice(0, tokenIdx + 1).join('/') + '/*';
    else { const dir = path.slice(0, path.lastIndexOf('/') + 1); folder = host + (dir === '/' ? '/*' : dir + '*'); }
    return { image, folder, host };
  };

  const hiddenStore = makeMapStore({ area: syncArea, key: OBR.HIDDEN_KEY, max: OBR.HIDDEN_HOSTS_MAX, maxBytes: OBR.HIDDEN_MAX_BYTES });

  // Unhide must distinguish a failed read (null) from a site with no rules ([]).
  const hiddenRules = (e) => (e && Array.isArray(e.p) ? e.p.slice() : []);
  OBR.loadHidden = (host) => hiddenStore.read(host, {}).then((entry) => entry && hiddenRules(entry));

  // The whole hidden map { host: [pattern,...] } — for the Options list view.
  OBR.loadHiddenMap = () => hiddenStore.readAll().then((map) => {
    const out = {};
    for (const h of Object.keys(map)) if (map[h] && Array.isArray(map[h].p)) out[h] = map[h].p.slice();
    return out;
  });

  // Apply the change to the latest list. A full replacement belongs to an
  // explicit list save, such as the text area in Options.
  function applyRuleEdit(rules, edit) {
    if (Array.isArray(edit.replace)) return edit.replace;
    if (Array.isArray(edit.remove)) return rules.filter((r) => !edit.remove.includes(r));
    return rules.concat(edit.add);
  }

  // Apply one edit to the current list, even if Options or another gallery changed it.
  // Return the confirmed list, or null on failure. Truncating would report a successful
  // Hide or Unhide while dropping a new rule or evicting one the user still needs.
  registerWrite('editHidden', async (host, edit, now) => {
    if (!host) return null;
    const clean = [];
    const saved = await hiddenStore.update(host, (entry) => {
      for (const p of applyRuleEdit(hiddenRules(entry), edit)) {
        const s = String(p || '').trim();
        if (s.length > OBR.HIDDEN_PAT_MAX_LEN) return false;
        if (s && !clean.includes(s)) clean.push(s);
        if (clean.length > OBR.HIDDEN_PER_HOST_MAX) return false;
      }
      return clean.length ? { p: clean } : null;
    }, now);
    return saved ? clean : null;
  }, { failure: null });
  OBR.saveHidden = (host, pats, now) => OBR.editHidden(host, { replace: pats || [] }, now).then(Boolean);

  /* ------------------------------------------------- pieces removed from articles
   * Per-site rules for the pieces the reader leaves out of an article (the ⊘ Remove result).
   * Map { host: { r: [rule,...], t } } in chrome.storage.SYNC, bounded like the hidden images.
   * A rule is `css:<selector>` for a box, a picture or a place on the page, or any other text for
   * how a paragraph begins ("Also:"). reader.js applies them (leaveOut). A selector can be followed
   * by the words of the box, since CSS cannot match text: css:a "Our partner" is all it says,
   * "Our partner"* is how it begins, and a + after them means that it goes on for more paragraphs. */
  OBR.REMOVED_KEY = 'obr_removed';
  OBR.REMOVED_HOSTS_MAX = 80;
  OBR.REMOVED_PER_HOST_MAX = 40;
  OBR.REMOVED_MAX_BYTES = 7500;   // headroom under chrome.storage.sync QUOTA_BYTES_PER_ITEM (8192)
  OBR.REMOVED_RULE_MAX_LEN = 300; // one giant rule must not sink the map

  const removedStore = makeMapStore({ area: syncArea, key: OBR.REMOVED_KEY, max: OBR.REMOVED_HOSTS_MAX, maxBytes: OBR.REMOVED_MAX_BYTES });
  const removedEntry = (rules) => {
    const clean = [];
    for (const r of rules) {
      const s = String(r || '').replace(/\s+/g, ' ').trim();
      if (s && s !== 'css:' && s.length <= OBR.REMOVED_RULE_MAX_LEN && !clean.includes(s)) clean.push(s);
    }
    return clean.length ? { r: clean.slice(-OBR.REMOVED_PER_HOST_MAX) } : null;
  };
  const removedRules = (e) => (e && Array.isArray(e.r) ? e.r.slice() : []);
  // A `css:` rule in its parts: { sel, words, cut, more }, `words` empty for a selector alone.
  OBR.boxRule = (rule) => {
    const [, sel, words, cut, more] = /^css:(.+?) "(.+)"(\*)?( \+)?$/.exec(rule) || [0, rule.slice(4), ''];
    return { sel, words, cut: !!cut, more: !!more };
  };

  // The rules for `host`, oldest first, or [] when there are none.
  OBR.loadRemoved = (host) => removedStore.read(host).then(removedRules);

  // The whole map { host: [rule,...] }, for the Options list.
  OBR.loadRemovedMap = () => removedStore.readAll().then((map) => {
    const out = {};
    for (const h of Object.keys(map)) if (removedRules(map[h]).length) out[h] = removedRules(map[h]);
    return out;
  });

  // `edit` the list for `host` as stored now: another tab may have added a rule since this page read
  // it. An empty list removes the site. TRUE on a confirmed write.
  registerWrite('editRemoved', (host, edit, now) => (host
    ? removedStore.update(host, (e) => removedEntry(applyRuleEdit(removedRules(e), edit)), now) : false));
  OBR.saveRemoved = (host, rules, now) => OBR.editRemoved(host, { replace: rules }, now);

  /* ------------------------------------------------- single-object stores
   * One tiny JSON object per storage item (reading totals, usage counters, engagement
   * state), read-modify-write serialized like makeMapStore — same rationale:
   * two near-simultaneous patches must not interleave and drop each other's fields.
   * patch() takes an object (shallow-merged) or a function (prev -> next); resolves the
   * UPDATED object on a confirmed write, null on failure. All best-effort. */
  function makeObjStore(area, key) {
    const load = () => new Promise((resolve) => {
      const a = area();
      if (!a) return resolve({});
      try { a.get(key, (d) => resolve((d && d[key]) || {})); } catch (e) { resolve({}); }
    });
    const patch = (p) => {
      const run = () => new Promise((resolve) => {
        const a = area();
        if (!a) return resolve(null);
        try {
          a.get(key, (d) => {
            // A failed read is not an empty object: patching it would reset the stored totals.
            try {
              if ((chrome.runtime && chrome.runtime.lastError) || !d) return resolve(null);
              const prev = d[key] || {};
              const next = typeof p === 'function' ? p(prev) : Object.assign({}, prev, p);
              if (!next) return resolve(null);
              a.set({ [key]: next },
                () => resolve((globalThis.chrome && chrome.runtime && chrome.runtime.lastError) ? null : next));
            } catch (e) { resolve(null); }
          });
        } catch (e) { resolve(null); }
      });
      return withStorageWrite(run, null);
    };
    return { load, patch };
  }

  /* ------------------------------------------------- engagement (rate / share asks)
   * Three small stores drive the two ask surfaces (the reader's back-cover colophon and
   * the one-time "Enjoying it?" chip):
   *   obr_lifetime (LOCAL, per-device): { articles, ms } — running totals for the
   *     colophon's lifetime line. Local on purpose: written on every close, and a
   *     per-device count is honest ("on this device") without burning sync quota.
   *   obr_usage (LOCAL): { opens, days, lastDay } — how established a user is (the chip
   *     asks only regulars). Local for the same chatty-writes reason.
   *   obr_engage (SYNC): { done, colSeen, asks, lastAsk } — the ask OUTCOMES. Synced so
   *     a user who rated (or said no) on one device is never re-asked on another.
   * Nothing here ever leaves extension storage — no telemetry, consistent with the
   * "collects nothing" disclosure. */
  OBR.LIFETIME_KEY = 'obr_lifetime';
  OBR.USAGE_KEY = 'obr_usage';
  OBR.ENGAGE_KEY = 'obr_engage';

  const lifetimeStore = makeObjStore(localArea, OBR.LIFETIME_KEY);
  OBR.loadLifetime = lifetimeStore.load;
  // Add deltas to the device totals: { articles?, ms? }.
  registerWrite('bumpLifetime', (delta) => lifetimeStore.patch((p) => ({
    articles: (p.articles || 0) + ((delta && delta.articles) || 0),
    ms: (p.ms || 0) + ((delta && delta.ms) || 0),
  })), { passive: true, failure: null });

  const usageStore = makeObjStore(localArea, OBR.USAGE_KEY);
  OBR.loadUsage = usageStore.load;
  // Count one reader/gallery open; `days` counts DISTINCT days (regularity signal).
  registerWrite('bumpUsage', (now) => usageStore.patch((p) => {
    const day = new Date(typeof now === 'number' ? now : Date.now()).toISOString().slice(0, 10);
    return { opens: (p.opens || 0) + 1, days: (p.days || 0) + (day === p.lastDay ? 0 : 1), lastDay: day };
  }), { passive: true, failure: null });

  const engageStore = makeObjStore(syncArea, OBR.ENGAGE_KEY);
  OBR.loadEngage = engageStore.load;
  registerWrite('markEngageDone', () => engageStore.patch({ done: true }), { failure: null });
  registerWrite('noteColophon', () => engageStore.patch((p) => ({
    ...p, colSeen: (p.colSeen || 0) + 1,
  })), { passive: true, failure: null });

  OBR.ENGAGE_MIN_OPENS = 5;                        // chip: only after real, repeated use...
  OBR.ENGAGE_MIN_DAYS = 2;                         // ...across at least two distinct days
  OBR.ENGAGE_MAX_ASKS = 2;                         // chip: lifetime cap
  OBR.ENGAGE_ASK_GAP_MS = 90 * 24 * 3600 * 1000;   // chip: minimum gap between the two asks

  // Should the one-time chip ask now? PURE — feed it the loaded usage/engage state.
  // Every clause is an anti-annoyance guard; see each line.
  OBR._shouldAskEngage = function (usage, engage, now) {
    usage = usage || {}; engage = engage || {};
    if ((usage.opens || 0) < OBR.ENGAGE_MIN_OPENS) return false;  // not yet a regular
    if ((usage.days || 0) < OBR.ENGAGE_MIN_DAYS) return false;    // one busy day ≠ a habit
    if (engage.done) return false;                                // already rated / said no
    if ((engage.colSeen || 0) >= 1) return false;                 // the back cover reaches them — one channel is enough
    if ((engage.asks || 0) >= OBR.ENGAGE_MAX_ASKS) return false;  // lifetime cap
    if (engage.lastAsk && (now - engage.lastAsk) < OBR.ENGAGE_ASK_GAP_MS) return false;
    return true;
  };

  // Short human reading duration: minutes under an hour ("9 min"), else hours to one
  // decimal ("3.4 h" / "3,4 h" per UI locale). Localized units via statMinutes / statHours.
  OBR._formatReadingDuration = function (ms) {
    const m = Math.max(1, Math.round((ms || 0) / 60000));
    if (m < 60) return OBR.t('statMinutes', [String(m)]);
    const h = Math.round((m / 60) * 10) / 10;
    let hs = String(h);
    try {
      hs = h.toLocaleString(OBR.uiLang() || undefined);
    } catch (e) { /* keep the plain form */ }
    return OBR.t('statHours', [hs]);
  };

  // Estimated reading minutes from a word count (220 wpm). 0 when there's no
  // measurable text, so callers can hide the badge instead of showing "~1 min".
  OBR.readingTimeMin = function (words) {
    const w = Math.max(0, Math.floor(words || 0));
    return w < 1 ? 0 : Math.max(1, Math.round(w / 220));
  };

  /* ---------------------------------------------------------- prose heuristics
   * "Article-ness" signals shared by the toolbar auto-mode (gallery.js _autoToggle),
   * the reader's suspect-extraction banner, AND the auto-open sentinel — ONE
   * implementation, so the three verdicts always agree; the sentinel alone also asks
   * for { divs: true }, to time a Reader or Gallery rule's open (see _proseStats). (Lived in reader.js
   * originally; moved here because the sentinel loads only settings.js+sentinel.js.)
   * DOM access is strictly call-time — see the load-time constraint at the top.
   *
   * We count a block (<p>/<blockquote>/<li>) only when it holds >= MIN_PARA_WORDS
   * itself — a real article is carried by big paragraphs, whereas captions, nav,
   * tags and one-line snippets are short and don't count. Read straight off the
   * live DOM rather than Readability's extraction, so it still scores a real
   * article even when extraction undercounts, and it's far cheaper than a full
   * parse. (Our own UI is in Shadow DOM, so querySelectorAll never sees it.) */
  const MIN_PARA_WORDS = 20;
  // CJK (incl. compatibility ideographs), kana, and hangul write without spaces, so a
  // whole Chinese/Japanese/Korean paragraph is ONE whitespace token — it would never
  // clear MIN_PARA_WORDS and the count would read ~0 on a real CJK article. Count each
  // CJK/kana/hangul glyph as its own word, plus the space-delimited tokens of whatever's
  // left (Latin, digits, punctuation). Pure-Latin text is unaffected.
  const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af\uff66-\uff9f]/g;

  // CJK-aware word count of a plain string (the shared tokenizer).
  OBR._countWords = function (text) {
    const t = (text || '').trim();
    if (!t) return 0;
    return (t.match(CJK_RE) || []).length + (t.replace(CJK_RE, ' ').match(/\S+/g) || []).length;
  };

  // A <div>'s own running text: its text nodes and inline children, never a block child
  // (counted on its own turn), a link (a list of topic titles is links, a post is not) or
  // a form control (a jump-to-board <select> is a list too). Case-blind: SVG tags are lowercase.
  const OWN_TEXT_SKIP = /^(A|DIV|P|LI|UL|OL|DL|BLOCKQUOTE|TABLE|SECTION|ARTICLE|ASIDE|NAV|HEADER|FOOTER|MAIN|FORM|FIGURE|PRE|H[1-6]|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SELECT|OPTION|TEXTAREA|BUTTON|LABEL|DATALIST|SVG)$/i;
  function ownText(el) {
    let s = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.data + ' ';
      else if (n.nodeType === 1 && !OWN_TEXT_SKIP.test(n.tagName)) s += ownText(n) + ' ';
    }
    return s;
  }

  // { words, maxBlock, maxEl }: total words in substantial prose leaf blocks, the word
  // count of the single largest leaf block (the auto-open "anchor block" — a forum
  // index can total 200 words of long topic titles, but only a real post carries one
  // substantial paragraph), and that block's element when it is substantial (else null) —
  // the reader's "site font" reads the page's text font off it.
  // opts.divs also counts each <div>'s own text as a block, for forums whose posts are a
  // <div> split by <br>. Only the auto-open sentinel asks for it, and only to time a
  // Reader or Gallery rule's open. Every DECISION keeps the narrow count — the toolbar's
  // pick and the sentinel's Smart pick — because the wide one passes list pages (a CJK
  // footer notice in a <div> clears the 80-word anchor alone) and could flip an image page
  // near the 200-word line from gallery to reader (docs/audit/sweep-2026-09-04.md A4-1).
  OBR._proseStats = function (opts) {
    let words = 0, maxBlock = 0, maxEl = null;
    const add = (w, el) => {
      if (w > maxBlock) { maxBlock = w; maxEl = w >= MIN_PARA_WORDS ? el : null; }
      if (w >= MIN_PARA_WORDS) words += w;
    };
    document.querySelectorAll('p, blockquote, li').forEach((el) => {
      if (el.querySelector('p, blockquote, li')) return; // leaf blocks only — no nesting double-count
      add(OBR._countWords(el.textContent), el);
    });
    if (opts && opts.divs) {
      document.querySelectorAll('div').forEach((el) => {
        if (el.closest('p, blockquote, li')) return; // already inside a block counted above
        add(OBR._countWords(ownText(el)), el);
      });
    }
    return { words, maxBlock, maxEl };
  };

  /* The longest stretch of running text on the page, in words: what one element holds directly, as bare
   * text or as the paragraphs and plain <div>s right inside it, links left out. It sees the articles
   * _proseStats is blind to: a novel of one-line paragraphs, text split by <br>, a <div> or a table
   * cell for a paragraph. On a list page each item keeps its text in a box of its own, so no element
   * holds much: over the pages surveyed (docs/auto-open-spec.md §4 step 3) no list that stays closed
   * comes near RUN_WORDS.
   * <pre> is left out: code, logs and data are long too. So is what the page does not show, a
   * closed <details> included: a picture category can carry its description in every language, all but
   * one hidden. */
  OBR.RUN_WORDS = 400;
  const RUN_BLOCK = 'p, div, li, ul, ol, dl, table, blockquote, section, article, aside, nav, header, footer, main, form, figure, pre, h1, h2, h3, h4, h5, h6';
  const RUN_SKIP = /^(A|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SELECT|TEXTAREA|BUTTON|LABEL|DATALIST|SVG)$/i;
  // On the page for the eye. display: contents has no box of its own, so its parent answers for it.
  // The boxes alone (Chrome before 105) miss visibility: hidden and a closed <details>.
  const drawn = (el) => (getComputedStyle(el).display === 'contents' ? !!el.parentElement && drawn(el.parentElement)
    : el.checkVisibility ? el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }) : el.getClientRects().length > 0);
  OBR._textRun = function () {
    const own = (el) => [...el.childNodes].reduce((s, n) => s + (n.nodeType === 3 ? n.data + ' '
      : n.nodeType === 1 && !RUN_SKIP.test(n.tagName) && !n.matches(RUN_BLOCK) && drawn(n) ? own(n) + ' ' : ''), '');
    const held = new Map();
    const add = (el, w) => held.set(el, (held.get(el) || 0) + w);
    document.querySelectorAll('body, main, section, article, div, td, p, blockquote').forEach((el) => {
      if (el.closest('a, nav, footer, aside')) return;
      const w = OBR._countWords(own(el));
      if (!w || !drawn(el)) return;
      add(el, w);
      if (el.matches('body, td') || el.querySelector(RUN_BLOCK)) return;
      const linked = [...el.querySelectorAll('a')].reduce((n, a) => n + OBR._countWords(a.textContent), 0);
      if (linked <= w) add(el.parentElement, w); // a piece of its parent's text
    });
    let run = 0;
    held.forEach((w) => { run = Math.max(run, w); });
    return run;
  };

  // The words on the page for the eye, whatever their tags, less what is around an article: links,
  // menus, headers, footers, dialogs. It tells a page that has drawn its article from one still to do so
  // (reader.js, openWhenReady), not an article from a list.
  const AROUND = 'a, nav, header, footer, aside, dialog, [role="dialog"], [role="alertdialog"], button, select, textarea, label, script, style, noscript, template, svg';
  OBR._visibleWords = function () {
    const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let n = 0;
    while (walk.nextNode()) {
      const el = walk.currentNode.parentElement, w = OBR._countWords(walk.currentNode.data);
      if (w && el && !el.closest(AROUND) && drawn(el)) n += w;
    }
    return n;
  };

  // Focus sits where the user types: a text field or an editor. Shadow roots are followed to
  // the element that holds focus, and a same-origin frame is looked into (old forum reply boxes
  // are iframe editors: a contenteditable body or a designMode document). A cross-origin frame
  // cannot be looked into, and the frames that take focus on load there are ads and consent
  // boxes, so it does not count: it must not keep the page closed.
  OBR._typingFocus = function (doc = document) {
    let el = doc.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el === doc.body || el === doc.documentElement) return false;
    const tag = el.tagName;
    if (tag === 'IFRAME' || tag === 'FRAME') {
      let inner = null;
      try { inner = el.contentDocument; } catch (e) { /* cross-origin */ }
      return !!inner && OBR._typingFocus(inner);
    }
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return tag === 'INPUT' && !/^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i.test(el.type || '');
  };

  // A typed font value as CSS will take it — one family or a comma list, quoted or not —
  // or '' when CSS would reject it. Assigning a rejected value to style.fontFamily is a
  // silent no-op that KEEPS the previous font, so every stored font value goes through
  // this (via OBR.fontEntry). No CSS global (the service worker) means no check is
  // possible: ''. It is checked as it will be used, with a fallback after it: a lone
  // CSS-wide keyword (inherit, initial…) passes on its own and fails once a fallback follows.
  // var()/env()/attr() pass any parse check and fail only when computed, so they are refused.
  // The length bound keeps a full fontList and siteFonts small in the sync item.
  OBR.cssFontFamily = function (value) {
    const v = String(value == null ? '' : value).trim();
    if (!v || v.length > 80 || !globalThis.CSS || !CSS.supports) return '';
    if (/\b(var|env|attr)\s*\(/i.test(v)) return '';
    return CSS.supports('font-family', v + ', serif') ? v : '';
  };

  // One fontFamily / fontList entry in its stored form: a built-in token, matched without
  // case so a typed "Serif" is the built-in, else a value CSS takes; '' when neither.
  OBR.fontEntry = function (value) {
    const v = String(value == null ? '' : value).trim();
    return OBR.FONT_TOKENS.indexOf(v.toLowerCase()) >= 0 ? v.toLowerCase() : OBR.cssFontFamily(v);
  };

  // Two entries name the same font when they differ only in quotes, case or comma spacing.
  OBR.fontKey = function (entry) {
    return String(entry).replace(/["']/g, '').replace(/\s*,\s*/g, ',').trim().toLowerCase();
  };

  // The CSS font-family to draw an entry in. `siteFont` is asked only for 'site': the reader
  // passes the page's own font; without one (the Options page), Serif stands in.
  OBR.fontStackFor = function (entry, siteFont) {
    const e = OBR.fontEntry(entry);
    if (e === 'site') return (siteFont && siteFont()) || OBR.FONT_STACKS.serif;
    if (OBR.FONT_STACKS[e]) return OBR.FONT_STACKS[e];
    return e ? e + ', ' + OBR.FONT_STACKS.serif : OBR.FONT_STACKS.serif;
  };

  // The name shown for an entry: a built-in's own label, else its first family unquoted.
  OBR.fontLabel = function (entry) {
    const e = OBR.fontEntry(entry);
    const keys = { serif: 'optFontSerif', sans: 'optFontSans', site: 'optFontSite' };
    if (keys[e]) return OBR.t(keys[e]);
    return e.split(',')[0].trim().replace(/^(["'])(.*)\1$/, '$2');
  };

  // A site's own font from a settings object, or '' when it has none (or an unusable one).
  OBR.siteFontOf = function (s, host) {
    const m = s && s.siteFonts;
    if (!host || !m || typeof m !== 'object' || !Object.prototype.hasOwnProperty.call(m, host)) return '';
    return OBR.fontEntry(m[host]);
  };

  // siteFonts with `host` set to `entry` ('' removes it), as a new object. The newest goes
  // last, so past SITE_FONTS_MAX the ones set longest ago are dropped.
  OBR.withSiteFont = function (map, host, entry) {
    const m = Object.assign({}, map && typeof map === 'object' ? map : {});
    delete m[host];
    if (entry) m[host] = entry;
    const keys = Object.keys(m);
    keys.slice(0, Math.max(0, keys.length - OBR.SITE_FONTS_MAX)).forEach((k) => { delete m[k]; });
    return m;
  };

  // Read-modify-write over the stored map, so a site set from another tab is never lost.
  registerWrite('saveSiteFont', (host, entry) => {
    return OBR.updateSettings((raw) => { raw.siteFonts = OBR.withSiteFont(raw.siteFonts, host, entry); });
  });

  // Your fonts as stored, cleaned: usable entries only, no repeats, at most FONT_LIST_MAX.
  // A missing list is the default one; an empty list stays empty (Aa then offers just the
  // font in effect, plus More fonts).
  OBR.fontListOf = function (s) {
    const list = Array.isArray(s && s.fontList) ? s.fontList : OBR.DEFAULTS.fontList;
    const seen = new Set();
    const out = [];
    list.forEach((v) => {
      const e = OBR.fontEntry(v);
      if (!e || seen.has(OBR.fontKey(e)) || out.length >= OBR.FONT_LIST_MAX) return;
      seen.add(OBR.fontKey(e));
      out.push(e);
    });
    return out;
  };

  // Long-standing alias (gallery/_autoToggle, reports, tests).
  OBR._articleWordCount = function () { return OBR._proseStats().words; };

  /* ---------------------------------------------------------- auto-open shared bits
   * The in-page suppression set + page key shared by both engines and the sentinel
   * (registered content scripts and executeScript injections share the extension's
   * one isolated world per frame), the "stop auto-opening here" writer, and the
   * transient status chip. */

  // Suppression key: origin+pathname+SEARCH. Query-routed forums (viewtopic.php?t=123)
  // put every topic on one pathname — an Esc keyed on pathname alone would silence the
  // whole forum. The set is in-memory (page-session lifetime), so it keeps the whole query as
  // text; OBR.positionKey, whose key is stored, keeps only a fingerprint of it.
  // A hash that is a path (#/post/7, #!/post/7) is the page on a site that routes by it, so it is
  // part of the key. Any other hash is a place on the page, and a scroll-spy rewrites it all the time.
  OBR._autoPageKey = function (loc = location) {
    try { return loc.origin + loc.pathname + loc.search + hashPath(loc); }
    catch (e) { return (globalThis.location && location.href) || ''; }
  };
  OBR._autoOpenCurrent = (key) =>
    key === OBR._autoPageKey() && !OBR._autoSuppressed?.has(key);

  // Record a user-initiated dismissal of reading mode on this page. The sentinel never
  // auto-opens a recorded page again this page session; a full reload starts fresh.
  OBR._autoSuppress = function () {
    (OBR._autoSuppressed = OBR._autoSuppressed || new Set()).add(OBR._autoPageKey());
  };

  // Clear the auto flag on whichever rule matched the current URL (possibly a path
  // rule), KEEPING its mode — "stop automating" must not also forget "this site is a
  // gallery site". True means saved, null means already off, false means the save failed.
  OBR.stopAutoRule = async function (url, write) {
    let alreadyOff = false;
    const saved = await write((raw) => {
      const rule = OBR.matchSiteRuleEx(url, raw.siteRules);
      if (!rule || !rule.auto) { alreadyOff = true; return false; }
      raw.siteRules = OBR.setRuleAuto(raw.siteRules, rule.match, false);
    });
    return alreadyOff ? null : saved;
  };

  // Relay to the service worker rather than clearing the flag here. A content script cannot
  // call permissions.remove, so doing it in-page would clear `auto` while KEEPING the site
  // grant — the chip and the context menu share the verb "Stop auto-opening", and they must
  // not differ in what happens to the permission. The SW's stopAutoOpen owns both halves.
  // Only the standalone harness has a local store without an extension worker.
  OBR._stopAutoHere = async function () {
    const url = location.href;
    const resp = await OBR.sendSW({ type: 'obr-stop-auto' });
    if (!resp && !OBR._hadCtx) return OBR.stopAutoRule(url, OBR.updateSettings);
    return resp?.ok === null ? null : !!resp?.ok;
  };

  // Transient auto-open status chip, in its OWN tiny shadow host so it rides above
  // either engine's overlay — and can exist with no engine at all (the enable-time
  // confirmation, §3.1 of docs/auto-open-spec.md). kind: 'opened' (auto-opened; carries
  // the Stop button) | 'enabled' (auto-open armed but this page did not open) | 'skipped' (the first
  // page of a site that auto-open left closed; carries Open anyway) | 'stopped'
  // (feedback after Stop) | 'waiting' (a shared link's page still to draw its article: openWhenReady) and
  // 'checking' (auto-open has looks left on this page), both with Open now and a bar that is full when
  // the wait is over; `detail` is how long that is, in ms ('enabled': the site's name). Closing either mode takes it down: no chip about reading mode stays on
  // a page that no longer shows it. Best-effort UI: never throws into an open().
  // Shared bottom-chip shell (the auto-open chip and the engagement chip must look like
  // one family — same position, same skin).
  const CHIP_CSS = `
    .chip { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
      z-index: 2147483647; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 9px;
      padding: 8px 10px 8px 14px; border-radius: 12px;
      font: 12.5px/1.4 -apple-system, system-ui, "PingFang SC", sans-serif;
      background: rgba(24,25,30,.96); color: #eee;
      box-shadow: 0 8px 26px rgba(0,0,0,.35); max-width: 92vw; }
    .msg { opacity: .92; }
    button { border: none; cursor: pointer; border-radius: 7px; font: inherit; }
    .stop { background: #7c6cff; color: #fff; padding: 5px 11px; white-space: nowrap; }
    .stop:hover { background: #6a59f2; }
    .alt { background: rgba(255,255,255,.14); color: #ddd; padding: 5px 11px; white-space: nowrap; }
    .alt:hover { background: rgba(255,255,255,.26); }
    .x { background: transparent; color: inherit; opacity: .6; padding: 4px 7px; }
    .x:hover { opacity: 1; }
    .waits { overflow: hidden; }
    .bar { position: absolute; left: 0; bottom: 0; width: 100%; height: 3px; background: #7c6cff;
      transform-origin: left; animation: obr-wait linear both; }
    @keyframes obr-wait { from { transform: scaleX(0); } }
    .obr-share-fallback { display: flex; flex-direction: column; gap: 4px; opacity: .92; }
    .obr-share-field { width: min(560px, 80vw); font: inherit; color: inherit;
      background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.3);
      border-radius: 7px; padding: 5px 9px; }`;

  let chipTimer = null;
  // The kind of chip that is up, or ''. It is kept on the chip: opening a mode runs this file again on
  // the page, and a variable here would start over with the chip still up.
  OBR._chipUp = () => document.getElementById('obr-auto-chip-host')?.dataset.kind || '';
  // Takes the chip down, if one is up (`only`: if it is of that kind). Both modes call it on open too:
  // the chip rides above every overlay, so one the page still shows would sit on the text.
  OBR._hideAutoChip = function (only) {
    if (only && only !== OBR._chipUp()) return;
    clearTimeout(chipTimer);
    const prev = document.getElementById('obr-auto-chip-host');
    if (prev) prev.remove();
  };
  OBR._showAutoChip = function (kind, detail) {
    try {
      // A shared link's wait ends in an open, so auto-open's own word on the same page would contradict it.
      if ((kind === 'checking' || kind === 'skipped') && OBR._chipUp() === 'waiting') return;
      OBR._hideAutoChip();
      const made = OBR.makeShadowHost('obr-auto-chip-host');
      const el = made.host, root = made.root;
      el.dataset.kind = kind;
      OBR.adoptStyles(root, CHIP_CSS);
      const chip = document.createElement('div');
      chip.className = 'chip';
      const msg = document.createElement('span');
      msg.className = 'msg';
      const gone = () => { clearTimeout(chipTimer); el.remove(); };
      const withStop = kind === 'opened', waits = kind === 'waiting' || kind === 'checking';
      if (withStop) {
        msg.textContent = OBR.t('autoChipOpened');
        const stop = document.createElement('button');
        stop.className = 'stop';
        stop.textContent = OBR.t('autoChipStop');
        stop.addEventListener('click', () => {
          clearTimeout(chipTimer);
          stop.disabled = true;
          OBR._stopAutoHere().then((ok) => {
            if (!el.isConnected) return;
            if (ok === null) return gone();
            if (ok) return OBR._showAutoChip('stopped');
            stop.disabled = false;
            msg.textContent = OBR.t('optSaveFailed');
            chipTimer = setTimeout(gone, 6000);
          });
        });
        chip.append(msg, stop);
      } else if (kind === 'skipped' || waits) {
        msg.textContent = OBR.t(kind === 'skipped' ? 'autoChipSkipped' : kind === 'waiting' ? 'autoChipWaiting' : 'autoChipChecking');
        const go = document.createElement('button');
        go.className = 'stop';
        go.textContent = OBR.t(waits ? 'autoChipOpenNow' : 'autoChipOpenAnyway');
        go.addEventListener('click', () => {
          gone();
          if (kind === 'waiting') OBR.open({ trigger: 'shared' });
          else OBR.sendSW({ type: 'obr-open-skipped', pageKey: OBR._autoPageKey() });
        });
        chip.append(msg, go);
        if (waits) {
          const bar = document.createElement('span');
          bar.className = 'bar';
          bar.style.animationDuration = detail + 'ms';
          chip.classList.add('waits');
          chip.append(bar);
        }
      } else {
        msg.textContent = kind === 'stopped'
          ? OBR.t('autoChipStopped')
          : OBR.t('autoChipEnabled', [detail || '']);
        chip.append(msg);
      }
      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '✕';
      x.setAttribute('aria-label', OBR.t('autoChipDismiss'));
      x.addEventListener('click', () => {
        gone();
        if (waits) OBR._autoSuppress(); // no opening by itself on this page: whoever waits looks here
      });
      chip.append(x);
      root.append(chip);
      // Whoever waits takes its own message down. The spare seconds are for a mode still loading, and an
      // open that never comes.
      chipTimer = setTimeout(gone, waits ? detail + 5000 : withStop ? 6000 : 5000);
    } catch (e) { /* chip is best-effort — never break an open over it */ }
  };

  /* -------------------------------------------------- one-time engagement chip
   * "Enjoying Open Book Reader? ★ Rate it · Share · Send feedback" — EQUAL siblings
   * (deliberately no "enjoying it? yes/no" pre-screen: that's soft review-gating). Shown
   * only via OBR._maybeEngageAsk on a USER-initiated close — never during reading — and
   * hard-capped by _shouldAskEngage. Rate opens the store's review page; Share copies the
   * invite; Feedback rides the existing report pipeline. Any action marks the ask done
   * (synced) so no surface ever asks again. */
  let engageChipTimer = null;
  OBR._showEngageChip = function () {
    try {
      ['obr-auto-chip-host', 'obr-engage-chip-host'].forEach((id) => {
        const p = document.getElementById(id);
        if (p) p.remove();
      });
      clearTimeout(engageChipTimer);
      const made = OBR.makeShadowHost('obr-engage-chip-host');
      const el = made.host, root = made.root;
      OBR.adoptStyles(root, CHIP_CSS);
      const chip = document.createElement('div');
      chip.className = 'chip';
      const gone = () => { clearTimeout(engageChipTimer); el.remove(); };
      const done = () => OBR.markEngageDone();
      const msg = document.createElement('span');
      msg.className = 'msg';
      msg.textContent = OBR.t('colophonAsk');
      const rate = document.createElement('button');
      rate.className = 'stop';
      rate.textContent = OBR.t('colophonRate');
      rate.addEventListener('click', () => {
        done();
        try { globalThis.open(OBR.STORE_REVIEWS_URL, '_blank', 'noopener'); } catch (e) { /* */ }
        gone();
      });
      // Share confirms IN the chip (or, when the page refused the clipboard, holds the
      // invite selected for a manual copy), so the chip outlives the click.
      const share = document.createElement('button');
      share.className = 'alt';
      share.textContent = OBR.t('colophonShare');
      share.addEventListener('click', () => {
        // The chip sits outside the reader's host, so no door guards it: after an extension
        // reload OBR.t echoes keys, and the clipboard would get the literal "shareInvite".
        if (OBR._ctxDead()) { gone(); return; }
        const copied = OBR.copyInvite('chip');
        done();
        copied.then((ok) => {
          clearTimeout(engageChipTimer);
          chip.textContent = '';
          if (ok) {
            msg.textContent = OBR.t('shareCopied');
            chip.append(msg);
            engageChipTimer = setTimeout(gone, 3000);
          } else {
            const box = OBR._shareFallback(OBR.shareInvite('chip'));
            chip.append(box, x);
            box.querySelector('.obr-share-field').focus();
            engageChipTimer = setTimeout(gone, 30000);
          }
        });
      });
      const fb = document.createElement('button');
      fb.className = 'alt';
      fb.textContent = OBR.t('colophonFeedback');
      fb.addEventListener('click', () => {
        done();
        try { OBR.reportBroken && OBR.reportBroken({ source: 'engage-chip' }); } catch (e) { /* */ }
        gone();
      });
      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '✕';
      x.setAttribute('aria-label', OBR.t('autoChipDismiss'));
      x.addEventListener('click', gone); // dismiss ≠ "never": the asks counter caps at 2 anyway
      chip.append(msg, rate, share, fb, x);
      root.append(chip);
      // Longer than the auto chip (two choices to read), still transient — the page is
      // the user's again either way.
      engageChipTimer = setTimeout(gone, 15000);
    } catch (e) { /* best-effort — never break a close over it */ }
  };

  // Two tabs may close together. Check the cap and the gap against the same
  // stored value we increment, so only one can claim this ask.
  registerWrite('claimEngageAsk', async (ts) => {
    const usage = await OBR.loadUsage();
    return !!await engageStore.patch((p) => OBR._shouldAskEngage(usage, p, ts)
      ? { ...p, asks: (p.asks || 0) + 1, lastAsk: ts } : null);
  }, { passive: true });

  // An ignored ask must count toward the cap. Incognito claims nothing and shows nothing.
  OBR._maybeEngageAsk = async function (now) {
    const ts = typeof now === 'number' ? now : Date.now();
    if (!await OBR.claimEngageAsk(ts)) return false;
    OBR._showEngageChip();
    return true;
  };
})();

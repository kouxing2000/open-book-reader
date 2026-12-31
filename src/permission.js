/* Open Book Reader — optional-permission prompt.
 *
 * Opened in a popup window by the service worker when a download needs a permission
 * the extension doesn't yet hold. A content script can't call permissions.request,
 * and a message to the SW loses the user gesture — but the click on "Allow" here is a
 * genuine gesture, so this page can request the permission, then report back. */
(async function () {
  // The worker leaves what to ask for in memory under this page's request number (openPermPopup in
  // background.js). The buttons start disabled in the HTML until it is read.
  const key = OBR.PERM_PREFIX + new URLSearchParams(location.search).get('request');
  const ask = await chrome.storage.session.get(key).then((d) => d[key], () => null);
  if (!ask) return finish(false); // answered already, or reopened from the history
  const { permissions: perms = [], origins = [], reason = '', host = '' } = ask;

  const request = {};
  if (perms.length) request.permissions = perms;
  if (origins.length) request.origins = origins;

  // Localize the static UI (title + buttons) through OBR.t (content/settings.js, loaded first);
  // the hardcoded English in the HTML is the fallback. Painted at once, then again in the
  // Language setting's language once it has loaded.
  const msg = (k, fb, subs) => { const m = OBR.t(k, subs); return m && m !== k ? m : fb; };
  function paint() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const m = msg(el.getAttribute('data-i18n'), ''); if (m) el.textContent = m;
    });
    document.documentElement.lang = OBR.uiLang() || 'en';
    paintWhy();
  }

  // Explain in plain language what's being asked and why. `reason=auto-open` marks the
  // per-site auto-open flow (an origin request for just that site); `reason=shared-links` is
  // the opt-in to open shared links straight in reading mode (all sites, asked from the share
  // landing page); a plain origins request is the cross-origin picture fetch of a gallery ZIP
  // or an EPUB.
  function paintWhy() {
    document.getElementById('why').textContent =
      reason === 'shared-links'
        ? msg('permWhySharedLinks', 'To open the articles friends share with you straight in reading mode, Open Book Reader needs permission to read the page it opens for you. It uses this permission only when you open a shared link, save images or an EPUB, or visit a site you turned auto-open on for. Everything stays on your device — nothing is collected or sent anywhere — and you can turn it off any time in Open Book’s Site access settings.')
        : reason === 'auto-open' && origins.length
        ? msg('permWhyAutoOpen', 'To open reading mode automatically on ' + (host || 'this site') + ', Open Book Reader needs permission to check that site’s pages when they load. Everything stays on your device — nothing is collected or sent anywhere.', [host || 'this site'])
        : origins.length
          ? msg('permWhyZip', 'To put these pictures in the file you are saving, Open Book Reader needs permission to fetch them from the sites they live on. The file is saved only to your device — nothing is sent anywhere else.')
          : msg('permWhyDownloads', 'Open Book Reader needs permission to save files to your Downloads folder.');
  }
  paint();
  OBR.loadSettings().then((s) => OBR.useUiLanguage(s.uiLanguage)).then(paint, () => { /* Chrome's language stands */ });

  function finish(granted) {
    const report = () => {
      chrome.storage.session.remove(key, () => void chrome.runtime.lastError); // the worker that asked may be gone
      chrome.runtime.sendMessage({ type: 'obr-perms-result', granted: !!granted }, () => {
        void chrome.runtime.lastError;
        window.close();
      });
    };
    // Auto-open's rule is written HERE on Allow, and only here. The worker that asked routinely
    // dies while the prompt is up, so this page has to write it; a worker that survives only reads
    // storage back, because a worker write would turn a failed save here followed by Cancel into a
    // rule the user declined. Only for the site these origins were built from, so the host named
    // cannot differ from the access Chrome just granted.
    const OBR = globalThis.OBR;
    if (granted && reason === 'auto-open' && host && OBR && OBR.storeAutoRule &&
        OBR.originsForRule(host).join(',') === origins.join(',')) {
      return void OBR.storeAutoRule(host, (saved) => {
        if (saved) report();
        else document.getElementById('why').textContent = msg('optSaveFailed', "Couldn't save — try again");
      });
    }
    report();
  }

  // A ZIP or an EPUB asks for the origins its images actually live on (background.js permsFor),
  // so LIST them — "Allow" should be an informed click, not a leap of faith. The auto-open
  // flow names its one site in the `why` text already, so it skips the list.
  const isZip = origins.length && reason !== 'auto-open' && reason !== 'shared-links';
  if (isZip) {
    const list = document.getElementById('origins');
    origins.forEach((o) => {
      const li = document.createElement('li');
      // '*://host/*' -> 'host'. Show the host, not the match-pattern syntax.
      li.textContent = o.replace(/^\*:\/\//, '').replace(/\/\*$/, '');
      list.appendChild(li);
    });
    list.hidden = false;
    document.getElementById('sitesIntro').hidden = false;
  }

  function requestAndFinish(req) {
    try {
      chrome.permissions.request(req, (granted) => { void chrome.runtime.lastError; finish(granted); });
    } catch (e) {
      finish(false);
    }
  }

  document.getElementById('allow').addEventListener('click', () => requestAndFinish(request));

  // The escape hatch for people who download a lot: one broad grant instead of a prompt per
  // new CDN. Deliberately styled as a quiet secondary link — broad access stays available but
  // never the path of least resistance, and it's now an explicit choice rather than (as it was)
  // what every ZIP download silently asked for.
  if (isZip) {
    const all = document.getElementById('allowAll');
    all.hidden = false;
    all.addEventListener('click', () => requestAndFinish({ origins: ['<all_urls>'] }));
    const hint = document.getElementById('allowAllHint');
    if (hint) hint.hidden = false; // explain the tradeoff so it's an informed choice
  }

  document.getElementById('cancel').addEventListener('click', () => finish(false));
  document.querySelectorAll('.actions button').forEach((b) => { b.disabled = false; });

  // Size the popup to its content. The SW opens a FIXED-height window (it can't know the
  // content height before load), so a multi-origin picture prompt overflowed it and clipped the
  // "Allow all sites instead" link right off the bottom — the escape hatch existed but was
  // invisible. The origins list self-caps at 132px (scrolls beyond), so the needed height is
  // bounded even for a gallery spanning many CDNs. Best-effort: never block the prompt if the
  // windows API is unavailable. `windows` needs no permission (we already use windows.create).
  function fitWindowToContent() {
    try {
      if (!(chrome.windows && chrome.windows.getCurrent && chrome.windows.update)) return;
      const frame = Math.max(0, window.outerHeight - window.innerHeight); // titlebar etc.
      const needed = document.documentElement.scrollHeight + frame + 8;   // +8 breathing room
      chrome.windows.getCurrent((w) => {
        void chrome.runtime.lastError;
        if (!w || typeof w.id !== 'number') return;
        if (needed > window.outerHeight) chrome.windows.update(w.id, { height: needed }, () => { void chrome.runtime.lastError; });
      });
    } catch (e) { /* leave the window at its default size */ }
  }
  requestAnimationFrame(fitWindowToContent); // after layout settles
})();

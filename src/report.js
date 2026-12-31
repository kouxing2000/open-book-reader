// Report page logic. MUST be an external file — MV3 extension pages run under a strict CSP
// (script-src 'self') that blocks inline <script>, so an inline version silently never runs
// (the Send button stays disabled, diagnostics stay empty). See src/report.html.

// ── CONFIG (feedback collector Google Form) ─────────────────────────
// The report page posts to the shared feedback collector form (a single-paragraph Google Form;
// see tools/feedback-form/). Paste its formResponse URL + single entry id here (the same ones
// site/uninstall.html uses). Leave blank to use the email path only (works out of the box).
var GFORM_ACTION = 'https://docs.google.com/forms/d/e/1FAIpQLSe-dBYo1dGI_sDYqo9VInP7bgXXrV4KvxXILTCIkzW-rGT1AA/formResponse';
var GFORM_ENTRY_REPORT = 'entry.913964143';  // the single paragraph field (shared collector form)
var FEEDBACK_EMAIL = 'studio.peach.go+open-book-reader@gmail.com';
// ────────────────────────────────────────────────────────────────────

// Localize the static UI: fill [data-i18n] (textContent), [data-i18n-placeholder], and
// [data-i18n-title] through OBR.t (content/settings.js, loaded first); the hardcoded English in
// the HTML stays as the fallback if a message is missing. Run at once, then again in the
// Language setting's language once it has loaded.
function localize() {
  var get = function (k) { var m = OBR.t(k); return m !== k ? m : ''; };
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    var m = get(el.getAttribute('data-i18n')); if (m) el.textContent = m;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
    var m = get(el.getAttribute('data-i18n-placeholder')); if (m) el.setAttribute('placeholder', m);
  });
  document.querySelectorAll('[data-i18n-title]').forEach(function (el) {
    var m = get(el.getAttribute('data-i18n-title')); if (m) el.setAttribute('title', m);
  });
  document.documentElement.lang = OBR.uiLang() || 'en';
}
localize();
OBR.loadSettings().then(function (s) { return OBR.useUiLanguage(s.uiLanguage); })
  .then(localize, function () { /* Chrome's language stands */ });

// The worker leaves the diagnostics in memory (openReportPage in background.js) and names their key
// after the #. Read once, then removed, so a reload of this page starts without them.
var meta = {};

var descEl = document.getElementById('desc');
var emailEl = document.getElementById('email');
var send = document.getElementById('send');

// Show exactly what will be included (transparency). Nothing can be sent before it is known.
var ready = false;
function showDiagnostics(found) {
  meta = found || {};
  document.getElementById('diag').textContent = JSON.stringify(meta, null, 2);
  ready = true;
  refresh();
}
function refresh() { send.disabled = !ready || !descEl.value.trim(); }
descEl.addEventListener('input', refresh);
(function () {
  var key = location.hash.slice(1);
  if (key.indexOf(OBR.REPORT_PREFIX) !== 0) { showDiagnostics(null); return; }
  chrome.storage.session.get(key, function (d) {
    showDiagnostics(chrome.runtime.lastError ? null : d && d[key]);
    chrome.storage.session.remove(key, function () { void chrome.runtime.lastError; });
  });
})();

// Build the [feedback-meta v1] body — mirrors settings.js _buildReportMailto EXACTLY so email
// and form reports are byte-identical. `withReporter` adds reporterEmail to the JSON (the form
// path — the bridge's envelope From is the operator, so the reply address must travel in the
// marker); the email path omits it, so a reply goes to the sender's own address.
function buildBody(withReporter) {
  var m = {};
  for (var k in meta) if (Object.prototype.hasOwnProperty.call(meta, k)) m[k] = meta[k];
  var email = emailEl.value.trim();
  if (withReporter) m.reporterEmail = email || null;
  var lines = [
    descEl.value.trim() || '[No description provided]', '', '---',
    'App: ' + (m.app || 'open-book-reader'),
    'Version: ' + (m.version || '(unknown)'),
    'Platform: ' + (m.platform || 'chrome'),
    'Page: ' + (m.pageUrl || '(unknown)'),
    'Mode: ' + (m.mode || '(unknown)'),
  ];
  if (typeof m.imageCount === 'number') lines.push('Images detected: ' + m.imageCount);
  if (typeof m.proseWords === 'number') lines.push('Prose words: ' + m.proseWords);
  if (m.failure) lines.push('Failure: ' + m.failure.state + (m.failure.by ? ' (' + m.failure.by + ')' : ''));
  lines.push('', '[feedback-meta v1]', JSON.stringify(m));
  return lines.join('\n');
}

function subjectHost() {
  try { return ' on ' + new URL(meta.pageUrl).hostname; } catch (e) { return ''; }
}
function mailtoHref() {
  // Honor a typed reply address on the email path too: if the user filled #email, carry it as
  // reporterEmail so a reply goes THERE (not to whatever account their mail client sends from,
  // which may be a shared/family address). Empty #email → omit it → a reply goes to the sender.
  var withReporter = !!emailEl.value.trim();
  return 'mailto:' + FEEDBACK_EMAIL +
    '?subject=' + encodeURIComponent('Open Book Reader — problem' + subjectHost()) +
    '&body=' + encodeURIComponent(buildBody(withReporter));
}

function done() {
  document.getElementById('form-wrap').classList.add('hidden');
  document.getElementById('thanks').classList.remove('hidden');
}

document.getElementById('mailLink').addEventListener('click', function (e) {
  e.preventDefault();
  if (!ready) return;
  window.location.href = mailtoHref();
  done();
});

send.addEventListener('click', function () {
  if (!descEl.value.trim()) return;
  if (GFORM_ACTION && GFORM_ENTRY_REPORT) {
    var f = document.createElement('form');
    f.action = GFORM_ACTION; f.method = 'POST'; f.target = 'gform_sink';
    var i = document.createElement('input');
    i.type = 'hidden'; i.name = GFORM_ENTRY_REPORT; i.value = buildBody(true); // form path carries reporterEmail
    f.appendChild(i);
    document.body.appendChild(f);
    f.submit();
    done();
  } else {
    // No form configured yet → fall back to the mail client.
    window.location.href = mailtoHref();
    done();
  }
});

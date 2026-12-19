// Welcome page localization. MUST be an external file — MV3 extension pages block inline
// <script> (CSP script-src 'self'), so an inline version never runs and the page would show
// only the hardcoded English. See src/welcome.html.

// Fill each [data-i18n] through OBR.t (OBR comes from content/settings.js, loaded first); the
// hardcoded English in the HTML stays as a fallback (__MSG__ substitution doesn't work in HTML
// bodies, so we do it in JS). Run once at once, and again in the Language setting's language.
function localize() {
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    var key = el.getAttribute('data-i18n');
    var m = OBR.t(key);
    if (m && m !== key) el.textContent = m;
  });
  var lang = OBR.uiLang();
  if (lang) document.documentElement.lang = lang;
}
localize();
var settingsReady = OBR.loadSettings();
var languageReady = settingsReady
  .then(function (s) { return OBR.useUiLanguage(s.uiLanguage); })
  .then(localize, function () { /* Chrome's language stands */ });

// "Share with a friend" copies the invite. Bound after the localization above, because the link
// restores its current label.
try { OBR.bindShareLink(document.getElementById('share-link'), 'welcome'); } catch (e) { /* */ }

// The vertical-text card: for a browser in Traditional Chinese (zh-TW, zh-HK, zh-MO or a zh-Hant
// tag) that can lay vertical pages out. This page opens once, on install; either answer also
// records that it was asked, so the card never comes back. Closing the tab without an answer
// leaves the setting off. Its words follow the page's language, which for a Hong Kong or Macau
// browser following Chrome is Traditional Chinese (settings.js, "UI language").
try {
  var uiLang = (chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || '';
  if (/^zh[-_](tw|hk|mo|hant)\b/i.test(uiLang) && OBR.verticalSupported()) {
    Promise.all([settingsReady, languageReady]).then(function (got) {
      var s = got[0];
      if (s.verticalAsked) return;
      var card = document.getElementById('vert-card');
      var show = function (state) {
        card.querySelector('.vert-ask').hidden = state !== 'ask';
        card.querySelector('.vert-sample').hidden = state === 'kept';
        card.querySelector('.vert-done').hidden = state !== 'done';
        card.querySelector('.vert-kept').hidden = state !== 'kept';
      };
      var answer = function (on) {
        OBR.saveSettings({ verticalText: on, verticalAsked: true });
        show(on ? 'done' : 'kept');
      };
      card.querySelector('.vert-yes').addEventListener('click', function () { answer(true); });
      card.querySelector('.vert-no').addEventListener('click', function () { answer(false); });
      card.querySelector('.vert-undo').addEventListener('click', function () { answer(false); });
      show('ask');
      card.hidden = false;
    });
  }
} catch (e) { /* no card: the setting stays off */ }

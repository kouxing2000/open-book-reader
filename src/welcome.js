// Welcome page localization. MUST be an external file — MV3 extension pages block inline
// <script> (CSP script-src 'self'), so an inline version never runs and the page would show
// only the hardcoded English. See src/welcome.html.

// Fill each [data-i18n] from chrome.i18n; the hardcoded English in the HTML stays as a
// fallback (__MSG__ substitution doesn't work in HTML bodies, so we do it in JS).
document.querySelectorAll('[data-i18n]').forEach(function (el) {
  try {
    var m = globalThis.chrome && chrome.i18n && chrome.i18n.getMessage(el.getAttribute('data-i18n'));
    if (m) el.textContent = m;
  } catch (e) { /* keep the English fallback */ }
});
try {
  var lang = globalThis.chrome && chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage();
  if (lang) document.documentElement.lang = lang;
} catch (e) { /* */ }

// "Share with a friend" copies the invite (OBR comes from content/settings.js, loaded first).
// Bound after the localization above, because the link restores its current label.
try { OBR.bindShareLink(document.getElementById('share-link'), 'welcome'); } catch (e) { /* */ }

// The vertical-text card: for a browser in Traditional Chinese (zh-TW, zh-HK, zh-MO or a zh-Hant
// tag) that can lay vertical pages out. This page opens once, on install; either answer also
// records that it was asked, so the card never comes back. Closing the tab without an answer
// leaves the setting off.
try {
  var uiLang = (chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || '';
  if (/^zh[-_](tw|hk|mo|hant)\b/i.test(uiLang) && OBR.verticalSupported()) {
    // Chrome finds no zh_HK catalog for a Hong Kong or Macau browser and falls back to English,
    // so the card takes its words from zh_TW there.
    var cardWords = /^zh[-_](hk|mo|hant)\b/i.test(uiLang)
      ? fetch(chrome.runtime.getURL('_locales/zh_TW/messages.json'))
        .then(function (r) { return r.json(); })
        .catch(function () { return null; })
      : Promise.resolve(null);
    Promise.all([OBR.loadSettings(), cardWords]).then(function (got) {
      var s = got[0];
      var words = got[1];
      if (s.verticalAsked) return;
      var card = document.getElementById('vert-card');
      if (words) {
        card.querySelectorAll('[data-i18n]').forEach(function (el) {
          var m = words[el.getAttribute('data-i18n')];
          if (m && m.message) el.textContent = m.message;
        });
        card.lang = 'zh-Hant';
      }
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

# Open Book Reader

<p align="center">
  <img src="site/img/01-reader-paper.png" alt="Open Book Reader turns any article into a calm two-page open book" width="820">
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/kmcomogkbbdjhfocbncljmgcnfmaljca"><b>Install from the Chrome Web Store</b></a>
  &nbsp;·&nbsp;
  <a href="https://openbook.peach-studio.com/">Website</a>
</p>

Turn any long web article into a **two-page open-book view** with keyboard page-flipping.
Extracts the article with Mozilla Readability, paginates it into left/right pages, and lets
you flip with the arrow keys — with a realistic page-turn (soft paper curl or 3D book), paper /
light / dark themes, adjustable font, all settings synced.

**Open source (MIT).** The whole extension lives in this repo — reading happens entirely on your
device, with no tracking and no analytics, so you can read every line and verify that yourself.

## Load unpacked (development)

1. Go to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder
4. On any article, click the toolbar 📖 icon or press **Alt+B**

## Controls

| Action | Keys |
|---|---|
| Next / prev page | `→` `↓` `Space` `PageDown` `L` / `←` `↑` `PageUp` `J` |
| First / last | `Home` / `End` |
| Font size | `+` / `−` |
| Theme | `T` |
| Pick the content on the page | `I` |
| Remove a piece from the article | `X`, then click it on the page |
| Vertical / horizontal text | `V` / `H` (Chinese and Japanese articles; in vertical text `←` is the next page) |
| Exit | `Esc` or click the toolbar icon again |
| Page edges | click left / right edge to flip |

The reader **resumes where you left off** — reopen an article and you land on the same page —
and shows a slim progress bar plus an estimated reading time as you go.

Settings (font, theme, width, spine, line height) live on the options page and sync via
`chrome.storage.sync`. Per-article reading positions are kept locally (`chrome.storage.local`),
not synced.

## Architecture

```
manifest.json            MV3: action + 2 commands + permissions
src/background.js        service worker — injects engine on gesture; runs downloads
src/content/
  settings.js            shared defaults + storage helpers (globalThis.OBR)
  readability.js         bundled Mozilla Readability (Apache-2.0)
  reader.style.js        reader stylesheet (OBR._readerCSS) — injected before reader.js
  qrcode.js              bundled qrcode-generator (MIT) — the print branding QR
  reader.js              text engine: extract → paginate → navigate (Shadow DOM)
  zip.js                 minimal ZIP writer (OBR._buildZip)
  epub.js                an article as an EPUB, its pictures inside (OBR._buildEpub)
  gallery.js             image mode: Wall masonry / Ordered rows + lightbox + image filter (Shadow DOM)
  notice.js              page-level banner — used when the reader's own UI can't be trusted
  sentinel.js            auto-open sentinel — runs only on sites you explicitly enable auto-open for
src/options/             options page (html + js)
src/welcome.html         first-run page · src/report.html  report a problem
src/blocked.html         "not available on this page" · src/permission.html  optional-permission ask
_locales/                one dir per UI language; the manifest's __MSG_*__ (store title + summary) resolve here
icons/                   16/32/48/128
```

Two modes: **text** (Alt+B) and **image gallery** (Alt+Shift+B). The gallery offers a
masonry **Wall** for browsing and an **Ordered** layout that reads images in sequence
(webtoons/manga — one page at a time at max size), plus a per-site filter that hides
avatars and other repeated noise. The engine is injected **only when invoked** — nothing
runs against any page otherwise (the exceptions are opt-in: per-site auto-open, below, and
shared links; see Permissions). Styles use
Constructable Stylesheets inside a Shadow DOM, so strict-CSP sites can't block or interfere.

**Per-site auto-open (opt-in):** right-click → *Auto-open on this site*, and pages there open
in reading mode with zero clicks. On Smart pick (what a site with no default view gets), only
content pages — forum topics, manga chapters, articles — open, and list and search pages stay
closed: the decision ladder is deliberately strict. A page it leaves closed gets a grey mark on the
toolbar icon, and the first one on a site after the browser starts, a short note with
*Open anyway*. A site
set to Reader or Gallery opens every matching page in that mode. `Esc` always closes (and remembers that page for
the session), and the reader's status pill (in the gallery, a chip) offers Stop auto-opening on this site (design + rationale in
`docs/auto-open-spec.md`). Enabling asks once for a permission scoped to that site only.

## Permissions

Installed with a minimal set — nothing scary at install time:

- `activeTab` + `scripting` — render the reader/gallery on the page you invoke it on
- `storage` — remember your settings
- `contextMenus` — the right-click "Open in Book Reader" menu and per-site rules
- `commands` (manifest) — the Alt+B / Alt+Shift+B shortcuts

Requested **only on first use, never at install** (optional permissions):

- `downloads` — save images you explicitly download from the gallery
- host access to **the sites the images live on** — fetch image bytes cross-origin to bundle a
  ZIP, or fill an EPUB, you request. Least privilege: the prompt lists those hosts and asks only
  for them; it never asks for all sites by default
- all-sites host access (`<all_urls>`) — only through one of two explicit choices: the
  picture prompt's "Allow all sites instead" link, for people who save a lot, or, on a shared-link
  page, the opt-in to open shared links straight in reading mode. It is one grant, so either
  choice enables both uses, and it also covers the sites you turned auto-open on for
- per-site host access — granted when you turn on auto-open for a site (a per-origin subset
  of the same optional host permission), so the tiny sentinel can run there on page load
- your installed fonts — Chrome's own `local-fonts` prompt, not a manifest permission, asked only
  when you click "Choose from installed fonts" in Options → Reading font. The Options page reads
  the font names to list them; nothing is sent anywhere, and only the fonts you add are saved

Any of these grants that covers a site also lets a shared article on that site open straight
in reading mode when you follow a share link to it.

No data collection, no telemetry; nothing reaches the developer unless you choose to send a
problem report. The extension makes network requests **only when you explicitly download
images or save an article as an EPUB** (the browser fetches those image URLs to save them) or
send a report through the Report page's web form. Core reading/extraction is fully local —
auto-open included: the sentinel reads the page locally to decide, and transmits nothing.

## Store assets

`npm run screenshots` loads the unpacked extension into headless Chromium and writes the
Chrome Web Store listing images to `store-assets/` (gitignored — regenerate any time):

- a set of 1280×800 feature shots (text reader paper, dark/multi-column, gallery masonry, lightbox,
  options page, and before/after comparison frames) — see `store-assets/` for the current inventory
- a 440×280 promo tile

Shots are driven by the demo fixtures in `tests/fixtures/demo-*.html`, so they need no network.

## Website

The public landing page + privacy policy live in `site/` and are hosted on **GitHub Pages**,
auto-deployed by `.github/workflows/pages.yml` on every push to `master`:

- **Site:** https://openbook.peach-studio.com/
- **Privacy policy:** https://openbook.peach-studio.com/privacy.html (use this URL in the store listing)

Static HTML, no build step — just edit `site/` and push. (One-time repo setup: **Settings →
Pages → Build and deployment → Source = "GitHub Actions"**.)

(The screenshots in `site/img/` are copies of `store-assets/` — refresh them after
`npm run screenshots` if the UI changes.)

## Store listing

Web Store listing copy (description, permission justifications, privacy answers, URLs,
and the localized descriptions) is kept in the project's private `.meta/` — deliberately
out of this public repo — since it's publishing/ops material, not code. Listing fields are
dashboard-only; the API (`npm run deploy`) only uploads/publishes the package.

## Before publishing (checklist)

- [x] Set `homepage_url` in `manifest.json` to the live site
- [x] Host the privacy policy publicly — https://openbook.peach-studio.com/privacy.html
- [x] Capture 1280×800 screenshots + 440×280 promo tile — `npm run screenshots`
- [ ] Data-disclosure form: **no data collected**; network requests happen only on a user action:
      an image download, an article saved as an EPUB, or a problem report sent through the
      Report page's web form. `downloads` and host access are optional and requested when a
      download or an EPUB first needs them (host access scoped to the image hosts, not
      `<all_urls>`), so install asks for none of them.
- [ ] Confirm single-purpose description matches behavior
- [ ] Bump `version` per release
- [ ] Update the "Add to Chrome" link in `site/index.html` once the store listing is live

## Contributing

Contributions welcome — it's a no-build, zero-dependency extension, so the loop is just edit +
reload. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the dev setup and the reload gotcha,
[`CHANGELOG.md`](CHANGELOG.md) for the release history, and [`SECURITY.md`](SECURITY.md) to
report a vulnerability privately.

## Credits

Article extraction by [Mozilla Readability](https://github.com/mozilla/readability) (Apache-2.0,
see `src/content/READABILITY-LICENSE.md`).

## License

[MIT](LICENSE). Bundled Mozilla Readability is Apache-2.0 (`src/content/READABILITY-LICENSE.md`).

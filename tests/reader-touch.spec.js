/* The reader on a phone: single-column layout, tap-to-turn, and the toolbar.
 *
 * This is the first spec in the repo to run BELOW settings.singlePageBelow (720), so it is the
 * only coverage of the one-column path a phone actually gets. It is also the only spec with
 * hasTouch, which is what makes page.touchscreen.tap() emit real touch events instead of mouse
 * ones -- the distinction the three fixes here turn on.
 *
 * Reported by a user on Vivaldi/Android: the middle of the screen did nothing, so the reader
 * looked stuck on its first page.
 */

import { test, expect } from './fixtures.js';
import { gotoArticle, gotoFixture, injectReader, openReader, readState, turnToPicture, zoomViewer } from './helpers.js';

// 412x915 is a common Android CSS viewport and is comfortably under singlePageBelow.
test.use({ viewport: { width: 412, height: 915 }, hasTouch: true });

const W = 412, MID_Y = 450;
const LEFT_X = Math.round(W * 0.1), CENTRE_X = Math.round(W * 0.5), RIGHT_X = Math.round(W * 0.9);

const diag = (page) => page.evaluate(() => globalThis.OBR._diagReader());

/** Wait out the touch auto-hide (CHROME_HIDE_TOUCH_MS = 5000) and confirm it actually hid. */
async function waitForChromeHidden(page) {
  await expect.poll(() => diag(page).then((d) => d.chromeHidden), { timeout: 12_000 }).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await gotoArticle(page);
  await injectReader(page);
  await openReader(page);
});

test('a phone viewport renders one page per spread', async ({ page }) => {
  const d = await diag(page);
  expect(d.perSpread).toBe(1);

  // The spine is the centre gutter between two facing pages; it is hidden on an odd split.
  const spineShown = await page.evaluate(() => {
    const spine = document.getElementById('obr-host').shadowRoot.querySelector('.obr-spine');
    return getComputedStyle(spine).display !== 'none';
  });
  expect(spineShown).toBe(false);
});

test('tapping the right edge turns the page forward and the left edge turns it back', async ({ page }) => {
  const start = await readState(page);

  await page.touchscreen.tap(RIGHT_X, MID_Y);
  const forward = await readState(page);
  expect(forward.translateX).toBeLessThan(start.translateX);

  await page.touchscreen.tap(LEFT_X, MID_Y);
  const back = await readState(page);
  expect(back.translateX).toBe(start.translateX);
});

test('a tap latches touch mode, which swaps the footer hint to the gesture map', async ({ page }) => {
  await page.touchscreen.tap(CENTRE_X, MID_Y);

  expect((await diag(page)).touch).toBe(true);
  const hint = await page.evaluate(
    () => document.getElementById('obr-host').shadowRoot.querySelector('.obr-hint').textContent
  );
  // The keyboard hint is dead weight on a phone; the touch one names the two tap zones.
  expect(hint).toContain('Edges turn pages');
  expect(hint).not.toContain('Esc exit');
});

test('a centre tap SHOWS the auto-hidden toolbar', async ({ page }) => {
  // Regression guard for the compatibility-mouse-event ordering bug. A tap emits a synthesized
  // mousemove BEFORE the click; if the mousemove reveal were not gated on !touchMode it would
  // show the chrome first, so the click's toggle could only ever find it visible and hide it.
  // The reveal acts near the top and bottom edges, so the tap at the top is the one that proves it.
  await page.touchscreen.tap(CENTRE_X, MID_Y); // latch touch mode
  await waitForChromeHidden(page);

  await page.touchscreen.tap(CENTRE_X, MID_Y);
  expect((await diag(page)).chromeHidden).toBe(false);

  await waitForChromeHidden(page);
  await page.touchscreen.tap(CENTRE_X, 12);
  expect((await diag(page)).chromeHidden).toBe(false);
});

test('a centre tap does not turn the page', async ({ page }) => {
  const start = await readState(page);
  await page.touchscreen.tap(CENTRE_X, MID_Y);
  expect((await readState(page)).translateX).toBe(start.translateX);
});

test('a second centre tap hides the toolbar immediately, not on the timer', async ({ page }) => {
  await page.touchscreen.tap(CENTRE_X, MID_Y);
  await waitForChromeHidden(page);
  await page.touchscreen.tap(CENTRE_X, MID_Y);
  expect((await diag(page)).chromeHidden).toBe(false);

  await page.touchscreen.tap(CENTRE_X, MID_Y);
  // No poll: hideChrome() clears the timer and adds the class synchronously.
  expect((await diag(page)).chromeHidden).toBe(true);
});

test('the toolbar still auto-hides after a toolbar button is tapped', async ({ page }) => {
  // The reported defect: mouseenter latched overControls=true and mouseleave never fired on
  // touch, so the chrome stayed up for the rest of the session. Against the unfixed code the
  // hide timer is never even scheduled and this poll runs out.
  // Settle to a known state first: open() shows the chrome on a timer, so whether it is still up
  // when the body starts is a race. Hide, then reveal deliberately.
  await page.touchscreen.tap(CENTRE_X, MID_Y); // latch touch mode
  await waitForChromeHidden(page);
  await page.touchscreen.tap(CENTRE_X, MID_Y); // reveal
  expect((await diag(page)).chromeHidden).toBe(false);

  const before = (await readState(page)).fontSize;
  await page.locator('#obr-host >> [data-pop="type"]').tap();          // open Aa
  await page.locator('#obr-host >> .obr-pop [data-act="font+"]').tap();
  expect((await readState(page)).fontSize).toBeGreaterThan(before); // the tap really landed
  await page.locator('#obr-host >> [data-pop="type"]').tap();          // close Aa: an open popover holds the chrome up

  await waitForChromeHidden(page);
});

test('an OS dark-mode flip keeps the phone state: no Columns row, toolbar still hidden', async ({ page }) => {
  // One page per view ignores the column count, so obr-single hides the Aa Columns row. The
  // OS flip re-themes the overlay without a storage write or a resize, so on a settled page
  // nothing re-runs layout() to put a dropped class back: the theme swap has to leave the
  // state classes alone. The snapshot is taken by a second listener on the same query, which
  // fires right after the reader's own, before a late image or font relayout can heal it.
  const overlayClasses = () => page.evaluate(() =>
    [...document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay').classList]);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => globalThis.OBR.saveSettings({ theme: 'auto' }));
  await expect.poll(() => readState(page).then((s) => s.theme)).toBe('paper');
  await page.evaluate(() => {
    const overlay = document.getElementById('obr-host').shadowRoot.querySelector('.obr-overlay');
    overlay.classList.add('obr-chrome-hidden');
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      window.__obrAfterFlip = [...overlay.classList];
    });
  });
  expect(await overlayClasses()).toEqual(expect.arrayContaining(['obr-single', 'obr-chrome-hidden']));

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => readState(page).then((s) => s.theme)).toBe('dark'); // the flip landed
  const afterFlip = await page.evaluate(() => window.__obrAfterFlip);
  expect(afterFlip).toEqual(expect.arrayContaining(['dark', 'obr-single', 'obr-chrome-hidden']));
});

test('a hybrid device that hovers the toolbar and then taps still auto-hides', async ({ page }) => {
  // The regression the gating itself introduced. mouseenter latches overControls while on mouse;
  // the matching mouseleave is gated off once touch latches, so without setTouchMode() clearing
  // it the chrome is pinned over the text for the rest of the page's life.
  // Drive it from the mouse side first, so touchMode is genuinely false when mouseenter fires.
  await page.mouse.move(CENTRE_X, MID_Y);
  expect((await diag(page)).touch).toBe(false);

  const bar = page.locator('#obr-host >> .obr-topbar');
  await bar.hover();                                   // overControls = true, hide timer cleared
  expect((await diag(page)).chromeHidden).toBe(false);

  // Latch touch with an EDGE tap, not a centre one. A centre tap would call toggleChrome(),
  // which hides the chrome directly and bypasses overControls entirely -- masking the very
  // latch this test exists to catch (verified: with a centre tap the test passes even with
  // the release removed). An edge tap turns a page and leaves the chrome alone.
  await page.touchscreen.tap(RIGHT_X, MID_Y);
  expect((await diag(page)).touch).toBe(true);
  await page.mouse.move(LEFT_X, MID_Y);                // the mouseleave that no longer clears it

  await waitForChromeHidden(page);
});

test('a drag-selection still suppresses the page turn on touch', async ({ page }) => {
  await page.touchscreen.tap(CENTRE_X, MID_Y); // latch touch mode first

  // A native touchscreen.tap collapses the selection at pointerdown, before the click -- so it
  // cannot express "click while a selection is live". Mirror reader.spec.js's technique and
  // dispatch the click alone, with no preceding pointerdown.
  const start = await readState(page);
  await page.evaluate((x) => {
    const root = document.getElementById('obr-host').shadowRoot;
    const p = root.querySelector('.obr-content p');
    const sel = root.getSelection ? root.getSelection() : getSelection();
    const range = document.createRange();
    range.selectNodeContents(p);
    sel.removeAllRanges();
    sel.addRange(range);
    p.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: 450 }));
  }, RIGHT_X);

  expect((await readState(page)).translateX).toBe(start.translateX);
});

/* Reported by the same user after 1.8.3 made the reader usable on a phone at all: the text
 * block floats between wide dead margins. layout()'s 24px outer margin + 44px side padding
 * are 8% of a desktop window and 27% of a 412px phone, and the same constant is why capping
 * maxBookWidth on Android never yields the width you set. */
test('the phone layout spends its width on text, not on desktop-sized margins', async ({ page }) => {
  const m = await page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    const paper = sr.querySelector('.obr-paper');
    return { pad: getComputedStyle(paper).paddingLeft,
             text: sr.querySelector('.obr-pages').getBoundingClientRect().width,
             vw: window.innerWidth };
  });
  expect(m.pad).toBe('14px');
  // Was 300/412 = 73%. Anything below ~85% means a desktop constant leaked back in.
  expect(m.text / m.vw).toBeGreaterThan(0.85);
});

test('the phone toolbar is one row with every action reachable, and the footer splits hint from count',
  async ({ page }) => {
    const s = await page.evaluate(() => {
      const sr = document.getElementById('obr-host').shadowRoot;
      const bar = sr.querySelector('.obr-topbar');
      const foot = sr.querySelector('.obr-footer');
      const close = sr.querySelector('[data-act="close"]').getBoundingClientRect();
      const tops = [...sr.querySelectorAll('.obr-controls .obr-btn')].filter((b) => !b.hidden)
        .map((b) => Math.round(b.getBoundingClientRect().top));
      const inMenu = [...sr.querySelectorAll('.obr-menuitem')].filter((b) => !b.hidden).map((b) => b.dataset.act);
      return {
        barH: bar.getBoundingClientRect().height,
        rows: new Set(tops).size,
        overflow: bar.scrollWidth > bar.clientWidth + 1,
        closeRight: close.right, vw: window.innerWidth, inMenu,
        justify: getComputedStyle(foot).justifyContent,
        hintOrder: getComputedStyle(sr.querySelector('.obr-hint')).order,
      };
    });
    // One row: a wrapped row sits in the bar's transparent gradient tail, with the article
    // reading straight through the buttons.
    expect(s.rows).toBe(1);
    expect(s.barH).toBeLessThan(70);
    expect(s.overflow).toBe(false);
    expect(s.closeRight).toBeLessThanOrEqual(s.vw);
    expect(s.inMenu.sort()).toEqual(['epub', 'markdown', 'pick', 'print', 'remove', 'report', 'settings', 'share']);
    expect(s.justify).toBe('space-between');
    expect(s.hintOrder).toBe('-1');   // hint left, page count right
  });

test('a tap on a picture opens the viewer from the middle band, and an edge tap on it still turns the page', async ({ page }) => {
  // A picture can cover a phone's whole page, so on touch the edge bands stay page turns even
  // over a picture; only the middle band opens it. The linked photo is always zoomable and is
  // drawn the full width of the page, so it reaches into both bands.
  await gotoFixture(page, 'long-picture.html');
  await injectReader(page); // beforeEach injected into the previous page; this is a fresh document
  await openReader(page);
  let r = await turnToPicture(page, 'Linked photo');
  const y = Math.round((r.top + r.bottom) / 2);
  expect(r.right - 6).toBeGreaterThan(W * (1 - 0.28)); // the picture reaches the right band

  const before = (await readState(page)).translateX;
  await page.touchscreen.tap(Math.round(r.right - 6), y);
  // Turned forward, as an edge tap does — once the tap's click arrives, which a slow machine delays.
  await expect.poll(() => readState(page).then((s) => s.translateX)).toBeLessThan(before);
  expect((await zoomViewer(page)).open).toBe(false);

  await page.keyboard.press('ArrowLeft');
  r = await turnToPicture(page, 'Linked photo');
  // While the toolbar is hidden, the first tap brings it back (the middle band is the only touch
  // route to it, and a picture can fill the page); a tap while it shows opens the viewer.
  await waitForChromeHidden(page);
  await page.touchscreen.tap(CENTRE_X, Math.round((r.top + r.bottom) / 2));
  await expect.poll(() => diag(page).then((d) => d.chromeHidden)).toBe(false);
  expect((await zoomViewer(page)).open).toBe(false);
  await page.touchscreen.tap(CENTRE_X, Math.round((r.top + r.bottom) / 2));
  await expect.poll(() => zoomViewer(page).then((v) => v.open && v.loaded)).toBe(true);
});

test('an edge tap on a section label turns the page, and a middle tap on it folds the section', async ({ page }) => {
  // A <summary> spans the column, so on a phone a label row reaches into both edge bands. Those
  // stay page turns; only the middle band folds the section.
  await gotoFixture(page, 'details-sections.html');
  await injectReader(page); // beforeEach injected into the previous page; this is a fresh document
  await openReader(page);
  const label = () => page.evaluate(() => {
    const s = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content summary'); // "Go deeper"
    const r = s.getBoundingClientRect();
    return { open: s.parentElement.open, left: r.left, right: r.right, y: Math.round((r.top + r.bottom) / 2) };
  });
  let l = await label();
  expect(l.left).toBeGreaterThanOrEqual(0);                 // on the page being read
  expect(l.right).toBeLessThanOrEqual(W);
  expect(RIGHT_X).toBeLessThan(l.right);                    // the row reaches into the right band

  const before = (await readState(page)).translateX;
  await page.touchscreen.tap(RIGHT_X, l.y);
  await expect.poll(() => readState(page).then((s) => s.translateX)).toBeLessThan(before);
  expect((await label()).open).toBe(true);

  await page.touchscreen.tap(LEFT_X, MID_Y);                // back to the label's page
  await expect.poll(() => readState(page).then((s) => s.translateX)).toBe(before);
  l = await label();
  await page.touchscreen.tap(CENTRE_X, l.y);
  await expect.poll(() => label().then((x) => x.open)).toBe(false);
  expect((await readState(page)).translateX).toBe(before);
});

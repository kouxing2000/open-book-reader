/* Playing a page's videos one after another in the image gallery: the grid's "Play N videos" run,
 * the big view's Auto-next, and the one speed / volume / mute every video shares.
 * The fixture's entries are listed in tests/fixtures/gallery-videos.html: videos at 1, 3, 4 (a
 * missing file) and 29 of 31. clip.webm runs 6s, so a test seeks near a clip's end to finish it. */

import { test, expect } from './fixtures.js';
import { injectGallery, injectAll, openGallery, galleryState, clickInGallery, gotoFixture } from './helpers.js';

const LAST = 29;

test.beforeEach(async ({ page }) => {
  await gotoFixture(page, 'gallery-videos.html');
  await injectGallery(page);
});

const tile = (page, idx) => page.evaluate((i) => {
  const r = document.getElementById('obr-gallery-host').shadowRoot;
  const t = r.querySelector(`.tile[data-idx="${i}"]`);
  if (!t) return null;
  const v = t.querySelector('video'), b = t.getBoundingClientRect(), s = r.querySelector('.scroll').getBoundingClientRect();
  return { player: t.classList.contains('is-player'), paused: v.paused, muted: v.muted, volume: v.volume, rate: v.playbackRate,
    time: v.currentTime, whole: b.top >= s.top && b.bottom <= s.bottom };
}, idx);
const big = (page) => page.evaluate(() => {
  const r = document.getElementById('obr-gallery-host').shadowRoot, v = r.querySelector('.lb-video');
  return { open: r.querySelector('.lb').classList.contains('open'), counter: r.querySelector('.lb-counter').textContent,
    paused: v.paused, ended: v.ended, loop: v.loop, muted: v.muted, volume: v.volume, rate: v.playbackRate, time: v.currentTime,
    next: r.querySelector('.lb-autonext').getAttribute('aria-pressed') === 'true', menu: r.querySelector('.lb-rate').value };
});
const run = (page) => page.evaluate(() => {
  const r = document.getElementById('obr-gallery-host').shadowRoot, b = r.querySelector('.play-all');
  return { shown: !b.hidden, on: b.getAttribute('aria-pressed') === 'true', label: b.textContent.trim(), top: r.querySelector('.scroll').scrollTop };
});
const playing = (page, idx) => expect.poll(() => tile(page, idx).then((t) => !!t && !t.paused && t.time > 0)).toBe(true);
const showing = (page, n) => expect.poll(() => big(page).then((b) => b.counter + (b.paused || !b.time ? ' not playing' : ''))).toBe(`${n} / 31`);
// Take a playing clip to its last moment, so it ends by itself.
const finish = (page, idx) => page.waitForFunction((i) => {
  const r = document.getElementById('obr-gallery-host').shadowRoot;
  const v = i < 0 ? r.querySelector('.lb-video') : r.querySelector(`.tile[data-idx="${i}"] video`);
  if (!v.duration) return false; // its length is not known until the metadata loads
  v.currentTime = v.duration - 0.15;
  return true;
}, idx);
const finishBig = (page) => finish(page, -1);
// Off-centre: the centre of a video tile is its play badge, which plays it in place instead.
const openTile = async (page, idx) => {
  const t = page.locator(`#obr-gallery-host >> .tile[data-idx="${idx}"]`);
  const b = await t.boundingBox();
  await t.click({ position: { x: b.width * 0.2, y: b.height * 0.8 } });
};
const saved = (page) => page.evaluate(() => globalThis.OBR.loadSettings());
const scrollGrid = (page, top) => page.evaluate((y) => {
  document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTop = y;
}, top);
// A scroll down took the bar away; the mouse at the window's top edge brings it back.
const barUp = (page) => page.mouse.move(640, 6);

test.describe('Play N videos (the grid)', () => {
  test('plays each video in its tile, skips the pictures and a missing file, and brings the next into view', async ({ page }) => {
    await openGallery(page);
    expect(await run(page)).toMatchObject({ shown: true, on: false, label: 'Play 4 videos', top: 0 });
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    expect(await run(page)).toMatchObject({ on: true, label: 'Stop' });
    await finish(page, 1);
    await playing(page, 3);
    expect((await run(page)).top).toBe(0); // it was on screen already: the grid stays put
    expect((await tile(page, LAST)).whole).toBe(false);
    await finish(page, 3);
    await playing(page, LAST);
    expect(await tile(page, 4)).toBe(null); // the missing file was tried, and passed over
    await expect.poll(() => tile(page, LAST).then((t) => t.whole)).toBe(true);
    expect((await run(page)).top).toBeGreaterThan(0);
    await finish(page, LAST);
    await expect.poll(() => run(page).then((r) => r.on)).toBe(false);
    expect((await tile(page, 1)).paused).toBe(true); // over, not round again
  });

  test('starts at the first video on screen', async ({ page }) => {
    await openGallery(page);
    await scrollGrid(page, 1e6);
    await barUp(page);
    await clickInGallery(page, '.play-all');
    await playing(page, LAST);
    expect((await tile(page, 1)).player).toBe(false);
  });

  test('a clip that ends after you scrolled away ends the run and leaves the grid where you are', async ({ page }) => {
    await openGallery(page);
    // Nothing left to load: loading more unlocks the page, and a scrollbar that takes room then narrows the grid.
    await page.evaluate(() => globalThis.OBR._galleryRescan());
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await scrollGrid(page, 1e6);
    const { top } = await run(page);
    await finish(page, 1);
    await expect.poll(() => run(page).then((r) => r.on)).toBe(false);
    await page.waitForTimeout(300);
    expect((await run(page)).top).toBe(top);
    expect((await tile(page, 3)).player).toBe(false);
  });

  // Two columns in a low window: the second clip is a screen further down than the first.
  const openLow = async (page) => {
    await page.setViewportSize({ width: 1280, height: 260 });
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryColumns: 2 }));
    await openGallery(page);
  };
  const inSight = (page, idx) => page.evaluate((i) => {
    const r = document.getElementById('obr-gallery-host').shadowRoot, s = r.querySelector('.scroll').getBoundingClientRect();
    const t = r.querySelector(`.tile[data-idx="${i}"]`).getBoundingClientRect();
    return t.bottom > s.top && t.top < s.bottom;
  }, idx);

  test('goes on while its own scroll has not landed, as in a background tab', async ({ page }) => {
    await openLow(page);
    // Chrome does not move a smooth scroll in a hidden tab, and a headless page is never hidden.
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.scroll').scrollTo = () => {}; });
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await finish(page, 1);
    await playing(page, 3);
    expect(await inSight(page, 3)).toBe(false);
    await finish(page, 3);
    await playing(page, LAST);
  });

  test('ends when you scroll away from a clip it had scrolled to', async ({ page }) => {
    await openLow(page);
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await finish(page, 1);
    await playing(page, 3);
    const top = () => run(page).then((r) => r.top);
    await expect.poll(async () => { const y = await top(); await page.waitForTimeout(150); return y > 0 && y === await top(); }).toBe(true); // landed
    expect(await inSight(page, 3)).toBe(true);
    await scrollGrid(page, 1e6);
    expect(await inSight(page, 3)).toBe(false);
    await finish(page, 3);
    await expect.poll(() => run(page).then((r) => r.on)).toBe(false);
  });

  test('its button stops the run and the video', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await clickInGallery(page, '.play-all');
    expect((await run(page)).on).toBe(false);
    expect((await tile(page, 1)).paused).toBe(true);
    // Started again on a tile that is already a player: still one step per clip.
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await finish(page, 1);
    await playing(page, 3);
    expect((await run(page)).on).toBe(true);
  });

  test('a new layout keeps the run and its video playing', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await expect.poll(() => tile(page, 1).then((t) => t.time)).toBeGreaterThan(0.8);
    await clickInGallery(page, '.lay-ordered');
    await page.waitForTimeout(200); // a pause the browser queued for the move would have landed
    const t = await tile(page, 1);
    expect(t).toMatchObject({ player: true, paused: false });
    expect(t.time).toBeGreaterThan(0.8);
    await finish(page, 1);
    await playing(page, 3);
  });

  test('a single video started from its badge does not start the next', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await playing(page, 1);
    await finish(page, 1);
    await expect.poll(() => tile(page, 1).then((t) => t.paused)).toBe(true);
    await page.waitForTimeout(300);
    expect((await tile(page, 3)).player).toBe(false);
  });

  // The system's font decides how wide the words are, so the widths are searched for, never given:
  // the window is narrowed until the bar takes a second row.
  test('its words, then the layout switch\'s, show only where they do not cost the toolbar a second row', async ({ page }) => {
    await openGallery(page);
    const bar = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot;
      return [r.querySelector('.bar').offsetHeight < 70 ? 'one row' : 'two rows', r.querySelector('.play-all .lbl').offsetWidth > 1 && 'words',
        r.querySelector('.lay-wall span').offsetWidth > 1 && 'layout words'].filter(Boolean).join(', ');
    });
    // The gallery fits the bar 150ms after the last resize; this timer starts later and runs longer.
    await page.evaluate(() => {
      let timer;
      addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { globalThis.__fitted = innerWidth; }, 160); });
    });
    const resize = async (width) => {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction((w) => globalThis.__fitted === w, width);
    };
    const steps = []; // what the bar shows, and the narrowest width that shows it
    for (let width = 2000; width > 900 && !steps.at(-1)?.shows.startsWith('two'); width -= 20) {
      await resize(width);
      const shows = await bar();
      if (steps.at(-1)?.shows === shows) steps.at(-1).width = width;
      else steps.push({ shows, width });
    }
    expect(steps.map((s) => s.shows)).toEqual(['one row, words, layout words', 'one row, layout words', 'one row',
      'two rows, words, layout words']); // two rows either way: the words are free
    // At the widest width that goes without them, the words put back cost a second row.
    for (const [i, words] of [[0, '.play-all .lbl'], [1, '.layout .seg-btn span']]) {
      await resize(steps[i].width - 20);
      expect(await page.evaluate((sel) => {
        const r = document.getElementById('obr-gallery-host').shadowRoot;
        r.querySelectorAll(sel).forEach((w) => { w.classList.remove('vh'); w.closest('.btn')?.classList.remove('icon-only'); });
        return r.querySelector('.bar').offsetHeight;
      }, words)).toBeGreaterThan(70);
    }
    await resize(steps[1].width); // no room to spare
    expect(await bar()).toBe('one row, layout words');
    await clickInGallery(page, '.tile[data-idx="0"] >> .check'); // "Download (1)", "ZIP (1)": the bar holds more
    expect(await bar()).toBe('one row');
    await clickInGallery(page, '.tile[data-idx="0"] >> .check');
    expect(await bar()).toBe('one row, layout words');
  });

  test('a page with one video has no button', async ({ page }) => {
    await page.evaluate(() => [...document.querySelectorAll('video')].slice(1).forEach((v) => v.remove()));
    await openGallery(page);
    expect((await run(page)).shown).toBe(false);
  });
});

test.describe('Auto-next (the big view)', () => {
  test('off, a looping clip loops; on, it plays once and the next video follows, past the pictures', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    expect(await big(page)).toMatchObject({ next: false, loop: true });
    await clickInGallery(page, '.lb-autonext');
    expect(await big(page)).toMatchObject({ next: true, loop: false });
    await finishBig(page);
    await showing(page, 4);
    await finishBig(page); // the missing file after it is passed over too
    await showing(page, LAST + 1);
    await finishBig(page);
    await expect.poll(() => big(page).then((b) => b.ended)).toBe(true);
    expect((await big(page)).counter).toBe('30 / 31'); // the last video: stays there
  });

  test('is remembered, and its button turns it off again', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await clickInGallery(page, '.lb-autonext');
    expect((await saved(page)).galleryVideoNext).toBe(true);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    await openTile(page, 1);
    expect(await big(page)).toMatchObject({ next: true, loop: false });
    await clickInGallery(page, '.lb-autonext');
    expect(await big(page)).toMatchObject({ next: false, loop: true });
    expect((await saved(page)).galleryVideoNext).toBe(false);
  });

  test('on, a looping clip with no video after it goes on looping, until the page adds one', async ({ page }) => {
    await page.evaluate(() => {
      [...document.querySelectorAll('video')].slice(1).forEach((v) => v.remove());
      return globalThis.OBR.saveSettings({ galleryVideoNext: true });
    });
    await openGallery(page);
    await openTile(page, 1);
    await expect.poll(() => big(page).then((b) => b.loop && !b.paused)).toBe(true);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<video src="clip.webm?new" width="320" height="180"></video>'));
    await expect.poll(() => big(page).then((b) => b.loop)).toBe(false);
  });

  test('switched on after the clip has ended, it moves on at once', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 3);
    await showing(page, 4);
    await finishBig(page);
    await expect.poll(() => big(page).then((b) => b.ended)).toBe(true);
    await clickInGallery(page, '.lb-autonext');
    await showing(page, LAST + 1);
  });

  test('a run enlarged mid-clip goes on in the big view, and closing that stops it', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await expect.poll(() => tile(page, 1).then((t) => t.time)).toBeGreaterThan(0.8);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-open');
    await showing(page, 2);
    expect((await big(page)).time).toBeGreaterThan(0.7);
    expect((await big(page)).next).toBe(true); // the button shows what will happen
    await finishBig(page);
    await showing(page, 4);
    await page.keyboard.press('Escape');
    expect(await run(page)).toMatchObject({ on: false });
    expect((await big(page)).paused).toBe(true);
    expect((await saved(page)).galleryVideoNext).toBe(false); // the run was carried over, not saved
  });

  test('turned off during a run it carried over, it stays on the clip', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-open');
    await showing(page, 2);
    await clickInGallery(page, '.lb-autonext');
    expect(await big(page)).toMatchObject({ next: false, loop: true });
  });

  test('opening a picture ends the run', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await openTile(page, 0);
    expect((await run(page)).on).toBe(false);
    expect((await tile(page, 1)).paused).toBe(true);
  });

  test('the slideshow plays a looping clip to its end, then goes to the picture after it', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ gallerySlideSeconds: 1 }));
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    await page.keyboard.press('a');
    await page.waitForTimeout(1500); // past the picture dwell
    expect(await big(page)).toMatchObject({ counter: '2 / 31', loop: false });
    await finishBig(page);
    await expect.poll(() => big(page).then((b) => b.counter)).toBe('3 / 31');
  });
});

test.describe('Skip to the next or the previous video (the big view)', () => {
  const skip = (page, side = 'next') => page.evaluate((s) => {
    const b = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.lb-skip-' + s);
    return { shown: b.getBoundingClientRect().width > 0, off: b.disabled };
  }, side);

  test('leaves the clip for the next video, past the pictures, and stops at the last', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    await clickInGallery(page, '.lb-skip-next');
    await showing(page, 4);
    expect((await big(page)).next).toBe(false); // it does not turn Auto-next on
    await clickInGallery(page, '.lb-skip-next');
    expect((await big(page)).counter).toBe('5 / 31'); // the missing file: shown, as the arrows show it
    await clickInGallery(page, '.lb-skip-next');
    await showing(page, LAST + 1);
    expect(await skip(page)).toEqual({ shown: true, off: true });
    const b = await page.locator('#obr-gallery-host >> .lb-skip-next').boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    expect(await big(page)).toMatchObject({ open: true, counter: '30 / 31' });
    await page.keyboard.press('ArrowRight');
    expect((await skip(page)).shown).toBe(false); // a picture
  });

  test('goes back the same way, and stops at the first', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 3);
    await showing(page, 4);
    await clickInGallery(page, '.lb-skip-next');
    await clickInGallery(page, '.lb-skip-next');
    await showing(page, LAST + 1);
    await clickInGallery(page, '.lb-skip-prev'); // past the pictures, to the missing file
    expect((await big(page)).counter).toBe('5 / 31');
    await clickInGallery(page, '.lb-skip-prev');
    await showing(page, 4);
    await clickInGallery(page, '.lb-skip-prev');
    await showing(page, 2);
    expect(await skip(page, 'prev')).toEqual({ shown: true, off: true });
    expect(await skip(page, 'next')).toEqual({ shown: true, off: false });
  });

  test('pressed again without moving the mouse, after the controls faded, it skips again', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    const b = await page.locator('#obr-gallery-host >> .lb-skip-next').boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
    await page.mouse.down(); await page.mouse.up();
    await showing(page, 4);
    await expect.poll(() => galleryState(page).then((s) => s.controlsHidden)).toBe(true);
    await page.mouse.down(); await page.mouse.up();
    expect(await big(page)).toMatchObject({ open: true, counter: '5 / 31' });
  });

  test('with Auto-next on, it gets back past a video that will not load', async ({ page }) => {
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryVideoNext: true }));
    await openGallery(page);
    await openTile(page, 3);
    await showing(page, 4);
    await clickInGallery(page, '.lb-skip-next'); // the missing file: on to the clip after it
    await showing(page, 30);
    await clickInGallery(page, '.lb-skip-prev'); // and back past it
    await showing(page, 4);
  });

  test('keeps a running slideshow going from the video it lands on', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    await page.keyboard.press('a');
    await clickInGallery(page, '.lb-skip-next');
    await showing(page, 4);
    await finishBig(page);
    await expect.poll(() => big(page).then((x) => x.counter)).toBe('5 / 31');
  });
});

test.describe('Pictures only / Videos only (the grid)', () => {
  const press = (page, kind) => page.locator(`#obr-gallery-host >> .kind [data-kind="${kind}"]`).click();
  const grid = (page) => page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot, k = r.querySelector('.kind');
    const on = [...k.children].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.kind);
    const tiles = [...r.querySelectorAll('.tile')];
    return { offered: k.getClientRects().length > 0, on, videos: tiles.filter((t) => t.querySelector('video')).length,
      pictures: tiles.filter((t) => !t.querySelector('video')).length, count: r.querySelector('.selcount').textContent };
  });

  test('the grid, its count, Select all and the big view follow the buttons', async ({ page }) => {
    await openGallery(page);
    expect(await grid(page)).toEqual({ offered: true, on: [], videos: 4, pictures: 27, count: '0 / 31 selected' });
    await press(page, 'videos');
    expect(await grid(page)).toMatchObject({ on: ['videos'], videos: 4, pictures: 0, count: '0 / 4 selected' });
    await clickInGallery(page, '.selall-cb');
    await openTile(page, 0);
    await expect.poll(() => big(page).then((b) => b.counter)).toBe('1 / 4');
    await page.keyboard.press('ArrowRight');
    expect((await big(page)).counter).toBe('2 / 4'); // the next video, no picture between
    await page.keyboard.press('Escape');
    await press(page, 'images'); // straight from one to the other
    expect(await grid(page)).toMatchObject({ on: ['images'], videos: 0, pictures: 27, count: '0 / 27 selected' });
    expect((await run(page)).shown).toBe(false); // nothing to play
    await press(page, 'images'); // pressed again: everything
    expect(await grid(page)).toMatchObject({ on: [], videos: 4, pictures: 27, count: '4 / 31 selected' });
  });

  test('lasts until the gallery closes', async ({ page }) => {
    await openGallery(page);
    await press(page, 'videos');
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    expect(await grid(page)).toMatchObject({ on: [], videos: 4, pictures: 27 });
  });

  test('is not offered on a page with only one kind, and hiding the last video shows everything again', async ({ page }) => {
    await openGallery(page);
    await press(page, 'videos');
    await page.evaluate(() => globalThis.OBR._galleryHide('localhost/*.webm'));
    expect(await grid(page)).toMatchObject({ offered: false, on: [], videos: 0, pictures: 27 });
  });

  test('what the page adds or removes meanwhile is right after switching back', async ({ page }) => {
    await openGallery(page);
    await press(page, 'videos');
    await page.evaluate(() => {
      document.querySelector('img').remove(); // a virtualized list drops what it showed
      document.body.insertAdjacentHTML('beforeend', '<img src="photo-400.png?new" width="400" height="300"><video src="clip.webm?new" width="320" height="180"></video>');
    });
    await expect.poll(() => grid(page)).toMatchObject({ videos: 5, pictures: 0, count: '0 / 5 selected' });
    await press(page, 'videos');
    expect(await grid(page)).toMatchObject({ videos: 5, pictures: 28 });
  });

  test('keeps the grid where it was', async ({ page }) => {
    const top = () => page.evaluate(() => {
      const r = document.getElementById('obr-gallery-host').shadowRoot, y = r.querySelector('.scroll').getBoundingClientRect().top;
      return [...r.querySelectorAll('.tile')].map((t) => ({ href: t.href, off: Math.round(t.getBoundingClientRect().top - y) })).sort((a, b) => Math.abs(a.off) - Math.abs(b.off));
    });
    await page.evaluate(() => globalThis.OBR.saveSettings({ galleryColumns: 2 }));
    await openGallery(page);
    await scrollGrid(page, 1500);
    const at = (await top())[0];
    await barUp(page);
    await press(page, 'images');
    const now = (await top()).find((t) => t.href === at.href);
    expect(Math.abs(now.off - at.off)).toBeLessThan(3);
  });

  test('a run of videos plays on under Videos only, and ends under Pictures only', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.play-all');
    await playing(page, 1);
    await press(page, 'videos');
    await playing(page, 0); // the same clip, now first
    expect((await run(page)).on).toBe(true);
    await finish(page, 0);
    await playing(page, 1);
    await press(page, 'images');
    expect((await run(page)).on).toBe(false);
  });
});

test('on a narrow window the big view\'s controls clear the corner buttons', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 800 });
  await openGallery(page);
  await openTile(page, 1);
  await showing(page, 2);
  const box = await page.evaluate(() => {
    const r = document.getElementById('obr-gallery-host').shadowRoot, b = (s) => r.querySelector(s).getBoundingClientRect();
    return { pill: b('.lb-slideshow'), under: Math.max(b('.lb-fit-btn').bottom, b('.lb-dl').bottom, b('.lb-close').bottom), line: b('.lb-counter').height };
  });
  expect(box.pill.top).toBeGreaterThanOrEqual(box.under);
  expect(box.pill.left).toBeGreaterThanOrEqual(0);
  expect(box.pill.right).toBeLessThanOrEqual(412);
  expect(box.line).toBeLessThan(24); // the count stays on one line
});

test.describe('one speed, volume and mute for every video', () => {
  test('the speed menu sets the clip, the next one, the grid, and the next open', async ({ page }) => {
    await openGallery(page);
    await openTile(page, 1);
    await showing(page, 2);
    await page.locator('#obr-gallery-host >> .lb-rate').selectOption('1.5');
    expect((await big(page)).rate).toBe(1.5);
    await page.keyboard.press('ArrowRight'); // the menu gave its focus back, so the key still pages
    await page.keyboard.press('ArrowRight');
    await showing(page, 4);
    expect((await big(page)).rate).toBe(1.5);
    await page.keyboard.press('Escape');
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    expect((await tile(page, 1)).rate).toBe(1.5);
    await page.evaluate(() => globalThis.OBR.closeGallery());
    await openGallery(page);
    await openTile(page, 1);
    expect(await big(page)).toMatchObject({ rate: 1.5, menu: '1.5' });
  });

  test('a speed, volume or mute set in a player\'s own controls reaches the others and is saved', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await playing(page, 1);
    await page.evaluate(() => {
      const v = document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile[data-idx="1"] video');
      v.playbackRate = 2; v.volume = 0.3; v.muted = true;
    });
    await expect.poll(() => saved(page).then((s) => [s.galleryVideoRate, s.galleryVideoVolume, s.galleryVideoMuted])).toEqual([2, 0.3, true]);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    expect(await tile(page, 3)).toMatchObject({ rate: 2, volume: 0.3, muted: true });
    await openTile(page, 0);
    await page.keyboard.press('ArrowRight');
    await showing(page, 2);
    expect(await big(page)).toMatchObject({ rate: 2, volume: 0.3, muted: true, menu: '2' });
  });

  test('a tile muted only because another took the sound is not saved as muted, and a volume change leaves it silent', async ({ page }) => {
    await openGallery(page);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await playing(page, 1);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await playing(page, 3);
    await page.evaluate(() => { document.getElementById('obr-gallery-host').shadowRoot.querySelector('.tile[data-idx="3"] video').volume = 0.5; });
    await expect.poll(() => tile(page, 1).then((t) => t.volume)).toBe(0.5);
    expect(await tile(page, 1)).toMatchObject({ paused: false, muted: true });
    expect(await tile(page, 3)).toMatchObject({ paused: false, muted: false });
    expect((await saved(page)).galleryVideoMuted).toBe(false);
  });

  test('muted for all, then unmuted on one tile: only that one is heard', async ({ page }) => {
    await openGallery(page);
    const set = (i, muted) => page.evaluate(([n, m]) => {
      document.getElementById('obr-gallery-host').shadowRoot.querySelector(`.tile[data-idx="${n}"] video`).muted = m;
    }, [i, muted]);
    await clickInGallery(page, '.tile[data-idx="1"] >> .tile-play');
    await playing(page, 1);
    await set(1, true);
    await expect.poll(() => saved(page).then((s) => s.galleryVideoMuted)).toBe(true);
    await clickInGallery(page, '.tile[data-idx="3"] >> .tile-play');
    await playing(page, 3);
    await set(1, false);
    await expect.poll(() => saved(page).then((s) => s.galleryVideoMuted)).toBe(false);
    expect(await tile(page, 1)).toMatchObject({ paused: false, muted: false });
    expect(await tile(page, 3)).toMatchObject({ paused: false, muted: true });
  });
});

test('the toolbar icon counts videos with the pictures; the picture count does not', async ({ page }) => {
  await injectAll(page);
  const pictures = await page.evaluate(() => globalThis.OBR._imageCount());
  expect(pictures).toBe(27); // 0, 2, 5-28, 30
  await page.waitForFunction(() => [...document.querySelectorAll('video')].filter((v) => v.error).length === 1); // the missing file
  await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 31 }));
  expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('text'); // 27 + the 3 that play = 30
  await page.evaluate(() => globalThis.OBR._autoToggle()); // close it
  await page.evaluate(() => globalThis.OBR.saveSettings({ autoGalleryMin: 30 }));
  expect(await page.evaluate(() => globalThis.OBR._autoToggle())).toBe('images');
  await expect.poll(() => galleryState(page).then((s) => s.hostDisplay)).not.toBe('none');
});

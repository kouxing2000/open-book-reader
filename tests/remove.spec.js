/* ⊘ Remove: cutting unwanted pieces out of an article, by hand once and by rule from then on.
 *
 * tests/fixtures/removable-article.html holds each shape an unwanted piece comes in, and
 * removable-article-2.html is a later article of the same site. Paragraphs of the story are
 * numbered (P1.., Q1..) and unwanted pieces are in capitals, so `labels` reads as what the
 * article kept, in order. */

import { test, expect } from './fixtures.js';
import {
  gotoFixture, injectReader, openReader, readState, readStatus,
  clickReaderAction, clickStatusAction,
} from './helpers.js';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const labels = (text) => (text.match(/[PQ]\d(?= )|(?:CARD|BOX|SIDE)-[A-Z]+|Also: \S+/g) || []).join(' ');
const STORY = 'P1 P2 P3 P4 P5 P6 P7 P8';
const EVERYTHING = 'P1 P2 Also: The P3 CARD-ONE P4 CARD-TWO P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 Also: A P7 P8';

const shown = async (page) => labels((await readState(page)).contentText);
const stored = (page) => page.evaluate(() =>
  (JSON.parse(localStorage.getItem('__obr_test_store') || '{}').obr_removed || {})[location.hostname]?.r || []);

// The reader on `file`, with `rules` saved for the site.
async function openWith(page, file, rules = []) {
  await gotoFixture(page, file);
  if (rules.length) {
    await page.evaluate((r) => new Promise((res) =>
      chrome.storage.sync.set({ obr_removed: { [location.hostname]: { r, t: 1 } } }, res)), rules);
  }
  await injectReader(page);
  await openReader(page);
}
// A later article of the site, in the same tab: storage carries over, the page's scripts do not.
async function nextArticle(page, file) {
  await page.goto('/' + file);
  await injectReader(page);
  await openReader(page);
}

const menu = (page) => page.locator('#obr-pick-host .obr-cutmenu');
const choice = (page, text) => page.locator('#obr-pick-host .obr-cutopt', { hasText: text });
const redMarks = (page) => page.locator('#obr-pick-host .obr-mark:not(.obr-gone)');
const pageShows = (page) => page.evaluate(() => document.getElementById('obr-host').style.display === 'none');
async function back(page) {
  await page.locator('#obr-pick-host .obr-pickcancel').click();
  await expect.poll(() => pageShows(page)).toBe(false);
}
// From a paragraph in a box of several, out to the box.
async function takeWholeBox(page, text) {
  await onPage(page, text).click();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await choice(page, 'This kind of box').locator('button').click();
}
const statusLines = (page) => page.evaluate(() => Array.from(document.getElementById('obr-host').shadowRoot
  .querySelectorAll('.obr-status-menu .obr-pop-lab'), (n) => n.textContent));
// Reword or rebuild a piece of the page before the reader reads it.
const alter = (page, text, change) => page.evaluate(([t, src]) => {
  const el = [...document.querySelectorAll('article *')].filter((n) => n.textContent.trim().startsWith(t)).pop();
  (0, eval)('(' + src + ')')(el);
}, [text, String(change)]);
// Where a piece sits on the page the user points at.
const onPage = (page, text) => page.locator('main').getByText(text).first();

test.describe('⊘ Remove: what a rule takes out', () => {
  // Read through the same path the reader uses, without the overlay.
  const read = (page, rules) => page.evaluate((r) => {
    const a = OBR._readPage(() => OBR._extractFromNode(document.querySelector('article')), r);
    return { pieces: a.cut.length, html: a.content, full: a.full };
  }, rules);

  test('a kind of box, or how a paragraph begins, in every shape the piece comes in', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await injectReader(page);
    const kept = async (rules) => {
      const r = await read(page, rules);
      return { pieces: r.pieces, left: labels(r.html), picture: r.html.includes('PROMO-SHOT') };
    };
    expect(await kept([])).toEqual({ pieces: 0, left: EVERYTHING, picture: true });
    // One card wraps a single paragraph, the other loose text: Readability rebuilds both.
    expect(await kept(['css:.partner-card'])).toEqual({
      pieces: 2, left: 'P1 P2 Also: The P3 P4 P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 Also: A P7 P8', picture: true });
    expect(await kept(['css:.signup-box'])).toEqual({
      pieces: 1, left: 'P1 P2 Also: The P3 CARD-ONE P4 CARD-TWO P5 P6 Also: A P7 P8', picture: true });
    // The second one stands between two paragraphs of the story, in one <div>, split by <br> only.
    expect(await kept(['Also:'])).toEqual({
      pieces: 2, left: 'P1 P2 P3 CARD-ONE P4 CARD-TWO P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 P7 P8', picture: true });
    expect(await kept(['css:.promo-shot'])).toEqual({ pieces: 1, left: EVERYTHING, picture: false });
    expect(await kept(['css:.partner-card', 'css:.signup-box', 'Also:', 'css:.promo-shot']))
      .toEqual({ pieces: 6, left: STORY, picture: false });
  });

  test('a rule takes whole words, ignores a broken selector, and leaves no trace in the article', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await injectReader(page);
    expect((await read(page, ['Als'])).pieces).toBe(0);            // not the start of "Also"
    await alter(page, 'P4', (el) => { el.textContent = '광고주들은 이 열차를 오래 기다려 왔다고 말한다.'; });
    expect((await read(page, ['광고'])).pieces).toBe(0);           // "advertisement" is not the start of "advertisers"
    expect((await read(page, ['광고주들은'])).pieces).toBe(1);
    const r = await read(page, ['css:.partner-card >', 'css:.signup-box', 'css:.no-such-box']);
    expect(r.pieces).toBe(1);
    expect(r.html).not.toContain('data-obr');
    expect(r.full).toContain('data-obr-cut');                      // the copy "Show what was removed" uses
    expect(labels(r.full)).toBe(EVERYTHING.replace('P4 ', ''));
  });

  test('a rule that would take nearly the whole article is skipped alone, and the label says so', async ({ page }) => {
    // The second one leaves the picture, which is nothing to read; the third, one box of promotion.
    for (const wide of ['css:.story-text > *', 'css:.story-text > :not(figure)', 'css:.story-text > :not(.signup-box)']) {
      await openWith(page, 'removable-article.html', [wide]);
      expect(await shown(page)).toBe(EVERYTHING);
      expect(await readStatus(page)).toEqual({ shown: true, label: 'Rule skipped', acts: ['cut-edit'] });
      expect(await statusLines(page)).toEqual(['Skipped here, as it would remove most of this article: ' + wide]);
      expect(await stored(page)).toEqual([wide]);                  // it stays, for the user to fix
    }
    await openWith(page, 'removable-article.html', ['css:.story-text > *', 'css:.partner-card']);
    expect(await shown(page)).toBe('P1 P2 Also: The P3 P4 P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 Also: A P7 P8');
    expect(await readStatus(page)).toEqual({ shown: true, label: '2 removed', acts: ['cut-show', 'cut-undo', 'cut-edit'] });
    // The other rules are still offered, and still work, beside it.
    await page.keyboard.press('x');
    await takeWholeBox(page, 'BOX-TEXT');
    await back(page);
    expect(await shown(page)).toBe('P1 P2 Also: The P3 P4 P5 P6 Also: A P7 P8');
  });

  test('the notes made while reading change nothing in what is read', async ({ page }) => {
    for (const file of ['article.html', 'removable-article.html', 'forum-div-post.html', 'split-body-article.html']) {
      await gotoFixture(page, file);
      await injectReader(page);
      const [plain, noted] = await page.evaluate(() => {
        const read = () => OBR._extractFromNode(document.body);
        const tidy = (html) => new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
        return [tidy(read().content), OBR._readPage(read, []).content];
      });
      expect(noted, file).toBe(plain);
    }
  });
});

test.describe('⊘ Remove: pointing at a piece', () => {
  test('a card goes for good, and the site’s next article opens without its cards', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await clickReaderAction(page, 'remove');
    expect(await pageShows(page)).toBe(true);
    await expect(menu(page)).toBeHidden();
    await onPage(page, 'CARD-ONE').click();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator('.h')).toHaveText('Remove from localhost');
    // Two in the article. The sidebar holds a third the reader never showed: it is not counted.
    await expect(choice(page, 'This kind of box').locator('.m')).toHaveText('Every article on this site · 2 here, marked in red');
    await expect(redMarks(page)).toHaveCount(2);
    await choice(page, 'This kind of box').locator('button').click();
    await expect(menu(page)).toBeHidden();
    await expect.poll(() => stored(page)).toEqual(['css:.partner-card']);
    await back(page);
    expect(await shown(page)).toBe('P1 P2 Also: The P3 P4 P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 Also: A P7 P8');
    expect(await readStatus(page)).toEqual({ shown: true, label: '2 removed', acts: ['cut-show', 'cut-undo', 'cut-edit'] });

    await nextArticle(page, 'removable-article-2.html');
    expect(await shown(page)).toBe('Q1 Also: Seven Q2 Also: the Q3');
    expect((await readStatus(page)).label).toBe('1 removed');
  });

  test('a line known by its wording: the words can be edited before the choice', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await clickReaderAction(page, 'remove');
    await onPage(page, 'Also: The five').click();                  // the link stands for its paragraph
    const row = choice(page, 'Paragraphs starting with');
    const field = row.locator('input');
    await expect(field).toHaveValue('Also:');
    await expect(row.locator('.m')).toContainText('2 here');
    // Its class is the site's name for every paragraph, so no "this kind of box" is offered.
    await expect(choice(page, 'This kind of box')).toHaveCount(0);
    await field.fill('Also: The five');
    await expect(row.locator('.m')).toContainText('1 here');
    await field.fill('Nothing begins this way');
    await expect(row.locator('button')).toBeDisabled();
    await field.fill('Also: The');
    await field.press('Enter');                                    // ahead of the count
    await expect(menu(page)).toBeHidden();
    await expect.poll(() => stored(page)).toEqual(['Also: The']);
    await back(page);
    expect(await shown(page)).toBe(EVERYTHING.replace('Also: The ', ''));
  });

  test('“Only this one” saves nothing, and the others of its kind stay', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await clickReaderAction(page, 'remove');
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'Only this one').locator('button').click();
    await back(page);
    expect(await shown(page)).toBe(EVERYTHING.replace('CARD-ONE ', ''));
    expect(await readStatus(page)).toEqual({ shown: true, label: '1 removed', acts: ['cut-show', 'cut-undo'] });
    expect(await statusLines(page)).toEqual([]);                   // no rule did this
    expect(await stored(page)).toEqual([]);
    await page.evaluate(() => OBR.close());
    await openReader(page);
    expect(await shown(page)).toBe(EVERYTHING);
  });

  test('several pieces go in one visit; Esc closes the menu, then returns to the reader', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await clickReaderAction(page, 'remove');
    await onPage(page, 'CARD-TWO').click();
    await choice(page, 'This kind of box').locator('button').click();
    await expect(page.locator('#obr-pick-host .obr-gone').first()).toHaveText('Removed');
    await onPage(page, 'CARD-ONE').click();                        // under a "Removed" mark
    await expect(menu(page).locator('.n')).toHaveText('The reader already leaves this out.');
    await page.keyboard.press('Escape');
    await onPage(page, 'BOX-TEXT').click();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    expect(await pageShows(page)).toBe(true);
    await page.locator('main .promo-shot img').click();
    await choice(page, 'This kind of box').locator('button').click(); // the class is on the picture's box
    await expect.poll(() => stored(page)).toEqual(['css:.partner-card', 'css:.promo-shot']);
    await page.keyboard.press('Escape');
    await expect.poll(() => pageShows(page)).toBe(false);
    expect((await readStatus(page)).label).toBe('3 removed');
    expect(await page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content img').length)).toBe(0);
  });

  test('what the reader never shows, and the article itself, are refused with a reason', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await clickReaderAction(page, 'remove');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByText('SIDE-CARD').click();
    await expect(menu(page).locator('.n')).toHaveText('The reader already leaves this out.');
    await expect(menu(page).locator('.obr-cutopt')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await onPage(page, 'P2 For most').click();
    await page.keyboard.press('ArrowUp');                          // out to the <article>
    await page.keyboard.press('Enter');
    await expect(menu(page).locator('.n')).toHaveText('That is the whole article. Choose a smaller piece.');
    await back(page);
    expect(await shown(page)).toBe(EVERYTHING);
  });

  // The page belongs to the site: it can drop what has scrolled away, or draw itself again.
  test('the article stays whole when the page has since dropped or redrawn its text', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await page.evaluate(() => {
      const story = document.querySelector('article');
      [...story.querySelectorAll('p')].slice(0, 2).forEach((p) => p.remove());
      const again = document.createElement('article');             // the same text in new elements
      again.innerHTML = story.innerHTML;
      story.replaceWith(again);
    });
    await page.keyboard.press('x');
    await onPage(page, 'CARD-ONE').click();
    await expect(redMarks(page)).toHaveCount(2);                   // the first choice is the kind: both cards
    await choice(page, 'Only this one').hover();
    await expect(redMarks(page)).toHaveCount(1);
    await choice(page, 'Only this one').locator('button').click();
    await expect(page.locator('#obr-pick-host .obr-gone')).toHaveCount(1);
    await takeWholeBox(page, 'BOX-TEXT');
    await back(page);
    expect(await shown(page)).toBe(EVERYTHING.replace('CARD-ONE ', '').replace('BOX-HEAD BOX-TEXT BOX-ITEM ', ''));
    await clickStatusAction(page, 'cut-undo');
    await clickStatusAction(page, 'cut-undo');
    await expect.poll(() => shown(page)).toBe(EVERYTHING);
  });

  test('every way a paragraph can open gives a rule that finds it, and Undo takes it back', async ({ page }) => {
    for (const [line, rule] of [
      ['📣 Follow us on the harbour channel for the evening news.', '📣 Follow us'],
      ['— Read more of our winter stories from the coast.', '— Read more'],
      ['关注 本报 的 公众号 每晚 收到 一篇 好 文章', '关注 本报'],
      ['관련 기사 더 보기 겨울 바다의 밤 열차 이야기', '관련 기사 더'],
    ]) {
      await gotoFixture(page, 'removable-article.html');
      await page.evaluate((t) => { [...document.querySelectorAll('article p')].find((p) => p.textContent.startsWith('Also:')).textContent = t; }, line);
      await injectReader(page);
      await openReader(page);
      await page.keyboard.press('x');
      await page.locator('main').getByText(line).click();
      await expect(choice(page, 'Paragraphs starting with').locator('input')).toHaveValue(rule);
      await choice(page, 'Paragraphs starting with').locator('button').click();
      await expect.poll(() => stored(page)).toEqual([rule]);
      await back(page);
      expect((await readState(page)).contentText).not.toContain(line);
      await clickStatusAction(page, 'cut-undo');
      await expect.poll(() => stored(page), rule).toEqual([]);
      expect((await readState(page)).contentText).toContain(line);
    }
  });

  test('a script beside the text does not hide the box round it', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await alter(page, 'CARD-ONE', (p) => { p.insertAdjacentHTML('beforebegin', '<script type="text/plain">adSlot("a-long-name", 300, 250)</' + 'script><noscript>Turn on scripts</noscript>'); });
    await injectReader(page);
    await openReader(page);
    await page.keyboard.press('x');
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'This kind of box').locator('button').click();
    await expect.poll(() => stored(page)).toEqual(['css:.partner-card']);
  });

  test('a count still to come is dropped when the menu closes', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await page.keyboard.press('x');
    await onPage(page, 'Also: The five').click();
    await choice(page, 'Paragraphs starting with').locator('input').fill('Also: The');
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    await page.waitForTimeout(400);
    await expect(redMarks(page)).toHaveCount(0);
  });

  test('a rule changed elsewhere while the page is up is there when the reader is back', async ({ page }) => {
    await openWith(page, 'removable-article.html', ['css:.partner-card']);
    await page.keyboard.press('x');
    await page.evaluate(() => OBR.saveRemoved('localhost', ['css:.signup-box']));
    await page.waitForTimeout(100);
    await back(page);
    await expect.poll(() => shown(page)).toBe('P1 P2 Also: The P3 CARD-ONE P4 CARD-TWO P5 P6 Also: A P7 P8');
  });

  test('by keyboard alone', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await page.keyboard.press('x');
    expect(await pageShows(page)).toBe(true);
    const picked = page.locator('#obr-pick-host .obr-picklabel');
    await expect(picked).toBeHidden();                             // no block is more likely than another
    await expect(async () => {
      await page.keyboard.press('ArrowRight');
      expect(await picked.textContent()).toContain('CARD-ONE');
    }).toPass({ intervals: [50] });
    await page.keyboard.press('Enter');
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('Enter');                            // the first choice holds the focus
    await expect(menu(page)).toBeHidden();
    await page.keyboard.press('Escape');
    await expect.poll(() => pageShows(page)).toBe(false);
    expect((await readStatus(page)).label).toBe('2 removed');
    expect(await stored(page)).toEqual(['css:.partner-card']);
  });
});

test('⊘ Remove: a class of layout or of state is not offered as a kind of box', async ({ page }) => {
  await openWith(page, 'removable-article.html');
  // Each on an otherwise identical card: what the card is called decides.
  const offered = async (cls) => {
    await page.evaluate((c) => {
      [...document.querySelectorAll('main div')].find((d) => d.textContent.startsWith('CARD-ONE')).className = c;
    }, cls);
    await page.keyboard.press('x');
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'Only this one').waitFor();
    const has = await choice(page, 'This kind of box').count();
    if (has) await choice(page, 'This kind of box').locator('button').click(); else await page.keyboard.press('Escape');
    const rule = has ? (await stored(page)).pop() : '';
    await back(page);
    if (has) { await clickStatusAction(page, 'cut-undo'); await expect.poll(() => stored(page)).toEqual([]); }
    return rule;
  };
  for (const cls of ['alignnone', 'post-image size-full', 'content-box is-open', 'lazyloaded wrapper']) expect(await offered(cls), cls).toBe('');
  expect(await offered('box promo-strip is-open')).toBe('css:.promo-strip');
  expect(await offered('innerPromo alignleft')).toBe('css:.innerPromo');
  for (const cls of ['ad', 'c-ad', 'inline-ad', 'adBox', 'pr']) expect(await offered(cls), cls).toBe('css:.' + cls);
});

test.describe('⊘ Remove: whatever can go this time can go for good', () => {
  // Pieces with nothing of their own to be known by, in the story of either article. The story's
  // parts carry the box's name, so the name alone would take them as well.
  const addPlain = (page) => page.evaluate(() => {
    document.querySelectorAll('article > p').forEach((p) => {
      const part = document.createElement('div'); part.className = 'content-box'; p.replaceWith(part); part.append(p);
    });
    const parts = document.querySelectorAll('article > .content-box');
    const put = (n, html) => parts[n].insertAdjacentHTML('afterend', html);
    put(1, '<div class="content-box" data-t="box"><h3>Reader offers</h3><p>BOX-OFFER Rail passes at a price for readers of this page only.</p></div>');
    put(2, '<figure class="image size-large" data-t="picture"><img src="/plate-2.svg?w=600" width="500" height="250" alt=""></figure>');
    put(3, '<figure class="image size-large" data-t="captioned"><img src="/plate-3.svg" width="500" height="250" alt=""><figcaption>BOX-CAPTION Our partner</figcaption></figure>');
    put(4, '<p class="body-text">Q9 This line stays, but its <a href="/offer" data-t="link">paid-for link</a> can go.</p>');
    put(4, '<svg data-t="drawing" width="300" height="120"><rect width="300" height="120" fill="#c33"/></svg>');
  });
  const openPlain = async (page, file, first) => {
    if (first) await gotoFixture(page, file); else await page.goto('/' + file);
    await addPlain(page);
    await injectReader(page);
    await openReader(page);
  };
  // What the reader shows: its letters, its pictures, its drawings. Not its own end page.
  const kept = (page) => page.evaluate(() => {
    const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content').cloneNode(true);
    c.querySelectorAll('.obr-colophon, .obr-endmark').forEach((n) => n.remove());
    return { text: c.textContent.replace(/\s+/g, ''), pictures: [...c.querySelectorAll('img')].map((i) => i.src.replace(/^.*\/|\?.*$/g, '')), drawings: c.querySelectorAll('svg rect').length };
  });
  const without = (all, { text = '', picture = '', drawing = 0 }) => {
    expect(all.text).toContain(text);
    if (picture) expect(all.pictures).toContain(picture);
    return { text: all.text.replace(text, ''), pictures: all.pictures.filter((f) => f !== picture), drawings: all.drawings - drawing };
  };
  const rows = (page) => menu(page).locator('.obr-cutopt .t').allTextContents();

  for (const [name, label, rule, piece] of [
    ['box', 'This kind of box', 'css:div.content-box "Reader offers" +', { text: 'ReaderoffersBOX-OFFERRailpassesatapriceforreadersofthispageonly.' }],
    ['picture', 'This one, every time', 'css:img:is([src*="/plate-2.svg"],[data-src*="/plate-2.svg"])', { picture: 'plate-2.svg' }],
    ['captioned', 'This one, every time', 'css:figure:has(:is([src*="/plate-3.svg"],[data-src*="/plate-3.svg"])) "BOX-CAPTION Our partner"', { text: 'BOX-CAPTIONOurpartner', picture: 'plate-3.svg' }],
    ['link', 'This one, every time', 'css:a "paid-for link"', { text: 'paid-forlink' }],
    ['drawing', 'Whatever is in this place, every time', /^css:.* > svg$/, { drawing: 1 }],
  ]) {
    test(`${name}: gone here and in the next article, and nothing else with it`, async ({ page }) => {
      await openPlain(page, 'removable-article.html', true);
      const before = await kept(page);
      await page.keyboard.press('x');
      const on = page.locator(`main [data-t=${name}]`);
      await (name === 'box' ? on.locator('p') : /pic|cap/.test(name) ? on.locator('img') : on).click();
      if (/box|cap|link/.test(name)) {                                 // out to the whole piece, or in to the link
        await page.keyboard.press(name === 'link' ? 'ArrowDown' : 'ArrowUp');
        await page.keyboard.press('Enter');
      }
      expect((await rows(page)).slice(-2)).toEqual([label, 'Only this one, this time']);
      await choice(page, label).locator('button').click();
      await expect.poll(async () => (await stored(page)).length).toBe(1);
      if (typeof rule === 'string') expect(await stored(page)).toEqual([rule]); else expect((await stored(page))[0]).toMatch(rule);
      await back(page);
      expect(await kept(page)).toEqual(without(before, piece));
      await openPlain(page, 'removable-article-2.html');
      const later = await kept(page);
      await clickStatusAction(page, 'cut-undo');
      await expect.poll(() => stored(page)).toEqual([]);
      expect(later).toEqual(without(await kept(page), piece));
    });
  }

  const LONG = 'and the rest of this paragraph is long enough to be read as a part of the story, with a comma or two, as the others are.';
  const OFFER = '<h3>Reader offers</h3><p>BOX-OFFER Rail passes at a price, for readers of this page only.</p>';
  const LISTEN = '<svg width="40" height="40"><rect width="40" height="40"/></svg><p>BOX-LISTEN Listen to this article</p>';
  const img = (attrs) => `<img ${attrs} width="400" height="200" alt="">`;
  // `html` stands after the first paragraph of the article in `file`.
  const openWithPiece = async (page, file, html) => {
    await page.route(/\.(jpg|gif|php)|\/ui\//, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"/>' }));
    await gotoFixture(page, file);
    await page.evaluate((h) => document.querySelector('article > p').insertAdjacentHTML('afterend', h), html);
    await injectReader(page);
    await openReader(page);
  };
  // Removes the piece marked data-t for good, by the first choice above "Only this one": what it was called, and its rule.
  const forGood = async (page) => {
    await page.keyboard.press('x');
    const target = page.locator('main [data-t]'), box = page.locator('#obr-pick-host .obr-pickbox');
    await box.evaluate((b) => { b.style.transition = 'none'; });     // it is measured below
    await target.click();
    for (let i = 0; i < 20; i++) {                                 // out or in, to the piece itself
      const [got, want] = [await box.boundingBox(), await target.boundingBox()];
      const over = Math.max(got.width - want.width, got.height - want.height), under = Math.max(want.width - got.width, want.height - got.height);
      if (Math.max(over, under) < 2) break;
      await page.keyboard.press(over > under ? 'ArrowDown' : 'ArrowUp');
    }
    if (!await menu(page).isVisible()) await page.keyboard.press('Enter');
    await expect(page.locator('#obr-pick-host .obr-cutopt'), await menu(page).innerText()).not.toHaveCount(0, { timeout: 1000 });
    const [label] = (await rows(page)).slice(-2);
    if (label === 'Only this one, this time') return { label, rule: '' };
    await page.locator('#obr-pick-host .obr-cutopt').nth(-2).locator('button').click();
    await expect.poll(async () => (await stored(page)).length).toBe(1);
    return { label, rule: (await stored(page))[0] };
  };

  // Each rule is made on one article; `later` is what the next one holds. Of that, only `gone` may go.
  for (const [name, piece, later, gone, stays] of [
    ['the box comes first in what holds the story', `<div class="content-box" data-t>${OFFER}</div>`,
      `<div class="content-box"><div class="content-box">${OFFER}</div><p>Q7 ${LONG}</p><p>Q8 ${LONG}</p></div>`, ['BOX-OFFER'], ['Q7', 'Q8']],
    ['a box of one paragraph comes first in it', `<div data-t>${LISTEN}</div>`,
      `<div><div>${LISTEN}</div><p>Q7 ${LONG}</p><p>Q8 ${LONG}</p></div>`, ['BOX-LISTEN'], ['Q7', 'Q8']],
    ['the heading of the box is such a box too', `<div class="content-box" data-t><div class="content-box">Reader offers</div><p>BOX-OFFER ${LONG}</p></div>`,
      `<div class="content-box"><div class="content-box">Reader offers</div><p>BOX-OFFER ${LONG}</p></div>`, ['Reader offers', 'BOX-OFFER'], []],
    ['the paragraph of the box opens a part of the story', `<div data-t><svg width="40" height="40"><rect width="40" height="40"/></svg><p>BOX-SOLO ${LONG}</p></div>`,
      `<div><svg width="40" height="40"><rect width="40" height="40"/></svg><p>BOX-SOLO ${LONG}</p></div><div><p>BOX-SOLO ${LONG}</p><p>Q7 ${LONG}</p><p>Q8 ${LONG}</p></div>`, [], ['Q7', 'Q8']],
    ['a part of the story opens with the same three words', `<section data-t><h3>How to get 15 percent off</h3><p>BOX-DEAL ${LONG}</p></section>`,
      `<section><h3>How to get 15 percent off</h3><p>BOX-DEAL ${LONG}</p></section><section><h3>How to get there from the harbour</h3><p>Q7 ${LONG}</p></section>`, ['BOX-DEAL'], ['How to get there', 'Q7']],
    ['the box has a label and new words after it', `<div class="content-box" data-t><h3>Read next: The night train</h3><p>BOX-NEXT ${LONG}</p></div>`,
      `<div class="content-box"><h3>Read next: A bridge</h3><p>BOX-NEXT ${LONG}</p></div>`, ['BOX-NEXT'], ['Q1']],
    ['another link begins with the words of this one', `<p>P9 Seen from the <a href="/h" data-t>BOX-HARBOUR</a>, ${LONG}</p>`,
      `<p>Q7 The <a href="/h">BOX-HARBOUR</a> and the <a href="/c">BOX-HARBOUR Council</a> agree, ${LONG}</p>`, ['BOX-HARBOUR and'], ['BOX-HARBOUR Council', 'Q7']],
    ['another link has the same icon', `<p>P9 See the <a href="/t" data-t>BOX-TIMES<img src="/ui/external.svg" width="16" height="16" alt=""></a>, ${LONG}</p>`,
      `<p>Q7 See the <a href="/t">BOX-TIMES<img src="/ui/external.svg" width="16" height="16" alt=""></a> or the <a href="/m">Q8 map<img src="/ui/external.svg" width="16" height="16" alt=""></a>, ${LONG}</p>`, ['BOX-TIMES'], ['Q7', 'Q8 map']],
    ['another picture has the same file name, and this one is still to load', `<figure data-t>${img('src="/media/a1/original.jpg?w=400"')}</figure>`,
      `<figure>${img('src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/media/a1/original.jpg?w=900"')}</figure><figure>${img('src="/media/b2/original.jpg"')}</figure>`, ['/media/a1/original.jpg'], ['/media/b2/original.jpg']],
    ['another picture has a longer name', `<figure data-t>${img('src="ad.jpg"')}</figure>`,
      `<figure>${img('src="ad.jpg"')}</figure><figure>${img('src="road.jpg"')}</figure>`, ['/ad.jpg'], ['/road.jpg']],
    ['another picture has the same caption', `<figure data-t>${img('src="/media/a1/one.jpg"')}<figcaption>Our photographer</figcaption></figure>`,
      `<figure>${img('src="/media/a1/one.jpg"')}<figcaption>Our photographer</figcaption></figure><figure>${img('src="/media/b2/two.jpg"')}<figcaption>Our photographer</figcaption></figure>`, ['/media/a1/one.jpg'], ['/media/b2/two.jpg']],
  ]) {
    test(`in the next article ${name}`, async ({ page }) => {
      await openWithPiece(page, 'removable-article.html', piece);
      expect((await forGood(page)).label).not.toMatch(/^(Whatever|Only)/);
      await openWithPiece(page, 'removable-article-2.html', later);
      const all = () => page.evaluate(() => {
        const c = document.getElementById('obr-host').shadowRoot.querySelector('.obr-content');
        return c.textContent.replace(/\s+/g, ' ') + [...c.querySelectorAll('img')].map((i) => new URL(i.src).pathname).join(' ');
      });
      const without = await all();
      await clickStatusAction(page, 'cut-undo');
      await expect.poll(() => stored(page)).toEqual([]);
      const whole = await all();
      const has = (text) => [...gone, ...stays, 'Q1', 'Q2', 'Q3'].filter((s) => text.includes(s));
      expect(has(whole)).toEqual([...gone, ...stays, 'Q1', 'Q2', 'Q3']);
      expect(has(without)).toEqual([...stays, 'Q1', 'Q2', 'Q3']);
    });
  }

  // The rule each piece gets, where that is what keeps it from other pieces, or from keeping a token.
  const PLACE = 'Whatever is in this place, every time';
  const drawing = `<p>P9 ${LONG}</p><svg data-t width="300" height="120"><rect width="300" height="120"/></svg>`;
  const deep = (n) => (n ? `<div><i></i></div><div>${deep(n - 1)}</div>` : drawing);
  for (const [name, piece, label, rule] of [
    ['a picture a script serves', `<figure data-t>${img('src="/plate.php?id=1&token=SECRET"')}</figure>`, PLACE, /^css:[^"]+$/],
    ['a placeholder with the picture in srcset', `<figure data-t>${img('src="/blank.gif" srcset="/media/a1/one.jpg 600w"')}</figure>`, PLACE, /^css:[^"]+$/],
    ['a file name the store would change', `<figure data-t>${img('src="/media/a1/one  two.jpg"')}</figure>`, PLACE, /^css:[^"]+$/],
    ['a captioned picture with no file name', `<figure data-t>${img('src="/plate.php?id=1"')}<figcaption>Our photographer</figcaption></figure>`, PLACE, /^css:[^"]+$/],
    ['a picture that is there twice', `<figure data-t>${img('src="/media/a1/one.jpg"')}</figure><p>P9 ${LONG}</p><figure>${img('src="/media/a1/one.jpg"')}</figure>`, 'This kind of box', /^css:img:is\(/],
    ['a box named for its state and its number', `<div class="block-7 is-visible wrapper" data-t>${OFFER}</div>`, 'This kind of box', /^css:div\.wrapper "Reader offers" \+$/],
    ['a box whose rule would leave a drawing behind', `<div class="content-box" data-t><svg width="300" height="60"><rect width="300" height="60"/></svg><div class="content-box">${OFFER}</div></div>`, PLACE, /^css:[^"]+$/],
    ['a long opening', `<div data-t><svg width="40" height="40"><rect width="40" height="40"/></svg><p>BOX-LONG ${LONG}</p></div>`, 'This one, every time', /^css:div "BOX-LONG and the rest of this paragraph is long enough to be"\*$/],
    ['a drawing under an id made from the title', `<div id="the-night-train">${drawing}</div>`, PLACE, /^css:(?!.*night).* > svg$/],
    ['a drawing too deep for a rule', deep(16), 'Only this one, this time', /^$/],
  ]) {
    test(`the rule for ${name}`, async ({ page }) => {
      await openWithPiece(page, 'removable-article.html', piece);
      const got = await forGood(page);
      expect(got.label).toBe(label);
      expect(got.rule).toMatch(rule);
    });
  }

  test('every piece the picker can point at has a lasting choice wherever it has a passing one', async ({ page }) => {
    await openPlain(page, 'removable-article.html', true);
    await page.keyboard.press('x');
    const seen = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      const r = await rows(page), at = await page.evaluate(() => document.getElementById('obr-pick-host').shadowRoot.querySelector('.obr-picklabel')?.textContent + Math.round(scrollY));
      if (seen.length && at === seen[seen.length - 1].at) break;
      seen.push({ at, r });
      if (await menu(page).isVisible()) await page.keyboard.press('Escape');
    }
    const passing = seen.filter((s) => s.r.includes('Only this one, this time'));
    expect(passing.length).toBeGreaterThan(12);
    expect(passing.filter((s) => s.r.length < 2)).toEqual([]);
  });
});

test.describe('⊘ Remove: seeing and undoing it', () => {
  test('a rule that takes a real paragraph: show it, then stop the rule on the spot', async ({ page }) => {
    await openWith(page, 'removable-article-2.html', ['css:.partner-card', 'Also:']);
    expect(await shown(page)).toBe('Q1 Q2 Q3');
    expect((await readStatus(page)).label).toBe('3 removed');
    await clickStatusAction(page, 'cut-show');
    await expect.poll(() => shown(page)).toBe('Q1 Also: Seven Q2 CARD-NEW Also: the Q3');
    expect((await readStatus(page)).label).toBe('Showing 3 removed');
    const real = page.locator('#obr-host .obr-cut', { hasText: 'the keepers disagreed' });
    await expect(real).toHaveCount(1);
    await real.locator('button').click();                          // "Stop removing"
    // Both paragraphs the rule took are back; the card, another rule's, still shows in grey.
    await expect.poll(() => readStatus(page).then((s) => s.label)).toBe('Showing 1 removed');
    await expect(page.locator('#obr-host .obr-cut')).toHaveCount(1);
    await expect.poll(() => stored(page)).toEqual(['css:.partner-card']);
    await clickStatusAction(page, 'cut-show');
    await expect.poll(() => shown(page)).toBe('Q1 Also: Seven Q2 Also: the Q3');
  });

  test('Undo the last removal takes back the newest one, then the one before it', async ({ page }) => {
    await openWith(page, 'removable-article.html', ['css:.partner-card', 'css:.no-such-box', 'css:.signup-box', 'css:.elsewhere']);
    expect((await readStatus(page)).label).toBe('3 removed');
    await clickStatusAction(page, 'cut-undo');                     // .elsewhere took nothing out of this article
    await expect.poll(() => readStatus(page).then((s) => s.label)).toBe('2 removed');
    await clickStatusAction(page, 'cut-undo');
    await expect.poll(() => readStatus(page).then((s) => s.shown)).toBe(false);
    expect(await shown(page)).toBe(EVERYTHING);
    await expect.poll(() => stored(page)).toEqual(['css:.no-such-box', 'css:.elsewhere']);
  });

  test('Edit rules opens the list in Options, and a change made there reaches the open reader', async ({ page }) => {
    await openWith(page, 'removable-article.html', ['css:.partner-card']);
    await clickStatusAction(page, 'cut-edit');
    expect(await page.evaluate(() => window.__obrMsgs)).toContainEqual({ type: 'obr-open-options', site: 'localhost', focus: 'removed' });
    await page.evaluate(() => OBR.saveRemoved('localhost', ['css:.signup-box']));
    await expect.poll(() => shown(page)).toBe('P1 P2 Also: The P3 CARD-ONE P4 CARD-TWO P5 P6 Also: A P7 P8');
  });

  test('the page being read stays put when a piece before it goes', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 420 });      // short pages: the article spans several
    await openWith(page, 'removable-article.html');
    const visible = () => page.evaluate(() => {
      const root = document.getElementById('obr-host').shadowRoot;
      const book = root.querySelector('.obr-viewport').getBoundingClientRect();
      return [...root.querySelectorAll('.obr-content p')].filter((p) => {
        const r = p.getClientRects()[0];
        return r && r.left >= book.left - 1 && r.left < book.right - 1;
      }).map((p) => p.textContent.slice(0, 2)).join(' ');
    });
    await expect(async () => {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(500);
      expect(await visible()).toContain('P5');
    }).toPass({ timeout: 20000 });
    await page.keyboard.press('x');
    await onPage(page, 'CARD-ONE').scrollIntoViewIfNeeded();
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'This kind of box').locator('button').click();
    await back(page);
    await expect.poll(visible).toContain('P5');
  });
});

test.describe('⊘ Remove: the rest of the reader', () => {
  test('print, Markdown and EPUB leave the pieces out, also while they are shown', async ({ page }) => {
    await openWith(page, 'removable-article-2.html', ['css:.partner-card', 'Also: Seven']);
    await clickStatusAction(page, 'cut-show');
    await expect.poll(() => shown(page)).toContain('CARD-NEW');
    const saved = async (act) => {
      const [dl] = await Promise.all([page.waitForEvent('download'), clickReaderAction(page, act)]);
      return dl.path();
    };
    const left = 'Q1 Q2 Also: the Q3';
    const md = fs.readFileSync(await saved('markdown'), 'utf8');
    expect(labels(md)).toBe(left);
    expect(md).not.toContain('Stop removing');
    const chapter = execFileSync('unzip', ['-p', await saved('epub'), '*.xhtml'], { encoding: 'utf8' });
    expect(labels(chapter)).toBe(left);
    const printed = await page.evaluate(() => new Promise((resolve) => {
      const de = document.documentElement, append = de.appendChild;
      de.appendChild = function (n) {
        const ret = append.call(this, n);
        if (n.tagName === 'IFRAME') n.contentWindow.print = () => resolve(n.contentDocument.body.textContent);
        return ret;
      };
      try { OBR.printReader(); } finally { de.appendChild = append; }
    }));
    expect(labels(printed)).toBe(left);
  });

  test('selected text is read as selected: no rule touches it and there is nothing to remove', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.set({ obr_removed: { localhost: { r: ['css:.partner-card'], t: 1 } } }, res)));
    await injectReader(page);
    await page.evaluate(() => {
      const r = document.createRange();
      const p = [...document.querySelectorAll('main p')];
      r.setStartBefore(p.find((n) => n.textContent.startsWith('P3')));
      r.setEndAfter(p.find((n) => n.textContent.startsWith('P4')));
      getSelection().addRange(r);
    });
    await openReader(page);
    expect(await shown(page)).toBe('P3 CARD-ONE P4');
    expect(await page.evaluate(() => [...document.getElementById('obr-host').shadowRoot.querySelectorAll('[data-act="remove"]')].every((b) => b.hidden))).toBe(true);
    await page.keyboard.press('x');
    expect(await pageShows(page)).toBe(false);

    // An Options edit still belongs to the site. It reaches a later Pick and the full page.
    await page.evaluate(() => OBR.saveRemoved(location.hostname, ['css:.partner-card', 'css:.signup-box']));
    expect(await shown(page)).toBe('P3 CARD-ONE P4');
    await clickReaderAction(page, 'pick');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    const kept = 'P1 P2 Also: The P3 P4 P5 P6 Also: A P7 P8';
    await expect.poll(() => shown(page)).toBe(kept);
    await clickStatusAction(page, 'save');
    await clickStatusAction(page, 'fullpage');
    await expect.poll(() => readStatus(page).then((s) => s.label)).toBe('3 removed');
    expect(await shown(page)).toBe(kept);
  });

  test('rules reach a saved pick and the whole page alike', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
      obr_removed: { localhost: { r: ['css:.partner-card'], t: 1 } },
      obr_picks: { localhost: { sel: 'article', t: 1 } },
    }, res)));
    await injectReader(page);
    await openReader(page);
    const left = 'P1 P2 Also: The P3 P4 P5 BOX-HEAD BOX-TEXT BOX-ITEM P6 Also: A P7 P8';
    expect(await shown(page)).toBe(left);
    expect((await readStatus(page)).label).toBe('Saved pick · 2 removed');
    await clickStatusAction(page, 'fullpage');
    await expect.poll(() => readStatus(page).then((s) => s.label)).toBe('2 removed');
    expect(await shown(page)).toBe(left);
  });

  test('a rule reaches a box that is itself one of the blocks of a saved pick', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
      obr_removed: { localhost: { r: ['css:.partner-card'], t: 1 } },
      obr_picks: { localhost: { sel: '.story-text > p, .story-text > .partner-card', t: 1 } },
    }, res)));
    await injectReader(page);
    await openReader(page);
    expect(await shown(page)).toBe('P1 P2 Also: The P3 P4 P5 P8');
    expect((await readStatus(page)).label).toBe('Saved pick · 2 removed');
    // And so does a click on one, a card of loose text.
    await clickStatusAction(page, 'cut-undo');
    await page.keyboard.press('x');
    await onPage(page, 'CARD-TWO').click();
    await choice(page, 'Only this one').locator('button').click();
    await back(page);
    expect(await shown(page)).toBe('P1 P2 Also: The P3 CARD-ONE P4 P5 P8');
  });

  test('one story of a page that stacks several: the piece goes from it, and the reader stays in it', async ({ page }) => {
    await gotoFixture(page, 'stacked-stories.html');
    await page.evaluate(() => document.querySelectorAll('article .body').forEach((body, i) => {
      body.children[1].insertAdjacentHTML('afterend',
        `<div class="partner-card"><p>CARD-${['ONE', 'TWO', 'NEW'][i]} Our partner sells brass lamps and warm blankets for cold evenings by the sea.</p></div>`);
      // Last in the second story, first in the third: both are on screen together.
      body.insertAdjacentHTML(i === 2 ? 'afterbegin' : 'beforeend', '<p>Advertisement: the same words stand in every story of the page.</p>');
    }));
    await injectReader(page);
    const toStory = (n) => page.evaluate((i) => document.querySelectorAll('article')[i].scrollIntoView({ behavior: 'instant' }), n);
    const reads = async () => {
      const { title, contentText, meta } = await readState(page);
      return [title, meta, contentText.match(/STORY-\w+-START|CARD-\w+/g).join(' ')];
    };
    const orchard = ['Why the orchard was moved uphill', '~1 min'];
    await toStory(1);
    await openReader(page);
    expect(await reads()).toEqual([...orchard, 'STORY-TWO-START CARD-TWO']);
    await page.keyboard.press('x');
    await page.locator('body > #content').getByText('CARD-NEW').click();     // in the third story
    await expect(menu(page).locator('.n')).toHaveText('The reader already leaves this out.');
    await page.keyboard.press('Escape');
    await page.locator('body > #content').getByText('CARD-TWO').click();
    await expect(redMarks(page)).toHaveCount(1);                     // the other stories' cards are not counted
    await choice(page, 'This kind of box').locator('button').click();
    await page.locator('body > #content').getByText('Advertisement:').nth(1).click();
    await expect(page.locator('article').getByText('Advertisement:').nth(2)).toBeInViewport();
    await expect(redMarks(page)).toHaveCount(1);                     // nor are their copies of a line
    await page.keyboard.press('Escape');
    await toStory(2);                                                // the page may be scrolled on while it is up
    await back(page);
    expect(await reads()).toEqual([...orchard, 'STORY-TWO-START']);
    expect((await readStatus(page)).label).toBe('1 removed');
    await clickStatusAction(page, 'cut-undo');
    await expect.poll(reads).toEqual([...orchard, 'STORY-TWO-START CARD-TWO']);
    // A saved rule reaches whichever story is read next.
    await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_removed: { localhost: { r: ['css:.partner-card'], t: 2 } } }, res)));
    await page.evaluate(() => OBR.close());
    await toStory(0);
    await openReader(page);
    expect(await reads()).toEqual(['Harbour lamp shines after nine dark years', '~1 min', 'STORY-ONE-START']);
  });

  const position = (page) => page.evaluate(() => new Promise((res) => chrome.storage.local.get(
    'obr_positions', (d) => res(Object.values(d.obr_positions || {})[0] || null))));

  test('an auto-opened article counts as being read once a piece was removed', async ({ page }) => {
    await gotoFixture(page, 'removable-article.html');
    await injectReader(page);
    await page.evaluate(() => OBR.open({ trigger: 'auto' }));
    await expect.poll(() => page.evaluate(() => OBR._opensCompleted || 0)).toBe(1);
    await page.waitForTimeout(700);
    expect(await position(page)).toBeNull();
    await page.keyboard.press('x');
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'Only this one').locator('button').click();
    await back(page);
    await expect.poll(() => position(page)).not.toBeNull();
  });

  test('removing what follows the page being read finishes the article', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 420 });
    await gotoFixture(page, 'removable-article.html');
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.className = 'tail-strip';
      box.innerHTML = Array.from({ length: 6 }, (_, i) => `<p>TAIL-${i} ${'More from the harbour shop, with new lamps, warm blankets, and maps of the old line. '.repeat(3)}</p>`).join('');
      document.querySelector('article').append(box);
    });
    await injectReader(page);
    await openReader(page);
    expect((await readState(page)).contentText).toContain('TAIL-5');
    // Turn to the spread where the story ends; the promo goes on after it.
    const sees = (text) => page.evaluate((t) => {
      const root = document.getElementById('obr-host').shadowRoot, book = root.querySelector('.obr-viewport').getBoundingClientRect();
      const r = [...[...root.querySelectorAll('.obr-content p')].find((p) => p.textContent.startsWith(t)).getClientRects()].pop();
      return r.left >= book.left - 1 && r.left < book.right - 1;
    }, text);
    await expect(async () => {
      if (!await sees('P8')) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500); }
      expect(await sees('P8')).toBe(true);
    }).toPass({ timeout: 20000 });
    await page.waitForTimeout(600);
    expect((await position(page)).fin).toBeFalsy();
    await page.keyboard.press('x');
    await takeWholeBox(page, 'TAIL-0');
    await back(page);
    await expect.poll(async () => !!(await position(page)).fin).toBe(true);
  });

  test('a refused save says so, and the piece stays out until the reader closes', async ({ page }) => {
    await openWith(page, 'removable-article.html');
    await page.evaluate(() => {
      chrome.storage.sync.set = (items, cb) => { chrome.runtime.lastError = { message: 'full' }; cb(); chrome.runtime.lastError = null; };
    });
    await clickReaderAction(page, 'remove');
    await onPage(page, 'CARD-ONE').click();
    await choice(page, 'This kind of box').locator('button').click();
    await page.waitForTimeout(100);
    await back(page);
    await expect.poll(() => readStatus(page).then((s) => s.label)).toBe('Could not save the change. It lasts until you close the reader.');
    expect(await shown(page)).not.toContain('CARD-');
  });
});

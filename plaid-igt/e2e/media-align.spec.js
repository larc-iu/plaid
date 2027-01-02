import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject } from './mediaFixture.js';
import { heard, keepSound } from './heardSound.js';
import { encodeWav } from '../src/domain/media/wavFixture.js';

// The Align view of the Media tab: one segment across the width with its words
// at their times. Its place in the address, moving between segments, playing a
// word, moving an edge with the mouse and by keys, placing a word Plaid only
// guessed at, marking a segment as checked, a time that is out of date, a
// reader, and the way in from Analyze. What is stored is read back from the
// server, and what is played is checked by its sound: the recording is a tone
// that rises 100 Hz a second from 300 Hz.

const READER = { email: 'media-align@x.com', password: 'align-pass-1' };
const PITCH = { base: 300, slope: 100 };
const RATE = 16000;
const SECONDS = 20;
const tone = Float32Array.from({ length: SECONDS * RATE }, (_, i) => {
  const s = i / RATE;
  return 0.4 * Math.sin(2 * Math.PI * (PITCH.base * s + (PITCH.slope * s * s) / 2));
});
const MACHINE = { prov: 'inferred', provSource: 'service:aligner' };
const TIMES = {
  alpha: { begin: 2, end: 4 },
  bravo: { begin: 4, end: 6, ...MACHINE },
  // carol has none
  delta: { begin: 10, end: 12, of: 'dalta' },
  echo: { begin: 12.5, end: 14 },
  fox: { begin: 15, end: 17, of: 'vox' },
  golf: { begin: 16.5, end: 18 },
};

let client;
let projectId;
let documentId;
let segmentIds;

const words = async () => {
  const raw = await client.documents.get(documentId, true);
  const baseline = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = (role) => baseline.tokenLayers.find((l) => roleOf(l) === role);
  const cps = [...baseline.text.body];
  const byBegin = (a, b) => a.begin - b.begin;
  return {
    words: layer(ROLES.WORD)
      .tokens.map((w) => ({ ...w, form: cps.slice(w.begin, w.end).join('') }))
      .sort(byBegin),
    segments: layer(ROLES.TIME_ALIGNMENT).tokens.slice().sort(byBegin),
  };
};
const timing = async (form) =>
  (await words()).words.find((w) => w.form === form).metadata?.timing ?? null;
const near = (form, begin, end) =>
  expect
    .poll(async () => {
      const at = await timing(form);
      return !!at && Math.abs(at.begin - begin) < 0.03 && Math.abs(at.end - end) < 0.03;
    })
    .toBe(true);

test.beforeEach(async () => {
  ({ client, projectId, documentId } = await mediaProject({
    name: 'media align',
    body: 'alpha bravo carol\ndelta echo\nfox golf\nhotel',
    segments: [
      { text: 'alpha bravo carol', b: 2, e: 8, speaker: 'Ana' },
      { text: 'delta echo', b: 10, e: 14, speaker: 'Ben' },
      { text: 'fox golf', b: 15, e: 18 },
      { text: 'hotel', b: 18.5, e: 19.5 },
    ],
    wav: encodeWav([tone], RATE),
  }));
  const read = await words();
  segmentIds = read.segments.map((s) => s.id);
  const timed = read.words.filter((w) => TIMES[w.form]);
  await client.tokens.bulkUpdate(
    timed.map(({ id, form }) => ({
      id,
      metadata: [{ op: 'set', path: ['timing'], value: { of: form, ...TIMES[form] } }],
    })),
  );
  // The last segment has no words.
  await client.tokens.delete(read.words.find((w) => w.form === 'hotel').id);
});
test.afterEach(async () => {
  await client.projects.delete(projectId).catch(() => {});
});

const address = (segment) =>
  `/#/projects/${projectId}/documents/${documentId}?tab=media&view=align` +
  (segment === undefined ? '' : `&segment=${segmentIds[segment]}`);
const view = (page) => page.locator('[data-align-segment]');
const shows = (page, n) => expect(view(page)).toHaveAttribute('data-align-segment', segmentIds[n]);
const word = (page, form) => page.getByRole('option', { name: form, exact: true });
const status = (page) => page.locator('[data-align-status]');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const open = async (page, segment) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(address(segment));
  await expect(view(page)).toBeVisible({ timeout: 20000 });
  await expect(button(page, 'Play segment')).toBeEnabled({ timeout: 20000 });
};
// Press the edge of a word and bring it to a time.
const drag = async (page, form, side, to, { shift = false, drop = true } = {}) => {
  const box = await word(page, form).boundingBox();
  const track = page.locator('[data-align-track]');
  const [from, pps] = (await track.getAttribute('data-align-track')).split(' ').map(Number);
  const left = (await track.boundingBox()).x;
  const y = box.y + box.height / 2;
  await page.mouse.move(side === 'begin' ? box.x + 2 : box.x + box.width - 2, y);
  await page.mouse.down();
  if (shift) await page.keyboard.down('Shift');
  const at = side === 'begin' ? box.x : box.x + box.width;
  const goal = left + (to - from) * pps + (side === 'begin' ? 2 : -2);
  await page.mouse.move((at + goal) / 2, y, { steps: 4 });
  await page.mouse.move(goal, y, { steps: 4 });
  if (drop) await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
};

// The writes sent from here on.
const writesOf = (page) => {
  const writes = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /tokens|batch/.test(r.url())) writes.push(r.url());
  });
  return writes;
};

test('the view and its segment are in the address', async ({ page }) => {
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-timeline="track"]')).toBeVisible({ timeout: 20000 });
  const align = page.getByRole('tab', { name: 'Align', exact: true });
  await expect(align).toHaveAttribute('href', /view=align/);
  await align.click();
  await shows(page, 0);
  await expect(page).toHaveURL(new RegExp(`view=align&segment=${segmentIds[0]}`));
  await expect(page.locator('[data-timeline="track"]')).toHaveCount(0);
  await expect(page.getByText('Segment 1 of 4')).toBeVisible();

  await page.getByRole('link', { name: 'Next segment' }).click();
  await shows(page, 1);
  await expect(view(page).getByText('Ben', { exact: true })).toBeVisible();
  await page.keyboard.press('Alt+ArrowDown');
  await shows(page, 2);
  await page.goBack();
  await shows(page, 1);
  await page.reload();
  await shows(page, 1);

  // Transcript is at the segment Align was at, and Align comes back to it.
  await page.getByRole('tab', { name: 'Transcript', exact: true }).click();
  await expect(page.locator('[data-timeline="track"]')).toBeVisible();
  await expect(page).not.toHaveURL(/segment=/);
  await open(page);
  await shows(page, 1);

  // One with no words says so, and leads to where words are made.
  await open(page, 3);
  await expect(view(page)).toContainText('This segment has no words.');
  await view(page).getByRole('link', { name: 'Tokenize' }).click();
  await expect(page).toHaveURL(/tab=tokenize/);
});

test('a click on a word plays it, and keys choose and play', async ({ page }) => {
  await seedAuth(page);
  await keepSound(page);
  await open(page, 0);
  const plays = async (b, e) => {
    await expect(button(page, 'Play')).toBeVisible();
    await page.waitForTimeout((e - b) * 1000 + 500);
    const times = await heard(page, PITCH);
    expect(times).not.toBeNull();
    expect(Math.abs(times.start - b)).toBeLessThan(0.1);
    expect(Math.abs(times.end - e)).toBeLessThan(0.1);
  };
  const box = await word(page, 'alpha').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 10);
  await plays(2, 4);
  await page.keyboard.press('ArrowRight');
  await expect(word(page, 'bravo')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+Space');
  await plays(4, 6);

  // A time that is out of date is chosen and not played.
  await open(page, 1);
  await word(page, 'delta').click();
  await expect(word(page, 'delta')).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(800);
  expect(await heard(page, PITCH)).toBeNull();
  await page.keyboard.press('Escape');
  await expect(word(page, 'delta')).toHaveAttribute('aria-selected', 'false');
});

test('an edge is moved with the mouse, and a shared one with its neighbour', async ({ page }) => {
  await seedAuth(page);
  await open(page, 0);
  const writes = writesOf(page);
  await drag(page, 'alpha', 'end', 3.5);
  await near('alpha', 2, 3.5);
  await near('bravo', 3.5, 6);
  expect(writes).toHaveLength(1);
  // Both are a person's now.
  expect((await timing('bravo')).prov).not.toBe('inferred');
  expect((await timing('bravo')).provSource).toBeUndefined();

  await drag(page, 'bravo', 'begin', 4.5, { shift: true });
  await near('bravo', 4.5, 6);
  await near('alpha', 2, 3.5);

  // Not past the segment's start, and Escape puts it back.
  await drag(page, 'alpha', 'begin', 1.8);
  await expect.poll(async () => (await timing('alpha')).begin).toBe(2);
  await drag(page, 'alpha', 'end', 3, { drop: false });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await near('alpha', 2, 3.5);

  // A drag plays nothing, and a key after it moves the edge and stores it.
  await expect(button(page, 'Play')).toBeVisible();
  await page.keyboard.press('.');
  await near('alpha', 2.01, 3.5);
  await expect.poll(async () => (await timing('alpha')).begin).toBe(2.01);
});

test('the edge of a guess moves the guess alone, and not into a stored time', async ({ page }) => {
  await seedAuth(page);
  await open(page, 0);
  const writes = writesOf(page);
  const bravo = await timing('bravo');
  // carol has no time and is drawn from 6, where bravo ends.
  await drag(page, 'carol', 'begin', 5);
  await expect(word(page, 'carol')).toHaveAttribute('data-state', 'guess');
  await page.keyboard.press(',');
  await expect(word(page, 'carol')).toHaveAttribute('data-state', 'guess');
  expect(writes).toEqual([]);

  await drag(page, 'carol', 'begin', 6.5);
  await near('carol', 6.5, 8);
  expect(writes).toHaveLength(1);
  expect(await timing('bravo')).toEqual(bravo);

  // The same by key.
  await button(page, 'Clear time').click();
  await expect.poll(() => timing('carol')).toBeNull();
  await page.keyboard.press('.');
  await expect.poll(async () => (await timing('carol'))?.begin).toBe(6.01);
  expect(writes).toHaveLength(3);
  expect(await timing('bravo')).toEqual(bravo);
  expect((await timing('carol')).prov).not.toBe('inferred');
});

test('a press on a link of the tab leaves the keys to the words', async ({ page }) => {
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=baseline`);
  await page.getByRole('tab', { name: 'Media', exact: true }).click();
  await page.getByRole('tab', { name: 'Align', exact: true }).click();
  await shows(page, 0);
  await page.keyboard.press('ArrowRight');
  await expect(word(page, 'alpha')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('link', { name: 'Next segment' }).click();
  await shows(page, 1);
  await page.keyboard.press('Enter');
  await expect(word(page, 'delta')).toHaveAttribute('aria-selected', 'true');
  await shows(page, 1);
});

test('keys move an edge, in one write for a held key', async ({ page }) => {
  await seedAuth(page);
  await open(page, 0);
  const writes = writesOf(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 10; i += 1) await page.keyboard.down('.');
  expect(writes).toEqual([]);
  await page.keyboard.up('.');
  await near('bravo', 4.1, 6);
  await near('alpha', 2, 4.1);
  expect(writes).toHaveLength(1);
  await page.keyboard.press('Alt+,');
  await expect.poll(async () => (await timing('bravo')).end).toBeCloseTo(5.99, 3);
});

test('a guess is placed by its edge or where it is, and the segment is then checked', async ({
  page,
}) => {
  await seedAuth(page);
  await open(page, 0);
  await expect(word(page, 'carol')).toHaveAttribute('data-state', 'guess');
  await expect(status(page)).toHaveText('1 word has no time');
  // Off, with the reason beside it and tied to it. A press does nothing, and
  // Enter chooses the word in the way, on the button as anywhere else.
  const check = button(page, 'Mark as checked');
  await expect(check).toBeDisabled();
  await expect(check).toHaveAccessibleDescription('1 word has no time');
  await check.click({ force: true });
  await expect(word(page, 'carol')).toHaveAttribute('aria-selected', 'false');
  await check.focus();
  await expect(check).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(word(page, 'carol')).toHaveAttribute('aria-selected', 'true');
  expect(await timing('carol')).toBeNull();
  expect((await timing('bravo')).prov).toBe('inferred');

  await button(page, 'Place here').click();
  await expect(check).toBeEnabled();
  await expect(word(page, 'carol')).toHaveAttribute('data-state', 'firm');
  await near('carol', 6, 8);
  await button(page, 'Clear time').click();
  await expect(check).toBeDisabled();
  await expect.poll(() => timing('carol')).toBeNull();
  await drag(page, 'carol', 'end', 7);
  await near('carol', 6, 7);

  await expect(status(page)).toHaveText('1 time to check');
  await check.click();
  await expect(status(page)).toHaveText('Checked');
  await expect(check).toBeDisabled();
  await expect.poll(async () => (await timing('bravo')).provConfirmed).toBe(true);
});

test('the hint of Mark as checked does not open after the pointer has left the button', async ({
  page,
}) => {
  await seedAuth(page);
  await open(page, 0);
  const check = button(page, 'Mark as checked');
  await expect(check).toBeDisabled();
  // The pointer rests on the button while it is off, then leaves.
  await check.hover({ force: true });
  await page.waitForTimeout(1200);
  await word(page, 'carol').click();
  await button(page, 'Place here').click();
  await expect(check).toBeEnabled();
  await page.waitForTimeout(1200);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  // It still opens for a pointer on the button.
  await check.hover();
  await expect(page.getByRole('tooltip')).toHaveText(/Enter to mark as checked/);
});

test('Enter checks the segment and goes to the next with something to do', async ({ page }) => {
  await seedAuth(page);
  await open(page, 0);
  await page.keyboard.press('Enter');
  await shows(page, 0);
  await expect(word(page, 'carol')).toHaveAttribute('aria-selected', 'true');
  await button(page, 'Place here').click();
  await page.keyboard.press('Enter');
  await shows(page, 1);
  await expect.poll(async () => (await timing('bravo')).provConfirmed).toBe(true);
});

test('an out-of-date time is kept, and made current where it fits', async ({ page }) => {
  await seedAuth(page);
  await open(page, 1);
  await expect(word(page, 'delta')).toHaveAttribute('data-state', 'outOfDate');
  await expect(status(page)).toHaveText('1 time is out of date');
  await word(page, 'delta').click();
  await expect(page.locator('[data-align-line]')).toContainText('“dalta”');
  await button(page, 'Still right').click();
  await expect(word(page, 'delta')).toHaveAttribute('data-state', 'firm');
  await expect.poll(async () => (await timing('delta')).of).toBe('delta');
  await near('delta', 10, 12);

  // One that would overlap the next word is refused, with the reason.
  await page.getByRole('link', { name: 'Next segment' }).click();
  await shows(page, 2);
  await word(page, 'fox').click();
  await expect(page.locator('[data-align-line]')).toContainText('The time overlaps another word.');
  await expect(button(page, 'Still right')).toBeDisabled();
  await expect(button(page, 'Still right')).toHaveAccessibleDescription(
    /The time overlaps another word\./,
  );
  await button(page, 'Place here').click();
  await near('fox', 15, 16.5);
  expect((await timing('fox')).of).toBe('fox');
});

test('in a narrow window the reason is cut off before the word', async ({ page }) => {
  await seedAuth(page);
  await page.addInitScript(() => localStorage.setItem('plaid.language', 'fr'));
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto(address(2));
  await word(page, 'fox').click();
  const line = page.locator('[data-align-line]');
  await expect(line.getByRole('button')).toHaveCount(3);
  const cut = (el) => el.evaluate((e) => e.scrollWidth > e.clientWidth);
  expect(await cut(line.getByText('Périmé', { exact: false }))).toBe(true);
  expect(await cut(line.getByText('fox', { exact: true }))).toBe(false);
  // And what is to its right stays on screen.
  const check = await page.locator('[data-align-check]').boundingBox();
  expect(check.x + check.width).toBeLessThanOrEqual(1000);
});

test('a reader sees and plays, and changes nothing', async ({ page }) => {
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(projectId, READER.email);
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  await seedAuth(page, { token, userId: READER.email, isAdmin: false });
  await keepSound(page);
  await open(page, 0);
  await expect(button(page, 'Mark as checked')).toHaveCount(0);
  await word(page, 'alpha').click();
  await page.waitForTimeout(2500);
  const times = await heard(page, PITCH);
  expect(Math.abs(times.start - 2)).toBeLessThan(0.1);
  await expect(button(page, 'Clear time')).toHaveCount(0);
  await page.keyboard.press('.');
  await page.keyboard.press('Enter');
  await shows(page, 0);
  expect((await timing('alpha')).begin).toBe(2);
});

test('a sentence in Analyze opens in Align', async ({ page }) => {
  await seedAuth(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  const sentence = page.locator('.igt-sentence').first();
  await sentence.hover();
  await sentence.getByRole('link', { name: 'Open in Align' }).click();
  await shows(page, 0);
});

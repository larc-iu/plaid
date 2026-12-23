import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, signInAdmin, CORE } from './fixtures.js';
import { mediaProject, openMedia, storedSegments } from './mediaFixture.js';

// Speech detection's proposals for someone with read access only: a row for
// each block on the timeline, dashed, with a play button and nothing else, in
// a document of a few and in one of 5,000. Nothing is sent to be written.

const READER = { email: 'media-reader@x.com', password: 'media-pass-1' };
const N = 5000;
let few;
let many;
let auth;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  few = await mediaProject({
    name: 'reader proposals',
    body: 'nasu kana',
    segments: [{ text: 'nasu', b: 4, e: 6, speaker: 'Ana' }],
    seconds: 12,
    proposals: [
      { b: 1, e: 3, speaker: 'Bo' },
      { b: 8, e: 10 },
    ],
  });
  many = await mediaProject({
    name: 'reader many proposals',
    seconds: 1000,
    proposals: Array.from({ length: N }, (_, i) => ({
      b: +(i * 0.2).toFixed(3),
      e: +(i * 0.2 + 0.15).toFixed(3),
    })),
  });
  const exists = await few.client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  for (const { client, projectId } of [few, many]) {
    await client.projects.addReader(projectId, READER.email);
  }
  const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
  auth = { token, userId: READER.email, isAdmin: false };
});
test.afterAll(async () => {
  for (const it of [few, many]) if (it) await it.client.projects.delete(it.projectId);
});

const rows = (page) => page.locator('[data-vad-proposal-row]');
// What the page asks the server to change in the document. A media link is
// asked for by POST, to play the recording, and changes nothing.
const writesOf = (page) => {
  const writes = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'GET' || path.endsWith('/media/link')) return;
    if (/\/(documents|tokens|texts|spans|batch)\b/.test(path))
      writes.push(`${r.method()} ${r.url()}`);
  });
  return writes;
};

test('a reader sees a row for each proposal, and can only play it', async ({ page }) => {
  const { client, projectId, documentId } = few;
  const before = [
    await storedSegments(client, documentId),
    (await client.documents.get(documentId)).metadata,
  ];
  await seedAuth(page, auth);
  const writes = writesOf(page);
  await openMedia(page, projectId, documentId);
  await expect(page.locator('[data-vad-proposal]')).toHaveCount(2);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('[data-segment-id]')).toHaveCount(3);
  await expect(rows(page).first()).toHaveText(/0:01\.000\s*0:03\.000\s*Bo\s*Proposed segment/);
  await expect(rows(page).locator('input, textarea')).toHaveCount(0);
  await expect(rows(page).first().getByRole('button')).toHaveCount(1);
  if (process.env.NOTES_SHOTS)
    await page.screenshot({ path: `${process.env.NOTES_SHOTS}/C1-reader-proposals.png` });

  // A press on its block marks its row, and the keys that write do nothing.
  const track = await page.locator('[data-timeline="track"]').boundingBox();
  await page.mouse.click(track.x + (9 / 12) * track.width, track.y + track.height / 2);
  await expect(rows(page).last()).toHaveAttribute('data-selected', '');
  for (const key of ['Alt+Delete', 's', 'm', 'Shift+M', 'Alt+Enter', 'Alt+m', 'Enter'])
    await page.keyboard.press(key);
  await expect(rows(page)).toHaveCount(2);
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator('[data-segment-id]').nth(1)).toHaveAttribute('data-selected', '');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(rows(page).first()).toHaveAttribute('data-selected', '');

  await page.waitForTimeout(1500);
  expect(writes).toEqual([]);
  expect([
    await storedSegments(client, documentId),
    (await client.documents.get(documentId)).metadata,
  ]).toEqual(before);
});

test('5,000 proposals open at once for a reader, and scroll to the end', async ({ page }) => {
  await seedAuth(page, auth);
  const writes = writesOf(page);
  const started = Date.now();
  await openMedia(page, many.projectId, many.documentId);
  await expect(rows(page).first()).toBeVisible({ timeout: 30000 });
  const took = Date.now() - started;
  test.info().annotations.push({ type: 'opened in', description: `${took} ms` });
  console.log(`5,000 proposals opened in ${took} ms`);
  expect(took).toBeLessThan(15000);
  expect(await rows(page).count()).toBeLessThan(200);
  const list = rows(page).first().locator('xpath=..');
  await expect
    .poll(async () => {
      await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      return rows(page).last().getAttribute('data-row-time');
    })
    .toBe(String(+((N - 1) * 0.2).toFixed(3)));
  await expect(rows(page).last()).toBeInViewport();
  expect(await rows(page).count()).toBeLessThan(200);
  expect(writes).toEqual([]);
});

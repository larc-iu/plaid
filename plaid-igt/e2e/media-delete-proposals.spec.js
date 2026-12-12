import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// Delete segments takes the speech-detection proposals too, which to a person
// are rows of the same list: Proposed segments discards them all, as Discard
// in the detection dialog does, and All segments takes them with the
// segments, so the transcript is left empty. Gone after a reload as well.
// Each test on a throwaway project: two segments and three proposals.

let client;

test.beforeAll(() => {
  client = new PlaidClient(CORE, readToken().token);
});

async function seed() {
  const { projectId, documentId } = await createScratchProject({
    name: `media delete proposals ${Date.now()}`,
    docName: 'delete proposals',
    body: 'aa bb',
  });
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(20)], 'proposals.wav', { type: 'audio/wav' }),
  );
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const align = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  await client.tokens.bulkCreate([
    {
      tokenLayerId: align.id,
      text: tl.text.id,
      begin: 0,
      end: 2,
      metadata: { timeBegin: 1, timeEnd: 3 },
    },
    {
      tokenLayerId: align.id,
      text: tl.text.id,
      begin: 3,
      end: 5,
      metadata: { timeBegin: 4, timeEnd: 6 },
    },
  ]);
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: [8, 9, 11, 12, 14, 15],
      dismissed: [],
    },
  });
  return { projectId, documentId };
}

const open = async (page, { projectId, documentId }) => {
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByLabel('Proposed segment at 0:08.000, text')).toBeVisible({
    timeout: 20000,
  });
};
const proposalRows = (page) => page.getByLabel(/^Proposed segment at .*, text$/);
const proposalBoxes = (page) => page.locator('[data-vad-proposal]');

test('Proposed segments under Delete segments discards every proposal, and only them', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const ids = await seed();
  try {
    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, ids);
    await expect(proposalRows(page)).toHaveCount(3);
    await expect(proposalBoxes(page)).toHaveCount(3);

    await page.getByRole('button', { name: 'Delete segments' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await dialog.getByLabel('Proposed segments').check();
    await expect(dialog).toContainText('3 proposed segments.');
    await dialog.getByRole('button', { name: 'Delete 3 proposed segments' }).click();

    await expect(proposalRows(page)).toHaveCount(0);
    await expect(proposalBoxes(page)).toHaveCount(0);
    await expect(page.getByLabel('Segment 2 text')).toHaveValue('bb');
    // Kept that way with the document.
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.getByLabel('Segment 2 text')).toHaveValue('bb', { timeout: 20000 });
    await page.waitForTimeout(1000);
    await expect(proposalRows(page)).toHaveCount(0);
    await expect(proposalBoxes(page)).toHaveCount(0);
  } finally {
    await client.projects
      .delete(ids.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('All segments takes the segments and the proposals in one press', async ({ page }) => {
  test.setTimeout(60_000);
  const ids = await seed();
  try {
    await seedAuth(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, ids);

    await page.getByRole('button', { name: 'Delete segments' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await dialog.getByLabel('All segments').check();
    await expect(dialog).toContainText('2 segments and 3 proposed segments.');
    await dialog.getByRole('button', { name: 'Delete 2 segments and 3 proposed segments' }).click();

    await expect(page.getByLabel(/^Segment \d+ text$/)).toHaveCount(0, { timeout: 10000 });
    await expect(proposalRows(page)).toHaveCount(0);
    await expect(proposalBoxes(page)).toHaveCount(0);
    await expect(page.locator('[data-segment-block]')).toHaveCount(0);
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.locator('[data-timeline="track"]')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1500);
    await expect(page.getByLabel(/^Segment \d+ text$/)).toHaveCount(0);
    await expect(proposalRows(page)).toHaveCount(0);
    await expect(proposalBoxes(page)).toHaveCount(0);
    // With nothing left, the button is off.
    await expect(page.getByRole('button', { name: 'Delete segments' })).toBeDisabled();
  } finally {
    await client.projects
      .delete(ids.projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

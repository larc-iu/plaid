import PlaidClient, { ROLES, stampInferred, PROVENANCE_KEYS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';

// A transcriber service's segments on the Media tab, reviewed by a verifier
// (the owner's ruling of 2026-12-07). A segment's text is its value: a
// rewrite of it makes the segment the person's, with no provenance left. A
// new speaker changes no value and confirms the segment. Either way the
// machine mark on the row's words goes. A throwaway project, deleted afterwards.

const BODY = 'uno dos tres';

let admin;
let projectId;
let documentId;

const segmentsLayer = async () => {
  const raw = await admin.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  return tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
};
// The segment at index `i` in text order, as the server has it.
const segment = async (i) =>
  (await segmentsLayer()).tokens.slice().sort((a, b) => a.begin - b.begin)[i];
const provKeys = (metadata) =>
  Object.keys(metadata || {}).filter((k) => PROVENANCE_KEYS.includes(k));

test.beforeAll(async () => {
  admin = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `transcript provenance ${Date.now()}`,
    docName: 'transcribed',
    body: BODY,
  }));
  const raw = await admin.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const words = tl.tokenLayers.find((l) => roleOf(l) === ROLES.WORD).tokens;
  const alignment = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  for (const [i, w] of words.entries()) {
    await admin.tokens.create(alignment.id, tl.text.id, w.begin, w.end, undefined, {
      timeBegin: i,
      timeEnd: i + 1,
      ...stampInferred('service:test-asr'),
    });
  }
  await admin.documents.uploadMedia(
    documentId,
    new File([wavBytes(6)], 'transcript-provenance.wav', { type: 'audio/wav' }),
  );
});

test.afterAll(async () => {
  if (projectId) await admin.projects.delete(projectId).catch(() => {});
});

async function openMedia(page) {
  await seedAuth(page);
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.getByLabel('Segment 3 text')).toBeVisible({ timeout: 15000 });
}

test("rewriting a machine segment's text makes it the person's, a new speaker confirms one", async ({
  page,
}) => {
  await openMedia(page);
  await expect(page.getByLabel('Segment 3 text')).toHaveClass(/plaid-prov--machine/);
  await expect(page.getByLabel('Segment 2 text')).toHaveClass(/plaid-prov--machine/);

  // Row 3: "tres" becomes "tres!".
  const text = page.getByLabel('Segment 3 text');
  await text.click();
  await text.press('End');
  await text.pressSequentially('!');
  await text.press('Enter');
  await expect
    .poll(async () => (await segment(2)).metadata, { timeout: 10000 })
    .toEqual({ timeBegin: 2, timeEnd: 3 });
  expect(provKeys((await segment(2)).metadata)).toEqual([]);
  await expect(page.getByLabel('Segment 3 text')).not.toHaveClass(/plaid-prov--machine/);

  // Row 2: a speaker and no new text.
  const speaker = page.getByLabel('Segment 2 speaker');
  await speaker.click();
  await speaker.fill('Ana');
  await speaker.press('Enter');
  await expect
    .poll(async () => (await segment(1)).metadata?.provConfirmed, { timeout: 10000 })
    .toBe(true);
  expect((await segment(1)).metadata).toMatchObject({
    prov: 'inferred',
    provSource: 'service:test-asr',
    speaker: 'Ana',
  });
  await expect(page.getByLabel('Segment 2 text')).not.toHaveClass(/plaid-prov--machine/);

  // Persisted: a reload shows neither mark.
  await page.goto('about:blank');
  await openMedia(page);
  await expect(page.getByLabel('Segment 3 text')).not.toHaveClass(/plaid-prov--machine/);
  await expect(page.getByLabel('Segment 2 text')).not.toHaveClass(/plaid-prov--machine/);
  await expect(page.getByLabel('Segment 1 text')).toHaveClass(/plaid-prov--machine/);
});

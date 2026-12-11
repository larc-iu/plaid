import fs from 'node:fs';
import path from 'node:path';
import PlaidClient, { ROLES } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { createScratchProject } from './fixtureProject.js';
import { deleteAssistantProject, skipUnlessAgent, startIgtAssistant } from './assistantService.js';

// A plan refused at approval because the document changed after it was made
// (the owner, 2026-12-11, on the production server): one operation of 226
// field values over sentence 1, an edit to that sentence while the plan
// waits, then Approve. The real IGT assistant on a scripted model. Nothing of
// the plan is written, the card says why where its buttons were, the service
// asks the assistant for a new plan once by itself, the question it asked is
// shown with what the model was given, and the new plan waits for approval
// like any other.
//
// PLANSTALE_SHOTS names a folder for screenshots at each moment, and
// PLANSTALE_WAIT_MS a wait between the plan and the approval (the owner's
// was 17 minutes). Neither is needed for the test.

const DOC = 'Sample IGT Document';
const WORDS = 226;
const BODY = Array.from({ length: WORDS }, (_, i) => `w${i + 1}`).join(' ') + '.';
const REFS = Array.from({ length: WORDS }, (_, i) => `s1.w${i + 1}`);
const FIELD = 'Part of Speech';

// A value of its own on each word, so the card lists 226 rows, as the
// owner's did, and is longer than the panel.
const valueOf = (prefix, i) => `${prefix}${i + 1}`;
const plan = (prefix, said, from = 0) => [
  { calls: [{ name: 'read_document', arguments: { document: DOC, sentences: [1] } }] },
  {
    calls: REFS.slice(from).map((ref, k) => ({
      name: 'set_field',
      arguments: { document: DOC, refs: [ref], field: FIELD, value: valueOf(prefix, from + k) },
    })),
  },
  { content: said },
];

// The first turn's three model calls, then the new plan's. As the note asks,
// the new plan keeps what was edited since (word 1) and plans the rest.
const SCRIPT = [
  ...plan('N', `Planned ${FIELD} on all ${WORDS} words.`),
  ...plan('A', `Planned ${FIELD} again on the other ${WORDS - 1} words.`, 1),
];

let client;
let userId;
let projectId;
let documentId;

const shots = process.env.PLANSTALE_SHOTS || null;
const shot = async (page, name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

// The word layer's field, and the span it holds on word n, if any.
const fieldLayer = async () => {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const words = tl.tokenLayers.find((l) => roleOf(l) === ROLES.WORD);
  const layer = words.spanLayers.find((s) => s.name === FIELD);
  const tokens = [...words.tokens].sort((a, b) => a.begin - b.begin);
  return { layer, tokens };
};
const values = async () => {
  const { layer, tokens } = await fieldLayer();
  const at = new Map((layer.spans || []).map((s) => [s.tokens[0], s.value]));
  return tokens.map((tk) => at.get(tk.id) ?? null);
};

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId, documentId } = await createScratchProject({
    name: `assistant stale ${Date.now()}`,
    docName: DOC,
    body: BODY,
  }));
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

test.beforeEach(async ({ page }) => {
  await seedAuth(page);
});

test('a plan whose sentence changed before approval is not applied, and a new plan is asked for once', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(300_000 + Number(process.env.PLANSTALE_WAIT_MS || 0));
  const serviceId = 'igt:assist:e2e-stale';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: SCRIPT,
  });
  try {
    await expect
      .poll(
        async () =>
          (await client.messages.discoverServices(projectId)).some(
            (s) => s.serviceId === serviceId && s.online,
          ),
        { timeout: 90_000, message: () => `the assistant never came online:\n${service.log()}` },
      )
      .toBe(true);
    await page.goto(`/#/projects/${projectId}?tab=assistant`);
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toBeEditable({ timeout: 30_000 });
    await box.fill(`Set ${FIELD} to N on every word.`);
    await box.press('Enter');
    const approve = page.getByRole('button', { name: 'Approve as unverified', exact: true });
    await expect(approve).toBeVisible({ timeout: 60_000 });
    await shot(page, '1-plan');

    if (process.env.PLANSTALE_WAIT_MS)
      await page.waitForTimeout(Number(process.env.PLANSTALE_WAIT_MS));
    // Someone edits sentence 1 while the plan waits: a value on its first
    // word, which the plan also sets.
    const { layer, tokens } = await fieldLayer();
    await client.spans.create(layer.id, [tokens[0].id], 'V');

    await approve.scrollIntoViewIfNeeded();
    await approve.click();
    await page.waitForTimeout(400);
    await shot(page, '2-just-after-approve');
    await page.waitForTimeout(2500);
    await shot(page, '3-after-3s');

    // Said at the plan, where Approve was, and not faded.
    const said = page.getByTestId('stale-reason').first();
    await expect(said).toContainText(
      'Not applied. Sentence 1 of document "Sample IGT Document" has changed since the plan was made.',
      { timeout: 30_000 },
    );
    // Nothing of the plan was written: the one value is the edit's.
    const now = await values();
    expect(now[0]).toBe('V');
    expect(now.slice(1).every((v) => v === null)).toBe(true);

    // The new plan, asked for by the service, waits for approval.
    await expect(
      page.getByText('Planned Part of Speech again on the other 225 words.'),
    ).toBeVisible({
      timeout: 60_000,
    });
    await shot(page, '4-new-plan');
    await expect(said).toContainText('The assistant was asked for a new plan.');
    const asked = page.getByTestId('auto-question');
    await expect(asked).toContainText('New plan requested');
    await asked.locator('summary').click();
    await expect(asked).toContainText('(note) The plan was not applied: Sentence 1 of document');
    await shot(page, '5-question-open');
    // What the model was given on that turn: the note, last.
    const turns = service.asked();
    const replanCall = turns.find((b) =>
      String(b.messages.at(-1)?.content || '').includes('This message is from Plaid'),
    );
    expect(replanCall, 'the model was asked for a new plan').toBeTruthy();
    // Applied by nothing but the reader: the new card offers both buttons.
    await expect(approve).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Approve as verified', exact: true }),
    ).toBeVisible();
    expect((await values()).slice(1).every((v) => v === null)).toBe(true);

    // Approved, the new plan applies, and the edit made meanwhile stands.
    await approve.click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => (await values()).every((v, i) => v === (i === 0 ? 'V' : valueOf('A', i))))
      .toBe(true);
    await shot(page, '6-new-plan-applied');
    // Once: the model was asked three times for each plan, and no more.
    expect(service.asked().length).toBe(6);
  } finally {
    await test.info().attach('assistant service log', {
      body: service.log(),
      contentType: 'text/plain',
    });
    await service.stop();
    await expect
      .poll(
        () =>
          client.messages.discardService(projectId, serviceId).then(
            () => true,
            () => false,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
  }
});

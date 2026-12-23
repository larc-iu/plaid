import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createNotesCorpus } from './notesCorpus.js';
import { deleteAssistantProject, skipUnlessAgent, startIgtAssistant } from './assistantService.js';

// The assistant adds to a grammar note: the real IGT assistant on a scripted
// model, asked for a claim. An evidence search with no counterexample search is
// refused, the pair is a plan, and once approved the open note shows it as
// machine-made until the person checks it. The counts are read off
// notesCorpus.js.

const READER = { email: 'assistant-notes-reader@x.com', password: 'notes-pass-1' };
const TITLE = 'Prefixes';
const CLAIM = 'The negative prefix is always word-initial.';
const EVIDENCE = 'w{ ^ m[gloss="NEG"] }';
const COUNTER = 'w{ m[] m[gloss="NEG"] }';
const add = (row) => ({
  content: '',
  calls: [
    {
      name: 'grammar_note',
      arguments: { action: 'add_claim', note: TITLE, text: CLAIM, evidence: [row] },
    },
  ],
});
const SCRIPT = [
  add({ pattern: EVIDENCE }),
  add({ pattern: EVIDENCE, counterexample: COUNTER, label: 'First in the word' }),
  { content: 'Three words support the claim and none speaks against it.' },
];

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createNotesCorpus(client, `Assistant notes ${Date.now()}`);
  const exists = await client.users.get(READER.email).then(
    () => true,
    () => false,
  );
  if (!exists) await (await signInAdmin(CORE)).users.create(READER.email, READER.password, false);
  await client.projects.addReader(corpus.projectId, READER.email);
});
test.afterAll(async () => {
  await deleteAssistantProject(client, readToken().userId, corpus?.projectId);
});

const start = (script = SCRIPT) =>
  startIgtAssistant({
    token: readToken().token,
    projectId: corpus.projectId,
    serviceId: 'igt:assist:e2e-notes',
    script,
  });
const newNote = async (page, claim) => {
  await page.goto(`/#/projects/${corpus.projectId}?tab=notes`);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByLabel('Title').fill(TITLE);
  await page.getByRole('button', { name: 'Add claim' }).click();
  await page.getByLabel('Claim', { exact: true }).fill(claim);
};
const askFor = async (page) => {
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toBeEditable({ timeout: 60_000 });
  await message.fill('Add a claim to my note Prefixes that the negative prefix comes first.');
  await message.press('Enter');
  await expect(page.getByText('Three words support')).toBeVisible({ timeout: 60_000 });
};

test('a claim the assistant adds is machine-made in the note until it is checked', async ({
  page,
}) => {
  skipUnlessAgent(test);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await seedAuth(page);
  const service = await start();
  try {
    await newNote(page, 'My own claim.');
    await page.getByRole('button', { name: 'Open the assistant' }).click();
    await askFor(page);

    // The first try was refused, and says why where its step opens.
    const steps = page.getByRole('button', { name: '2 steps' });
    const refused = page.getByRole('button', { name: /Could not plan a claim/ });
    // The steps fold away once the answer is there.
    await expect(async () => {
      if ((await steps.getAttribute('aria-expanded')) !== 'true') await steps.click();
      await refused.first().click({ timeout: 1000 });
    }).toPass();
    await expect(page.getByText(/has no counterexample search/).last()).toBeVisible();
    await expect(refused).toHaveCount(1);

    // The plan: one row with the claim, and both patterns with their counts.
    const change = page.getByTestId('note-change');
    await expect(change).toHaveCount(1);
    await expect(change).toContainText(CLAIM);
    await expect(change.locator('code')).toHaveText([EVIDENCE, COUNTER]);
    await expect(change).toContainText('3 hits in 3 sentences in 2 documents');
    await expect(change).toContainText('0 hits in 0 sentences in 0 documents');
    await expect(change.getByRole('link', { name: 'Open in Search' })).toHaveCount(2);
    await expect(page.getByRole('link', { name: `Grammar note: ${TITLE}` })).toHaveAttribute(
      'href',
      /tab=notes&note=/,
    );

    // Nothing is in the note before the approval. It then shows without a
    // reload, beside what the person typed.
    const claims = page.locator('[data-claim]');
    await expect(claims).toHaveCount(1);
    await expect(page.getByText('Record as human-made')).toHaveCount(0);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(claims).toHaveCount(2);
    await expect(claims.nth(0).getByLabel('Claim', { exact: true })).toHaveValue('My own claim.');
    await expect(claims.nth(0).locator('[data-machine-made]')).toHaveCount(0);
    const added = claims.nth(1);
    await expect(added.getByLabel('Claim', { exact: true })).toHaveValue(CLAIM);
    await expect(added.locator('[data-search="q1"]')).toContainText('Evidence');
    await expect(added.locator('[data-search="q1"] [data-count]')).toHaveText('3 words');
    await expect(added.locator('[data-search="q2"]')).toContainText('Counterexample');
    await expect(added.locator('[data-search="q2"] [data-count]')).toHaveText('0 words');
    await expect(added.locator('[data-machine-made]')).toHaveCount(3);
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();

    // Checking the claim accepts every part of it, and the store has it so.
    await added.getByRole('button', { name: 'Mark as checked' }).click();
    await expect(added.locator('[data-checked]')).toBeVisible();
    await expect(added.locator('[data-machine-made]')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
      )
      .toBe(true);
    await page.reload();
    await expect(added.locator('[data-checked]')).toBeVisible();
    await expect(added.locator('[data-machine-made]')).toHaveCount(0);
  } finally {
    await service.stop();
  }
});

test('a refused write adds nothing, and what is added to a checked claim is not checked', async ({
  page,
}) => {
  skipUnlessAgent(test);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await seedAuth(page);
  const to = { note: TITLE, claim: 1 };
  const row = { action: 'write_argument', ...to, text: 'It stands first.' };
  const example = {
    action: 'pin_example',
    ...to,
    document: corpus.documents[0].name,
    sentence: 's1',
    role: 'evidence',
  };
  const service = await start([
    { content: '', calls: [row, example].map((a) => ({ name: 'grammar_note', arguments: a })) },
    { content: 'Three words support the claim.' },
  ]);
  try {
    // The one note of that title, whatever a test before left.
    const kept = `igt:grammar-note:${corpus.projectId}:`;
    for (const { key } of await client.userData.list(readToken().userId, { prefix: kept })) {
      await client.userData.delete(readToken().userId, key);
    }
    await newNote(page, 'Mine.');
    const claim = page.locator('[data-claim]');
    await claim.getByRole('button', { name: 'Mark as checked' }).click();
    await expect(claim.locator('[data-checked]')).toBeVisible();
    // The editor of the argument is open while the plan writes it.
    await claim.getByRole('button', { name: 'Add argument' }).click();
    const editor = claim.locator('.guideline-editor__doc');
    await expect(editor).toBeVisible();
    await page.getByRole('button', { name: 'Open the assistant' }).click();
    // The panel opens on the conversation of the test before.
    await page.getByRole('button', { name: 'New conversation' }).click();
    await askFor(page);

    // Refused, nothing of it stays in the note, and the plan is still there.
    let answer = (route) => route.fulfill({ status: 413, json: { error: 'too large' } });
    await page.route(/\/data\/igt(:|%3A)grammar-note/i, (route) =>
      route.request().method() === 'PUT' ? answer(route) : route.continue(),
    );
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    await approve.click();
    await expect(page.getByText('This note is too large to save.').first()).toBeVisible();
    await expect(approve).toBeEnabled();
    await expect(editor).toHaveText('');
    await expect(claim.locator('[data-machine-made]')).toHaveCount(0);
    await expect(claim.locator('[data-checked]')).toBeVisible();

    // Approved again on a slow line, with the title typed meanwhile.
    let went = () => {};
    const sent = new Promise((resolve) => (went = resolve));
    let go = () => {};
    const held = new Promise((resolve) => (go = resolve));
    answer = async (route) => {
      went();
      await held;
      await route.continue();
    };
    await approve.click();
    await sent;
    await page.getByLabel('Title').fill('Prefixes, typed');
    go();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(editor).toHaveText('It stands first.');
    await expect(claim.locator('[data-machine-made]')).toHaveCount(2);

    // The claim is no longer checked, and says why.
    const changed = claim.locator('[data-changed]');
    await expect(changed).toContainText('Machine-made argument added');
    await expect(changed).toContainText('Machine-made example added');
    await expect(claim.getByRole('button', { name: 'Mark as checked' })).toBeVisible();

    // Typing in the argument loses no key and makes it the person's.
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Always, in every text.');
    await expect(editor).toHaveText('It stands first. Always, in every text.');
    await expect(changed).not.toContainText('argument');
    await claim.getByRole('button', { name: 'Accept' }).click();
    await expect(claim.locator('[data-checked]')).toBeVisible();

    const stored = async () => {
      const [entry] = await client.userData.list(readToken().userId, {
        prefix: kept,
        includeValues: true,
      });
      const [c] = entry.value.claims;
      return [
        entry.value.title,
        c.argument,
        c.argumentProv,
        c.examples.map((e) => e.provConfirmed),
      ];
    };
    await expect
      .poll(stored)
      .toEqual(['Prefixes, typed', 'It stands first. Always, in every text.', undefined, [true]]);
  } finally {
    await service.stop();
  }
});

test('a reader approves an addition to a note of their own', async ({ browser }) => {
  skipUnlessAgent(test);
  const service = await start();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const { token } = await PlaidClient.login(CORE, READER.email, READER.password);
    await seedAuth(page, { token, userId: READER.email, isAdmin: false });
    await newNote(page, 'Mine.');
    await page.goto(`/#/projects/${corpus.projectId}?tab=assistant`);
    await askFor(page);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: `Grammar note: ${TITLE}` }).click();
    const added = page.locator('[data-claim]').nth(1);
    await expect(added.getByLabel('Claim', { exact: true })).toHaveValue(CLAIM);
    await expect(added.locator('[data-machine-made]')).toHaveCount(3);
  } finally {
    await context.close();
    await service.stop();
  }
});

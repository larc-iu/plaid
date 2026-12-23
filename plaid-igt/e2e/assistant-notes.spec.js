import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, signInAdmin, CORE } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createNotesCorpus } from './notesCorpus.js';
import { deleteAssistantProject, skipUnlessAgent, startIgtAssistant } from './assistantService.js';

// The assistant writes in a grammar note: the real IGT assistant on a scripted
// model, asked for a claim. A call with a pattern that does not hold is refused
// and says why, the next is a plan, and once approved the open note shows it as
// machine-made until the person checks it. Then it makes a whole note in one
// call, changes what is there and removes parts. The counts are read off
// notesCorpus.js.

const READER = { email: 'assistant-notes-reader@x.com', password: 'notes-pass-1' };
const TITLE = 'Prefixes';
const CLAIM = 'The negative prefix is always word-initial.';
const EVIDENCE = 'w{ ^ m[gloss="NEG"] }';
const COUNTER = 'w{ m[] m[gloss="NEG"] }';
const PAST = 'w{ m[gloss="PST"] }';
const add = (...searches) => ({
  content: '',
  calls: [
    {
      name: 'grammar_note',
      arguments: { action: 'add_claims', note: TITLE, claims: [{ text: CLAIM, searches }] },
    },
  ],
});
const SCRIPT = [
  add({ pattern: 's{ w[] !m[gloss="NEG"] }' }),
  add({ pattern: EVIDENCE, label: 'First in the word' }, { pattern: COUNTER, expect_none: true }),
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
    await expect(
      page.getByText(/Parts of a sentence are separated by commas/).last(),
    ).toBeVisible();
    await expect(refused).toHaveCount(1);

    // The plan: one row with the claim, and both patterns with their counts.
    const change = page.getByTestId('note-change');
    await expect(change).toHaveCount(1);
    await expect(change).toContainText(CLAIM);
    await expect(change.locator('code')).toHaveText([EVIDENCE, COUNTER]);
    await expect(change).toContainText('3 hits in 3 sentences in 2 documents');
    await expect(change).toContainText('No hits, as expected');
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
    await expect(added.locator('[data-search="q1"]')).toContainText('First in the word');
    await expect(added.locator('[data-search="q1"] [data-count]')).toHaveText('3 words');
    await expect(added.locator('[data-search="q2"] [data-count]')).toHaveText(
      'No hits, as expected',
    );
    await expect(added.locator('[data-unexpected]')).toHaveCount(0);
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

test('an empty note asks the assistant with a request that is not sent', async ({ page }) => {
  skipUnlessAgent(test);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await seedAuth(page);
  const service = await start();
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes`);
    await page.getByRole('button', { name: 'New note' }).first().click();
    await page.getByLabel('Title').fill('Word order');
    const ask = page.getByRole('button', { name: 'Ask assistant' });
    await ask.click();
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toHaveValue(
      'Add claims with searches and examples to my grammar note “Word order”.',
    );
    await expect(box).toBeFocused();
    if (process.env.NOTES_SHOTS)
      await page.screenshot({ path: `${process.env.NOTES_SHOTS}/2-ask-assistant.png` });
    await page.getByRole('button', { name: 'Note actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete note' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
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
    // Going to the title left the argument, which is opened again.
    await claim.getByRole('button', { name: 'Add argument' }).click();
    go();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(editor).toHaveText('It stands first.');
    await expect(claim.locator('[data-machine-made]')).toHaveCount(2);

    // The claim is no longer checked, and says why.
    const changed = claim.locator('[data-changed]');
    await expect(changed).toContainText('Machine-made argument');
    await expect(changed).toContainText('Machine-made example');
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

test('a reader has a note of their own added to, read and changed', async ({ browser }) => {
  skipUnlessAgent(test);
  // Their own token is what the service reads and plans with.
  const other = 'The negative prefix is never inside a word.';
  const note = (action, more) => ({
    content: '',
    calls: [{ name: 'grammar_note', arguments: { action, note: TITLE, ...more } }],
  });
  const service = await start([
    ...SCRIPT,
    note('read'),
    note('change_claim', { claim: 2, text: other }),
    { content: 'Another text is planned.' },
  ]);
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

    await page.goto(`/#/projects/${corpus.projectId}?tab=assistant`);
    // Typed once the conversation is on screen, which clears the box.
    await expect(page.getByText('Three words support')).toBeVisible();
    const message = page.getByRole('textbox', { name: 'Message' });
    await expect(message).toBeEditable({ timeout: 60_000 });
    await message.fill('Reword the claim you added.');
    await message.press('Enter');
    await expect(page.getByText('Another text is planned.')).toBeVisible({ timeout: 60_000 });
    // What reading the note gave the model: its claims, with their live counts.
    const read = service
      .asked()
      .at(-1)
      .messages.filter((m) => m.role === 'tool')
      .at(-2).content;
    for (const said of [
      'Claim 1: Mine.',
      CLAIM,
      '  q1 ',
      'q2, expects no hits',
      '3 hits (words) in 3 sentences',
    ]) {
      expect(read).toContain(said);
    }
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Applied', { exact: true })).toHaveCount(2);
    await page
      .getByRole('link', { name: `Grammar note: ${TITLE}` })
      .last()
      .click();
    await expect(added.getByLabel('Claim', { exact: true })).toHaveValue(other);
  } finally {
    await context.close();
    await service.stop();
  }
});

// ---- a new note, and changes to what is there ------------------------------

const NOTE = 'Negation';
const STORED = {
  title: NOTE,
  nextHandle: 3,
  claims: [
    {
      id: '01900000-0000-7000-8000-0000000000c1',
      claim: 'The negative prefix comes first.',
      searches: [
        {
          id: 's1',
          handle: 'q1',
          label: 'Negated',
          pattern: 'w{ m[gloss="NEG"] }',
        },
        { id: 's2', handle: 'q2', expectNone: true, pattern: COUNTER },
      ],
      examples: [],
      argument: 'It is found in {q1} words.',
    },
  ],
  loose: { searches: [], examples: [] },
  files: [],
};
const keyOf = (id) => `igt:grammar-note:${corpus.projectId}:${id}`;
const NOTE_ID = '01900000-0000-7000-8000-0000000000a1';
const me = () => readToken().userId;

// The project's one note, whatever a test before left, checked if asked.
const storeNote = async (checked) => {
  const prefix = keyOf('');
  for (const { key } of await client.userData.list(me(), { prefix })) {
    await client.userData.delete(me(), key);
  }
  if (checked === undefined) return;
  const [claim] = STORED.claims;
  const { claim: text, searches } = claim;
  const snapshot = {
    claim: text,
    searches: searches.map(({ label: _label, ...kept }) => kept),
  };
  const value = {
    ...STORED,
    claims: [
      {
        ...claim,
        ...(checked ? { checked: { by: me(), at: new Date().toISOString(), snapshot } } : {}),
      },
    ],
  };
  await client.userData.put(me(), keyOf(NOTE_ID), value);
};
const call = (...rows) => ({
  content: '',
  calls: rows.map((row) => ({ name: 'grammar_note', arguments: row })),
});
const to = { note: NOTE, claim: 1 };
const READ = call({ action: 'read', note: NOTE });
// The first sentence is "karu me-tol-a".
const citeOf = (ref) => `<cite doc="${corpus.documents[0].name}" ref="${ref}"/>`;
const MORPHEME = 'me ‘NEG’';
const WORD = 'metola ‘NEG-come-PST’';
const ask = async (page, answer) => {
  await page.getByRole('button', { name: 'Open the assistant' }).click();
  await page.getByRole('button', { name: 'New conversation' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toBeEditable({ timeout: 60_000 });
  await message.fill(`Work on my note ${NOTE}.`);
  await message.press('Enter');
  await expect(page.getByText(answer)).toBeVisible({ timeout: 60_000 });
};
const approve = (page) => page.getByRole('button', { name: 'Approve', exact: true });
const shot = async (locator, name) => {
  if (process.env.NOTES_SHOTS)
    await locator.screenshot({ path: `${process.env.NOTES_SHOTS}/${name}.png` });
};
const open = async (page) => {
  skipUnlessAgent(test);
  await page.setViewportSize({ width: 1700, height: 1300 });
  await seedAuth(page);
};

test('a whole note is planned in one call, and says which search has unexpected hits', async ({
  page,
}) => {
  await open(page);
  await storeNote();
  const service = await start([
    call({
      action: 'create_note',
      text: NOTE,
      claims: [
        { prose: `Negation is marked on the verb, as in ${citeOf('s1.w2.m1')}.` },
        {
          text: CLAIM,
          searches: [
            { pattern: EVIDENCE, label: 'Prefix first in its word' },
            { pattern: COUNTER, label: 'Prefix after another morpheme', expect_none: true },
          ],
          argument: `All {q1} negated words begin with it. See ${citeOf('s1.w2')} in ${citeOf('s1')}.`,
        },
        {
          text: 'Tense is never marked.',
          searches: [{ pattern: PAST, label: 'Past suffix', expect_none: true }],
        },
      ],
    }),
    { content: 'The note is planned.' },
  ]);
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes`);
    await expect(page.getByText('No grammar notes yet.')).toBeVisible();
    await ask(page, 'The note is planned.');
    const changes = page.getByTestId('note-change');
    await expect(changes).toHaveCount(5);
    await expect(changes.nth(0)).toHaveText(`New note${NOTE}`);
    const linked = corpus.documents[0].name;
    await expect(changes.nth(1)).toHaveText(
      `New textNegation is marked on the verb, as in ${MORPHEME}.`,
    );
    await expect(changes.nth(2)).toContainText(CLAIM);
    await expect(changes.nth(2)).toContainText('No hits, as expected');
    await expect(changes.nth(3)).toContainText('All {q1} negated words begin with it. See ');
    await expect(changes.nth(3).getByRole('link', { name: WORD })).toHaveAttribute(
      'title',
      `${linked} #1`,
    );
    const odd = changes.nth(4);
    await expect(odd).toContainText('q3 · Past suffix');
    await expect(odd).toContainText('3 hits in 3 sentences');
    await expect(odd).toContainText('Expected none');
    // What the call told the model, which checked no pattern before it.
    const said = service
      .asked()
      .at(-1)
      .messages.filter((m) => m.role === 'tool')
      .at(-1).content;
    expect(said).toContain('HITS WHERE NONE ARE EXPECTED: q3 (3 hits)');
    expect(said).toContain('Links: {r1} is ');
    // Not there yet, so nothing links to it.
    await expect(page.getByRole('link', { name: `Grammar note: ${NOTE}` })).toHaveCount(0);
    await approve(page).scrollIntoViewIfNeeded();
    await shot(page, '4-plan-card');
    await approve(page).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(odd).toContainText('Expected none');
    await expect(page.getByRole('row', { name: new RegExp(NOTE) }).first()).toContainText(
      'Unexpected hits',
    );
    await changes.nth(0).getByRole('link', { name: 'Open' }).click();
    await expect(page.getByLabel('Title')).toHaveValue(NOTE);
    const claims = page.locator('[data-claim]');
    await expect(claims.nth(0).locator('[data-search]')).toHaveCount(2);
    await expect(claims.nth(0)).toContainText('All 3 negated words begin with it.');
    // The links read as they did for the assistant, so none says it changed.
    await expect(page.locator('[data-text] [data-part="r1"]')).toHaveText(MORPHEME);
    await expect(claims.nth(0).locator('[data-part="r2"]')).toHaveText(WORD);
    await expect(claims.nth(0).locator('[data-part="r3"]')).toContainText('#1 ');
    await expect(page.locator('[data-part]')).toHaveCount(3);
    await expect(claims.nth(0).locator('[data-unexpected]')).toHaveCount(0);
    const unexpected = claims.nth(1).locator('[data-unexpected]');
    await expect(unexpected).toHaveText('Unexpected hits: q3');
    await expect(claims.nth(1).locator('[data-count]')).toHaveText('3 words, expected none');
    // The title, the text, both claims, their three searches and the argument.
    await expect(page.locator('[data-machine-made]')).toHaveCount(8);
    await shot(page, '5-created-note');
    await page.getByRole('button', { name: 'Accept' }).first().click();
    await page.locator('[data-text]').getByRole('button', { name: 'Accept' }).click();
    for (const n of [0, 1]) {
      await claims.nth(n).getByRole('button', { name: 'Mark as checked' }).click();
    }
    // Checking says nothing about what is found.
    await expect(unexpected).toBeVisible();
    await expect(page.locator('[data-machine-made]')).toHaveCount(0);
  } finally {
    await service.stop();
  }
});

test('a changed claim and search show before and after, and a removal all that goes', async ({
  page,
}) => {
  await open(page);
  await storeNote(true);
  const service = await start([
    READ,
    call(
      { action: 'change_claim', ...to, text: 'The negative prefix always comes first.' },
      { action: 'change_search', ...to, search: 'q1', pattern: EVIDENCE },
      { action: 'change_search', ...to, search: 'q2', expect_none: false },
      { action: 'remove', ...to, part: 'argument' },
    ),
    { content: 'Four changes are planned.' },
  ]);
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes&note=${NOTE_ID}`);
    const claim = page.locator('[data-claim]');
    await expect(claim.locator('[data-checked]')).toBeVisible();
    await ask(page, 'Four changes are planned.');

    const steps = page.getByRole('button', { name: /· \d+ steps$/ });
    await expect(async () => {
      if ((await steps.getAttribute('aria-expanded')) !== 'true') await steps.click();
      await expect(
        page.getByRole('button', { name: /Read the grammar note.*1 claim/ }),
      ).toBeVisible({ timeout: 1000 });
    }).toPass();
    await steps.click();

    const changes = page.getByTestId('note-change');
    await expect(changes).toHaveCount(4);
    const before = page.getByTestId('note-before');
    const after = page.getByTestId('note-after');
    await expect(before.nth(0)).toContainText('The negative prefix comes first.');
    await expect(after.nth(0)).toContainText('The negative prefix always comes first.');
    await expect(before.nth(1).locator('code')).toHaveText('w{ m[gloss="NEG"] }');
    await expect(before.nth(1)).toContainText('3 hits in 3 sentences in 2 documents');
    await expect(after.nth(1).locator('code')).toHaveText(EVIDENCE);
    await expect(after.nth(1)).toContainText('3 hits in 3 sentences in 2 documents');
    await expect(before.nth(2)).toContainText('No hits, as expected');
    await expect(after.nth(2)).toContainText('0 hits in 0 sentences');
    await expect(page.getByTestId('note-removed')).toHaveText(
      /^Delete argumentIt is found in {q1} words\./,
    );
    await approve(page).scrollIntoViewIfNeeded();
    await shot(page, '6-change-card');

    await approve(page).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(claim.getByLabel('Claim', { exact: true })).toHaveValue(
      'The negative prefix always comes first.',
    );
    await expect(claim.locator('[data-search="q1"] [data-count]')).toHaveText('3 words');
    await expect(claim.getByRole('button', { name: 'Add argument' })).toBeVisible();
    await expect(claim.locator('[data-search="q2"] [data-count]')).toHaveText('0 words');
    // The claim and both searches.
    await expect(claim.locator('[data-machine-made]')).toHaveCount(3);
    const changed = claim.locator('[data-changed]');
    await expect(changed).toContainText('Edited since checked');
    for (const said of [
      'Claim edited',
      'q1: pattern edited',
      'q2: “Expect no hits” edited',
      'Argument removed by the assistant',
    ]) {
      await expect(changed).toContainText(said);
    }
    await shot(page, '7-changed-note');
    await claim.getByRole('button', { name: 'Mark as checked' }).click();
    await expect(claim.locator('[data-checked]')).toBeVisible();
    await expect(claim.locator('[data-machine-made]')).toHaveCount(0);
  } finally {
    await service.stop();
  }
});

test('a plan is refused whole when a part of it was edited meanwhile', async ({ page }) => {
  await open(page);
  await storeNote(false);
  const service = await start([
    READ,
    call(
      { action: 'change_title', note: NOTE, text: 'Negative prefixes' },
      { action: 'remove', ...to, part: 'claim' },
    ),
    { content: 'Two changes are planned.' },
  ]);
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes&note=${NOTE_ID}`);
    await ask(page, 'Two changes are planned.');
    const removed = page.getByTestId('note-removed');
    for (const said of ['Delete claim', 'comes first.', COUNTER, 'It is found in']) {
      await expect(removed).toContainText(said);
    }
    await approve(page).scrollIntoViewIfNeeded();
    const text = page.locator('[data-claim]').getByLabel('Claim', { exact: true });
    await text.fill('Mine now.');
    await approve(page).click();
    await expect(
      page.getByText('The claim was edited since this plan was made. Nothing was written.').first(),
    ).toBeVisible();
    // The card is settled for it, with why.
    await expect(page.getByText('Out of date', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
    await expect(page.getByText('Applied', { exact: true })).toHaveCount(0);
    await expect(text).toHaveValue('Mine now.');
    await expect(page.getByLabel('Title')).toHaveValue(NOTE);
    const stored = async () => {
      const { value } = await client.userData.get(me(), keyOf(NOTE_ID));
      return [value.title, value.claims.map((c) => c.claim), value.applied];
    };
    await expect.poll(stored).toEqual([NOTE, ['Mine now.'], undefined]);
  } finally {
    await service.stop();
  }
});

test('a claim is read as checked or as edited since, and a change taken back is not planned', async ({
  page,
}) => {
  await open(page);
  await storeNote(true);
  // The second claim lost a tick since its check, and counts by a value.
  const { value } = await client.userData.get(me(), keyOf(NOTE_ID));
  const [first] = value.claims;
  const counted = 'm[gloss]@a count by a.gloss';
  const second = {
    ...structuredClone(first),
    id: '01900000-0000-7000-8000-0000000000c2',
    claim: 'Glosses vary.',
    argument: '',
  };
  second.searches = [
    { id: 's3', handle: 'q3', pattern: counted },
    { id: 's4', handle: 'q4', pattern: COUNTER },
  ];
  second.checked.snapshot = {
    claim: second.claim,
    searches: second.searches.map((s) => (s.id === 's4' ? { ...s, expectNone: true } : s)),
  };
  await client.userData.put(me(), keyOf(NOTE_ID), {
    ...value,
    nextHandle: 5,
    claims: [first, second],
  });
  const service = await start([
    READ,
    call(
      { action: 'change_claim', ...to, text: 'Another text.' },
      { action: 'change_claim', ...to, text: first.claim },
      { action: 'change_search', note: NOTE, claim: 2, search: 'q3', label: 'Every gloss' },
    ),
    { content: 'One change is planned.' },
  ]);
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes&note=${NOTE_ID}`);
    const claims = page.locator('[data-claim]');
    const count = claims.nth(1).locator('[data-search="q3"] [data-count]');
    await expect(count).toHaveText(/^\d+ morphemes$/);
    const total = await count.textContent();
    await ask(page, 'One change is planned.');

    // What the model was given stands where the step of the reading opens.
    const steps = page.getByRole('button', { name: /· \d+ steps$/ });
    const read = page.getByRole('button', { name: /Read the grammar note.*2 claims/ });
    await expect(async () => {
      if ((await steps.getAttribute('aria-expanded')) !== 'true') await steps.click();
      await read.click({ timeout: 1000 });
    }).toPass();
    await expect(page.getByText(/Claim 1 \(marked as checked\)/).last()).toBeVisible();
    await expect(page.getByText(/Claim 2 \(edited since it was checked\)/).last()).toBeVisible();
    await expect(
      page.getByText(new RegExp(`q3.*: ${total.split(' ')[0]} hits`)).last(),
    ).toBeVisible();

    await expect(page.getByTestId('note-change')).toHaveCount(1);
    await approve(page).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(claims.nth(0).locator('[data-machine-made]')).toHaveCount(0);
    await expect(claims.nth(0).locator('[data-checked]')).toBeVisible();
    await expect(claims.nth(1).locator('[data-search="q3"]')).toContainText('Every gloss');
    const stored = async () =>
      (await client.userData.get(me(), keyOf(NOTE_ID))).value.claims[1].searches[0].pattern;
    await expect.poll(stored).toBe(counted);
  } finally {
    await service.stop();
  }
});

// Last, since it changes the texts.
test('an open note shows the texts as an approved plan leaves them', async ({ page }) => {
  await open(page);
  await storeNote(false);
  const { value } = await client.userData.get(me(), keyOf(NOTE_ID));
  const [doc] = corpus.documents;
  value.claims[0].searches = [{ id: 's1', handle: 'q1', pattern: 'm[gloss="egret"]' }];
  value.claims[0].examples = [{ doc: doc.id, sentence: doc.sentences[0].id }];
  await client.userData.put(me(), keyOf(NOTE_ID), value);
  const service = await start([
    {
      content: '',
      calls: [{ name: 'read_document', arguments: { document: doc.name, sentences: [1] } }],
    },
    {
      content: '',
      calls: [
        {
          name: 'set_field',
          arguments: {
            document: doc.name,
            refs: ['s1.w1.m1'],
            field: 'Gloss',
            value: 'egret',
          },
        },
      ],
    },
    { content: 'The gloss is planned.' },
  ]);
  try {
    await page.goto(`/#/projects/${corpus.projectId}?tab=notes&note=${NOTE_ID}`);
    const claim = page.locator('[data-claim]');
    await expect(claim.locator('[data-example]')).toContainText('heron');
    await expect(claim.locator('[data-search="q1"] [data-count]')).toHaveText('0 morphemes');
    await ask(page, 'The gloss is planned.');
    await page.getByRole('button', { name: 'Approve as verified' }).click();
    await expect(page.getByText('Applied', { exact: true })).toBeVisible();
    await expect(claim.locator('[data-example] [data-interlinear]')).toContainText('egret');
    await expect(claim.locator('[data-search="q1"] [data-count]')).toHaveText('1 morpheme');
  } finally {
    await service.stop();
  }
});

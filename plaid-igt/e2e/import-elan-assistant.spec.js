import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';
import {
  openWizard,
  chooseFiles,
  importAll,
  becomes,
  fieldName,
  toStructure,
} from './elanWizard.js';
import {
  NUMBERED as N,
  NUMBERED_SENTENCES,
  numberedEaf,
} from '../../plaid-convert/test/numberedEaf.js';

// The assistant beside the ELAN import: the real IGT assistant on a scripted
// model answers each turn's fill request. Its first read runs after Files
// with no click, one request for the whole batch by tiers, and sets the
// table's rows with a mark. One that comes online after Next, as on a
// project made a moment ago, reads as a turn in the chat. One chat entry for each reply says what it
// set, a reply makes one more turn, a row a person set is kept as they set
// it, and Import imports what the turns made. The project is deleted
// afterwards.

const eaf = ({
  sentence = 'hola amigos',
  words = ['hola', 'amigos'],
  free = 'ft',
  translation = 'hi friends',
} = {}) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${sentence}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="words" PARENT_REF="tx">${words.map((w, i) => ref(`w${i}`, 'a1', w, i ? `w${i - 1}` : null)).join('')}</TIER>
<TIER TIER_ID="${free}" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx">${ref('f1', 'a1', translation)}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

// The turns: the tiers are t1 (tx), t2 (wd) and t3 (ft) in each request,
// then t4 (free) where a second file has it, and `set` is keyed by them.
// Each answer has every property the page's schema requires, as the service
// checks it against the schema and asks again on a mismatch.
const answer = (args) => ({
  calls: [
    {
      name: 'answer',
      arguments: { asks: args.say.endsWith('?'), noticed: [], ...args },
    },
  ],
});
const SCRIPT = [
  answer({
    say: 'Is “hi friends” worth keeping?',
    set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
  }),
  answer({
    say: 'Then “hi friends” goes in Translation.',
    set: { t3: { becomes: 'on every sentence', name: 'Translation' } },
  }),
];
// Two files whose translation tiers are named differently: one request for
// both, then a reply that would change the row a person set.
const TWO_NAMES = [
  answer({
    say: 'Both translations go in Translation.',
    set: {
      t1: { becomes: 'sentences' },
      t2: { becomes: 'words' },
      t3: { becomes: 'on every sentence', name: 'Translation' },
      t4: { becomes: 'on every sentence', name: 'Translation' },
    },
  }),
  answer({
    say: 'free goes in Translation too.',
    set: { t4: { becomes: 'on every sentence', name: 'Translation' } },
  }),
];
// One turn over a file with pause marks standing as words: the settings and
// one thing noticed.
const NOTICED = [
  answer({
    say: 'Does the sentence look right?',
    set: {
      t1: { becomes: 'sentences' },
      t2: { becomes: 'words' },
      t3: { becomes: 'on every sentence', name: 'Translation' },
    },
    noticed: [{ what: 'Pause marks stand as words', example: '<p:>' }],
  }),
];
// The first read slowly: some reasoning, then an answer naming no tier,
// asked again by the service, then the answer.
const SLOW = { wait: 1500, pace: 700, pieces: 6 };
const LIVE = [
  {
    ...answer({ say: '', set: { nope: { becomes: 'leave out' } } }),
    ...SLOW,
    reasoning: 'The third tier holds a translation. '.repeat(12),
  },
  {
    ...answer({
      say: '',
      set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
    }),
    ...SLOW,
    wait: 0,
  },
];
const shots = process.env.ELAN_ASSIST_SHOTS || null;
const shoot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

let client;
let userId;
let projectId;

test.beforeAll(async () => {
  ({ userId } = readToken());
  client = new PlaidClient(CORE, readToken().token);
  ({ projectId } = await assistantProject('elan import assistant'));
});

test.afterAll(() => deleteAssistantProject(client, userId, projectId));

// The assistant started on `script` and online, then the import opened
// with it chosen.
const withAssistant = async (page, serviceId, script, run) => {
  skipUnlessAgent(test);
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script,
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
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, projectId);
    await page.getByLabel('Assistant').selectOption(serviceId);
    await run(service);
  } finally {
    await service.stop();
  }
};

test('the assistant sets the rows not chosen, one chat entry a reply, and a reply makes a second turn', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await withAssistant(page, 'igt:assist:e2e-elan', SCRIPT, async (service) => {
    await chooseFiles(page, [{ name: 'story.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat.locator('[data-chat-entry]')).toHaveCount(1);
    await chat.getByText('3 tiers assigned.').click();
    await expect(chat.getByText('tx → Sentences', { exact: true })).toBeVisible();
    // A tier is its name on screen, never its path or ELAN type.
    await expect(chat.getByText('wd → Words', { exact: true })).toBeVisible();
    await expect(chat.getByText('ft → Leave out', { exact: true })).toBeVisible();
    await expect(becomes(page, 'ft')).toHaveValue('out');
    await expect(becomes(page, 'ft')).toBeEnabled();
    await expect(page.getByRole('img', { name: 'Assigned by assistant' })).toHaveCount(3);
    const preview = page.getByRole('region', { name: 'In Plaid' });
    await expect(preview.getByText('amigos', { exact: true })).toBeVisible();
    await expect(preview.getByText('hi friends')).toHaveCount(0);

    await chat.getByLabel('Reply').fill('Keep it, it is the translation');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(chat.getByText('Then “hi friends” goes in Translation.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat.getByText('Keep it, it is the translation')).toBeVisible();
    await expect(becomes(page, 'ft')).toHaveValue('onSentence');
    await expect(fieldName(page, 'ft')).toHaveValue('Translation');
    await expect(preview.getByText('hi friends')).toBeVisible();
    // The entry never redraws: changed by the person afterwards, it still
    // says what the reply set.
    await becomes(page, 'ft').selectOption('out');
    await expect(chat.locator('[data-chat-entry]').last()).toContainText('1 tier assigned.');
    await becomes(page, 'ft').selectOption('onSentence');
    await fieldName(page, 'ft').fill('Translation');
    await fieldName(page, 'ft').press('Enter');

    const asked = service.asked();
    expect(asked).toHaveLength(2);
    expect(asked.every((b) => b.tool_choice?.function?.name === 'answer')).toBe(true);
    expect(JSON.stringify(asked[1].messages)).toContain('Keep it, it is the translation');

    await importAll(page, 1);
    const project = await client.projects.get(projectId);
    const sentenceFields = project.textLayers
      .flatMap((t) => t.tokenLayers)
      .find((l) => roleOf(l) === 'sentence')
      .spanLayers.map((l) => l.name);
    expect(sentenceFields).toContain('Translation');
    expect(sentenceFields).not.toContain('ft');
  });
});

test('the assistant reads two files in one request, and a reply never changes a row a person set', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  await withAssistant(page, 'igt:assist:e2e-elan-names', TWO_NAMES, async (service) => {
    await chooseFiles(page, [
      { name: 'a.eaf', mimeType: 'text/xml', buffer: eaf() },
      {
        name: 'b.eaf',
        mimeType: 'text/xml',
        buffer: eaf({
          sentence: 'adios amigos',
          words: ['adios', 'amigos'],
          free: 'free',
          translation: 'bye friends',
        }),
      },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('4 tiers assigned.')).toBeVisible({ timeout: 60_000 });
    expect(service.asked()).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Import 2 documents' })).toBeEnabled();
    await shoot(page, 'after-read');

    // b.eaf's structure has free, a.eaf's ft.
    await toStructure(page, 2);
    await becomes(page, 'free').selectOption('out');
    // The tiers marked in the structure shown, and in the other.
    const marked = () =>
      page
        .getByRole('img', { name: 'Assigned by assistant' })
        .evaluateAll(
          (els) => new Set(els.map((el) => el.closest('[data-row-key]').dataset.rowKey)).size,
        );
    await expect.poll(marked).toBe(2);
    await toStructure(page, 1);
    await expect.poll(marked).toBe(3);
    await toStructure(page, 2);
    await chat.getByLabel('Reply').fill('Keep free too');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(chat.getByText('No change, 1 kept as you assigned it.')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat.getByLabel('Reply')).toBeEnabled();
    await expect(becomes(page, 'free')).toHaveValue('out');
    const asked = service.asked().map((b) => JSON.stringify(b.messages));
    expect(asked).toHaveLength(2);
    // The reply's request says the row was set by a person.
    expect(asked[1]).toContain('fixed');
  });
});

test('what the assistant noticed is offered for cleanup, the Assistant tab opening with it in the box', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  await withAssistant(page, 'igt:assist:e2e-elan-noticed', NOTICED, async (service) => {
    await chooseFiles(page, [
      {
        name: 'pauses.eaf',
        mimeType: 'text/xml',
        buffer: eaf({
          sentence: 'hola &lt;p:&gt; amigos',
          words: ['hola', '&lt;p:&gt;', 'amigos'],
          translation: 'hi friends',
        }),
      },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Does the sentence look right?')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Pause marks stand as words')).toHaveCount(0);
    await importAll(page, 1);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'To clean up' })).toBeVisible();
    await expect(main.getByText('Pause marks stand as words: “<p:>”')).toBeVisible();
    const clean = main.getByRole('link', { name: 'Clean up', exact: true });
    await expect(clean).toHaveAttribute('href', `#/projects/${projectId}?tab=assistant`);
    await clean.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=assistant`));
    const box = page.getByRole('textbox').last();
    await expect(box).toHaveValue(
      'Help me clean up “pauses”, a document I just imported.\nPossible problems:\n- Pause marks stand as words: “<p:>”',
      { timeout: 30_000 },
    );
    expect(service.asked()).toHaveLength(1);
  });
});

test('while the assistant first reads, the waiting view says how far its turn is, live from the service', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await withAssistant(page, 'igt:assist:e2e-elan-live', LIVE, async () => {
    await chooseFiles(page, [{ name: 'a.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const waiting = page.locator('section[aria-label="Assistant"][aria-busy]');
    await expect(
      waiting.getByText(
        'The assistant is inspecting your files and assigning each tier to a destination in Plaid. You will review its assignments next.',
      ),
    ).toBeVisible({ timeout: 30_000 });
    const line = waiting.locator('[data-turn-line]');
    await expect(line).toHaveText(/^thinking, \d+ characters · \d+ s$/, { timeout: 30_000 });
    await shoot(page, 'live-thinking');
    await expect(line).toHaveText(/^asking again/, { timeout: 15_000 });
    await expect(waiting).toHaveCount(0, { timeout: 30_000 });
    await expect(becomes(page, 'ft')).toHaveValue('out');
  });
});

test('an assistant that comes online after Next reads in the chat, and keeps a tier a person set', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  // A project of its own, with no assistant on it yet.
  const late = (await assistantProject('elan late assistant')).projectId;
  let service = null;
  try {
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, late);
    await chooseFiles(page, [{ name: 'story.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    await expect(page.getByText('No assistant on this project yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Tiers', exact: true })).toBeVisible();
    await becomes(page, 'wd').selectOption('out');
    service = await startIgtAssistant({
      token: readToken().token,
      projectId: late,
      serviceId: 'igt:assist:e2e-elan-late',
      script: [
        answer({
          say: '',
          set: {
            t1: { becomes: 'sentences' },
            t2: { becomes: 'words' },
            t3: { becomes: 'leave out' },
          },
        }),
      ],
    });
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('2 tiers assigned, 1 kept as you assigned it.')).toBeVisible({
      timeout: 120_000,
    });
    await expect(
      page.getByText(
        'The assistant is inspecting your files and assigning each tier to a destination in Plaid.',
      ),
    ).toHaveCount(0);
    await expect(becomes(page, 'tx')).toHaveValue('sentences');
    await expect(becomes(page, 'wd')).toHaveValue('out');
    await expect(becomes(page, 'ft')).toHaveValue('out');
    expect(service.asked()).toHaveLength(1);
  } finally {
    await service?.stop();
    await deleteAssistantProject(client, userId, late);
  }
});

// An .eaf with nothing in common with eaf()'s: its tiers are utt, tok and
// gloss.
const otherEaf = () =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>buenos dias</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="tok" LINGUISTIC_TYPE_REF="words" PARENT_REF="utt"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="w1" ANNOTATION_REF="a1"><ANNOTATION_VALUE>buenos</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="w2" ANNOTATION_REF="a1" PREVIOUS_ANNOTATION="w1"><ANNOTATION_VALUE>dias</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="free" PARENT_REF="utt"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="n1" ANNOTATION_REF="a1"><ANNOTATION_VALUE>a greeting</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);

// Each Next starts the assistant afresh. The turns, each setting every
// tier so that no second request is made, the last two slow enough to see
// the waiting view: the first read of story.eaf, the first read of
// other.eaf (t1 utt, t2 tok, t3 note), and other.eaf again after Back.
const AFRESH = [
  answer({
    say: 'First look.',
    set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
  }),
  {
    ...answer({
      say: 'Second look.',
      set: {
        t1: { becomes: 'sentences' },
        t2: { becomes: 'leave out' },
        t3: { becomes: 'leave out' },
      },
    }),
    wait: 1500,
  },
  {
    ...answer({
      say: 'Third look.',
      set: {
        t1: { becomes: 'sentences' },
        t2: { becomes: 'leave out' },
        t3: { becomes: 'on every sentence', name: 'Note' },
      },
    }),
    wait: 1500,
  },
];

test('every Next asks the assistant afresh: the chat emptied, its assignments dropped, a person’s kept', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await withAssistant(page, 'igt:assist:e2e-elan-afresh', AFRESH, async (service) => {
    await chooseFiles(page, [{ name: 'story.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    const next = page.getByRole('button', { name: 'Next', exact: true });
    const back = page.getByRole('button', { name: 'Back', exact: true });
    const chat = page.getByRole('region', { name: 'Assistant' });
    const waiting = page.locator('section[aria-label="Assistant"][aria-busy]');
    await next.click();
    await expect(chat.getByText('First look.')).toBeVisible({ timeout: 60_000 });
    await expect(becomes(page, 'tx')).toHaveValue('sentences');
    expect(service.asked()).toHaveLength(1);

    // Back, story.eaf swapped for other.eaf, Next: the waiting view, then
    // one chat entry, the new one.
    await back.click();
    await page.getByRole('button', { name: 'Remove story.eaf' }).click();
    await chooseFiles(page, [{ name: 'other.eaf', mimeType: 'text/xml', buffer: otherEaf() }]);
    await next.click();
    await expect(waiting).toBeVisible();
    await expect(page.getByText('First look.')).toHaveCount(0);
    await expect(chat.getByText('Second look.')).toBeVisible({ timeout: 60_000 });
    await expect(chat.locator('[data-chat-entry]')).toHaveCount(1);
    await expect(page.getByText('First look.')).toHaveCount(0);
    await expect(page).toHaveURL(/step=table/);
    await expect(page).not.toHaveURL(/structure=/);
    expect(service.asked()).toHaveLength(2);
    await expect(becomes(page, 'utt')).toHaveValue('sentences');
    await expect(becomes(page, 'tok')).toHaveValue('out');
    await expect(page.getByRole('img', { name: 'Assigned by assistant' })).toHaveCount(3);
    await becomes(page, 'tok').selectOption('words');

    // Back and Next with the same files: asked again, the person's tok kept.
    await back.click();
    await next.click();
    await expect(waiting).toBeVisible();
    await expect(chat.getByText('Third look.')).toBeVisible({ timeout: 60_000 });
    await expect(chat.locator('[data-chat-entry]')).toHaveCount(1);
    await expect(chat.getByText('Second look.')).toHaveCount(0);
    await expect(chat.getByText('2 tiers assigned, 1 kept as you assigned it.')).toBeVisible();
    await expect(becomes(page, 'tok')).toHaveValue('words');
    await expect(becomes(page, 'note')).toHaveValue('onSentence');
    expect(service.asked()).toHaveLength(3);
    expect(JSON.stringify(service.asked()[2].messages)).toContain('fixed');
  });
});

// A file whose top tier holds only each sentence's number, the words under
// it (t1 the number tier, t2 the translation, t3 the words, t4 their parts
// of speech, t5 the morphemes, t6 their glosses). The first answer leaves
// the number tier out, which leaves no tier on Sentences: the second request
// says so in its data, naming t1 as the tier the words lie under, and the
// second answer assigns it.
const NUMBERED_SCRIPT = [
  answer({
    say: '',
    set: {
      t1: { becomes: 'leave out' },
      t2: { becomes: 'on every sentence', name: 'Translation' },
      t3: { becomes: 'words' },
      t4: { becomes: 'on every word', name: 'pos' },
      t5: { becomes: 'morphemes' },
      t6: { becomes: 'glosses' },
    },
  }),
  answer({ say: '', set: { t1: { becomes: 'sentences' } } }),
];

test('a first answer that leaves the number tier out is asked once more, and the second assigns it to Sentences', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  await withAssistant(page, 'igt:assist:e2e-elan-numbered', NUMBERED_SCRIPT, async (service) => {
    await chooseFiles(page, [
      { name: 'numbered.eaf', mimeType: 'text/xml', buffer: Buffer.from(numberedEaf()) },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('6 tiers assigned.')).toBeVisible({ timeout: 60_000 });
    await expect(becomes(page, N.number)).toHaveValue('sentences');
    await expect(page.locator('[data-without-sentences]')).toHaveCount(0);
    // Each request's data, as the user message carries it after "Data:".
    const asked = service
      .asked()
      .map((b) => JSON.parse(b.messages.at(-1).content.split('Data:\n')[1]));
    expect(asked).toHaveLength(2);
    expect(asked[0].noSentences).toBeUndefined();
    expect(asked[1].noSentences).toEqual([
      { pattern: ['t1', 't2', 't3', 't4', 't5', 't6'], wordsUnder: ['t1'] },
    ]);
    await expect(page.locator('[data-annotation][data-why]')).toHaveCount(0);
    await importAll(page, 1);
    const docs = await client.projects.listDocuments(projectId);
    const doc = docs.find((d) => d.name === 'numbered');
    const raw = await client.documents.get(doc.id, true);
    const [textLayer] = raw.textLayers;
    const words = textLayer.tokenLayers.find((l) => roleOf(l) === 'word').tokens;
    expect(words).toHaveLength(NUMBERED_SENTENCES.flatMap((x) => x.words).length);
  });
});

// The two ways to say no to what the assistant suggests: each leaves the page
// saying where things are and what to do next.
test('Stop on the first read leaves the table to assign by hand, with Retry', async ({ page }) => {
  test.setTimeout(180_000);
  await withAssistant(
    page,
    'igt:assist:e2e-elan-stop',
    [{ ...SCRIPT[0], wait: 30_000, pace: 100, pieces: 2 }],
    async () => {
      await chooseFiles(page, [{ name: 'a.eaf', mimeType: 'text/xml', buffer: eaf() }]);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      const waiting = page.locator('section[aria-label="Assistant"][aria-busy]');
      await expect(waiting).toBeVisible({ timeout: 30_000 });
      await waiting.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(waiting).toHaveCount(0, { timeout: 10_000 });
      const chat = page.getByRole('region', { name: 'Assistant' });
      await expect(chat.getByText('Stopped. Nothing assigned.')).toBeVisible();
      await expect(chat.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
      await expect(becomes(page, 'tx')).toBeEnabled();
      await shoot(page, 'stopped-first-read');
      // Assigned by hand, the import goes on.
      await becomes(page, 'tx').selectOption('sentences');
      await becomes(page, 'wd').selectOption('words');
      await becomes(page, 'ft').selectOption('out');
      await importAll(page, 1);
    },
  );
});

test('a cleanup plan discarded says nothing was written and that the assistant waits', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const cleanup = [
    ...NOTICED,
    {
      content: 'I propose deleting the sentence.',
      calls: [{ name: 'delete_sentence', arguments: { document: 'cleanup', refs: ['s1'] } }],
    },
    { content: 'One sentence would go.' },
    { content: 'Then I leave it as it is.' },
  ];
  await withAssistant(page, 'igt:assist:e2e-elan-cleanup', cleanup, async (service) => {
    await chooseFiles(page, [
      {
        name: 'cleanup.eaf',
        mimeType: 'text/xml',
        buffer: eaf({
          sentence: 'hola &lt;p:&gt; amigos',
          words: ['hola', '&lt;p:&gt;', 'amigos'],
        }),
      },
    ]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Does the sentence look right?')).toBeVisible({ timeout: 60_000 });
    await importAll(page, 1);
    await page.getByRole('main').getByRole('link', { name: 'Clean up', exact: true }).click();
    const box = page.getByRole('textbox', { name: 'Message' });
    await expect(box).toHaveValue(/^Help me clean up “cleanup”/, { timeout: 30_000 });
    await box.press('Enter');
    const waits = page.getByText(
      'Nothing written. The assistant is waiting for your next message.',
    );
    await expect(page.getByText('One sentence would go.')).toBeVisible({ timeout: 60_000 });
    await expect(waits).toHaveCount(0);
    const asked = service.asked().length;
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByText('Discarded')).toBeVisible();
    await expect(waits).toBeVisible();
    await expect(box).toBeFocused();
    await shoot(page, 'discarded');
    // The model is asked nothing by a discard, only by the next message.
    expect(service.asked()).toHaveLength(asked);
    await page.keyboard.type('Leave it');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Then I leave it as it is.')).toBeVisible({ timeout: 60_000 });
    await expect(waits).toHaveCount(0);
  });
});

import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import {
  assistantProject,
  deleteAssistantProject,
  skipUnlessAgent,
  startIgtAssistant,
} from './assistantService.js';
import { openWizard, chooseFiles, importAll, becomes, fieldName, openTab } from './elanWizard.js';

// The assistant beside the ELAN import: the real IGT assistant on a scripted
// model answers each turn's fill request. Its turns run after Files with no
// click, one for each set of files with the same tiers, and set the table's
// rows with a mark. Its words sit in the chat box under the preview after
// what each turn set, a reply makes one more turn of the same table, and
// Import imports what the turns made. The project is deleted afterwards.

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

// The turns: the tiers are t1 (tx), t2 (wd) and t3 (ft or free) in each
// request, and `set` is keyed by them. The first read sets t1, the
// sentences, and t2, the words, which the import leaves not chosen. Each answer has every
// property the page's schema requires, as the service checks it against the
// schema and asks again on a mismatch: `asks` true where `say` is a
// question, `noticed` empty unless given. Two patterns are read at once, so
// a reply for one file says so in `when` (of the text the model is sent).
const has =
  (...words) =>
  (text) =>
    words.every((w) => (w.startsWith('!') ? !text.includes(w.slice(1)) : text.includes(w)));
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

// Two files whose translation tiers are named differently: the first turn is
// about a.eaf, the second, with no click, about b.eaf, and a reply then
// makes a turn for each.
// ELAN_ASSIST_SHOTS names a folder for screenshots.
const TWO_KINDS = [
  {
    when: has('a.eaf', '!Keep it'),
    ...answer({
      say: 'Is “hi friends” worth keeping?',
      set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
    }),
  },
  {
    when: has('b.eaf', '!Keep it'),
    ...answer({
      say: '“bye friends” goes in Translation.',
      set: {
        t1: { becomes: 'sentences' },
        t2: { becomes: 'words' },
        t3: { becomes: 'on every sentence', name: 'Translation' },
      },
    }),
  },
  {
    when: has('a.eaf', 'Keep it'),
    ...answer({
      say: 'Then “hi friends” goes in Translation.',
      set: { t3: { becomes: 'on every sentence', name: 'Translation' } },
    }),
  },
  { when: has('b.eaf', 'Keep it'), ...answer({ say: 'Nothing to change here.', set: {} }) },
];
// One turn over a file with pause marks standing as words: a setting and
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
// The same over two files of two patterns, one thing noticed in each, and
// the same thing in both (RP10 F1).
const NOTICED_TWO = ['a.eaf', 'b.eaf'].map((name) => ({
  when: has(name),
  ...answer({
    say: 'Does the sentence look right?',
    set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
    noticed: [
      { what: 'Pause marks stand as words', example: '<p:>' },
      { what: `Odd in ${name}`, example: name },
    ],
  }),
}));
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

test('the assistant sets the ELAN import’s rows from its chat, a reply making a second turn', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  const serviceId = 'igt:assist:e2e-elan';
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
    await page.goto('about:blank');
    await seedAuth(page);
    await openWizard(page, projectId);
    await expect(page.getByLabel('Assistant')).toHaveValue(serviceId);
    await chooseFiles(page, [{ name: 'story.eaf', mimeType: 'text/xml', buffer: eaf() }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();

    const chat = page.getByRole('region', { name: 'Assistant' });
    await expect(chat.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    // What the turn set, one line, the settings under its triangle, then its
    // words, as they ask something.
    await expect(chat).toContainText('Pattern 1: 3 tiers set.');
    await chat.getByText('Pattern 1: 3 tiers set.').click();
    await expect(chat.getByText('tx → Sentences', { exact: true })).toBeVisible();
    await expect(chat.getByText('wd → Words', { exact: true })).toBeVisible();
    await expect(chat.getByText('ft → Leave out', { exact: true })).toBeVisible();
    // The row, set and marked, the person's to change.
    // Left out after the table was shown, it stays in its place.
    await expect(becomes(page, 'ft')).toHaveValue('out');
    await expect(becomes(page, 'ft')).toBeEnabled();
    await expect(page.getByRole('img', { name: 'Set by assistant' })).toHaveCount(3);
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
    // The reply's entry says what it did then (R7-L1): left out by the
    // person afterwards, ft is still the change the reply made.
    await expect(chat.getByText('Changed 1 tier in 1 pattern.')).toBeVisible();
    await becomes(page, 'ft').selectOption('out');
    await expect(chat.getByText('Changed 1 tier in 1 pattern.')).toBeVisible();
    await expect(chat.getByText('No change.')).toHaveCount(0);
    await chat.getByText('Changed 1 tier in 1 pattern.').click();
    await shoot(page, 'r8-reply-kept');
    await becomes(page, 'ft').selectOption('onSentence');
    await fieldName(page, 'ft').fill('Translation');

    // Each turn was one forced call of the answer tool, with the reply in
    // the second.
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
  } finally {
    await service.stop();
  }
});

test('the assistant takes two kinds of file one after the other with no click, and a reply never changes a row a person set', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const serviceId = 'igt:assist:e2e-elan-kinds';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: TWO_KINDS,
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
    // Both turns, read at once with no click, in one message, a line for
    // each pattern, and the words only of the one that asks something.
    await expect(chat.getByText('Is “hi friends” worth keeping?')).toBeVisible({
      timeout: 60_000,
    });
    await expect(chat).toContainText('Pattern 1: 3 tiers set.');
    // tx and wd are rows of both: Pattern 2 sets them too, or finds them set.
    await expect(chat).toContainText(/Pattern 2: [1-3] tiers? set\./);
    await expect(chat.getByText('“bye friends” goes in Translation.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Import/ })).toBeEnabled();
    await shoot(page, '6-after-turns');

    // A person sets b.eaf's free by hand: the mark goes, and no turn
    // changes it.
    await openTab(page.locator('[role="tab"][title="b.eaf"]'));
    await expect(becomes(page, 'free')).toHaveValue('onSentence');
    await becomes(page, 'free').selectOption('out');
    await chat.getByLabel('Reply').fill('Keep it, it is the translation');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    // The answer to the reply is shown, though it set nothing there.
    await expect(chat.getByText('Nothing to change here.')).toBeVisible({ timeout: 60_000 });
    // One entry for the reply: Pattern 1's ft named Translation is the one
    // change, and b.eaf's turn changed nothing, free above all.
    await expect(chat.getByText('Changed 1 tier in 1 pattern.')).toBeVisible();
    await expect(chat.getByText('Pattern 2: no change.')).toHaveCount(0);
    // The run over, the reply field has the focus back.
    await expect(chat.getByLabel('Reply')).toBeEnabled();
    await expect(chat.getByLabel('Reply')).toBeFocused();
    await expect(becomes(page, 'free')).toHaveValue('out');
    // Only tx and wd, the assistant's, keep their marks in b.eaf's tab.
    await expect(page.getByRole('img', { name: 'Set by assistant' })).toHaveCount(2);
    await openTab(page.locator('[role="tab"][title="a.eaf"]'));
    await expect(becomes(page, 'ft')).toHaveValue('onSentence');
    await expect(fieldName(page, 'ft')).toHaveValue('Translation');
    await shoot(page, '7-after-reply');

    const asked = service.asked().map((b) => JSON.stringify(b.messages));
    expect(asked).toHaveLength(4);
    // The reply's request for b.eaf says its row was set by a person.
    expect(asked.find((m) => m.includes('b.eaf') && m.includes('Keep it'))).toContain('fixed');
  } finally {
    await service.stop();
  }
});

test('what the assistant noticed is offered for cleanup, the Assistant tab opening with it in the box', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const serviceId = 'igt:assist:e2e-elan-noticed';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: NOTICED,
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
    // Not shown during the turns.
    await expect(page.getByText('Pause marks stand as words')).toHaveCount(0);
    await importAll(page, 1);

    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'To clean up' })).toBeVisible();
    await expect(main.getByText('Pause marks stand as words: “<p:>”')).toBeVisible();
    const clean = main.getByRole('link', { name: 'Clean up', exact: true });
    await expect(clean).toHaveAttribute('href', `#/projects/${projectId}?tab=assistant`);
    await shoot(page, 'd1-finished');

    await clean.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?tab=assistant`));
    const box = page.getByRole('textbox').last();
    await expect(box).toHaveValue(
      'Help me clean up “pauses”, a document just imported from ELAN.\nWhat looks odd:\n- Pause marks stand as words: “<p:>”',
      { timeout: 30_000 },
    );
    await shoot(page, 'd2-assistant');
    // Put in the box, not sent: the one request is the import's turn.
    expect(service.asked()).toHaveLength(1);
  } finally {
    await service.stop();
  }
});

for (const [kinds, second, script] of [
  ['one pattern', 'ft', NOTICED],
  ['two patterns', 'free', NOTICED_TWO],
]) {
  test(`what the assistant noticed in two files of ${kinds} is offered for cleanup, each thing once`, async ({
    page,
  }) => {
    skipUnlessAgent(test);
    test.setTimeout(180_000);
    const serviceId = `igt:assist:e2e-elan-noticed-${second}`;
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
      await chooseFiles(page, [
        { name: `${second}-a.eaf`, mimeType: 'text/xml', buffer: eaf({ free: 'ft' }) },
        { name: `${second}-b.eaf`, mimeType: 'text/xml', buffer: eaf({ free: second }) },
      ]);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      const chat = page.getByRole('region', { name: 'Assistant' });
      await expect(chat.getByText('Does the sentence look right?')).toHaveCount(script.length, {
        timeout: 60_000,
      });
      await importAll(page, 2);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { name: 'To clean up' })).toBeVisible();
      await expect(main.getByText('Pause marks stand as words: “<p:>”')).toHaveCount(1);
      if (script === NOTICED_TWO) {
        await expect(main.getByText('Odd in a.eaf: “a.eaf”')).toBeVisible();
        await expect(main.getByText('Odd in b.eaf: “b.eaf”')).toBeVisible();
      }
    } finally {
      await service.stop();
    }
  });
}

// Four patterns read two at a time, the third slowly: some reasoning, then
// an answer naming no tier, asked again, then the answer. The second has
// only words, shown in the chat.
const SLOW = { wait: 1500, pace: 700, pieces: 6 };
const LIVE = [
  {
    when: has('a.eaf'),
    ...answer({
      say: '',
      set: { t1: { becomes: 'sentences' }, t2: { becomes: 'words' }, t3: { becomes: 'leave out' } },
    }),
  },
  { when: has('b.eaf'), content: 'Hmm.' },
  {
    when: has('c.eaf'),
    ...answer({ say: '', set: { nope: { becomes: 'leave out' } } }),
    ...SLOW,
    reasoning: 'The third tier holds a translation. '.repeat(12),
  },
  {
    when: has('c.eaf'),
    ...answer({ say: '', set: { t3: { becomes: 'leave out' } } }),
    ...SLOW,
    wait: 0,
  },
  { when: has('d.eaf'), ...answer({ say: '', set: { t3: { becomes: 'leave out' } } }) },
];

test('while the assistant first reads, each pattern says how far its turn is, live from the service', async ({
  page,
}) => {
  skipUnlessAgent(test);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const serviceId = 'igt:assist:e2e-elan-live';
  const service = await startIgtAssistant({
    token: readToken().token,
    projectId,
    serviceId,
    script: LIVE,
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
    await chooseFiles(
      page,
      ['ft', 'free', 'tr', 'gl'].map((free, i) => ({
        name: `${'abcd'[i]}.eaf`,
        mimeType: 'text/xml',
        buffer: eaf({ free }),
      })),
    );
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    const waiting = page.locator('section[aria-label="Assistant"][aria-busy]');
    const state = (n) => waiting.locator(`li[data-structure="${n}"] > span:nth-child(3)`);
    await expect(state(1)).toHaveText('done, 3 tiers set', { timeout: 60_000 });
    await expect(
      waiting.getByText(
        'The assistant is inspecting your files and choosing a place in Plaid for each tier. You will review its choices next.',
      ),
    ).toBeVisible();
    // Words and no setting: never "no answer". tx and wd, set by the first,
    // are rows of the second too.
    await expect(state(2)).toHaveText('done, 2 tiers set', { timeout: 30_000 });
    await expect(state(3)).toHaveText('sent, no reply yet', { timeout: 30_000 });
    // Two at a time: the fourth goes out beside the third.
    await expect(state(4)).toHaveText('done, 3 tiers set', { timeout: 30_000 });
    await shoot(page, 'live-1-sent');
    await expect(state(3)).toHaveText(/^thinking, \d+ characters$/);
    await expect(waiting.getByRole('status')).toHaveText('Pattern 3: thinking');
    await shoot(page, 'live-2-thinking');
    await expect(state(3)).toHaveText(/^writing, \d+ characters$/, { timeout: 15_000 });
    await shoot(page, 'live-3-writing');
    await expect(state(3)).toHaveText('asking again', { timeout: 15_000 });
    await shoot(page, 'live-4-again');
    // Seconds on the pattern read alone.
    await expect(waiting.locator('li[data-structure="3"] > span:nth-child(4)')).toHaveText(
      /^\d+ s$/,
    );
    await expect(waiting.locator('li[data-structure="4"] > span:nth-child(4)')).toHaveText('');
    // The read over, the table, and the second pattern's words in the chat.
    await expect(waiting).toHaveCount(0, { timeout: 30_000 });
    await expect(becomes(page, 'ft')).toHaveValue('out');
    await expect(page.getByRole('region', { name: 'Assistant' }).getByText('Hmm.')).toBeVisible();
  } finally {
    await service.stop();
  }
});

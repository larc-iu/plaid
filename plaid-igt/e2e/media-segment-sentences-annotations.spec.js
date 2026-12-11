import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// New segments and sentences on an annotated document: three sentences, the
// second machine-made, the third shaped by hand over two segments, each with
// a translation, a gloss on every morpheme, and relations kept within one
// sentence (a `same-ancestor` rule on the sentence layer, as plaid-ud and
// plaid-umr declare). A new segment between two sentences, inside the shared
// one, after the last and before the first, then S, Shift+M and M from the
// keyboard on the timeline. After each: the translations where they belong,
// the new sentence the person's, the relations and glosses all kept, one
// audit entry. Then each action restored from History, newest first, gives
// back the document as it was before it. A throwaway project.

const BODY = 'Alpha one. Beta two. Delta four. Epsilon five.';
let client;
let ids;
let relLayer;

const layersOf = (raw) => {
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  return { tl, of: (role) => tl.tokenLayers.find((l) => roleOf(l) === role) };
};

test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  const { projectId, documentId } = await createScratchProject({
    name: `segment sentences annotated ${Date.now()}`,
    docName: 'annotated',
    body: BODY,
  });
  ids = { projectId, documentId };
  const raw = await client.documents.get(documentId, true);
  const { tl, of } = layersOf(raw);
  const textId = tl.text.id;
  const S = of(ROLES.SENTENCE);
  const W = of(ROLES.WORD);
  const M = of(ROLES.MORPHEME);
  const A = of(ROLES.TIME_ALIGNMENT);
  await client.tokenLayers.setConfig(S.id, 'plaid', 'preserveOnSplit', [
    'prov',
    'provSource',
    'provConfirmed',
    'provProb',
    'provDetail',
  ]);
  let sentences;
  if ((S.tokens || []).length) {
    const first = S.tokens[0].id;
    const second = await client.tokens.split(first, 11);
    const third = await client.tokens.split(second.id, 21);
    sentences = [first, second.id, third.id];
  } else {
    sentences = (
      await client.tokens.bulkCreate([
        { tokenLayerId: S.id, text: textId, begin: 0, end: 11 },
        { tokenLayerId: S.id, text: textId, begin: 11, end: 21 },
        { tokenLayerId: S.id, text: textId, begin: 21, end: 46 },
      ])
    ).ids;
  }
  await client.tokens.setMetadata(sentences[1], { prov: 'inferred', provSource: 'asr:test' });
  const spans = [...BODY.matchAll(/\S+/g)].map((m) => [m.index, m.index + m[0].length]);
  let words = W.tokens || [];
  if (!words.length) {
    await client.tokens.bulkCreate(
      spans.map(([b, e]) => ({ tokenLayerId: W.id, text: textId, begin: b, end: e })),
    );
    words = layersOf(await client.documents.get(documentId, true)).of(ROLES.WORD).tokens;
  }
  const morphemes = (M.tokens || []).length
    ? [...M.tokens].sort((a, b) => a.begin - b.begin).map((t) => t.id)
    : (
        await client.tokens.bulkCreate(
          spans.map(([b, e]) => ({ tokenLayerId: M.id, text: textId, begin: b, end: e })),
        )
      ).ids;
  const gloss = M.spanLayers.find((l) => l.name === 'Gloss');
  for (let i = 0; i < morphemes.length; i++) {
    await client.spans.create(gloss.id, [morphemes[i]], `G${i}`);
  }
  const tr = S.spanLayers.find((l) => l.name === 'Translation');
  await client.spans.create(tr.id, [sentences[0]], 'T-alpha');
  await client.spans.create(tr.id, [sentences[1]], 'T-beta');
  await client.spans.create(tr.id, [sentences[2]], 'T-delta-epsilon');
  // Relations within one sentence, which the core deletes when a cut
  // separates their ends.
  const heads = await client.spanLayers.create(W.id, 'Dep heads');
  const deps = await client.relationLayers.create(heads.id, 'Deps');
  await client.relationLayers.setConstraints(deps.id, 'ud', [
    { type: 'same-ancestor', tokenLayer: S.id },
  ]);
  relLayer = { span: heads.id, relation: deps.id };
  const word = (begin) => words.find((t) => t.begin === begin).id;
  const head = async (begin) => (await client.spans.create(heads.id, [word(begin)], 'h')).id;
  await client.relations.create(deps.id, await head(11), await head(16), 'dep');
  await client.relations.create(deps.id, await head(21), await head(33), 'dep');
  await client.tokens.bulkCreate([
    { tokenLayerId: A.id, text: textId, begin: 0, end: 10, metadata: { timeBegin: 1, timeEnd: 2 } },
    {
      tokenLayerId: A.id,
      text: textId,
      begin: 11,
      end: 20,
      metadata: { timeBegin: 3, timeEnd: 4 },
    },
    {
      tokenLayerId: A.id,
      text: textId,
      begin: 21,
      end: 32,
      metadata: { timeBegin: 7, timeEnd: 7.9 },
    },
    {
      tokenLayerId: A.id,
      text: textId,
      begin: 33,
      end: 46,
      metadata: { timeBegin: 9, timeEnd: 10 },
    },
  ]);
  await client.documents.uploadMedia(
    documentId,
    new File([wavBytes(16)], 'annotated.wav', { type: 'audio/wav' }),
  );
  const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
    headers: { Authorization: `Bearer ${readToken().token}` },
  });
  const before = (await client.documents.get(documentId)).metadata || {};
  await client.documents.setMetadata(documentId, {
    ...before,
    speechDetection: {
      media: await mediaFingerprint(await media.blob()),
      method: 'builtin:silero',
      regions: [0.2, 0.8, 5, 6, 8.2, 8.8, 11, 12],
      dismissed: [],
    },
  });
});

// The stored document, summed up: the sentences with their text, translation
// and machine stamp, the glosses, the relations, and whether the partition
// is whole.
const stored = async () => {
  const raw = await client.documents.get(ids.documentId, true);
  const { tl, of } = layersOf(raw);
  const text = (t) => cpSlice(tl.text.body, t.begin, t.end);
  const S = of(ROLES.SENTENCE);
  const tr = S.spanLayers.find((l) => l.name === 'Translation');
  const sentences = [...S.tokens].sort((a, b) => a.begin - b.begin);
  let at = 0;
  let whole = true;
  for (const s of sentences) {
    if (s.begin !== at || !text(s).trim()) whole = false;
    at = s.end;
  }
  if (at !== [...tl.text.body].length) whole = false;
  const W = of(ROLES.WORD);
  const M = of(ROLES.MORPHEME);
  const heads = W.spanLayers.find((l) => l.id === relLayer.span);
  return {
    body: tl.text.body,
    whole,
    sentences: sentences.map((s) => ({
      id: s.id,
      text: text(s).trim(),
      tr: (tr.spans || []).filter((sp) => sp.tokens.includes(s.id)).map((sp) => sp.value),
      prov: s.metadata?.prov ?? null,
    })),
    glosses: (M.spanLayers.find((l) => l.name === 'Gloss').spans || [])
      .map((sp) => `${sp.tokens.join(',')}=${sp.value}`)
      .sort(),
    relations: (heads.relationLayers.find((l) => l.id === relLayer.relation).relations || [])
      .map((r) => r.id)
      .sort(),
  };
};
const audit = async () => client.documents.audit(ids.documentId);
const short = (s) => s.sentences.map(({ text, tr, prov }) => [text, tr.join(' | '), prov]);

test('new segments, S, M and Shift+M keep translations, provenance and relations, and History restores each', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await seedAuth(page);
  await page.goto(`/#/projects/${ids.projectId}/documents/${ids.documentId}?tab=media`);
  const proposal = (time) => page.getByLabel(`Proposed segment at ${time}, text`);
  await expect(proposal('0:05.000')).toBeVisible({ timeout: 20000 });
  const first = await stored();
  expect(first.glosses).toHaveLength(8);
  expect(first.relations).toHaveLength(2);
  const steps = [];
  // Each action: the document and the audit log before it, the action, then
  // one audit entry more, the partition whole, every gloss and relation kept.
  const step = async (name, act, expected) => {
    const before = await stored();
    const entries = (await audit()).length;
    await act();
    await expect.poll(async () => short(await stored()), { timeout: 15000 }).toEqual(expected);
    const after = await stored();
    expect(after.whole, name).toBe(true);
    expect(after.glosses, name).toEqual(first.glosses);
    expect(after.relations, name).toEqual(first.relations);
    await expect.poll(async () => (await audit()).length, { message: name }).toBe(entries + 1);
    steps.push({ name, before, entries });
  };
  const type = async (time, text) => {
    await proposal(time).fill(text);
    await proposal(time).press('Enter');
    await expect(proposal(time)).toHaveCount(0, { timeout: 10000 });
  };

  // Between the machine-made sentence and the hand-shaped one: the new text
  // landed at the machine sentence's end, which is cut. Its own sentence is
  // the person's, the machine sentence keeps its stamp and translation.
  await step('between two sentences', () => type('0:05.000', 'Gamma three'), [
    ['Alpha one.', 'T-alpha', null],
    ['Beta two.', 'T-beta', 'inferred'],
    ['Gamma three', '', null],
    ['Delta four. Epsilon five.', 'T-delta-epsilon', null],
  ]);
  // Inside the shared sentence, older text on both sides: left alone.
  await step('inside a sentence', () => type('0:08.200', 'Inner words'), [
    ['Alpha one.', 'T-alpha', null],
    ['Beta two.', 'T-beta', 'inferred'],
    ['Gamma three', '', null],
    ['Delta four. Inner words Epsilon five.', 'T-delta-epsilon', null],
  ]);
  await step('after the last', () => type('0:11.000', 'Zeta'), [
    ['Alpha one.', 'T-alpha', null],
    ['Beta two.', 'T-beta', 'inferred'],
    ['Gamma three', '', null],
    ['Delta four. Inner words Epsilon five.', 'T-delta-epsilon', null],
    ['Zeta', '', null],
  ]);
  await step('before the first', () => type('0:00.200', 'Zero'), [
    ['Zero', '', null],
    ['Alpha one.', 'T-alpha', null],
    ['Beta two.', 'T-beta', 'inferred'],
    ['Gamma three', '', null],
    ['Delta four. Inner words Epsilon five.', 'T-delta-epsilon', null],
    ['Zeta', '', null],
  ]);

  // From the keyboard on the timeline. A click selects the segment and moves
  // playback there, and S splits it at playback, its sentence with it.
  const track = page.locator('[data-timeline="track"]');
  const clickAt = async (sec) => {
    const box = await track.boundingBox();
    const width = await track.evaluate((el) => el.scrollWidth);
    await page.mouse.click(box.x + (sec / 16) * width, box.y + box.height / 2);
  };
  const selected = (text) =>
    expect(
      page.locator('[data-segment-id][data-selected]').locator('textarea, input').last(),
    ).toHaveValue(text);
  const rest = [
    ['Beta two.', 'T-beta', 'inferred'],
    ['Gamma three', '', null],
    ['Delta four. Inner words Epsilon five.', 'T-delta-epsilon', null],
    ['Zeta', '', null],
  ];
  await step(
    'S',
    async () => {
      await clickAt(1.5);
      await selected('Alpha one.');
      await page.keyboard.press('s');
    },
    [['Zero', '', null], ['Alpha', 'T-alpha', null], ['one.', '', null], ...rest],
  );
  await step(
    'Shift+M',
    async () => {
      await clickAt(1.8);
      await selected('one.');
      await page.keyboard.press('Shift+M');
    },
    [['Zero', '', null], ['Alpha one.', 'T-alpha', null], ...rest],
  );
  // M with the next: both are exactly one sentence, so the sentences merge,
  // and the merged one takes the machine stamp and both translations.
  const before = await stored();
  await step(
    'M',
    async () => {
      await clickAt(1.5);
      await selected('Alpha one.');
      await page.keyboard.press('m');
    },
    [
      ['Zero', '', null],
      ['Alpha one. Beta two.', expect.stringMatching(/T-alpha[\s\S]*T-beta/), 'inferred'],
      ...rest.slice(1),
    ],
  );
  expect(before.sentences[1].id).toBe((await stored()).sentences[1].id);
  await expect(page.getByText('Data integrity issue detected')).toHaveCount(0);

  // History: each action restored, newest first, gives back the document as
  // it was before it.
  for (const { name, before: was, entries } of steps.reverse()) {
    const log = await audit();
    const at = log[entries - 1];
    await client.documents.restore(ids.documentId, at.endTime || at.time);
    const back = await stored();
    expect(back.body, name).toBe(was.body);
    expect(back.sentences, name).toEqual(was.sentences);
    expect(back.glosses, name).toEqual(was.glosses);
    expect(back.relations, name).toEqual(was.relations);
  }
  expect(short(await stored())).toEqual(short(first));
  await page.reload();
  await expect(proposal('0:05.000')).toBeVisible({ timeout: 20000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Data integrity issue detected')).toHaveCount(0);
});

// Live check that the analysis suggestions' one read (core's token profiles,
// analysisSuggest.js) counts what the source it replaced counted: every
// other document read whole with the project's vocabularies and tallied as
// the grid derives it. Builds its OWN throwaway project with analyses of
// every shape the rule reads, compares the two tallies form by form and
// count by count, and deletes the project at the end.
//   cd plaid-igt && node --import ./e2e/live/aliases.mjs e2e/live/analysis-profiles.mjs
// (PLAID_CORE_URL and PLAID_E2E_TOKEN point it at another core.)
import PlaidClient, { ROLES, cpLength, metadataOps, stampInferred } from '@larc-iu/plaid-client';
import { IgtDocument, rebaseVocabLinks } from '../../src/domain/IgtDocument.js';
import {
  openAnalysisSources,
  analysisSourcesStatus,
  analysisTable,
} from '../../src/domain/analysisSuggest.js';
import {
  buildAnalysisTable,
  isUnanalyzedWord,
  matchSpellings,
  mergeTallies,
  profilesRequest,
  tallyAnalyses,
  tallyProfiles,
} from '../../src/domain/analysisMemory.js';
import { readIgnoredTokens } from '../../src/domain/igtConfig.js';
import { executeProjectSetup } from '../../src/components/projects/setup/executeSetup.js';
import { readToken } from '../fixtures.js';

const client = new PlaidClient(
  process.env.PLAID_CORE_URL || 'http://localhost:8085',
  readToken().token,
);
const roleOf = (l) => l?.config?.plaid?.role;
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${ok || !detail ? '' : `  ${detail}`}`);
  if (!ok) failures++;
};

const name = `analysis-profiles ${Date.now()}`;
const setup = await executeProjectSetup({
  client,
  isNewProject: true,
  resumeProjectId: null,
  setupData: {
    basicInfo: { projectName: name },
    orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
    fields: {
      fields: [
        { name: 'Gloss', scope: 'Morpheme', isCustom: true },
        { name: 'Note', scope: 'Morpheme', isCustom: true },
        { name: 'Part of Speech', scope: 'Word', isCustom: true },
      ],
      ignoredTokens: {
        mode: 'unicode-punctuation',
        unicodePunctuationExceptions: [],
        explicitIgnoredTokens: [],
      },
    },
    vocabulary: {
      vocabularies: [
        { id: 'new-1', name: `${name} Lexicon`, enabled: true, isCustom: true },
        { id: 'new-2', name: `${name} Affixes`, enabled: true, isCustom: true },
      ],
    },
    documentMetadata: { enabledFields: [] },
  },
});
if (setup.failures.length) throw new Error(setup.failures.join('; '));
const PID = setup.projectId;
const [V1, V2] = setup.resources.vocabularies.map((v) => v.id);
try {
  const project = await client.projects.get(PID);
  const textLayer = project.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layerOf = (role) => textLayer.tokenLayers.find((l) => roleOf(l) === role);
  const L = {
    s: layerOf(ROLES.SENTENCE).id,
    w: layerOf(ROLES.WORD).id,
    m: layerOf(ROLES.MORPHEME).id,
  };
  const field = (layer, fname) =>
    textLayer.tokenLayers.find((l) => l.id === layer).spanLayers.find((s) => s.name === fname).id;
  const F = {
    gloss: field(L.m, 'Gloss'),
    note: field(L.m, 'Note'),
    pos: field(L.w, 'Part of Speech'),
  };
  const item = async (v, form, metadata) => (await client.vocabItems.create(v, form, metadata)).id;
  const I = {
    ka: await item(V1, 'ka', { morphType: 'root' }),
    head: await item(V2, 'ka', { morphType: 'stem' }),
  };
  I.sense = await item(V2, 'ka', { parent: I.head, senseOrder: 1 });

  // A document of `body`: one sentence, a word between spaces (punctuation a
  // word too, which the ignore rule drops), no morphemes. Returns its words.
  const mkdoc = async (docName, body) => {
    const d = await client.documents.create(PID, docName);
    const text = await client.texts.create(textLayer.id, d.id, body);
    // The server stores the text composed (NFC), and offsets count its code
    // points.
    const stored = body.normalize('NFC');
    const cps = [...stored];
    const words = [];
    for (let i = 0; i < cps.length; ) {
      while (i < cps.length && cps[i] === ' ') i++;
      if (i >= cps.length) break;
      const begin = i;
      while (i < cps.length && cps[i] !== ' ') i++;
      words.push({ begin, end: i, form: cps.slice(begin, i).join('') });
    }
    await client.tokens.bulkCreate([
      { tokenLayerId: L.s, text: text.id, begin: 0, end: cpLength(stored) },
    ]);
    const made = await client.tokens.bulkCreate(
      words.map(({ begin, end }) => ({ tokenLayerId: L.w, text: text.id, begin, end })),
    );
    return { id: d.id, text: text.id, words: words.map((w, i) => ({ ...w, id: made.ids[i] })) };
  };
  const morph = async (doc, w, precedence, metadata = {}, extent = [w.begin, w.end]) =>
    (
      await client.tokens.create(
        L.m,
        doc.text,
        extent[0],
        extent[1],
        precedence ?? undefined,
        metadata,
      )
    ).id;
  const gloss = (m, value, metadata) => client.spans.create(F.gloss, [m], value, metadata);
  const at = (doc, form, i = 0) => doc.words.filter((w) => w.form === form)[i];

  // kai as ka-i three times (once made in the other order), the stem linked
  // and glossed by a confirmed machine, the word tagged; a fourth ka-i
  // glossed differently; tolu glossed by a machine alone, never counted.
  const A = await mkdoc('A', 'kai tolu kai , kai kai');
  for (const [i, reverse] of [
    [0, false],
    [1, true],
    [2, false],
  ]) {
    const w = at(A, 'kai', i);
    const make = async (k) =>
      k === 1 ? morph(A, w, 1, { form: 'ka' }) : morph(A, w, 2, { form: 'i', morphType: 'suffix' });
    const [ka, suffix] = reverse
      ? [await make(2), await make(1)].reverse()
      : [await make(1), await make(2)];
    await gloss(ka, 'go', { ...stampInferred('model:x'), provConfirmed: true });
    await gloss(suffix, 'PRS');
    await client.vocabLinks.create(I.ka, [ka]);
    await client.spans.create(F.pos, [w.id], 'V');
  }
  {
    const w = at(A, 'kai', 3);
    await gloss(await morph(A, w, 1, { form: 'ka' }), 'walk');
  }
  await gloss(await morph(A, at(A, 'tolu'), 1), 'one', stampInferred('model:x'));

  // Kai with its form stored null and no precedence; tolu a contributor's;
  // pʰá sent decomposed, which the server stores composed; 𝒙ab past an
  // astral letter.
  const B = await mkdoc('B', 'Kai tolu pʰa\u0301 𝒙ab');
  {
    const m = await morph(B, at(B, 'Kai'), null, { form: null, morphType: 'root' });
    await gloss(m, 'go.one');
    await gloss(await morph(B, at(B, 'tolu'), 1), 'one', { prov: 'contributed' });
    await gloss(await morph(B, at(B, 'pʰá'), 1), 'up');
    const x = at(B, '𝒙ab');
    await gloss(await morph(B, x, 1, { form: '𝒙a' }), 'thing');
    await morph(B, x, 2, { form: 'b' });
  }

  // kai linked in the second vocabulary to a sense typed by its headword,
  // after a typed "=" a clitic with a note; a morpheme hand-typed but
  // unlinked. (The layer's rules hold a token to one link and one gloss, and
  // a morpheme to its word's extent.)
  const C = await mkdoc('C', 'kai kai tolu');
  {
    const c = await morph(C, at(C, 'kai'), 1, {
      equalsBefore: true,
      morphType: 'enclitic',
      morphTypeFromEquals: 'enclitic',
    });
    await gloss(c, 'go');
    await client.spans.create(F.note, [c], 'aside');
    await client.vocabLinks.create(I.sense, [c]);
    const t = await morph(C, at(C, 'tolu'), 1, { form: 'tol' });
    await client.tokens.patchMetadata(t, metadataOps({ morphType: 'root' }));
  }

  // Spans and links over two tokens: mesa tagged N by one span over both
  // words and joined by a multi-word expression, which is neither word's own
  // link; sol's morphemes glossed by one span over both. Each word counts
  // the span, as a document read shows it on each.
  const D = await mkdoc('D', 'mesa mesa sol sol');
  {
    const [m1, m2] = [at(D, 'mesa', 0).id, at(D, 'mesa', 1).id];
    await client.spans.create(F.pos, [m1, m2], 'N');
    await client.vocabLinks.create(I.ka, [m1, m2]);
    const s1 = await morph(D, at(D, 'sol', 0), 1);
    const s2 = await morph(D, at(D, 'sol', 1), 1);
    await client.spans.create(F.gloss, [s1, s2], 'SUN');
  }

  // The open document: nothing analyzed.
  const O = await mkdoc('Open', 'kai Kai tolu pʰá 𝒙ab KAI mesa sol');
  const open = await IgtDocument.load(client, { projectId: PID, documentId: O.id });
  const info = open.layerInfo;
  const ignored = readIgnoredTokens(info.primaryTokenLayer.config);
  const forms = new Set();
  for (const s of open.sentences)
    for (const t of s.tokens) if (isUnanalyzedWord(t, ignored)) forms.add(t.content);
  const spellings = matchSpellings(forms);

  // The new source: one read.
  const request = profilesRequest(info, spellings, O.id);
  const answer = await client.tokenLayers.profiles(
    request.tokenLayerId,
    request.values,
    request.options,
  );
  check(answer.truncated === false, 'the answer is whole');
  const fromProfiles = tallyProfiles(new Map(), answer.profiles, {
    layerInfo: info,
    vocabularies: open.vocabularies,
    ignoredCfg: ignored,
  });

  // The old source: every other document read whole.
  const others = (await client.projects.listDocuments(PID)).filter((d) => d.id !== O.id);
  const whole = mergeTallies(
    ...(await Promise.all(
      others.map(async (d) => {
        const raw = await client.documents.get(d.id, true);
        const source = new IgtDocument({
          raw,
          vocabularies: rebaseVocabLinks(open.vocabularies),
          client,
        });
        return tallyAnalyses(new Map(), source.sentences, ignored);
      }),
    )),
  );
  for (const form of [...whole.keys()]) if (!spellings.includes(form)) whole.delete(form);

  const flat = (tally) =>
    JSON.stringify(
      [...tally]
        .map(([form, bySig]) => [
          form,
          [...bySig].map(([sig, e]) => [sig, e.count, e.analysis]).sort(),
        ])
        .sort(),
    );
  check(
    flat(fromProfiles) === flat(whole),
    'the profiles tally equals the whole-document tally',
    `\n  profiles ${flat(fromProfiles)}\n  whole    ${flat(whole)}`,
  );
  const count = (tally, form) => [...(tally.get(form)?.values() || [])].map((e) => e.count).sort();
  check(
    JSON.stringify(count(whole, 'kai')) === '[1,1,3]',
    'kai: ka-i three times, walk once, the clitic once',
    JSON.stringify(count(whole, 'kai')),
  );
  check(JSON.stringify(count(whole, 'Kai')) === '[1]', 'Kai once');
  check(
    JSON.stringify(count(whole, 'tolu')) === '[1,1]',
    'tolu: the contributor’s and the hand-typed root, not the machine’s',
    JSON.stringify(count(whole, 'tolu')),
  );
  check(JSON.stringify(count(whole, 'pʰá')) === '[1]', 'pʰá once');
  check(JSON.stringify(count(whole, '𝒙ab')) === '[1]', '𝒙ab once');
  check(JSON.stringify(count(whole, 'mesa')) === '[2]', 'mesa twice, by the span over both');
  check(JSON.stringify(count(whole, 'sol')) === '[2]', 'sol twice, by the gloss over both');

  // And the grid's source gives the same table.
  await openAnalysisSources(open);
  check(analysisSourcesStatus(open) === 'ready', 'the grid’s read is ready');
  const local = tallyAnalyses(new Map(), open.sentences, ignored);
  const expected = buildAnalysisTable(mergeTallies(whole, local));
  const got = analysisTable(open, ignored);
  const tableOf = (t) => JSON.stringify([...t].map(([f, e]) => [f, e.sig, e.contested]).sort());
  check(tableOf(got) === tableOf(expected), 'the grid’s table is the whole-document one');
} finally {
  await client.projects.delete(PID).catch(() => {});
  for (const v of [V1, V2]) await client.vocabLayers.delete(v).catch(() => {});
}
console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);

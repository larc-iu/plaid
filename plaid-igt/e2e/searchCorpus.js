// A small made-up project for the search specs: words and morphemes over a few
// letters, so that patterns written at random find something, with every state
// a search reads: morphemes with a form of their own, alone in their word
// without one, and beside others without one, ignored tokens, empty values,
// each provenance, and entries linked to words and to morphemes. What it
// answers is also what searchOracle.js reads.

import { initLayers, resolveLayers } from './fixtureProject.js';

/** Numbers from a seed, the same every run (mulberry32). */
export const seeded = (seed) => {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p) => next() < p,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
  };
};

export const FORMS = ['ka', 'Ka', 'ba', 'kaba', 'ŋá', '?a', 'a/b'];
export const GLOSSES = ['-NEG', '-PST', 'go', 'dog'];
export const POS = ['v', 'n', 'V'];
export const GENRES = ['story', 'talk'];

const provenance = (rnd) =>
  rnd.pick([
    undefined,
    undefined,
    { prov: 'service', provSource: 'test' },
    { prov: 'inference', provConfirmed: true },
    { prov: 'contributed' },
    { prov: 'contributed', provConfirmed: true },
  ]);

export async function createSearchCorpus(client, { name, seed = 7, documents = 3, sentences = 8 }) {
  const rnd = seeded(seed);
  const { id: projectId } = await client.projects.create(name);
  await initLayers(client, projectId);
  const bare = await client.projects.get(projectId);
  const layers = resolveLayers(bare);
  await client.projects.setConfig(projectId, 'igt', 'documentMetadata', [{ name: 'Genre' }]);
  const spanLayers = bare.textLayers.flatMap((t) => t.tokenLayers).flatMap((t) => t.spanLayers);
  const layerNamed = (n) => spanLayers.find((l) => l.name === n).id;

  const vocab = await client.vocabLayers.create(projectId, 'Lexicon');
  const entryForms = ['ka', 'ba', 'ka', 'kaba'];
  const entryIds = (
    await client.vocabItems.bulkCreate(entryForms.map((form) => ({ vocabLayerId: vocab.id, form })))
  ).ids;
  const entries = entryForms.map((form, i) => ({ id: entryIds[i], form }));

  const out = [];
  for (let d = 0; d < documents; d += 1) {
    const doc = {
      name: `Doc ${String.fromCharCode(65 + d)}`,
      metadata: d < 2 ? { Genre: GENRES[d] } : {},
      sentences: [],
    };
    let body = '';
    const spans = [];
    const links = [];
    const fields = (at, unit, choices) => {
      const held = {};
      for (const [field, values, p] of choices) {
        if (!rnd.chance(p)) continue;
        const value = rnd.chance(0.1) ? '' : rnd.pick(values);
        const metadata = provenance(rnd);
        held[field] = { value, metadata };
        spans.push({ layer: layerNamed(field), on: at, value, metadata });
      }
      return held;
    };
    const linkTo = (at) => {
      if (!rnd.chance(0.35)) return [];
      const entry = rnd.pick(entries);
      const metadata = provenance(rnd);
      links.push({ on: at, entry, metadata });
      return [{ entry, metadata }];
    };
    for (let s = 0; s < sentences; s += 1) {
      const sentence = { begin: body.length, words: [] };
      sentence.fields = fields(sentence, 's', [['Translation', ['a dog', 'no dog', 'Go'], 0.8]]);
      const n = rnd.int(1, 5);
      for (let w = 0; w < n; w += 1) {
        const ignored = rnd.chance(0.12);
        const surface = ignored ? rnd.pick([',', '.']) : rnd.pick(FORMS);
        const word = { begin: body.length, surface, ignored, morphemes: [] };
        body += surface;
        word.end = body.length;
        body += ' ';
        word.metadata = provenance(rnd);
        word.fields = fields(word, 'w', [['Part of Speech', POS, 0.7]]);
        word.links = linkTo(word);
        const many = ignored ? 0 : rnd.pick([1, 1, 2, 3, 0]);
        for (let m = 0; m < many; m += 1) {
          const morpheme = { begin: word.begin, end: word.end, precedence: m + 1 };
          morpheme.form = rnd.chance(0.75) ? rnd.pick(FORMS) : null;
          morpheme.metadata = provenance(rnd);
          morpheme.fields = fields(morpheme, 'm', [['Gloss', GLOSSES, 0.75]]);
          morpheme.links = linkTo(morpheme);
          word.morphemes.push(morpheme);
        }
        sentence.words.push(word);
      }
      sentence.end = body.length;
      doc.sentences.push(sentence);
    }
    const made = await client.documents.create(projectId, doc.name, doc.metadata);
    doc.id = made.id;
    const text = await client.texts.create(layers.textLayerId, doc.id, body);
    const add = async (tokenLayerId, list) => {
      const { ids } = await client.tokens.bulkCreate(
        list.map((x) => ({
          tokenLayerId,
          text: text.id,
          begin: x.begin,
          end: x.end,
          ...(x.precedence ? { precedence: x.precedence } : {}),
          metadata: { ...x.metadata, ...(x.form ? { form: x.form } : {}) },
        })),
      );
      list.forEach((x, i) => {
        x.id = ids[i];
      });
    };
    const words = doc.sentences.flatMap((s) => s.words);
    await add(layers.sentenceLayerId, doc.sentences);
    await add(layers.wordLayerId, words);
    await add(
      layers.morphemeLayerId,
      words.flatMap((w) => w.morphemes),
    );
    for (const layer of new Set(spans.map((x) => x.layer)))
      await client.spans.bulkCreate(
        spans
          .filter((x) => x.layer === layer)
          .map((x) => ({
            spanLayerId: layer,
            tokens: [x.on.id],
            value: x.value,
            metadata: x.metadata ?? {},
          })),
      );
    await client.vocabLinks.bulkCreate(
      links.map((l) => ({
        vocabItem: l.entry.id,
        tokens: [l.on.id],
        metadata: l.metadata ?? {},
      })),
    );
    out.push(doc);
  }
  return { projectId, project: await client.projects.get(projectId), documents: out, entries };
}

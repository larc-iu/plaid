// The derivation keeps a sentence whose inputs did not change (derive.js
// `deriveSentences` with the bundle before), and the precedent fold keeps what
// a kept sentence decided (precedent.js). Here, after every step of seeded
// random edits (values, morpheme splits and merges, word and sentence splits
// and merges, links, multi-word expressions, entries, orthographies, changes
// read from the server, the word layer's settings, the text), the bundle the
// document derived step by step reads exactly as one derived from nothing, and
// so does its precedent fold. And an edit of one cell works out one sentence,
// not the document.
//
// Compared as strings, never with a deep equality (a failing deepEqual on a
// large structure diffs at a cost that has taken the machine down).

import { describe, it, expect } from 'vitest';
import { stampInferred } from '@larc-iu/plaid-client';
import { cloneRaw } from '@ui/domain/rawCopy.js';
import { buildRawDoc, makeFakeClient, makeIgtDoc } from './test-helpers.js';
import { deriveSentences } from './derive.js';
import { getIgtLayerInfo } from './layerInfo.js';
import { orthographyKey, readIgnoredTokens } from './igtConfig.js';
import { createTally, foldDocument } from './precedent.js';

const rng = (seed) => {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const SYL = ['ka', 'ti', 'mu', 'ra', 'lo', 'se', 'ni', 'po'];
const GLOSSES = ['DOG', 'go', '1SG', 'PST', 'PL', 'see'];
const TYPES = ['stem', 'suffix', 'prefix', 'enclitic', null];

// A document of `n` sentences: recurring forms, some words analyzed into
// morphemes, punctuation words the ignore rule leaves out, values on every
// kind of field, two orthographies, and a lexicon with homonyms, senses
// (which go by their headword's type), links from words and morphemes, and
// multi-word expressions, one of them over two sentences.
function makeDocument(seed, n = 8) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  let body = '';
  const sentences = [];
  const words = [];
  const morphemes = [];
  for (let si = 0; si < n; si++) {
    const sBegin = [...body].length;
    const count = 1 + Math.floor(r() * 5);
    for (let wi = 0; wi < count; wi++) {
      if (wi) body += ' ';
      if (wi && r() < 0.15) {
        const b = [...body].length;
        body += ',';
        words.push({ id: `w-${words.length + 1}`, begin: b, end: b + 1 });
        body += ' ';
      }
      const parts = [pick(SYL)];
      const nm = Math.floor(r() * 3);
      for (let k = 0; k < nm; k++) parts.push(pick(SYL.slice(0, 4)));
      const b = [...body].length;
      const id = `w-${words.length + 1}`;
      words.push({
        id,
        begin: b,
        end: b + parts.join('').length,
        metadata: r() < 0.3 ? { [orthographyKey('Old')]: 'o' + parts[0] } : {},
      });
      if (parts.length > 1 || r() < 0.4) {
        let at = b;
        parts.forEach((p, k) => {
          morphemes.push({
            id: `m-${morphemes.length + 1}`,
            text: 'text-1',
            begin: b,
            end: b + parts.join('').length,
            precedence: r() < 0.1 ? null : k + 1,
            metadata: { form: p, ...(r() < 0.2 ? { morphType: pick(TYPES.slice(0, 4)) } : {}) },
          });
          at += p.length;
        });
      }
      body += parts.join('');
    }
    body += '.';
    sentences.push({ id: `s-${si + 1}`, begin: sBegin, end: [...body].length });
    body += ' ';
  }
  body = body.trimEnd();
  for (let i = 0; i < sentences.length - 1; i++) sentences[i].end = sentences[i + 1].begin;
  sentences[sentences.length - 1].end = [...body].length;

  const raw = buildRawDoc({
    body,
    words,
    morphemes,
    sentences,
    wordFields: ['POS', 'Gloss'],
    morphFields: ['Gloss'],
    sentFields: ['Translation'],
    orthographies: [{ name: 'IPA' }, { name: 'Old' }],
  });
  const layers = raw.textLayers[0].tokenLayers;
  const wordL = layers.find((l) => l.id === 'wordL');
  const morphL = layers.find((l) => l.id === 'morphL');
  const sentL = layers.find((l) => l.id === 'sentL');
  wordL.config.plaid.ignoredTokens = { type: 'unicodePunctuation', whitelist: [], blacklist: [] };
  let sp = 0;
  const fill = (layer, ids, values, rate) => {
    for (const id of ids) {
      if (r() < rate) {
        layer.spans.push({
          id: `sp-${++sp}`,
          tokens: [id],
          value: pick(values),
          metadata: r() < 0.2 ? stampInferred('service:test', { prob: 0.5 }) : {},
        });
      }
    }
  };
  for (const l of wordL.spanLayers)
    fill(
      l,
      words.map((w) => w.id),
      GLOSSES,
      0.4,
    );
  for (const l of morphL.spanLayers)
    fill(
      l,
      morphemes.map((m) => m.id),
      GLOSSES,
      0.5,
    );
  for (const l of sentL.spanLayers)
    fill(
      l,
      sentences.map((s) => s.id),
      ['A dog.', 'Then.'],
      0.5,
    );

  const items = SYL.map((form, i) => ({
    id: `i-${i + 1}`,
    form,
    metadata: {
      gloss: pick(GLOSSES),
      ...(r() < 0.5 ? { morphType: pick(TYPES.slice(0, 4)) } : {}),
    },
  }));
  // Homonyms, and senses of the first entries, which carry no type of their own.
  items.push({ id: 'i-h1', form: SYL[0], metadata: { gloss: 'other' } });
  items.push({ id: 'i-s1', form: SYL[1], metadata: { parent: 'i-2', gloss: 'sense' } });
  items.push({ id: 'i-mwe', form: 'a b', metadata: { morphType: 'phrase' } });
  const formOf = (t) => [...body].slice(t.begin, t.end).join('');
  const links = [];
  for (const m of morphemes) {
    const own = items.filter((it) => it.form === m.metadata.form);
    if (own.length && r() < 0.5) {
      const it = pick(own);
      links.push({
        id: `l-${links.length + 1}`,
        tokens: [m.id],
        vocabItem: { id: it.id, form: it.form, metadata: it.metadata },
        metadata: r() < 0.3 ? stampInferred('service:test', { prob: 0.6 }) : {},
      });
    }
  }
  for (const w of words) {
    if (r() < 0.1 && formOf(w) !== ',') {
      const it = pick(items);
      links.push({
        id: `l-${links.length + 1}`,
        tokens: [w.id],
        vocabItem: { id: it.id, form: it.form },
        metadata: {},
      });
    }
  }
  const real = words.filter((w) => formOf(w) !== ',');
  for (let k = 0; k < 3 && real.length > 2; k++) {
    const at = Math.floor(r() * (real.length - 1));
    links.push({
      id: `l-mwe-${k}`,
      tokens: [real[at].id, real[at + 1].id],
      vocabItem: { id: 'i-mwe', form: 'a b' },
      metadata: {},
    });
  }
  const vocabularies = { v1: { id: 'v1', name: 'Lexicon', items, vocabLinks: links, config: {} } };
  return { raw, vocabularies };
}

// The bundle as text: the sentences, and the lookup maps by what they hold.
function bundleText(bundle) {
  const tokens = [];
  for (const [id, tok] of bundle.tokenLookup) tokens.push([id, tok.id, tok.begin]);
  const positions = [];
  for (const [id, map] of bundle.tokenPositionMaps) positions.push([id, ...map]);
  return JSON.stringify([
    bundle.sentences,
    bundle.sortedSentences.map((s) => s.id),
    tokens,
    positions,
    [...bundle.sentenceIndexLookup],
    [...bundle.sentenceLookup.keys()],
  ]);
}

// Where two texts first differ, in a few characters around it.
const firstDifference = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i}: ${a.slice(Math.max(0, i - 120), i + 80)} | ${b.slice(Math.max(0, i - 120), i + 80)}`;
};

// What the document shows, derived step by step, against the same derived
// from nothing. And every token the lookup finds is the one in its sentence.
function check(doc, where) {
  const bundle = doc._sentencesBundle();
  const fresh = deriveSentences(doc.raw, getIgtLayerInfo(doc.raw), doc.vocabularies);
  const a = bundleText(bundle);
  const b = bundleText(fresh);
  if (a !== b) throw new Error(`${where}: kept derivation differs ${firstDifference(a, b)}`);
  // The document's own precedent, folded from the sentences kept (whose
  // folds are kept with them, precedent.js), reads as folded from nothing.
  const fold = (sentences) => {
    const tally = foldDocument(createTally(), sentences, {
      wordFields: ['POS', 'Gloss'],
      morphFields: ['Gloss'],
      ignoredCfg: readIgnoredTokens(doc.layerInfo.primaryTokenLayer?.config),
    });
    return JSON.stringify([...tally].map(([k, counts]) => [k, [...counts]]));
  };
  const keptFold = fold(bundle.sentences);
  const freshFold = fold(fresh.sentences);
  if (keptFold !== freshFold) {
    throw new Error(`${where}: kept fold differs ${firstDifference(keptFold, freshFold)}`);
  }
  for (const s of bundle.sentences) {
    for (const t of s.tokens) {
      if (bundle.tokenLookup.get(t.id) !== t) throw new Error(`${where}: lookup of ${t.id}`);
    }
    if (bundle.sentenceLookup.get(s.id) !== s) throw new Error(`${where}: lookup of ${s.id}`);
  }
  freezeDerived(bundle.sentences);
  return bundle;
}

// The objects the derivation made, frozen: a kept sentence is handed out
// again, so nothing may write into one. The rows it holds from the document
// are left alone.
const frozen = new WeakSet();
function freezeDerived(sentences) {
  const freeze = (o) => {
    if (o && typeof o === 'object' && !frozen.has(o)) {
      frozen.add(o);
      Object.freeze(o);
    }
  };
  for (const s of sentences) {
    if (frozen.has(s)) continue;
    for (const t of s.tokens) {
      for (const m of t.morphemes) {
        freeze(m.annotations);
        freeze(m.vocabItem);
        freeze(m);
      }
      freeze(t.morphemes);
      freeze(t.annotations);
      freeze(t.orthographies);
      freeze(t.vocabItem);
      for (const p of t.mwePieces) freeze(p);
      freeze(t.mwePieces);
      freeze(t);
    }
    for (const e of s.mwes) {
      freeze(e.memberIdx);
      freeze(e.memberTokenIds);
      freeze(e.tokenIds);
      freeze(e.item);
      freeze(e);
    }
    s.pieces.forEach(freeze);
    freeze(s.pieces);
    freeze(s.tokens);
    freeze(s.mwes);
    freeze(s.annotations);
    freeze(s);
  }
}

const PROJECT = { id: 'proj-1', vocabs: [{ id: 'v1' }], config: { plaid: {} } };

// The server: what the next read of the document and of each vocabulary
// answers. A read of the document carries the links, as the real one does.
function serverOf(doc, opts) {
  const answer = (raw, vocabularies) => {
    const served = cloneRaw(raw);
    const morphL = served.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
    morphL.vocabs = Object.values(vocabularies).map((v) => ({
      id: v.id,
      name: v.name,
      vocabLinks: cloneRaw(v.vocabLinks || []),
    }));
    opts.reloadDoc = served;
    opts.vocabularies = Object.fromEntries(
      Object.values(vocabularies).map((v) => [
        v.id,
        {
          id: v.id,
          name: v.name,
          config: cloneRaw(v.config ?? {}),
          items: cloneRaw(v.items || []),
        },
      ]),
    );
  };
  return { answer, opts };
}

// One random step. Each names what it did, for the failure message.
function step(doc, server, r, n) {
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const sentences = doc.sentences;
  const s = pick(sentences);
  const words = s.tokens;
  const w = words.length ? pick(words) : null;
  const m = w ? pick(w.morphemes) : null;
  const value = () => (r() < 0.15 ? '' : pick(GLOSSES) + n);
  const items = doc.vocabularies.v1.items;
  const links = doc.vocabularies.v1.vocabLinks || [];
  const mwes = links.filter((l) => l.tokens.length > 1);
  const ops = [
    [5, 'morpheme value', () => m && doc.updateMorphemeSpan(m.id, 'Gloss', value())],
    [3, 'word value', () => w && doc.updateTokenSpan(w.id, pick(['POS', 'Gloss']), value())],
    [2, 'sentence value', () => doc.updateSentenceSpan(s.id, 'Translation', value())],
    [2, 'orthography', () => w && doc.updateOrthography(w.id, 'Old', value())],
    [
      2,
      'split morpheme',
      () => {
        const form = m?.content ?? '';
        if (!m || form.length < 2) return null;
        const at = 1 + Math.floor(r() * (form.length - 1));
        return doc.splitMorpheme(m.id, form.slice(0, at), form.slice(at), pick(['-', '=']));
      },
    ],
    [2, 'merge morphemes', () => m && doc.mergeMorphemes(m.id)],
    [1, 'morpheme type', () => m && doc.setMorphemeType(m.id, pick(TYPES))],
    [
      1,
      'merge words',
      () => {
        const i = words.indexOf(w);
        return i >= 0 && i + 1 < words.length && doc.mergeTokens([w.id, words[i + 1].id]);
      },
    ],
    [
      1,
      'split word',
      () =>
        w &&
        w.end - w.begin > 1 &&
        doc.splitToken(w.id, 1 + Math.floor(r() * (w.end - w.begin - 1))),
    ],
    [1, 'delete word', () => w && words.length > 1 && doc.deleteToken(w.id)],
    [1, 'merge sentence', () => s !== sentences[0] && doc.mergeSentence(s.id)],
    [1, 'split sentence', () => w && w !== words[0] && doc.splitSentence(w.begin)],
    [3, 'link', () => m && doc.linkVocab(m.id, pick(items).id)],
    [1, 'link word', () => w && doc.linkVocab(w.id, pick(items).id)],
    [2, 'unlink', () => m?.vocabItem && doc.unlinkVocab(m.id)],
    [1, 'entry type', () => doc.setVocabItemMorphType('v1', pick(items).id, pick(TYPES))],
    [1, 'new entry', () => m && doc.createAndLinkVocabItem(m.id, 'v1', 'n' + n, { gloss: 'NEW' })],
    [
      1,
      'make MWE',
      () => {
        const i = words.indexOf(w);
        return i >= 0 && i + 1 < words.length && doc.linkMwe([w.id, words[i + 1].id], 'i-mwe');
      },
    ],
    [
      1,
      'MWE members',
      () => {
        const l = mwes.length ? pick(mwes) : null;
        const i = words.indexOf(w);
        return (
          l && i >= 0 && i + 1 < words.length && doc.setMweMembers(l.id, [w.id, words[i + 1].id])
        );
      },
    ],
    [1, 'unlink MWE', () => mwes.length && doc.unlinkMwe(pick(mwes).id)],
    [
      4,
      'change read from the server',
      () => {
        const raw = cloneRaw(doc.raw);
        const vocabularies = cloneRaw(doc.vocabularies);
        const layers = raw.textLayers[0].tokenLayers;
        const spans = layers.flatMap((l) => l.spanLayers).flatMap((l) => l.spans);
        const kind = pick([
          'value',
          'value',
          'drop',
          'link',
          'unlink',
          'entry',
          'settings',
          'orthographies',
          'text',
          'none',
        ]);
        if (kind === 'value' && spans.length) pick(spans).value = 'remote' + n;
        if (kind === 'drop') {
          const l = pick(layers.flatMap((x) => x.spanLayers));
          l.spans.splice(Math.floor(r() * l.spans.length), 1);
        }
        const v = vocabularies.v1;
        const morphs = layers.find((l) => l.id === 'morphL').tokens;
        if (kind === 'link' && morphs.length) {
          const it = pick(v.items);
          v.vocabLinks.push({
            id: `l-r${n}`,
            tokens: [pick(morphs).id],
            vocabItem: { id: it.id, form: it.form },
            metadata: {},
          });
        }
        if (kind === 'unlink' && v.vocabLinks.length)
          v.vocabLinks.splice(Math.floor(r() * v.vocabLinks.length), 1);
        if (kind === 'entry') {
          const it = pick(v.items);
          it.form = it.form + 'x';
          it.metadata = { ...it.metadata, morphType: pick(TYPES.slice(0, 4)) };
        }
        if (kind === 'orthographies') {
          const wordL = layers.find((l) => l.id === 'wordL');
          wordL.config.igt.orthographies =
            r() < 0.5 ? [{ name: 'Old' }] : [{ name: 'IPA' }, { name: 'Old' }];
        }
        if (kind === 'text') {
          // A letter respelled elsewhere: the text changes, no token moves.
          const text = raw.textLayers[0].text;
          const chars = [...text.body];
          const at = Math.floor(r() * chars.length);
          if (/\p{L}/u.test(chars[at])) chars[at] = pick(['a', 'e', 'o']);
          text.body = chars.join('');
        }
        if (kind === 'settings') {
          const wordL = layers.find((l) => l.id === 'wordL');
          wordL.config.plaid.ignoredTokens =
            r() < 0.5 ? null : { type: 'unicodePunctuation', whitelist: [], blacklist: [] };
        }
        server.answer(raw, vocabularies);
        return doc.reload();
      },
    ],
  ];
  const total = ops.reduce((a, [w8]) => a + w8, 0);
  let x = r() * total;
  for (const [w8, name, run] of ops) {
    x -= w8;
    if (x <= 0) return { name, run };
  }
  return { name: ops[0][1], run: ops[0][2] };
}

describe('deriving a document sentence by sentence', () => {
  const SEEDS = Number(process.env.DERIVE_SEEDS || 24);
  const STEPS = Number(process.env.DERIVE_STEPS || 60);
  for (let seed = 1; seed <= SEEDS; seed++) {
    it(`equals deriving it from nothing after every step (seed ${seed})`, async () => {
      const r = rng(seed * 7919);
      const { raw, vocabularies } = makeDocument(seed, 4 + (seed % 9));
      const opts = { project: PROJECT };
      const client = makeFakeClient(opts);
      const doc = makeIgtDoc({ raw, vocabularies, client, project: PROJECT });
      doc.onError = () => {};
      const server = serverOf(doc, opts);
      server.answer(doc.raw, doc.vocabularies);
      let changed = 0;
      check(doc, `seed ${seed} start`);
      for (let n = 1; n <= STEPS; n++) {
        const { name, run } = step(doc, server, r, n);
        const before = doc.dataVersion;
        let pending;
        try {
          pending = run();
        } catch (err) {
          throw new Error(`seed ${seed} step ${n} (${name}) threw: ${err.message}`);
        }
        // As it shows at once, and once the server has answered.
        check(doc, `seed ${seed} step ${n} (${name}, shown)`);
        await pending;
        await doc.whenSaved();
        check(doc, `seed ${seed} step ${n} (${name}, answered)`);
        if (doc.dataVersion !== before) changed++;
        // The server holds what the page wrote: a read the page makes of its
        // own accord (after a refusal) reads it.
        server.answer(doc.raw, doc.vocabularies);
      }
      // The steps did change the document, most of them.
      expect(changed).toBeGreaterThan(STEPS / 3);
    });
  }
});

describe('what an edit works out again', () => {
  const setup = () => {
    const { raw, vocabularies } = makeDocument(5, 30);
    const opts = { project: PROJECT };
    const doc = makeIgtDoc({ raw, vocabularies, client: makeFakeClient(opts), project: PROJECT });
    const server = serverOf(doc, opts);
    server.answer(doc.raw, doc.vocabularies);
    return { doc, opts, server };
  };
  // How many sentences the edit worked out, and whether every other one is
  // the object it was.
  const afterEdit = async (doc, edit) => {
    const before = doc.sentences;
    await edit();
    await doc.whenSaved();
    const bundle = doc._sentencesBundle();
    const kept = bundle.sentences.filter((s) => before.includes(s)).length;
    return { rederived: bundle.rederived, kept, total: bundle.sentences.length };
  };

  it('a value in one cell works out its sentence only', async () => {
    const { doc } = setup();
    const m = doc.sentences[7].tokens[0].morphemes[0];
    const out = await afterEdit(doc, () => doc.updateMorphemeSpan(m.id, 'Gloss', 'CHANGED'));
    expect(out).toEqual({ rederived: 1, kept: 29, total: 30 });
  });

  it('a value on a word or a sentence works out its sentence only', async () => {
    const { doc } = setup();
    const w = doc.sentences[3].tokens[0];
    expect(await afterEdit(doc, () => doc.updateTokenSpan(w.id, 'POS', 'N'))).toMatchObject({
      rederived: 1,
    });
    const s = doc.sentences[12];
    expect(
      await afterEdit(doc, () => doc.updateSentenceSpan(s.id, 'Translation', 'x')),
    ).toMatchObject({
      rederived: 1,
    });
  });

  it('a link works out its sentence only', async () => {
    const { doc } = setup();
    const m = doc.sentences[9].tokens[0].morphemes[0];
    expect(await afterEdit(doc, () => doc.linkVocab(m.id, 'i-3'))).toMatchObject({
      rederived: 1,
      kept: 29,
    });
  });

  it('an entry worked on works out the sentences linked to it only', async () => {
    const { doc } = setup();
    const linked = new Set();
    doc.sentences.forEach((s) =>
      s.tokens.forEach((t) =>
        t.morphemes.forEach((m) => m.vocabItem?.id === 'i-4' && linked.add(s.id)),
      ),
    );
    const out = await afterEdit(doc, () => doc.setVocabItemMorphType('v1', 'i-4', 'prefix'));
    expect(out.rederived).toBe(linked.size);
    expect(out.kept).toBe(30 - linked.size);
  });

  it('a read of the document that brings nothing new works out nothing', async () => {
    const { doc, server } = setup();
    server.answer(doc.raw, doc.vocabularies);
    expect(await afterEdit(doc, () => doc.reload())).toEqual({ rederived: 0, kept: 30, total: 30 });
  });

  it('a value changed elsewhere works out the sentence it is in', async () => {
    const { doc, server } = setup();
    const raw = cloneRaw(doc.raw);
    const span = raw.textLayers[0].tokenLayers.find((l) => l.id === 'sentL').spanLayers[0].spans[0];
    span.value = 'changed elsewhere';
    server.answer(raw, doc.vocabularies);
    expect(await afterEdit(doc, () => doc.reload())).toMatchObject({ rederived: 1, kept: 29 });
  });

  it('a change to the word layer settings works out every sentence', async () => {
    const { doc, server } = setup();
    const raw = cloneRaw(doc.raw);
    raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL').config.plaid.ignoredTokens = null;
    server.answer(raw, doc.vocabularies);
    expect(await afterEdit(doc, () => doc.reload())).toMatchObject({ rederived: 30, kept: 0 });
  });
});

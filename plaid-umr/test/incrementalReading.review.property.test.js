// Review of the incremental reading (REV-UMRINCR): the property test of
// incrementalReading.property.test.js run with the edits it does not make,
// each held to a fresh document after every step. Another app's word split
// and join, text typed at a sentence's start and text deleted; a morpheme
// layer with forms, links to entries and entry types read from the lexicon;
// morpheme and sentence gloss layers in the gloss lines; a coreference
// relation between the first and the last sentence; a node anchored in two
// sentences; a node recorded to another sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUmrFile } from '../src/domain/format/umrFile.js';
import { planImport } from '../src/domain/umrImport.js';
import { UmrDocument } from '../src/domain/UmrDocument.js';
import { toUmrSentences } from '../src/domain/sentenceGraph.js';
import { rawFromPlan } from './rawFromPlan.js';
import { recordingClient } from './recordingClient.js';
import {
  layersOf,
  mergeSentence,
  splitSentenceAt,
  deleteWord,
  respell,
  sentencesOf,
  wordsOf,
  splitWord,
  mergeWords,
  typeAtSentenceStart,
  deleteText,
} from './igtEdits.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'umr');
const FILES = [
  'english_umr-0001.umr',
  'chinese_tlp_chapter2.umr',
  'arapaho_umr-0001.umr',
  'sanapana_umr-0001.umr',
  'kukama_umr-0001.umr',
  'navajo_umr-0001.umr',
  'portuguese_umr-0001.umr',
];
const PARSED = new Map(
  FILES.map((f) => [f, parseUmrFile(fs.readFileSync(path.join(DIR, f), 'utf8')).sentences]),
);

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Plain data in one form: maps and sets as lists, keys sorted.
const canon = (value) =>
  JSON.stringify(value, (_, x) => {
    if (x instanceof Map) return { map: [...x] };
    if (x instanceof Set) return { set: [...x] };
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      return Object.fromEntries(
        Object.keys(x)
          .sort()
          .map((k) => [k, x[k]]),
      );
    }
    return x;
  });

// Where two strings first differ, in a few hundred characters.
const firstDifference = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `at ${i} of ${a.length}/${b.length}:\n  kept:  ${a.slice(Math.max(0, i - 120), i + 120)}\n  fresh: ${b.slice(Math.max(0, i - 120), i + 120)}`;
};

const same = (what, kept, fresh, trail) => {
  const a = canon(kept);
  const b = canon(fresh);
  if (a !== b) assert.fail(`${what} differs ${firstDifference(a, b)}\n${trail()}`);
};

// What a sentence shows of the rest of the document, as the canvas reads it:
// the sentence whole, the name, concept, sentence and chain of each node in
// another sentence its relations reach, and the size of each chain its nodes
// are in (the rule keepUnchangedSentences kept sentences by).
function shownKey(s, { nodesById, chains }) {
  const own = new Set(s.nodes.map((n) => n.id));
  const far = new Map();
  const note = (id) => {
    if (own.has(id) || far.has(id)) return;
    const n = nodesById.get(id);
    far.set(id, n ? [n.var, n.concept, n.sentence, n.constant, n.chain] : null);
  };
  s.nodes.forEach((n) => {
    n.in.forEach((e) => note(e.source));
    n.out.forEach((e) => note(e.target));
    [...n.docIn, ...n.docOut].forEach((t) => {
      note(t.source);
      note(t.target);
    });
  });
  s.triples.forEach((t) => {
    note(t.source);
    note(t.target);
  });
  const { edges: _edges, roots, ...rest } = s;
  const chainSizes = s.nodes.map((n) => (n.chain == null ? null : chains[n.chain]?.nodes.length));
  return canon([rest, roots.map((r) => r.id), [...far].sort(), chainSizes]);
}

// A slice of a corpus as a document of its own: its sentences numbered by
// the file (an excerpt keeps its numbers), triples naming a sentence left
// out held on its record.
function sliceOf(rand) {
  const parsed = PARSED.get(FILES[Math.floor(rand() * FILES.length)]);
  const size = 3 + Math.floor(rand() * 4);
  const from = Math.floor(rand() * Math.max(1, parsed.length - size));
  const raw = rawFromPlan(planImport(parsed.slice(from, from + size), []));
  // Half the documents also have a word gloss layer, as IGT makes one, which
  // the project's gloss lines read.
  if (rand() < 0.5) {
    const words = layersOf(raw).word;
    words.spanLayers.push({
      id: 'gloss',
      config: { igt: { scope: 'word' } },
      spans: words.tokens
        .filter(() => rand() < 0.6)
        .map((w, i) => ({ id: `g${i}`, tokens: [w.id], value: `gloss${i}` })),
    });
  }
  addMorphemes(raw, rand);
  return raw;
}

// A morpheme layer under the words, as IGT makes one: one or two morphemes
// per word, each over the whole word with its form in metadata, some linked
// to an entry; a morpheme gloss layer and a sentence translation layer.
let mseq = 0;
function addMorphemes(raw, rand) {
  const L = layersOf(raw);
  const body = [...raw.textLayers[0].text.body];
  const tokens = [];
  L.word.tokens.forEach((w) => {
    const text = body.slice(w.begin, w.end).join('');
    const n = text.length > 3 && rand() < 0.5 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      tokens.push({
        id: `m${++mseq}`,
        begin: w.begin,
        end: w.end,
        precedence: k,
        metadata: { form: n === 1 ? text : k ? text.slice(2) : text.slice(0, 2) },
      });
    }
  });
  const links = tokens
    .filter(() => rand() < 0.4)
    .map((m, i) => ({ id: `l${++mseq}`, tokens: [m.id], vocabItem: { id: ENTRIES[i % 3] } }));
  raw.textLayers[0].tokenLayers.push({
    id: 'morphemes',
    config: { plaid: { role: 'morpheme' } },
    parentTokenLayer: L.word.id,
    tokens,
    vocabs: [{ id: 'v1', vocabLinks: links }],
    spanLayers: [
      {
        id: 'mgloss',
        config: { igt: { scope: 'morpheme' } },
        spans: tokens
          .filter(() => rand() < 0.6)
          .map((m) => ({ id: `mg${++mseq}`, tokens: [m.id], value: `MG${mseq}` })),
      },
    ],
  });
  L.sentence.spanLayers.push({
    id: 'translation',
    config: { igt: { scope: 'sentence', sentenceRole: 'translation' } },
    spans: L.sentence.tokens
      .filter(() => rand() < 0.7)
      .map((s) => ({ id: `tr${++mseq}`, tokens: [s.id], value: `a translation ${mseq}` })),
  });
}
const ENTRIES = ['e1', 'e2', 'e3'];
const TYPES = ['prefix', 'suffix', 'stem', 'enclitic', 'proclitic'];
const lexiconWith = (rand) => ({
  byId: new Map(),
  vocabOf: new Map(),
  entryTypes: new Map(ENTRIES.map((e) => [e, pick(rand, TYPES)])),
});

// The gloss lines a project may set: the layer's, the stored ones, both.
const MAPPINGS = [
  null,
  [{ header: 'word-gloss', lang: 'en', source: 'layer:gloss' }],
  [{ header: 'word-gloss', lang: 'en', source: 'layer:gloss' }, { source: 'stored' }],
  [
    { header: 'morphemes', source: 'morphemes' },
    { header: 'morpheme-gloss', lang: 'en', source: 'layer:mgloss' },
    { header: 'sentence-gloss', lang: 'en', source: 'layer:translation' },
  ],
  [
    { header: 'morphemes', source: 'morphemes' },
    { header: 'word-gloss', lang: 'en', source: 'layer:gloss' },
    { header: 'morpheme-gloss', lang: 'en', source: 'layer:mgloss' },
    { source: 'stored' },
  ],
];
const projectWith = (ilg) => ({ id: 'p', config: ilg ? { umr: { ilg } } : {} });

const pick = (rand, list) => (list.length ? list[Math.floor(rand() * list.length)] : null);
const ROLES = [':ARG0', ':ARG1', ':ARG2', ':mod', ':manner', ':time', ':place', ':op1'];
const CONCEPTS = ['thing', 'person', 'say-01', 'go-02', 'and', 'have-91', 'dog', 'ébrio'];
const ATTRS = [
  { rel: ':polarity', value: '-' },
  { rel: ':aspect', value: 'state' },
  { rel: ':quant', value: '3' },
  { rel: ':wiki', value: '"Q42"' },
  { rel: ':modal-strength', value: 'full-affirmative' },
  { rel: ':refer-person', value: '3rd' },
];
const TEMPORAL = [':before', ':after', ':overlap', ':contained', ':depends-on'];
const COREF = [':same-entity', ':same-event', ':subset-of'];
const MODAL = [':full-affirmative', ':partial-affirmative', ':neutral-negative'];

const morphLayerOf = (raw) => raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphemes');
const morphemesOf = (raw) => morphLayerOf(raw)?.tokens ?? [];
const nodesOf = (doc) => doc.graph.sentences.flatMap((s) => s.nodes);
const edgesOf = (doc) => doc.graph.sentences.flatMap((s) => s.edges);
const triplesOf = (doc) => [
  ...new Map(doc.graph.sentences.flatMap((s) => s.triples.map((t) => [t.id, t]))).values(),
];

// The canvas's edits, each through the document's own mutation.
const EDITS = {
  concept: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    return n && doc.setConcept(n.id, pick(r, CONCEPTS));
  },
  variable: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    const other = pick(r, nodesOf(doc));
    // A free name, or one another node has (refused or read apart).
    return n && doc.setVariable(n.id, r() < 0.5 ? `${n.var}x` : other.var);
  },
  attrs: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    if (!n) return null;
    const attrs = n.attrs.map(({ rel, value }) => ({ rel, value }));
    if (attrs.length && r() < 0.4) attrs.splice(Math.floor(r() * attrs.length), 1);
    else attrs.push(pick(r, ATTRS));
    return doc.setAttrs(n.id, attrs);
  },
  anchor: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    const s = n && doc.sentence(n.sentence);
    if (!s) return null;
    const words = s.words.filter(() => r() < 0.3).map((w) => w.id);
    return doc.setAnchor(n.id, words);
  },
  create: (doc, r) => {
    const s = pick(r, doc.graph.sentences);
    if (!s) return null;
    const parent = r() < 0.7 ? pick(r, s.nodes) : null;
    return doc.createNode({
      sentenceIndex: s.index,
      concept: pick(r, CONCEPTS),
      wordIds: s.words.filter(() => r() < 0.2).map((w) => w.id),
      parentId: parent?.id ?? null,
      role: parent ? pick(r, ROLES) : null,
    });
  },
  delete: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    return n && doc.deleteNode(n.id, { subtree: r() < 0.5 });
  },
  edge: (doc, r) => {
    const s = pick(r, doc.graph.sentences);
    const a = s && pick(r, s.nodes);
    const b = s && pick(r, s.nodes);
    return a && b && a !== b && doc.createEdge(a.id, b.id, pick(r, ROLES));
  },
  role: (doc, r) => {
    const e = pick(r, edgesOf(doc));
    return e && doc.setRole(e.id, pick(r, ROLES));
  },
  shift: (doc, r) => {
    const e = pick(r, edgesOf(doc));
    return e && doc.shiftEdge(e.id, r() < 0.5 ? -1 : 1);
  },
  move: (doc, r) => {
    const e = pick(r, edgesOf(doc));
    const s = e && doc.sentence(doc.node(e.source)?.sentence);
    const to = s && pick(r, s.nodes);
    return to && doc.moveEdge(e.id, to.id);
  },
  unlink: (doc, r) => {
    const e = pick(r, edgesOf(doc));
    return e && doc.deleteEdge(e.id);
  },
  root: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    return n && doc.setRoot(n.id);
  },
  triple: (doc, r) => {
    const all = nodesOf(doc);
    const a = pick(r, all);
    const b = pick(r, all);
    if (!a || !b) return null;
    const kind = r();
    if (kind < 0.4) return doc.createTriple({ source: a.id, target: b.id, rel: pick(r, TEMPORAL) });
    if (kind < 0.7) return doc.createTriple({ source: a.id, target: b.id, rel: pick(r, COREF) });
    return doc.createTriple({ source: 'author', target: a.id, rel: pick(r, MODAL) });
  },
  constants: (doc, r) => {
    const s = pick(r, doc.graph.sentences);
    return (
      s &&
      doc.createTriple({
        source: 'document-creation-time',
        target: 'author',
        rel: ':overlap',
        sentenceIndex: s.index,
      })
    );
  },
  relabel: (doc, r) => {
    const t = pick(r, triplesOf(doc));
    return t && doc.setTripleRelation(t.id, pick(r, [...TEMPORAL, ...COREF, ...MODAL]));
  },
  untriple: (doc, r) => {
    const t = pick(r, triplesOf(doc));
    return t && doc.deleteTriple(t.id);
  },
  penman: (doc, r) => {
    const s = pick(
      r,
      doc.graph.sentences.filter((x) => x.nodes.length),
    );
    if (!s) return null;
    const text = doc.penmanOf(s.index);
    // The same graph with a concept and a role changed in the text.
    return doc.applyPenman(
      s.index,
      text.replace(/\/ [^\s()]+/, `/ ${pick(r, CONCEPTS)}`).replace(/:mod\b/, ':manner'),
    );
  },
  confirm: (doc, r) => {
    const s = pick(r, doc.graph.sentences);
    return s && (r() < 0.5 ? doc.confirmSentence(s.index) : doc.discardSentence(s.index));
  },
};

// What another app or person does to the raw document, shown as a reload
// shows it: a patch of the raw document, with every row it leaves alone the
// object it was.
const OTHERS = {
  respell: (doc, r) => {
    const w = pick(
      r,
      wordsOf(doc.raw).filter((x) => x.end - x.begin > 2),
    );
    if (!w) return;
    // Longer, shorter, or a letter for a letter, which moves no token.
    const to = pick(r, ['ab', '', 'q']);
    doc._applyRawPatch((raw) => respell(raw, w.begin + 1, w.begin + 2, to));
  },
  split: (doc, r) => {
    const w = pick(r, wordsOf(doc.raw));
    const s = w && sentencesOf(doc.raw).find((x) => x.begin <= w.begin && w.begin < x.end);
    if (!w || !s || w.begin === s.begin) return;
    doc._applyRawPatch((raw) => splitSentenceAt(raw, w.begin));
  },
  join: (doc, r) => {
    const n = sentencesOf(doc.raw).length;
    if (n < 2) return;
    // The second of the two, from 2 on.
    const i = 2 + Math.floor(r() * (n - 1));
    doc._applyRawPatch((raw) => mergeSentence(raw, i));
  },
  unword: (doc, r) => {
    const w = pick(r, wordsOf(doc.raw));
    if (w) doc._applyRawPatch((raw) => deleteWord(raw, w.id));
  },
  record: (doc, r) => {
    const record = pick(
      r,
      layersOf(doc.raw).nodes.tokens.filter((t) => t.metadata?.umr && !t.metadata.umr.hold),
    );
    if (!record) return;
    const others = layersOf(doc.raw).nodes.tokens.filter((t) => t.metadata?.umr?.snt);
    const umr = { ...record.metadata.umr };
    if (r() < 0.5) umr.text = `Text ${Math.floor(r() * 100)}`;
    else delete umr.text;
    // Another sentence's number (which the export numbers anew) or one of its
    // own, and numbered by the file or by place.
    if (r() < 0.4) umr.snt = pick(r, others)?.metadata.umr.snt ?? '1';
    else if (r() < 0.3) umr.snt = String(1 + Math.floor(r() * 9));
    if (r() < 0.3) {
      if (r() < 0.5) umr.numbering = 'file';
      else delete umr.numbering;
    }
    doc._applyRawPatch((raw) => {
      const token = layersOf(raw).nodes.tokens.find((t) => t.id === record.id);
      token.metadata = { ...token.metadata, umr };
    });
  },
  // A record taken away, as an API writer could: a joined sentence's second
  // record, or a sentence's own.
  unrecord: (doc, r) => {
    const record = pick(
      r,
      layersOf(doc.raw).nodes.tokens.filter((t) => t.metadata?.umr && !t.metadata.umr.hold),
    );
    if (!record) return;
    doc._applyRawPatch((raw) => {
      const layer = layersOf(raw).nodes;
      layer.tokens = layer.tokens.filter((t) => t.id !== record.id);
    });
  },
  // What an older writer or the API may store and the editors never make: an
  // edge between two sentences, and a name two nodes of one sentence share.
  crossEdge: (doc, r) => {
    const a = pick(r, nodesOf(doc));
    const b = pick(
      r,
      nodesOf(doc).filter((n) => n.sentence !== a?.sentence),
    );
    if (!a || !b) return;
    const id = `cross-${Math.floor(r() * 1e9)}`;
    const role = pick(r, ROLES);
    doc._applyRawPatch((raw) => {
      layersOf(raw).relations.relations.push({
        id,
        source: a.id,
        target: b.id,
        value: role,
        metadata: { umr: { order: 99 } },
      });
    });
  },
  twin: (doc, r) => {
    const s = pick(
      r,
      doc.graph.sentences.filter((x) => x.nodes.length > 1),
    );
    const a = s && pick(r, s.nodes);
    const b = s && pick(r, s.nodes);
    if (!a || a === b || !b.storedVar) return;
    doc._applyRawPatch((raw) => {
      const span = layersOf(raw).concepts.spans.find((x) => x.id === a.id);
      span.metadata = { ...span.metadata, umr: { ...span.metadata?.umr, var: b.storedVar } };
    });
  },
  lexicon: (doc) => {
    doc.setLexicon(
      doc.lexicon ? null : { byId: new Map(), entryTypes: new Map(), vocabOf: new Map() },
    );
  },
  gloss: (doc, r) => {
    const layer = layersOf(doc.raw).word.spanLayers.find((l) => l.id === 'gloss');
    const word = pick(r, wordsOf(doc.raw));
    if (!layer || !word) return;
    const value = r() < 0.3 ? null : `new${Math.floor(r() * 100)}`;
    doc._applyRawPatch((raw) => {
      const gloss = layersOf(raw).word.spanLayers.find((l) => l.id === 'gloss');
      gloss.spans = gloss.spans.filter((x) => x.tokens[0] !== word.id);
      if (value) gloss.spans.push({ id: `g-${word.id}`, tokens: [word.id], value });
    });
  },
  mapping: (doc, r) => {
    doc._takeProject(projectWith(pick(r, MAPPINGS)));
  },
  splitWord: (doc, r) => {
    const w = pick(
      r,
      wordsOf(doc.raw).filter((x) => x.end - x.begin > 2),
    );
    if (w) doc._applyRawPatch((raw) => splitWord(raw, w.id, w.begin + 1));
  },
  joinWords: (doc, r) => {
    const words = wordsOf(doc.raw);
    const i = Math.floor(r() * Math.max(0, words.length - 1));
    const [a, b] = [words[i], words[i + 1]];
    const s = a && b && sentencesOf(doc.raw).find((x) => x.begin <= a.begin && a.begin < x.end);
    if (!s || b.begin >= s.end) return;
    doc._applyRawPatch((raw) => mergeWords(raw, a.id, b.id));
  },
  typeAtStart: (doc, r) => {
    const s = pick(r, sentencesOf(doc.raw));
    if (s) doc._applyRawPatch((raw) => typeAtSentenceStart(raw, s.begin, 'zz '));
  },
  deleteText: (doc, r) => {
    const w = pick(r, wordsOf(doc.raw));
    if (w) doc._applyRawPatch((raw) => deleteText(raw, w.begin, w.end));
  },
  morphForm: (doc, r) => {
    const m = pick(r, morphemesOf(doc.raw));
    if (!m) return;
    const form = r() < 0.2 ? '' : `f${Math.floor(r() * 100)}`;
    doc._applyRawPatch((raw) => {
      const t = morphemesOf(raw).find((x) => x.id === m.id);
      t.metadata = { ...t.metadata, form };
    });
  },
  morphAdd: (doc, r) => {
    const w = pick(r, wordsOf(doc.raw));
    if (!w) return;
    const id = `madd${Math.floor(r() * 1e9)}`;
    doc._applyRawPatch((raw) => {
      morphLayerOf(raw).tokens.push({
        id,
        begin: w.begin,
        end: w.end,
        precedence: 5,
        metadata: { form: 'xx' },
      });
    });
  },
  morphLink: (doc, r) => {
    const m = pick(r, morphemesOf(doc.raw));
    if (!m) return;
    const entry = r() < 0.3 ? null : pick(r, ENTRIES);
    doc._applyRawPatch((raw) => {
      const vocab = morphLayerOf(raw).vocabs[0];
      vocab.vocabLinks = vocab.vocabLinks.filter((l) => l.tokens[0] !== m.id);
      if (entry) {
        vocab.vocabLinks.push({ id: `l-${m.id}`, tokens: [m.id], vocabItem: { id: entry } });
      }
    });
  },
  morphGloss: (doc, r) => {
    const m = pick(r, morphemesOf(doc.raw));
    if (!m) return;
    const value = r() < 0.3 ? null : `MGnew${Math.floor(r() * 100)}`;
    doc._applyRawPatch((raw) => {
      const layer = morphLayerOf(raw).spanLayers[0];
      layer.spans = layer.spans.filter((x) => x.tokens[0] !== m.id);
      if (value) layer.spans.push({ id: `mg-${m.id}`, tokens: [m.id], value });
    });
  },
  translation: (doc, r) => {
    const s = pick(r, sentencesOf(doc.raw));
    if (!s) return;
    const value = r() < 0.3 ? null : `translated ${Math.floor(r() * 100)}`;
    doc._applyRawPatch((raw) => {
      const layer = layersOf(raw).sentence.spanLayers.find((l) => l.id === 'translation');
      layer.spans = layer.spans.filter((x) => x.tokens[0] !== s.id);
      if (value) layer.spans.push({ id: `tr-${s.id}`, tokens: [s.id], value });
    });
  },
  entryTypes: (doc, r) => {
    doc.setLexicon(lexiconWith(r));
  },
  earlyCoref: (doc, r) => {
    const sentences = doc.graph.sentences.filter((s) => s.nodes.length);
    if (sentences.length < 2) return;
    const a = pick(r, sentences[0].nodes);
    const b = pick(r, sentences[sentences.length - 1].nodes);
    const id = `coref-${Math.floor(r() * 1e9)}`;
    const rel = pick(r, COREF);
    doc._applyRawPatch((raw) => {
      layersOf(raw).triples.relations.push({
        id,
        source: b.id,
        target: a.id,
        value: rel,
        metadata: { umr: { group: 'coref' } },
      });
    });
  },
  twoSentences: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    const s =
      n &&
      pick(
        r,
        doc.graph.sentences.filter((x) => x.index !== n.sentence && x.words.length),
      );
    if (!s) return;
    const w = pick(r, s.words);
    const id = `piece-${Math.floor(r() * 1e9)}`;
    doc._applyRawPatch((raw) => {
      const L = layersOf(raw);
      L.nodes.tokens.push({ id, begin: w.begin, end: w.end });
      const span = L.concepts.spans.find((x) => x.id === n.id);
      span.tokens = [...span.tokens, id];
    });
  },
  recordedTo: (doc, r) => {
    const n = pick(r, nodesOf(doc));
    const s = pick(r, sentencesOf(doc.raw));
    if (!n || !s) return;
    doc._applyRawPatch((raw) => {
      const span = layersOf(raw).concepts.spans.find((x) => x.id === n.id);
      const umr = { ...span.metadata?.umr };
      if (umr.sentence && r() < 0.5) delete umr.sentence;
      else umr.sentence = s.id;
      span.metadata = { ...span.metadata, umr };
    });
  },
  reload: (doc) => {
    doc._swapRaw(structuredClone(doc.raw));
  },
};

// The document's reading, held to a fresh document's over a copy of it.
function check(doc, before, trail) {
  const fresh = new UmrDocument({
    raw: structuredClone(doc.raw),
    project: doc.project,
    lexicon: doc.lexicon,
  });
  const g = doc.graph;
  const f = fresh.graph;
  assert.equal(g.sentences.length, f.sentences.length, trail());
  g.sentences.forEach((s, i) => same(`sentence ${i + 1}`, s, f.sentences[i], trail));
  same('constants', g.constants, f.constants, trail);
  same('nodes', g.nodesById, f.nodesById, trail);
  same('chains', g.chains, f.chains, trail);
  same('records', g.records, f.records, trail);
  // Every sentence's node is the document map's own.
  g.sentences.forEach((s) =>
    s.nodes.forEach((n) => assert.equal(g.nodesById.get(n.id), n, `${n.var} ${trail()}`)),
  );
  same('file sentences', toUmrSentences(g), toUmrSentences(f), trail);
  same('problems', doc.problems, fresh.problems, trail);
  same('problems by sentence', doc.problemsBySentence, fresh.problemsBySentence, trail);
  same('export problems', doc.exportProblems, fresh.exportProblems, trail);
  same('left out of the export', doc.leftOutOfExport, fresh.leftOutOfExport, trail);
  let kept = 0;
  if (before) {
    g.sentences.forEach((s, i) => {
      if (!before.sentences.has(s)) return;
      kept += 1;
      assert.equal(
        shownKey(s, before.graph),
        shownKey(f.sentences[i], f),
        `sentence ${i + 1} kept, yet the canvas would show it otherwise. ${trail()}`,
      );
    });
  }
  return { kept, of: g.sentences.length };
}

test('with IGT word, morpheme and gloss edits, entry types, early coreference and nodes over two sentences, a document read again after each edit reads as a fresh one', async () => {
  const SEEDS = Number(process.env.UMR_INCR_SEEDS || 60);
  const STEPS = Number(process.env.UMR_INCR_STEPS || 30);
  const tally = { kept: 0, of: 0, edits: {}, refused: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rand = rng(seed);
    const { client } = recordingClient();
    const doc = new UmrDocument({
      raw: sliceOf(rand),
      client,
      project: projectWith(pick(rand, MAPPINGS)),
    });
    // A write the server would refuse refetches: nothing to refetch here.
    doc._reload = async () => {};
    doc.onError = () => {
      tally.refused += 1;
    };
    const log = [];
    const trail = () => `seed ${seed}, steps: ${log.join(', ')}`;
    check(doc, null, trail);
    for (let step = 0; step < STEPS; step++) {
      const before = { graph: doc.graph, sentences: new Set(doc.graph.sentences) };
      const other = rand() < 0.45;
      const names = Object.keys(other ? OTHERS : EDITS);
      const name = names[Math.floor(rand() * names.length)];
      log.push(name);
      tally.edits[name] = (tally.edits[name] || 0) + 1;
      if (other) OTHERS[name](doc, rand);
      else await EDITS[name](doc, rand);
      await doc.whenSaved?.();
      const { kept, of } = check(doc, before, trail);
      if (!other) {
        tally.kept += kept;
        tally.of += of;
      }
    }
  }
  // An edit by the canvas touches a sentence or two, so most are kept. A
  // keeper that kept nothing would pass every comparison above.
  if (process.env.UMR_INCR_TALLY) console.log(JSON.stringify(tally));
  assert.ok(tally.kept / tally.of > 0.5, `kept ${tally.kept} of ${tally.of}`);
});

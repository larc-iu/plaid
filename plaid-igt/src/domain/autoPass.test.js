import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { runBuiltinAnalysis } from './autoPass.js';
import { buildRawDoc } from './test-helpers.js';

// A phase that writes stamps its rule's version, whose source texts are a
// module loaded on first use. Loaded here, outside any test's timeout: in a
// busy full run its first transform can take longer than one.
beforeAll(() => import('./builtinSourceTexts.js'), 60000);

// The stop contract of the built-in copy. It is the one Auto-analyze step
// with no service behind it, so nothing else can report a stop for it: the
// checkpoints here are the whole mechanism.
//
// The precedent gather is what this is really about: up to 25 other documents
// read a few at a time, the longest silence in the app.

// A word with no analysis at all, which is what the copy phase looks for.
const unanalyzed = (content) => ({
  content,
  annotations: {},
  morphemes: [{ annotations: {}, metadata: {} }],
});

// The least document runCopyPhase will work on: one sentence of unanalyzed
// words, the two token layers it insists on, and a client whose precedent
// index names `docCount` other documents holding the same forms.
const makeDoc = (docCount, { onGet } = {}) => {
  const forms = ['aq', 'be'];
  const results = [];
  for (let i = 0; i < docCount; i++) for (const f of forms) results.push([`src-${i}`, f, 10 - i]);
  const gets = [];
  return {
    id: 'doc-under-test',
    sentences: [{ tokens: forms.map(unanalyzed) }],
    layerInfo: {
      primaryTokenLayer: { id: 'word-layer', config: {} },
      morphemeTokenLayer: { id: 'morpheme-layer' },
    },
    vocabularies: {},
    gets,
    client: {
      query: vi.fn(async () => ({ results })),
      documents: {
        get: vi.fn(async (id) => {
          gets.push(id);
          onGet?.(gets.length);
          // A source that cannot be read is skipped, not fatal, which keeps
          // this test about the loop rather than about IgtDocument.
          throw new Error('unreadable');
        }),
      },
    },
    bulkApplyAnalyses: vi.fn(async () => 0),
  };
};

const copyAll = { segmentation: true, links: true, fields: true };

describe('runBuiltinAnalysis: stopping', () => {
  let warn;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('reports stopped without writing when the stop is already set', async () => {
    const doc = makeDoc(3);
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll, shouldStop: () => true });
    expect(res).toEqual({
      copied: 0,
      copiedWordIds: [],
      ok: true,
      stopped: true,
    });
    expect(doc.gets).toHaveLength(0);
    expect(doc.bulkApplyAnalyses).not.toHaveBeenCalled();
  });

  it('leaves the precedent loop at the next document, not at the end of it', async () => {
    let stop = false;
    // Asked to stop while the second document is being read.
    const doc = makeDoc(8, {
      onGet: (n) => {
        if (n === 2) stop = true;
      },
    });
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll, shouldStop: () => stop });
    expect(res.stopped).toBe(true);
    expect(res.ok).toBe(true);
    // The reads already under way finish; none starts after the stop, so
    // at most the four in flight of the eight.
    expect(doc.gets.slice(0, 2)).toEqual(['src-0', 'src-1']);
    expect(doc.gets.length).toBeLessThanOrEqual(4);
    expect(doc.bulkApplyAnalyses).not.toHaveBeenCalled();
  });

  it('reports no progress once stopped, from the reads still in flight', async () => {
    let stop = false;
    const doc = makeDoc(10);
    // Each read takes a moment, the first one longest: the stop lands while
    // the other three are still out.
    doc.client.documents.get = vi.fn(async (id) => {
      doc.gets.push(id);
      await new Promise((r) => setTimeout(r, id === 'src-0' ? 1 : 20));
      if (id === 'src-0') stop = true;
      throw new Error('unreadable');
    });
    const messages = [];
    let returned = false;
    const res = await runBuiltinAnalysis(doc, {
      copyContents: copyAll,
      shouldStop: () => stop,
      onProgress: ({ message }) => returned && messages.push(message),
    });
    returned = true;
    expect(res.stopped).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(messages).toEqual([]);
  });

  it('runs to the end and reports stopped: false when nothing asks it to stop', async () => {
    const doc = makeDoc(3);
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll });
    expect(res).toEqual({
      copied: 0,
      copiedWordIds: [],
      ok: true,
      stopped: false,
    });
    expect(doc.gets).toEqual(['src-0', 'src-1', 'src-2']);
  });

  it('defaults to uncancellable, so callers that pass no shouldStop are unchanged', async () => {
    const doc = makeDoc(2);
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll });
    expect(res.stopped).toBe(false);
    expect(doc.client.query).toHaveBeenCalledTimes(1);
  });

  it('does not stop between deciding to write and writing', async () => {
    // Every checkpoint answers "stop", so if the write were reachable after one
    // it would run anyway. It must not be reached at all.
    const doc = makeDoc(1);
    doc.sentences = [{ tokens: [unanalyzed('aq')] }];
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll, shouldStop: () => true });
    expect(res.stopped).toBe(true);
    expect(doc.bulkApplyAnalyses).not.toHaveBeenCalled();
  });
});

describe('runBuiltinAnalysis: reading the source documents', () => {
  it('reads a few at a time, never more than four', async () => {
    let inFlight = 0;
    let most = 0;
    const doc = makeDoc(10);
    doc.client.documents.get = vi.fn(async (id) => {
      doc.gets.push(id);
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      throw new Error('unreadable');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await runBuiltinAnalysis(doc, { copyContents: copyAll });
    warn.mockRestore();
    expect(res.stopped).toBe(false);
    expect(doc.gets).toHaveLength(10);
    expect(most).toBe(4);
  });
});

// HUNT-recent 9: a linked morpheme's type is its entry's (R2), so a source
// document read with no vocabularies gave its clitic no type, and a copy with
// Copy links off wrote `kat-ri` for `kat=ri`.
describe('runBuiltinAnalysis: an analysis copied from another document', () => {
  it('keeps the type a linked morpheme reads from its entry, with links not copied', async () => {
    const entry = { id: 'e-ri', form: 'ri', metadata: { morphType: 'enclitic' } };
    const source = buildRawDoc({
      body: 'katri',
      words: [{ id: 'w-1', begin: 0, end: 5 }],
      morphemes: [
        {
          id: 'm-1',
          text: 'text-1',
          begin: 0,
          end: 5,
          precedence: 1,
          metadata: { form: 'kat', morphType: 'stem' },
        },
        { id: 'm-2', text: 'text-1', begin: 0, end: 5, precedence: 2, metadata: { form: 'ri' } },
      ],
      morphVocabs: [
        {
          id: 'v1',
          name: 'Lexicon',
          vocabLinks: [{ id: 'l1', tokens: ['m-2'], vocabItem: { id: 'e-ri', form: 'ri' } }],
        },
      ],
    });
    source.id = 'src-0';
    const doc = makeDoc(1);
    const target = unanalyzed('katri');
    target.morphemes[0].content = 'katri';
    doc.sentences = [{ tokens: [{ id: 'w-9', ...target }] }];
    doc.client.query = vi.fn(async () => ({ results: [['src-0', 'katri', 1]] }));
    doc.client.documents.get = vi.fn(async () => structuredClone(source));
    doc.vocabularies = { v1: { id: 'v1', name: 'Lexicon', items: [entry], vocabLinks: [] } };
    const res = await runBuiltinAnalysis(doc, {
      copyContents: { segmentation: true, links: false, fields: true },
    });
    expect(res.ok).toBe(true);
    const [proposals] = doc.bulkApplyAnalyses.mock.calls[0];
    expect(proposals[0].analysis.morphemes.map((m) => [m.form, m.morphType])).toEqual([
      ['kat', 'stem'],
      ['ri', 'enclitic'],
    ]);
    // The document's own vocabularies are read, never written.
    expect(doc.vocabularies.v1.vocabLinks).toEqual([]);
  });
});

// A project that hides morphemes in Analyze takes nothing on a morpheme from
// a built-in step: the copy carries the word's own values only.
describe('runBuiltinAnalysis: morphemes hidden', () => {
  const analyzed = {
    id: 'w-a',
    content: 'aq',
    annotations: { POS: { id: 'p', value: 'N', metadata: {} } },
    morphemes: [
      {
        id: 'm-a',
        annotations: { Gloss: { id: 'g', value: 'water', metadata: {} } },
        metadata: {},
      },
    ],
  };
  const doc = () => {
    const d = makeDoc(0);
    // Two alike, so the analysis is the form's majority.
    const again = { ...analyzed, id: 'w-c' };
    d.sentences = [{ tokens: [analyzed, again, { id: 'w-b', ...unanalyzed('aq') }] }];
    return d;
  };

  it('copies the word-level parts and no morpheme', async () => {
    const d = doc();
    await runBuiltinAnalysis(d, { copyContents: copyAll, morphemes: false });
    expect(d.bulkApplyAnalyses).toHaveBeenCalledTimes(1);
    const [proposals] = d.bulkApplyAnalyses.mock.calls[0];
    expect(proposals).toEqual([
      {
        wordTokenId: 'w-b',
        form: 'aq',
        analysis: { word: { vocabItemId: null, fields: { POS: 'N' } }, morphemes: [] },
      },
    ]);
  });

  // REV2-LINKS MUST-1: the link a word's chip shows from its only stored
  // morpheme is copied as a word link, even where it is all the word holds.
  it('copies the link shown from the only morpheme as a word link', async () => {
    const d = makeDoc(0);
    const linked = {
      id: 'w-a',
      content: 'aq',
      annotations: {},
      morphemes: [{ id: 'm-a', annotations: {}, metadata: {}, vocabItem: { id: 'i-aq' } }],
    };
    d.sentences = [
      { tokens: [linked, { ...linked, id: 'w-c' }, { id: 'w-b', ...unanalyzed('aq') }] },
    ];
    await runBuiltinAnalysis(d, { copyContents: copyAll, morphemes: false });
    const [proposals] = d.bulkApplyAnalyses.mock.calls[0];
    expect(proposals).toEqual([
      {
        wordTokenId: 'w-b',
        form: 'aq',
        analysis: { word: { vocabItemId: 'i-aq', fields: {} }, morphemes: [] },
      },
    ]);
  });

  it('copies the morphemes too when they are shown', async () => {
    const d = doc();
    await runBuiltinAnalysis(d, { copyContents: copyAll });
    const [proposals] = d.bulkApplyAnalyses.mock.calls[0];
    expect(proposals[0].analysis.morphemes[0].fields).toEqual({ Gloss: 'water' });
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { expectIndexMatchesDom } from './editor/cellParity.js';
import {
  buildRawDoc,
  makeFakeClient,
  resetIds,
  makeIgtDoc,
  settle,
  mountIsland,
} from '@/domain/test-helpers.js';
import { notifyInfo } from '@/utils/feedback';

// The everyday editing paths of the interlinear editor: what a commit writes
// and with which provenance, what a structural morpheme edit leaves in the
// cells around it, and where focus lands. Each of these is a DOM interaction
// against the real IgtDocument and the in-memory fake client, so it sees the
// same render/commit interleavings the browser does.

vi.mock('@/utils/feedback', () => ({
  notifyWarning: vi.fn(),
  humanizeError: (e) => String(e),
  notifyInfo: vi.fn(),
  notifyError: vi.fn(),
}));

const LEIPZIG = {
  delimiters: '',
  mode: 'closed',
  values: [{ value: 'PL' }, { value: 'NOM' }, { value: 'ABL' }],
};

// A span a service wrote: unverified, with the prediction extras a model
// records beside its choice.
const MACHINE = {
  prov: 'inferred',
  provSource: 'service:x',
  provProb: 0.8,
  provDetail: { value: 'PL', valueProbs: { PL: 0.8, NOM: 0.2 } },
};

let host;
let editor;

// A contributor: a member whose work the project reviews (plaid.review).
const ANN = { id: 'ann@x.com', isAdmin: false };
const CONTRIBUTED = { prov: 'contributed', provSource: 'user:ann@x.com' };

// `tagset`, when given, governs the morpheme-scope Gloss field (msl-0).
// `contributor` mounts the editor as ANN in a project that reviews her work.
function mount({
  tagset = null,
  contributor = false,
  morphemes = undefined,
  threshold,
  prepare,
} = {}) {
  const raw = buildRawDoc(morphemes === undefined ? {} : { morphemes });
  prepare?.(raw);
  const client = makeFakeClient();
  client.query = async () => ({ results: [] });
  const igt = tagset ? { tagsets: { Leipzig: tagset } } : {};
  const plaid = contributor ? { review: { users: [ANN.id] } } : {};
  if (threshold !== undefined) plaid.confidence = { threshold };
  if (tagset) {
    const morphLayer = raw.textLayers[0].tokenLayers
      .flatMap((tl) => tl.spanLayers || [])
      .find((sl) => sl.id === 'msl-0');
    morphLayer.config.igt.tagset = 'Leipzig';
  }
  const doc = makeIgtDoc({
    raw,
    project: {
      id: 'proj-1',
      vocabs: [],
      config: { plaid, igt },
      maintainers: ['lead@x.com'],
      writers: [ANN.id],
    },
    client,
    user: contributor ? ANN : null,
  });
  // A reload (what a failed save does) hands back the document as it stands,
  // as a server would, rather than the pristine fixture.
  client.documents.get = async () => doc.raw;
  ({ host, editor } = mountIsland(doc));
  return { doc, client };
}

const cell = (key) => host.querySelector(`[data-cell-key="${key}"]`);
const glossOf = (doc, i = 0) => doc.sentences[0].tokens[0].morphemes[i].annotations.Gloss;
const formsOf = (doc) => doc.sentences[0].tokens[0].morphemes.map((m) => m.metadata.form);
const formCells = () =>
  [...host.querySelectorAll('input[data-word="w-1"][data-prec]')].map((c) => c.value);

const focus = (el) => el.focus();
const type = (el, value) => {
  el.value = value;
  el.setSelectionRange(value.length, value.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (el, k, init = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
};
// Commits and structural edits run through the op chain. Six ticks (settle(6))
// settle even a chained split.

beforeEach(() => {
  resetIds();
  vi.mocked(notifyInfo).mockClear();
});
afterEach(() => {
  // What the cell engine reads under each cell is what the grid drew there.
  expectIndexMatchesDom(editor);
  editor?.destroy();
  host?.remove();
  editor = null;
  host = null;
});

describe('a value picked from the list', () => {
  it('into an empty cell is written born-verified with the row as its source', async () => {
    const { doc } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    editor._pickAlt(c, { value: 'cat', source: 'gloss:precedent' });
    await settle(6);
    expect(glossOf(doc).value).toBe('cat');
    expect(glossOf(doc).metadata).toEqual({
      prov: 'inferred',
      provSource: 'gloss:precedent',
      provConfirmed: true,
      provDetail: { value: 'cat' },
    });
  });

  it('leaves no trace once written: clearing the cell later deletes the span', async () => {
    // The pick used to be parked in the cell's data-guess-* attributes, which
    // lit does not rewrite when it computes the same value as last time. So
    // they outlived the write, and Enter on the cell after clearing it
    // "adopted" the stale pick back instead of deleting.
    const { doc } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    editor._pickAlt(c, { value: 'cat', source: 'gloss:precedent' });
    await settle(6);
    expect(document.activeElement).toBe(c);
    type(c, '');
    key(c, 'Enter');
    await settle(6);
    expect(glossOf(doc)).toBeNull();
    expect(cell('ma:m-1:Gloss').value).toBe('');
  });

  it("over a stored machine value is a correction: the value changes and is the person's own", async () => {
    // Stamping the pick's own born-verified fragment over a model's span
    // replaced provSource and provDetail with the picker's, while provProb kept
    // the model's number: a span that said "precedent, 80% sure". A person
    // choosing a different value for a model's span is an ordinary edit of it,
    // and a verifier's new value carries no provenance (the owner's ruling of
    // 2026-12-07), an alternative the model weighed included.
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    expect(c.classList.contains('igt-field--machine')).toBe(true);
    focus(c);
    editor._pickAlt(c, { value: 'NOM', source: 'gloss:precedent' });
    await settle(6);
    const span = glossOf(doc);
    expect(span.value).toBe('NOM');
    expect(span.metadata ?? {}).toEqual({});
    const after = cell('ma:m-1:Gloss');
    for (const mark of ['machine', 'verified', 'contributed', 'doubtful'])
      expect(after.classList.contains(`igt-field--${mark}`)).toBe(false);
    // The title is the value alone, with no provenance.
    expect(after.title).toBe('NOM');
  });
});

// One word for every source that is not a person, igt's own guesses and real
// services alike (Luke 2026-10-31).
describe("the list's tag on a machine's values", () => {
  it('says machine, with its confidence', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    key(c, 'ArrowDown', { altKey: true });
    const tags = [...document.querySelectorAll('.igt-alts__tag')].map((t) => t.textContent);
    expect(tags.some((t) => t.includes('machine 80%'))).toBe(true);
    expect(tags.some((t) => t.includes('machine 20%'))).toBe(true);
    expect(tags.join(' ')).not.toMatch(/model/);
  });
});

describe('a machine value below the project threshold', () => {
  it('gets the heavier mark and its confidence in the tooltip', async () => {
    const { doc } = mount({ threshold: 0.9 });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    expect(c.classList.contains('igt-field--machine')).toBe(true);
    expect(c.classList.contains('igt-field--doubtful')).toBe(true);
    expect(c.title).toContain('machine-made, unverified, 80% confident.');
  });

  // Every cell that shows provenance takes the mark, not the gloss alone: a
  // word's field, a sentence's translation, and a morpheme's form (a model's
  // segmentation, stamped on the morpheme token).
  const machineEverywhere = (raw) => {
    const [sentL, wordL, morphL] = raw.textLayers[0].tokenLayers;
    sentL.spanLayers[0].spans.push({
      id: 'sp-s',
      tokens: ['s-1'],
      value: 'the cat',
      metadata: MACHINE,
    });
    wordL.spanLayers[0].spans.push({
      id: 'sp-w',
      tokens: ['w-1'],
      value: 'DET',
      metadata: MACHINE,
    });
    const m = morphL.tokens.find((t) => t.id === 'm-1');
    m.metadata = {
      ...m.metadata,
      form: 'the',
      prov: 'inferred',
      provSource: 'service:x',
      provProb: 0.8,
    };
  };
  const doubtfulCells = () =>
    ['sa:s-1:Translation', 'wa:w-1:POS', 'mf:m-1'].map((k) => [
      k,
      cell(k).classList.contains('igt-field--machine'),
      cell(k).classList.contains('igt-field--doubtful'),
    ]);

  it('marks a word field, a translation and a morpheme form as it marks a gloss', async () => {
    mount({ threshold: 0.9, prepare: machineEverywhere });
    await settle(6);
    expect(doubtfulCells()).toEqual([
      ['sa:s-1:Translation', true, true],
      ['wa:w-1:POS', true, true],
      ['mf:m-1', true, true],
    ]);
  });

  it('leaves them the plain machine mark at or above it', async () => {
    mount({ prepare: machineEverywhere });
    await settle(6);
    expect(doubtfulCells()).toEqual([
      ['sa:s-1:Translation', true, false],
      ['wa:w-1:POS', true, false],
      ['mf:m-1', true, false],
    ]);
  });

  it('keeps the plain machine mark at or above it', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    expect(c.classList.contains('igt-field--machine')).toBe(true);
    expect(c.classList.contains('igt-field--doubtful')).toBe(false);
    expect(c.title).toContain('80% confident');
  });
});

describe('as a contributor', () => {
  it('a typed value is written contributed, and renders amber', async () => {
    const { doc } = mount({ contributor: true });
    expect(doc.isContributor).toBe(true);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'cat');
    key(c, 'Enter');
    await settle(6);
    expect(glossOf(doc).value).toBe('cat');
    expect(glossOf(doc).metadata).toEqual(CONTRIBUTED);
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--contributed')).toBe(true);
    expect(cell('ma:m-1:Gloss').title).toBe('cat: contributed, awaiting review');
  });

  it('a picked value is contributed too, with the guess kept as detail', async () => {
    const { doc } = mount({ contributor: true });
    const c = cell('ma:m-1:Gloss');
    focus(c);
    editor._pickAlt(c, { value: 'cat', source: 'gloss:precedent' });
    await settle(6);
    expect(glossOf(doc).metadata).toEqual({
      ...CONTRIBUTED,
      provDetail: { value: 'cat', guess: 'gloss:precedent' },
    });
  });

  it('editing a machine value marks it contributed and keeps the prediction as history', async () => {
    const { doc } = mount({ contributor: true });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    expect(c.classList.contains('igt-field--machine')).toBe(true);
    focus(c);
    type(c, 'NOM');
    key(c, 'Enter');
    await settle(6);
    const span = glossOf(doc);
    expect(span.value).toBe('NOM');
    // A typed value the producer weighed carries its probability (R5).
    expect(span.metadata).toEqual({
      ...CONTRIBUTED,
      provProb: 0.2,
      provDetail: { value: 'PL', valueProbs: { PL: 0.8, NOM: 0.2 } },
    });
    expect(span.metadata.provConfirmed).toBeUndefined();
  });

  it('editing a confirmed value takes its confirmation away', async () => {
    const { doc } = mount({ contributor: true });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', { ...MACHINE, provConfirmed: true });
    await settle(6);
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--verified')).toBe(true);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'NOM');
    key(c, 'Enter');
    await settle(6);
    expect(glossOf(doc).metadata.provConfirmed).toBeUndefined();
    expect(glossOf(doc).metadata.prov).toBe('contributed');
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--contributed')).toBe(true);
  });

  it('Ctrl+Enter takes a machine proposal as a contribution, and has nothing to take on contributed work', async () => {
    const { doc } = mount({ contributor: true });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(glossOf(doc).metadata.prov).toBe('contributed');
    expect(glossOf(doc).metadata.provSource).toBe('user:ann@x.com');
    expect(glossOf(doc).metadata.provConfirmed).toBeUndefined();
    // The contributed cell is not a review stop for a contributor.
    expect(editor._wordHasUnverified('w-1')).toBe(false);
    focus(cell('ma:m-1:Gloss'));
    key(cell('ma:m-1:Gloss'), 'Enter', { ctrlKey: true });
    await settle(6);
    expect(notifyInfo).toHaveBeenCalled();
  });
});

describe('as a verifier over contributed work', () => {
  it("sees it as a review stop, and a new value typed over it is the verifier's own", async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    expect(c.classList.contains('igt-field--contributed')).toBe(true);
    expect(c.title).toBe(
      'PL: contributed, unverified. Edit to fix, Enter to accept it, Ctrl+Enter to accept the whole word',
    );
    expect(editor._wordHasUnverified('w-1')).toBe(true);
    focus(c);
    type(c, 'NOM');
    key(c, 'Enter');
    await settle(6);
    expect(glossOf(doc).metadata ?? {}).toEqual({});
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--verified')).toBe(false);
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--contributed')).toBe(false);
    expect(cell('ma:m-1:Gloss').title).toBe('NOM');
    expect(editor._wordHasUnverified('w-1')).toBe(false);
  });

  it('Ctrl+Enter accepts it as is', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(glossOf(doc).metadata).toEqual({ ...CONTRIBUTED, provConfirmed: true });
  });

  // Confirming and hopping used to land in the same frame, so a reviewer saw
  // neither: the word went plain exactly as the browser jumped the view to the
  // next cell. Nothing covered the hop at all, so nothing would have caught
  // this changing either way.
  describe('the beat between confirming and moving on', () => {
    const wordCell = (k) => cell(k);

    it('pulses the confirmed word and holds focus for a beat before hopping', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { doc } = mount();
        await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
        await settle(6);
        const c = wordCell('ma:m-1:Gloss');
        focus(c);
        key(c, 'Enter', { ctrlKey: true });
        await settle(6);

        // The word says it took it, and the caret has NOT moved yet.
        const col = host.querySelector('[data-word-col="w-1"]');
        expect(col.classList.contains('igt-confirmed')).toBe(true);
        expect(document.activeElement).toBe(c);

        vi.advanceTimersByTime(250);
        await settle(6);
        expect(document.activeElement).not.toBe(c);
      } finally {
        vi.useRealTimers();
      }
    });

    // The sentence gesture is the word gesture's counterpart and had neither
    // half: it confirmed and jumped to the NEXT SENTENCE in one frame.
    it('pulses a confirmed sentence field and holds focus before the next sentence', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { doc } = mount();
        await doc.updateSentenceSpan('s-1', 'Translation', 'the dog', MACHINE);
        await settle(6);
        const t = cell('sa:s-1:Translation');
        focus(t);
        key(t, 'Enter', { ctrlKey: true });
        await settle(6);

        expect(t.closest('.igt-sentence-anno').classList.contains('igt-confirmed')).toBe(true);
        expect(document.activeElement).toBe(t);

        vi.advanceTimersByTime(250);
        await settle(6);
        expect(document.activeElement).not.toBe(t);
      } finally {
        vi.useRealTimers();
      }
    });

    // An edited value is an edit, not an accept: it commits on the way out and
    // must not be held back or washed.
    it('does not pulse or wait when the sentence value was edited instead', async () => {
      const { doc } = mount();
      await doc.updateSentenceSpan('s-1', 'Translation', 'the dog', MACHINE);
      await settle(6);
      const t = cell('sa:s-1:Translation');
      focus(t);
      type(t, 'the cat');
      key(t, 'Enter', { ctrlKey: true });
      expect(t.closest('.igt-sentence-anno').classList.contains('igt-confirmed')).toBe(false);
      expect(document.activeElement).not.toBe(t);
      await settle(6);
    });

    it('a second Ctrl+Enter during the beat accepts the next word', async () => {
      const { doc } = mount();
      await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
      await doc.updateMorphemeSpan('m-2', 'Gloss', 'SG', CONTRIBUTED);
      await settle(6);
      const c = wordCell('ma:m-1:Gloss');
      focus(c);
      key(c, 'Enter', { ctrlKey: true });
      key(c, 'Enter', { ctrlKey: true });
      await settle(6);
      const provOf = (w) =>
        doc.sentences[0].tokens[w].morphemes[0].annotations.Gloss.metadata.provConfirmed;
      expect([provOf(0), provOf(1)]).toEqual([true, true]);
    });

    it('gives any key pressed during the beat to the cell it moves to', async () => {
      const { doc } = mount();
      await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
      await settle(6);
      const c = wordCell('ma:m-1:Gloss');
      const seen = [];
      host.addEventListener('keydown', (e) => seen.push([e.key, e.target.dataset.cellKey]));
      focus(c);
      key(c, 'Enter', { ctrlKey: true });
      key(c, 'Escape');
      expect(seen.at(-1)).toEqual(['Escape', 'ma:m-2:Gloss']);
      await settle(6);
    });

    it('leaves focus on a control outside the grid taken during the beat', async () => {
      const { doc } = mount();
      await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
      await settle(6);
      const c = wordCell('ma:m-1:Gloss');
      focus(c);
      key(c, 'Enter', { ctrlKey: true });
      const box = document.createElement('input');
      document.body.appendChild(box);
      box.focus();
      editor._flushBeat();
      expect(document.activeElement).toBe(box);
      box.remove();
      await settle(6);
    });

    it('flushes the beat the moment anything else is typed', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { doc } = mount();
        await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
        await settle(6);
        const c = wordCell('ma:m-1:Gloss');
        focus(c);
        key(c, 'Enter', { ctrlKey: true });
        await settle(6);
        expect(document.activeElement).toBe(c);

        // Without waiting out the beat: the next keystroke moves focus first,
        // so the character lands where the reader is looking.
        key(c, 'x');
        await settle(6);
        expect(document.activeElement).not.toBe(c);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('Ctrl+Backspace discards it', async () => {
    // The gesture reaches the domain (which the document tests cover: a
    // verifier's discard takes contributed work); the fake client's reload
    // cannot show the deletion, so the call is what is asserted here.
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', CONTRIBUTED);
    await settle(6);
    const spy = vi.spyOn(doc, 'discardWordAnalysis').mockResolvedValue(true);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    const e = key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(spy).toHaveBeenCalledWith('w-1', { morphemes: true });
  });
});

describe('splitting a morpheme form', () => {
  it('in the middle writes the split once, with no form update trailing it', async () => {
    // The render that follows the split clears the source cell's commit
    // suppression, and the blur that follows found the cell's text differing
    // from what it was focused with, so every mid-word split was followed by a
    // second, redundant write of the left-hand form.
    const { doc } = mount();
    const spy = vi.spyOn(doc, 'updateMorphemeForm');
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(2, 2);
    key(f, '-');
    await settle(6);
    expect(formsOf(doc)).toEqual(['th', 'e']);
    expect(spy).not.toHaveBeenCalled();
  });

  it('at the right edge leaves the new cell empty, not showing the whole word', async () => {
    // A morpheme with no form of its own renders the word's text (that is how
    // a word's single default morpheme shows the word). A split-created piece
    // with nothing after the caret was written without a form, so typing
    // "ngo-" showed [ngo][ngoko], with the caret at the start of the second.
    const { doc } = mount();
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(3, 3);
    key(f, '-');
    await settle(6);
    expect(formsOf(doc)).toEqual(['the', '']);
    expect(formCells()).toEqual(['the', '']);
    expect(document.activeElement.dataset.prec).toBe('2');
  });

  it('typed faster than the server answers still lands every piece in its own cell', async () => {
    // "the-ko-mi" in one burst: the second "-" arrives while the first split
    // is in flight. It used to replay as one cell holding "komi" beside a cell
    // holding "mi", and the next Enter wrote "komi" over the "ko" the chained
    // split had just stored.
    const { doc } = mount();
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(3, 3);
    key(f, '-');
    for (const k of ['k', 'o', '-', 'm', 'i']) key(f, k);
    await settle(10);
    expect(formsOf(doc)).toEqual(['the', 'ko', 'mi']);
    expect(formCells()).toEqual(['the', 'ko', 'mi']);
    expect(document.activeElement.dataset.prec).toBe('3');
    expect(document.activeElement.value).toBe('mi');
    key(document.activeElement, 'Enter');
    await settle(6);
    expect(formsOf(doc)).toEqual(['the', 'ko', 'mi']);
  });

  it('honors an Enter buffered behind a chained split once the last piece exists', async () => {
    const { doc } = mount();
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(3, 3);
    key(f, '-');
    for (const k of ['k', 'o', '-', 'm', 'i', 'Enter']) key(f, k);
    await settle(10);
    expect(formsOf(doc)).toEqual(['the', 'ko', 'mi']);
    // Enter commits and moves on; with no geometry to move along, that is a blur.
    expect(host.contains(document.activeElement)).toBe(false);
  });

  it('does nothing with the caret at the start, or in the empty cell a split left', async () => {
    // "ава=" then "-" "-" made three empty morphemes, each needing a Backspace.
    const { doc } = mount();
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(0, 0);
    expect(key(f, '-').defaultPrevented).toBe(true);
    await settle(6);
    expect(formCells()).toEqual(['the']);
    f.setSelectionRange(3, 3);
    key(f, '=');
    await settle(6);
    expect(formsOf(doc)).toEqual(['the', '']);
    const empty = document.activeElement;
    expect(empty.dataset.prec).toBe('2');
    key(empty, '-');
    key(empty, '=');
    await settle(6);
    expect(formsOf(doc)).toEqual(['the', '']);
    expect(formCells()).toEqual(['the', '']);
  });

  it('a Backspace typed mid-flight takes back the boundary just typed, not the letter before it', async () => {
    const { doc } = mount();
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(3, 3);
    key(f, '-');
    for (const k of ['k', 'o', '-', 'Backspace', 'm']) key(f, k);
    await settle(10);
    // No boundary survived, so the letters are simply typed into the new cell,
    // committed by the Enter that would follow.
    expect(document.activeElement.dataset.prec).toBe('2');
    expect(document.activeElement.value).toBe('kom');
    key(document.activeElement, 'Enter');
    await settle(6);
    expect(formsOf(doc)).toEqual(['the', 'kom']);
  });
});

describe('a word nobody has analyzed', () => {
  // Its morpheme is synthesized, not stored (domain/virtualMorpheme.js). The
  // first commit into it writes the token, which changes the id every cell in
  // that column is keyed by, and the caret has already moved on to the next
  // cell of the same column by then.
  it('keeps the caret where the user put it when the first commit writes the morpheme', async () => {
    const { doc } = mount({ morphemes: [] });
    await settle(6);
    const form = cell('mf:virtual:w-1');
    focus(form);
    type(form, 'ngo');
    // Down into the gloss of the same morpheme, which commits the form behind it.
    const gloss = cell('ma:virtual:w-1:Gloss');
    focus(gloss);
    await settle(6);

    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.virtual).toBeUndefined();
    expect(m.metadata.form).toBe('ngo');
    expect(document.activeElement).toBe(cell(`ma:${m.id}:Gloss`));
    expect(host.contains(document.activeElement)).toBe(true);
  });

  // The Ctrl+Enter sweep hops to the same TIER of the next word, and a tier used
  // to be read out of the cell key by dropping its middle segment. A virtual
  // morpheme's id holds a colon, so its cells each landed on a tier of their
  // own ("ma:w-2:Gloss" rather than "ma:Gloss") and matched nothing: the hop
  // found no next word and stopped on every word nobody had segmented, which in
  // a fresh document is all of them.
  it('is a hop target on the morpheme tier like any other word', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // w-1 has a real morpheme carrying a machine gloss; w-2 has none.
      const { doc } = mount({
        morphemes: [{ id: 'm-1', begin: 0, end: 3, precedence: 1, metadata: {} }],
      });
      await doc.updateMorphemeSpan('m-1', 'Gloss', 'DEF', MACHINE);
      await settle(6);
      const c = cell('ma:m-1:Gloss');
      focus(c);
      key(c, 'Enter', { ctrlKey: true });
      vi.advanceTimersByTime(250);
      await settle(6);
      expect(document.activeElement).toBe(cell('ma:virtual:w-2:Gloss'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the gloss typed into it against the morpheme it just became', async () => {
    const { doc, client } = mount({ morphemes: [] });
    await settle(6);
    const gloss = cell('ma:virtual:w-1:Gloss');
    focus(gloss);
    type(gloss, 'dog');
    gloss.blur();
    await settle(6);

    const m = doc.sentences[0].tokens[0].morphemes[0];
    expect(m.annotations.Gloss?.value).toBe('dog');
    const spans = client.calls.filter((c) => c.kind === 'spans.create');
    expect(spans).toHaveLength(1);
    // Made in the same batch as the morpheme, which it names by reference.
    expect(spans[0].args[1]).toEqual([{ $ref: 0 }]);
    expect(m.id.startsWith('tok')).toBe(true);
  });
});

describe('pasting a morpheme chain', () => {
  it('lands focus on the last new piece and writes nothing behind the split', async () => {
    // The source cell is disabled while the paste-split is in flight. A
    // disabled input can still be document.activeElement, and the focus
    // restore read that as "the user moved focus" and left it there.
    const { doc } = mount();
    const spy = vi.spyOn(doc, 'updateMorphemeForm');
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(0, 3);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    paste.clipboardData = { getData: () => 'a-b' };
    f.dispatchEvent(paste);
    await settle(6);
    expect(formsOf(doc)).toEqual(['a', 'b']);
    expect(document.activeElement.dataset.prec).toBe('2');
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ['drops line breaks', 'ngo-ko\nmi-ta', 'the', 0, ['ngo', 'komi', 'ta']],
    ['keeps a hyphen the form already held', '-na', 'wiki-wiki', 9, ['wiki-wiki', 'na']],
  ])('%s', async (_, pasted, held, at, forms) => {
    const { doc } = mount();
    await doc.updateMorphemeForm('m-1', held);
    await settle(6);
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(at, held.length);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    paste.clipboardData = { getData: () => pasted };
    f.dispatchEvent(paste);
    await settle(6);
    expect(formsOf(doc)).toEqual(forms);
  });

  it('leaves the source cell disabled when the document turned read-only', async () => {
    // The cell is disabled by hand for the flight, and lit binds `disabled`
    // too. An Auto-analyze run takes the document read-only while it writes,
    // so lit writes disabled on every cell mid-flight; re-enabling this one
    // afterwards left a single editable cell in a read-only grid, and its
    // commits are dropped without a word.
    const { doc } = mount();
    let finish;
    vi.spyOn(doc, 'splitMorphemeMulti').mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const f = cell('mf:m-1');
    focus(f);
    f.setSelectionRange(0, 3);
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    paste.clipboardData = { getData: () => 'a-b' };
    f.dispatchEvent(paste);
    await settle(1);

    editor.setReadOnly(true);
    finish(true);
    await settle(6);

    expect(cell('mf:m-1').disabled).toBe(true);
  });
});

describe('a refused value', () => {
  it('loses its squiggle once Escape puts the saved value back', async () => {
    // The squiggle is added by hand at refusal time (nothing re-renders), and
    // nothing took it away when the text went back to a value that is fine.
    const { doc } = mount({ tagset: LEIPZIG });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'XYZ');
    c.dispatchEvent(new Event('blur', { bubbles: true }));
    await settle(6);
    expect(c.classList.contains('igt-field--invalid')).toBe(true);
    key(c, 'Escape');
    expect(c.value).toBe('PL');
    expect(c.classList.contains('igt-field--invalid')).toBe(false);
  });

  it('loses it when corrected to a legal value too', async () => {
    const { doc } = mount({ tagset: LEIPZIG });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'XYZ');
    c.dispatchEvent(new Event('blur', { bubbles: true }));
    await settle(6);
    type(c, 'NOM');
    c.dispatchEvent(new Event('blur', { bubbles: true }));
    await settle(6);
    expect(glossOf(doc).value).toBe('NOM');
    expect(cell('ma:m-1:Gloss').classList.contains('igt-field--invalid')).toBe(false);
  });
});

describe('Escape', () => {
  it('leaves a cell it emptied styled as empty', () => {
    // Typing flips the filled/empty classes by hand; the revert did not flip
    // them back, and lit only rewrites the class attribute when one of its own
    // interpolations changes.
    mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'x');
    expect(c.classList.contains('igt-field--filled')).toBe(true);
    key(c, 'Escape');
    expect(c.value).toBe('');
    expect(c.classList.contains('igt-field--empty')).toBe(true);
    expect(c.classList.contains('igt-field--filled')).toBe(false);
  });
});

describe('while an IME composition is open', () => {
  // Enter confirms a candidate, Escape cancels the composition, Tab may
  // convert: none of them is the editor's until the composition is over.
  const composing = { isComposing: true };

  it('Enter, Tab and Escape stay with the composition on an annotation cell', async () => {
    const { doc } = mount();
    const spy = vi.spyOn(doc, 'updateMorphemeSpan');
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'ni');
    for (const k of ['Enter', 'Tab', 'Escape']) {
      const e = key(c, k, composing);
      expect(e.defaultPrevented).toBe(false);
    }
    await settle(6);
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('ni');
    expect(spy).not.toHaveBeenCalled();
  });

  it('and on a morpheme form cell', async () => {
    mount();
    const f = cell('mf:m-1');
    focus(f);
    type(f, 'ni');
    key(f, 'Enter', composing);
    key(f, 'Escape', composing);
    await settle(6);
    expect(document.activeElement).toBe(f);
    expect(f.value).toBe('ni');
  });

  it('and on a translation field', async () => {
    mount();
    const t = cell('sa:s-1:Translation');
    focus(t);
    type(t, 'ni');
    key(t, 'Enter', composing);
    await settle(6);
    expect(document.activeElement).toBe(t);
    expect(t.value).toBe('ni');
  });
});

describe('Ctrl+Backspace on a word', () => {
  it('with nothing unverified holds position and says so, as Ctrl+Enter does', async () => {
    // It used to suppress the cell's commit and hop regardless, so on a word
    // with no proposal it silently dropped whatever the cell held.
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const spy = vi.spyOn(doc, 'discardWordAnalysis');
    const c = cell('ma:m-1:Gloss');
    focus(c);
    const e = key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('PL');
    expect(spy).not.toHaveBeenCalled();
    expect(notifyInfo).toHaveBeenCalled();
  });

  it('with text typed and not yet saved is left to the browser, and the text is kept', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const spy = vi.spyOn(doc, 'discardWordAnalysis');
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'PLX');
    const e = key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('PLX');
    expect(spy).not.toHaveBeenCalled();
  });

  it('over an untouched cell of a word with a proposal discards it', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const spy = vi.spyOn(doc, 'discardWordAnalysis').mockResolvedValue(true);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    const e = key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(spy).toHaveBeenCalledWith('w-1', { morphemes: true });
  });
});

describe('a failed save', () => {
  it('puts the typed value back with the SAVED value as what Escape reverts to', async () => {
    const { doc, client } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    // The server holds PL: the refetch after the refusal reads that.
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const update = client.spans.update;
    client.spans.update = () => {
      throw new Error('boom');
    };
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'NOM');
    c.blur();
    await settle(6);
    client.spans.update = update;
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('NOM');
    expect(c.dataset.orig).toBe('PL');
    key(c, 'Escape');
    expect(c.value).toBe('PL');
  });
});

describe('a save refused after the user moved on to the next cell', () => {
  it('leaves focus there, so what is typed next goes into that cell and not after the refused value', async () => {
    const { doc, client } = mount();
    // The server holds no gloss: the refetch after the refusal reads that.
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const create = client.spans.create;
    let hold;
    client.spans.create = async () => {
      await new Promise((r) => (hold = r));
      throw Object.assign(new Error('HTTP 409 changed'), { status: 409 });
    };
    const a = cell('ma:m-1:Gloss');
    const b = cell('ma:m-2:Gloss');
    focus(a);
    type(a, 'DOG');
    // Enter's move: into the next word's cell, nothing typed there yet.
    focus(b);
    await settle(6);
    hold();
    await settle(30);
    client.spans.create = create;
    expect(document.activeElement).toBe(b);
    expect(b.value).toBe('');
    // The refused value is back in its own cell, unsent.
    expect(a.value).toBe('DOG');
    expect(editor._cells.unsentOf(a.dataset.cellKey)).toBeTruthy();
    type(b, 'CHASE');
    b.blur();
    await settle(6);
    const sent = client.calls
      .filter((c) => c.kind === 'spans.create')
      .map((c) => [c.args[1], c.args[2]]);
    expect(sent).toEqual([[['m-2'], 'CHASE']]);
  });
});

describe('saves that keep failing', () => {
  it('leave focus in the cell the user moved on to, and send each value once', async () => {
    // Every save refused. Taking focus back to a failed cell commits the cell
    // the user is in, whose save fails in turn and takes focus back, forever.
    const { doc, client } = mount();
    let creates = 0;
    client.spans.create = () => {
      creates += 1;
      throw new Error('refused');
    };
    const a = cell('ma:m-1:Gloss');
    const b = cell('ma:m-2:Gloss');
    // Somewhere else to be: any cell outside the morpheme rows.
    const c = [...host.querySelectorAll('[data-cell-key]')].find(
      (el) => !el.dataset.cellKey.startsWith('ma:'),
    );
    focus(a);
    type(a, 'AAA');
    focus(b);
    type(b, 'BBB');
    focus(c);
    type(c, 'CCC');
    await settle(30);
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('CCC');
    // a, then b in its own turn behind a's refusal.
    expect(creates).toBe(2);
    expect(doc.isSaving).toBe(false);
  });
});

describe('an edit made behind a refused one', () => {
  it('is sent, and only the refused one comes back into its cell', async () => {
    // Gloss a (refused after a moment), then b while a is on its way. The
    // refusal's refetch takes both off the screen, b is still sent, and only
    // a comes back, without focus, since focus is in a cell with typed text.
    const { doc, client } = mount();
    const before = JSON.parse(JSON.stringify(doc.raw));
    client.documents.get = async () => JSON.parse(JSON.stringify(before));
    const create = client.spans.create;
    const sent = [];
    let hold;
    let first = true;
    client.spans.create = async (...args) => {
      if (!first) {
        sent.push(args);
        return create(...args);
      }
      first = false;
      await new Promise((r) => (hold = r));
      throw new Error('refused');
    };
    const a = cell('ma:m-1:Gloss');
    const b = cell('ma:m-2:Gloss');
    const c = [...host.querySelectorAll('[data-cell-key]')].find(
      (el) => !el.dataset.cellKey.startsWith('ma:'),
    );
    focus(a);
    type(a, 'AAA');
    focus(b);
    type(b, 'BBB');
    focus(c);
    type(c, 'CCC');
    await settle(6);
    hold();
    await settle(30);
    client.spans.create = create;
    expect(document.activeElement).toBe(c);
    expect(a.value).toBe('AAA');
    expect(editor._cells.unsentOf(a.dataset.cellKey)).toBeTruthy();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('BBB');
    expect(editor._cells.unsentOf(b.dataset.cellKey)).toBeNull();
    expect(doc.isSaving).toBe(false);
  });
});

describe('a cell that is focused but untouched', () => {
  it('shows a value that changed underneath it, and takes it as the new baseline', async () => {
    // What a whole-word accept does to the very cell it was pressed in: the
    // guess it showed becomes a span, and the cell, still focused, went on
    // showing nothing.
    const { doc } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('PL');
    expect(c.dataset.orig).toBe('PL');
  });

  it('is left alone once the user has typed into it', async () => {
    const { doc } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, 'x');
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    expect(c.value).toBe('x');
    expect(c.dataset.orig).toBe('');
  });
});

describe('Ctrl+Backspace on the last word of the page', () => {
  it('keeps focus in the grid rather than dropping it to the body', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-2', 'Gloss', 'PL', MACHINE);
    await settle(6);
    vi.spyOn(doc, 'discardWordAnalysis').mockResolvedValue(true);
    const c = cell('ma:m-2:Gloss');
    focus(c);
    key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(host.contains(document.activeElement)).toBe(true);
    expect(document.activeElement.dataset.confirmWord).toBe('w-2');
  });
});

describe('Ctrl+Enter while the picker is open', () => {
  it('is the whole-word accept even after arrowing through the list', async () => {
    const { doc } = mount({ tagset: LEIPZIG });
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    key(c, 'ArrowDown');
    key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(c.value).toBe('PL');
    expect(glossOf(doc).value).toBe('PL');
    // A human-made word: nothing to accept, and it says so.
    expect(notifyInfo).toHaveBeenCalled();
  });
});

describe('Escape on a list opened with Alt+Down', () => {
  it('closes the list only and keeps the cell, unlike a list that opened on its own', async () => {
    // The one-press revert for a governed cell (whose list opens on focus)
    // had swallowed this case too: on an ungoverned cell Escape closed the
    // list the user had asked for AND left the cell.
    const { doc } = mount();
    // Two morphemes sharing a form, one glossed: the other has a list to offer.
    await doc.updateMorphemeForm('m-1', 'xx');
    await doc.updateMorphemeForm('m-2', 'xx');
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const c = cell('ma:m-2:Gloss');
    focus(c);
    expect(document.querySelector('.igt-alts')).toBeNull();
    key(c, 'ArrowDown', { altKey: true });
    expect(document.querySelector('.igt-alts')).not.toBeNull();
    key(c, 'Escape');
    expect(document.querySelector('.igt-alts')).toBeNull();
    expect(document.activeElement).toBe(c);
    expect(c.value).toBe('');
  });
});

describe('a focus target handed to a mutation', () => {
  it('is dropped when the mutation turns out to be a no-op', async () => {
    // Otherwise the next unrelated render honored it, wherever focus was.
    mount();
    await editor._runThenFocus({ cellKey: 'ma:m-2:Gloss' }, async () => false);
    expect(editor._pendingFocus).toBeNull();
  });

  it('is honored by the render the mutation causes', async () => {
    const { doc } = mount();
    await editor._runThenFocus({ cellKey: 'ma:m-2:Gloss' }, () =>
      doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null),
    );
    expect(document.activeElement).toBe(cell('ma:m-2:Gloss'));
  });
});

describe('the whole-word chords in an orthography cell', () => {
  it('Ctrl+Enter accepts the word from there too', async () => {
    // The orthography cells were the one part of a word's column without the
    // chord, so Ctrl+Enter there degraded to a plain Enter.
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', MACHINE);
    await settle(6);
    const spy = vi.spyOn(doc, 'confirmWordAnalysis').mockResolvedValue(true);
    const c = cell('or:w-1:IPA');
    expect(c).toBeTruthy();
    focus(c);
    const e = key(c, 'Enter', { ctrlKey: true });
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(spy).toHaveBeenCalledWith('w-1', expect.any(Array), { morphemes: true, links: [] });
  });
});

describe('Backspace at the start of a morpheme form', () => {
  const TWO = [
    // Morphemes share their word's extent and differ by precedence and form.
    { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'th' } },
    { id: 'm-2', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 'e' } },
  ];

  it('merges into the previous morpheme when plain', async () => {
    const { doc } = mount({ morphemes: TWO });
    const spy = vi.spyOn(doc, 'mergeMorphemes').mockResolvedValue(true);
    const c = cell('mf:m-2');
    focus(c);
    c.setSelectionRange(0, 0);
    const e = key(c, 'Backspace');
    await settle(6);
    expect(e.defaultPrevented).toBe(true);
    expect(spy).toHaveBeenCalledWith('m-2', 'e');
  });

  it('is left to the browser under Alt, Ctrl or Cmd', async () => {
    // Option+Backspace is delete-word on a Mac and Ctrl+Backspace is
    // delete-word elsewhere; a structural merge must not ride on either.
    const { doc } = mount({ morphemes: TWO });
    const spy = vi.spyOn(doc, 'mergeMorphemes').mockResolvedValue(true);
    const c = cell('mf:m-2');
    focus(c);
    type(c, 'atx'); // edited, so the whole-word discard stands down too
    c.setSelectionRange(0, 0);
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const e = key(c, 'Backspace', init);
      await settle(6);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(spy).not.toHaveBeenCalled();
  });
});

// H-ANALYZE-1: the merge joined the stored forms, so letters typed into the
// cell and not yet committed were dropped without a word.
describe('Backspace at the start of a morpheme just typed in', () => {
  const the = () => cell('mf:m-1');
  const second = () => host.querySelectorAll('input[data-word="w-1"][data-prec]')[1];

  it('takes a split back with the letters typed since', async () => {
    const { doc } = mount();
    focus(the());
    type(the(), 'dog');
    key(the(), '-');
    await settle(6);
    type(second(), 's');
    second().setSelectionRange(0, 0);
    key(second(), 'Backspace');
    await settle(6);
    expect(formsOf(doc)).toEqual(['dogs']);
    expect(formCells()).toEqual(['dogs']);
  });

  it('merges the text in the cell, not the form stored before it', async () => {
    const { doc } = mount({
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'dog' } },
        { id: 'm-2', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 's' } },
      ],
    });
    const c = cell('mf:m-2');
    focus(c);
    type(c, 'zes');
    c.setSelectionRange(0, 0);
    key(c, 'Backspace');
    await settle(6);
    expect(formsOf(doc)).toEqual(['dogzes']);
    expect(formCells()).toEqual(['dogzes']);
  });
});

describe('Delete at the end of a morpheme form', () => {
  const DOGS = () => [
    { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'dog' } },
    { id: 'm-2', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 's' } },
  ];
  const shown = (doc) =>
    doc.sentences[0].tokens[0].morphemes.map((m) => ({ id: m.id, metadata: m.metadata }));

  it('leaves what Backspace at the start of the next one leaves, with the caret at the joint', async () => {
    const results = [];
    for (const [id, at, k] of [
      ['m-2', 0, 'Backspace'],
      ['m-1', 3, 'Delete'],
    ]) {
      const { doc } = mount({ morphemes: DOGS() });
      const c = cell(`mf:${id}`);
      focus(c);
      c.setSelectionRange(at, at);
      const e = key(c, k);
      await settle(6);
      expect(e.defaultPrevented).toBe(true);
      const now = cell('mf:m-1');
      expect(document.activeElement).toBe(now);
      expect([now.value, now.selectionStart, now.selectionEnd]).toEqual(['dogs', 3, 3]);
      results.push(shown(doc));
      editor.destroy();
      host.remove();
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[1].map((m) => m.metadata.form)).toEqual(['dogs']);
  });

  it('merges the text in the cell, not the form stored before it', async () => {
    const { doc } = mount({ morphemes: DOGS() });
    const c = cell('mf:m-1');
    focus(c);
    type(c, 'cat');
    c.setSelectionRange(3, 3);
    key(c, 'Delete');
    await settle(6);
    expect(formsOf(doc)).toEqual(['cats']);
    c.blur();
    await settle(6);
    expect(formsOf(doc)).toEqual(['cats']);
    expect(formCells()).toEqual(['cats']);
  });

  it('is left to the browser before the end, over a selection, with a modifier and in the last one', async () => {
    const { doc } = mount({ morphemes: DOGS() });
    const spy = vi.spyOn(doc, 'mergeMorphemes').mockResolvedValue(true);
    const press = async (id, from, to, init) => {
      const c = cell(`mf:${id}`);
      focus(c);
      c.setSelectionRange(from, to);
      const e = key(c, 'Delete', init);
      await settle(6);
      expect(e.defaultPrevented).toBe(false);
    };
    await press('m-1', 2, 2);
    await press('m-1', 0, 3);
    await press('m-1', 3, 3, { shiftKey: true });
    await press('m-1', 3, 3, { altKey: true });
    await press('m-2', 1, 1);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('a press on the mark between two morphemes', () => {
  const press = (init = {}) => {
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init });
    host.querySelector('.igt-morph-joiner').dispatchEvent(e);
    return e;
  };

  it('puts the caret at the start of the one after it, where Backspace merges', async () => {
    const { doc } = mount({
      morphemes: [
        { id: 'm-1', text: 'text-1', begin: 0, end: 3, precedence: 1, metadata: { form: 'dog' } },
        { id: 'm-2', text: 'text-1', begin: 0, end: 3, precedence: 2, metadata: { form: 's' } },
      ],
    });
    press({ button: 2 });
    expect(document.activeElement).not.toBe(cell('mf:m-2'));
    expect(press().defaultPrevented).toBe(true);
    const c = cell('mf:m-2');
    expect(document.activeElement).toBe(c);
    expect([c.selectionStart, c.selectionEnd]).toEqual([0, 0]);
    expect(host.querySelector('.igt-morph-joiner').hasAttribute('tabindex')).toBe(false);
    key(c, 'Backspace');
    await settle(6);
    expect(formsOf(doc)).toEqual(['dogs']);
  });
});

// H-ANALYZE-3: the discard drew first and took the cell away, so the hop had
// no place to start from and focus fell to the page.
describe('Ctrl+Backspace from the second morpheme of a proposal', () => {
  const PROPOSED = [
    {
      id: 'm-1',
      text: 'text-1',
      begin: 0,
      end: 3,
      precedence: 1,
      metadata: { form: 'th', prov: 'inferred' },
    },
    {
      id: 'm-2',
      text: 'text-1',
      begin: 0,
      end: 3,
      precedence: 2,
      metadata: { form: 'e', prov: 'inferred' },
    },
  ];

  for (const k of ['mf:m-2', 'ma:m-2:Gloss']) {
    it(`goes to the next word on the row (${k})`, async () => {
      const { doc } = mount({
        morphemes: [
          ...PROPOSED,
          { id: 'm-3', text: 'text-1', begin: 4, end: 7, precedence: 1, metadata: {} },
        ],
      });
      const c = cell(k);
      focus(c);
      key(c, 'Backspace', { ctrlKey: true });
      await settle(6);
      expect(doc.sentences[0].tokens[0].morphemes).toHaveLength(1);
      expect(document.activeElement?.dataset.cellKey).toBe(k.replace('m-2', 'm-3'));
    });
  }

  it('on the last word keeps focus on the word', async () => {
    const at = (m) => ({ ...m, begin: 4, end: 7 });
    const { doc } = mount({
      morphemes: PROPOSED.map(at),
      prepare: (raw) => {
        const words = raw.textLayers[0].tokenLayers.find((l) => l.id === 'wordL');
        words.tokens = words.tokens.filter((w) => w.begin <= 4);
      },
    });
    const c = cell('ma:m-2:Gloss');
    focus(c);
    key(c, 'Backspace', { ctrlKey: true });
    await settle(6);
    expect(doc.sentences[0].tokens[1].morphemes).toHaveLength(1);
    expect(document.activeElement?.closest('[data-word-col]')?.dataset.wordCol).toBe(
      doc.sentences[0].tokens[1].id,
    );
  });
});

// H-ANALYZE-6: the right piece was cut from the start of the selection.
it('a hyphen typed over selected letters of a form replaces them', async () => {
  const { doc } = mount();
  const c = cell('mf:m-1');
  focus(c);
  type(c, 'dogs');
  c.setSelectionRange(3, 4);
  key(c, '-');
  await settle(6);
  expect(formsOf(doc)).toEqual(['dog', '']);
});

// H-ANALYZE-7: a lone space was stored as a gloss that looked empty.
describe('a value of only spaces', () => {
  it('stores nothing in an empty cell, which shows empty', async () => {
    const { doc, client } = mount();
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, ' ');
    key(c, 'Enter');
    await settle(6);
    expect(glossOf(doc)).toBeFalsy();
    expect(client.calls.map((x) => x.kind)).not.toContain('spans.create');
    expect(c.value).toBe('');
    expect(c.classList.contains('igt-field--empty')).toBe(true);
  });

  it('clears a stored value, as an emptied cell does', async () => {
    const { doc } = mount();
    await doc.updateMorphemeSpan('m-1', 'Gloss', 'PL', null);
    await settle(6);
    const c = cell('ma:m-1:Gloss');
    focus(c);
    type(c, '  ');
    c.blur();
    await settle(6);
    expect(glossOf(doc)).toBeFalsy();
    expect(c.value).toBe('');
  });

  it('is an empty morpheme form', async () => {
    const { doc } = mount();
    const c = cell('mf:m-1');
    focus(c);
    type(c, ' ');
    c.blur();
    await settle(6);
    expect(formsOf(doc)).toEqual(['']);
    expect(c.value).toBe('');
  });
});

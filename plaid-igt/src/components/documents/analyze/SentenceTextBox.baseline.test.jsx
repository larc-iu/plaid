// Edit text on a sentence in Analyze sends what the Baseline tab sends for the
// same change: the same keys typed at the same place of the text, in each
// tab, on two servers that hold the same document. Every request is compared,
// those after the edit too (a morpheme's form that follows its word, the stamp
// of a retyped segment), and the document each server ends with.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRawDoc, resetIds } from '@/domain/test-helpers.js';
import { segmentServer } from '@/test/segmentServer.js';
import {
  click,
  mountTab,
  openDocument,
  press,
  typeOver,
  untilSaved,
} from '@/test/sentenceTextPage.jsx';

vi.mock('./AutoAnalyzeDialog.jsx', () => ({ AutoAnalyzeDialog: () => null }));

// Three lines, the middle one edited, each a sentence with the line break
// after it. The words before it hold an astral letter, a letter with a mark
// that has no composed form, and right-to-left script, so an offset counted
// in the wrong unit lands elsewhere.
const FIRST = 'Ba 𐌰𐌱 q\u0303o.';
const LAST = 'שלום עולם.';
const cps = (s) => [...s].length;

function documentOf(middle) {
  const body = `${FIRST}\n${middle}\n${LAST}`;
  const points = [...body];
  const words = [];
  points.forEach((c, i) => {
    if (!/[\p{L}\p{M}]/u.test(c)) return;
    const last = words[words.length - 1];
    if (last?.end === i) last.end = i + 1;
    else words.push({ id: `w-${words.length + 1}`, begin: i, end: i + 1 });
  });
  const a = cps(FIRST) + 1;
  const b = a + cps(middle) + 1;
  const raw = buildRawDoc({
    body,
    words,
    morphemes: words.map((w, i) => ({
      id: `m-${i + 1}`,
      text: 'text-1',
      begin: w.begin,
      end: w.end,
      precedence: 1,
      metadata: { form: points.slice(w.begin, w.end).join('') },
    })),
    sentences: [
      { id: 's-1', begin: 0, end: a },
      { id: 's-2', begin: a, end: b },
      { id: 's-3', begin: b, end: points.length },
    ],
    alignmentTokens: [
      {
        id: 'seg-a',
        text: 'text-1',
        begin: a,
        end: b - 1,
        metadata: { timeBegin: 1, timeEnd: 2, prov: 'inferred', source: 'service:asr' },
      },
    ],
  });
  const morphemes = raw.textLayers[0].tokenLayers.find((l) => l.id === 'morphL');
  morphemes.spanLayers[0].spans = words.map((w, i) => ({
    id: `g-${i + 1}`,
    tokens: [`m-${i + 1}`],
    value: `G${i + 1}`,
  }));
  return raw;
}

const MIDDLE = 'The big cat, a 𐌲𐌰 saw.';
const at = (needle, from = MIDDLE) => from.indexOf(needle);

// `[start, end, text]` in UTF-16 of the sentence, one after another.
const EDITS = {
  'a letter changed inside a word': [[at('ig'), at('ig') + 1, 'a']],
  'a letter added at the end of a word': [[at(' cat'), at(' cat'), 'g']],
  'a word added': [[at('cat'), at('cat'), 'old ']],
  'a word deleted': [[at('big '), at('big ') + 4, '']],
  'two words joined': [[at(' cat'), at(' cat') + 1, '']],
  'a word split': [[at('ig'), at('ig'), ' ']],
  'a word typed over whole': [[at('cat'), at('cat') + 3, 'dog']],
  'punctuation changed': [[at(','), at(',') + 1, ';']],
  'punctuation deleted': [[at(','), at(',') + 1, '']],
  'the first character changed': [[0, 1, 't']],
  'text typed before the first character': [[0, 0, 'So ']],
  'the first word deleted': [[0, 4, '']],
  'the last character changed': [[MIDDLE.length - 1, MIDDLE.length, '!']],
  'text typed after the last character': [[MIDDLE.length, MIDDLE.length, ' Yes']],
  'the last character deleted': [[MIDDLE.length - 1, MIDDLE.length, '']],
  'an astral letter typed after another': [[at('𐌰 '), at('𐌰 '), '𐌱']],
  'an astral letter deleted': [[at('𐌲𐌰'), at('𐌲𐌰') + 2, '']],
  'a combining mark typed': [[at('cat') + 1, at('cat') + 1, 'q\u0303']],
  'right-to-left text typed': [[at('cat'), at('cat') + 3, 'חתול']],
  'the whole sentence typed over': [[0, MIDDLE.length, 'Nothing else.']],
  'several places edited': [
    [0, 1, 't'],
    [at('cat'), at('cat') + 3, 'cats'],
    [MIDDLE.length + 1, MIDDLE.length + 1, '..'],
  ],
  'typed and corrected': [
    [at('big'), at('big'), 'x'],
    [at('big'), at('big') + 1, ''],
    [at('big') + 3, at('big') + 3, 'ger'],
  ],
};

// The requests without what names one run of them: the ids a server minted
// and the keys.
const requests = (server) =>
  JSON.stringify(server.sent.map(({ kind, args, ops }) => [kind, args, ops]));

async function saveIn(tab, middle, edits) {
  resetIds();
  const server = segmentServer(documentOf(middle));
  const named = [];
  const { withOperation } = server.client;
  server.client.withOperation = (name, ...rest) => {
    named.push(name);
    return withOperation(name, ...rest);
  };
  const doc = openDocument(server);
  const view = await mountTab(tab, doc);
  const buttons = () => [...view.container.querySelectorAll('button')];
  let front = 0;
  if (tab === 'baseline') {
    await click(buttons().find((b) => b.textContent.includes('Edit text')));
    front = FIRST.length + 1;
  } else {
    await click(view.container.querySelectorAll('.igt-text-edit')[1]);
  }
  const box = () => view.container.querySelector('textarea:not(.igt-field)');
  expect(box().value.slice(front, front + middle.length)).toBe(middle);
  if (tab === 'analyze') expect(box().value).toBe(middle);
  for (const [start, end, text] of edits) await typeOver(box(), front + start, front + end, text);
  if (tab === 'baseline') {
    await click(buttons().find((b) => b.textContent.includes('Save changes')));
  } else {
    await press(box(), 'Enter');
  }
  const questions = [];
  await untilSaved(doc, questions);
  expect(doc.errors).toEqual([]);
  expect(box()).toBe(null);
  const result = {
    requests: requests(server),
    stored: JSON.stringify(server.stored),
    shown: JSON.stringify(doc.raw.textLayers),
    body: server.body,
    sent: server.sent.length,
    questions,
    named,
  };
  await view.unmount();
  return result;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Edit text on a sentence sends what the Baseline tab sends', () => {
  for (const [name, edits] of Object.entries(EDITS)) {
    it(`for ${name}`, async () => {
      const baseline = await saveIn('baseline', MIDDLE, edits);
      const analyze = await saveIn('analyze', MIDDLE, edits);
      expect(baseline.sent).toBeGreaterThan(0);
      expect(analyze.body).toBe(baseline.body);
      expect(analyze.body.startsWith(`${FIRST}\n`)).toBe(true);
      expect(analyze.body.endsWith(`\n${LAST}`)).toBe(true);
      expect(analyze.requests).toBe(baseline.requests);
      expect(analyze.stored).toBe(baseline.stored);
      expect(analyze.shown).toBe(baseline.shown);
      // The same question when something is deleted, none for a change that
      // keeps every annotation, which the Baseline tab mentions.
      expect(analyze.questions).toEqual(baseline.questions.filter((q) => /Deletes/.test(q)));
      expect(analyze.named).toContain('Edit text of sentence 2');
    });
  }

  it('for a right-to-left sentence', async () => {
    const middle = 'הכלב רץ מהר.';
    for (const edits of [
      [[1, 2, 'ק']],
      [[5, 5, 'לא ']],
      [[middle.length, middle.length, '!']],
      [[0, 5, '']],
    ]) {
      const baseline = await saveIn('baseline', middle, edits);
      const analyze = await saveIn('analyze', middle, edits);
      expect(analyze.requests).toBe(baseline.requests);
      expect(analyze.stored).toBe(baseline.stored);
    }
  });
});

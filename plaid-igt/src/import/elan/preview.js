// A built ELAN document's sentence as interlinear rows, for the review step.
//
// The tier rows say where each tier goes and the counts say how much there is,
// but only the lines themselves say whether the mapping is RIGHT: a gloss tier
// mapped as a word field, a morpheme tier left off, or a corpus whose morph
// tier is there and empty, all read correctly as numbers and wrongly at a
// glance. This is the same sentence the import would write, laid out the way
// the Analyze tab will show it.

import { joinerBetween } from '@/domain/affixMarkers';
import { isOrthographyKey, orthographyName } from '@/domain/igtConfig';
import { planEntries } from '@/import/analysisVocabulary';
import { buildItemNumbers } from '@/domain/vocabDictionary';
import { t } from '@ui/lib/i18n.js';

const textOf = (chars, span) => chars.slice(span.begin, span.end).join('');

// First-seen order across the sentence's words, which is the order the
// builder met the tiers in.
const namesIn = (maps) => {
  const seen = [];
  for (const map of maps) {
    for (const name of Object.keys(map || {})) if (!seen.includes(name)) seen.push(name);
  }
  return seen;
};

// The text of each morpheme of a word, its joiner to the one before it
// first, with the morpheme's annotation: `[{text, ann, blank}]`, none where
// every one is blank.
const piecesOf = (morphemes, texts) => {
  if (!texts.some((x) => (x ?? '') !== '')) return [];
  const items = texts.map((text, i) => ({ text, morphType: morphemes[i].morphType }));
  return items.map((m, i) => ({
    text: (i ? joinerBetween(items[i - 1], m) : '') + m.text,
    ann: morphemes[i].annotation ?? null,
    blank: (m.text ?? '') === '',
  }));
};
const joined = (pieces) => pieces.map((p) => p.text).join('');

/**
 * @param doc    one of the build's documents (writeDocuments.js)
 * @param index  which sentence
 * @returns {{
 *   text: string,
 *   ann: string|null,
 *   words: string[],
 *   wordAnns: Array<string|null>,
 *   rows: Array<{kind: 'orthography'|'word'|'morphemes'|'morpheme', name?: string, label: string,
 *     cells: string[], pieces?: Array<Array<{text, ann, blank}>>}>,
 *   unanalyzed: boolean[],
 *   fields: Array<[string, string]>,
 * }|null}  null when the document has no such sentence. `ann` and `wordAnns`
 *   are the annotations the sentence and each word come from, `name` the
 *   key a field's row is stored under, and `pieces` each cell of a row of
 *   morphemes, morpheme by morpheme (piecesOf)
 */
export function previewSentence(doc, index = 0) {
  const sentence = doc?.sentences?.[index];
  if (!sentence) return null;
  const chars = [...(doc.body ?? '')];
  const words = (doc.words || []).filter((w) => w.sentenceIndex === index);

  const wordFieldNames = namesIn(words.map((w) => w.fields));
  const rows = [];
  for (const name of wordFieldNames.filter((n) => isOrthographyKey(n))) {
    rows.push({
      kind: 'orthography',
      name,
      label: orthographyName(name),
      cells: words.map((w) => w.fields?.[name] ?? ''),
    });
  }
  for (const name of wordFieldNames.filter((n) => !isOrthographyKey(n))) {
    rows.push({ kind: 'word', name, label: name, cells: words.map((w) => w.fields?.[name] ?? '') });
  }

  // A word the source never segmented has no morphemes, and reads as itself.
  const unanalyzed = words.map((w) => !(w.morphemes || []).length);
  const anyMorphemes = unanalyzed.some((u) => !u);
  if (anyMorphemes) {
    const pieces = words.map((w, i) =>
      unanalyzed[i]
        ? []
        : piecesOf(
            w.morphemes,
            // A sole morpheme with no form of its own shows the word's.
            w.morphemes.map((m) => m.form ?? textOf(chars, w)),
          ),
    );
    rows.push({
      kind: 'morphemes',
      label: t('Morphemes'),
      cells: words.map((w, i) => (unanalyzed[i] ? textOf(chars, w) : joined(pieces[i]))),
      pieces,
    });
    const morphFieldNames = namesIn(words.flatMap((w) => (w.morphemes || []).map((m) => m.fields)));
    for (const name of morphFieldNames) {
      const values = words.map((w) =>
        piecesOf(
          w.morphemes || [],
          (w.morphemes || []).map((m) => m.fields?.[name] ?? ''),
        ),
      );
      rows.push({
        kind: 'morpheme',
        name,
        label: name,
        cells: values.map(joined),
        pieces: values,
      });
    }
  }

  return {
    text: textOf(chars, sentence).trim(),
    ann: sentence.annotation ?? null,
    words: words.map((w) => textOf(chars, w)),
    wordAnns: words.map((w) => w.annotation ?? null),
    rows,
    unanalyzed: anyMorphemes ? unanalyzed : words.map(() => false),
    fields: Object.entries(sentence.fields || {}).filter(([, v]) => (v ?? '') !== ''),
  };
}

/** The batch in numbers, for the line beside the Import button. */
export const elanCounts = (build) => {
  if (!build) return '';
  const written = build.documents;
  const stats = build.stats;
  // Each count is its own phrase, and `{n}` inside the plural writes the
  // number as it is, with no grouping.
  return [
    t('{n, plural, one {{n} document} other {{n} documents}}', { n: written.length }),
    t('{n, plural, one {{n} sentence} other {{n} sentences}}', { n: stats.sentences }),
    // The words of the tiers and those made from the sentences' text.
    t('{n, plural, one {{n} word} other {{n} words}}', {
      n: stats.words + (stats.wordsFromText ?? 0),
    }),
    stats.morphemes
      ? t('{n, plural, one {{n} morpheme} other {{n} morphemes}}', { n: stats.morphemes })
      : null,
    stats.alignments
      ? t('{n, plural, one {{n} time-aligned segment} other {{n} time-aligned segments}}', {
          n: stats.alignments,
        })
      : null,
    stats.speakers.length ? t('speakers: {names}', { names: stats.speakers.join(', ') }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
};

// The entry key that holds a morpheme type (analysisVocabulary.js).
const MORPH_TYPE_KEY = 'morphType';

/**
 * The vocabulary entries an import would make and those its morphemes link
 * to, from the groups the counts are made of (groupAnalysis), for the Import
 * card's list. No second pass: the new entries are planEntries' own, in the
 * order it makes them, and each entry's number is the one the vocabulary
 * page gives it once they are added after `existing` (buildItemNumbers).
 * Each list holds its first `cap` (`linkedCap`) and says how many more.
 *
 * @param groups  groupAnalysis's groups
 * @param glossKey  the entry key of the gloss (vocabularyFields)
 * @param existing  the target vocabulary's entries as read, or null for a new one
 * @returns {{
 *   made: Array<{id, form, number, gloss, values: Array<[string, string]>, uses}>,
 *   moreMade: number,
 *   linked: Array<{id, form, number, gloss, uses}>,
 *   moreLinked: number,
 * }}  `values` are `[key, value]`, the morpheme type first, then each entry
 *   field's in the order of its key
 */
export function vocabularyPreview(groups, { glossKey, existing = null, cap = 50, linkedCap = 10 }) {
  let n = 0;
  const { items, itemOf } = planEntries(groups, { glossKey, mint: () => `new:${(n += 1)}` });
  const before = existing || [];
  const numbers = buildItemNumbers([...before, ...items]);
  const usesOf = new Map();
  for (const g of groups)
    usesOf.set(itemOf.get(g.key), (usesOf.get(itemOf.get(g.key)) ?? 0) + g.uses.length);
  const made = items.slice(0, cap).map((it) => {
    const { [glossKey]: gloss, [MORPH_TYPE_KEY]: morphType, ...rest } = it.metadata;
    return {
      id: it.id,
      form: it.form,
      number: numbers.get(it.id) || '',
      gloss: gloss ?? '',
      values: [
        ...(morphType ? [[MORPH_TYPE_KEY, morphType]] : []),
        ...Object.keys(rest)
          .sort()
          .map((key) => [key, rest[key]]),
      ],
      uses: usesOf.get(it.id) ?? 0,
    };
  });
  // The entries already there, each once, in the order of their first key.
  const byId = new Map(before.map((it) => [it.id, it]));
  const seen = new Set();
  const linkedIds = [];
  for (const g of [...groups]
    .filter((x) => x.item)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (!seen.has(g.item)) {
      seen.add(g.item);
      linkedIds.push(g.item);
    }
  }
  const linked = linkedIds.slice(0, linkedCap).map((id) => {
    const it = byId.get(id);
    return {
      id,
      form: it?.form ?? '',
      number: numbers.get(id) || '',
      gloss: it?.metadata?.[glossKey] ?? '',
      uses: usesOf.get(id) ?? 0,
    };
  });
  return {
    made,
    moreMade: Math.max(0, items.length - cap),
    linked,
    moreLinked: Math.max(0, linkedIds.length - linkedCap),
  };
}

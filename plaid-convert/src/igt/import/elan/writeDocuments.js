// Documents written from the outcomes of an ELAN, TextGrid or subtitle
// import (outcomes.js), and from nothing else: each sentence, word,
// morpheme and field value is an outcome, and the writer only lays them out
// on a text it makes of the sentences. Pure.
//
// EAF HAS NO TEXT, so the body is the sentences' texts joined by line
// breaks, in reading order, and every offset is found on it. A word is a
// range of its sentence's text, a morpheme carries its own form, and a
// sentence keeps one time range, its own annotation's (or, for a reference
// annotation, the one it refers to).

import { makeCpIndexer, cutsAWord, composeOnEdges, placingSpelling } from '../align.js';
import { exactly, foldedSurfaces, formsOf, SPACES, textFromPieces } from './sentenceText.js';
import { outcomesOf } from './outcomes.js';
import { ownTimes, sourceOf } from './place.js';
import { BECOMES as B, KIND, baseOf, fieldOf, speakersOf, tierKey, tierName } from './settings.js';
import {
  INTERNAL_PROPERTIES,
  markedTypeOf,
  mixesTracks,
  readMorphForm,
  recordingName,
  trackSpeaker,
} from './buildDocuments.js';
import { readAffixMarkers } from '../../domain/affixMarkers.js';
import { DEFAULT_IGNORED_TOKENS, MEDIA_FILE_FIELD } from '../../domain/igtConfig.js';
import { tokenizeText } from '../../utils/tokenizationUtils.js';
import { byCodePoint } from '../../view/order.js';
import { cpLength, cpSlice } from '../../../client/codepoint.js';
import { keepTimeRule } from '../../domain/alignmentTimes.js';
import {
  isCurrentTiming,
  newTiming,
  timingProblem,
  usableTimings,
} from '../../domain/wordTimes.js';
import { nextWordOf } from '../../domain/textGridWordTimes.js';
import { nameKey } from '../../../ui/lib/nameKey.js';
import { message, msg } from '../../../messages.js';
import { CHANGE, change } from './changes.js';
import { speakerOfName } from './readEaf.js';
import { namedFiles } from './counts.js';
import { METADATA_STRING_LENGTH } from '../coreLimits.js';

/** EAF milliseconds → Plaid seconds. */
const toSeconds = (ms) => Math.round(ms) / 1000;
// A TextGrid's own times, which are finer than a millisecond, else its ms.
const beginOf = (ann) => ann.beginSeconds ?? toSeconds(ann.beginMs);
const endOf = (ann) => ann.endSeconds ?? toSeconds(ann.endMs);
const isTimed = (a) => a?.beginMs != null && a?.endMs != null;
const lineOf = (a) =>
  String(a.value ?? '')
    .replace(SPACES, ' ')
    .trim();

/** Where the field outcomes of a level are written. */
const SCOPE = { sentenceField: 'Sentence', wordField: 'Word', morphemeField: 'Morpheme' };

/**
 * Outcomes and documents of `files` under `settings`: today's build shape
 * plus `outcomes`. `options` as outcomesOf and writeDocuments take them.
 */
export function buildFromOutcomes(files, settings, options = {}) {
  const outcomes = outcomesOf(files, settings, options);
  return { ...writeDocuments(files, outcomes, settings, options), outcomes };
}

/**
 * The documents the outcomes give, one per file, with the schema they need
 * and their stats. `options`: mediaByFile, mediaTracks, recordMediaName
 * (default true), keepProperties (default true), ignoredTokens (the rule
 * that makes words of a sentence no tier gives words to), glossField
 * and entryTies (fieldOf).
 */
export function writeDocuments(files, outcomes, settings, options = {}) {
  const byFile = new Map(files.map((f) => [f.fileName, []]));
  for (const o of outcomes) byFile.get(o.file)?.push(o);
  const stats = {
    files: files.length,
    sentences: 0,
    words: 0,
    wordsFromText: 0,
    morphemes: 0,
    alignments: 0,
    wordTimes: 0,
    wordTimesNotKept: 0,
    morphTimes: 0,
    speakers: new Set(),
  };
  const schema = { fields: new Map(), orthographies: new Set() };
  // The fields in the order of their tiers, file by file, whether or not
  // a tier has a value: a field set on a tier with none is a field all the
  // same.
  for (const file of files) {
    for (const tier of file.tiers) {
      const { name } = tierName(tier);
      const setting = settings.get(tierKey(file, tier));
      const scope = setting && SCOPE[KIND[setting.becomes]?.to];
      if (!scope) continue;
      if (setting.becomes === B.SPELLING) schema.orthographies.add(setting.field || baseOf(name));
      else if (setting.becomes !== B.MORPH_TYPE) {
        const field = fieldOf(setting, name, options);
        if (!schema.fields.has(`${scope}:${field}`))
          schema.fields.set(`${scope}:${field}`, { name: field, scope });
      }
    }
  }
  const documents = files.map((f) =>
    writeDocument(f, byFile.get(f.fileName), settings, options, stats, schema),
  );
  return {
    documents,
    schema: {
      fields: [...schema.fields.values()],
      orthographies: [...schema.orthographies],
      documentMetadata: [...new Set(documents.flatMap((d) => Object.keys(d.metadata)))].map(
        (name) => ({ name }),
      ),
    },
    stats: { ...stats, speakers: [...stats.speakers].sort(byCodePoint) },
    warnings: [...batchWarnings(files, options.mediaByFile || null), ...noSentences(documents)],
    documentWarnings: documents.flatMap((doc) =>
      doc.warnings.map((text) => ({ text, document: doc.name })),
    ),
    losses: lossLines(documents),
  };
}

// The documents written with no sentence, in one line.
function noSentences(documents) {
  const names = documents.filter((d) => !d.sentences.length).map((d) => d.id);
  if (!names.length) return [];
  return [
    change(
      message(
        '{n, plural, one {# of {total} files has} other {# of {total} files have}} no sentences: {files}.',
        { n: names.length, total: documents.length, files: namedFiles(names) },
      ),
      CHANGE.NO_SENTENCES,
      { n: names.length, files: names },
    ),
  ];
}

/**
 * The documents' warnings, one line for each kind: a message said in several
 * documents with the same values but its count `n` (a plural argument) is
 * one line whose count is their sum. Anything else is one line for each
 * distinct text. Each `{text, documents, files}`, the documents by name and
 * by their files' names, which are one of a kind, in order.
 */
function lossLines(documents) {
  const lines = new Map();
  for (const doc of documents) {
    for (const text of doc.warnings) {
      const plain = typeof text === 'string';
      const { n, ...rest } = plain ? {} : text.values;
      // A count out of a file's own `total` is that file's, never summed: the
      // line says it as each of its files has it.
      const counted =
        !plain &&
        typeof n === 'number' &&
        text.message.includes('{n, plural') &&
        !('total' in rest);
      // A kind counted once for each file, its message with no count to sum
      // (placeholder times): the line's change has the files' count.
      const own = plain ? null : text.values.change;
      const perFile = !counted && typeof own?.n === 'number';
      const values = counted ? rest : plain ? null : text.values;
      const key = JSON.stringify(
        plain ? text : [text.message, own ? { ...values, change: { ...own, n: null } } : values],
      );
      const line = lines.get(key);
      if (!line) lines.set(key, { text, documents: [doc.name], files: [doc.id] });
      else {
        if (counted) {
          const merged = message(text.message, { ...rest, n: line.text.values.n + n });
          const c = merged.values.change;
          line.text = c ? change(merged, c.kind, { ...c, n: merged.values.n }) : merged;
        } else if (perFile) {
          const c = line.text.values.change;
          line.text = change(line.text, c.kind, { ...c, n: c.n + own.n });
        }
        if (!line.documents.includes(doc.name)) line.documents.push(doc.name);
        if (!line.files.includes(doc.id)) line.files.push(doc.id);
      }
    }
  }
  return [...lines.values()];
}

function writeDocument(eaf, outcomes, settings, options, stats, schema) {
  const byId = new Map();
  for (const tier of eaf.tiers)
    for (const a of tier.annotations) if (!byId.has(a.id)) byId.set(a.id, a);
  const annOf = (o) => byId.get(o.ann);
  // What lies on each unit, by kind of outcome.
  const on = new Map();
  for (const o of outcomes) {
    if (!o.unit || o.to === 'sentence') continue;
    if (!on.has(o.unit)) on.set(o.unit, { word: [], morpheme: [], fields: [] });
    const at = on.get(o.unit);
    (o.to === 'word' ? at.word : o.to === 'morpheme' ? at.morpheme : at.fields).push(o);
  }
  const onUnit = (id) => on.get(id) ?? { word: [], morpheme: [], fields: [] };
  // Words and morphemes of a unit in the order the outcomes give them.
  const ordered = (list) => [...list].sort((x, y) => x.order - y.order).map(annOf);
  const settingOf = (o) => settings.get(o.key);
  // A unit's field values joined, by field, in time order, else file order.
  const joined = (list, sep = ' ', into = Object.create(null)) => {
    const timed = list.every((o) => isTimed(sourceOf(byId, annOf(o))));
    const sorted = timed
      ? list
          .map((o, i) => ({ o, i, at: sourceOf(byId, annOf(o)).beginMs }))
          .sort((x, y) => x.at - y.at || x.i - y.i)
          .map((x) => x.o)
      : list;
    for (const o of sorted) {
      const name = fieldOf(settingOf(o), o.name, options);
      const v = String(o.value).trim();
      into[name] = into[name] == null ? v : `${into[name]}${sep}${v}`;
      if (SCOPE[o.to] && ![B.SPELLING, B.MORPH_TYPE].includes(settingOf(o).becomes))
        schema.fields.set(`${SCOPE[o.to]}:${name}`, { name, scope: SCOPE[o.to] });
      if (settingOf(o).becomes === B.SPELLING)
        schema.orthographies.add(settingOf(o).field || baseOf(o.name));
    }
    return into;
  };

  // The sentences in reading order, each with its text and its words.
  const pieces = orderUtterances(
    outcomes
      .filter((o) => o.to === 'sentence')
      .map((o) => ({ o, ann: annOf(o), source: sourceOf(byId, annOf(o)) ?? {} })),
  );
  let bodyU16 = '';
  for (const p of pieces) {
    p.words = ordered(onUnit(p.o.ann).word);
    let text = lineOf(p.ann);
    if (p.o.text === 'words') {
      const built = textFromPieces(p.words.map((w) => ({ kind: 'word', text: lineOf(w), ann: w })));
      text = built.text;
      p.at = built.words.map((w) => w.at);
    } else if (p.words.length) {
      const spelled = placingSpelling(text, formsOf(p.words), exactly);
      text = spelled.text;
      p.forms = spelled.forms;
    }
    p.text = text;
    p.beginU16 = bodyU16.length;
    bodyU16 += text;
    p.endU16 = bodyU16.length;
    bodyU16 += '\n';
  }
  const body = bodyU16.replace(/\n$/, '');
  const toCp = makeCpIndexer(body);
  // The sentence layer partitions the text: each sentence takes the line
  // break after it, the last runs to the end.
  pieces.forEach((p, i) => {
    p.sentEndU16 = i + 1 < pieces.length ? pieces[i + 1].beginU16 : body.length;
  });

  const ignoredTokens =
    options.ignoredTokens === undefined ? DEFAULT_IGNORED_TOKENS : options.ignoredTokens;
  const docWarnings = [...(eaf.warnings || [])];
  const sentences = [];
  const words = [];
  // The words with a time in the file, by sentence, and the times our own
  // export wrote: an ELAN file's by the annotation of their word, a
  // TextGrid's by that of their sentence, where each goes to a word of its
  // text (domain/textGridWordTimes.js).
  const timedWords = new Map();
  const timed = (si, entry) => {
    if (!timedWords.has(si)) timedWords.set(si, []);
    timedWords.get(si).push(entry);
  };
  const pairedTimes = new Map((eaf.wordTimes ?? []).map((time) => [time.word, time]));
  const timesBySentence = new Map();
  for (const time of eaf.wordTimes ?? []) {
    if (time.sentence == null) continue;
    if (!timesBySentence.has(time.sentence)) timesBySentence.set(time.sentence, []);
    timesBySentence.get(time.sentence).push(time);
  }
  const timeByText = (sentence, texts) => {
    const at = new Map();
    let passed = 0;
    const times = [...(timesBySentence.get(sentence) ?? [])];
    for (const time of times.sort((a, b) => beginOf(a) - beginOf(b))) {
      const i = nextWordOf(texts, passed, lineOf(time));
      if (i < 0) continue;
      at.set(i, time);
      passed = i + 1;
    }
    return at;
  };
  const alignments = [];
  const alignmentUtterances = [];
  let untimed = 0;
  // The sentences of each tier by the annotation they have their times from.
  // Several of one tier divide it, and its times are none of theirs. Those
  // of two tiers, two speakers' of one annotation, each keep them.
  const dividing = new Map();
  const divided = (p) => `${p.o.tier}\u0000${p.source.id}`;
  for (const p of pieces)
    if (p.text && isTimed(p.source)) dividing.set(divided(p), (dividing.get(divided(p)) ?? 0) + 1);
  let shared = 0;
  // Words found in their line only up to capitals, stored as the line
  // spells them (foldedSurfaces).
  let respelled = 0;
  pieces.forEach((p, si) => {
    const fields = Object.create(null);
    if (p.o.kept) {
      fields[p.o.kept] = String(p.ann.value).trim();
      schema.fields.set(`Sentence:${p.o.kept}`, { name: p.o.kept, scope: 'Sentence' });
    }
    joined(onUnit(p.o.ann).fields, ' ', fields);
    sentences.push({
      begin: toCp(p.beginU16),
      end: toCp(p.sentEndU16),
      fields,
      annotation: p.ann.id,
    });
    // Both its slots there and one with no time: a slot the file does not
    // have is said once, as such (M36).
    const slotted = p.source.slotIndex != null && p.source.endSlotIndex != null;
    if (p.text && slotted && !isTimed(p.source)) untimed += 1;
    if (p.text && isTimed(p.source) && dividing.get(divided(p)) > 1) shared += 1;
    else if (p.text && isTimed(p.source)) {
      alignments.push({
        begin: toCp(p.beginU16),
        end: toCp(p.endU16),
        timeBegin: beginOf(p.source),
        timeEnd: endOf(p.source),
        speaker: p.o.speaker || null,
      });
      alignmentUtterances.push(si + 1);
    }
    if (!p.text) return;

    // Each word's span: where the join put it, where it is found in the
    // sentence's own text, or, with no words from a tier, the words the
    // Tokenize rule makes of the text.
    let spans;
    if (p.o.text === 'words') {
      spans = p.words.map((w, i) => ({
        beginU16: p.beginU16 + p.at[i],
        endU16: p.beginU16 + p.at[i] + lineOf(w).length,
      }));
    } else if (p.words.length) {
      const found = foldedSurfaces(body, p.beginU16, p.endU16, p.forms);
      if (!found || cutsAWord(body, found.spans))
        throw new Error(`${eaf.fileName}: the words of ${p.ann.id} are not found in its text`);
      spans = found.spans;
      respelled += spans.filter((x, i) => body.slice(x.beginU16, x.endU16) !== p.forms[i]).length;
    } else if (!eaf.noWords) {
      const u16 = (cp) => p.beginU16 + cpSlice(p.text, 0, cp).length;
      const made = tokenizeText(p.text, ignoredTokens, [{ start: 0, end: cpLength(p.text) }]);
      const texts = made.map((t) => t.text);
      const times = timeByText(p.ann.id, texts);
      made.forEach((t, wi) => {
        const word = {
          begin: toCp(u16(t.begin)),
          end: toCp(u16(t.end)),
          sentenceIndex: si,
          fields: {},
          morphemes: [],
        };
        words.push(word);
        const time = times.get(wi);
        if (time) timed(si, { word, text: t.text, time, of: t.text });
        stats.wordsFromText += 1;
      });
      return;
    } else spans = [];
    const textAt = (span) => body.slice(span.beginU16, span.endU16);
    const times = timeByText(p.ann.id, spans.map(textAt));
    p.words.forEach((w, wi) => {
      const span = spans[wi];
      if (!span || span.beginU16 >= span.endU16)
        throw new Error(`${eaf.fileName}: the word ${w.id} has no place in its sentence`);
      const wordOn = onUnit(w.id);
      const morphemes = ordered(wordOn.morpheme).map((m, mi, all) => {
        const { fields: mOn } = onUnit(m.id);
        const types = mOn.filter((o) => settingOf(o).becomes === B.MORPH_TYPE);
        const named = types.map((o) => String(o.value).trim()).join(' ');
        const raw = String(m.value ?? '').trim();
        const typed = named ? readAffixMarkers(named, raw) : null;
        const read = typed?.morphType ? typed : readMorphForm(raw);
        // A morpheme of marks alone, such as "=", with a value on it is
        // kept with its marks as its form, never read as a marker (the
        // owner, 2026-12-21), its type only the one a value gives it.
        const marks = !read.form && !!raw && mOn.length > 0;
        const { form, morphType } = marks
          ? { form: raw, morphType: typed?.morphType ?? null }
          : read;
        const markedType = morphType || marks ? null : markedTypeOf(raw);
        return {
          form: all.length === 1 && !form ? null : form,
          morphType,
          fields: joined(mOn.filter((o) => !types.includes(o))),
          ...(markedType ? { markedType } : {}),
          annotation: m.id,
        };
      });
      const word = {
        begin: toCp(span.beginU16),
        end: toCp(span.endU16),
        sentenceIndex: si,
        fields: joined(wordOn.fields),
        morphemes,
        annotation: w.id,
      };
      words.push(word);
      const text = textAt(span);
      const paired = pairedTimes.get(w.id);
      if (ownTimes(w)) timed(si, { word, text, time: w, of: text });
      // A time on a tier of our own ELAN export is the word's as long as the
      // two read the same there. Retyped, it is kept as out of date.
      else if (paired)
        timed(si, {
          word,
          text,
          time: paired,
          of: lineOf(paired) === lineOf(w) ? text : lineOf(paired),
        });
      else if (times.has(wi)) timed(si, { word, text, time: times.get(wi), of: text });
      stats.words += 1;
      stats.morphemes += morphemes.length;
    });
  });
  for (const o of outcomes) {
    if (o.ownTimes && o.to === 'morpheme') stats.morphTimes += 1;
  }
  stats.sentences += sentences.length;
  if (untimed && untimed < sentences.length) {
    docWarnings.push(
      change(
        message(
          '{n, plural, one {# sentence has a time slot that holds no time, and is imported without a time.} other {# sentences have a time slot that holds no time, and are imported without a time.}}',
          { n: untimed },
        ),
        CHANGE.BAD_TIMES,
        { n: untimed },
      ),
    );
  }
  if (shared) {
    docWarnings.push(
      change(
        message(
          '{n, plural, one {# sentence has no time of its own in the file, and is imported without a time.} other {# sentences have no times of their own in the file, and are imported without times.}}',
          { n: shared },
        ),
        CHANGE.SHARED_TIMES,
        { n: shared },
      ),
    );
  }
  if (respelled) {
    docWarnings.push(
      message(
        '{n, plural, one {# word is stored as its sentence spells it, which differs in capitals.} other {# words are stored as their sentences spell them, which differ in capitals.}}',
        { n: respelled },
      ),
    );
  }
  if (eaf.placeholderTimes) {
    docWarnings.push(
      change(
        message(
          "The file's times are all still the placeholders a Plaid export gave it, so no time alignment is imported.",
        ),
        CHANGE.PLACEHOLDER_TIMES,
        { n: 1 },
      ),
    );
  }
  if (eaf.missingSlots) {
    docWarnings.push(
      change(
        message(
          '{n, plural, one {# annotation names a time slot the file does not have. Its time is not imported.} other {# annotations name a time slot the file does not have. Their times are not imported.}}',
          { n: eaf.missingSlots },
        ),
        CHANGE.BAD_TIMES,
        { n: eaf.missingSlots },
      ),
    );
  }

  // The HEADER properties but the name and ELAN's own, then each field of
  // the document, its values one a line.
  const metadata = Object.create(null);
  if (options.keepProperties !== false) {
    for (const [key, value] of Object.entries(eaf.properties || {})) {
      if (key === 'documentName' || INTERNAL_PROPERTIES.has(key) || !value) continue;
      // One longer than core keeps is counted and left out, never a stop.
      if (String(value).length > METADATA_STRING_LENGTH) {
        docWarnings.push(
          change(
            message(
              'The header property {name} is longer than {max, number} characters and is not imported.',
              { name: key, max: METADATA_STRING_LENGTH },
            ),
            CHANGE.TOO_LONG,
            { n: 1, names: [key] },
          ),
        );
      } else metadata[key] = value;
    }
  }
  joined(
    outcomes.filter((o) => o.to === 'document'),
    '\n',
    metadata,
  );
  // The recording's name, where neither the file nor a person's field
  // fills that field already (H2).
  let recorded = null;
  if (options.recordMediaName !== false && eaf.media.length && !(MEDIA_FILE_FIELD in metadata)) {
    const name = recordingName(eaf.media[0]);
    if (name) recorded = metadata[MEDIA_FILE_FIELD] = name;
  }

  const timeWarnings = [];
  const kept = keepTimeRule(alignments, alignmentUtterances, timeWarnings);
  for (const w of timeWarnings) {
    docWarnings.push(
      change(w, w.values?.problem ? CHANGE.BAD_TIMES : CHANGE.OVERLAPPING_TIMES, { n: 1 }),
    );
  }
  stats.alignments += kept.length;
  const keptSet = new Set(kept);
  const wordTimes = keepWordTimes(
    timedWords,
    new Map(alignments.map((a, i) => [alignmentUtterances[i] - 1, keptSet.has(a) ? a : null])),
    outcomes,
    eaf.wordTimes ?? [],
  );
  stats.wordTimes += wordTimes.kept.reduce((n, x) => n + x.n, 0);
  for (const { text, kind, n, names } of wordTimes.notKept) {
    stats.wordTimesNotKept += n;
    docWarnings.push(change(message(text, { n }), kind, { n, names }));
  }
  // A speaker is stored on an alignment only (M12).
  for (const a of kept) if (a.speaker) stats.speakers.add(a.speaker);
  const composed = composeOnEdges(
    body,
    [...sentences, ...words, ...kept].flatMap((t) => [t.begin, t.end]),
  );
  const moved = (t) => ({ ...t, begin: composed.at(t.begin), end: composed.at(t.end) });
  const media = documentMedia(
    eaf,
    settings,
    options.mediaByFile || null,
    options.mediaTracks || null,
    docWarnings,
  );
  if (recorded && media.name) metadata[MEDIA_FILE_FIELD] = media.name;
  const onFile = (seconds) => toSeconds(seconds * 1000 + media.origin);
  return {
    id: eaf.fileName,
    name: eaf.documentName,
    metadata,
    body: composed.body,
    tokenEdges: composed.tokenEdges,
    sentences: sentences.map(moved),
    words: words.map(moved).map((w) =>
      media.origin && w.timing
        ? {
            ...w,
            timing: { ...w.timing, begin: onFile(w.timing.begin), end: onFile(w.timing.end) },
          }
        : w,
    ),
    // How many words of each tier keep their times, `[{key, n}]`.
    wordTimes: wordTimes.kept,
    alignments: kept
      .map(moved)
      .map((a) =>
        media.origin ? { ...a, timeBegin: onFile(a.timeBegin), timeEnd: onFile(a.timeEnd) } : a,
      ),
    mediaFile: media.mediaFile,
    mediaTracks: media.mediaTracks,
    warnings: docWarnings,
  };
}

// Why a word's time is not kept, each with the line that says so.
const NOT_KEPT = {
  reversed: {
    kind: CHANGE.WORD_TIMES_REVERSED,
    text: msg(
      '{n, plural, one {# word has a time that does not end after it starts. That time is not imported.} other {# words have times that do not end after they start. Those times are not imported.}}',
    ),
  },
  untimed: {
    kind: CHANGE.WORD_TIMES_UNTIMED,
    text: msg(
      '{n, plural, one {# word has a time but its sentence has none. That time is not imported.} other {# words have times but their sentences have none. Those times are not imported.}}',
    ),
  },
  outside: {
    kind: CHANGE.WORD_TIMES_OUTSIDE,
    text: msg(
      "{n, plural, one {# word has a time outside its sentence's time. That time is not imported.} other {# words have times outside their sentence's time. Those times are not imported.}}",
    ),
  },
  overlap: {
    kind: CHANGE.WORD_TIMES_OVERLAP,
    text: msg(
      "{n, plural, one {# word has a time that overlaps another word's. That time is not imported.} other {# words have times that overlap another word's. Those times are not imported.}}",
    ),
  },
  noWord: {
    kind: CHANGE.WORD_TIMES_NO_WORD,
    text: msg(
      '{n, plural, one {# word time belongs to no imported word and is not imported.} other {# word times belong to no imported word and are not imported.}}',
    ),
  },
};

/**
 * Put on each word of `timedWords` (by sentence, `{word, text, time, of}` in
 * the order of the text) its time as a person's, in the one place it is
 * decided: inside its sentence's segment (`segmentOf`, null for a time not
 * kept) and after the time of the word before it (domain/wordTimes.js). A time
 * that is out of date is kept wherever it lies in the segment. `{kept: [{key,
 * n}], notKept: [{text, kind, n, names}]}`, both by the words' tier, or by the
 * tier of the time where the words are made of the text. `ofOurs` are the times
 * of our own export's tiers, of which one with no word is not kept.
 */
function keepWordTimes(timedWords, segmentOf, outcomes, ofOurs) {
  const outcomeOf = new Map(outcomes.map((o) => [o.ann, o]));
  const tierNameOf = ({ tier }) => speakerOfName(tier)?.base ?? tier;
  const kept = new Map();
  const lost = new Map();
  const count = (counts, ...key) => {
    const at = JSON.stringify(key);
    counts.set(at, (counts.get(at) ?? 0) + 1);
  };
  for (const [si, list] of timedWords) {
    const segment = segmentOf.get(si) ?? null;
    const rows = list.map(({ text, time, of }) => ({
      text,
      timing: newTiming({ begin: beginOf(time), end: endOf(time), text: of }),
    }));
    const usable = usableTimings(rows, segment);
    list.forEach(({ word, text, time }, i) => {
      const { timing } = rows[i];
      const current = isCurrentTiming(timing, text);
      const why =
        timingProblem([], 0, timing, segment) ?? (current && !usable[i] ? 'overlap' : null);
      const key = outcomeOf.get(word.annotation)?.key ?? tierNameOf(time);
      if (why) count(lost, why === 'outside' && !segment ? 'untimed' : why, key);
      else {
        word.timing = timing;
        count(kept, key);
      }
    });
  }
  const used = new Set([...timedWords.values()].flatMap((list) => list.map((x) => x.time)));
  for (const time of ofOurs) {
    // One on a tier still unassigned, of words or of sentences, waits with it.
    const waits = outcomeOf.get(time.word ?? time.sentence)?.why === 'notChosen';
    if (!used.has(time) && !waits) count(lost, 'noWord', tierNameOf(time));
  }
  return {
    kept: [...kept].map(([at, n]) => ({ key: JSON.parse(at)[0], n })),
    notKept: [...lost].map(([at, n]) => {
      const [why, name] = JSON.parse(at);
      return { ...NOT_KEPT[why], n, names: [name] };
    }),
  };
}

/**
 * Utterances in reading order, by the annotation whose times each has
 * (`source`). The aligned ones go by start time. An unaligned one follows
 * the aligned utterance whose start slot comes last before its own in
 * TIME_ORDER, and one with no such utterance leads. One with no slot at all
 * comes last. Ties keep file order. Read on `source`, so a sentence of
 * reference annotations is in time too.
 */
function orderUtterances(utterances) {
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  const timed = utterances
    .filter((u) => u.source.beginMs != null)
    .sort(
      (a, b) =>
        cmp(a.source.beginMs, b.source.beginMs) ||
        cmp(a.source.slotIndex ?? Infinity, b.source.slotIndex ?? Infinity),
    );
  const placed = utterances.filter((u) => u.source.beginMs == null && u.source.slotIndex != null);
  const loose = utterances.filter((u) => u.source.beginMs == null && u.source.slotIndex == null);
  const after = new Map([[null, []], ...timed.map((u) => [u, []])]);
  for (const u of placed) {
    let anchor = null;
    for (const t of timed) {
      const at = t.source.slotIndex ?? Infinity;
      if (at < u.source.slotIndex && (anchor === null || at > anchor.source.slotIndex)) anchor = t;
    }
    after.get(anchor).push(u);
  }
  const bySlot = (list) => list.sort((a, b) => a.source.slotIndex - b.source.slotIndex);
  return [
    ...bySlot(after.get(null)),
    ...timed.flatMap((t) => [t, ...bySlot(after.get(t))]),
    ...loose,
  ];
}

// ---- The recordings of a file ----------------------------------------------

// The name a file gives a recording, its escapes read out, but where the file
// chosen has them in its own name.
const storedName = (t) =>
  t.decoded && nameKey(t.file?.name ?? '') !== nameKey(t.name) ? t.decoded : t.name;

/**
 * The recordings of one file as the import uploads them: `mediaTracks`
 * (`[{file, offset, speaker, name}]`) when they are mixed (mixesTracks), each
 * with a channel of one recording, its speaker among the tiers' speakers as
 * assigned under `settings`, else null and `mediaFile` as before.
 * `name` is the name the file gives the recording that was chosen (the first
 * of a mix), its escapes read out unless the chosen file has them in its
 * name, null with none chosen. `warnings` gets a line when some were
 * not chosen or not used.
 */
function documentMedia(eaf, settings, mediaByFile, mediaTracks, warnings) {
  const listed = mediaTracks?.get(eaf.fileName) ?? [];
  const chosen = listed.filter((t) => t.file);
  const mixed = mixesTracks(chosen);
  if (listed.length >= 2 && chosen.length < listed.length) {
    const notChosen = listed.filter((t) => !t.file).map((t) => t.name);
    const values = { n: notChosen.length, total: listed.length, names: notChosen.join(', ') };
    warnings.push(
      mixed
        ? change(
            message(
              '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). The others are mixed into its recording.',
              values,
            ),
            CHANGE.RECORDINGS_NOT_CHOSEN,
            { n: notChosen.length, names: notChosen },
          )
        : chosen.length === 1
          ? change(
              message(
                '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). Its recording is the one chosen.',
                values,
              ),
              CHANGE.RECORDINGS_NOT_CHOSEN,
              { n: notChosen.length, names: notChosen },
            )
          : chosen.length
            ? change(
                message(
                  '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}).',
                  values,
                ),
                CHANGE.RECORDINGS_NOT_CHOSEN,
                { n: notChosen.length, names: notChosen },
              )
            : change(
                message(
                  '{n} of the {total} recordings the file names {n, plural, one {was} other {were}} not chosen ({names}). The document is imported without media.',
                  values,
                ),
                CHANGE.RECORDINGS_NOT_CHOSEN,
                { n: notChosen.length, names: notChosen },
              ),
    );
  }
  // A TIME_ORIGIN is the stretch of a file before ELAN's timeline starts:
  // timeline time t plays the file at t + origin. Mixed, each file's start is
  // cut by its origin. Alone, the times move onto the file (`origin`, in ms),
  // only where that file is attached (M31): with none, they stay as ELAN
  // shows them.
  if (!mixed) {
    const mediaFile = mediaByFile?.get(eaf.fileName) ?? null;
    const own = mediaFile
      ? chosen.find((t) => t.file === mediaFile)
      : listed.length === 1
        ? listed[0]
        : null;
    const unused = chosen.filter((t) => t !== own);
    if (own && unused.length) {
      warnings.push(
        change(
          message('Its recording is {name}. Not used: {unused}.', {
            name: own.name,
            unused: unused.map((u) => u.name).join(', '),
          }),
          CHANGE.RECORDING_NOT_USED,
          { n: unused.length, names: unused.map((u) => u.name) },
        ),
      );
    }
    return {
      mediaFile,
      mediaTracks: null,
      origin: mediaFile ? (own?.timeOrigin ?? 0) : 0,
      name: (mediaFile && own && storedName(own)) || null,
    };
  }
  // The speakers as assigned (speakersOf), as the sentences have them.
  const participants = [...speakersOf(eaf, settings).values()];
  return {
    mediaFile: null,
    mediaTracks: chosen.map((t) => ({
      file: t.file,
      name: t.name,
      offset: t.timeOrigin ? -t.timeOrigin / 1000 : 0,
      speaker: trackSpeaker(t.file.name, participants),
    })),
    origin: 0,
    name: storedName(chosen[0]),
  };
}

// What is said once for a whole batch rather than once per document.
function batchWarnings(files, mediaByFile) {
  const warnings = [];
  // ANNOTATOR is per-tier in EAF and Plaid has nowhere per-tier to put it, so it
  // is not imported. Saying so beats dropping a curation record in silence.
  const annotators = [
    ...new Set(files.flatMap((f) => f.tiers.map((t) => t.annotator).filter(Boolean))),
  ].sort(byCodePoint);
  if (annotators.length) {
    warnings.push(
      change(
        message(
          'The .eaf files name an annotator on some tiers ({names}). ELAN records that per tier, which has no equivalent here, so it is not imported.',
          { names: annotators.join(', ') },
        ),
        CHANGE.ANNOTATORS,
        { names: annotators },
      ),
    );
  }

  // Only the recordings nobody supplied: one that was picked rides along with
  // its document (mediaFile) and needs no warning.
  const unsupplied = files.filter((f) => f.media.length && !mediaByFile?.get(f.fileName));
  if (unsupplied.length) {
    warnings.push(
      files.length === 1
        ? change(
            message(
              'This file names a recording that was not chosen. The document is imported without media, which can be attached on the Media tab afterwards.',
            ),
            CHANGE.NO_RECORDING,
            { n: 1, files: unsupplied.map((f) => f.fileName) },
          )
        : change(
            message(
              '{n} of {total} files name a recording that was not chosen. Those documents are imported without media, which can be attached on the Media tab afterwards.',
              { n: unsupplied.length, total: files.length },
            ),
            CHANGE.NO_RECORDING,
            { n: unsupplied.length, files: unsupplied.map((f) => f.fileName) },
          ),
    );
  }
  return warnings;
}

// The ELAN, TextGrid and subtitle import's state in React: the files read,
// the recordings picked beside them, one setting per tier (by its key,
// settings.js tierKeys) and who set it, and what they build. Every number the
// screen shows and every document Import writes come from the same outcomes
// (import/elan/outcomes.js), each file's kept until a setting of one of its
// tiers changes.

import { useDeferredValue, useMemo, useRef, useState } from 'react';
import {
  BECOMES,
  NAMED,
  RENAMES,
  carriesSpeaker,
  defaultField,
  fileSpeakersOf,
  keyGroups,
  leaveOutRest,
  patternsWithoutSentences,
  sentencesUnderSentences,
  structuresOf,
  tierKeys,
  tierSummary,
  tierKey,
  twiceOnce,
  withPresets,
  speakerNamed,
  speakerNames,
  withNameOf,
  withSpeaker,
} from '@/import/elan/settings';
import { outcomesOfFile } from '@/import/elan/outcomes';
import { writeDocuments } from '@/import/elan/writeDocuments';
import { countsOf, filesWithoutSentences } from '@/import/elan/counts';
import { BY } from '@/import/elan/tableTurn';
import {
  partitionPicked,
  readAnnotationFile,
  RECORD_MEDIA_NAME_BY_DEFAULT,
} from '@/import/elan/session';
import { matchMediaFiles } from '@/import/elan/buildDocuments';
import { messageOf } from '../../../../../plaid-convert/src/messages.js';
import { t } from '@ui/lib/i18n.js';

// The settings of the tiers in `file` and the speakers' renames, as a key
// that changes only when one of them does.
const keyOf = (file, settings) =>
  JSON.stringify([
    settings.get(RENAMES) ?? null,
    ...[...new Set(tierKeys(file).values())].map((k) => [k, settings.get(k) ?? null]),
  ]);

/**
 * The documents the outcomes give, or null where writing them throws (the
 * invariant of outcomes.js, a breach the screen says in red).
 */
const writeOf = (files, outcomes, settings, options) => {
  try {
    return { ...writeDocuments(files, outcomes, settings, options), outcomes };
  } catch (e) {
    console.error('ELAN build failed:', e);
    return null;
  }
};

/**
 * The build of `files` under `settings` as the screen makes it: each file's
 * outcomes (`outcomesOf`, by default outcomesOfFile), then the documents
 * written from them all with `options` (writeDocuments'), or null where
 * that fails. The same code the converter's buildFromOutcomes runs.
 */
export function buildOf(files, settings, options, outcomesOf = null) {
  const of = outcomesOf ?? ((file, s) => outcomesOfFile(file, s, options));
  const lists = files.map((f) => of(f, settings));
  if (lists.some((l) => !l)) return null;
  return writeOf(files, lists.flat(), settings, options);
}

/**
 * What a new round of the screen keeps of `chosen` and `by`: the settings of
 * tiers still in `files`, a setting no file has now going, and the
 * speakers' renames (RENAMES, who made each in `by` under the same key,
 * also a person's who gave a speaker the files' name back).
 * Where an assistant is `asking` on this round, only a person's stay: the
 * assistant's go, as it is asked again.
 */
export function personsKept(files, chosen, by, asking) {
  const present = new Set(files.flatMap((f) => [...tierKeys(f).values()]));
  const keep = (key) => present.has(key) && (!asking || by.get(key) === BY.PERSON);
  const renamers = by.get(RENAMES) ?? {};
  const renames = Object.entries(chosen.get(RENAMES) ?? {}).filter(
    ([from]) => !asking || renamers[from] === BY.PERSON,
  );
  const out = {
    chosen: new Map([...chosen].filter(([key]) => keep(key))),
    by: new Map([...by].filter(([key]) => keep(key))),
  };
  if (renames.length) out.chosen.set(RENAMES, Object.fromEntries(renames));
  // Who named each speaker, a person's kept also where they gave the files'
  // name back, so the assistant is told it is fixed.
  const named = Object.entries(renamers).filter(([from, who]) =>
    asking ? who === BY.PERSON : renames.some(([r]) => r === from) || who === BY.PERSON,
  );
  if (named.length) out.by.set(RENAMES, Object.fromEntries(named));
  return out;
}

// A number for each file as read, a new one each time a file is read again.
const ids = new WeakMap();
let lastId = 0;

/**
 * Each file of `files` by its name and its reading, `[[name, n]]`: a file
 * read again, also under the same name, is another one. A retry compares
 * them (plan.js doneForRetry), so it never skips a file read again.
 */
export const readingsOf = (files) =>
  files.map((f) => {
    if (!ids.has(f)) ids.set(f, (lastId += 1));
    return [f.fileName, ids.get(f)];
  });

/**
 * @param options  `{fields, entryFields, glossField, entryTies}` of the project,
 *   read once
 * @param ignoredTokens  the stored ignored-tokens rule of the project
 * @param readRecordings  `(files, {onConvert}) => Promise<File[]>`, the
 *   recordings picked made ready to play (the app's readyRecordings), or
 *   null where recordings are not taken (the converter's page): a recording
 *   is then not read
 */
export function useElanImport({ options, ignoredTokens = undefined, readRecordings = null }) {
  const [files, setFiles] = useState([]);
  // The settings someone set, by tier key, and who set each (BY).
  const [chosen, setChosen] = useState(() => new Map());
  const [by, setBy] = useState(() => new Map());
  const [mediaFiles, setMediaFiles] = useState([]);
  // The recording being converted to PCM WAV, by name, or null.
  const [decoding, setDecoding] = useState(null);
  const [recordMediaName, setRecordMediaName] = useState(RECORD_MEDIA_NAME_BY_DEFAULT);
  // Whether the files' HEADER properties become document fields.
  const [keepProperties, setKeepProperties] = useState(true);

  // The last field name each tier had, by key: a tier set to a setting
  // with a field again gets it back after another setting in between.
  const lastField = useRef(new Map());
  const settings = useMemo(() => withPresets(files, chosen), [files, chosen]);
  const summary = useMemo(() => tierSummary(files), [files]);
  const structures = useMemo(() => structuresOf(files), [files]);
  // A recording two files name goes to both, as files cut from one session.
  const media = useMemo(
    () => matchMediaFiles(files, mediaFiles, { shared: true }),
    [files, mediaFiles],
  );
  const glossField = options.glossField || undefined;
  const { entryTies } = options;

  // Each file's outcomes, kept while the settings of its tiers stay.
  const cache = useRef(new WeakMap());
  const outcomesOf = (file, s) => {
    const key = keyOf(file, s);
    const had = cache.current.get(file);
    if (had?.key === key) return had.outcomes;
    let outcomes;
    try {
      outcomes = outcomesOfFile(file, s, { glossField, entryTies });
    } catch (e) {
      console.error('ELAN outcomes failed:', e);
      outcomes = null;
    }
    cache.current.set(file, { key, outcomes });
    return outcomes;
  };
  const writeOptions = {
    mediaByFile: media.byFile,
    mediaTracks: media.tracks,
    recordMediaName,
    keepProperties,
    ignoredTokens,
    glossField,
    entryTies,
  };

  // The whole batch, for the rows, the totals, the changes and Import, drawn
  // after each choice's preview: a batch of DoReCo's size takes most of a
  // second. `building` while it is behind the settings.
  const settled = useDeferredValue(settings);
  const build = useMemo(() => {
    if (!files.length) return null;
    return buildOf(files, settled, writeOptions, outcomesOf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, settled, media, recordMediaName, keepProperties, ignoredTokens, glossField]);

  // The files shown, one for each structure, each written alone at once on
  // every choice, from the same outcomes. Map by file name.
  const [previewFiles, setPreviewFiles] = useState([]);
  const previews = useMemo(() => {
    const out = new Map();
    for (const name of previewFiles) {
      const file = files.find((f) => f.fileName === name);
      if (!file) continue;
      const outcomes = outcomesOf(file, settings);
      out.set(name, outcomes ? writeOf([file], outcomes, settings, writeOptions) : null);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, previewFiles, settings, media, recordMediaName, keepProperties, ignoredTokens]);

  /**
   * Read the chosen files: the annotation files into the batch, the
   * recordings staged. Gives back those not read, `[{name, why}]`: a file
   * the browser types as neither audio nor video is no recording (nor is
   * any file where recordings are not taken), an annotation file that
   * cannot be read says why by its own error, and one with no tiers has
   * nothing to assign. A file not read takes an earlier one of its name out
   * of the batch, so the batch never holds a copy the person replaced.
   */
  const readFiles = async (fileList) => {
    const { eafs, media: rest } = partitionPicked(fileList);
    const isRecording = (f) => !!readRecordings && /^(audio|video)\//.test(f.type ?? '');
    const picked = rest.filter(isRecording);
    const unread = rest.filter((f) => !isRecording(f)).map((f) => ({ name: f.name, why: null }));
    let ready = [];
    if (picked.length) {
      try {
        ready = await readRecordings(picked, { onConvert: setDecoding });
      } finally {
        setDecoding(null);
      }
    }
    // A recording chosen later takes the place of those of its name chosen
    // before, as an annotation file does. Two of one name chosen together
    // both stay (B-H7).
    if (ready.length) {
      const names = new Set(ready.map((f) => f.name));
      setMediaFiles((prev) => [...prev.filter((f) => !names.has(f.name)), ...ready]);
    }
    const parsed = [];
    for (const file of eafs) {
      // A document is known by its file's name: of two of one name in one
      // upload, the first is read.
      if (parsed.some((p) => p.fileName === file.name)) {
        unread.push({ name: file.name, why: t('Another file has this name.') });
        continue;
      }
      try {
        const read = await readAnnotationFile(file);
        if (read.tiers.length) parsed.push(read);
        else unread.push({ name: file.name, why: t('This file has no tiers.') });
      } catch (e) {
        unread.push({ name: file.name, why: messageOf(e) });
      }
    }
    // A file of the same name as one given is read again in its place, or
    // taken out where it could not be read.
    const given = new Set([...parsed, ...unread].map((f) => f.fileName ?? f.name));
    if (parsed.length || unread.length) {
      setFiles((prev) => [...prev.filter((f) => !given.has(f.fileName)), ...parsed]);
    }
    return unread;
  };

  // What the import does with each tier, Map by key (countsOf byKey).
  const counts = useMemo(() => (build ? countsOf(build.outcomes).byKey : null), [build]);
  const unchosen = summary.filter((n) => !settings.has(n.key)).map((n) => n.key);

  return {
    files,
    summary,
    settings,
    chosen,
    by,
    mediaFiles,
    setMediaFiles,
    media,
    decoding,
    recordMediaName,
    setRecordMediaName,
    keepProperties,
    setKeepProperties,
    build,
    counts,
    building: settled !== settings,
    /** The keys of the tiers not chosen yet, which Import waits for. */
    unchosen,
    /** The files with no tier set to Sentences, which refuse Import. */
    withoutSentences: useMemo(
      () => (unchosen.length ? [] : filesWithoutSentences(files, settings)),
      [files, settings, unchosen.length],
    ),
    /**
     * Where files have no tier set to Sentences, the tiers their words lie
     * under (patternsWithoutSentences), each once, for the card to name.
     */
    wordsUnder: useMemo(
      () =>
        unchosen.length
          ? []
          : [...new Set(patternsWithoutSentences(files, settings).flatMap((p) => p.under))],
      [files, settings, unchosen.length],
    ),
    /**
     * The patterns with two tiers of one setting that fills one field of
     * the same morphemes, `[{group, becomes, keys, under, loose}]`
     * (twiceOnce, the converter's own check),
     * which refuse Import.
     */
    twice: useMemo(() => twiceOnce(keyGroups(files), settings), [files, settings]),
    /**
     * Each tier on Sentences under others on Sentences in ELAN, `[{key,
     * over}]` (sentencesUnderSentences), for the card to name. Import stays
     * allowed.
     */
    doubled: useMemo(() => sentencesUnderSentences(files, settings), [files, settings]),
    /** The files shown, by name, whose previews are written. */
    setPreviewFiles,
    previews,
    structures,
    readFiles,
    removeEaf: (fileName) => setFiles((prev) => prev.filter((f) => f.fileName !== fileName)),
    removeMedia: (file) => setMediaFiles((prev) => prev.filter((f) => f !== file)),
    /** A person's setting of a tier, by its key, `{becomes, field}`. */
    setTier: (key, value) => {
      const before = settings.get(key);
      if (NAMED.has(before?.becomes) && before.field) lastField.current.set(key, before.field);
      // Sentences keep a field name only for the line kept where a sentence
      // is rebuilt from its words, typed or kept from Sentences before.
      const field = NAMED.has(value.becomes)
        ? (value.field ?? before?.field ?? lastField.current.get(key) ?? defaultField(files, key))
        : value.becomes === BECOMES.SENTENCES
          ? (value.field ?? (before?.becomes === BECOMES.SENTENCES ? before.field : undefined))
          : undefined;
      // The speaker given to the tier stays with it, where its new setting
      // has a speaker: Document Field and Leave out have none.
      const speaker = carriesSpeaker(value) ? before?.speaker : undefined;
      setChosen((m) =>
        new Map(m).set(key, {
          becomes: value.becomes,
          ...(field != null ? { field } : {}),
          ...(speaker ? { speaker } : {}),
        }),
      );
      setBy((m) => new Map(m).set(key, BY.PERSON));
    },
    /**
     * A person's speaker for `tier` of `file`. Where the files give the tier
     * a speaker, a rename of the speaker shown there on every tier of every
     * file, a merged speaker whole, a blank one putting each files' name
     * back (withNameOf). Else the speaker of the tier's key, stored as the
     * speaker it names now (speakerNamed), blank for none, and the setting
     * becomes the person's, as any change to it does.
     */
    setSpeaker: (file, tier, speaker) => {
      const own = fileSpeakersOf(file).get(tier);
      if (own) {
        const { speakers, keys } = withNameOf(files, chosen, own, speaker);
        setChosen((m) => withNameOf(files, m, own, speaker).settings);
        setBy((m) => {
          const next = new Map(m);
          next.set(RENAMES, {
            ...m.get(RENAMES),
            ...Object.fromEntries(speakers.map((s) => [s, BY.PERSON])),
          });
          for (const key of keys) next.set(key, BY.PERSON);
          return next;
        });
        return;
      }
      const key = tierKey(file, tier);
      const { rest: _rest, ...setting } = settings.get(key) ?? {};
      setChosen((m) =>
        new Map(m).set(
          key,
          withSpeaker(m.get(key) ?? setting, speakerNamed(speakerNames(files, m), speaker)),
        ),
      );
      setBy((m) => new Map(m).set(key, BY.PERSON));
    },
    /** Every tier of `some` (files of one structure) not chosen left out, as the person's. */
    leaveOut: (some) => {
      const all = leaveOutRest(some, settings);
      setChosen((m) => {
        const next = new Map(m);
        for (const [key, s] of all) if (!settings.has(key)) next.set(key, s);
        return next;
      });
      setBy((m) => {
        const next = new Map(m);
        for (const key of all.keys()) if (!settings.has(key)) next.set(key, BY.PERSON);
        return next;
      });
    },
    /**
     * A new round: the settings of tiers in the files now stay, only a
     * person's where an assistant is `asking` (personsKept).
     */
    afresh: (asking) => {
      const kept = personsKept(files, chosen, by, asking);
      setChosen(kept.chosen);
      setBy(kept.by);
    },
    /** The settings and who set them, as an assistant's turn leaves them. */
    replace: ({ chosen: c, by: b }) => {
      setChosen(c);
      setBy(b);
    },
    /** Whether some tier is set to Sentences. */
    hasSentences: [...settings.values()].some((s) => s.becomes === BECOMES.SENTENCES),
  };
}

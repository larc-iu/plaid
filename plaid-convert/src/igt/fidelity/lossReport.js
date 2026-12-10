// The loss report: which kinds of data a project holds, and which of them
// each export format has no place for, with counts.
//
// It crosses two things the fidelity suite already keeps honest. The catalog
// (./catalog.js) counts every kind of data it knows in a project snapshot
// (./snapshot.js), and each format's loss list (./formats/) says whether the
// format carries that kind of data, carries it changed, or loses it. So the
// report knows only what the catalog knows, and a format with no loss list
// gets no verdict at all rather than an empty one.
//
//   const features = projectFeatures(await snapshotProject(client, projectId))
//   const report = lossReport(features, { targets: ['elan', 'cldf'] })
//
// Everything it returns is plain data (structuredClone-safe), with each
// sentence a message (../../messages.js, ./lossCopy.js) for the place that
// shows it to show in its language.
// No Node built-ins and no React: the converter runs it in a browser, and
// the app's Export screen can.

import { FEATURES } from './catalog.js';
import {
  FEATURE_COPY,
  NOT_READ_COPY,
  groupLabel,
  groupSentence,
  leftOutSentence,
  lostSentence,
  notReadSentence,
  partlySentence,
  scopeSentence,
  summarySentence,
} from './lossCopy.js';
import cldf from './formats/cldf.js';
import elan from './formats/elan.js';
import flex from './formats/flex.js';
import latex from './formats/latex.js';
import native from './formats/native.js';
import plainText from './formats/plainText.js';
import srt from './formats/srt.js';
import textgrid from './formats/textgrid.js';
import vocabTsv from './formats/vocabTsv.js';
import vtt from './formats/vtt.js';
import { joined } from '../../messages.js';

/** Every loss list, by its id. */
export const LOSS_LISTS = {
  cldf,
  elan,
  flex,
  latex,
  native,
  plainText,
  srt,
  textgrid,
  vocabTsv,
  vtt,
};

/**
 * The loss list each export format answers to, by the format's id in
 * src/export/presets.js. TextGrid, SRT and VTT answer to lists that only
 * `bb convert-losses` checks (../timedList.js). A format with no list would
 * be null, and its report would say nothing is known. The vocabulary TSV
 * list answers for a vocabulary file, which no format here exports alone.
 */
export const EXPORT_LOSS_LISTS = Object.freeze({
  flextext: 'flex',
  cldf: 'cldf',
  elan: 'elan',
  textgrid: 'textgrid',
  srt: 'srt',
  vtt: 'vtt',
  latex: 'latex',
  plaintext: 'plainText',
  'plaid-igt-json': 'native',
});

/** How many documents a feature names at most. */
const PLACES = 5;

/**
 * The kinds of data `snapshot` holds, in the catalog's order, each
 * `{id, group, unit, count}`: `count` of `unit`s (words, entries, fields...)
 * as the catalog's detector counts them. Plaid's own settings (the
 * `settings` group) and an import's stamps (a `stamp` feature, lossCopy.js)
 * are left out unless `fromPlaid` is true: a project a converter made has
 * them only because the conversion set it up and imported into it. An
 * `implicit` feature is always left out. `withPlaces` says where.
 */
export function projectFeatures(snapshot, { fromPlaid = true } = {}) {
  const out = [];
  for (const f of FEATURES) {
    const { group, unit, implicit, stamp } = FEATURE_COPY[f.key];
    if (implicit || (!fromPlaid && (stamp || group === 'settings'))) continue;
    const count = f.detect(snapshot);
    if (count) out.push({ id: f.key, group, unit, count });
  }
  return out;
}

/**
 * `features` with the features named in `ids` placed: where a count is the
 * sum of each document's own, `documents` names up to five of them,
 * `{document, name, count}` with `document` the place in the project's list
 * of documents (by name, from 1), and `inDocuments` says in how many in all.
 * Each feature placed runs its detector once per document, so a caller names
 * only those it will show.
 */
export function withPlaces(snapshot, features, ids) {
  const documents = snapshot.documents || [];
  if (!documents.length) return features;
  const withoutDocuments = { ...snapshot, documents: [] };
  const byKey = new Map(FEATURES.map((f) => [f.key, f]));
  return features.map((feature) => {
    if (!ids.has(feature.id)) return feature;
    const f = byKey.get(feature.id);
    if (f.detect(withoutDocuments) !== 0) return feature;
    const each = documents.map((d) => f.detect({ ...snapshot, documents: [d] }));
    if (each.reduce((a, b) => a + b, 0) !== feature.count) return feature;
    const places = each
      .map((n, i) => ({ document: i + 1, name: documents[i].name, count: n }))
      .filter((p) => p.count > 0);
    return { ...feature, documents: places.slice(0, PLACES), inDocuments: places.length };
  });
}

// The annotation fields of a snapshot, each with its scope.
const SCOPES = { Sentence: 'sentence', Word: 'word', Morpheme: 'morpheme' };
const fieldLayers = (snapshot) =>
  (snapshot.layers || []).filter((l) => {
    const role = SCOPES[l.config?.igt?.scope];
    return !!role && l.key.startsWith(`span:${role}/`);
  });

/**
 * The fields an export's `options` (a preset's, src/export/presets.js) leave
 * out, `[{label, scope, count}]` with `count` the values in each, for the
 * options that name the fields they take: the FLEx export's `fieldMap`, and
 * the `sentFields`, `wordFields` and `morphFields` of ELAN, TextGrid and
 * plain text (`segmentMorphemes: false` leaving every morpheme field out).
 * The loss lists judge each format with every field taken, so these are
 * losses the lists do not count. Empty for options of another shape.
 */
export function fieldsLeftOut(snapshot, options = {}) {
  const map = options.fieldMap;
  const taken = map
    ? {
        Sentence: Object.keys(map.sentence || {}),
        Word: Object.keys(map.word || {}),
        Morpheme: Object.keys(map.morpheme || {}),
      }
    : Array.isArray(options.wordFields)
      ? {
          Sentence: options.sentFields || [],
          Word: options.wordFields,
          Morpheme: options.segmentMorphemes === false ? [] : options.morphFields || [],
        }
      : null;
  if (!taken) return [];
  const values = new Map();
  for (const d of snapshot.documents || []) {
    for (const sp of d.spans) values.set(sp.layer, (values.get(sp.layer) ?? 0) + 1);
  }
  return fieldLayers(snapshot)
    .filter((l) => !taken[l.config.igt.scope].includes(l.name))
    .map((l) => ({ label: l.name, scope: l.config.igt.scope, count: values.get(l.key) ?? 0 }))
    .filter((f) => f.count > 0);
}

/** How many of a lost or dropped feature go: all, or what did not come back. */
const going = (f) => f.count - (f.kept ?? 0);

/** How many of the largest losses lead a target's sentence. */
const LEAD = 3;

/**
 * What export format `to` does with `features` (projectFeatures'). Each
 * feature is kept unchanged, changed, dropped (the format keeps only some of
 * it), lost, or unknown (no verdict: every feature when the format has no
 * loss list), and `summary` counts each, with `checked` false when there is
 * no list. A changed feature whose list entry says `drops` is dropped, with
 * no number kept, since a change it names can take instances away.
 *
 * `measured`, when given, is what reading the export back counted for each
 * feature (a Map of id to count): then a feature kept or changed that came
 * back fewer is dropped with `kept` the number that came back, or lost when
 * none did, whatever the list says. That is the truth of this export, where
 * the list's verdict is the format's in general.
 *
 * `lost` (each with its `sentence` and `kind`, the list's kind of loss, or
 * `measured`) and `dropped` (each with `kept`, null when unknown, and its
 * `sentence`) come largest first. `sentence` leads with the largest losses'
 * own sentences and ends with the counts, of "these files" or "this
 * project" (`source`), which `counts` also holds alone. `changed` holds ids and counts only, and `groups` the
 * groups something was lost from, each with its heading and sentence.
 * `leftOut` (fieldsLeftOut's) is said once, or null when the export takes
 * every field.
 */
export function targetLosses(
  features,
  to,
  { leftOut = [], measured = null, source = 'files' } = {},
) {
  if (!Object.hasOwn(EXPORT_LOSS_LISTS, to)) throw new Error(`No export format "${to}".`);
  const listId = EXPORT_LOSS_LISTS[to];
  const list = listId ? LOSS_LISTS[listId] : null;
  const lost = [];
  const dropped = [];
  const changed = [];
  const unknown = [];
  let kept = 0;
  const lose = (f, kind) => lost.push({ ...f, kind, sentence: lostSentence(f) });
  const drop = (f, keptCount, measuredDrop) => {
    const sentence = partlySentence({ ...f, kept: keptCount });
    if (!sentence) return false;
    dropped.push({ ...f, kept: keptCount, measured: measuredDrop, sentence });
    return true;
  };
  for (const f of features) {
    const entry = list?.features[f.id];
    if (!entry || entry.kind === 'undecided') {
      unknown.push(f.id);
      continue;
    }
    if (entry.carried === false) {
      lose(f, entry.kind);
      continue;
    }
    const after = measured ? (measured.get(f.id) ?? 0) : null;
    if (after !== null && after < f.count) {
      if (after === 0) lose(f, 'measured');
      else if (!drop(f, after, true))
        changed.push({ id: f.id, group: f.group, unit: f.unit, count: f.count });
      continue;
    }
    if (entry.carried === true) kept += 1;
    else if (!(entry.drops && after === null && drop(f, null, false))) {
      changed.push({ id: f.id, group: f.group, unit: f.unit, count: f.count });
    }
  }
  lost.sort((a, b) => b.count - a.count);
  dropped.sort((a, b) => going(b) - going(a));
  const byGroup = new Map();
  for (const f of lost) byGroup.set(f.group, (byGroup.get(f.group) ?? 0) + 1);
  const summary = {
    checked: !!list,
    present: features.length,
    kept,
    changed: changed.length,
    dropped: dropped.length,
    lost: lost.length,
    unknown: unknown.length,
  };
  const lead = [...lost, ...dropped]
    .sort((a, b) => going(b) - going(a))
    .slice(0, LEAD)
    .map((f) => f.sentence);
  const leftOutCount = leftOut.reduce((n, f) => n + f.count, 0);
  return {
    to,
    list: listId,
    check: list?.check ?? null,
    measured: !!measured,
    summary,
    sentence: joined([...lead, summarySentence(summary, source)], ' '),
    counts: summarySentence(summary, source),
    leftOut: leftOut.length
      ? {
          count: leftOutCount,
          fields: leftOut.length,
          details: leftOut,
          sentence: leftOutSentence({ count: leftOutCount, fields: leftOut.length }),
        }
      : null,
    lost,
    dropped,
    changed,
    unknown,
    groups: [...byGroup].map(([id, n]) => ({
      id,
      label: groupLabel(id),
      lost: n,
      sentence: groupSentence(id, n),
    })),
  };
}

/**
 * The whole report for a project's `features` (projectFeatures'): what it
 * holds, what the source's reader did not read (`notRead`, each `{id, count,
 * ...}` as the reader counted it, given its unit and sentence here), and for
 * each export format in `targets` what it loses (targetLosses), with
 * `leftOut[to]` the fields its export's settings leave out (fieldsLeftOut)
 * and `measured[to]` what reading its export back counted, where known.
 * Given the `snapshot`, the features some target loses or keeps only part of
 * are placed in their documents (withPlaces). `catalog` is how many kinds of
 * data the catalog knows, and `scope` says the report counts only those.
 * `fromPlaid` is recorded as projectFeatures was given it, and `source` says
 * whether the sentences speak of "these files" or "this project".
 */
export function lossReport(
  features,
  {
    targets,
    notRead = [],
    fromPlaid = true,
    leftOut = {},
    measured = {},
    snapshot = null,
    source = 'files',
  },
) {
  const judge = (fs) =>
    targets.map((to) =>
      targetLosses(fs, to, { leftOut: leftOut[to], measured: measured[to] ?? null, source }),
    );
  let judged = judge(features);
  let placed = features;
  if (snapshot) {
    const ids = new Set(judged.flatMap((t) => [...t.lost, ...t.dropped].map((f) => f.id)));
    placed = withPlaces(snapshot, features, ids);
    judged = judge(placed);
  }
  return {
    catalog: FEATURES.length,
    scope: scopeSentence(FEATURES.length),
    fromPlaid,
    source,
    features: placed,
    notRead: notRead.map((r) => ({
      ...r,
      kind: r.id === 'messages' ? 'message' : 'unread',
      unit: NOT_READ_COPY[r.id].unit,
      sentence: notReadSentence(r),
    })),
    targets: judged,
  };
}

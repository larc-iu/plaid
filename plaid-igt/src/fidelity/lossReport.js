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
// sentence already rendered by t() in the language in use (./lossCopy.js).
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
  scopeSentence,
  summarySentence,
} from './lossCopy.js';
import cldf from './formats/cldf.js';
import elan from './formats/elan.js';
import flex from './formats/flex.js';
import latex from './formats/latex.js';
import native from './formats/native.js';
import plainText from './formats/plainText.js';
import vocabTsv from './formats/vocabTsv.js';

/** Every loss list, by its id. */
export const LOSS_LISTS = { cldf, elan, flex, latex, native, plainText, vocabTsv };

/**
 * The loss list each export format answers to, by the format's id in
 * src/export/presets.js, or null where it has none: nothing has checked what
 * TextGrid, SRT and VTT keep. The vocabulary TSV list answers for a lexicon
 * file, which no format here exports on its own.
 */
export const EXPORT_LOSS_LISTS = Object.freeze({
  flextext: 'flex',
  cldf: 'cldf',
  elan: 'elan',
  textgrid: null,
  srt: null,
  vtt: null,
  latex: 'latex',
  plaintext: 'plainText',
  'plaid-igt-json': 'native',
});

/** How many documents a feature names at most. */
const PLACES = 5;

/**
 * The kinds of data `snapshot` holds, in the catalog's order, each
 * `{id, group, unit, count}`: `count` of `unit`s (words, entries, fields...)
 * as the catalog's detector counts them. Where the count is the sum of each
 * document's own, `documents` names up to five of them, `{document, name,
 * count}` with `document` the place in the project's list of documents (by
 * name, from 1), and `inDocuments` says in how many in all. Plaid's own
 * settings (the `settings` group) and an import's stamps (a `stamp` feature,
 * lossCopy.js) are left out unless `fromPlaid` is true: a project a
 * converter made has them only because the conversion set it up and
 * imported into it. An `implicit` feature is always left out.
 */
export function projectFeatures(snapshot, { fromPlaid = true } = {}) {
  const documents = snapshot.documents || [];
  const withoutDocuments = { ...snapshot, documents: [] };
  const out = [];
  for (const f of FEATURES) {
    const { group, unit, implicit, stamp } = FEATURE_COPY[f.key];
    if (implicit || (!fromPlaid && (stamp || group === 'settings'))) continue;
    const count = f.detect(snapshot);
    if (!count) continue;
    const feature = { id: f.key, group, unit, count };
    if (documents.length && f.detect(withoutDocuments) === 0) {
      const each = documents.map((d) => f.detect({ ...snapshot, documents: [d] }));
      if (each.reduce((a, b) => a + b, 0) === count) {
        const places = each
          .map((n, i) => ({ document: i + 1, name: documents[i].name, count: n }))
          .filter((p) => p.count > 0);
        feature.documents = places.slice(0, PLACES);
        feature.inDocuments = places.length;
      }
    }
    out.push(feature);
  }
  return out;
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

/**
 * What export format `to` does with `features` (projectFeatures'): `summary`
 * counts (`kept` unchanged, `changed`, `lost`, `unknown`, adding up to
 * `present`), with `checked` false when the format has no loss list, `lost`
 * (each feature with its `sentence` and the list's `kind` of loss), `changed`
 * (ids and counts only), `unknown` (no verdict: every feature when
 * there is no list), and `groups`, the groups something was lost from, each
 * with its heading and sentence. `sentence` is the summary. `leftOut`
 * (fieldsLeftOut's, given) is said once with its count of values and fields,
 * or null when the export takes every field.
 */
export function targetLosses(features, to, { leftOut = [] } = {}) {
  if (!Object.hasOwn(EXPORT_LOSS_LISTS, to)) throw new Error(`No export format "${to}".`);
  const listId = EXPORT_LOSS_LISTS[to];
  const list = listId ? LOSS_LISTS[listId] : null;
  const lost = [];
  const changed = [];
  const unknown = [];
  let kept = 0;
  for (const f of features) {
    const entry = list?.features[f.id];
    if (!entry || entry.kind === 'undecided') unknown.push(f.id);
    else if (entry.carried === true) kept += 1;
    else if (entry.carried === 'changed') {
      // Not counted as kept: a change can take every instance away, as the
      // list's `how` may say (a field no document fills does not come back).
      changed.push({ id: f.id, group: f.group, unit: f.unit, count: f.count });
    } else lost.push({ ...f, kind: entry.kind, sentence: lostSentence(f) });
  }
  const byGroup = new Map();
  for (const f of lost) byGroup.set(f.group, (byGroup.get(f.group) ?? 0) + 1);
  const summary = {
    checked: !!list,
    present: features.length,
    kept,
    changed: changed.length,
    lost: lost.length,
    unknown: unknown.length,
  };
  return {
    to,
    list: listId,
    check: list?.check ?? null,
    summary,
    sentence: summarySentence(summary),
    leftOut: leftOut.length
      ? {
          count: leftOut.reduce((n, f) => n + f.count, 0),
          fields: leftOut.length,
          details: leftOut,
          sentence: leftOutSentence({
            count: leftOut.reduce((n, f) => n + f.count, 0),
            fields: leftOut.length,
          }),
        }
      : null,
    lost,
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
 * ...}` as the reader counted it, given its unit and sentence here), and for each
 * export format in `targets` what it loses, with `leftOut[to]` the fields its
 * export's settings leave out (fieldsLeftOut). `catalog` is how many kinds of
 * data the catalog knows, and `scope` says the report counts only those.
 * `fromPlaid` is recorded as projectFeatures was given it.
 */
export function lossReport(features, { targets, notRead = [], fromPlaid = true, leftOut = {} }) {
  return {
    catalog: FEATURES.length,
    scope: scopeSentence(FEATURES.length),
    fromPlaid,
    features,
    notRead: notRead.map((r) => ({
      ...r,
      unit: NOT_READ_COPY[r.id].unit,
      sentence: notReadSentence(r),
    })),
    targets: targets.map((to) => targetLosses(features, to, { leftOut: leftOut[to] })),
  };
}

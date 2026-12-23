// Restoring a document to an earlier state: what the server's dry run says
// would change, said in words, plus the small pieces the confirm dialog needs
// around it.
//
// The summary counts changes per table, broken down by layer. Naming a layer is
// what makes the list readable: a token layer is named by its shared ROLE, in
// the words the app that shows it uses for that role, a span layer by the name
// the project gave it (with the role of its token layer when two fields share
// that name: "word Gloss"), and a relation layer by its name.
//
// Light on purpose. plaid-ud's `node --test` suite loads this by real
// relative path, where the `@ui` alias does not resolve, so the two things
// only the client knows are ARGUMENTS: an app hands over `readRole` and the
// words it calls each role by (see the app's own domain/restoreSummary.js).
//
// THE WORDS FOR A ROLE OR A LAYER are `{ count, scope }`: `count(n)` the
// counted phrase whole ("3 words", as t() makes it) and `scope` the word that
// tells two fields of one name apart ("word" in "word Gloss"). The older
// `[singular, plural]` pair still works, and reads right in English only.

import { humanizeError } from '../lib/errors.js';
import { fullTimestamp } from '../lib/formatTime.js';
import { msg, t } from '../lib/i18n.js';

const changed = (c) => (c?.inserted ?? 0) + (c?.updated ?? 0) + (c?.deleted ?? 0);

// `n` of what `words` names, and the word for a scope.
const counted = (words, n) =>
  Array.isArray(words)
    ? t('{n, plural, one {# {one}} other {# {other}}}', { n, one: words[0], other: words[1] })
    : words.count(n);
const scopeWord = (words) => (Array.isArray(words) ? words[0] : words?.scope);

const SKIPPED = {
  text: (n) => t('{n, plural, one {# text} other {# texts}} cannot come back.', { n }),
  token: (n) => t('{n, plural, one {# token} other {# tokens}} cannot come back.', { n }),
  span: (n) => t('{n, plural, one {# annotation} other {# annotations}} cannot come back.', { n }),
  relation: (n) => t('{n, plural, one {# relation} other {# relations}} cannot come back.', { n }),
  'vocab-link': (n) =>
    t('{n, plural, one {# vocabulary link} other {# vocabulary links}} cannot come back.', { n }),
};
const skippedItems = (n) => t('{n, plural, one {# item} other {# items}} cannot come back.', { n });

// Every layer of the raw document by id, with what to call it. Token layers
// carry their role so the lines can use the app's words for them; a layer from
// another app sharing the substrate has no role this app knows, and falls back
// to its own name.
//
// `layerWords`, for an app with words of its own for its own layers, takes a
// layer's config to its words (above), or to null to leave the layer out
// of the list, or to undefined for the general words. UMR counts a node once,
// as a node, and not again by the token that anchors it.
export const indexLayers = (raw, readRole, layerWords) => {
  const out = {};
  const entry = (layer, extra) => {
    const e = { name: layer.name, ...extra };
    const words = layerWords?.(layer.config);
    if (words !== undefined) e.words = words;
    return e;
  };
  const fields = [];
  for (const tl of raw?.textLayers || []) {
    for (const tkl of tl.tokenLayers || []) {
      const role = readRole(tkl.config);
      out[tkl.id] = entry(tkl, { role });
      for (const sl of tkl.spanLayers || []) {
        out[sl.id] = entry(sl);
        fields.push([out[sl.id], role]);
        for (const rl of sl.relationLayers || []) out[rl.id] = entry(rl);
      }
    }
  }
  // Two fields of one name (a word Gloss and a morpheme Gloss) are told apart
  // by the role of the token layer each sits on. A name used once stays bare.
  const uses = {};
  for (const [e] of fields) uses[e.name] = (uses[e.name] || 0) + 1;
  for (const [e, role] of fields) if (uses[e.name] > 1) e.scope = role;
  return out;
};

// One line per kind of change, in the order the document is built.
// `roleWords` maps a token layer's role to its words (above).
export const changeLines = (summary, layers = {}, roleWords = {}) => {
  if (!summary) return [];
  const lines = [];
  if (summary.name) lines.push(t('The document name'));
  // Not just "The text": a word is a slice of the body, so restoring the text
  // changes what the words read while their own rows are untouched and counted
  // nowhere below. An equal-length respell is the whole of such a restore, and
  // this line was all a reader got for ten words coming back.
  if (changed(summary.texts)) lines.push(t('The text, and the words read from it'));
  for (const e of summary.tokens?.byLayer || []) {
    const n = changed(e);
    const layer = layers[e.layerId];
    if (!n || layer?.words === null) continue;
    const words = layer?.words || roleWords[layer?.role];
    lines.push(
      words
        ? counted(words, n)
        : layer?.name
          ? t('{n, plural, one {# token} other {# tokens}} in {name}', { n, name: layer.name })
          : t('{n, plural, one {# token} other {# tokens}}', { n }),
    );
  }
  for (const e of summary.spans?.byLayer || []) {
    const n = changed(e);
    const layer = layers[e.layerId];
    if (!n || layer?.words === null) continue;
    const scope = scopeWord(roleWords[layer?.scope]);
    lines.push(
      layer?.words
        ? counted(layer.words, n)
        : !layer?.name
          ? t('{n, plural, one {# annotation} other {# annotations}} in a field', { n })
          : scope
            ? t('{n, plural, one {# annotation} other {# annotations}} in {scope} {name}', {
                n,
                scope,
                name: layer.name,
              })
            : t('{n, plural, one {# annotation} other {# annotations}} in {name}', {
                n,
                name: layer.name,
              }),
    );
  }
  for (const e of summary.relations?.byLayer || []) {
    const n = changed(e);
    const layer = layers[e.layerId];
    if (!n || layer?.words === null) continue;
    lines.push(
      layer?.words
        ? counted(layer.words, n)
        : layer?.name
          ? t('{n, plural, one {# relation} other {# relations}} in {name}', {
              n,
              name: layer.name,
            })
          : t('{n, plural, one {# relation} other {# relations}}', { n }),
    );
  }
  if (changed(summary.vocabLinks)) {
    lines.push(
      t('{n, plural, one {# vocabulary link} other {# vocabulary links}}', {
        n: changed(summary.vocabLinks),
      }),
    );
  }
  if (summary.documentMetadata) lines.push(t('Metadata'));
  return lines;
};

// The same lines, split by what the restore does to each row: a row made since
// is removed, one deleted since is brought back, one changed since is changed
// back. A list that summed the three read the same whether a restore took 24
// tokens away or put 24 back. Only the groups with lines are returned, as
// `[{ heading, lines }]`.
const GROUPS = [
  ['deleted', msg('Removed')],
  ['inserted', msg('Brought back')],
  ['updated', msg('Changed back')],
];

const onlyKind = (summary, kind) => {
  const one = (c) => (c ? { [kind]: c[kind] ?? 0 } : c);
  const perLayer = (t) =>
    t && { byLayer: (t.byLayer || []).map((e) => ({ layerId: e.layerId, [kind]: e[kind] ?? 0 })) };
  return {
    texts: one(summary.texts),
    tokens: perLayer(summary.tokens),
    spans: perLayer(summary.spans),
    relations: perLayer(summary.relations),
    vocabLinks: one(summary.vocabLinks),
    // The name and the metadata are set back, never made or deleted.
    ...(kind === 'updated'
      ? { name: summary.name, documentMetadata: summary.documentMetadata }
      : {}),
  };
};

export const changeGroups = (summary, layers = {}, roleWords = {}) =>
  summary
    ? GROUPS.map(([kind, heading]) => ({
        heading: t(heading),
        lines: changeLines(onlyKind(summary, kind), layers, roleWords),
      })).filter((g) => g.lines.length > 0)
    : [];

// A restore leaves the recording as it is: the file is not part of the
// document's history. Said only when the recording was added, replaced or
// deleted after `asOf`, read from the document's audit `entries` (each with
// `ops`, each op with `type` and `time`). `hasRecording` is whether the
// document has one now. Returns `{ note }` for a recording that is not
// changed, `{ gap }` for one the document had at `asOf` that cannot come back,
// or null. It had one when the first change after `asOf` is a delete: one
// added since and deleted again was never part of the state restored.
const MEDIA_OPS = new Set(['media/upload', 'media/delete']);

export const recordingNote = (entries, asOf, hasRecording) => {
  if (!asOf) return null;
  let first = null;
  for (const e of entries || []) {
    for (const op of e.ops || []) {
      const time = op.time || e.time;
      if (MEDIA_OPS.has(op.type) && time > asOf && (!first || time < first.time))
        first = { type: op.type, time };
    }
  }
  if (!first) return null;
  if (hasRecording) return { note: t('The recording is not changed.') };
  return first.type === 'media/delete'
    ? { gap: t('The deleted recording cannot come back.') }
    : null;
};

// What the restore cannot bring back: its layer is gone, or a vocabulary entry
// it pointed at no longer exists.
export const skippedLines = (skipped) =>
  (skipped || []).map((k) => (SKIPPED[k.kind] ?? skippedItems)(k.count));

// What the restore leaves as it is now although its state then cannot come
// back: a link whose entry of that time no longer exists, while a link lives
// now under its id (a merge moved it to the entry kept). Core says how many
// (`kept`).
export const keptLines = (kept) =>
  (kept || [])
    .filter((k) => k.kind === 'vocab-link' && k.count > 0)
    .map((k) =>
      t(
        '{n, plural, one {Kept: # vocabulary link. The entry it had then no longer exists.} other {Kept: # vocabulary links. The entries they had then no longer exist.}}',
        { n: k.count },
      ),
    );

// A restore keeps the document's current name when the name it had then
// belongs to another document now. Core says which (`nameKept`).
export const nameKeptLine = (summary) => {
  const k = summary?.nameKept;
  return k
    ? t('The name stays “{name}”: another document has “{taken}”.', {
        name: k.name,
        taken: k.taken,
      })
    : null;
};

// The audit message a restore is written under.
// In English, as every audit label is.
export const historyMessage = (asOf, label) =>
  `Restore to ${fullTimestamp(asOf)}` + (label ? ` (after “${label}”)` : ''); // i18n-ignore: an audit label

// A 409 from the restore is the server saying the old state no longer fits a
// layer as it is now, and it says which one, so it passes through verbatim.
// Anything else reads as it does everywhere.
export const restoreError = (err, fallback) => {
  const m = String(err?.message || '');
  if (/no longer fits/.test(m)) {
    return m.replace(/^HTTP \d+\s*/, '').replace(/\s*at\s+https?:\/\/\S+/, '');
  }
  return humanizeError(err, fallback);
};

// The document's newest history entry: the moment its live state belongs to,
// and what that entry is called, or null for a document with no history. Read
// BEFORE a restore so the state from just before it can be brought back.
export const latestState = async (client, documentId) => {
  const page = await client.documents.auditPage(documentId, {
    order: 'desc',
    limit: 1,
    opsLimit: 1,
  });
  const last = page?.entries?.[0];
  if (!last) return null;
  return {
    time: last.endTime || last.time,
    label: last.message || last.ops?.[0]?.description || null,
  };
};

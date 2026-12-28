// A planned import read as the project it would make, with no server: what a
// Plaid server would answer for it after the import (plaid-igt's
// view/reads.js has the shape), so the converter's export, loss report and
// snapshot read a plan with the same code that reads a project from a server.
//
//   const { reads, warnings } = await readPlan(plan)
//   writeExport(readsSource(reads), {...})   // plaid-igt/src/export/writeExport.js
//   snapshotOfReads(reads)                   // plaid-igt/src/fidelity/snapshot.js
//
// What the sender and core do to a plan is done here, since a file exported
// from the server shows it:
//
// - strings are composed (a text's body too, whatever its token edges),
//   maps are served in core's key order, a document's name is the first free one,
//   each layer's rows come in core's read order (served/).
// - What core refuses is refused the same way: a token past its text, an
//   overlap or a gap on a layer whose mode forbids it, a name or a value
//   core cannot store, a rule a layer holds that a document breaks.
// - The rules put in force after the last request (`rulesAfter`) are
//   decided by the app's own functions over the planned rows (planRules.js),
//   and a recording goes up as the sender sends it, made playable first
//   where the plan says so (`prepare`). The project's own files (`files`) go
//   up after the recordings.
// - A document's version is counted as core counts the writes the sender
//   makes on it.
//
// A comment carries the author and the times the plan gives for it
// (`commentSources`), where core would stamp whoever sends the import and
// the time it lands: the converter keeps the record the source holds.
//
// A part of a plan this does not read (an existing project, a borrowed
// vocabulary, documents to delete) is refused with a PlanGap, so the
// converter fails loudly rather than exporting less.

import { composeText } from './client/codepoint.js';
import { composeData } from './served/compose.js';
import { configAsServed, decoded, metadataAsServed } from './served/order.js';
import { LIMITS, byString, byUtf8, foldName, mediaTypeOf, refused } from './served/server.js';
import { assertMetadata, assertName, assertStorable } from './served/limits.js';
import {
  checkBulkTokens,
  checkNesting,
  checkRule,
  constraintRefusal,
  validateList,
} from './served/rules.js';
import { PlanGap } from './planGap.js';
import { rulesAfterOfPlan } from './planRules.js';
import { ingestLimitsFor, splitForIngest } from './igt/import/ingestParts.js';
import { checkPlan } from './igt/import/planShape.js';
import { isRecorded } from './igt/import/rulesAfter.js';
import {
  fileFailedNote,
  fileUploadReason,
  mediaFailedNote,
  mediaUploadReason,
} from './igt/import/mediaUpload.js';
import { nameAfterUpload } from './igt/domain/fileName.js';
import { convertedNote, prepareRecordingWith } from './igt/domain/media/readyRecording.js';
import { formatMessage, message } from './messages.js';

const gap = (what) => {
  throw new PlanGap(what);
};

// Core writes an import's tokens, spans, relations and links in requests of
// this many rows, and a document's version moves once a request.
const CHUNK = 500;
const chunksOf = (n) => Math.ceil(n / CHUNK);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (m) => (isMap(m) && Object.keys(m).length ? m : undefined);
const withMetadata = (out, m) => {
  if (m && Object.keys(m).length) out.metadata = metadataAsServed(m);
  return out;
};
/**
 * A planned config as core serves it: each cell the plan sets (none for a
 * null), composed and decoded as the request is, then stored and read back.
 */
export const configAsRead = (c) => {
  // No prototype, so a namespace named `__proto__` or `constructor` is a key
  // and never reaches the one every object shares.
  const cells = Object.create(null);
  for (const [ns, values] of Object.entries(c ?? {})) {
    for (const [key, value] of Object.entries(values ?? {})) {
      if (value !== null && value !== undefined) (cells[ns] ??= {})[key] = value;
    }
  }
  return configAsServed(decoded(composeData(cells)));
};
const clone = (v) => (v === undefined ? {} : JSON.parse(JSON.stringify(v)));
const cpLength = (s) => {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
};
const atomic = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
// Metadata as core stores it from a request: composed, held to its caps,
// decoded.
const storedMetadata = (m) => {
  if (m === undefined || m === null) return undefined;
  if (!isMap(m)) throw refused(400, { error: 'metadata must be a map' });
  const composed = composeData(m);
  assertMetadata(composed);
  return nonEmpty(decoded(composed));
};
// Core's order of a token layer's tokens: begin, precedence (nulls last),
// end, id.
const tokenOrder = (a, b) =>
  a.begin - b.begin ||
  (a.precedence == null) - (b.precedence == null) ||
  (a.precedence ?? 0) - (b.precedence ?? 0) ||
  a.end - b.end ||
  byString(a.id, b.id);

/** Refuses a plan for a project that exists, and the parts that only make sense on one. */
function refuseUnread(structure) {
  const p = structure.project;
  if (!p?.name) gap('only a new project is read');
  if (p.setConfig?.length) gap('cells set on an existing project are not read');
  if (structure.deletedDocuments?.length) gap('documents to delete are not read');
  if (structure.knownItems?.length) gap('entries of a vocabulary the plan does not make');
  for (const v of p.vocabs || []) {
    if (v.link || v.name === undefined) gap('a vocabulary the plan does not make');
    if (v.setConfig?.length || v.expected) gap('a vocabulary read before is not read');
  }
  for (const xl of p.textLayers || []) {
    const all = [xl];
    for (const tl of xl.tokenLayers || []) {
      all.push(tl);
      for (const sl of tl.spanLayers || []) all.push(sl, ...(sl.relationLayers || []));
    }
    for (const l of all) {
      if (l.name === undefined) gap('a layer the plan does not make');
      if (l.setConfig?.length) gap('cells set on an existing layer are not read');
    }
  }
}

/**
 * Each recording of `structure.media` as the sender uploads it: made
 * playable first where it says `prepare` (an ADPCM WAV goes up as PCM, one
 * no browser plays not at all), then stored as core stores it, or refused
 * as core refuses it, each with the app's warning. Answers `{recordings,
 * warnings}`, `recordings` a Map of document id to `{bytes, type, name}`.
 */
async function uploaded(structure) {
  const recordings = new Map();
  const warnings = [];
  for (const m of structure.media || []) {
    if (m.existing) gap('a recording for a document that exists is not read');
    if (!m.file && m.load) gap('a recording read when its turn comes is not read');
    if (!m.file) continue;
    try {
      let file = m.file;
      if (m.prepare) {
        // Only a WAV's coding decides, as in Node: no player is asked, so
        // the same file reads the same on every machine.
        const ready = await prepareRecordingWith(file, { canPlay: () => true });
        if (ready.convertedFrom) {
          warnings.push(convertedNote([{ name: ready.file.name, from: ready.convertedFrom }]));
        }
        if (ready.refused) {
          warnings.push(
            message('"{name}": {reason} Not uploaded.', { name: m.name, reason: ready.refused }),
          );
        }
        file = ready.refused ? null : ready.file;
      }
      if (!file) continue;
      if (recordings.has(m.documentId)) {
        throw refused(409, { error: 'Media file already exists. Delete existing file first.' });
      }
      if (!file.size) throw refused(415, { error: 'The file is empty.' });
      if (file.size > LIMITS.mediaFileBytes) throw refused(413, { error: 'File too large' });
      const bytes = new Uint8Array(await file.arrayBuffer());
      // One whose type this cannot tell is left out, never guessed.
      const type = mediaTypeOf(bytes.subarray(0, 64), file.name, () =>
        refused(415, { error: `The type of ${file.name} is not known.` }),
      );
      recordings.set(m.documentId, {
        bytes,
        type,
        name: m.storedName ?? nameAfterUpload(file.name),
      });
    } catch (err) {
      if (err instanceof PlanGap) throw err;
      warnings.push(mediaFailedNote(m.name, mediaUploadReason(err, LIMITS.mediaFileBytes ?? null)));
    }
  }
  return { recordings, warnings };
}

/**
 * The project's own files (`structure.files`) as the sender uploads them, in
 * the order core lists them, by name then id. One core would refuse (empty, or
 * over its limit) is left out with the sender's warning. A file's `type` is
 * the one the plan gives, which core works out again from the bytes.
 */
function uploadedFiles(structure) {
  const files = [];
  const warnings = [];
  for (const f of structure.files || []) {
    if (!f.bytes) gap('a file read when its turn comes is not read');
    const size = f.bytes.length;
    const refusal = !size
      ? refused(400, { error: 'The file is empty.' })
      : size > LIMITS.mediaFileBytes
        ? refused(413, { error: 'File too large' })
        : null;
    if (refusal) {
      const reason = fileUploadReason(refusal, LIMITS.mediaFileBytes ?? null);
      warnings.push(fileFailedNote(f.name, reason));
      continue;
    }
    files.push({ id: f.id, name: f.name, type: f.type, bytes: f.bytes });
  }
  files.sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id));
  return { files, warnings };
}

/**
 * The layers of a planned project by id, each with its rules as core stores
 * them. A nested token layer is refused as core's route refuses it, and the
 * rules are read once every layer is known, since a same-ancestor rule names
 * a token layer.
 */
function layersOf(p, where) {
  const layers = new Map();
  const planned = [];
  const add = (l, kind, at, extra = {}) => {
    where.at = at;
    assertName(composeData(l.name));
    const layer = { id: l.id, kind, name: composeData(l.name), constraints: {}, ...extra };
    layers.set(l.id, layer);
    planned.push([l, layer, at]);
  };
  for (const [ti, xl] of (p.textLayers || []).entries()) {
    const xat = `project.text-layers[${ti}]`;
    add(xl, 'text', xat);
    for (const [ki, tl] of (xl.tokenLayers || []).entries()) {
      const kat = `${xat}.token-layers[${ki}]`;
      where.at = kat;
      const parent = tl.parentTokenLayer ?? null;
      const overlapMode = tl.overlapMode ?? 'any';
      if (parent && overlapMode === 'partitioning') {
        throw refused(400, {
          error:
            'A nested token layer may not use overlap-mode :partitioning (partitioning is only allowed on root token layers).',
        });
      }
      if (
        parent &&
        !['non-overlapping', 'partitioning'].includes(layers.get(parent)?.overlapMode)
      ) {
        throw refused(400, {
          error:
            "Parent token layer must be :non-overlapping or :partitioning (a parent's tokens must be disjoint so child containment is unambiguous).",
        });
      }
      add(tl, 'token', kat, { parent, overlapMode, textLayer: xl.id });
      for (const [si, sl] of (tl.spanLayers || []).entries()) {
        const sat = `${kat}.span-layers[${si}]`;
        add(sl, 'span', sat);
        for (const [ri, rl] of (sl.relationLayers || []).entries()) {
          add(rl, 'relation', `${sat}.relation-layers[${ri}]`, { textLayer: xl.id });
        }
      }
    }
  }
  for (const [l, layer, at] of planned) {
    where.at = at;
    for (const [ns, rules] of Object.entries(l.constraints || {})) {
      if (layer.kind === 'text') gap('rules on a text layer');
      const list = validateList(layer.kind, layer, composeData(rules), layers);
      if (list.length) layer.constraints[ns] = list;
    }
  }
  return layers;
}

/**
 * What a new project's plan, `structure`, reads as once the sender has sent
 * it (view/reads.js), with the warnings the sender adds after the plan's
 * own: the rules put in force after the last request, then the recordings
 * (`structure.media`, each with a `file`). Answers `{reads, warnings}`.
 * Pure: the same plan reads the same. `where.at` is kept on the part of the
 * plan being read, in the path form core's `/imports` answers with, so a
 * caller that catches a refusal can say where it is (validate.js).
 * `checked` says the caller has checked the plan's shape already, and
 * `split: false` reads it as one request rather than as the sender cuts it,
 * as validate.js reads a plan.
 */
export async function readPlan(structure, { where = {}, checked = false, split = true } = {}) {
  // A plan core would refuse for its shape or its ids is refused here too,
  // as the request core refuses: one sentence, where it is.
  const problems = checked ? [] : checkPlan(structure);
  if (problems.length) {
    const [first] = problems;
    where.at = first.at;
    throw refused(400, {
      error: `The plan is not well formed: ${first.at || '(plan)'}: ${formatMessage({ message: first.message, values: first.values })}`,
    });
  }
  refuseUnread(structure);
  const p = structure.project;
  // The requests the sender makes: a document too large for one is refused
  // here as there, and whether the import is recorded is theirs.
  where.at = '';
  const parts = split ? splitForIngest(structure, ingestLimitsFor(LIMITS)) : [structure];
  const recorded = isRecorded(structure, parts);
  where.at = 'project';
  assertName(composeData(p.name));

  const layers = layersOf(p, where);
  const nameOf = (id) => layers.get(id)?.name;
  // A text layer's token layers in the order they are read back.
  const tokenLayersOf = (xl) => {
    const made = xl.tokenLayers || [];
    if (!xl.tokenLayerOrder?.length) return made;
    const byId = new Map(made.map((tl) => [tl.id, tl]));
    return xl.tokenLayerOrder.map((id) => byId.get(id));
  };
  const relationLayerOf = (rl) => ({
    id: rl.id,
    name: nameOf(rl.id),
    config: configAsRead(rl.config),
    constraints: clone(layers.get(rl.id).constraints),
  });
  const spanLayerOf = (sl) => ({
    id: sl.id,
    name: nameOf(sl.id),
    config: configAsRead(sl.config),
    constraints: clone(layers.get(sl.id).constraints),
    relationLayers: (sl.relationLayers || []).map(relationLayerOf),
  });

  // ---- the vocabularies ----------------------------------------------------
  const vocabs = [];
  const items = new Map();
  for (const [vi, v] of (p.vocabs || []).entries()) {
    where.at = `project.vocabs[${vi}]`;
    assertName(composeData(v.name));
    const vocab = {
      id: v.id,
      name: composeData(v.name),
      project: p.id,
      config: configAsRead(v.config),
      items: [],
    };
    where.at = `project.vocabs[${vi}].items`;
    for (const it of v.items || []) {
      const form = composeData(it.form);
      if (typeof form !== 'string') throw refused(400, { error: 'form must be a string' });
      assertStorable('Form', form);
      const item = { id: it.id, vocab: v.id, form, metadata: storedMetadata(it.metadata) };
      items.set(it.id, item);
      vocab.items.push(item);
    }
    const updates = v.setItemMetadata || [];
    where.at = `project.vocabs[${vi}].set-item-metadata`;
    for (let at = 0; at < updates.length; at += CHUNK) {
      const ids = updates.slice(at, at + CHUNK).map((u) => u.id);
      if (new Set(ids).size !== ids.length) {
        throw refused(400, { error: 'A vocab item may appear only once in a bulk update' });
      }
    }
    for (const u of updates) {
      const item = items.get(u.id);
      if (!item || item.vocab !== v.id) gap('values set on an entry the plan does not make');
      item.metadata = storedMetadata({ ...(item.metadata ?? {}), ...u.metadata });
    }
    vocabs.push(vocab);
  }
  // As core lists a project's vocabularies: by id.
  vocabs.sort((a, b) => byString(a.id, b.id));
  const vocabRef = (vid) => {
    const v = vocabs.find((x) => x.id === vid);
    return { id: v.id, name: v.name, project: v.project, config: v.config };
  };

  // ---- comments, with the author and times the plan gives ----------------
  const sources = structure.commentSources || {};
  const users = {};
  const commentRow = (c, { documentId, vocabLayerId }) => {
    const body = composeData(c.body);
    if (typeof body !== 'string') throw refused(400, { error: 'Comment body must be a string' });
    if (!body.trim()) throw refused(400, { error: 'Comment body cannot be blank' });
    if (body.length > LIMITS.commentBodyLength) {
      throw refused(400, {
        error: `Comment body exceeds ${LIMITS.commentBodyLength} characters`,
      });
    }
    assertStorable('Comment body', body);
    // Core's anchor label: a string of at most 200 code points, stored
    // trimmed, and a blank one as none.
    let anchorLabel = c.anchorLabel ?? null;
    if (anchorLabel !== null) {
      if (typeof anchorLabel !== 'string') {
        throw refused(400, { error: 'Comment anchor label must be a string' });
      }
      if (cpLength(anchorLabel) > 200) {
        throw refused(400, { error: 'Comment anchor label exceeds 200 characters' });
      }
      assertStorable('Comment anchor label', anchorLabel);
      anchorLabel = composeData(anchorLabel).trim() || null;
    }
    const source = sources[c.id] ?? {};
    const authorId = source.author?.id ?? null;
    if (authorId && !Object.hasOwn(users, authorId)) users[authorId] = source.author?.name ?? null;
    return {
      entityType: c.entityType,
      vocabLayerId,
      anchorLabel,
      entityId: c.entityId,
      edited: false,
      documentId,
      id: c.id,
      authorId,
      projectId: documentId ? p.id : null,
      createdAt: source.createdAt ?? null,
      body,
      updatedAt: source.updatedAt ?? null,
    };
  };
  // Core lists comments oldest first, then by id.
  const byTime = (a, b) => byString(a.createdAt ?? '', b.createdAt ?? '') || byString(a.id, b.id);
  const vocabComments = {};
  for (const [vi, v] of (p.vocabs || []).entries()) {
    vocabComments[v.id] = (v.comments || [])
      .map((c, ci) => {
        where.at = `project.vocabs[${vi}].comments[${ci}]`;
        const item = items.get(c.entityId);
        if (c.entityType !== 'vocab-item' || !item || item.vocab !== v.id) {
          throw refused(404, { error: `vocab-item ${c.entityId} does not exist` });
        }
        return commentRow(c, { documentId: null, vocabLayerId: v.id });
      })
      .sort(byTime);
  }

  // ---- the documents, as core stores them ------------------------------------
  const { recordings, warnings: mediaWarnings } = await uploaded(structure);
  const projectFiles = uploadedFiles(structure);
  const taken = new Map();
  const docs = [];
  for (const [di, d] of (structure.documents || []).entries()) {
    const dat = `documents[${di}]`;
    for (const xl of d.textLayers || []) {
      if (layers.get(xl.id)?.kind !== 'text') {
        gap(`a text layer the project does not hold: ${xl.id}`);
      }
      for (const tl of xl.tokenLayers || []) {
        if (layers.get(tl.id)?.kind !== 'token') {
          gap(`a token layer the project does not hold: ${tl.id}`);
        }
        for (const sl of tl.spanLayers || []) {
          if (layers.get(sl.id)?.kind !== 'span') {
            gap(`a span layer the project does not hold: ${sl.id}`);
          }
          for (const rl of sl.relationLayers || []) {
            if (layers.get(rl.id)?.kind !== 'relation') {
              gap(`a relation layer the project does not hold: ${rl.id}`);
            }
          }
        }
      }
    }
    where.at = dat;
    const asked = composeData(d.name);
    assertName(asked);
    let name = asked;
    if (taken.has(foldName(name))) {
      if (!d.freeName) {
        const stored = taken.get(foldName(name));
        throw refused(422, {
          error: `A document named “${stored}” already exists in this project.`,
          'name-taken': stored,
        });
      }
      for (let i = 2; taken.has(foldName(name)); i += 1) name = `${asked} (${i})`;
    }
    taken.set(foldName(name), name);

    const rows = {
      id: d.id,
      name,
      metadata: storedMetadata(d.metadata),
      texts: new Map(),
      tokens: new Map(),
      spans: new Map(),
      relations: new Map(),
      links: [],
      comments: [],
      tokenById: new Map(),
      spanById: new Map(),
      version: 1,
    };
    // The layers this document's request writes rows of, whose rules core
    // checks at the end of the request.
    const noted = new Set();
    for (const [ti, xl] of (d.textLayers || []).entries()) {
      const xat = `${dat}.text-layers[${ti}]`;
      where.at = `${xat}.text`;
      if (xl.text) {
        if (typeof xl.text.body !== 'string') {
          throw refused(400, { error: 'Text body must be a string.' });
        }
        assertStorable('Text body', xl.text.body);
        // Core composes a text's body as its text route does: a character
        // one of the token edges falls inside stays as sent.
        const body = composeText(xl.text.body, xl.text.tokenEdges).text;
        rows.texts.set(xl.id, {
          id: xl.text.id,
          body,
          length: cpLength(body),
          metadata: storedMetadata(xl.text.metadata),
        });
        rows.version += 1;
      }
      const text = rows.texts.get(xl.id);
      for (const [ki, tl] of (xl.tokenLayers || []).entries()) {
        const kat = `${xat}.token-layers[${ki}]`;
        where.at = `${kat}.tokens`;
        const layer = layers.get(tl.id);
        const tokens = tl.tokens || [];
        if (tokens.length) {
          if (!text) throw refused(400, { error: 'Text does not exist' });
          const records = tokens.map((s) => ({
            id: s.id,
            begin: s.begin,
            end: s.end,
            precedence: s.precedence ?? null,
            metadata: storedMetadata(s.metadata),
          }));
          // A partitioning layer's tokens go in one request.
          const size = layer.overlapMode === 'partitioning' ? records.length : CHUNK;
          const chunks = [];
          for (let i = 0; i < records.length; i += size) chunks.push(records.slice(i, i + size));
          // A layer a document lists twice takes the rows of each.
          const earlier = rows.tokens.get(tl.id) || [];
          chunks.forEach((chunk, i) =>
            checkBulkTokens(layer, chunk, [...earlier, ...chunks.slice(0, i).flat()], text.length),
          );
          if (layer.parent) checkNesting(records, rows.tokens.get(layer.parent) || []);
          rows.tokens.set(tl.id, [...earlier, ...records]);
          for (const r of records) rows.tokenById.set(r.id, { ...r, layer: tl.id });
          rows.version += chunks.length;
          noted.add(tl.id);
        }
        for (const [si, sl] of (tl.spanLayers || []).entries()) {
          const sat = `${kat}.span-layers[${si}]`;
          where.at = `${sat}.spans`;
          const spans = (sl.spans || []).map((s) => {
            if (!Array.isArray(s.tokens) || !s.tokens.length) {
              throw refused(400, { error: 'Token list is empty or malformed' });
            }
            if (new Set(s.tokens).size !== s.tokens.length) {
              throw refused(400, { error: 'Token list contains duplicate IDs.' });
            }
            for (const tid of s.tokens) {
              const tok = rows.tokenById.get(tid);
              if (!tok) throw refused(400, { error: 'Not all token IDs are valid.' });
              if (tok.layer !== tl.id) {
                throw refused(400, {
                  error: `The tokens are not in the token layer of span layer ${sl.id}`,
                });
              }
            }
            const value = composeData(s.value ?? null);
            if (!atomic(value)) {
              throw refused(400, {
                error: 'Span value must be atomic (string, number, boolean, or null)',
              });
            }
            return { id: s.id, tokens: [...s.tokens], value, metadata: storedMetadata(s.metadata) };
          });
          if (spans.length) {
            rows.spans.set(sl.id, [...(rows.spans.get(sl.id) || []), ...spans]);
            for (const s of spans) rows.spanById.set(s.id, { ...s, layer: sl.id });
            rows.version += chunksOf(spans.length);
            noted.add(sl.id);
          }
          for (const [ri, rl] of (sl.relationLayers || []).entries()) {
            where.at = `${sat}.relation-layers[${ri}].relations`;
            const relations = (rl.relations || []).map((r) => {
              const src = rows.spanById.get(r.source);
              const tgt = rows.spanById.get(r.target);
              if (!src) throw refused(400, { error: `Source span ${r.source} does not exist` });
              if (!tgt) throw refused(400, { error: `Target span ${r.target} does not exist` });
              if (src.layer !== sl.id || tgt.layer !== sl.id) {
                throw refused(400, {
                  error: `Relation layer ${rl.id} is not linked to span layer ${src.layer}`,
                });
              }
              const value = composeData(r.value ?? null);
              if (!atomic(value)) {
                throw refused(400, {
                  error: 'Relation value must be atomic (string, number, boolean, or null)',
                });
              }
              return {
                id: r.id,
                source: r.source,
                target: r.target,
                value,
                metadata: storedMetadata(r.metadata),
              };
            });
            if (relations.length) {
              rows.relations.set(rl.id, [...(rows.relations.get(rl.id) || []), ...relations]);
              rows.version += chunksOf(relations.length);
              noted.add(rl.id);
            }
          }
        }
      }
    }
    where.at = `${dat}.vocab-links`;
    for (const l of d.vocabLinks || []) {
      const item = items.get(l.vocabItem);
      if (!item) throw refused(400, { error: `Vocab item ${l.vocabItem} does not exist` });
      if (!Array.isArray(l.tokens) || !l.tokens.length) {
        throw refused(400, { error: 'Vocab link must reference at least one token' });
      }
      if (new Set(l.tokens).size !== l.tokens.length) {
        throw refused(400, { error: 'Token list contains duplicate IDs.' });
      }
      const toks = l.tokens.map((id) => {
        const tok = rows.tokenById.get(id);
        if (!tok) throw refused(400, { error: `Token ${id} does not exist` });
        return tok;
      });
      if (new Set(toks.map((x) => x.layer)).size > 1) {
        throw refused(400, {
          error: 'Tokens inside vocab link must all belong to the same token layer',
        });
      }
      rows.links.push({
        id: l.id,
        item: item.id,
        tokens: [...l.tokens],
        metadata: storedMetadata(l.metadata),
      });
      noted.add(toks[0].layer);
    }
    rows.version += chunksOf(rows.links.length);
    // The rules the layers hold, checked over what the document's request
    // wrote, as core checks them at its end.
    const broken = [];
    for (const id of noted) {
      const layer = layers.get(id);
      for (const [ns, list] of Object.entries(layer.constraints)) {
        for (const c of list) broken.push(...checkRule([rows], { ...c, ns, layer }));
      }
    }
    where.at = dat;
    if (broken.length) throw constraintRefusal(broken, nameOf);
    rows.comments = (d.comments || []).map((c, ci) => {
      where.at = `${dat}.comments[${ci}]`;
      return commentRow(c, { documentId: d.id, vocabLayerId: null });
    });
    if (recordings.has(d.id)) rows.version += 1;
    docs.push(rows);
  }
  // Clearing the import record takes the importing mark off each vocabulary
  // the plan made, one write each, and a vocabulary's write restates every
  // document linking one of its entries.
  if (recorded) {
    for (const v of p.vocabs || []) {
      for (const d of docs) {
        if (d.links.some((l) => items.get(l.item).vocab === v.id)) d.version += 1;
      }
    }
  }

  // ---- reads, as core answers them --------------------------------------------
  const projectRead = () => ({
    id: p.id,
    name: composeData(p.name),
    config: configAsRead(p.config),
    readers: [],
    writers: [],
    maintainers: [],
    textLayers: (p.textLayers || []).map((xl) => ({
      id: xl.id,
      name: nameOf(xl.id),
      config: configAsRead(xl.config),
      tokenLayers: tokenLayersOf(xl).map((tl) => ({
        id: tl.id,
        name: nameOf(tl.id),
        config: configAsRead(tl.config),
        constraints: clone(layers.get(tl.id).constraints),
        spanLayers: (tl.spanLayers || []).map(spanLayerOf),
      })),
    })),
    vocabs: vocabs.map((v) => vocabRef(v.id)),
  });

  const digests = new Map();
  const digestOf = async (text) => {
    if (!digests.has(text.id)) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text.body));
      digests.set(text.id, hex(buf));
    }
    return digests.get(text.id);
  };
  const documentRead = async (rows) => {
    const read = { id: rows.id, name: rows.name, project: p.id, version: rows.version };
    if (recordings.has(rows.id)) read.mediaUrl = `/api/v1/documents/${rows.id}/media`;
    withMetadata(read, rows.metadata);
    // Links in id order, each under every token layer its tokens are on,
    // grouped by vocabulary in the order they first come.
    const links = [...rows.links].sort((a, b) => byString(a.id, b.id));
    read.textLayers = [];
    for (const xl of p.textLayers || []) {
      const text = rows.texts.get(xl.id);
      read.textLayers.push({
        id: xl.id,
        name: nameOf(xl.id),
        config: configAsRead(xl.config),
        text: text
          ? withMetadata(
              { id: text.id, document: rows.id, body: text.body, digest: await digestOf(text) },
              text.metadata,
            )
          : null,
        tokenLayers: tokenLayersOf(xl).map((tl) => {
          const groups = new Map();
          for (const l of links) {
            if (!l.tokens.some((id) => rows.tokenById.get(id).layer === tl.id)) continue;
            const item = items.get(l.item);
            if (!groups.has(item.vocab)) groups.set(item.vocab, []);
            groups.get(item.vocab).push(
              withMetadata(
                {
                  id: l.id,
                  vocabItem: { id: item.id, layer: item.vocab, form: item.form },
                  tokens: [...l.tokens],
                },
                l.metadata,
              ),
            );
          }
          return {
            constraints: clone(layers.get(tl.id).constraints),
            vocabs: [...groups].map(([vid, vocabLinks]) => ({ ...vocabRef(vid), vocabLinks })),
            config: configAsRead(tl.config),
            tokens: [...(rows.tokens.get(tl.id) || [])]
              .sort(tokenOrder)
              .map((x) =>
                withMetadata(
                  { id: x.id, begin: x.begin, end: x.end, precedence: x.precedence },
                  x.metadata,
                ),
              ),
            name: nameOf(tl.id),
            overlapMode: layers.get(tl.id).overlapMode,
            spanLayers: (tl.spanLayers || []).map((sl) => ({
              ...spanLayerOf(sl),
              spans: [...(rows.spans.get(sl.id) || [])]
                .sort((a, b) => byString(a.id, b.id))
                .map((s) =>
                  withMetadata({ id: s.id, value: s.value, tokens: [...s.tokens] }, s.metadata),
                ),
              relationLayers: (sl.relationLayers || []).map((rl) => ({
                ...relationLayerOf(rl),
                relations: [...(rows.relations.get(rl.id) || [])]
                  .sort((a, b) => byString(a.id, b.id))
                  .map((r) =>
                    withMetadata(
                      { id: r.id, source: r.source, target: r.target, value: r.value },
                      r.metadata,
                    ),
                  ),
              })),
            })),
            id: tl.id,
            parentTokenLayer: layers.get(tl.id).parent,
          };
        }),
      });
    }
    return read;
  };

  // ---- the rules put in force after the last request ------------------------
  const rowsById = new Map(docs.map((d) => [d.id, d]));
  const ruleWarnings = await rulesAfterOfPlan({
    rulesAfter: structure.rulesAfter,
    layers,
    docs,
    projectRead,
    readDocument: (id) => documentRead(rowsById.get(id)),
  });

  const documents = [];
  for (const rows of docs) documents.push(await documentRead(rows));
  // In the order projects.listDocuments lists them: by name, then id.
  documents.sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id));
  const tokenLayers = {};
  for (const layer of layers.values()) {
    if (layer.kind === 'token') {
      tokenLayers[layer.id] = { overlapMode: layer.overlapMode, parentTokenLayer: layer.parent };
    }
  }
  const reads = {
    project: projectRead(),
    documents,
    vocabularies: vocabs.map((v) => ({
      id: v.id,
      name: v.name,
      project: v.project,
      config: v.config,
      items: v.items.map((it) =>
        withMetadata({ id: it.id, layer: v.id, form: it.form }, it.metadata),
      ),
    })),
    comments: docs.flatMap((d) => d.comments).sort(byTime),
    vocabComments: Object.fromEntries(vocabs.map((v) => [v.id, vocabComments[v.id]])),
    guidelines: (p.guidelines || [])
      .map((g, gi) => {
        where.at = `project.guidelines[${gi}]`;
        const title = composeData(g.title);
        if (typeof title !== 'string' || !title.trim()) {
          throw refused(400, { error: 'Guideline title cannot be blank' });
        }
        const body = composeData(g.body ?? '');
        // Core counts these two in UTF-16 units (Clojure's count).
        if (title.length > LIMITS.guidelineTitleLength) {
          throw refused(400, {
            error: `Guideline title exceeds ${LIMITS.guidelineTitleLength} characters`,
          });
        }
        if (typeof body !== 'string') {
          throw refused(400, { error: 'Guideline body must be a string' });
        }
        if (body.length > LIMITS.guidelineBodyLength) {
          throw refused(400, {
            error: `Guideline body exceeds ${LIMITS.guidelineBodyLength} characters`,
          });
        }
        assertStorable('Guideline title', title);
        assertStorable('Guideline body', body);
        return { id: g.id, project: p.id, title, pinned: !!g.pinned, body };
      })
      .sort((a, b) => byUtf8(a.title, b.title) || byString(a.id, b.id)),
    media: recordings,
    files: projectFiles.files,
    users,
    tokenLayers,
  };
  return { reads, warnings: [...ruleWarnings, ...mediaWarnings, ...projectFiles.warnings] };
}

/** What `readPlan` reads `structure` as, without the warnings. */
export async function readsOfPlan(structure) {
  return (await readPlan(structure)).reads;
}

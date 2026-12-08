// A planned import read as the project it would make, with no server: what a
// Plaid server would answer for it after the import (plaid-igt's
// view/reads.js has the shape), so the converter's export, loss report and
// snapshot read a plan with the same code that reads a project from a server.
//
//   const reads = await readsOfPlan(plan)
//   writeExport(readsSource(reads), {...})   // plaid-igt/src/export/writeExport.js
//   snapshotOfReads(reads)                   // plaid-igt/src/fidelity/snapshot.js
//
// What core does to what it stores is done here, since a file exported from
// the server shows it: strings are composed (a text's body with its token
// edges, compose.js), maps are served in core's key order (order.js), a
// document's name is the first free one, each layer's rows come in core's
// read order, and a document's version is counted as core counts the writes
// an import makes. Nothing else is modelled: a part of a plan this does not
// read (relations, vocabularies, links, comments, guidelines) is refused with
// a StandInGap, so the converter fails loudly rather than exporting less.

import { composeBody, composeData } from './served/compose.js';
import { configAsServed, decoded, metadataAsServed } from './served/order.js';
import { byString, byUtf8, foldName, mediaTypeOf } from './served/server.js';
import { StandInGap } from './core/memCore.js';
import { mediaUploadFailure } from '../../plaid-igt/src/import/mediaUpload.js';
import { mediaFailedNote } from '../../plaid-igt/src/import/project.js';

/**
 * `structure` with each recording core would refuse (a WAV no browser plays)
 * taken out, as an upload of it would fail, and the warning the app gives
 * for it: `{structure, warnings}`. The rest of the export goes on.
 */
export async function servableMedia(structure) {
  const warnings = [];
  const media = [];
  for (const m of structure.media || []) {
    if (!m.file) {
      media.push(m);
      continue;
    }
    const bytes = new Uint8Array(await m.file.arrayBuffer());
    try {
      mediaTypeOf(bytes, m.file.name, (msg) => new StandInGap(msg));
      media.push(m);
    } catch (err) {
      if (err instanceof StandInGap) throw err;
      warnings.push(mediaFailedNote(m.name, await mediaUploadFailure(null, err)));
    }
  }
  return { structure: { ...structure, media }, warnings };
}

// Core writes an import's tokens and spans in requests of this many rows, and
// a document's version moves once a request.
const CHUNK = 500;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const served = (m) =>
  m && Object.keys(m).length ? metadataAsServed(decoded(composeData(m))) : undefined;
const withMetadata = (out, m) => {
  const s = served(m);
  if (s) out.metadata = s;
  return out;
};
const config = (c) => configAsServed(decoded(composeData(c ?? {})));
const clone = (v) => (v === undefined ? {} : JSON.parse(JSON.stringify(v)));
// Core's order of a token layer's tokens: begin, precedence (nulls last),
// end, id.
const tokenOrder = (a, b) =>
  a.begin - b.begin ||
  (a.precedence == null) - (b.precedence == null) ||
  (a.precedence ?? 0) - (b.precedence ?? 0) ||
  a.end - b.end ||
  byString(a.id, b.id);

const gap = (what) => {
  throw new StandInGap(`readsOfPlan: ${what}`);
};

// The parts of a plan this reads (PLAN-SHAPE.md), each refused when present
// and not yet read here.
function refuseUnread(structure) {
  const p = structure.project;
  if (p.vocabs?.length) gap('vocabularies are not read yet');
  if (p.guidelines?.length) gap('guidelines are not read yet');
  for (const d of structure.documents || []) {
    if (d.vocabLinks?.length) gap('vocabulary links are not read yet');
    if (d.comments?.length) gap('comments are not read yet');
    for (const xl of d.textLayers || []) {
      for (const tl of xl.tokenLayers || []) {
        for (const sl of tl.spanLayers || []) {
          if ((sl.relationLayers || []).some((rl) => rl.relations?.length)) {
            gap('relations are not read yet');
          }
        }
      }
    }
  }
}

/**
 * What a new project's plan, `structure`, reads as once imported (view/
 * reads.js), its recordings (`structure.media`, each with a `file`) read as
 * uploaded. Several recordings for one document would be mixed by a browser,
 * which a converter has none of, so such a document gets the first of them
 * (today's planners make one a document). Pure: the same plan reads the
 * same.
 */
export async function readsOfPlan(structure) {
  const p = structure.project;
  if (!p?.name) gap('only a new project is read');
  refuseUnread(structure);

  const layerById = new Map();
  for (const xl of p.textLayers || []) {
    layerById.set(xl.id, xl);
    for (const tl of xl.tokenLayers || []) {
      layerById.set(tl.id, tl);
      for (const sl of tl.spanLayers || []) {
        layerById.set(sl.id, sl);
        for (const rl of sl.relationLayers || []) layerById.set(rl.id, rl);
      }
    }
  }

  const relationLayerOf = (rl) => ({
    id: rl.id,
    name: rl.name,
    config: config(rl.config),
    constraints: clone(rl.constraints),
  });
  const spanLayerOf = (sl) => ({
    id: sl.id,
    name: sl.name,
    config: config(sl.config),
    constraints: clone(sl.constraints),
    relationLayers: (sl.relationLayers || []).map(relationLayerOf),
  });
  // The project as projects.get answers it, for the one who imported it.
  const project = {
    id: p.id,
    name: composeData(p.name),
    config: config(p.config),
    readers: [],
    writers: [],
    maintainers: [],
    textLayers: (p.textLayers || []).map((xl) => ({
      id: xl.id,
      name: xl.name,
      config: config(xl.config),
      tokenLayers: (xl.tokenLayers || []).map((tl) => ({
        id: tl.id,
        name: tl.name,
        config: config(tl.config),
        constraints: clone(tl.constraints),
        spanLayers: (tl.spanLayers || []).map(spanLayerOf),
      })),
    })),
    vocabs: [],
  };
  const tokenLayers = {};
  for (const xl of p.textLayers || []) {
    for (const tl of xl.tokenLayers || []) {
      tokenLayers[tl.id] = {
        overlapMode: tl.overlapMode,
        parentTokenLayer: tl.parentTokenLayer ?? null,
      };
    }
  }

  const recordings = new Map();
  for (const m of structure.media || []) {
    if (!m.file || recordings.has(m.documentId)) continue;
    const bytes = new Uint8Array(await m.file.arrayBuffer());
    recordings.set(m.documentId, {
      bytes,
      type: mediaTypeOf(bytes, m.file.name, (msg) => new StandInGap(msg)),
    });
  }

  // Each document as core stores it: its name made free, its version counted
  // as core counts writes (one per request the import makes on it, and one
  // for its recording).
  const taken = new Set();
  const documents = [];
  for (const d of structure.documents || []) {
    // A layer the project does not hold would be refused by core, so it is
    // refused here rather than left out of the read.
    for (const xl of d.textLayers || []) {
      if (layerById.get(xl.id) === undefined)
        gap(`a text layer the project does not hold: ${xl.id}`);
      for (const tl of xl.tokenLayers || []) {
        if (layerById.get(tl.id) === undefined) {
          gap(`a token layer the project does not hold: ${tl.id}`);
        }
        for (const sl of tl.spanLayers || []) {
          if (layerById.get(sl.id) === undefined) {
            gap(`a span layer the project does not hold: ${sl.id}`);
          }
        }
      }
    }
    let name = composeData(d.name);
    const base = name;
    for (let i = 2; taken.has(foldName(name)); i += 1) name = `${base} (${i})`;
    taken.add(foldName(name));
    let version = 1;
    for (const xl of d.textLayers || []) {
      if (xl.text) version += 1;
      for (const tl of xl.tokenLayers || []) {
        const partitioning = layerById.get(tl.id)?.overlapMode === 'partitioning';
        if (tl.tokens?.length) version += partitioning ? 1 : Math.ceil(tl.tokens.length / CHUNK);
        for (const sl of tl.spanLayers || []) {
          if (sl.spans?.length) version += Math.ceil(sl.spans.length / CHUNK);
        }
      }
    }
    if (recordings.has(d.id)) version += 1;

    const read = { id: d.id, name, project: p.id, version };
    if (recordings.has(d.id)) read.mediaUrl = `/api/v1/documents/${d.id}/media`;
    withMetadata(read, d.metadata);
    read.textLayers = [];
    for (const xl of p.textLayers || []) {
      const mine = (d.textLayers || []).find((x) => x.id === xl.id);
      // Composed with its token edges, as core stores a text.
      const body = mine?.text ? composeBody(mine.text.body, mine.text.tokenEdges).text : null;
      const text = mine?.text
        ? withMetadata(
            {
              id: mine.text.id,
              document: d.id,
              body,
              digest: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))),
            },
            mine.text.metadata,
          )
        : null;
      read.textLayers.push({
        id: xl.id,
        name: xl.name,
        config: config(xl.config),
        text,
        tokenLayers: (xl.tokenLayers || []).map((tl) => {
          const own = (mine?.tokenLayers || []).find((x) => x.id === tl.id);
          return {
            constraints: clone(tl.constraints),
            vocabs: [],
            config: config(tl.config),
            tokens: [...(own?.tokens || [])]
              .map((t) => ({ ...t, precedence: t.precedence ?? null }))
              .sort(tokenOrder)
              .map((t) =>
                withMetadata(
                  { id: t.id, begin: t.begin, end: t.end, precedence: t.precedence },
                  t.metadata,
                ),
              ),
            name: tl.name,
            overlapMode: tl.overlapMode,
            spanLayers: (tl.spanLayers || []).map((sl) => {
              const spans = (own?.spanLayers || []).find((x) => x.id === sl.id)?.spans || [];
              return {
                ...spanLayerOf(sl),
                spans: [...spans]
                  .sort((a, b) => byString(a.id, b.id))
                  .map((s) =>
                    withMetadata(
                      { id: s.id, value: composeData(s.value ?? null), tokens: [...s.tokens] },
                      s.metadata,
                    ),
                  ),
                relationLayers: (sl.relationLayers || []).map((rl) => ({
                  ...relationLayerOf(rl),
                  relations: [],
                })),
              };
            }),
            id: tl.id,
            parentTokenLayer: tl.parentTokenLayer ?? null,
          };
        }),
      });
    }
    documents.push(read);
  }
  // In the order projects.listDocuments lists them: by name, then id.
  documents.sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id));

  return {
    project,
    documents,
    vocabularies: [],
    comments: [],
    vocabComments: {},
    guidelines: [],
    media: recordings,
    users: {},
    tokenLayers,
  };
}

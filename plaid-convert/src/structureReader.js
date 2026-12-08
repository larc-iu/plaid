// What a project made by a planned import reads as, with no server: the
// reads Plaid IGT's `runExport` makes through its client (the project, its
// documents, each document's deep read, its recording), answered from an
// import structure (plaid-igt/src/import/projectPlan.js and elan/plan.js) in
// the shapes core answers them, so every exporter is fed what core would
// feed it.
//
//   const client = structureClient(structure)
//   await runExport({ client, project: await client.projects.get(id), preset, scope })
//
// It writes nothing and holds no rules: what it reads is what the structure
// says core would store. Two things core does on the way in are done here,
// since core does them to every write: strings are composed (a text's body
// is composed with its token edges by the importer already) and maps are
// served in core's key order (core/order.js), and a document's name is the
// first free one as core picks it. A read it does not model throws a
// StandInGap, as the stand-in does, so an exporter that starts reading
// something new fails loudly here rather than exporting less.

import { composeBody, composeData } from './core/compose.js';
import { configAsServed, decoded, metadataAsServed } from './core/order.js';
import {
  byString,
  byUtf8,
  foldName,
  mediaTypeOf,
  pruneToLayers,
  STAND_IN_USER,
  StandInGap,
} from './core/memCore.js';
import { refusal } from '../../plaid-client-js/src/testing.js';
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
// The canonical token order: begin, precedence (nulls last), end, id.
const tokenOrder = (a, b) =>
  a.begin - b.begin ||
  (a.precedence == null) - (b.precedence == null) ||
  (a.precedence ?? 0) - (b.precedence ?? 0) ||
  a.end - b.end ||
  byString(a.id, b.id);

/**
 * A read-only client over `structure` (a new project's: its project has a
 * name), with each recording of `structure.media` served as uploaded.
 * `mix` would be needed for several recordings on one document, which a
 * converter has no browser to mix, so those documents get none.
 */
export function structureClient(structure) {
  const gap = (what) => {
    throw new StandInGap(`structureClient: ${what}`);
  };
  const p = structure.project;
  if (!p?.name) gap('only a new project is read');
  const now = new Date().toISOString();

  // Every layer of the project, by id.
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

  // Each document as core stores it: its name made free, its version counted
  // as core counts writes (one per request the import makes on it), its
  // recording if one goes up.
  const taken = new Set();
  // Relations are not served yet: a structure that holds any is refused
  // rather than read without them.
  for (const d of structure.documents || []) {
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
  const media = new Map(
    (structure.media || []).filter((m) => m.file).map((m) => [m.documentId, m]),
  );
  const docs = (structure.documents || []).map((d) => {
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
    const m = media.get(d.id);
    if (m) version += 1;
    return { ...d, name, version, media: m ?? null };
  });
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
  const projectView = () => ({
    id: p.id,
    name: composeData(p.name),
    config: config(p.config),
    readers: [],
    writers: [],
    maintainers: [STAND_IN_USER],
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
  });
  const head = (d) => {
    const out = {
      id: d.id,
      name: d.name,
      project: p.id,
      version: d.version,
      timeCreated: now,
      timeModified: now,
    };
    if (d.media) out.mediaUrl = `/api/v1/documents/${d.id}/media`;
    return withMetadata(out, d.metadata);
  };
  const deep = async (d) => {
    const rows = (xlId) => (d.textLayers || []).find((x) => x.id === xlId);
    const out = { ...head(d), textLayers: [] };
    for (const xl of p.textLayers || []) {
      const mine = rows(xl.id);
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
      out.textLayers.push({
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
    return out;
  };
  const docById = (id) =>
    docs.find((d) => d.id === id) ?? refusalOf(404, { error: 'Document not found' });
  const refusalOf = (status, body) => {
    throw refusal(status, body);
  };

  const client = {
    projects: {
      get: async (id) =>
        id === p.id ? projectView() : refusalOf(404, { error: 'Project not found' }),
      listDocuments: async (id) =>
        id === p.id
          ? [...docs].sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id)).map(head)
          : refusalOf(404, { error: 'Project not found' }),
    },
    documents: {
      get: async (id, includeBody = false, asOf = undefined, layers = undefined) => {
        if (asOf) gap('a read as of a time');
        const d = docById(id);
        if (!includeBody) return head(d);
        const read = await deep(d);
        return layers ? pruneToLayers(read, layers) : read;
      },
      getMedia: async (id) => {
        const d = docById(id);
        if (!d.media) refusalOf(404, { error: 'No media file for this document' });
        const bytes = new Uint8Array(await d.media.file.arrayBuffer());
        return new Blob([bytes], {
          type: mediaTypeOf(bytes, d.media.file.name, (m) => new StandInGap(m)),
        });
      },
    },
    vocabLayers: { get: async () => gap('a vocabulary read') },
    tokenLayers: {
      get: async (id) => {
        const tl = layerById.get(id) ?? refusalOf(404, { error: 'Token layer not found' });
        return {
          id: tl.id,
          name: tl.name,
          overlapMode: tl.overlapMode,
          parentTokenLayer: tl.parentTokenLayer ?? null,
          config: config(tl.config),
        };
      },
    },
    comments: { list: async () => [], listInVocab: async () => [] },
    guidelines: { list: async () => [] },
    users: { get: async (id) => ({ id, displayName: id.split('@')[0] }) },
    server: { limits: async () => ({}) },
  };
  return client;
}

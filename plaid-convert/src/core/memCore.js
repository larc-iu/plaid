// An in-memory stand-in for plaid-core, behind plaid-client's own fakeClient
// transport: the real client, its batches and its operations, with each
// request answered here instead of by a server. Plaid IGT's project setup,
// import engines, import finish and exporters run against it unchanged.
//
// It is strict. A route it does not model, a query parameter or body key it
// does not read, or a shape it does not handle throws a `StandInGap` naming
// it, never a plausible answer. App code catches some errors and carries on
// (a failure to put the rules in force becomes a warning), so every gap is
// also recorded in `gaps`, and a caller that wants to be sure checks that the
// list is empty at the end.
//
// It answers in core's shapes and orders and enforces what core enforces
// where an import or an export depends on it: ids a client mints are UUIDv7
// and never reused, text is stored composed, offsets count code points, the
// token layers' overlap modes and nesting hold, the declared layer rules hold
// at the end of each request or batch (which is one transaction, rolled back
// whole when refused), a vocabulary belongs to the project it was made in,
// and every write to a document bumps its version. The CONV1 report lists
// where each was checked against core.
//
//   const core = memCore();
//   await executeProjectSetup({ client: core.client, ... });
//   core.gaps   // [] when nothing unmodelled was asked
//
// Media: a recording is kept as the uploaded File and served back as a Blob.

import { fakeClient, refusal } from '../../../plaid-client-js/src/testing.js';
import { transformResponse } from '../../../plaid-client-js/src/transforms.js';
import { applyMetadataOps } from '../../../plaid-client-js/src/metadataOps.js';
import { uuidv7 } from '../../../plaid-client-js/src/ids.js';
import CASEFOLD_TABLE from '../../../plaid-core/resources/casefold.txt?raw';
import { Store } from './store.js';
import { compileImport } from './imports.js';
import {
  assertMetadata,
  assertName,
  assertStorable,
  metadataShapeError,
  validMetadataKey,
} from './limits.js';
import { composeBody, composeData } from './compose.js';
import { configAsServed, decoded, inHashOrder, metadataAsServed } from './order.js';
import {
  bad,
  checkBulkTokens,
  checkNesting,
  checkRule,
  conflict,
  constraintRefusal,
  notFound,
  validateList,
  violationBody,
  wire,
} from './rules.js';

/** A request the stand-in does not model. */
export class StandInGap extends Error {
  constructor(message) {
    super(`memCore: ${message}`);
    this.name = 'StandInGap';
  }
}

/** The user every request is made as: the only one there is. */
export const STAND_IN_USER = 'converter@localhost';

export const LIMITS = {
  announcementBodyLength: 20000,
  announcementTitleLength: 200,
  batchOperations: 1000,
  commentBodyLength: 10000,
  guidelineBodyLength: 20000,
  guidelineTitleLength: 100,
  importBodyBytes: 16777216,
  jsonBodyBytes: 10485760,
  lockExpirationMs: 60000,
  mediaFileBytes: 209715200,
  metadataDepth: 10,
  metadataKeyCount: 500,
  metadataStringLength: 10240,
  metadataTotalBytes: 1048576,
  passwordMinLength: 8,
  queryBranches: 128,
  queryClauseDepth: 64,
  userDataValueBytes: 5242880,
};

// The query parameters every write may carry, which the stand-in reads or
// may ignore: the operation group, an audit label and the strict-mode claim.
const WRITE_PARAMS = [
  'group-id',
  'group-message',
  'group-kind',
  'group-ref',
  'audit-message',
  'document-version',
  'document-version-of',
];

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const cpLength = (s) => {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
};
// A document name as core compares names (`plaid.sql.document-names/fold`):
// composed, folded by Python's full `str.casefold`, composed again. The
// table is core's own resources/casefold.txt, read here as it is.
const CASE_FOLDS = new Map(
  CASEFOLD_TABLE.split('\n')
    .filter((line) => line.trim() && !line.startsWith('#'))
    .map((line) => {
      const [cp, ...to] = line.trim().split(' ');
      return [parseInt(cp, 16), String.fromCodePoint(...to.map((t) => parseInt(t, 16)))];
    }),
);
export const foldName = (s) => {
  let out = '';
  for (const ch of s.normalize('NFC')) out += CASE_FOLDS.get(ch.codePointAt(0)) ?? ch;
  return out.normalize('NFC');
};
const utf8 = new TextEncoder();
// UTF-16 order is UTF-8 byte order but where a surrogate meets a character
// from U+E000 up, so the bytes are compared only for such strings.
const WIDE = /[\uD800-\uFFFF]/;
export const byUtf8 = (a, b) => {
  if (!WIDE.test(a) && !WIDE.test(b)) return a < b ? -1 : a > b ? 1 : 0;
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

/**
 * A new stand-in. Returns `{client, store, gaps, kinds}`: the client to hand
 * to app code, the rows, every gap met, and how many of each request kind it
 * answered.
 */
// Core's `prune-to-layers`: a layer stays when it is named or holds a named
// layer, and keeps its own rows only when named.
const pruneToLayers = (doc, ids) => {
  const known = new Set();
  for (const xl of doc.textLayers) {
    known.add(xl.id);
    for (const tl of xl.tokenLayers) {
      known.add(tl.id);
      for (const sl of tl.spanLayers) {
        known.add(sl.id);
        for (const rl of sl.relationLayers) known.add(rl.id);
      }
    }
  }
  const bad = ids.filter((id) => !known.has(id));
  if (bad.length)
    throw refusal(400, { error: `No such layer in this document's project: ${bad.join(', ')}` });
  const named = new Set(ids);
  const textLayers = [];
  for (const xl of doc.textLayers) {
    const tokenLayers = [];
    for (const tl of xl.tokenLayers) {
      const spanLayers = [];
      for (const sl of tl.spanLayers) {
        const relationLayers = sl.relationLayers.filter((rl) => named.has(rl.id));
        if (named.has(sl.id) || relationLayers.length) {
          spanLayers.push({ ...sl, relationLayers, spans: named.has(sl.id) ? sl.spans : [] });
        }
      }
      if (named.has(tl.id) || spanLayers.length) {
        const self = named.has(tl.id);
        tokenLayers.push({
          ...tl,
          spanLayers,
          tokens: self ? tl.tokens : [],
          vocabs: self ? tl.vocabs : [],
        });
      }
    }
    if (named.has(xl.id) || tokenLayers.length) {
      textLayers.push({ ...xl, tokenLayers, text: named.has(xl.id) ? xl.text : null });
    }
  }
  return { ...doc, textLayers };
};

export function memCore() {
  const S = new Store();
  // Each text's digest, once computed (core computes it on every read).
  const digests = new Map();
  const gaps = [];
  const kinds = new Map();

  const gap = (message) => {
    const e = new StandInGap(message);
    gaps.push(e.message);
    return e;
  };

  // ---- the request being answered --------------------------------------

  // Set per request: its group, the documents it wrote, the rows it noted.
  let req = null;
  // The batch being answered, if any: `{done}`, a promise of its end.
  let batch = null;

  const need = (table, id, noun, status = 404) => {
    const row = S[table].get(id);
    if (!row) throw refusal(status, { error: `${noun} ${id} does not exist` });
    return row;
  };

  // A client-minted id: a UUIDv7 dated 2020 to an hour from now, never used.
  const mint = (id) => {
    if (id === undefined || id === null) {
      const fresh = uuidv7();
      S.claim(fresh);
      return fresh;
    }
    if (typeof id !== 'string' || !UUID7.test(id)) throw bad(`Not a UUIDv7: ${id}`);
    const ms = parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
    if (ms < Date.UTC(2020, 0, 1) || ms > Date.now() + 3_600_000) {
      throw bad(`The id ${id} is not dated between 2020 and now`);
    }
    if (S.claimed.has(id)) {
      throw refusal(409, { error: 'id-taken', id, deleted: !anyRow(id) });
    }
    S.claim(id);
    return id;
  };
  const mintAll = (ids) => {
    const given = ids.filter((x) => x != null);
    if (new Set(given).size !== given.length) throw bad('Duplicate ids in one request');
    return ids.map(mint);
  };
  const anyRow = (id) =>
    [
      'projects',
      'textLayers',
      'tokenLayers',
      'spanLayers',
      'relationLayers',
      'vocabs',
      'items',
      'documents',
      'texts',
      'tokens',
      'spans',
      'relations',
      'links',
      'comments',
      'guidelines',
    ].some((t) => S[t].has(id));

  const isImport = () => req.groupKind === 'import';

  // A write to a document: its version goes up once per request.
  const touchDoc = (docId) => {
    if (req.docs.has(docId)) return;
    req.docs.add(docId);
    const d = S.documents.get(docId);
    if (!d) return;
    S.set(d, 'version', d.version + 1);
    S.set(d, 'timeModified', S.now());
  };
  // A vocabulary write restates every document that links one of its entries.
  const touchVocabDocs = (vocabId) => {
    for (const docId of S.vocabDocs.get(vocabId) || []) touchDoc(docId);
  };
  const touchVocab = (v) => S.set(v, 'timeModified', S.now());

  // A layer or vocabulary row each request wrote a rule-bearing row of, by
  // document: what the end-of-transaction check reads.
  const note = (layer, docId) => {
    if (!req.noted.has(layer.id)) req.noted.set(layer.id, { layer, docs: new Set() });
    req.noted.get(layer.id).docs.add(docId);
  };

  // ---- body handling ------------------------------------------------------

  // Keys app code sends that core's schema does not name, which core's open
  // maps let through unread: the archive import leaves each span's and
  // link's place in the archive (`order`) on the specs it sends.
  const IGNORED = { 'spans.bulkCreate': ['order'], 'vocabLinks.bulkCreate': ['order'] };

  /** Every key of `body` must be one of `keys`, or one core is known to ignore. */
  const only = (what, body, keys) => {
    if (!isMap(body)) throw gap(`${what}: the body is not an object`);
    const ignored = IGNORED[what.replace(/\[\d+\]$/, '')] ?? [];
    const extra = Object.keys(body).filter((k) => !keys.includes(k) && !ignored.includes(k));
    if (extra.length) throw gap(`${what}: body keys not modelled: ${extra.join(', ')}`);
    return body;
  };
  const uuid = (what, v) => {
    if (typeof v !== 'string' || !UUID.test(v)) throw bad(`${what} should be a uuid`);
    return v;
  };
  const metadataIn = (what, m) => {
    if (m === undefined) return undefined;
    if (!isMap(m)) throw bad(`${what}: metadata must be a map`);
    assertMetadata(m);
    return decoded(m);
  };
  const atomic = (what, v) => {
    if (!(v === null || ['string', 'number', 'boolean'].includes(typeof v))) {
      throw bad(`${what} value must be atomic (string, number, boolean, or null)`);
    }
    return v;
  };
  const metadataOps = (ops) => {
    if (!Array.isArray(ops)) throw bad('metadata ops must be an array');
    return ops;
  };
  // A patch's ops each name a valid top-level key, and what they build is
  // held to the caps (core's `apply-op` and `patch-metadata!`).
  const patched = (metadata, ops) => {
    for (const op of ops) {
      if (Array.isArray(op?.path) && op.path.length && !validMetadataKey(String(op.path[0]))) {
        throw bad('Invalid metadata key');
      }
    }
    let out = { ...(metadata ?? {}) };
    // Core reads each value back as a Clojure map, which past eight keys is a
    // hash map and stays one when a delete shrinks it, so such a nested map
    // is written back in hash order. Paths (below the top level) of the maps
    // that are hash maps at the end of the ops.
    const hashed = new Set();
    const markIn = (v, path) => {
      if (Array.isArray(v)) return;
      if (!isMap(v)) return;
      if (path.length > 1 && Object.keys(v).length > 8) hashed.add(JSON.stringify(path));
      for (const [k, x] of Object.entries(v)) markIn(x, [...path, k]);
    };
    for (const [k, v] of Object.entries(out)) markIn(v, [k]);
    try {
      for (const op of decoded(ops)) {
        out = applyMetadataOps(out, [op]);
        const at = JSON.stringify(op.path).slice(0, -1);
        for (const p of [...hashed]) if (p.slice(0, -1).startsWith(at)) hashed.delete(p);
        if (op.op === 'set') markIn(op.value, op.path);
        // The maps along the path, which a new key may have grown past eight.
        let node = out;
        for (let i = 0; i < op.path.length - 1 && isMap(node); i++) {
          node = node[op.path[i]];
          if (i >= 1 && isMap(node) && Object.keys(node).length > 8) {
            hashed.add(JSON.stringify(op.path.slice(0, i + 1)));
          }
        }
      }
    } catch (e) {
      throw bad(e.message);
    }
    for (const p of hashed) {
      const path = JSON.parse(p);
      const rebuild = (node, i) => {
        if (!isMap(node)) return node;
        if (i === path.length) return inHashOrder(node);
        if (!Object.hasOwn(node, path[i])) return node;
        return { ...node, [path[i]]: rebuild(node[path[i]], i + 1) };
      };
      out = rebuild(out, 0);
    }
    const e = metadataShapeError(out);
    if (e) throw bad(e);
    return out;
  };
  const nonEmpty = (m) => (m && Object.keys(m).length ? m : undefined);

  // ---- reads in core's shapes --------------------------------------------

  const servedConfig = (c) => configAsServed(c ?? {});
  const servedMetadata = (m) => (m && Object.keys(m).length ? metadataAsServed(m) : undefined);
  const withMetadata = (out, m) => {
    const served = servedMetadata(m);
    if (served) out.metadata = served;
    return out;
  };

  const relationLayerOf = (rl) => ({
    id: rl.id,
    name: rl.name,
    config: servedConfig(rl.config),
    constraints: clone(rl.constraints),
  });
  const spanLayerOf = (sl) => ({
    id: sl.id,
    name: sl.name,
    config: servedConfig(sl.config),
    constraints: clone(sl.constraints),
    relationLayers: sl.relationLayers.map((id) => relationLayerOf(S.relationLayers.get(id))),
  });
  const projectView = (p) => ({
    id: p.id,
    name: p.name,
    config: servedConfig(p.config),
    readers: [],
    writers: [],
    maintainers: [STAND_IN_USER],
    textLayers: p.textLayers.map((id) => {
      const xl = S.textLayers.get(id);
      return {
        id: xl.id,
        name: xl.name,
        config: servedConfig(xl.config),
        tokenLayers: xl.tokenLayers.map((tid) => {
          const tl = S.tokenLayers.get(tid);
          return {
            id: tl.id,
            name: tl.name,
            config: servedConfig(tl.config),
            constraints: clone(tl.constraints),
            spanLayers: tl.spanLayers.map((sid) => spanLayerOf(S.spanLayers.get(sid))),
          };
        }),
      };
    }),
    vocabs: [...p.grants].sort(byString).map((vid) => {
      const v = S.vocabs.get(vid);
      return { id: v.id, name: v.name, project: v.project, config: servedConfig(v.config) };
    }),
  });

  const documentHead = (d) => {
    const out = {
      id: d.id,
      name: d.name,
      project: d.project,
      version: d.version,
      timeCreated: d.timeCreated,
      timeModified: d.timeModified,
    };
    if (d.media) out.mediaUrl = `/api/v1/documents/${d.id}/media?v=${d.media.version}`;
    return withMetadata(out, d.metadata);
  };

  // The canonical token order: begin, precedence (nulls last), end, id.
  const tokenOrder = (a, b) =>
    a.begin - b.begin ||
    (a.precedence == null) - (b.precedence == null) ||
    (a.precedence ?? 0) - (b.precedence ?? 0) ||
    a.end - b.end ||
    byString(a.id, b.id);

  const deepDocument = (d) => {
    const ix = S.index(d.id);
    const p = S.projects.get(d.project);
    const links = [...ix.links].sort(byString).map((id) => S.links.get(id));
    const linksByLayer = new Map();
    for (const l of links) {
      const layers = [...new Set(l.tokens.map((t) => S.tokens.get(t)?.layer).filter(Boolean))];
      for (const lid of layers) {
        if (!linksByLayer.has(lid)) linksByLayer.set(lid, []);
        linksByLayer.get(lid).push(l);
      }
    }
    const vocabsOf = (lid) => {
      const groups = new Map();
      for (const l of linksByLayer.get(lid) || []) {
        const item = S.items.get(l.item);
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
      return [...groups].map(([vid, vocabLinks]) => {
        const v = S.vocabs.get(vid);
        return {
          id: v.id,
          name: v.name,
          project: v.project,
          config: servedConfig(v.config),
          vocabLinks,
        };
      });
    };
    const rowsOf = (map, table, layerId) =>
      [...(map.get(layerId) || [])].sort(byString).map((id) => S[table].get(id));
    return {
      ...documentHead(d),
      textLayers: p.textLayers.map((xlId) => {
        const xl = S.textLayers.get(xlId);
        const text = S.texts.get(ix.texts.get(xlId));
        return {
          id: xl.id,
          name: xl.name,
          config: servedConfig(xl.config),
          text: text
            ? withMetadata(
                {
                  id: text.id,
                  document: d.id,
                  body: text.body,
                  digest: digests.get(text.id) ?? null,
                },
                text.metadata,
              )
            : null,
          tokenLayers: xl.tokenLayers.map((tlId) => {
            const tl = S.tokenLayers.get(tlId);
            const tokens = (ix.tokens.get(tlId) || [])
              .map((id) => S.tokens.get(id))
              .sort(tokenOrder);
            return {
              constraints: clone(tl.constraints),
              vocabs: vocabsOf(tlId),
              config: servedConfig(tl.config),
              tokens: tokens.map((t) =>
                withMetadata(
                  { id: t.id, begin: t.begin, end: t.end, precedence: t.precedence },
                  t.metadata,
                ),
              ),
              name: tl.name,
              overlapMode: tl.overlapMode,
              spanLayers: tl.spanLayers.map((slId) => {
                const sl = S.spanLayers.get(slId);
                return {
                  ...spanLayerOf(sl),
                  spans: rowsOf(ix.spans, 'spans', slId).map((s) =>
                    withMetadata({ id: s.id, value: s.value, tokens: [...s.tokens] }, s.metadata),
                  ),
                  relationLayers: sl.relationLayers.map((rlId) => ({
                    ...relationLayerOf(S.relationLayers.get(rlId)),
                    relations: rowsOf(ix.relations, 'relations', rlId).map((r) =>
                      withMetadata(
                        { id: r.id, source: r.source, target: r.target, value: r.value },
                        r.metadata,
                      ),
                    ),
                  })),
                };
              }),
              id: tl.id,
              parentTokenLayer: tl.parent,
            };
          }),
        };
      }),
    };
  };

  const vocabView = (v, items) => {
    const out = {
      id: v.id,
      name: v.name,
      project: v.project,
      timeCreated: v.timeCreated,
      timeModified: v.timeModified,
      config: servedConfig(v.config),
    };
    if (items) {
      out.items = v.items.map((id) => {
        const it = S.items.get(id);
        return withMetadata({ id: it.id, layer: v.id, form: it.form }, it.metadata);
      });
    }
    return out;
  };

  // A page of `rows` as listAll reads it.
  const page = (rows, query) => {
    const limit = query.limit !== undefined ? Number(query.limit) : 100;
    const start = query.cursor !== undefined ? Number(query.cursor) : 0;
    const entries = rows.slice(start, start + limit);
    const more = entries.length === limit;
    return { entries, nextCursor: more ? String(start + limit) : null };
  };

  // ---- layers -------------------------------------------------------------

  const LAYER_TABLE = {
    'text-layers': 'textLayers',
    'token-layers': 'tokenLayers',
    'span-layers': 'spanLayers',
    'relation-layers': 'relationLayers',
    projects: 'projects',
    'vocab-layers': 'vocabs',
  };
  const NOUN = {
    textLayers: 'Text layer',
    tokenLayers: 'Token layer',
    spanLayers: 'Span layer',
    relationLayers: 'Relation layer',
    projects: 'Project',
    vocabs: 'Vocab layer',
  };
  const siblingsOf = (table, row) => {
    if (table === 'textLayers') return S.projects.get(row.project).textLayers;
    if (table === 'tokenLayers') return S.textLayers.get(row.textLayer).tokenLayers;
    if (table === 'spanLayers') return S.tokenLayers.get(row.tokenLayer).spanLayers;
    if (table === 'relationLayers') return S.spanLayers.get(row.spanLayer).relationLayers;
    throw gap(`no order for ${table}`);
  };
  const KIND_OF = { tokenLayers: 'token', spanLayers: 'span', relationLayers: 'relation' };

  const newLayer = (table, parentTable, parentId, body, extra) => {
    const parent = need(parentTable, parentId, NOUN[parentTable], 400);
    assertName(body.name);
    const id = mint(body.id);
    const row = { id, project: parent.project ?? parent.id, name: body.name, config: {}, ...extra };
    if (KIND_OF[table]) {
      row.kind = KIND_OF[table];
      row.constraints = {};
    }
    S.put(table, row);
    S.push(
      table === 'textLayers'
        ? parent.textLayers
        : table === 'tokenLayers'
          ? parent.tokenLayers
          : table === 'spanLayers'
            ? parent.spanLayers
            : parent.relationLayers,
      id,
    );
    return { id };
  };

  // ---- the routes ---------------------------------------------------------

  const R = [];
  // `params`: the query parameters the route reads beside WRITE_PARAMS.
  // `raw`: the top-level body keys stored as sent rather than composed.
  const route = (method, pattern, kind, params, handler, raw = []) =>
    R.push({
      method,
      re: new RegExp(`^/api/v1${pattern}$`),
      kind,
      params,
      handler,
      raw: new Set(raw),
    });
  const ID = '([0-9a-f-]{36})';

  // Projects
  route('POST', '/projects', 'projects.create', [], ({ body }) => {
    only('projects.create', body, ['id', 'name']);
    assertName(body.name);
    const id = mint(body.id);
    S.put('projects', {
      id,
      name: body.name,
      config: {},
      textLayers: [],
      grants: [],
    });
    return { id };
  });
  route('GET', `/projects/${ID}`, 'projects.get', [], ({ m }) =>
    projectView(need('projects', m[1], 'Project')),
  );
  route('GET', '/projects', 'projects.list', ['limit', 'cursor'], ({ query }) =>
    page(
      [...S.projects.values()]
        .sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id))
        .map(projectView),
      query,
    ),
  );
  route('PATCH', `/projects/${ID}`, 'projects.update', [], ({ m, body }) => {
    only('projects.update', body, ['name']);
    const p = need('projects', m[1], 'Project');
    assertName(body.name);
    S.set(p, 'name', body.name);
    return projectView(p);
  });
  route(
    'GET',
    `/projects/${ID}/documents`,
    'projects.listDocuments',
    ['limit', 'cursor'],
    ({ m, query }) => {
      const p = need('projects', m[1], 'Project');
      const docs = [...S.documents.values()]
        .filter((d) => d.project === p.id)
        .sort((a, b) => byUtf8(a.name, b.name) || byString(a.id, b.id))
        .map((d) => ({
          id: d.id,
          name: d.name,
          version: d.version,
          timeCreated: d.timeCreated,
          timeModified: d.timeModified,
        }));
      return page(docs, query);
    },
  );
  route('POST', `/projects/${ID}/vocabs/${ID}`, 'projects.linkVocab', [], ({ m }) => {
    const p = need('projects', m[1], 'Project');
    need('vocabs', m[2], 'Vocab layer');
    if (!p.grants.includes(m[2])) S.push(p.grants, m[2]);
    return '';
  });

  // Config on every layer kind, the project and vocabularies
  for (const [seg, table] of Object.entries(LAYER_TABLE)) {
    route(
      'PUT',
      `/${seg}/${ID}/config/([^/]+)/([^/]+)`,
      `${table}.setConfig`,
      ['if-unchanged'],
      (ctx) => {
        const row = need(table, ctx.m[1], NOUN[table]);
        const [ns, key] = [decodeURIComponent(ctx.m[2]), decodeURIComponent(ctx.m[3])].map((s) =>
          s.normalize('NFC'),
        );
        let value = ctx.rawBody;
        if (ctx.query['if-unchanged'] !== undefined) {
          only(`${table}.setConfig`, value, ['expected', 'value']);
          checkUnchanged(row, ns, key, value.expected);
          value = value.value;
        }
        value = decoded(composeData(value));
        const config = clone(row.config ?? {});
        config[ns] ??= {};
        const same = Object.hasOwn(config[ns], key) && sameJson(config[ns][key], value);
        if (!same) {
          config[ns][key] = value;
          S.set(row, 'config', config);
          afterConfigWrite(table, row);
        }
        return '';
      },
    );
    route(
      'DELETE',
      `/${seg}/${ID}/config/([^/]+)/([^/]+)`,
      `${table}.deleteConfig`,
      ['if-unchanged'],
      (ctx) => {
        const row = need(table, ctx.m[1], NOUN[table]);
        const [ns, key] = [decodeURIComponent(ctx.m[2]), decodeURIComponent(ctx.m[3])].map((s) =>
          s.normalize('NFC'),
        );
        if (ctx.query['if-unchanged'] !== undefined) {
          only(`${table}.deleteConfig`, ctx.rawBody, ['expected']);
          checkUnchanged(row, ns, key, ctx.rawBody.expected);
        }
        if (row.config?.[ns] && Object.hasOwn(row.config[ns], key)) {
          const config = clone(row.config);
          delete config[ns][key];
          if (!Object.keys(config[ns]).length) delete config[ns];
          S.set(row, 'config', config);
          afterConfigWrite(table, row);
        }
        return '';
      },
    );
  }
  const sameJson = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
  const canonical = (v) =>
    Array.isArray(v)
      ? v.map(canonical)
      : isMap(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, canonical(v[k])]),
          )
        : v;
  const checkUnchanged = (row, ns, key, expected) => {
    const stored = row.config?.[ns]?.[key];
    const exp = expected === undefined ? null : expected;
    if (!sameJson(stored ?? null, exp)) {
      throw refusal(409, { error: 'This setting was changed by someone else since it was read' });
    }
  };
  const afterConfigWrite = (table, row) => {
    if (table === 'vocabs') {
      touchVocab(row);
      touchVocabDocs(row.id);
    }
  };

  // Layers
  route('POST', '/text-layers', 'textLayers.create', [], ({ body }) => {
    only('textLayers.create', body, ['id', 'project-id', 'name']);
    return newLayer('textLayers', 'projects', uuid('project-id', body['project-id']), body, {
      tokenLayers: [],
    });
  });
  route('POST', '/token-layers', 'tokenLayers.create', [], ({ body }) => {
    only('tokenLayers.create', body, [
      'id',
      'text-layer-id',
      'name',
      'overlap-mode',
      'parent-token-layer-id',
    ]);
    const mode = body['overlap-mode'] ?? 'any';
    if (!['any', 'non-overlapping', 'partitioning'].includes(mode)) {
      throw bad(`Unknown overlap mode ${mode}`);
    }
    const parentId = body['parent-token-layer-id'] ?? null;
    const textLayer = uuid('text-layer-id', body['text-layer-id']);
    if (parentId) {
      const parent = need('tokenLayers', parentId, 'Token layer', 400);
      if (parent.textLayer !== textLayer) {
        throw bad('The parent token layer must be in the same text layer');
      }
      if (parent.overlapMode === 'any') {
        throw bad('A parent token layer must be non-overlapping or partitioning');
      }
      if (mode === 'partitioning') throw bad('A nested token layer cannot be partitioning');
    }
    return newLayer('tokenLayers', 'textLayers', textLayer, body, {
      textLayer,
      overlapMode: mode,
      parent: parentId,
      spanLayers: [],
    });
  });
  route('POST', '/span-layers', 'spanLayers.create', [], ({ body }) => {
    only('spanLayers.create', body, ['id', 'token-layer-id', 'name']);
    const tokenLayer = uuid('token-layer-id', body['token-layer-id']);
    return newLayer('spanLayers', 'tokenLayers', tokenLayer, body, {
      tokenLayer,
      relationLayers: [],
    });
  });
  route('POST', '/relation-layers', 'relationLayers.create', [], ({ body }) => {
    only('relationLayers.create', body, ['id', 'span-layer-id', 'name']);
    const spanLayer = uuid('span-layer-id', body['span-layer-id']);
    return newLayer('relationLayers', 'spanLayers', spanLayer, body, { spanLayer });
  });
  for (const [seg, table] of Object.entries(LAYER_TABLE)) {
    if (!['textLayers', 'tokenLayers', 'spanLayers', 'relationLayers'].includes(table)) continue;
    route('GET', `/${seg}/${ID}`, `${table}.get`, [], ({ m }) => {
      const row = need(table, m[1], NOUN[table]);
      const base = { id: row.id, name: row.name };
      if (table === 'tokenLayers') {
        return {
          ...base,
          textLayer: row.textLayer,
          project: row.project,
          overlapMode: row.overlapMode,
          parentTokenLayer: row.parent,
          config: servedConfig(row.config),
          constraints: clone(row.constraints),
        };
      }
      if (table === 'spanLayers') {
        return {
          ...base,
          tokenLayer: row.tokenLayer,
          project: row.project,
          config: servedConfig(row.config),
          constraints: clone(row.constraints),
        };
      }
      if (table === 'relationLayers') {
        return {
          ...base,
          spanLayer: row.spanLayer,
          project: row.project,
          config: servedConfig(row.config),
          constraints: clone(row.constraints),
        };
      }
      throw gap(`GET of a ${NOUN[table]} is not modelled`);
    });
    route('PATCH', `/${seg}/${ID}`, `${table}.update`, [], ({ m, body }) => {
      only(`${table}.update`, body, ['name']);
      const row = need(table, m[1], NOUN[table]);
      assertName(body.name);
      S.set(row, 'name', body.name);
      return { id: row.id, name: row.name };
    });
    route('POST', `/${seg}/${ID}/shift`, `${table}.shift`, [], ({ m, body }) => {
      only(`${table}.shift`, body, ['direction']);
      const row = need(table, m[1], NOUN[table]);
      const list = siblingsOf(table, row);
      const i = list.indexOf(row.id);
      const j = body.direction === 'up' ? i - 1 : body.direction === 'down' ? i + 1 : NaN;
      if (Number.isNaN(j)) throw bad('direction must be up or down');
      if (j >= 0 && j < list.length) {
        const other = list[j];
        S.setAt(list, j, row.id);
        S.setAt(list, i, other);
      }
      return '';
    });
  }

  // Layer rules
  for (const [seg, table] of Object.entries(LAYER_TABLE)) {
    const kind = KIND_OF[table];
    if (!kind) continue;
    route(
      'PUT',
      `/${seg}/${ID}/constraints/([a-zA-Z0-9]+)`,
      `${table}.setConstraints`,
      [],
      ({ m, body }) => {
        only(`${table}.setConstraints`, body, ['constraints', 'expected']);
        const layer = need(table, m[1], NOUN[table]);
        const ns = m[2];
        if (!/^[a-z][a-zA-Z0-9]*$/.test(ns) || ['check', 'repair'].includes(ns)) {
          throw bad(
            `Namespace "${ns}" must start with a lowercase letter and hold only letters and digits`,
          );
        }
        const cs = validateList(kind, layer, body.constraints);
        if ('expected' in body) {
          const stored = layer.constraints[ns];
          if (
            JSON.stringify(canonical(body.expected?.length ? body.expected : null)) !==
            JSON.stringify(canonical(stored?.length ? stored : null))
          ) {
            throw refusal(409, {
              error: "This namespace's constraints on the layer changed since they were read.",
              'constraints-changed': true,
            });
          }
        }
        const vs = cs.flatMap((c) => checkRule(S, { ...c, ns, layer }, null));
        if (vs.length) throw constraintRefusal(S, vs);
        const next = clone(layer.constraints);
        if (cs.length) next[ns] = cs;
        else delete next[ns];
        S.set(layer, 'constraints', next);
        return { constraints: clone(next) };
      },
    );
    route(
      'POST',
      `/${seg}/${ID}/constraints/check`,
      `${table}.checkConstraints`,
      [],
      ({ m, body }) => {
        only(`${table}.checkConstraints`, body, ['constraints', 'limit']);
        const layer = need(table, m[1], NOUN[table]);
        const cs = validateList(kind, layer, body.constraints);
        const vs = cs.flatMap((c) => checkRule(S, { ...c, ns: null, layer }, null));
        if (!vs.length) return { violations: [], violationCount: 0 };
        const { violations, 'violation-count': n } = violationBody(S, vs, body.limit ?? 100);
        return transformResponse({ violations, 'violation-count': n });
      },
    );
    route(
      'POST',
      `/${seg}/${ID}/constraints/repair`,
      `${table}.repairConstraints`,
      [],
      ({ m, body }) => {
        only(`${table}.repairConstraints`, body, ['constraints']);
        const layer = need(table, m[1], NOUN[table]);
        const cs = validateList(kind, layer, body.constraints);
        const fixable = cs.filter((c) =>
          ['coextensive', 'single-span', 'single-link', 'same-ancestor'].includes(c.type),
        );
        const broken = fixable.flatMap((c) => checkRule(S, { ...c, ns: null, layer }, null));
        if (broken.length) {
          throw gap(
            `repairing ${broken.length} violations of ${[...new Set(broken.map((v) => v.type))]} is not modelled`,
          );
        }
        const rest = cs
          .filter((c) => !fixable.includes(c))
          .flatMap((c) => checkRule(S, { ...c, ns: null, layer }, null));
        return {
          repaired: [],
          locked: [],
          violations: transformResponse(rest.slice(0, 100).map(wire)),
          violationCount: rest.length,
        };
      },
    );
    if (kind !== 'token') {
      route(
        'POST',
        `/${seg}/${ID}/constraints/refused-values`,
        `${table}.refusedValues`,
        [],
        ({ m, body }) => {
          only(`${table}.refusedValues`, body, ['values', 'delimiters', 'parts', 'limit']);
          const layer = need(table, m[1], NOUN[table]);
          const { limit, ...rule } = body;
          const [c] = validateList(kind, layer, [{ ...rule, type: 'value-set' }]);
          const vs = checkRule(S, { ...c, ns: null, layer }, null);
          const byValue = new Map();
          for (const v of vs) {
            const k = JSON.stringify(v.value);
            if (!byValue.has(k)) byValue.set(k, { value: v.value, parts: v.parts, count: 0 });
            byValue.get(k).count += 1;
          }
          const values = [...byValue.values()].sort(
            (a, b) => b.count - a.count || byString(String(a.value), String(b.value)),
          );
          return {
            count: vs.length,
            valueCount: values.length,
            values: values.slice(0, limit ?? 20),
          };
        },
      );
    }
  }

  // Vocabularies
  route('POST', '/vocab-layers', 'vocabLayers.create', [], ({ body }) => {
    only('vocabLayers.create', body, ['id', 'name', 'project-id']);
    const p = need('projects', uuid('project-id', body['project-id']), 'Project', 400);
    assertName(body.name);
    const id = mint(body.id);
    const now = S.now();
    S.put('vocabs', {
      id,
      name: body.name,
      project: p.id,
      config: {},
      items: [],
      timeCreated: now,
      timeModified: now,
    });
    S.push(p.grants, id);
    return { id };
  });
  route('GET', `/vocab-layers/${ID}`, 'vocabLayers.get', ['include-items'], ({ m, query }) => {
    if (
      query['include-items'] !== undefined &&
      !['true', 'false'].includes(query['include-items'])
    ) {
      throw bad('include-items should be a boolean');
    }
    return vocabView(need('vocabs', m[1], 'Vocab layer'), query['include-items'] === 'true');
  });
  route('GET', '/vocab-layers', 'vocabLayers.list', ['limit', 'cursor'], ({ query }) =>
    page(
      [...S.vocabs.values()].sort((a, b) => byString(a.id, b.id)).map((v) => vocabView(v, false)),
      query,
    ),
  );
  route('POST', '/vocab-items/bulk', 'vocabItems.bulkCreate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) {
      throw bad('Bulk create requires at least one vocab item');
    }
    const parsed = specs.map((s, i) => {
      only(`vocabItems.bulkCreate[${i}]`, s, ['id', 'vocab-layer-id', 'form', 'metadata']);
      const v = need('vocabs', uuid('vocab-layer-id', s['vocab-layer-id']), 'Vocab layer', 400);
      if (typeof s.form !== 'string') throw bad('form must be a string');
      assertStorable('Form', s.form);
      return { v, form: s.form, metadata: metadataIn('vocab item', s.metadata) };
    });
    const ids = mintAll(specs.map((s) => s.id));
    parsed.forEach(({ v, form, metadata }, i) => {
      S.put('items', { id: ids[i], vocab: v.id, form, metadata: nonEmpty(metadata) });
      S.push(v.items, ids[i]);
    });
    for (const v of new Set(parsed.map((p) => p.v))) touchVocab(v);
    return { ids };
  });
  route('PATCH', '/vocab-items/bulk', 'vocabItems.bulkUpdate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) {
      throw bad('Bulk update requires at least one vocab item');
    }
    const seen = new Set();
    for (const s of specs) {
      only('vocabItems.bulkUpdate', s, ['id', 'form', 'metadata']);
      if (seen.has(s.id)) throw bad('A vocab item may appear only once in a bulk update');
      seen.add(s.id);
    }
    const missing = specs.filter((s) => !S.items.has(s.id)).map((s) => s.id);
    if (missing.length)
      throw refusal(404, { error: `Vocab items not found: ${missing.join(', ')}` });
    for (const s of specs) {
      const it = S.items.get(s.id);
      // A form sent as it is stored restates nothing: no document's version
      // moves (core skips a write that changes no column).
      const newForm = s.form !== undefined && s.form !== it.form;
      if (s.form !== undefined) {
        if (typeof s.form !== 'string') throw bad('form must be a string');
        assertStorable('Form', s.form);
        if (newForm) S.set(it, 'form', s.form);
      }
      if (s.metadata !== undefined)
        S.set(it, 'metadata', nonEmpty(patched(it.metadata, metadataOps(s.metadata))));
      const v = S.vocabs.get(it.vocab);
      touchVocab(v);
      if (newForm) touchVocabDocs(v.id);
    }
    return { count: specs.length };
  });

  // Documents
  route('POST', '/documents', 'documents.create', [], ({ body }) => {
    only('documents.create', body, ['id', 'project-id', 'name', 'metadata', 'free-name']);
    const p = need('projects', uuid('project-id', body['project-id']), 'Project', 400);
    assertName(body.name);
    const docs = [...S.documents.values()].filter((d) => d.project === p.id);
    const taken = new Map(docs.map((d) => [foldName(d.name), d.name]));
    let name = body.name;
    if (taken.has(foldName(name))) {
      if (!body['free-name']) {
        const stored = taken.get(foldName(name));
        throw refusal(422, {
          error: `A document named “${stored}” already exists in this project.`,
          'name-taken': stored,
        });
      }
      for (let i = 2; taken.has(foldName(name)); i++) name = `${body.name} (${i})`;
    }
    const id = mint(body.id);
    const now = S.now();
    S.put('documents', {
      id,
      project: p.id,
      name,
      metadata: nonEmpty(metadataIn('document', body.metadata)),
      version: 1,
      timeCreated: now,
      timeModified: now,
      media: null,
    });
    S.index(id);
    req.docs.add(id);
    return { id, name };
  });
  route('GET', `/documents/${ID}`, 'documents.get', ['include-body', 'layers'], ({ m, query }) => {
    const named = query.layers !== undefined ? query.layers.split(',').filter(Boolean) : null;
    if (named) {
      const invalid = named.find((id) => !UUID.test(id));
      if (invalid) {
        throw bad(
          `Invalid layer id "${invalid}". ?layers= is a comma-separated list of layer UUIDs.`,
        );
      }
      if (query['include-body'] !== 'true') {
        throw bad(
          '?layers= selects which layers a body read returns, so it requires include-body=true.',
        );
      }
    }
    const d = need('documents', m[1], 'Document');
    if (query['include-body'] !== 'true') return documentHead(d);
    const deep = deepDocument(d);
    return named ? pruneToLayers(deep, named) : deep;
  });
  route('DELETE', `/documents/${ID}`, 'documents.delete', [], ({ m }) => {
    const d = need('documents', m[1], 'Document');
    const ix = S.index(d.id);
    for (const id of ix.links) S.remove('links', id);
    for (const ids of ix.relations.values()) for (const id of ids) S.remove('relations', id);
    for (const ids of ix.spans.values()) for (const id of ids) S.remove('spans', id);
    for (const ids of ix.tokens.values()) for (const id of ids) S.remove('tokens', id);
    for (const id of ix.texts.values()) S.remove('texts', id);
    S.mapDelete(S.docIndex, d.id);
    for (const docs of S.vocabDocs.values()) S.pull(docs, d.id);
    S.remove('documents', d.id);
    return '';
  });
  route('PATCH', `/documents/${ID}/metadata`, 'documents.patchMetadata', [], ({ m, rawBody }) => {
    const d = need('documents', m[1], 'Document');
    S.set(d, 'metadata', nonEmpty(patched(d.metadata, metadataOps(rawBody))));
    touchDoc(d.id);
    return documentHead(d);
  });
  route('PUT', `/documents/${ID}/metadata`, 'documents.setMetadata', [], ({ m, rawBody }) => {
    const d = need('documents', m[1], 'Document');
    S.set(d, 'metadata', nonEmpty(metadataIn('document', rawBody)));
    touchDoc(d.id);
    return documentHead(d);
  });
  route('PUT', `/documents/${ID}/media`, 'documents.uploadMedia', [], ({ m, formData, head }) => {
    const d = need('documents', m[1], 'Document');
    const file = formData?.get?.('file');
    if (!file || typeof file.arrayBuffer !== 'function') throw bad('No file in the upload');
    if (d.media) throw conflict('Media file already exists. Delete existing file first.');
    if (!file.size) throw refusal(415, { error: 'The file is empty.' });
    if (file.size > LIMITS.mediaFileBytes) throw refusal(413, { error: 'File too large' });
    const type = mediaTypeOf(head, file.name, gap);
    S.set(d, 'media', { file, type, version: uuidv7().slice(-12) });
    touchDoc(d.id);
    return { success: true };
  });
  route('GET', `/documents/${ID}/media`, 'documents.getMedia', [], ({ m }) => {
    const d = need('documents', m[1], 'Document');
    if (!d.media) throw notFound('No media file for this document');
    return new Blob([d.media.file], { type: d.media.type });
  });

  // Texts
  route(
    'POST',
    '/texts',
    'texts.create',
    [],
    ({ body }) => {
      only('texts.create', body, [
        'id',
        'text-layer-id',
        'document-id',
        'body',
        'token-edges',
        'metadata',
      ]);
      if (typeof body.body !== 'string') throw bad('Text body must be a string.');
      const d = need('documents', uuid('document-id', body['document-id']), 'Document', 400);
      const xl = need(
        'textLayers',
        uuid('text-layer-id', body['text-layer-id']),
        'Text layer',
        400,
      );
      if (xl.project !== d.project) throw bad('The text layer is not in the document’s project');
      const ix = S.index(d.id);
      if (ix.texts.has(xl.id)) throw conflict('A text already exists for this document and layer');
      const edges = body['token-edges'];
      if (edges !== undefined && !(Array.isArray(edges) && edges.every(Number.isInteger))) {
        throw bad('token-edges must be a list of integers');
      }
      assertStorable('Text body', body.body);
      const stored = composeBody(body.body, edges).text;
      const id = mint(body.id);
      S.put('texts', {
        id,
        layer: xl.id,
        document: d.id,
        body: stored,
        length: cpLength(stored),
        metadata: nonEmpty(metadataIn('text', body.metadata)),
      });
      S.mapSet(ix.texts, xl.id, id);
      touchDoc(d.id);
      return { id };
    },
    ['body'],
  );
  route('PATCH', `/texts/${ID}/metadata`, 'texts.patchMetadata', [], ({ m, rawBody }) => {
    const x = need('texts', m[1], 'Text');
    S.set(x, 'metadata', nonEmpty(patched(x.metadata, metadataOps(rawBody))));
    touchDoc(x.document);
    return withMetadata({ id: x.id }, x.metadata);
  });

  // Tokens
  route('POST', '/tokens/bulk', 'tokens.bulkCreate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) throw bad('Token list is empty');
    for (const [i, s] of specs.entries()) {
      only(`tokens.bulkCreate[${i}]`, s, [
        'id',
        'token-layer-id',
        'text',
        'begin',
        'end',
        'precedence',
        'metadata',
      ]);
    }
    const layerId = specs[0]['token-layer-id'];
    const textId = specs[0].text;
    if (specs.some((s) => s.text !== textId)) throw bad('Tokens must all belong to the same text');
    if (specs.some((s) => s['token-layer-id'] !== layerId)) {
      throw bad('Tokens must all belong to the same layer');
    }
    const layer = need('tokenLayers', layerId, 'Token layer', 400);
    const text = need('texts', textId, 'Text', 400);
    if (layer.textLayer !== text.layer) {
      throw bad(`Text layer ${text.layer} is not linked to token layer ${layer.id}.`);
    }
    const ix = S.index(text.document);
    const existing = (ix.tokens.get(layer.id) || []).map((id) => S.tokens.get(id));
    const records = specs.map((s) => ({
      begin: s.begin,
      end: s.end,
      precedence: s.precedence ?? null,
    }));
    checkBulkTokens(layer, records, existing, text.length);
    if (layer.parent) {
      checkNesting(
        records,
        (ix.tokens.get(layer.parent) || []).map((id) => S.tokens.get(id)),
      );
    }
    const ids = mintAll(specs.map((s) => s.id));
    const list = S.listOf(ix.tokens, layer.id);
    specs.forEach((s, i) => {
      S.put('tokens', {
        id: ids[i],
        layer: layer.id,
        text: text.id,
        document: text.document,
        begin: s.begin,
        end: s.end,
        precedence: s.precedence ?? null,
        metadata: nonEmpty(metadataIn('token', s.metadata)),
      });
      S.push(list, ids[i]);
    });
    note(layer, text.document);
    touchDoc(text.document);
    return { ids };
  });
  route('PATCH', '/tokens/bulk', 'tokens.bulkUpdate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) throw bad('Token list is empty');
    const docs = new Set();
    for (const s of specs) {
      only('tokens.bulkUpdate', s, ['id', 'metadata']);
      const t = need('tokens', s.id, 'Token');
      S.set(t, 'metadata', nonEmpty(patched(t.metadata, metadataOps(s.metadata))));
      docs.add(t.document);
    }
    // Core takes a metadata update over tokens of several documents.
    for (const d of docs) touchDoc(d);
    return { count: specs.length };
  });

  // Spans
  route('POST', '/spans/bulk', 'spans.bulkCreate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) throw bad('Span list is empty');
    for (const [i, s] of specs.entries()) {
      only(`spans.bulkCreate[${i}]`, s, ['id', 'span-layer-id', 'tokens', 'value', 'metadata']);
    }
    const layerId = specs[0]['span-layer-id'];
    if (specs.some((s) => s['span-layer-id'] !== layerId)) {
      throw bad('Spans must all belong to the same layer');
    }
    const layer = need('spanLayers', layerId, 'Span layer', 400);
    let docId = null;
    for (const s of specs) {
      if (!Array.isArray(s.tokens) || !s.tokens.length)
        throw bad('Token list is empty or malformed');
      if (new Set(s.tokens).size !== s.tokens.length)
        throw bad('Token list contains duplicate IDs.');
      for (const tid of s.tokens) {
        const t = S.tokens.get(tid);
        if (!t) throw bad('Not all token IDs are valid.');
        if (t.layer !== layer.tokenLayer) {
          throw bad(`Token layer ${t.layer} is not linked to span layer ${layer.id}`);
        }
        if (docId && t.document !== docId) throw bad('Not all spans belong to the same document');
        docId = t.document;
      }
      atomic('Span', s.value);
    }
    const ids = mintAll(specs.map((s) => s.id));
    const ix = S.index(docId);
    const list = S.listOf(ix.spans, layer.id);
    specs.forEach((s, i) => {
      S.put('spans', {
        id: ids[i],
        layer: layer.id,
        document: docId,
        tokens: [...s.tokens],
        value: s.value ?? null,
        metadata: nonEmpty(metadataIn('span', s.metadata)),
        byImport: isImport(),
      });
      S.push(list, ids[i]);
    });
    note(layer, docId);
    touchDoc(docId);
    return { ids };
  });
  route('PATCH', '/spans/bulk', 'spans.bulkUpdate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) throw bad('Span list is empty');
    for (const s of specs) {
      only('spans.bulkUpdate', s, ['id', 'value', 'metadata']);
      const sp = need('spans', s.id, 'Span');
      // A value written as it already is keeps whoever set it first in the
      // run that left it so (core's `import-set-ids`): only a new value
      // changes whether an import set it.
      if (s.value !== undefined && atomic('Span', s.value) !== sp.value) {
        S.set(sp, 'value', s.value);
        S.set(sp, 'byImport', isImport());
      }
      if (s.metadata !== undefined) {
        S.set(sp, 'metadata', nonEmpty(patched(sp.metadata, metadataOps(s.metadata))));
      }
      note(S.spanLayers.get(sp.layer), sp.document);
      touchDoc(sp.document);
    }
    return { count: specs.length };
  });

  // Relations
  route('POST', '/relations/bulk', 'relations.bulkCreate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) throw bad('Relation list is empty');
    for (const [i, s] of specs.entries()) {
      only(`relations.bulkCreate[${i}]`, s, [
        'id',
        'relation-layer-id',
        'source',
        'target',
        'value',
        'metadata',
      ]);
    }
    const layerId = specs[0]['relation-layer-id'];
    if (specs.some((s) => s['relation-layer-id'] !== layerId)) {
      throw bad('Relations must all belong to the same layer');
    }
    const layer = need('relationLayers', layerId, 'Relation layer', 400);
    const rows = specs.map((s) => {
      const src = S.spans.get(s.source);
      const tgt = S.spans.get(s.target);
      if (!src) throw bad(`Source span ${s.source} does not exist`);
      if (!tgt) throw bad(`Target span ${s.target} does not exist`);
      if (src.layer !== tgt.layer) {
        throw bad('Source and target relations must be contained in a single span layer.');
      }
      if (src.document !== tgt.document) {
        throw bad('Source and target relations must be in a single document.');
      }
      if (src.layer !== layer.spanLayer) {
        throw bad(`Relation layer ${layer.id} is not linked to span layer ${src.layer}`);
      }
      return { s, doc: src.document };
    });
    const docs = new Set(rows.map((r) => r.doc));
    if (docs.size > 1) throw bad('Not all relations belong to the same document');
    const ids = mintAll(specs.map((s) => s.id));
    const [docId] = docs;
    const list = S.listOf(S.index(docId).relations, layer.id);
    rows.forEach(({ s }, i) => {
      S.put('relations', {
        id: ids[i],
        layer: layer.id,
        document: docId,
        source: s.source,
        target: s.target,
        value: atomic('Relation', s.value ?? null),
        metadata: nonEmpty(metadataIn('relation', s.metadata)),
        byImport: isImport(),
      });
      S.push(list, ids[i]);
    });
    note(layer, docId);
    touchDoc(docId);
    return { ids };
  });

  // Vocabulary links
  route('POST', '/vocab-links/bulk', 'vocabLinks.bulkCreate', [], ({ rawBody }) => {
    const specs = rawBody;
    if (!Array.isArray(specs) || !specs.length) {
      throw bad('Bulk create requires at least one vocab link');
    }
    const rows = specs.map((s, i) => {
      only(`vocabLinks.bulkCreate[${i}]`, s, ['id', 'vocab-item', 'tokens', 'metadata']);
      const item = need('items', s['vocab-item'], 'Vocab item', 400);
      if (!Array.isArray(s.tokens) || !s.tokens.length) {
        throw bad('Vocab link must reference at least one token');
      }
      if (new Set(s.tokens).size !== s.tokens.length)
        throw bad('Token list contains duplicate IDs.');
      const toks = s.tokens.map((id) => {
        const t = S.tokens.get(id);
        if (!t) throw bad(`Token ${id} does not exist`);
        return t;
      });
      if (new Set(toks.map((t) => t.text)).size > 1) {
        throw bad('Tokens inside vocab link must all belong to the same text');
      }
      if (new Set(toks.map((t) => t.layer)).size > 1) {
        throw bad('Tokens inside vocab link must all belong to the same token layer');
      }
      const doc = S.documents.get(toks[0].document);
      if (!S.projects.get(doc.project).grants.includes(item.vocab)) {
        throw bad('Cannot create vocab link: project is not linked to the vocab layer');
      }
      return { s, item, doc: doc.id, layer: S.tokenLayers.get(toks[0].layer) };
    });
    if (new Set(rows.map((r) => r.doc)).size > 1) {
      throw bad('Not all vocab links belong to the same document');
    }
    const ids = mintAll(specs.map((s) => s.id));
    rows.forEach(({ s, item, doc, layer }, i) => {
      S.put('links', {
        id: ids[i],
        item: item.id,
        document: doc,
        tokens: [...s.tokens],
        metadata: nonEmpty(metadataIn('vocab link', s.metadata)),
      });
      S.push(S.index(doc).links, ids[i]);
      const docs = S.listOf(S.vocabDocs, item.vocab);
      if (!docs.includes(doc)) S.push(docs, doc);
      note(layer, doc);
      touchDoc(doc);
    });
    return { ids };
  });
  route(
    'PATCH',
    `/vocab-links/${ID}/metadata`,
    'vocabLinks.patchMetadata',
    [],
    ({ m, rawBody }) => {
      const l = need('links', m[1], 'Vocab link');
      S.set(l, 'metadata', nonEmpty(patched(l.metadata, metadataOps(rawBody))));
      touchDoc(l.document);
      return withMetadata({ id: l.id }, l.metadata);
    },
  );

  // Comments and guidelines
  const commentView = (c) => ({ ...c });
  const ANCHORS = {
    document: 'documents',
    text: 'texts',
    token: 'tokens',
    span: 'spans',
    relation: 'relations',
    'vocab-item': 'items',
  };
  route('POST', '/comments', 'comments.create', [], ({ body }) => {
    only('comments.create', body, ['id', 'entity-type', 'entity-id', 'body', 'anchor-label']);
    const table = ANCHORS[body['entity-type']];
    if (!table) throw bad(`Entity type '${body['entity-type']}' cannot carry comments.`);
    const target = need(table, body['entity-id'], body['entity-type'], 404);
    if (typeof body.body !== 'string') throw bad('Comment body must be a string');
    if (!body.body.trim()) throw bad('Comment body cannot be blank');
    if (body.body.length > LIMITS.commentBodyLength) {
      throw bad(`Comment body exceeds ${LIMITS.commentBodyLength} characters`);
    }
    assertStorable('Comment body', body.body);
    const label = body['anchor-label'];
    if (label !== undefined && label !== null) {
      if (typeof label !== 'string') throw bad('Comment anchor label must be a string');
      if ([...label].length > 200) throw bad('Comment anchor label exceeds 200 characters');
    }
    const id = mint(body.id);
    const now = S.now();
    const documentId = table === 'documents' ? target.id : (target.document ?? null);
    const row = {
      entityType: body['entity-type'],
      vocabLayerId: table === 'items' ? target.vocab : null,
      anchorLabel: body['anchor-label'] ?? null,
      entityId: target.id,
      edited: false,
      documentId,
      id,
      authorId: STAND_IN_USER,
      projectId: documentId ? S.documents.get(documentId).project : null,
      createdAt: now,
      body: body.body,
      updatedAt: now,
    };
    S.put('comments', row);
    return commentView(row);
  });
  route(
    'GET',
    `/projects/${ID}/comments`,
    'comments.list',
    ['limit', 'cursor', 'document-id', 'entity-type', 'entity-id'],
    ({ m, query }) => {
      need('projects', m[1], 'Project');
      const rows = [...S.comments.values()]
        .filter(
          (c) =>
            c.projectId === m[1] &&
            (query['document-id'] === undefined || c.documentId === query['document-id']) &&
            (query['entity-type'] === undefined || c.entityType === query['entity-type']) &&
            (query['entity-id'] === undefined || c.entityId === query['entity-id']),
        )
        .sort((a, b) => byString(a.createdAt, b.createdAt) || byString(a.id, b.id))
        .map(commentView);
      return page(rows, query);
    },
  );
  route(
    'GET',
    `/vocab-layers/${ID}/comments`,
    'comments.listInVocab',
    ['limit', 'cursor', 'entity-id'],
    ({ m, query }) => {
      need('vocabs', m[1], 'Vocab layer');
      const rows = [...S.comments.values()]
        .filter(
          (c) =>
            c.vocabLayerId === m[1] &&
            (query['entity-id'] === undefined || c.entityId === query['entity-id']),
        )
        .sort((a, b) => byString(a.createdAt, b.createdAt) || byString(a.id, b.id))
        .map(commentView);
      return page(rows, query);
    },
  );
  route('POST', `/projects/${ID}/guidelines`, 'guidelines.create', [], ({ m, body }) => {
    only('guidelines.create', body, ['id', 'title', 'body', 'pinned']);
    need('projects', m[1], 'Project');
    if (typeof body.title !== 'string' || !body.title.trim())
      throw bad('Guideline title cannot be blank');
    if (body.title.length > LIMITS.guidelineTitleLength) {
      throw bad(`Guideline title exceeds ${LIMITS.guidelineTitleLength} characters`);
    }
    if (body.body !== undefined && typeof body.body !== 'string') {
      throw bad('Guideline body must be a string');
    }
    if (typeof body.body === 'string' && body.body.length > LIMITS.guidelineBodyLength) {
      throw bad(`Guideline body exceeds ${LIMITS.guidelineBodyLength} characters`);
    }
    assertStorable('Guideline title', body.title);
    assertStorable('Guideline body', body.body);
    const id = mint(body.id);
    const now = S.now();
    const row = {
      id,
      project: m[1],
      title: body.title,
      pinned: !!body.pinned,
      createdAt: now,
      updatedAt: now,
      body: body.body ?? '',
    };
    S.put('guidelines', row);
    return { id };
  });
  route(
    'GET',
    `/projects/${ID}/guidelines`,
    'guidelines.list',
    ['limit', 'cursor', 'include-bodies'],
    ({ m, query }) => {
      need('projects', m[1], 'Project');
      const bodies = query['include-bodies'] === 'true';
      const rows = [...S.guidelines.values()]
        .filter((g) => g.project === m[1])
        .sort((a, b) => byString(a.title, b.title) || byString(a.id, b.id))
        .map(({ body, ...g }) => (bodies ? { ...g, body } : { ...g, bodyChars: cpLength(body) }));
      return page(rows, query);
    },
  );

  // An import, written through the small routes as core's route writes it
  // (imports.js), each part an operation of its own in this transaction.
  route('POST', '/imports', 'imports.ingest', [], ({ body }) => {
    const made = new Map();
    for (const tl of body.project?.['text-layers'] || []) {
      for (const kl of tl['token-layers'] || []) {
        if (kl.name !== undefined) made.set(kl.id, kl['overlap-mode'] === 'partitioning');
      }
    }
    const partitioning = (id) =>
      made.has(id) ? made.get(id) : S.tokenLayers.get(id)?.overlapMode === 'partitioning';
    const names = new Map();
    for (const o of compileImport(body, partitioning)) {
      const [path, qs] = o.path.split('?');
      const query = Object.fromEntries(new URLSearchParams(qs || ''));
      req.docs = new Set();
      const out = dispatch({ method: o.method, path, query, body: o.body });
      if (o.method === 'POST' && path === '/api/v1/documents') names.set(out.id, out.name);
    }
    return {
      'project-id': body.project.id,
      documents: (body.documents || []).map((d) => ({ id: d.id, name: names.get(d.id) })),
    };
  });

  // The server and the operation group
  route('GET', '/info', 'server.info', [], () => ({ limits: { ...LIMITS } }));
  route('PATCH', `/operation-groups/${ID}`, 'operationGroups.update', [], ({ m, body }) => {
    only('operationGroups.update', body, ['message']);
    const g = S.groups.get(m[1]);
    if (!g) throw notFound('Operation group not found');
    S.set(g, 'message', body.message);
    return { id: g.id, message: g.message };
  });
  route('GET', `/users/${ID.replace('[0-9a-f-]{36}', '[^/]+')}`, 'users.get', [], ({ m }) => {
    const id = decodeURIComponent(m[1]);
    if (id !== STAND_IN_USER) throw notFound(`User ${id} does not exist`);
    // Core's default display name is the address's local part.
    return {
      id,
      displayName: id.split('@')[0],
      isAdmin: true,
      deactivatedAt: null,
      avatarHash: null,
    };
  });

  // ---- the end of a transaction --------------------------------------------

  // The declared rules of each layer the transaction wrote rows of, checked
  // in the documents it wrote them in. Data is clean before every
  // transaction, so any violation found is one it made: refused.
  const finish = () => {
    const vs = [];
    for (const { layer, docs } of req.noted.values()) {
      for (const [ns, list] of Object.entries(layer.constraints || {})) {
        for (const c of list) vs.push(...checkRule(S, { ...c, ns, layer }, [...docs]));
      }
      // A link's rule is on the token layer, and a span's tokens' layer may
      // declare a rule a span write cannot break: only the noted layer's own.
    }
    if (vs.length) throw constraintRefusal(S, vs);
  };

  // ---- dispatch -------------------------------------------------------------

  const dispatch = (request, head) => {
    const { kind, method, path, query, body } = request;
    const r = R.find((x) => x.method === method && x.re.test(path));
    if (!r) throw gap(`no route for ${method} ${path}${kind ? ` (${kind})` : ''}`);
    const extra = Object.keys(query).filter(
      (k) => !r.params.includes(k) && !(method !== 'GET' && WRITE_PARAMS.includes(k)),
    );
    if (extra.length) throw gap(`${r.kind}: query parameters not modelled: ${extra.join(', ')}`);
    kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    const formData = typeof FormData !== 'undefined' && body instanceof FormData ? body : null;
    // Every string of a body is stored composed, but a text's own body,
    // which `texts.create` composes with its token edges.
    const rawBody = formData || body === undefined ? body : composeData(body, r.raw);
    return r.handler({
      m: path.match(r.re),
      query,
      body: rawBody,
      rawBody,
      formData,
      method,
      head,
    });
  };

  // Strict mode's claim: a write naming a document version that is not the
  // document's current one is refused, once per document per transaction.
  const checkClaim = (query) => {
    const claimed = query['document-version'];
    const docId = query['document-version-of'];
    if (claimed === undefined || !docId || req.claimed.has(docId)) return;
    req.claimed.add(docId);
    const d = S.documents.get(docId);
    if (d && String(d.version) !== String(claimed)) {
      throw refusal(409, { error: 'Document version mismatch', 'document-version': d.version });
    }
  };

  const openRequest = (query) => ({
    groupKind: query['group-kind'] ?? null,
    groupId: query['group-id'] ?? null,
    docs: new Set(),
    noted: new Map(),
    claimed: new Set(),
  });

  // A write's group comes to exist with the first write in it that lands.
  const joinGroup = (query) => {
    const id = query['group-id'];
    if (!id || S.groups.has(id)) return;
    S.put('groups', {
      id,
      message: query['group-message'] ?? null,
      kind: query['group-kind'] ?? null,
    });
  };

  // Each request is answered whole in one synchronous step, so two requests
  // in flight at once never interleave inside a transaction. What has to be
  // awaited (the first bytes of an uploaded file) is read before it. A batch
  // is one transaction from its first operation to the check after its last
  // (`postBatch` below), and any other request waits for it.
  const answer = (request, head) => {
    if (request.batched) {
      if (!batch) throw gap('a batched operation outside a batch');
      // Each operation of a batch bumps the versions of the documents it
      // writes, as each is an operation of its own in core.
      req.groupKind = request.query['group-kind'] ?? null;
      req.docs = new Set();
      checkClaim(request.query);
      const out = dispatch(request, head);
      joinGroup(request.query);
      return out;
    }
    if (request.method === 'GET') {
      req = openRequest(request.query);
      return dispatch(request);
    }
    S.begin();
    req = openRequest(request.query);
    try {
      checkClaim(request.query);
      const out = dispatch(request, head);
      joinGroup(request.query);
      finish();
      S.commit();
      return out;
    } catch (e) {
      S.rollback();
      throw e;
    }
  };

  const client = fakeClient({
    answer: async (request) => {
      if (!request.batched) while (batch) await batch.done;
      const file =
        typeof FormData !== 'undefined' && request.body instanceof FormData
          ? request.body.get('file')
          : null;
      const head = file?.slice ? new Uint8Array(await file.slice(0, 64).arrayBuffer()) : null;
      if (!request.batched) while (batch) await batch.done;
      // A text's digest is computed on read, as core does.
      return withDigests(answer(request, head), digests);
    },
  });
  const postBatch = client._postBatch;
  client._postBatch = async (url, chunk) => {
    while (batch) await batch.done;
    let release;
    batch = { done: new Promise((r) => (release = r)) };
    S.begin();
    req = openRequest({});
    try {
      const out = await postBatch(url, chunk);
      finish();
      S.commit();
      return out;
    } catch (e) {
      if (S.open) S.rollback();
      throw e;
    } finally {
      batch = null;
      release();
    }
  };
  // The calls are kept by fakeClient for tests. A conversion does not read
  // them, and a large one would hold every request it made.
  client.calls.push = () => 0;
  client.requests.push = () => 0;

  return { client, store: S, gaps, kinds };
}

// The type a recording is stored and served under, read from its first bytes
// as core's content detection reads the common ones, and from the file name
// where core's detection cannot tell either (an MP3 that starts with padding,
// WebM, Matroska, Ogg Opus). Core uses Apache Tika, which knows far more
// formats: one the stand-in cannot tell is a gap, never a guess.
const ascii = (b, at, n) => String.fromCharCode(...b.slice(at, at + n));
const BY_EXTENSION = {
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};
export function mediaTypeOf(b, name, gap) {
  const ext = (name || '').split('.').pop().toLowerCase();
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') {
    if (ascii(b, 12, 4) === 'fmt ') {
      const tag = b[20] | (b[21] << 8);
      const coding = tag === 0xfffe && b.length >= 46 ? b[44] | (b[45] << 8) : tag;
      const bits = b[34] | (b[35] << 8);
      if (![1, 3, 6, 7].includes(coding) || (coding === 3 && bits === 64)) {
        throw refusal(415, {
          error:
            'WAV encoded this way cannot be played in a browser. Only PCM, 32-bit float, A-law and mu-law WAV are accepted.',
        });
      }
    }
    return 'audio/wav';
  }
  if (ascii(b, 0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    if (brand.startsWith('M4A')) return 'audio/mp4';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  const named = ['ogg', 'webm', 'mkv', 'mp3'].includes(ext) && BY_EXTENSION[ext];
  if ((ascii(b, 0, 4) === 'OggS' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf)) && named) {
    return named;
  }
  throw gap(`the media type of ${name} is not modelled`);
}

// The digest of each text a deep read serves, filled in after the read.
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function withDigests(out, digests) {
  if (!out || typeof out !== 'object' || !Array.isArray(out.textLayers)) return out;
  const texts = out.textLayers.map((xl) => xl.text).filter((t) => t && t.digest === null);
  if (!texts.length) return out;
  return Promise.all(
    texts.map(async (t) => {
      t.digest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t.body)));
      digests.set(t.id, t.digest);
    }),
  ).then(() => out);
}

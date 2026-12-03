import { isPendingId, settledId } from '../domain/pendingIds.js';

// Seeded random documents shaped as a deep read of the server gives them, and
// a strict comparison of two values, for the property tests of what a patch
// copies and keeps (domain/rawCopy.js and its users).

/** A seeded random source: `int(n)` in [0, n), `pick(list)`, `chance(p)`. */
export function seeded(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  };
}

/**
 * A document with a text layer, a few token layers (one nested), span layers
 * and relation layers, rows with values and sometimes metadata, as
 * `documents.get(id, true)` reads it. `size` is about how many tokens a
 * token layer holds.
 */
export function randomDocument(rng, { size = 30, prefix = 'd' } = {}) {
  let n = 0;
  const id = (kind) => `${prefix}-${kind}-${(n += 1)}`;
  const maybeMeta = () =>
    rng.chance(0.3)
      ? { metadata: { 'plaid/prov': rng.pick(['machine', 'human']), n: rng.int(9) } }
      : {};
  const tokenLayer = (depth) => {
    const tokens = [];
    let at = 0;
    for (let i = 0; i < size; i += 1) {
      const w = 1 + rng.int(5);
      tokens.push({
        id: id('t'),
        begin: at,
        end: at + w,
        ...(rng.chance(0.2) ? { precedence: 1 } : {}),
        ...maybeMeta(),
      });
      at += w + 1;
    }
    const spanLayers = [];
    for (let s = 0; s < 1 + rng.int(3); s += 1) {
      const spans = tokens
        .filter(() => rng.chance(0.8))
        .map((t) => ({
          id: id('s'),
          tokens: [t.id],
          value: rng.pick(['N', 'V', 'ADJ', null, 'x y']),
          ...maybeMeta(),
        }));
      const relations = [];
      for (let r = 0; r < spans.length / 2; r += 1) {
        relations.push({
          id: id('r'),
          source: rng.pick(spans).id,
          target: rng.pick(spans).id,
          value: rng.pick(['nsubj', 'obj', 'root']),
          ...maybeMeta(),
        });
      }
      spanLayers.push({
        id: id('sl'),
        name: `Span ${s}`,
        config: { app: { field: `f${s}`, list: [1, 2] } },
        constraints: { app: [{ type: 'single' }] },
        spans,
        relationLayers: rng.chance(0.7)
          ? [
              {
                id: id('rl'),
                name: 'Rel',
                config: { app: { g: true } },
                constraints: {},
                relations,
              },
            ]
          : [],
      });
    }
    return {
      constraints: {},
      // A vocabulary's links to these tokens, each naming its entry, as a
      // deep read nests them.
      vocabs: rng.chance(0.5)
        ? [
            {
              id: id('v'),
              name: 'Lexicon',
              vocabLinks: tokens
                .filter(() => rng.chance(0.3))
                .map((t) => ({
                  id: id('vl'),
                  tokens: [t.id],
                  vocabItem: { id: id('vi'), form: 'f' },
                })),
            },
          ]
        : [],
      config: { plaid: { role: `role-${depth}` } },
      tokens,
      name: `Tokens ${depth}`,
      overlapMode: 'none',
      spanLayers,
      id: id('tl'),
      parentTokenLayer: null,
      ...(depth === 0 && rng.chance(0.5) ? { tokenLayers: [tokenLayer(1)] } : {}),
    };
  };
  return {
    id: id('doc'),
    name: 'Doc',
    project: 'p',
    version: 3,
    timeCreated: '2026-01-01',
    timeModified: '2026-01-02',
    ...(rng.chance(0.5) ? { metadata: { title: 'x', nested: { a: [1, { b: 2 }] } } } : {}),
    textLayers: [
      {
        id: id('text-layer'),
        name: 'Text',
        config: { plaid: { role: 'baseline' } },
        text: { id: id('text'), document: 'doc', body: 'a body of text', digest: 'abc' },
        tokenLayers: [tokenLayer(0), tokenLayer(0)],
      },
    ],
  };
}

/**
 * Whether `a` and `b` read exactly the same: the same prototypes, the same own
 * keys in the same order (a key set to undefined counts), the same values by
 * `Object.is`, the same gaps in arrays, and no getter anywhere. Answers null
 * when they do, or the path where they first differ.
 */
export function differs(a, b, path = '') {
  if (Object.is(a, b)) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object')
    return path || '(root)';
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return `${path} (prototype)`;
  const ka = Reflect.ownKeys(a);
  const kb = Reflect.ownKeys(b);
  if (ka.length !== kb.length) return `${path} (keys ${ka.join(',')} / ${kb.join(',')})`;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return `${path} (key order)`;
    const da = Object.getOwnPropertyDescriptor(a, ka[i]);
    const db = Object.getOwnPropertyDescriptor(b, kb[i]);
    if (da.get || db.get || da.set || db.set) return `${path}.${String(ka[i])} (getter)`;
    if (da.enumerable !== db.enumerable) return `${path}.${String(ka[i])} (enumerable)`;
    const deeper = differs(da.value, db.value, `${path}.${String(ka[i])}`);
    if (deeper) return deeper;
  }
  return null;
}

const isEntity = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string';
const isEntityList = (v) => Array.isArray(v) && v.length > 0 && v.every(isEntity);

// Every entity id of `raw`, read as settled, as rebase.js walks a document.
const entityIds = (raw) => {
  const ids = new Set();
  const visit = (node) => {
    ids.add(settledId(node.id));
    for (const value of Object.values(node)) {
      if (isEntity(value)) visit(value);
      else if (isEntityList(value)) value.forEach(visit);
    }
  };
  if (isEntity(raw)) visit(raw);
  return ids;
};

/**
 * The pending ids an edit made, from every id of the document before it and
 * after it: what rebase.js `createdIdsOf` answered before it read only what
 * an edit changed, kept as the oracle of its tests.
 */
export function createdIdsByWalk(before, after) {
  const was = entityIds(before);
  const created = new Set();
  for (const id of entityIds(after)) if (isPendingId(id) && !was.has(id)) created.add(id);
  return created;
}

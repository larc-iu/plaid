import { describe, it, expect } from 'vitest';
import { cloneRaw, draftOf, keepUnchanged, peek } from './rawCopy.js';
import { DocumentModel } from './DocumentModel.js';
import { differs, randomDocument, seeded } from '../test/randomDocument.js';

// A patch is made on a copy of the document made as it is read (`draftOf`),
// and its result keeps every part that reads as before as the object it was
// (`keepUnchanged`). The property: after any patch, the result reads exactly
// as the whole clone (`cloneRaw`) changed by the same producer, the document
// it was made from is untouched, no getter is left in it, and every list of
// rows that reads as before is the same object as before.

const ROWS = ['tokens', 'spans', 'relations'];

// Every layer under `doc`, walking the lists under keys ending in `Layers`.
const layersOf = (doc) => {
  const out = [];
  const walk = (layers) => {
    if (!Array.isArray(layers)) return;
    for (const layer of layers) {
      if (!layer || typeof layer !== 'object' || Array.isArray(layer)) continue;
      out.push(layer);
      for (const key of Object.keys(layer)) if (key.endsWith('Layers')) walk(layer[key]);
    }
  };
  walk(doc?.textLayers);
  return out;
};

// A producer that makes the edits `rs` (random numbers in [0, 1)) pick.
// It reads `rs` from the start each time it runs, so the copy and the whole
// clone get the same edits.
const randomProducer = (rs, model, outside) => (next) => {
  let at = 0;
  const r = () => rs[at++ % rs.length];
  const int = (n) => Math.floor(r() * n);
  const edits = 1 + int(3);
  // Objects taken from the document are put in last, as a producer that
  // takes one does: it is the producer's to put in, never to change.
  const last = [];
  for (let e = 0; e < edits; e += 1) {
    const layers = layersOf(next);
    if (layers.length === 0) return;
    const layer = layers[int(layers.length)];
    const key = ROWS[int(3)];
    const op = int(27);
    // Only touch the list when the edit reads it.
    const list = () => (Array.isArray(layer[key]) ? layer[key] : null);
    const row = () => {
      const l = list();
      return l && l.length ? l[int(l.length)] : null;
    };
    switch (op) {
      case 0: {
        // Read only.
        const l = list();
        if (l) l.find((x) => x?.id === 'none');
        break;
      }
      case 1: {
        const x = row();
        if (x && typeof x === 'object') x.value = `v${int(5)}`;
        break;
      }
      case 2: {
        const x = row();
        if (x && typeof x === 'object') x.metadata = { ...(x.metadata || {}), k: int(3) };
        break;
      }
      case 3: {
        const x = row();
        if (x?.metadata) x.metadata.n = int(4);
        break;
      }
      case 4: {
        const l = list();
        if (l) l.push({ id: `new-${int(1e6)}`, value: 'n', tokens: [] });
        break;
      }
      case 5: {
        const l = list();
        if (l && l.length) l.splice(int(l.length), 1);
        break;
      }
      case 6: {
        const l = list();
        if (l) l.sort((a, b) => (String(a?.id) < String(b?.id) ? 1 : -1));
        break;
      }
      case 7: {
        const l = list();
        if (l) layer[key] = l.filter(() => r() < 0.9);
        break;
      }
      case 8: {
        const x = row();
        if (x && typeof x === 'object') delete x.value;
        break;
      }
      case 9: {
        const x = row();
        if (x && typeof x === 'object') x.value = undefined;
        break;
      }
      case 10: {
        const x = row();
        if (x && typeof x === 'object') {
          // The same key, put back last.
          const v = x.id;
          delete x.id;
          x.id = v;
        }
        break;
      }
      case 11:
        if (layer.config?.plaid) layer.config.plaid.role = `role-${int(3)}`;
        break;
      case 12: {
        // A layer put back as a new object, every value read.
        for (const outer of [next, ...layers]) {
          for (const k of Object.keys(outer)) {
            if (!k.endsWith('Layers') || !Array.isArray(outer[k])) continue;
            const i = outer[k].indexOf(layer);
            if (i >= 0) outer[k][i] = { ...layer, name: `renamed ${int(3)}` };
          }
        }
        break;
      }
      case 13:
        // Set without reading.
        layer[key] = [];
        break;
      case 14:
        delete layer.config;
        break;
      case 15:
        next.name = `doc ${int(4)}`;
        break;
      case 16:
        next.metadata = { ...(next.metadata || {}), at: int(3) };
        break;
      case 17: {
        // The row writes every model makes, through `_rowsById`.
        const l = peek(layer, key);
        if (!Array.isArray(l) || l.length === 0) break;
        const ids = [l[int(l.length)]?.id, l[int(l.length)]?.id, 'missing'];
        for (const found of model._rowsById(next, ids).values()) found.value = `by id ${int(3)}`;
        break;
      }
      case 18: {
        // One list in two places.
        const other = layers[int(layers.length)];
        if (other !== layer) other[key] = layer[key];
        break;
      }
      case 19: {
        // One new row in two lists.
        const other = layers[int(layers.length)];
        const fresh = { id: `twin-${int(1e6)}`, value: 'w', metadata: { a: 1 } };
        if (Array.isArray(layer[key])) layer[key].push(fresh);
        if (Array.isArray(other[key])) other[key].push(fresh);
        break;
      }
      case 20: {
        const l = list();
        if (l) l.length += 1;
        break;
      }
      case 21: {
        const l = list();
        if (l && l.length) l[int(l.length)] = undefined;
        break;
      }
      case 22: {
        // A layer in a second place.
        const holder = layers[int(layers.length)];
        const leaf = Object.keys(layer).every((k) => !k.endsWith('Layers') || !layer[k]?.length);
        if (
          leaf &&
          holder !== layer &&
          Array.isArray(holder.spanLayers) &&
          !holder.spanLayers.includes(layer)
        ) {
          holder.spanLayers.push(layer);
        }
        break;
      }
      case 24: {
        // A row taken from the document the copy was made from, put in.
        const l = list();
        if (l && outside.row) last.push(() => l.push(outside.row));
        break;
      }
      case 25: {
        // An object built outside the copy holding parts of that document.
        const l = list();
        const n = int(9);
        if (l && outside.layer) {
          last.push(() =>
            l.push({ id: `outside-${n}`, config: outside.layer.config, rows: outside.layer[key] }),
          );
        }
        break;
      }
      case 26:
        // A layer of that document, put in whole.
        if (outside.layer && Array.isArray(next.textLayers)) {
          const holder = next.textLayers[0];
          last.push(() => (holder.tokenLayers ??= []).push(outside.layer));
        }
        break;
      default: {
        // Text read and changed.
        const text = layer.text;
        if (text && typeof text === 'object') text.body = `${text.body}!`;
      }
    }
  }
  for (const put of last) put();
};

// Every object `value` holds, as [holder, key, held], once each.
const linksOf = (value, seen = new Set(), out = []) => {
  if (value === null || typeof value !== 'object' || seen.has(value)) return out;
  seen.add(value);
  for (const k of Object.keys(value)) {
    const child = value[k];
    if (child !== null && typeof child === 'object') {
      out.push([value, k, child]);
      linksOf(child, seen, out);
    }
  }
  return out;
};

// Every getter left in `value`, by path.
const gettersIn = (value, path = '', seen = new Set()) => {
  if (value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  return Reflect.ownKeys(value).flatMap((k) => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    if (d.get || d.set) return [`${path}.${String(k)}`];
    return gettersIn(d.value, `${path}.${String(k)}`, seen);
  });
};

describe('draftOf: a patch made on a copy made as it is read', () => {
  it('reads exactly as the whole clone patched the same way, over thousands of random patches', () => {
    let steps = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const rng = seeded(seed);
      let raw = randomDocument(rng, { size: 8 + rng.int(30), prefix: `s${seed}` });
      const model = new DocumentModel({ raw });
      const finished = [{ doc: raw, links: linksOf(raw) }];
      for (let step = 0; step < 100; step += 1) {
        const rs = Array.from({ length: 64 }, () => rng.next());
        // Objects of the document the copy is made from, which a producer
        // could take and put in.
        const layers = layersOf(raw);
        const host = layers[Math.floor(rs[0] * layers.length)];
        const rows = host && ROWS.map((k) => host[k]).find((l) => Array.isArray(l) && l.length);
        const leaf =
          host && Object.keys(host).every((k) => !k.endsWith('Layers') || !host[k]?.length);
        const outside = { row: rows?.[0] ?? null, layer: leaf ? host : null };
        const producer = randomProducer(rs, model, outside);
        const before = structuredClone(raw);
        const oracle = cloneRaw(raw);
        producer(oracle);
        const result = model._patched(raw, producer);
        const where = `seed ${seed} step ${step}`;
        expect(differs(result, oracle), where).toBe(null);
        expect(differs(raw, before), `${where}: the source changed`).toBe(null);
        expect(gettersIn(result), where).toEqual([]);
        // Every list of rows that reads as before is the object it was, in
        // a layer that stands in one place in both.
        const once = (doc) => {
          const all = layersOf(doc);
          return new Map(
            all.filter((l) => all.filter((m) => m.id === l.id).length === 1).map((l) => [l.id, l]),
          );
        };
        const was = once(raw);
        for (const layer of once(result).values()) {
          const old = was.get(layer.id);
          if (!old) continue;
          for (const key of ROWS) {
            if (Array.isArray(layer[key]) && differs(layer[key], old[key]) === null) {
              expect(layer[key] === old[key], `${where}: ${layer.id}.${key} kept`).toBe(true);
            }
          }
        }
        // Every document made so far reads as it did, down to which object
        // holds which.
        finished.push({ doc: result, links: linksOf(result) });
        if (finished.length > 6) finished.shift();
        for (const { doc, links } of finished) {
          expect(
            links.every(([holder, k, child]) => holder[k] === child),
            `${where}: an earlier document changed`,
          ).toBe(true);
          void doc;
        }
        raw = result;
        steps += 1;
      }
    }
    expect(steps).toBe(4000);
  }, 120_000);

  it('copies nothing a patch does not read', () => {
    const raw = randomDocument(seeded(7), { size: 50 });
    const model = new DocumentModel({ raw });
    const span = raw.textLayers[0].tokenLayers[0].spanLayers[0].spans[3];
    const result = model._patched(raw, (next) => {
      for (const row of model._rowsById(next, [span.id]).values()) row.value = 'changed';
    });
    const [a, b] = [raw, result].map((d) => d.textLayers[0].tokenLayers[0]);
    expect(b.tokens).toBe(a.tokens);
    expect(b.spanLayers[0].spans).not.toBe(a.spanLayers[0].spans);
    expect(b.spanLayers[0].spans[3].value).toBe('changed');
    expect(b.spanLayers[0].spans[2]).toBe(a.spanLayers[0].spans[2]);
    expect(b.spanLayers[0].relationLayers).toBe(a.spanLayers[0].relationLayers);
    expect(result.textLayers[0].tokenLayers[1]).toBe(raw.textLayers[0].tokenLayers[1]);
  });

  it('settles ids answered under the ids shown without copying the document', () => {
    const raw = randomDocument(seeded(11));
    const model = new DocumentModel({ raw });
    const span = raw.textLayers[0].tokenLayers[0].spanLayers[0].spans[0];
    model._settle(new Map([[span.id, span.id]]));
    expect(model.raw).toBe(raw);
    model._settle(new Map([[span.id, 'from-server']]));
    expect(model.raw.textLayers[0].tokenLayers[0].spanLayers[0].spans[0].id).toBe('from-server');
    expect(model.raw.textLayers[0].tokenLayers[0].tokens).toBe(
      raw.textLayers[0].tokenLayers[0].tokens,
    );
  });

  it('answers the document itself when the patch changed nothing', () => {
    const raw = randomDocument(seeded(3));
    const model = new DocumentModel({ raw });
    expect(model._patched(raw, (next) => next.textLayers[0].tokenLayers[0].tokens.length)).toBe(
      raw,
    );
  });

  it('leaves out a field set to undefined once it is not read again, as a whole clone does', () => {
    const raw = randomDocument(seeded(5));
    const model = new DocumentModel({ raw });
    const first = model._patched(raw, (next) => {
      next.textLayers[0].tokenLayers[0].tokens[0].value = undefined;
    });
    expect(Object.keys(first.textLayers[0].tokenLayers[0].tokens[0])).toContain('value');
    const second = model._patched(first, (next) => {
      next.name = 'other';
    });
    expect(Object.keys(second.textLayers[0].tokenLayers[0].tokens[0])).not.toContain('value');
  });

  it('keepUnchanged swaps in only what reads exactly the same', () => {
    const prev = {
      a: { b: 1, c: [1, 2] },
      d: { e: 0 },
      f: [
        { id: 'x', v: 1 },
        { id: 'y', v: 2 },
      ],
    };
    const next = cloneRaw(prev);
    next.d.e = -0;
    next.f.reverse();
    const kept = keepUnchanged(next, prev);
    expect(kept.a).toBe(prev.a);
    expect(Object.is(kept.d.e, -0)).toBe(true);
    expect(kept.f[0]).toBe(prev.f[1]);
    expect(kept.f).not.toBe(prev.f);
    expect(draftOf(null).finish()).toBe(null);
  });
});

import { describe, it, expect } from 'vitest';
import { createdIdsByWalk, createdIdsOf } from './rebase.js';
import { newId, pendingIdsNow, recordSettled } from './pendingIds.js';
import { DocumentModel } from './DocumentModel.js';
import { randomDocument, seeded } from '../test/randomDocument.js';

// `createdIdsOf` asks each pending id whether the document after an edit
// holds it and the one before does not, reading each list of rows once in
// its life. The property: over random edits, made the way every edit is made
// (DocumentModel `_patched`, which keeps the lists an edit did not change),
// with ids made, settled under the same id or another, and refused, it
// answers what reading every id of both documents answers
// (`createdIdsByWalk`).

const ROWS = ['tokens', 'spans', 'relations'];

const layersOf = (doc) => {
  const out = [];
  const walk = (layers) => {
    for (const layer of Array.isArray(layers) ? layers : []) {
      out.push(layer);
      for (const key of Object.keys(layer)) if (key.endsWith('Layers')) walk(layer[key]);
    }
  };
  walk(doc.textLayers);
  return out;
};

describe('createdIdsOf', () => {
  it('answers what reading every id answers, over thousands of random edits', () => {
    let steps = 0;
    let made = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      const rng = seeded(seed);
      let raw = randomDocument(rng, { size: 6 + rng.int(25), prefix: `c${seed}` });
      const model = new DocumentModel({ raw });
      // Ids made by earlier edits, pending or not.
      const known = [];
      for (let step = 0; step < 100; step += 1) {
        // What the edit makes, minted before its patch as every write mints.
        const fresh = Array.from({ length: rng.int(3) }, () => newId());
        known.push(...fresh);
        const op = rng.int(9);
        const pick = (list) => list[rng.int(list.length)];
        const layers = layersOf(raw);
        const at = rng.int(layers.length);
        const key = pick(ROWS);
        const victim = rng.int(1000);
        const old = known.length ? pick(known) : null;
        const after = model._patched(raw, (next) => {
          const layer = layersOf(next)[at];
          const list = Array.isArray(layer[key]) ? layer[key] : (layer[key] = []);
          if (op === 0) for (const id of fresh) list.push({ id, value: 'new', tokens: [] });
          else if (op === 1 && list.length) list.splice(victim % list.length, 1);
          else if (op === 2 && list.length) list[victim % list.length].value = 'changed';
          else if (op === 3 && old) list.push({ id: old, value: 'again' });
          else if (op === 4 && fresh.length) {
            // A new row's id put on a row already there.
            if (list.length) list[victim % list.length].id = fresh[0];
          } else if (op === 5 && fresh.length) {
            // A new layer holding new rows.
            (layer.spanLayers ??= []).push({
              id: fresh[0],
              spans: fresh.slice(1).map((id) => ({ id })),
            });
          } else if (op === 6 && fresh.length) layer.text = { id: fresh[0], body: 'x' };
          else if (op === 7 && fresh.length >= 2 && layer.vocabs?.length) {
            // A link made to a new entry, both under ids just minted.
            layer.vocabs[0].vocabLinks.push({
              id: fresh[0],
              tokens: [],
              vocabItem: { id: fresh[1] },
            });
          } else for (const id of fresh) list.push({ id, value: 'new' });
        });
        // Ids answered by the server: under the same id, under one of its own,
        // or under one the document already holds.
        for (const id of known) {
          if (!pendingIdsNow().includes(id) || !rng.chance(0.15)) continue;
          const answer = rng.int(3);
          const server =
            answer === 0
              ? id
              : answer === 1
                ? `server-${rng.int(1e6)}`
                : pick(layers)?.[key]?.[0]?.id;
          recordSettled([[id, server || id]]);
        }
        // Some refused for good, never settled.
        expect(pendingIdsNow().length).toBeLessThan(256);
        const expected = createdIdsByWalk(raw, after);
        expect(createdIdsOf(raw, after), `seed ${seed} step ${step}`).toEqual(expected);
        made += expected.size;
        raw = after;
        steps += 1;
        // The pending ids stay few, as on a page: most land.
        if (pendingIdsNow().length > 120) recordSettled(pendingIdsNow().map((id) => [id, id]));
      }
    }
    expect(steps).toBe(3000);
    expect(made).toBeGreaterThan(300);
  }, 120_000);

  it('reads a row settled under a pending id as that id', () => {
    const raw = randomDocument(seeded(4));
    const model = new DocumentModel({ raw });
    const [early, later] = [newId(), newId()];
    const before = model._patched(raw, (next) => {
      next.textLayers[0].tokenLayers[0].tokens.push({ id: early, begin: 0, end: 1 });
    });
    // The server answered the first create with the id the page minted for
    // the second: the document before already holds `later`, as read.
    recordSettled([[early, later]]);
    const after = model._patched(before, (next) => {
      next.textLayers[0].tokenLayers[1].tokens.push({ id: later, begin: 0, end: 1 });
    });
    expect(createdIdsByWalk(before, after)).toEqual(new Set());
    expect(createdIdsOf(before, after)).toEqual(new Set());
  });

  it('finds a made row inside a layer the edit made', () => {
    const raw = randomDocument(seeded(2));
    const model = new DocumentModel({ raw });
    const [layerId, rowId] = [newId(), newId()];
    const after = model._patched(raw, (next) => {
      next.textLayers[0].tokenLayers[0].spanLayers.push({ id: layerId, spans: [{ id: rowId }] });
    });
    expect(createdIdsOf(raw, after)).toEqual(new Set([layerId, rowId]));
  });
});

// The stand-in's rows, with an undo log so that a refused request or batch
// leaves nothing behind, as core's transaction does. Every change to a row
// goes through the methods here while a transaction is open: a field set, a
// row put or removed, an id pushed onto a list. Outside a transaction a
// change is refused, so no write can skip the log.

const TABLES = [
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
  'groups',
];

export class Store {
  constructor() {
    for (const t of TABLES) this[t] = new Map();
    // Every id ever used, by any table, deleted or not (core's `claim-ids!`).
    this.claimed = new Set();
    // documentId -> the rows the document holds, by layer.
    this.docIndex = new Map();
    // vocabulary id -> the documents whose links name one of its entries.
    this.vocabDocs = new Map();
    this.undo = null;
    this.clock = 0;
  }

  get open() {
    return this.undo !== null;
  }

  begin() {
    if (this.undo) throw new Error('memCore: a transaction is already open');
    this.undo = [];
  }

  commit() {
    this.undo = null;
  }

  rollback() {
    const undo = this.undo;
    this.undo = null;
    for (let i = undo.length - 1; i >= 0; i--) undo[i]();
  }

  log(fn) {
    if (!this.undo) throw new Error('memCore: a write outside a transaction');
    this.undo.push(fn);
  }

  /** A fresh time stamp, later than any before it (core's monotonic op-ts). */
  now() {
    const ms = Math.max(Date.now(), this.clock + 1);
    this.clock = ms;
    return new Date(ms).toISOString().replace('Z', '000000Z');
  }

  put(table, row) {
    const map = this[table];
    const had = map.get(row.id);
    map.set(row.id, row);
    this.log(() => (had ? map.set(row.id, had) : map.delete(row.id)));
    return row;
  }

  remove(table, id) {
    const map = this[table];
    const had = map.get(id);
    if (!had) return;
    map.delete(id);
    this.log(() => map.set(id, had));
  }

  set(row, key, value) {
    const had = Object.hasOwn(row, key);
    const prev = row[key];
    row[key] = value;
    this.log(() => {
      if (had) row[key] = prev;
      else delete row[key];
    });
  }

  push(list, value) {
    list.push(value);
    this.log(() => {
      const i = list.lastIndexOf(value);
      if (i >= 0) list.splice(i, 1);
    });
  }

  pull(list, value) {
    const i = list.indexOf(value);
    if (i < 0) return;
    list.splice(i, 1);
    this.log(() => list.splice(i, 0, value));
  }

  /** `list` entry `i` set to `value`. */
  setAt(list, i, value) {
    const prev = list[i];
    list[i] = value;
    this.log(() => {
      list[i] = prev;
    });
  }

  mapSet(map, key, value) {
    const had = map.has(key);
    const prev = map.get(key);
    map.set(key, value);
    this.log(() => (had ? map.set(key, prev) : map.delete(key)));
  }

  mapDelete(map, key) {
    if (!map.has(key)) return;
    const prev = map.get(key);
    map.delete(key);
    this.log(() => map.set(key, prev));
  }

  claim(id) {
    this.claimed.add(id);
    this.log(() => this.claimed.delete(id));
  }

  /** The rows of document `id` by layer, made on first use. */
  index(id) {
    let ix = this.docIndex.get(id);
    if (!ix) {
      ix = {
        texts: new Map(),
        tokens: new Map(),
        spans: new Map(),
        relations: new Map(),
        links: [],
      };
      this.mapSet(this.docIndex, id, ix);
    }
    return ix;
  }

  /** The list under `key` of `map` (a Map of arrays), made on first use. */
  listOf(map, key) {
    let list = map.get(key);
    if (!list) {
      list = [];
      this.mapSet(map, key, list);
    }
    return list;
  }
}

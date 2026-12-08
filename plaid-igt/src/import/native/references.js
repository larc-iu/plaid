// References inside metadata, carried across a native import.
//
// An app may keep the id of another entity in an entity's metadata: a span
// naming the sentence token it belongs to, a document naming another document
// of the project, an annotation naming the lexicon entries its alternatives
// came from. The archive writes metadata as it is, and an import gives
// every entity a new id, so such a value would come back naming something that
// no longer exists. So a metadata value that is EXACTLY the archive id of
// something the archive carries is taken for a reference to it, and the new id
// is written in its place. Only a whole string counts. A key, part of a
// longer string, or a value of any other type is data, never a reference.
//
// Where an id is NOT rewritten: inside a longer string in metadata, in other
// apps' layer config (plan.js rewrites the layer ids there only), and in a
// vocabulary's config. No app writes an entry or document id in any of these
// today. Other apps' project settings are rewritten, ids inside longer
// strings included (plan.js, `remapIds` over every id the plan makes). A
// writer of ids in one of the three places needs that remap run over it too,
// and the fidelity snapshot shows such an id raw.
//
// See REFERENCE_KINDS for which ids those are. A vocabulary entry is one too:
// the import makes every entry anew, and the plan's
// lookup finds those through its entry map.
//
// A reference can point forward, at something the import makes later than the
// entity holding it: a token naming a span, a document naming the next one.
// The plan (plan.js) mints every id before anything is written, so each is
// written as the new id the first time, forward or not.

/**
 * The kinds of row a document holds whose id a metadata value can name and
 * have rewritten: the document itself and the five tables that hang off it.
 * An import gives every other id in an archive a new one too: a layer's is
 * rewritten where config names it (otherLayers.js `remapIds`), and a
 * vocabulary entry's wherever metadata names it, through the plan's entry
 * map. Neither is on this list, which is the document-scoped half that core's
 * document copy shares.
 *
 * THE SAME LIST core's document copy rewrites, which it holds as
 * `plaid.sql.document/metadata-reference-kinds` (plaid-core, `sql/document.clj`,
 * named there as `[:document :texts :tokens :spans :relations :vocab-links]`
 * after the tables and pinned by `plaid.sql.document-copy-test`). A new
 * document-scoped table joins both lists or its references dangle on one side.
 */
export const REFERENCE_KINDS = ['document', 'text', 'token', 'span', 'relation', 'link'];

const isPlainObject = (v) =>
  v != null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

/**
 * `value` with every string `lookup` knows replaced by what it maps to,
 * through objects and arrays. Keys are never touched. Returns `value` itself
 * when nothing in it changed, so a caller can tell by identity. `except` names
 * top-level keys to leave as they are: an import's own stamps hold archive ids
 * on purpose.
 */
export function rewriteReferences(value, lookup, except = null) {
  if (typeof value === 'string') return lookup(value) ?? value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const r = rewriteReferences(v, lookup);
      if (r !== v) changed = true;
      return r;
    });
    return changed ? out : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const r = except?.has(k) ? v : rewriteReferences(v, lookup);
      if (r !== v) changed = true;
      out[k] = r;
    }
    return changed ? out : value;
  }
  return value;
}

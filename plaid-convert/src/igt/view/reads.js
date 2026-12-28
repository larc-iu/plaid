// What a project reads as, held in memory: the input of the pure exporters
// (export/writeExport.js `readsSource`) and of the fidelity snapshot
// (fidelity/snapshot.js `snapshotOfReads`). Every part is in core's read
// shape and core's read order, so a project read from a server
// (domain/readProject.js) and a project planned by an importer and never
// written (the converter's planReads.js) are read by the same code.
//
//   {
//     project,         // as projects.get answers it
//     documents,       // each as documents.get(id, true) answers it, in the
//                      //   order projects.listDocuments lists them: by name
//                      //   (SQLite's binary order, the UTF-8 bytes), then id
//     vocabularies,    // each as vocabLayers.get(id, true) answers it, in the
//                      //   order of project.vocabs
//     comments,        // comments.list(projectId): oldest first
//     vocabComments,   // {vocabularyId: comments.listInVocab(id)}
//     guidelines,      // guidelines.list(projectId, {includeBodies: true})
//     media,           // Map documentId -> {bytes: Uint8Array, type, name},
//                      //   the recordings there are, `name` the one each is
//                      //   stored under. Read for a snapshot only
//                      //   (readProject's media: 'digest'), each is
//                      //   {size, sha256, name} instead, which no export can write
//                      //   from (readsSource refuses it).
//     files,           // the project's files that are no recording, in the
//                      //   order files.list gives them (by name, then id):
//                      //   [{id, name, type, bytes: Uint8Array}], or
//                      //   {id, name, type, size, sha256} read for a snapshot
//     users,           // {userId: displayName}, the comments' authors
//     tokenLayers,     // {tokenLayerId: {overlapMode, parentTokenLayer}}, as
//                      //   tokenLayers.get answers it (a project read leaves
//                      //   both out)
//   }
//
// Within a document read (core's orders, which the exporters write):
// - text layers, token layers, span layers and relation layers in the
//   project's order of them.
// - a token layer's tokens by begin, then precedence (nulls last), then end,
//   then id.
// - a span layer's spans by id, each span's tokens as written.
// - a relation layer's relations by id.
// - a token layer's `vocabs`, each with the links whose tokens are on it.

/**
 * `read` (a document read) narrowed to the layers `ids` names, as core
 * answers `documents.get(id, true, asOf, layers)`: a layer not named keeps
 * its place only to hold a named layer below it, with no rows of its own
 * (no text, tokens, links or spans). Throws when `ids` names a layer the
 * read does not hold.
 */
export function narrowToLayers(read, ids) {
  const known = new Set();
  for (const xl of read.textLayers || []) {
    known.add(xl.id);
    for (const tl of xl.tokenLayers || []) {
      known.add(tl.id);
      for (const sl of tl.spanLayers || []) {
        known.add(sl.id);
        for (const rl of sl.relationLayers || []) known.add(rl.id);
      }
    }
  }
  const bad = ids.filter((id) => !known.has(id));
  if (bad.length) throw new Error(`No such layer in this document's project: ${bad.join(', ')}`);
  const named = new Set(ids);
  const textLayers = [];
  for (const xl of read.textLayers || []) {
    const tokenLayers = [];
    for (const tl of xl.tokenLayers || []) {
      const spanLayers = [];
      for (const sl of tl.spanLayers || []) {
        const relationLayers = (sl.relationLayers || []).filter((rl) => named.has(rl.id));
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
  return { ...read, textLayers };
}

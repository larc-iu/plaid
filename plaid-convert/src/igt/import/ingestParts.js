// The requests an import plan goes to core in (`POST /imports`, the shape:
// PLAN-SHAPE.md): one document a request, each held to the route's body cap,
// measured in UTF-8 bytes. Pure: the sender (ingest.js) and the converter's
// reading of a plan cut a plan the same way.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { FormatError, message } from '../../messages.js';

/** What a request may hold when the server does not say: core's own cap for the route, less room. */
export const DEFAULT_INGEST_BYTES = Math.floor(16 * 1024 * 1024 * 0.9);

/**
 * What one request may hold on a server with `limits` (`client.server.limits()`):
 * `{maxBytes}`, the import route's body cap (else the server's JSON cap)
 * less a tenth for the envelope, or the default where it does not say.
 */
export const ingestLimitsFor = (limits) => {
  const cap = limits?.importBodyBytes ?? limits?.jsonBodyBytes;
  return { maxBytes: cap ? Math.floor(cap * 0.9) : DEFAULT_INGEST_BYTES };
};

/** A document too large for one request, refused before anything is sent. */
export class DocumentTooLarge extends FormatError {
  constructor(names) {
    super(
      message(
        '{n, plural, one {“{names}” is too long to import. Split it into smaller documents.} other {These documents are too long to import: {names}. Split each into smaller documents.}}',
        { n: names.length, names: names.join(', ') },
      ),
    );
    this.name = 'DocumentTooLarge';
    this.documents = names;
  }
}

const utf8 = new TextEncoder();
/** The size of `value` as JSON on the wire, in UTF-8 bytes. */
const bytesOf = (value) => utf8.encode(JSON.stringify(value)).length;

/** The keys of a structure core reads. The rest (media, warnings, results) is the client's. */
const wire = ({ project, deletedDocuments, documents }) => ({
  project,
  ...(deletedDocuments?.length ? { deletedDocuments } : {}),
  ...(documents?.length ? { documents } : {}),
});

// Whether a request without documents writes anything: a project to make,
// a cell, a layer, a vocabulary, a guideline, a document to delete. Core
// refuses one that writes nothing.
const writesAny = ({ project, deletedDocuments }) =>
  !!(
    project.name ||
    Object.keys(project.config || {}).length ||
    project.setConfig?.length ||
    project.textLayers?.length ||
    project.vocabs?.length ||
    project.guidelines?.length ||
    deletedDocuments?.length
  );

/**
 * The project part `head` (a request with no documents) as requests within
 * `maxBytes`: itself when it fits, else itself with its vocabularies'
 * entries taken out, then those entries in as many requests as they need,
 * each adding to the vocabulary the first made (no `name`), then the values
 * set on entries and the comments on them. A lexicon is not a document, so
 * it may be cut. Each request is whole on its own.
 */
function projectParts(head, maxBytes) {
  if (bytesOf(head) <= maxBytes || !head.project.vocabs?.length) return [head];
  const { project } = head;
  const later = [];
  const vocabs = project.vocabs.map(({ items, setItemMetadata, comments, ...vocab }) => {
    // A borrowed vocabulary stays borrowed in every later request (linking
    // one already linked changes nothing): without `link` core reads it as
    // this project's own and refuses it as another project's.
    const ref = { id: vocab.id, ...(vocab.link ? { link: true } : {}) };
    later.push({ ref, items: items || [], setItemMetadata, comments });
    return vocab;
  });
  const parts = [{ ...head, project: { ...project, vocabs } }];
  const shell = (vocab) => ({ project: { id: project.id, vocabs: [vocab] } });
  for (const { ref, items, setItemMetadata, comments } of later) {
    let batch = [];
    let size = bytesOf(shell({ ...ref, items: [] }));
    for (const item of items) {
      const n = bytesOf(item) + 1;
      if (batch.length && size + n > maxBytes) {
        parts.push(shell({ ...ref, items: batch }));
        batch = [];
        size = bytesOf(shell({ ...ref, items: [] }));
      }
      batch.push(item);
      size += n;
    }
    if (batch.length) parts.push(shell({ ...ref, items: batch }));
    const rest = {
      ...(setItemMetadata?.length ? { setItemMetadata } : {}),
      ...(comments?.length ? { comments } : {}),
    };
    if (Object.keys(rest).length) parts.push(shell({ ...ref, ...rest }));
  }
  return parts;
}

/** A request of one document of `structure`, deleting `deleted` first. */
const alone = (structure, document, deleted) => ({
  project: { id: structure.project.id },
  ...(deleted.length ? { deletedDocuments: deleted } : {}),
  documents: [document],
});

/**
 * The requests that carry `structure`, in order, one per document: the
 * first with the project (its layers, vocabularies, guidelines), the
 * documents deleted with no replacement and the first document, each later
 * one naming the project by id and carrying the next document. Each
 * document's request deletes the documents it replaces
 * (`structure.replaces`). When the project part and
 * the first document together are past `maxBytes`, the project part goes
 * alone first, cut by `projectParts` if it is itself too large. Throws
 * DocumentTooLarge, before anything is sent, naming each document whose
 * request would be past `maxBytes` bytes of JSON. None when the structure
 * writes nothing (every file kept as it was).
 */
export function splitForIngest(structure, { maxBytes = DEFAULT_INGEST_BYTES } = {}) {
  const [first, ...rest] = structure.documents || [];
  // A document replaced by one of `documents` is deleted in the request
  // that writes its replacement, one transaction: a run that stops leaves
  // every document not reached as it was (RP36 H2). The others go first.
  const replaces = structure.replaces ?? {};
  const withOwn = new Set(Object.values(replaces).flat());
  const own = (document) => replaces[document.id] ?? [];
  const headDeleted = (structure.deletedDocuments ?? []).filter((id) => !withOwn.has(id));
  const head = wire({ ...structure, deletedDocuments: headDeleted, documents: [] });
  const together = wire({
    ...structure,
    deletedDocuments: [...headDeleted, ...(first ? own(first) : [])],
    documents: first ? [first] : [],
  });
  let parts;
  if (!first) {
    if (!writesAny(head)) return [];
    parts = projectParts(head, maxBytes);
  } else if (bytesOf(together) <= maxBytes || !writesAny(head)) {
    parts = [together];
  } else {
    parts = [...projectParts(head, maxBytes), alone(structure, first, own(first))];
  }
  for (const document of rest) parts.push(alone(structure, document, own(document)));
  const tooLarge = parts.filter((p) => p.documents?.length && bytesOf(p) > maxBytes);
  if (tooLarge.length) throw new DocumentTooLarge(tooLarge.map((p) => p.documents[0].name));
  return parts;
}

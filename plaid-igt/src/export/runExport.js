// Export from a server: read the project's parts through `client` as the run
// reaches them, and write them with writeExport.js, which decides what is
// read, in what order, and every byte of the result. This file is the app's
// shell around it: the client, the retries of a read that blipped, and the
// clock the files are stamped with. The converter writes from a project held
// in memory through the same writer (writeExport.js `readsSource`).

import { loadProjectVocabularies } from '../domain/IgtDocument.js';
import { bareMediaType, extensionForMediaType } from '../domain/media/mediaTypes.js';
import { isUnreachable } from '@ui/lib/errors.js';
import { ExportCancelled, writeExport } from './writeExport.js';

export { ExportCancelled };

// A read is tried again after a dropped connection or a 502, 503 or 504, at
// the client's own pacing for an answer that never came (1 s, 3 s, 9 s, each
// jittered), since an export fails on any read it cannot make and one blip
// would otherwise throw away a long run. The client itself retries a GET only
// on a 503, and the recording is read with plain fetch.
export const READ_RETRY_DELAYS_MS = [1000, 3000, 9000];
const passing = (error) =>
  isUnreachable(error) || /fetch failed|ECONNRESET|socket hang up/i.test(String(error?.message));

// A project copy reads each recording through this too (copyProject.js).
export async function readAgainOnBlip(read, delaysMs, checkStop) {
  for (let i = 0; ; i += 1) {
    try {
      return await read();
    } catch (error) {
      if (!passing(error) || i >= delaysMs.length) throw error;
      const delay = Math.round(delaysMs[i] * (0.5 + Math.random()));
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      checkStop();
    }
  }
}

/**
 * Read a document's recording through the client, which asks a busy core
 * again and answers errors in its own shape. A historical export gets the
 * current recording too: media is not versioned, and the media route refuses
 * `as-of`. The read has no timeout, since a large recording can take longer
 * than the client's 30 s to come down. The bare media path revalidates its
 * cache entry on every read, so a recording since replaced is never handed
 * back. Returns { bytes, ext, mime }.
 */
async function fetchDocumentMedia(client, documentId) {
  const blob = await client.documents.getMedia(documentId, { timeout: null });
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    ext: extensionForMediaType(blob.type),
    // CLDF's MediaTable.Media_Type wants the media type itself, not the
    // extension the archive filename gets.
    mime: bareMediaType(blob.type),
  };
}

/**
 * Read a project file's bytes through the client, as a recording is read: with
 * no timeout, and as it is now.
 */
async function fetchProjectFile(client, fileId) {
  const blob = await client.files.download(fileId, { timeout: null });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * The source writeExport reads (writeExport.js has its parts), over `client`.
 * Each read the run cannot do without is tried again on a blip, as
 * `reading` paces it: a document and its comments, a vocabulary, the
 * guidelines, a recording, the list of files and each file, a vocabulary's comments. The list of documents, an
 * example document outside the scope, an author's name and a token layer's
 * shape are read once. With `asOf`, `project` is the project as it was then
 * and `live` as it is now.
 */
export function clientSource(
  client,
  { project, live = project, asOf = null, reading, fetchMedia, fetchFile, onDocument = null },
) {
  const projectId = project.id;
  // Each token layer's overlap mode and parent as a past state's document
  // read has them: a layer deleted since cannot be read on its own.
  const shapesThen = new Map();
  return {
    listDocuments: () => client.projects.listDocuments(projectId),
    async vocabularies() {
      // A historical export carries the vocabularies as they were at the same
      // time as the documents. The loader goes on past a vocabulary it cannot
      // read, so each of its reads is the one tried again.
      const vocabLayers = {
        get: (...args) => reading(() => client.vocabLayers.get(...args)),
      };
      const { vocabularies, failed } = await loadProjectVocabularies(
        Object.create(client, { vocabLayers: { value: vocabLayers } }),
        project,
        asOf,
      );
      // A vocabulary taken off the project since may be closed to this person
      // now, or deleted: the past state goes out without its entries, and says
      // so.
      const linked = new Set((live.vocabs || []).map((v) => v.id));
      return {
        vocabularies,
        failed: failed.filter((id) => linked.has(id)),
        leftOut: (project.vocabs || []).filter((v) => !vocabularies[v.id] && !linked.has(v.id)),
      };
    },
    guidelines: () => reading(() => client.guidelines.list(projectId, { includeBodies: true })),
    async readDocument(id, { layers = null, comments = false } = {}) {
      const raw = await reading(() => client.documents.get(id, true, asOf || undefined, layers));
      onDocument?.(raw);
      if (asOf) {
        for (const tl of (raw.textLayers || []).flatMap((t) => t.tokenLayers || [])) {
          shapesThen.set(tl.id, tl);
        }
      }
      let read = null;
      if (comments) {
        read = await reading(() => client.comments.list(projectId, { documentId: id })).then(
          (list) => ({ list }),
          (error) => ({ error }),
        );
      }
      return { raw, comments: read };
    },
    media: (id) => reading(() => fetchMedia(client, id)),
    files: () => reading(() => client.files.list(projectId)),
    file: (id) => reading(() => fetchFile(client, id)),
    userName: (id) => client.users.get(id).then((u) => u?.displayName ?? null),
    vocabComments: (id) => reading(() => client.comments.listInVocab(id)),
    tokenLayer: (id) => shapesThen.get(id) ?? client.tokenLayers.get(id),
    exampleDocument: (id) => client.documents.get(id, true, asOf || undefined),
  };
}

/**
 * scope: { type: 'project' } | { type: 'documents', ids: [id] } | { type: 'document', id }
 * asOf: ISO timestamp for historical (time-travel) export — only valid with
 * document scope, since the documents-list endpoint rejects `as-of`.
 * onProgress({ done, total, name }) fires before each document fetch, and
 * once more with `writing: true` when every document is read.
 * fetchMedia and fetchFile are injectable, for tests and for a project copy,
 * which reads no recording or file while the archive is made.
 * onDocument(raw) hears each document as read (a project copy takes the
 * import marks the archive leaves out from it).
 * exportedAt: the time the files say they were written, now unless given.
 * Returns { filename, blob, warnings: [string] }. With `zip: false` the
 * native archive, or any run whose result is the plain zip of its documents,
 * returns its files instead, `{ files: [{ path, data }], warnings }`, as the
 * project copy reads them (import/native/copyProject.js). The FLEx, LaTeX and
 * CLDF zips do not take the option.
 */
export async function runExport({
  client,
  project,
  preset,
  scope,
  asOf = null,
  onProgress = () => {},
  shouldStop = () => false,
  fetchMedia = fetchDocumentMedia,
  fetchFile = fetchProjectFile,
  retryDelaysMs = READ_RETRY_DELAYS_MS,
  zip = true,
  exportedAt = new Date().toISOString(),
  onDocument = null,
}) {
  const checkStop = () => {
    if (shouldStop()) throw new ExportCancelled();
  };
  const reading = (read) => readAgainOnBlip(read, retryDelaysMs, checkStop);
  // A past state is written from the project as it was then: core refuses a
  // read that names a layer added since, and a field deleted since is still
  // the document's.
  const then = asOf ? await reading(() => client.projects.get(project.id, { asOf })) : project;
  const source = clientSource(client, {
    project: then,
    live: project,
    asOf,
    reading,
    fetchMedia,
    fetchFile,
    onDocument,
  });
  return writeExport(source, {
    project: then,
    preset,
    scope,
    asOf,
    exportedAt,
    onProgress,
    shouldStop,
    zip,
  });
}

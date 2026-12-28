// A whole project read from a server into what it reads as (view/reads.js has
// the shape): the project, every document whole, every vocabulary with its
// entries, the comments, the guidelines, the files and, unless `media: false`,
// the bytes of every recording and file. What reads a project held in memory (the fidelity snapshot, the
// converter's export) reads this the same as a project an importer planned.
//
// Reads every document at once into memory, so it is for a check or a
// conversion, not the app's Export, which reads one document at a time
// (export/runExport.js).

import { sha256Hex } from '../fidelity/snapshotReads.js';

/** The bytes of what `documents.getMedia` and `files.download` answer, `what` naming it. */
async function bytesOf(data, what) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data.arrayBuffer === 'function')
    return new Uint8Array(await data.arrayBuffer());
  throw new Error(`unrecognized response for ${what}`);
}

/**
 * Project `projectId` on `client`, read whole. `media: false` reads no
 * recording (a document's `mediaUrl` still says it has one). `media:
 * 'digest'` reads each recording, keeps its size and hash, `{size, sha256}`,
 * and lets its bytes go before the next document is read, so a corpus of
 * recordings is never held at once (the fidelity snapshot's way), and takes a
 * project file's size and hash from the server's record of it. `users: true`
 * reads the display name of each comment's author, as an export names them,
 * and `tokenLayers: true` each token layer's overlap mode and parent, which
 * the archive needs for another app's layer.
 */
export async function readProject(
  client,
  projectId,
  { media = true, users = false, tokenLayers: shapes = false } = {},
) {
  const project = await client.projects.get(projectId);
  const vocabularies = await Promise.all(
    (project.vocabs || []).map((v) => client.vocabLayers.get(v.id, true)),
  );
  const listed = await client.projects.listDocuments(projectId);
  const fileList = await client.files.list(projectId);
  const mediaNames = new Map(
    fileList.filter((f) => f.document).map((f) => [f.document.id, f.name]),
  );
  const documents = [];
  const recordings = new Map();
  for (const ref of listed) {
    const raw = await client.documents.get(ref.id, true);
    documents.push(raw);
    if (media && raw.mediaUrl) {
      // No timeout: a long recording takes longer than the client's default
      // 30 s to come down, as the export's read (export/runExport.js).
      const data = await client.documents.getMedia(ref.id, { timeout: null });
      const bytes = await bytesOf(data, `the recording of document ${ref.id}`);
      recordings.set(
        ref.id,
        media === 'digest'
          ? {
              size: bytes.byteLength,
              sha256: await sha256Hex(bytes),
              name: mediaNames.get(ref.id),
            }
          : { bytes, type: data?.type ?? '', name: mediaNames.get(ref.id) },
      );
    }
  }
  // A document's recording is above. A file is read whole only for its bytes.
  const files = [];
  for (const { id, name, type, size, sha256 } of fileList.filter((f) => !f.document)) {
    files.push(
      media === true
        ? {
            id,
            name,
            type,
            bytes: await bytesOf(await client.files.download(id, { timeout: null }), `file ${id}`),
          }
        : { id, name, type, size, sha256 },
    );
  }
  const comments = await client.comments.list(projectId);
  const vocabComments = {};
  for (const v of vocabularies) vocabComments[v.id] = await client.comments.listInVocab(v.id);
  const guidelines = await client.guidelines.list(projectId, { includeBodies: true });
  const names = {};
  if (users) {
    const authors = [...comments, ...Object.values(vocabComments).flat()].map((c) => c.authorId);
    for (const id of new Set(authors.filter(Boolean))) {
      names[id] = await client.users
        .get(id)
        .then((u) => u?.displayName ?? null)
        .catch(() => null);
    }
  }
  // A project read leaves out each token layer's overlap mode and parent,
  // which the archive needs to describe another app's layer.
  const tokenLayers = {};
  for (const xl of shapes ? project.textLayers || [] : []) {
    for (const tl of xl.tokenLayers || []) {
      const read = await client.tokenLayers.get(tl.id);
      tokenLayers[tl.id] = {
        overlapMode: read?.overlapMode ?? null,
        parentTokenLayer: read?.parentTokenLayer ?? null,
      };
    }
  }
  return {
    project,
    documents,
    vocabularies,
    comments,
    vocabComments,
    guidelines,
    media: recordings,
    files,
    users: names,
    tokenLayers,
  };
}

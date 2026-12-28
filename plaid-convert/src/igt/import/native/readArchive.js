// Read + validate a Plaid IGT JSON archive (the native export format,
// docs/native-format.md). Pure: bytes in, parsed structures out.

import { unzipSync } from 'fflate';
import { composeText } from '../../../client/codepoint.js';
import { decodeText, NotUtf8FileError } from '../../../ui/lib/textFile.js';
import { FormatError, message } from '../../../messages.js';

export class ArchiveError extends FormatError {
  constructor(m) {
    super(m);
    this.name = 'ArchiveError';
  }
}

// `v` with every string in it composed (NFC), as the server stores text, and,
// with `at`, every `begin` and `end` (an offset into the document's
// baseline.body, all `n` code points of it) moved as composing the body moves
// it. An archive written from text stored decomposed then imports onto the
// text as stored, its tokens over the same letters. A `metadata` map or a
// `value` is an app's own data, whose `begin` or `end` is no offset.
const composed = (v, at = null, n = 0) => {
  if (typeof v === 'string') return v.normalize('NFC');
  if (Array.isArray(v)) return v.map((x) => composed(x, at, n));
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const offset = at && (k === 'begin' || k === 'end') && Number.isInteger(x) && x >= 0 && x <= n;
    const inner = k === 'metadata' || k === 'value' ? null : at;
    out[k.normalize('NFC')] = offset ? at(x) : composed(x, inner, n);
  }
  return out;
};

// Every `begin` and `end` in `v` that is an offset into the body of `n` code
// points, as `composed` reads them: where the document's tokens begin and end.
export const tokenEdges = (v, n, out = new Set()) => {
  if (Array.isArray(v)) {
    for (const x of v) tokenEdges(x, n, out);
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'begin' || k === 'end') && Number.isInteger(x) && x >= 0 && x <= n) out.add(x);
      else if (k !== 'metadata' && k !== 'value') tokenEdges(x, n, out);
    }
  }
  return out;
};

// The body is composed as the server composes it with these tokens on it: a
// character one of them begins or ends inside stays decomposed, so a mark
// that is a token of its own keeps its letters. The text is created with the
// same edges (`tokenEdges`), so the server stores it so too.
const composedDocument = (data) => {
  const body = data?.baseline?.body;
  // A body already composed keeps every offset where it is.
  if (typeof body !== 'string' || body === body.normalize('NFC')) return composed(data);
  const n = [...body].length;
  const { text, at } = composeText(body, tokenEdges(data, n));
  const out = composed(data, at, n);
  return { ...out, baseline: { ...out.baseline, body: text } };
};

/**
 * @param {Uint8Array} bytes - the .zip archive
 * @returns {{ manifest, vocabularies: [{id, name, file, data}],
 *             documents: [{id, name, file, mediaFile, mediaName, data, mediaBytes}],
 *             files: [{id, name, type, file, bytes}] }}, `bytes` null for a file
 *             the archive lists and does not hold
 */
export function readNativeArchive(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new ArchiveError(message('Not a zip archive'));
  }
  return readNativeFiles(entries);
}

/**
 * The archive's files read as `readNativeArchive` reads them once unzipped:
 * `{ path: bytes or text }`. A project copy hands over the files its export
 * wrote, as text, without zipping them (copyProject.js).
 */
export function readNativeFiles(entries) {
  if (!entries['project.json']) {
    throw new ArchiveError(message('Not a Plaid IGT archive. The project.json file is missing'));
  }
  const json = (path) => {
    if (!entries[path]) throw new ArchiveError(message('Archive entry missing: {path}', { path }));
    let text;
    try {
      text = typeof entries[path] === 'string' ? entries[path] : decodeText(entries[path]);
    } catch (e) {
      if (e instanceof NotUtf8FileError)
        throw new ArchiveError(
          e.nul
            ? message(
                '{name} holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.',
                { name: path },
              )
            : message('{path} is not UTF-8.', { path }),
        );
      throw e;
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new ArchiveError(
        message('{path} is not valid JSON: {reason}', { path, reason: e.message }),
      );
    }
  };

  // The archive's own file names are looked up as written (`raw`), and
  // everything else is read composed.
  const raw = json('project.json');
  const manifest = composed(raw);
  if (manifest.format !== 'plaid-igt') {
    throw new ArchiveError(
      message('Unrecognized format {format}. Expected "plaid-igt"', {
        format: JSON.stringify(manifest.format),
      }),
    );
  }
  // Per the spec's versioning policy, additive changes don't bump the version,
  // so only a different MAJOR (integer) version is unreadable.
  if (manifest.formatVersion !== 1) {
    throw new ArchiveError(
      message('Unsupported formatVersion {version}. This build reads version 1', {
        version: String(manifest.formatVersion),
      }),
    );
  }

  // An import finds each vocabulary's place in the new project by its name,
  // so two sharing one would merge. The person gives them different names
  // (ruled a user error, 2026-09-17).
  const vocabNames = new Set();
  for (const row of manifest.vocabularies || []) {
    if (vocabNames.has(row.name)) {
      throw new ArchiveError(
        message(
          'Two vocabularies are named "{name}". Rename one in the project and export again.',
          {
            name: row.name,
          },
        ),
      );
    }
    vocabNames.add(row.name);
  }

  const vocabularies = (manifest.vocabularies || []).map((row, i) => ({
    ...row,
    data: composed(json(raw.vocabularies[i].file)),
  }));
  const documents = (manifest.documents || []).map((row, i) => {
    const files = raw.documents[i];
    return {
      ...row,
      data: composedDocument(json(files.file)),
      mediaBytes: files.mediaFile ? (entries[files.mediaFile] ?? null) : null,
    };
  });
  // The import maps each document's id in the archive to the document it
  // makes, for the references and vocabulary examples that name it, so an id
  // missing or repeated would have it take one document for another. A
  // reference names an id as a string, so ids are compared as strings.
  const docIds = new Set();
  for (const doc of documents) {
    const id = doc.data?.id;
    if (id == null || id === '') {
      throw new ArchiveError(message('The document in {file} has no id.', { file: doc.file }));
    }
    if (docIds.has(String(id))) {
      throw new ArchiveError(
        message('Two documents in the archive have the id {id}.', {
          id: JSON.stringify(String(id)),
        }),
      );
    }
    docIds.add(String(id));
  }
  // The project's own files. An archive's path is only looked up among its
  // entries, never written to, so a path that climbs out of it is one more
  // file that is not there.
  const files = (Array.isArray(manifest.files) ? manifest.files : []).map((row, i) => {
    const path = raw.files[i]?.file;
    return { ...row, bytes: Object.hasOwn(entries, path) ? entries[path] : null };
  });
  return { manifest, vocabularies, documents, files };
}

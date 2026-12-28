// Copy project: the project's Plaid IGT archive, made in memory and imported
// as a new project by the archive import's own engine, so a copy is what an
// export of the whole project and an import of that archive would make. No
// copy path of its own and nothing in core.
//
// Three things differ from the round trip by hand. The documents an import
// made keep their import mark, made anew for the copy's documents, which an
// archive leaves out: a later import into the copy knows its files. The
// archive's files are handed over as the export wrote them, never zipped and
// unzipped. And no recording or project file is read while the archive is
// made: each is read from the project being copied when its turn to be sent
// comes (`loadMedia`, `load`), so the tab holds one at a time, not every
// recording and file of the project.
//
// The copy holds what the export read. Edits made to the project while it
// reads are in the copy or not according to when they landed, and nothing is
// locked.

import { READ_RETRY_DELAYS_MS, readAgainOnBlip, runExport } from '../../export/runExport.js';
import { extensionForMediaType } from '../../domain/media/mediaTypes.js';
import { t } from '@ui/lib/i18n.js';
import { recordingUploadName, storedFileName } from '../../domain/fileName.js';
import { readNativeFiles } from './readArchive.js';
import { stampedSource } from '@/import/stamps';

/** The native archive as a preset, with its recordings and files named in it. */
const ARCHIVE_PRESET = { format: 'plaid-igt-json', options: { includeMedia: true } };

// What the export is given for a recording: nothing. Its archive still names
// the recording's file, which is how the import knows the document has one.
const noRecording = async () => ({ bytes: new Uint8Array(0), ext: '', mime: '' });
// Nor for a project file, which the archive names the same way.
const noFile = async () => new Uint8Array(0);

/**
 * A recording of the project being copied as the File an archive's would be:
 * its bytes, and the name the archive's import would send it under
 * (recordingUploadName), from whose extension the server can tell what kind of
 * recording it is. Read as the export
 * reads one, tried again after a blip (`readAgainOnBlip`). `checkStop` is the
 * import's, called between the tries, and `onProgress` hears `{loaded, total}`
 * bytes as it comes down.
 */
const recordingLoader =
  (client, documentId, { mediaFile, mediaName }, retryDelaysMs) =>
  async (checkStop, onProgress) => {
    const blob = await readAgainOnBlip(
      () => client.documents.getMedia(documentId, { timeout: null, onProgress }),
      retryDelaysMs,
      checkStop ?? (() => {}),
    );
    const exported = `${mediaFile.split('/').at(-1)}${extensionForMediaType(blob.type)}`;
    return new File([blob], recordingUploadName(storedFileName(mediaName), exported));
  };

/** A project file of the project being copied, read as a recording is. */
const fileLoader = (client, fileId, retryDelaysMs) => (checkStop, onProgress) =>
  readAgainOnBlip(
    () => client.files.download(fileId, { timeout: null, onProgress }),
    retryDelaysMs,
    checkStop ?? (() => {}),
  );

/**
 * Read `project` (a project read, as the export takes it) as the archive
 * import reads a file: `{ archive, warnings }`, the warnings being the
 * export's. Every document with a recording carries `loadMedia`, and every
 * project file `load`. Throws
 * ExportCancelled when `shouldStop` says so, and what the export throws.
 * `onProgress` hears the export's progress.
 */
export async function readProjectArchive({
  client,
  project,
  shouldStop,
  onProgress,
  retryDelaysMs = READ_RETRY_DELAYS_MS,
}) {
  // The export refuses two vocabularies of one name too, in its own words.
  // The import tells them apart by name (ruled a user error, 2026-09-17).
  const vocabs = project.vocabs || [];
  // name-ok: the archive keys a vocabulary by its name, as runExport's check.
  const twin = vocabs.find((v, i) => vocabs.findIndex((w) => w.name === v.name) !== i);
  if (twin) {
    throw new Error(
      t('Two vocabularies are named "{name}". Rename one to copy the project.', {
        name: twin.name,
      }),
    );
  }
  // The file each document an import made came from (its mark), which the
  // archive leaves out: the copy's document is marked as made from it too,
  // so a later import into the copy knows its files.
  const sources = new Map();
  const { files, warnings } = await runExport({
    client,
    project,
    preset: ARCHIVE_PRESET,
    scope: { type: 'project' },
    shouldStop,
    onProgress,
    fetchMedia: noRecording,
    fetchFile: noFile,
    zip: false,
    onDocument: (raw) => {
      const source = stampedSource(raw);
      if (source) sources.set(raw.id, source);
    },
  });
  const archive = readNativeFiles(
    Object.fromEntries(
      files.filter((f) => typeof f.data === 'string').map((f) => [f.path, f.data]),
    ),
  );
  // A copy starts with no field switched on for model training, so that it
  // does not train models of its own (ruled 2026-12-13).
  for (const fields of Object.values(archive.manifest.schema?.fields || {})) {
    for (const field of fields || []) delete field.trainModel;
  }
  if (archive.manifest.schema) delete archive.manifest.schema.trainSpeechModel;
  for (const doc of archive.documents) {
    // An archive document's id is the id of the document it was read from.
    if (doc.mediaFile) {
      doc.loadMedia = recordingLoader(client, doc.data.id, doc, retryDelaysMs);
    }
    if (sources.has(doc.data.id)) doc.importSource = sources.get(doc.data.id);
  }
  // As a file's id is the id of the file it was read from.
  for (const f of archive.files) f.load = fileLoader(client, f.id, retryDelaysMs);
  return { archive, warnings };
}

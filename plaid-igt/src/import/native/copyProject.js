// Copy project: the project's Plaid IGT archive, made in memory and imported
// as a new project by the archive import's own engine, so a copy is what an
// export of the whole project and an import of that archive would make. No
// copy path of its own and nothing in core.
//
// Two things differ from the round trip by hand, and neither changes what is
// made. The archive's files are handed over as the export wrote them, never
// zipped and unzipped. And no recording is read while the archive is made:
// each document the import makes reads its recording from the project being
// copied when its turn comes (`loadMedia`), so the tab holds one recording at
// a time, not every recording of the project.
//
// The copy holds what the export read. Edits made to the project while it
// reads are in the copy or not according to when they landed, and nothing is
// locked.

import { runExport } from '../../export/runExport.js';
import { extensionForMediaType } from '../../domain/media/mediaTypes.js';
import { readNativeFiles } from './readArchive.js';

/** The native archive as a preset, with its recordings named in it. */
const ARCHIVE_PRESET = { format: 'plaid-igt-json', options: { includeMedia: true } };

// What the export is given for a recording: nothing. Its archive still names
// the recording's file, which is how the import knows the document has one.
const noRecording = async () => ({ bytes: new Uint8Array(0), ext: '', mime: '' });

/**
 * A recording of the project being copied as the File an archive's would be:
 * its bytes, and the name the export would give it, extension and all, from
 * which the import tells what kind of recording it is.
 */
const recordingLoader = (client, documentId, mediaFile) => async () => {
  const blob = await client.documents.getMedia(documentId, { timeout: null });
  const stem = mediaFile.split('/').at(-1);
  return new File([blob], `${stem}${extensionForMediaType(blob.type)}`);
};

/**
 * Read `project` (a project read, as the export takes it) as the archive
 * import reads a file: `{ archive, warnings }`, the warnings being the
 * export's. Every document with a recording carries `loadMedia`. Throws
 * ExportCancelled when `shouldStop` says so, and what the export throws.
 * `onProgress` hears the export's progress.
 */
export async function readProjectArchive({ client, project, shouldStop, onProgress }) {
  const { files, warnings } = await runExport({
    client,
    project,
    preset: ARCHIVE_PRESET,
    scope: { type: 'project' },
    shouldStop,
    onProgress,
    fetchMedia: noRecording,
    zip: false,
  });
  const archive = readNativeFiles(
    Object.fromEntries(
      files.filter((f) => typeof f.data === 'string').map((f) => [f.path, f.data]),
    ),
  );
  for (const doc of archive.documents) {
    // An archive document's id is the id of the document it was read from.
    if (doc.mediaFile) doc.loadMedia = recordingLoader(client, doc.data.id, doc.mediaFile);
  }
  return { archive, warnings };
}

// The name a project file or a recording is kept under, as the server makes it
// from the name an upload is sent with (plaid.sql.file `sent-name`).

/**
 * `name` as the server keeps it: composed (NFC), without any folder part, each
 * control character `_`. '' for a name with nothing to see. An archive edited
 * by hand can name a file anything ("../notes.txt"), and this one rule is what
 * its import does with that.
 */
export function storedFileName(name) {
  const kept = String(name ?? '')
    .normalize('NFC')
    .split(/[\\/]/)
    .at(-1)
    .replace(/\p{Cc}/gu, '_');
  return kept.trim() ? kept : '';
}

/**
 * The name an upload sent as `name` comes to be stored under. A multipart file
 * name carries a double quote as %22 and the server reads every %22 as one, so
 * a name that holds %22 itself is stored with a quote, and only a rename gives
 * it back (import/ingest.js).
 */
export const nameAfterUpload = (name) => storedFileName(name).replaceAll('%22', '"');

/**
 * The name to send a recording under that is to be stored as `storedName`,
 * `archiveName` being its file in the archive, which ends as its type does.
 * The server tells some recordings by that ending alone (WebM, an MP3 that
 * opens with padding), so a stored name that ends otherwise ("Interview") is
 * given by a rename once the recording is up (import/ingest.js).
 */
export const recordingUploadName = (storedName, archiveName) =>
  storedName && fileEnding(storedName) === fileEnding(archiveName) ? storedName : archiveName;

/** The ending of a file name with its dot, in lower case, '' for none. */
export const fileEnding = (name) =>
  /\.[a-z0-9]{1,10}$/i.exec(String(name ?? ''))?.[0].toLowerCase() ?? '';

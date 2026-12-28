// What a failed recording upload says, in every importer that uploads one.
//
// The server answers 413 to a recording over its media limit. humanizeError's
// 413 is about a document too long to save, which is the wrong advice for a
// recording, so a 413 here names the recording and the limit instead. One
// that says the project has no room for it is humanizeError's own.

import { humanizeError, isProjectFull, statusOf } from '../../ui/lib/errors.js';
import { formatBytes } from '../utils/formatBytes.js';
import { message } from '../../messages.js';

/**
 * Why a recording did not go up, from the upload's error. `maxBytes` is the
 * server's media limit (null when it is not known), named on a 413. The
 * app's mediaUploadFailure (plaid-igt's import/mediaUpload.js) reads it from
 * the server. `me` is the person it is worded for (humanizeError).
 */
export function mediaUploadReason(err, maxBytes, me = null) {
  if (statusOf(err) !== 413 || isProjectFull(err)) return humanizeError(err, undefined, { me });
  return maxBytes
    ? message('The recording is over the {size} limit.', { size: formatBytes(maxBytes) })
    : message('The recording is over the size limit.');
}

/** Why a project file did not go up, as mediaUploadReason says it of a recording. */
export function fileUploadReason(err, maxBytes, me = null) {
  if (statusOf(err) !== 413 || isProjectFull(err)) return humanizeError(err, undefined, { me });
  return maxBytes
    ? message('The file is over the {size} limit.', { size: formatBytes(maxBytes) })
    : message('The file is over the size limit.');
}

/** The failure of a project file that did not go up, for `reason`. */
export const fileFailedNote = (name, reason) =>
  message('"{name}": file not added. {reason}', { name, reason });

/** The warning for a document whose recording did not go up, for `reason`. */
export const mediaFailedNote = (name, reason) =>
  message(
    '"{name}": media upload failed. {reason} Upload the recording on the document\'s Media tab.',
    {
      name,
      reason,
    },
  );

// What a failed recording upload says, in every importer that uploads one.
//
// The server answers 413 to a recording over its media limit. humanizeError's
// 413 is about a document too long to save, which is the wrong advice for a
// recording, so a 413 here names the recording and the limit instead.

import { humanizeError, statusOf } from '../../ui/lib/errors.js';
import { formatBytes } from '../utils/formatBytes.js';
import { message } from '../../messages.js';

export async function mediaUploadFailure(client, err) {
  if (statusOf(err) !== 413) return humanizeError(err);
  let max = null;
  try {
    max = (await client.server.limits())?.mediaFileBytes ?? null;
  } catch {
    // The limit is only for the wording.
  }
  return max
    ? message('The recording is over the {size} limit.', { size: formatBytes(max) })
    : message('The recording is over the size limit.');
}

/** The warning for a document whose recording did not go up, for `reason`. */
export const mediaFailedNote = (name, reason) =>
  message(
    '"{name}": media upload failed. {reason} Upload the recording on the document\'s Media tab.',
    {
      name,
      reason,
    },
  );

// Moved to plaid-convert/src/igt/import/mediaUpload.js, but for the read of
// the server's upload limit, which is the app's.
import { isProjectFull, statusOf } from '../../../plaid-convert/src/ui/lib/errors.js';
import { signedInAs } from '../../../plaid-ui/src/lib/signedIn.js';
import {
  fileUploadReason,
  mediaUploadReason,
} from '../../../plaid-convert/src/igt/import/mediaUpload.js';

export * from '../../../plaid-convert/src/igt/import/mediaUpload.js';

/** Why a recording did not go up, with the server's limit read on a 413. */
export const mediaUploadFailure = (client, err) => failure(client, err, mediaUploadReason);

/** Why a project file did not go up, the same way. */
export const fileUploadFailure = (client, err) => failure(client, err, fileUploadReason);

async function failure(client, err, reasonOf) {
  let max = null;
  if (statusOf(err) === 413 && !isProjectFull(err)) {
    try {
      max = (await client.server.limits())?.mediaFileBytes ?? null;
    } catch {
      // The limit is only for the wording.
    }
  }
  return reasonOf(err, max, signedInAs());
}

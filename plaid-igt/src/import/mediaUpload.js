// Moved to plaid-convert/src/igt/import/mediaUpload.js, but for the read of
// the server's upload limit, which is the app's.
import { statusOf } from '../../../plaid-convert/src/ui/lib/errors.js';
import { signedInAs } from '../../../plaid-ui/src/lib/signedIn.js';
import { mediaUploadReason } from '../../../plaid-convert/src/igt/import/mediaUpload.js';

export * from '../../../plaid-convert/src/igt/import/mediaUpload.js';

/** Why a recording did not go up, with the server's limit read on a 413. */
export async function mediaUploadFailure(client, err) {
  let max = null;
  if (statusOf(err) === 413) {
    try {
      max = (await client.server.limits())?.mediaFileBytes ?? null;
    } catch {
      // The limit is only for the wording.
    }
  }
  return mediaUploadReason(err, max, signedInAs());
}

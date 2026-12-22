import { useMemo } from 'react';
import { authService } from '../services/auth.js';

// The client an open document is read and written through: one of its own, in
// strict mode for that document from its first read to its last write. Every
// write carries the version of the document it was made on, and the server
// refuses (409) one made on a document someone else has changed since.
//
// Of the document's own, never the session's: strict mode is one setting on
// the client, and edits go on being sent after the reader has left the tab,
// or the document, they were made on. Turned off (or to another document) by
// the next screen, the check would be gone from the edits still waiting, and
// one of them could replace what someone else stored with nothing said.
//
// A batch claims one version for the whole of it, on its first write, so it
// is never refused for what its own first write changed.
//
// The session makes it, on the session's token (services/auth.js). The token
// in localStorage belongs to whichever tab signed in last, which may be
// another user, so it is never read here.
export function useDocumentClient(documentId) {
  const session = authService.getClient();
  return useMemo(() => {
    if (!session || !documentId) return null;
    const client = authService.newClient();
    client.enterStrictMode(documentId);
    return client;
  }, [session, documentId]);
}

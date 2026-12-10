// Moved to plaid-convert/src/igt/import/stamps.js, but for the reads of a
// project's documents from a server, which are the app's.
import { priorImportsIn } from '../../../plaid-convert/src/igt/import/stamps.js';

export * from '../../../plaid-convert/src/igt/import/stamps.js';

/**
 * What an earlier import left in the project, keyed by source id. One read
 * per document, since the listing carries no metadata.
 *
 * @returns {{find: (sourceId: string) => object|null}}
 */
export async function priorImports(client, projectId) {
  const listed = await client.projects.listDocuments(projectId);
  const docs = await Promise.all(listed.map((d) => client.documents.get(d.id)));
  return priorImportsIn(docs);
}

/**
 * Read the listing again after a run, through `setPrior`. It is cleared
 * first, so a run started before the new listing lands reads it itself
 * rather than plan from the one before this run.
 */
export function rereadPriorImports(client, projectId, setPrior) {
  setPrior(null);
  return priorImports(client, projectId)
    .then(setPrior)
    .catch((err) => console.error('Could not read what is already imported:', err));
}

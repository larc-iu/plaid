// A search pattern compiled for a project, with what that takes from the
// server: its limits, and the entries the pattern names by id.

import { statusOf } from '@ui/lib/errors.js';
import { compileSearch, entryIdsIn, searchTarget } from '@/search/index.js';

/** The entries a pattern names by id that are in the project's lexicons. */
const namedEntries = async (client, project, pattern) => {
  const lexicons = new Set((project.vocabs || []).map((v) => v.id));
  const found = await Promise.all(
    entryIdsIn(pattern).map((id) =>
      client.vocabItems.get(id).catch((err) => {
        // A text that is no id, or the id of no entry this person can read.
        if ([400, 403, 404].includes(statusOf(err))) return null;
        throw err;
      }),
    ),
  );
  return found.filter((item) => item && lexicons.has(item.layer));
};

/** The plan for a pattern in this project (compileSearch). Throws a
 * SearchPatternError. */
export async function compilePattern(client, project, layerInfo, pattern, options = {}) {
  const [limits, entries] = await Promise.all([
    client.server.limits(),
    namedEntries(client, project, pattern),
  ]);
  const target = { ...searchTarget(project, layerInfo), entries };
  return compileSearch(pattern, target, { limits, ...options });
}

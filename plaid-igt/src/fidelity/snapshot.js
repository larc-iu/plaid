// A project's whole server state as one id-free, canonically ordered value,
// read from a server: `snapshotProject` reads a project whole
// (domain/readProject.js) and snapshots it as snapshotReads.js snapshots a
// project held in memory, whose functions are re-exported here.

import { readProject } from '../domain/readProject.js';
import { snapshotOfReads } from './snapshotReads.js';

export * from './snapshotReads.js';

/**
 * Snapshot one project. `media: false` skips downloading recordings (their
 * presence is still recorded).
 */
export async function snapshotProject(client, projectId, { media = true } = {}) {
  // Each recording is hashed as it is read and its bytes let go.
  const reads = await readProject(client, projectId, { media: media ? 'digest' : false });
  return snapshotOfReads(reads, { media });
}

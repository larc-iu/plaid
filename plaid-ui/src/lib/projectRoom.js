// Whether a project has room for one more file, asked before the file is sent,
// so that nobody waits for an upload the server will refuse.

/**
 * The refusal the server would answer to `size` more bytes in the project, as
 * the error an upload throws (isProjectFull), or null when they fit. The
 * project is read each time: other people add files too. Null as well when it
 * cannot be read, and the server then decides.
 */
export async function projectFullError(client, projectId, size) {
  let usage;
  try {
    usage = (await client.projects.get(projectId)).fileUsage;
  } catch {
    return null;
  }
  if (usage?.maxBytes == null || usage.usedBytes + size <= usage.maxBytes) return null;
  return Object.assign(new Error('No room for the file in the project'), {
    status: 413,
    responseData: {
      'project-full': true,
      'project-max-bytes': usage.maxBytes,
      'project-used-bytes': usage.usedBytes,
      size,
    },
  });
}

// What the Model server tab's status line reads of a server's `host` answer,
// and the ids of the sections it scrolls to.

/**
 * How the last pass stands: `running`, `finished`, `failed` or `stopped`. One
 * with no end that no pass holds the lock for was stopped (killed).
 */
export const passState = (host) => {
  const pass = host.lastPass;
  if (!pass) return null;
  if (!pass.finishedAt) return host.passRunning ? 'running' : 'stopped';
  return pass.ended || 'finished';
};

/** The problems the status line counts: all but a connection that came back. */
export const problemsOf = (host) => host.problems.filter((p) => p.kind !== 'reconnected');

/** How many requests failed since the server started. */
export const failedRequests = (host) => host.tasks.reduce((sum, e) => sum + e.failed, 0);

/** The id of a section of a server's view, for the status line to scroll to. */
export const sectionId = (server, section) => `model-server-${server}-${section}`;

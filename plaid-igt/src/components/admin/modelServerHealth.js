// What the Model server tab's status line reads of a server's `host` answer,
// and the ids of the sections it scrolls to. The line looks at a fixed
// window, the last hour, so that a fault long over does not stay on it.
// The tables below it show everything since the server started.

/** The window the status line looks at. */
const HOUR_MS = 60 * 60 * 1000;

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

/** How many trainings failed in a last pass that finished, else 0. */
export const passFailures = (host) =>
  passState(host) === 'finished' ? host.lastPass.failed || 0 : 0;

/**
 * The problems the status line counts: those found or happening in the last
 * hour, a connection that came back aside. A fault that stands is found at
 * every check, so it stays counted while it stands.
 */
export const recentProblems = (host, now = Date.now()) =>
  host.problems.filter(
    (p) => p.kind !== 'reconnected' && p.lastAt && Date.parse(p.lastAt) >= now - HOUR_MS,
  );

/** The id of a section of a server's view, for the status line to scroll to. */
export const sectionId = (server, section) => `model-server-${server}-${section}`;

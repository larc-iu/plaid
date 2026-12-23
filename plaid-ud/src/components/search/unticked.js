// The sentences a person left out of a rewrite preview, kept in this tab's
// storage while the preview is not on screen: opening a sentence from it, or a
// reload, previews the same request again (`?q=`), and the sentences come back
// left out. One preview is kept a project.
const keyOf = (projectId) => `plaid-ud:unticked:${projectId}`;

/** The keys of the rows that could be applied and are not ticked. */
export const untickedOf = (plan, selected) =>
  new Set(plan.rows.filter((r) => !r.error && !selected.has(r.key)).map((r) => r.key));

export function writeUnticked(projectId, text, keys) {
  try {
    if (keys.size)
      sessionStorage.setItem(keyOf(projectId), JSON.stringify({ text, keys: [...keys] }));
    else sessionStorage.removeItem(keyOf(projectId));
  } catch {
    // Storage is off or full: the preview comes back all ticked.
  }
}

/** The sentences left out of the preview of `text`, if that was the last one. */
export function readUnticked(projectId, text) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(keyOf(projectId)));
    return new Set(kept?.text === text ? kept.keys : []);
  } catch {
    return new Set();
  }
}

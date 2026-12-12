import { authService } from '../services/auth.js';

// Which build of the apps this page runs, and which one the server serves.
//
// `bb build` (bb/pipeline.clj) builds every app with VITE_PLAID_BUILD set to
// the commit it builds from, and writes the same commit into the jar's
// version.edn, which /health reports as `commit`. A page left open over a
// deploy still runs the old bundle, so the two then differ. Both are absent in
// a run from source (the dev server, a jar built outside git), and nothing is
// compared there. Two builds of one commit share it, so a build from a tree
// with uncommitted changes is not told apart from its commit's.

/** The commit this page was built from, null outside `bb build`. */
export const PAGE_BUILD = import.meta.env.VITE_PLAID_BUILD || null;

/** Whether the server serves a build other than the page's. Unknown is no. */
export const isNewBuild = (pageBuild, serverBuild) =>
  !!pageBuild && !!serverBuild && pageBuild !== serverBuild;

/** The commit the server says it was built from, null when it says none. */
export const serverBuild = async () => (await authService.health())?.commit ?? null;

// The account this page is signed in as (auth.js keeps it), or null where
// there is none or no storage (plain node). Read here rather than through
// the auth service, so the import runs and the error wording can ask without
// pulling it in.
export const signedInAs = () => {
  try {
    return globalThis.localStorage?.getItem('userId') || null;
  } catch {
    return null;
  }
};

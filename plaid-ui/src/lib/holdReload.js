// Long operations that a reload would kill, which the new-version dialog
// (NewVersionDialog) waits for as it waits for writes on their way: a media
// upload or its conversion, a per-speaker mix, a run on the document's banner
// (speech detection), an assistant turn, an export, an import.
//
// An operation calls `holdReload()` as it starts and the release it answers as
// it ends, whichever way it ends. The release may be called more than once.
// Nothing else: no name, no progress, no timeout. A hold that is never let go
// keeps the dialog away until the page is reloaded by hand.

let held = 0;

/** Hold the new-version dialog off until the release is called. */
export const holdReload = () => {
  held += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held -= 1;
  };
};

/** Whether any operation holds the dialog off right now. */
export const reloadHeld = () => held > 0;

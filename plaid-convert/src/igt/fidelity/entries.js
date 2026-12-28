// What the loss lists (formats/) write their entries with: the kinds of loss,
// the ruling several of them cite, and the entries two lists word the same.
// Not in formats/, where every file is a format's list. Relative imports only,
// with their .js: plain node runs these files.

// A loss the 2026-09-17 ruling accepts as a wart: whatever the import gives back
// passes, so the comparison takes it out of both sides (expect/index.js).
export const PARITY_RULING =
  'user, 2026-09-17: only the native archive must round-trip, and a loss in another format is a wart to record, not a bug to chase';

export const inherent = (why) => ({ carried: false, kind: 'inherent', why });
export const foreign = (why) => ({ carried: false, kind: 'foreign', why });
export const ruled = (why, ruling) => ({ carried: false, kind: 'ruled', why, ruling });
/** A loss PARITY_RULING accepts. */
export const wart = (why) => ({
  carried: false,
  kind: 'ruled',
  why,
  ruling: PARITY_RULING,
  wart: true,
});

export const COMMENTS = ruled(
  'Comments go into no interchange format, only the native archive.',
  'plaid_comments.md, ruled out 2026-08-31 in commit 87cb70e3. A non-native preset says so in ExportPresetEditor.jsx: "Comments left on a document (the Comments tab) are not exported." runExport.js loads comments for the native archive only.',
);
export const GUIDELINES = ruled(
  'Guidelines go into the native archive only.',
  'runExport.js: "The project\'s annotation manual, on the same terms as comments: the native archive only." plaid_guidelines.md, 2026-09-15.',
);
export const FILES = ruled(
  'Project files go into the native archive only.',
  'The project files contract, 2026-12-27, section 7: "Every other format carries none."',
);

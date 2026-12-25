// Core's limits that an import plans by, in one place: the served limits
// (served/server.js, served/limits.js) and the importers read them here.
//
// Relative imports only: the converter runs this from plain node.

/**
 * The longest string core stores as a value (a document's metadata, a
 * field's value), in UTF-16 units as core counts with `count`
 * (`plaid.sql.metadata/max-metadata-string-length`).
 */
export const METADATA_STRING_LENGTH = 10240;

/**
 * The most keys a metadata map holds, counted at every level of nesting
 * (`plaid.sql.metadata/max-metadata-key-count`).
 */
export const METADATA_KEY_COUNT = 500;

/** How deep a metadata map nests (`plaid.sql.metadata/max-metadata-depth`). */
export const METADATA_DEPTH = 10;

/** The size of a whole metadata map (`plaid.sql.metadata/max-metadata-total-bytes`). */
export const METADATA_TOTAL_BYTES = 1048576;

/** The longest comment body (`plaid.sql.comment/max-body-length`). */
export const COMMENT_BODY_LENGTH = 10000;

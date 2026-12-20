// Core's limits that an import plans by, in one place: the served limits
// (served/server.js, served/limits.js) and the ELAN build read them here.
//
// Relative imports only: the converter runs this from plain node.

/**
 * The longest string core stores as a value (a document's metadata, a
 * field's value), in UTF-16 units as core counts with `count`
 * (`plaid.sql.metadata/max-metadata-string-length`).
 */
export const METADATA_STRING_LENGTH = 10240;

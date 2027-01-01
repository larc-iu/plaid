// What a project's documents hold in some of their metadata fields, for the
// document list. The listing itself carries no metadata, so this is one query
// for the whole project, whatever the number of fields: a row per document,
// each field a group key.

// A field reference is split on ".", so a period in the name (an imported field
// may hold one) is escaped.
const metadataPath = (name) => `?d.metadata.${name.replaceAll('.', '\\.')}`;

const documentFieldsQuery = (projectId, names) => ({
  scope: { projectIds: [projectId] },
  where: [['document', '?d', {}]],
  return: { group: ['?d', ...names.map(metadataPath)], aggregates: [['count']] },
});

/**
 * `{documentId: [value, ...]}`, each document's values in the order of `names`,
 * as text. A field the document has no value in, or an empty one, is ''.
 */
export const documentFieldValues = async (client, projectId, names) => {
  const res = await client.query(documentFieldsQuery(projectId, names));
  return Object.fromEntries(
    (res?.results || []).map(([id, ...rest]) => [
      id,
      names.map((_, i) => (rest[i] === null || rest[i] === undefined ? '' : String(rest[i]))),
    ]),
  );
};

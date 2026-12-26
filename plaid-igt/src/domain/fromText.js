// Which text a lexicon was opened from, kept in its address (`?from=`), so the
// way back survives a reload and holds in a new tab. The value is
// `<project>.<document>.<sentence>`, the sentence left out where there is none.
export const FROM_PARAM = 'from';

const ID = /^[\w-]+$/;

/** The value for a place in a text, or null when it names no document. */
export const fromTextValue = ({ projectId, documentId, sentenceId } = {}) =>
  projectId && documentId ? [projectId, documentId, sentenceId].filter(Boolean).join('.') : null;

/** `{projectId, documentId, sentenceId}` read back, or null for anything else. */
export const readFromText = (value) => {
  const ids = (value || '').split('.');
  if (ids.length < 2 || ids.length > 3 || !ids.every((id) => ID.test(id))) return null;
  const [projectId, documentId, sentenceId = null] = ids;
  return { projectId, documentId, sentenceId };
};

/** `href` with the value on it, or as it is for a value of null. */
export const withFromText = (href, value) =>
  value
    ? `${href}${href.includes('?') ? '&' : '?'}${FROM_PARAM}=${encodeURIComponent(value)}`
    : href;

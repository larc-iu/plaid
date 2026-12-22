// The History labels of Bulk Edit (Respell, a field's Replace or Clear) and of
// a vocabulary's Replace. Saved plain: History draws each value in a <bdi>
// where it shows it (plaid-ui IsolatedLabel), and nothing invisible is stored
// (REV-G4-R2-2).

export const respellLabel = (find, repl) => `Respell “${find}” → “${repl}”`;

// A long text is cut as the label of a cell edit cuts it.
const cut = (text) => {
  const chars = [...text];
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text;
};

// `change` is Bulk Edit's: an `action`, with the text it finds and the
// replacement (an empty one clears), or the value it sets.
export const fieldApplyLabel = ({ action, find, repl, value }, target) => {
  if (action === 'set') return `Set ${target} to “${cut(value)}”`;
  if (action === 'clear') return `Clear ${target}`;
  return repl === ''
    ? `Clear “${cut(find)}” in ${target}`
    : `Replace “${cut(find)}” → “${cut(repl)}” in ${target}`;
};

export const replaceLabel = ({ filling, find, repl, field, vocabularyName }) =>
  filling
    ? `Set ${field} to “${repl}” where empty in ${vocabularyName || 'vocabulary'}`
    : `Replace “${find}” → “${repl}” in ${field} of ${vocabularyName || 'vocabulary'}`;

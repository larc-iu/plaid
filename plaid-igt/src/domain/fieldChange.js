import { fieldKey, fieldNameLang } from './fieldNames.js';
import { storedIgnoredTokens } from './igtConfig.js';
import { proposeLexiconField } from './lexiconField.js';
import { proposeSentenceRole } from './sentenceRole.js';

// A field added to the table, named `name` (composed and trimmed) at `scope`.
// A name like "Gloss (nl)" proposes its language, a name like "Gloss" its
// Lexicon field out of `lexiconChoices` (lexiconFieldChoices), and a name
// like "Translation" a sentence field's role, once. The record is what
// counts. The Fields settings and an assistant plan of new fields
// (domain/fieldPlan.js) both add a field this way.
export const newProjectField = ({ name, scope, lexiconChoices }) => {
  const lang = fieldNameLang(name);
  return {
    name,
    scope,
    isCustom: true,
    tagset: null,
    lang,
    lexiconField: proposeLexiconField({ name, scope, lang }, lexiconChoices),
    ...(scope === 'Sentence' ? { sentenceRole: proposeSentenceRole(name) } : {}),
  };
};

// What one save changes: the table after the user's edit (`fields`,
// `ignoredTokens`) against the table before it (`previous`).
export const fieldChange = ({ fields, ignoredTokens, previous }) => {
  const before = new Map(previous.fields.map((f) => [fieldKey(f), f]));
  const after = new Set(fields.map(fieldKey));
  const was = (f) => before.get(fieldKey(f));
  return {
    added: fields.filter((f) => !was(f)),
    removed: [...before.values()].filter((f) => !after.has(fieldKey(f))),
    tagset: fields.filter((f) => !was(f) || (was(f).tagset ?? null) !== (f.tagset ?? null)),
    lang: fields.filter((f) => !was(f) || (was(f).lang || null) !== (f.lang || null)),
    lexiconField: fields.filter(
      (f) => !was(f) || (was(f).lexiconField || null) !== (f.lexiconField || null),
    ),
    sentenceRole: fields.filter(
      (f) => !was(f) || (was(f).sentenceRole || null) !== (f.sentenceRole || null),
    ),
    language: fields.filter((f) => !was(f) || (was(f).language || null) !== (f.language || null)),
    inList: fields.filter((f) => !!was(f)?.inList !== !!f.inList),
    ignoredTokens:
      JSON.stringify(storedIgnoredTokens(previous.ignoredTokens)) !==
      JSON.stringify(storedIgnoredTokens(ignoredTokens)),
  };
};

// A lexicon's new entry field, as its Fields table adds one
// (VocabularyDetail.jsx) and as an assistant plan of new fields writes one on
// approval (fieldPlan.js): one rule for both.
import { ENTRY_ROLES, isReservedFieldName, newVocabField } from './vocabFields.js';
import { proposeEntryRole } from './entryRole.js';
import { statusFieldKey } from './vocabDictionary.js';
import { sameNameIgnoringCase } from './nameMatch.js';
import { t } from '@ui/lib/i18n.js';

/**
 * Why a field named `name` (trimmed) cannot join `fields` (normalized, as
 * normalizeVocabFields gives them): {message, title}, or null when it can.
 */
export const vocabFieldRefusal = (fields, name) => {
  if (!name) return { message: t('Field name cannot be empty'), title: t('Invalid field name') };
  if (isReservedFieldName(name)) {
    return {
      message: t('Field name "{name}" is reserved and cannot be used', { name }),
      title: t('Reserved field name'),
    };
  }
  if ((fields || []).some((f) => sameNameIgnoringCase(f.name, name))) {
    return {
      message: t('A field with this name already exists'),
      title: t('Duplicate field name'),
    };
  }
  return null;
};

/**
 * `fields` with a new field named `name` after them. Its name may propose a
 * role, once (proposeEntryRole), but never a second Status field.
 */
export const withVocabField = (fields, name) => {
  const proposed = proposeEntryRole(name);
  const status = statusFieldKey(fields);
  return [
    ...fields,
    { ...newVocabField(name), role: status && proposed === ENTRY_ROLES.STATUS ? null : proposed },
  ];
};

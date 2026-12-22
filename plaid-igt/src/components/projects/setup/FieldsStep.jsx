import { tx } from '@ui/lib/i18n.js';
import { useEffect, useRef } from 'react';
import { Badge } from '@ui/components/ui/badge';
import { FieldsManager } from '../settings/FieldsManager.jsx';
import { SENTENCE_ROLES, defaultIgnoredTokensSetup } from '@/domain/igtConfig';
import { scopeBadgeClass } from '@/domain/scopeColors';

export const FieldsStep = ({ data, onDataChange }) => {
  // Seed defaults once, in an effect (NOT during render — calling the parent's
  // onDataChange mid-render warns "Cannot update a component while rendering a
  // different component"). Ref-guarded so it fires at most once.
  const didSeedRef = useRef(false);
  useEffect(() => {
    if (didSeedRef.current || data?.fields) return;
    didSeedRef.current = true;
    onDataChange({
      // The same field set a FieldWorks import produces (import/flex/
      // config.js deriveImportConfig), so a blank project and an
      // imported one look alike and services that write morpheme glosses
      // (Auto-analyze) have their field from the start.
      // i18n-ignore: default field names, stored in the project
      fields: [
        { name: 'Gloss', scope: 'Word', isCustom: false, lexiconField: 'gloss' },
        { name: 'POS', scope: 'Word', isCustom: false, lexiconField: 'pos' },
        { name: 'Gloss', scope: 'Morpheme', isCustom: false, lexiconField: 'gloss' },
        { name: 'POS', scope: 'Morpheme', isCustom: false, lexiconField: 'pos' },
        {
          name: 'Translation', // i18n-ignore: a default field name, stored
          scope: 'Sentence',
          isCustom: false,
          sentenceRole: SENTENCE_ROLES.TRANSLATION,
        },
        {
          name: 'Literal Translation', // i18n-ignore: a default field name, stored
          scope: 'Sentence',
          isCustom: false,
          sentenceRole: SENTENCE_ROLES.LITERAL_TRANSLATION,
        },
        { name: 'Note', scope: 'Sentence', isCustom: false, sentenceRole: SENTENCE_ROLES.NOTE },
      ],
      ignoredTokens: defaultIgnoredTokensSetup(),
    });
  }, [data, onDataChange]);

  // Handle saving changes - interface with parent's onDataChange
  const handleSaveChanges = async (newData) => {
    onDataChange(newData);
  };

  return (
    <div className="flex flex-col gap-8">
      {/* Explanatory header. A <div> (not <p>) because Badge renders a <div>,
          which is invalid DOM nesting inside a <p>. */}
      <div>
        <div className="text-sm">
          {tx(
            'Configure annotation fields for your project. <word>Word</word> scope fields apply to words, <morpheme>Morpheme</morpheme> scope fields apply to morphemes, and <sentence>Sentence</sentence> scope fields apply to entire sentences.',
            {
              word: (c) => (
                <Badge variant="secondary" className={scopeBadgeClass('Word')}>
                  {c}
                </Badge>
              ),
              morpheme: (c) => (
                <Badge variant="secondary" className={scopeBadgeClass('Morpheme')}>
                  {c}
                </Badge>
              ),
              sentence: (c) => (
                <Badge variant="secondary" className={scopeBadgeClass('Sentence')}>
                  {c}
                </Badge>
              ),
            },
          )}
        </div>
        {/* The Language column had no label, tooltip, placeholder or help, and
            the only mention of it was in the guide's Exporting section, 500
            lines away under a heading nobody opens while setting up. Seven
            fields went out blank. */}
        <p className="mt-2 text-sm text-muted-foreground">
          {tx(
            'Every field listed here is created. <strong>Language</strong> is the language the field’s values are written in, such as <code>eng</code> for glosses in English. <strong>Lexicon field</strong> is the field of a vocabulary entry that holds the same value.',
            { strong: (c) => <strong>{c}</strong>, code: (c) => <code>{c}</code> },
          )}
        </p>
      </div>

      {/* Use the reusable manager component */}
      <FieldsManager initialData={data} onSaveChanges={handleSaveChanges} showTitle={true} />
    </div>
  );
};

// Validation function for this step
FieldsStep.isValid = (data) => {
  // Must have at least one annotation field
  return data?.fields && data.fields.length > 0;
};

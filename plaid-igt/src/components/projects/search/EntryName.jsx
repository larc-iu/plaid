import { FormLabel } from '@/components/vocabularies/FormLabel.jsx';

/** An entry of readEntryNames: its form, its number and, where another
 * vocabulary has an entry spelled the same, its own. */
export const EntryName = ({ entry }) => (
  <>
    <FormLabel form={entry.form} index={entry.number} />
    {entry.vocab && (
      <span className="text-muted-foreground">
        {' ('}
        <bdi>{entry.vocab}</bdi>
        {')'}
      </span>
    )}
  </>
);

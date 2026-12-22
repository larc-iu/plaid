import { FormLabel } from '@/components/vocabularies/FormLabel.jsx';
import { tx } from '@ui/lib/i18n.js';

/** An entry of readEntryNames: its form, its number and, where another goes by
 * the same ones, its vocabulary or the headword it is a sense of. */
export const EntryName = ({ entry: { form, number, vocab, headword } }) => (
  <>
    <FormLabel form={form} index={number} />
    {(vocab || headword) && (
      <span className="text-muted-foreground">
        {' ('}
        {vocab && <bdi>{vocab}</bdi>}
        {vocab && headword && ', '}
        {headword &&
          tx('sense of {headword}', { headword: <bdi className="font-text">{headword}</bdi> })}
        {')'}
      </span>
    )}
  </>
);

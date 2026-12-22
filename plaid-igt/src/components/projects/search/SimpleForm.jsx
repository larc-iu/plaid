import { Button } from '@ui/components/ui/button';
import { SearchInput } from '@ui/components/shared/list-search';
import { isEnter } from '@ui/lib/chords.js';
import { MatchSelects } from './MatchSelects.jsx';

/** The one-row form that writes a pattern for Bulk Edit. `form` is
 * useSimpleForm's, `onSubmit` runs on Enter and on the button, which reads
 * `submitLabel`. `placeholder` is the empty box's. */
export const SimpleForm = ({ form, onSubmit, submitLabel, placeholder, disabled = false }) => (
  <div className="flex flex-wrap items-end gap-2">
    <SearchInput
      className="min-w-64 flex-1"
      placeholder={placeholder}
      // A pattern is a format and reads one way. A plain search is
      // whatever was typed into it.
      dir={form.matchType === 'regex' ? 'ltr' : 'auto'}
      value={form.text}
      onChange={form.setText}
      onKeyDown={(e) => {
        if (isEnter(e)) onSubmit();
      }}
    />
    <MatchSelects
      domains={form.domains}
      matchType={form.matchType}
      onMatchType={form.setMatchType}
      domain={form.domain}
      onDomainId={form.setDomainId}
    />
    <Button onClick={onSubmit} disabled={disabled || !form.filled}>
      {submitLabel}
    </Button>
  </div>
);

import { useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { t } from '@ui/lib/i18n.js';

/** The name of a saved search, typed in a line: Enter to save, Esc to cancel. */
export const SearchNameForm = ({ name: initial = '', onSave, onCancel }) => {
  const [name, setName] = useState(initial);
  return (
    <form
      className="flex max-w-full flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <Input
        autoFocus
        aria-label={t('Search name')}
        placeholder={t('Name')}
        value={name}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setName(e.target.value)}
        className="h-8 w-44 bg-background sm:w-64"
      />
      <Button type="submit" size="sm" disabled={!name.trim()}>
        {t('Save')}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={onCancel}>
        {t('Cancel')}
      </Button>
    </form>
  );
};

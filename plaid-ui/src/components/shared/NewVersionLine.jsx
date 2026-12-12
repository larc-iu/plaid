import { RotateCcw } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { useNewVersion } from '../../hooks/useNewVersion.js';
import { t } from '../../lib/i18n.js';

// In the header band, left of the bell, once the server serves a newer build
// than the page runs (useNewVersion). It stays until the page is reloaded, and
// covers nothing: the band is there on every page. Reload is the page's own,
// so what is unsaved gets the browser's question first.
//
// The sentence beside Reload, in the dashed line the not-loaded part shows
// (RetryLine), from `lg` up. Below that the band has room for the button only,
// which then carries the sentence as its name and title. A fixed breakpoint,
// so the band's own links are never pushed off and it never wraps.
export const NewVersionLine = (props) => {
  const isNew = useNewVersion(props);
  if (!isNew) return null;
  const sentence = t('A new version of Plaid is available.');
  const reload = () => window.location.reload();
  return (
    <div role="status" className="flex shrink-0 items-center">
      <div className="hidden items-center gap-2 rounded-lg border border-dashed py-0.5 pl-3 pr-0.5 text-sm text-muted-foreground lg:flex">
        <span className="whitespace-nowrap">{sentence}</span>
        <Button type="button" size="sm" variant="outline" onClick={reload}>
          <RotateCcw className="h-4 w-4" /> {t('Reload')}
        </Button>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="lg:hidden"
        onClick={reload}
        title={sentence}
        aria-label={sentence}
      >
        <RotateCcw className="h-4 w-4" /> {t('Reload')}
      </Button>
    </div>
  );
};

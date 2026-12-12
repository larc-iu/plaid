import { RetryLine } from '../assistant/RetryLine.jsx';
import { useNewVersion } from '../../hooks/useNewVersion.js';
import { t } from '../../lib/i18n.js';

// A line at the foot of the window, over the page so nothing below moves,
// once the server serves a newer build than the page runs (useNewVersion). It
// stays until the page is reloaded, and only Reload acts on it: the page's own
// reload, so what is unsaved gets the browser's question first. Left of the
// window, clear of the toasts and the assistant, and of a document's History
// drawer when one is open.
export const NewVersionLine = (props) => {
  const isNew = useNewVersion(props);
  if (!isNew) return null;
  return (
    <div
      role="status"
      className="fixed bottom-4 left-[calc(var(--plaid-history-width,0px)+1rem)] z-40 max-w-md rounded-lg bg-background shadow-sm"
    >
      <RetryLine
        note={t('A new version of Plaid is available.')}
        label={t('Reload')}
        onRetry={() => window.location.reload()}
      />
    </div>
  );
};

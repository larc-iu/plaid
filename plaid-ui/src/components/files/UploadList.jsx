import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '../ui/button.jsx';
import { Progress } from '../ui/progress.jsx';
import { t } from '../../lib/i18n.js';
import { fileSize } from '../assistant/attachments.js';

const UploadRow = ({ item, uploads }) => {
  const { key, file, state, loaded, processing } = item;
  const { name, size } = file;
  if (state === 'failed') {
    return (
      <li
        className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm"
        data-upload={key}
      >
        <span dir="auto" role="alert" className="min-w-0 flex-1 break-words text-destructive">
          {item.reason}
        </span>
        {!item.final && (
          <Button type="button" variant="outline" size="sm" onClick={() => uploads.retry(key)}>
            {t('Retry')}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={() => uploads.remove(key)}>
          {t('Remove')}
        </Button>
      </li>
    );
  }
  const sending = state === 'sending';
  return (
    <li className="flex flex-wrap items-center gap-3 border-b px-3 py-2 text-sm" data-upload={key}>
      <span dir="auto" className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      {sending && (
        <Progress
          className="w-20 sm:w-40"
          value={processing ? undefined : (loaded / size) * 100}
          label={t('Upload progress')}
        />
      )}
      <span className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
        {!sending
          ? t('Waiting')
          : processing
            ? t('Processing…')
            : t('{sent} of {total}', { sent: fileSize(loaded) || '0', total: fileSize(size) })}
      </span>
      {/* Once every byte is up, the server stores the file whatever happens
          here. */}
      {!processing && (
        <Button type="button" variant="outline" size="sm" onClick={() => uploads.remove(key)}>
          {t('Cancel')}
        </Button>
      )}
    </li>
  );
};

/**
 * The files on their way to the project (fileUploads.js), at the top of the
 * Files table, with Cancel, Retry and Remove. `focusElsewhere()` takes the
 * keyboard when the button that had it is gone and the list has no other.
 */
export const UploadList = ({ uploads, focusElsewhere }) => {
  const items = useSyncExternalStore(uploads.subscribe, uploads.snapshot);
  const list = useRef(null);
  // Whether the keyboard was in the list when it was last heard of.
  const inside = useRef(false);
  useLayoutEffect(() => {
    if (!inside.current || document.activeElement !== document.body) return;
    const button = list.current?.querySelector('button');
    if (button) button.focus();
    else {
      inside.current = false;
      focusElsewhere();
    }
  }, [items, focusElsewhere]);

  if (!items.length) return null;
  return (
    <ul
      ref={list}
      aria-label={t('Uploads')}
      className="max-h-80 overflow-y-auto"
      onFocus={() => {
        inside.current = true;
      }}
      // Said by React for a real move only, never for a button taken away.
      onBlur={() => {
        inside.current = false;
      }}
    >
      {items.map((item) => (
        <UploadRow key={item.key} item={item} uploads={uploads} />
      ))}
    </ul>
  );
};

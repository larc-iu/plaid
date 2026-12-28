import { useSyncExternalStore } from 'react';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.jsx';
import { humanizeError } from '../../lib/errors.js';
import { dismissToast, notifyError, notifySuccess } from '../../lib/notify.js';
import { t, tx } from '../../lib/i18n.js';
import { appRoutes } from '../../lib/uiConfig.js';
import { isPdf } from '../assistant/attachments.js';
import { fileUploads } from './fileUploads.js';

const KEPT_MS = 10_000;

const sayKept = (name, id, projectId) =>
  notifySuccess(
    tx('Kept {name} in <a>project files</a>.', {
      name: <bdi>{name}</bdi>,
      // The toasts are outside the router, so an address and no Link.
      a: (c) => (
        <a
          className="underline"
          href={`#${appRoutes().files(projectId)}`}
          onClick={() => dismissToast(id)}
        >
          {c}
        </a>
      ),
    }),
    null,
    { id, duration: KEPT_MS },
  );

/**
 * The menu beside a private file, one of a conversation or of a grammar note:
 * Keep in project files, and Download where `onDownload` is given. Shown only to
 * someone who may add files to the project, which the caller sees to.
 *
 * Keeping puts a copy among the project's files, by way of the project's uploads
 * (fileUploads.js), and the private one stays as it is. `source` names the
 * private file among all of them, and `read()` resolves to `{ blob, name }` as
 * Download saves it. Only the text of a PDF is stored, and the menu says so.
 */
export const KeepMenu = ({ client, projectId, source, name, read, onDownload }) => {
  const uploads = fileUploads(client, projectId);
  const keeping = useSyncExternalStore(uploads.subscribe, () => uploads.isKeeping(source));

  const keep = async () => {
    try {
      await uploads.keep(
        source,
        async () => {
          const file = await read();
          return new File([file.blob], file.name, { type: file.blob.type });
        },
        (file) => sayKept(file.name, `kept-${source}`, projectId),
      );
    } catch (error) {
      notifyError(humanizeError(error, t('Failed to keep {name}.', { name })));
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0 text-muted-foreground"
          aria-label={t('Actions for {name}', { name })}
          aria-busy={keeping || undefined}
        >
          {keeping ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <MoreHorizontal className="h-3.5 w-3.5" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onDownload && <DropdownMenuItem onSelect={onDownload}>{t('Download')}</DropdownMenuItem>}
        <DropdownMenuItem disabled={keeping} onSelect={keep}>
          {isPdf(name) ? t('Keep text in project files') : t('Keep in project files')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

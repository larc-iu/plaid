import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/useAuth.js';
import { useDocumentEditor } from '../../hooks/useDocumentEditor.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useDocumentModel } from '../../domain/useDocumentModel.js';
import {
  useUnsavedDraft,
  useUnsavedGuard,
  dropUnsavedDrafts,
} from '../../hooks/useUnsavedDraft.js';
import { canEditProject } from '../../domain/permissions.js';
import { appRoutes } from '../../lib/uiConfig.js';
import { humanizeError } from '../../lib/errors.js';
import { freeDocumentName } from '../../lib/documentNames.js';
import { notifySuccess, notifyError, notifyWarning } from '../../lib/notify.js';
import { fullTimestamp, timeAgo } from '../../lib/formatTime.js';
import { useConfirm } from './ConfirmProvider.jsx';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { TextDirectionField } from './TextDirectionField.jsx';
import { isEnter } from '../../lib/chords.js';
import { t } from '../../lib/i18n.js';

/**
 * The document's own tab: what it is called, which way it reads, a copy of it,
 * and the end of it. These are here rather than scattered across the editor
 * because they are all about the document as a thing, not about its text or its
 * annotations. Delete in particular used to sit under plaid-ud's tokens, which
 * put an irreversible action at the bottom of a screen people scroll daily.
 *
 * `metadata` is an app's own card for what its projects record about a
 * document, drawn under Details where it has one. It is handed
 * `{ doc, project, readOnly }` and saves its own section.
 *
 * `copyChoices` is an app's list of kinds of copy, offered in the Copy dialog
 * with the first one chosen: `[{ value, label, hint?, copy? }]`. A choice with
 * no `copy` is the plain whole-document copy. `copy({ client, doc, name,
 * onNameTaken })` makes the copy its own way and resolves to `{ id, name }` or
 * null, as `doc.copyTo` does, marking it `notified` when it has already said
 * how the copy went, and `stay` when the page is not to open it. Without the
 * list the dialog asks for a name only.
 *
 * Names are unique in a project: the dialog offers the first free name after
 * the document's ("Story (2)"), and says a taken one under the field.
 *
 * What the page shows comes from the app's document shell: plaid-ud and
 * plaid-umr hand it down their outlet (`useDocumentEditor`), and plaid-igt,
 * whose tabs are not routes, passes the same shape as `context`. `doc` is
 * what is on screen, a past state while a history entry is open, and the page
 * is read-only then, as it is for a reader and while a service run writes.
 */
export const DocumentDetailsPage = ({
  metadata: Metadata = null,
  context = null,
  copyChoices = null,
}) => {
  const outlet = useDocumentEditor();
  const { projectId, documentId, doc, project, pastEntry, writeLockHeld } = context ?? outlet;
  // Follows the document itself (a rename landing, a save starting), whoever
  // mounted the page.
  useDocumentModel(doc);
  const { user, getClient } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const routes = appRoutes();

  useDocumentTitle(t('Details'), doc?.name, project?.name);

  const readOnly = !canEditProject(project, user) || !!pastEntry || !!writeLockHeld;
  const [name, setName] = useState(doc.name || '');
  // What was typed last, for a rename refused after more was typed.
  const typed = useRef(name);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState('');
  const [copyTaken, setCopyTaken] = useState(null);
  const [copyChoice, setCopyChoice] = useState(null);
  const [copying, setCopying] = useState(false);
  // The project's names being read for the dialog, so a second click waits
  // for the first read rather than opening the dialog again later.
  const [copyReading, setCopyReading] = useState(false);

  // Follow the document's own name whenever it changes underneath us (a rename
  // from another tab, or a reload). Keyed on the name alone, so typing here is
  // never stomped by an unrelated emit.
  useEffect(() => {
    setName(doc.name || '');
  }, [doc.name]);

  const dirty = name.trim() !== (doc.name || '') && name.trim() !== '';
  // A typed name that has not been saved: leaving this screen asks first,
  // whether by the tab strip, a link, Back or a reload.
  useUnsavedDraft(dirty ? t('The name you have typed') : null, null, {
    one: t('The name you have typed is not saved. Leaving loses it.'),
  });
  // The two ways this screen leaves itself. A router push is none of the ways
  // out the hook watches, so it asks here.
  const guardLeaving = useUnsavedGuard();

  const handleRename = async () => {
    if (!dirty) return;
    typed.current = name;
    if (await doc.rename(name)) {
      notifySuccess(t('Document renamed'));
      return;
    }
    // Refused: the reload put the saved name back, and the field followed it.
    // What was typed goes back in the field, still unsaved, for another try.
    setName(typed.current);
  };

  // The dialog opens with its name already in the field, and nothing writes
  // the field after that but the reader. A name filled in once the field
  // could be typed in landed between a select and the typing (a reader's
  // or Playwright's fill), and the typed name went in after the default.
  const openCopy = async () => {
    setCopyReading(true);
    const base = doc.name;
    let docs = null;
    try {
      docs = await getClient()?.projects?.listDocuments?.(projectId);
    } catch {
      // No names to steer clear of: the field opens blank for the reader to fill.
    }
    setCopyName(
      docs
        ? freeDocumentName(
            base,
            docs.map((d) => d.name),
          )
        : '',
    );
    setCopyTaken(null);
    setCopyChoice(copyChoices?.[0]?.value ?? null);
    setCopyReading(false);
    setCopyOpen(true);
  };

  const typeCopyName = (value) => {
    setCopyTaken(null);
    setCopyName(value);
  };

  const handleCopy = async () => {
    setCopying(true);
    try {
      const chosen = copyChoices?.find((c) => c.value === copyChoice);
      const onNameTaken = setCopyTaken;
      const created = chosen?.copy
        ? await chosen.copy({ client: getClient(), doc, name: copyName, onNameTaken })
        : await doc.copyTo(copyName, { onNameTaken });
      if (!created?.id) return;
      setCopyOpen(false);
      // The copy stands without its recording when the server could not
      // copy the file (H2-6-1).
      if (!created.notified) {
        if (created.mediaError) {
          notifyWarning(
            t('The recording was not copied.'),
            t('Copied to “{name}”', { name: created.name }),
          );
        } else notifySuccess(t('Copied to “{name}”', { name: created.name }));
      }
      if (created.stay) return;
      // The copy is made either way; what is asked about is LEAVING this
      // screen for it, because the name typed above goes with the screen. The
      // question stands immediately before the navigation, not at the top of
      // the handler, so a No cancels nothing the reader asked for.
      if (!(await guardLeaving())) return;
      navigate(routes.document(projectId, created.id));
    } finally {
      setCopying(false);
    }
  };

  const handleDelete = async () => {
    const { name: docName } = doc;
    const ok = await confirm({
      title: docName ? t('Delete “{name}”?', { name: docName }) : t('Delete document?'),
      description: t('This cannot be undone.'),
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!ok) return;
    try {
      // After every edit queued before it, so none lands on a document gone
      // (or is refused and says so) once the delete has run.
      await doc.whenSaved?.();
      await getClient().documents.delete(documentId);
      notifySuccess(
        docName ? t('Deleted “{name}”', { name: docName }) : t('Deleted “this document”'),
      );
      // Nothing to ask: the document the name was typed for is gone. The extra
      // history entry still comes out before the route changes. The list takes
      // this page's place, so Back does not come back to the deleted document.
      await dropUnsavedDrafts();
      navigate(routes.documents(projectId), { replace: true });
    } catch (err) {
      notifyError(humanizeError(err), t('Failed to delete document'));
      console.error('Error deleting document:', err);
    }
  };

  const modified = doc.raw?.timeModified;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('Details')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="document-name">{t('Name')}</Label>
            <div className="flex items-end gap-2">
              <Input
                id="document-name"
                value={name}
                onChange={(e) => {
                  typed.current = e.target.value;
                  setName(e.target.value);
                }}
                onKeyDown={(e) => isEnter(e) && handleRename()}
                disabled={readOnly}
              />
              {!readOnly && (
                <Button onClick={handleRename} disabled={!dirty || doc.isSaving}>
                  {t('Save')}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="document-id">{t('ID')}</Label>
            <Input id="document-id" value={documentId} readOnly disabled />
          </div>

          <TextDirectionField doc={doc} disabled={readOnly} />

          {modified && (
            <p className="text-xs text-muted-foreground" title={fullTimestamp(modified)}>
              {t('Last changed {when}.', { when: timeAgo(modified) })}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Keyed on the state shown, so what was typed over the live document
          is not drawn over a past one. */}
      {Metadata && (
        <Metadata key={doc.asOf ?? 'live'} doc={doc} project={project} readOnly={readOnly} />
      )}

      {!readOnly && (
        <Card>
          <CardHeader>
            <CardTitle>{t('Copy')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              {doc.raw?.mediaUrl
                ? t(
                    'Copies the text, annotations and recording into this project. Comments are not copied.',
                  )
                : t('Copies the text and annotations into this project. Comments are not copied.')}
            </p>
            <Button
              variant="outline"
              className="self-start"
              onClick={openCopy}
              disabled={copyReading}
            >
              <Copy className="h-4 w-4" /> {t('Copy document')}
            </Button>
          </CardContent>
        </Card>
      )}

      {!readOnly && (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>{t('Delete')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              {doc.raw?.mediaUrl
                ? t(
                    'Deletes the document, its recording and its annotations. This cannot be undone.',
                  )
                : t('Deletes the document and its annotations. This cannot be undone.')}
            </p>
            <Button
              variant="outline"
              className="self-start text-destructive"
              onClick={handleDelete}
            >
              <Trash2 className="h-4 w-4" /> {t('Delete document')}
            </Button>
          </CardContent>
        </Card>
      )}

      <Dialog open={copyOpen} onOpenChange={setCopyOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('Copy document')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="copy-name">{t('Name for the copy')}</Label>
            <Input
              id="copy-name"
              value={copyName}
              placeholder={doc.name}
              onChange={(e) => typeCopyName(e.target.value)}
              onKeyDown={(e) => isEnter(e) && !copying && handleCopy()}
              aria-invalid={copyTaken ? true : undefined}
              aria-describedby={copyTaken ? 'copy-name-taken' : undefined}
              autoFocus
            />
            {copyTaken && (
              <p id="copy-name-taken" role="alert" className="text-sm text-destructive">
                {copyTaken}
              </p>
            )}
          </div>
          {copyChoices?.length > 1 && (
            <fieldset className="flex flex-col gap-2" data-testid="copy-choices">
              <legend className="mb-1.5 text-sm font-medium">{t('Contents')}</legend>
              {copyChoices.map((choice) => (
                <div key={choice.value} className="flex items-start gap-2">
                  <input
                    type="radio"
                    id={`copy-choice-${choice.value}`}
                    name="copy-choice"
                    className="mt-0.5 h-4 w-4 accent-primary"
                    checked={copyChoice === choice.value}
                    disabled={copying}
                    onChange={() => setCopyChoice(choice.value)}
                  />
                  <label htmlFor={`copy-choice-${choice.value}`} className="cursor-pointer text-sm">
                    {choice.label}
                    {choice.hint && (
                      <span className="block text-xs text-muted-foreground">{choice.hint}</span>
                    )}
                  </label>
                </div>
              ))}
            </fieldset>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCopyOpen(false)} disabled={copying}>
              {t('Cancel')}
            </Button>
            <Button onClick={handleCopy} disabled={copying || !copyName.trim()}>
              {copying ? t('Copying…') : t('Copy')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

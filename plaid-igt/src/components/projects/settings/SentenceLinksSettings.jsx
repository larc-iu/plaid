import { useEffect, useId, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { Input } from '@ui/components/ui/input';
import { Button } from '@ui/components/ui/button';
import { Label } from '@ui/components/ui/label';
import { notifyError } from '@/utils/feedback';
import { RowControls } from '@/components/shared/RowControls';
import { sameNameIgnoringCase } from '@/domain/nameMatch';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import {
  LINK_LABELS_KEY,
  linkLabelsOf,
  linksConstraints,
  queueSentenceLinkLayers,
} from '@/domain/sentenceLinks';
import { moveItem } from './useListManager';
import { renameLinkLabel, renameRefusal } from '@/domain/linkLabelRename';
import { isConfigConflict } from '@ui/domain/configCells.js';
import { isIdTaken } from '@ui/lib/errors.js';
import { violationCountOf, violationsOf } from '@larc-iu/plaid-client';
import { TYPE } from '@ui/lib/typeScale.js';
import { useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { isEnter } from '@ui/lib/chords.js';
import { msg, t } from '@ui/lib/i18n.js';

// What a first save says when the list was made meanwhile elsewhere.
const LIST_MADE_ELSEWHERE = msg('The list was made elsewhere meanwhile. Now showing it.');

// What a rename refused for a link made with the old label meanwhile says.
const RENAME_RACED = msg('A link was made with this label meanwhile. Try again.');

// What a save that takes away a label in use is refused with.
const inUseText = (error) => {
  const values = [
    ...new Set((violationsOf(error) || []).map((v) => v.value).filter((v) => v != null)),
  ];
  return t('{n, plural, one {# link uses} other {# links use}} {labels}.', {
    n: violationCountOf(error) ?? values.length,
    labels: values.map((v) => `“${v}”`).join(', '),
  });
};

/**
 * The labels a link between two sentences may take, under Settings →
 * Annotation. Each change is saved at once, as the other lists here are. A
 * project made before sentence links shows the default labels, and its first
 * change, like its first link, makes the layers that hold them.
 */
export const SentenceLinksSettings = ({ project, client, onProjectUpdate }) => {
  const info = getIgtLayerInfo(project);
  const sentenceLayer = info.sentenceTokenLayer;
  const linksLayer = info.sentenceLinks;
  const labels = linkLabelsOf(linksLayer);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  // The label being renamed and what is typed for it, or null.
  const [renaming, setRenaming] = useState(null);
  // Labels added and not sent yet: each goes once the save before it is over.
  const [waiting, setWaiting] = useState([]);
  const inputId = useId();
  // Typed and not added: leaving asks first.
  useUnsavedDraft(
    draft.trim() || (renaming && renaming.to.trim() !== renaming.from) ? 'Typed text here' : null,
    null,
    { one: t('Typed text here is not saved. Leaving loses it.') },
  );
  const reload = () =>
    Promise.resolve(onProjectUpdate?.()).catch((err) =>
      console.error('Failed to reload the project:', err),
    );

  // The list saved whole with the rule that holds links to it, in one batch.
  // The server refuses a list that leaves out a label links use.
  const save = async (next) => {
    setSaving(true);
    try {
      await client.withOperation('Change the sentence link labels', () =>
        client.batched((b) => {
          if (!linksLayer) {
            queueSentenceLinkLayers(b, sentenceLayer.id, next);
            return;
          }
          b.relationLayers.setConfig(
            linksLayer.id,
            IGT_NAMESPACE,
            LINK_LABELS_KEY,
            next,
            undefined,
            {
              expected: linksLayer.config?.[IGT_NAMESPACE]?.[LINK_LABELS_KEY] ?? null,
            },
          );
          b.relationLayers.setConstraints(
            linksLayer.id,
            IGT_NAMESPACE,
            linksConstraints(next),
            undefined,
            { expected: linksLayer.constraints?.[IGT_NAMESPACE] ?? null },
          );
        }),
      );
      await reload();
      return true;
    } catch (error) {
      // Made meanwhile, from another page: core refused the second making by
      // its id claim. What is stored now is shown.
      if (isIdTaken(error)) notifyError(t(LIST_MADE_ELSEWHERE), t('Labels not saved'));
      else if (violationsOf(error)) notifyError(inUseText(error), t('Labels not saved'));
      else notifyError(error, t('Labels not saved'));
      if (isIdTaken(error)) await reload();
      if (isConfigConflict(error)) await reload();
      return false;
    } finally {
      setSaving(false);
    }
  };

  // A rename relabels every link that uses the label, in one batch with
  // the list. A project with no layers yet has no link to relabel: its list
  // is saved, which makes them.
  const rename = async () => {
    const { from, to } = renaming;
    const refused = renameRefusal(labels, from, to);
    if (refused) {
      notifyError(t(refused), t('Label not renamed'));
      return;
    }
    if (!linksLayer) {
      if (await save(labels.map((l) => (l === from ? to.trim() : l)))) setRenaming(null);
      return;
    }
    setSaving(true);
    try {
      const done = await renameLinkLabel(client, linksLayer, from, to);
      if (done.refused) {
        // Said plainly, the name still in the box.
        notifyError(t(done.refused), t('Label not renamed'));
        return;
      }
      setRenaming(null);
      await reload();
    } catch (error) {
      // A link made with the old label after this page read the links:
      // the rename is refused whole, and said so from the violations.
      const raced = violationsOf(error)?.every((v) => v.constraint === 'value-set');
      notifyError(raced ? t(RENAME_RACED) : error, t('Label not renamed'));
      if (isConfigConflict(error)) await reload();
    } finally {
      setSaving(false);
    }
  };

  const name = draft.trim();
  const listed = (label, among) => among.some((l) => sameNameIgnoringCase(l, label));
  const duplicate = !!name && listed(name, [...labels, ...waiting]);
  const send = async (label) => {
    if (!(await save([...labels, label]))) setDraft((now) => now || label);
  };
  // Emptied at once, so what is typed while the save is out is the next
  // label. A refused one comes back if nothing has been typed since.
  const add = () => {
    if (!name || duplicate) return;
    setDraft('');
    setWaiting((now) => [...now, name]);
  };
  useEffect(() => {
    if (saving || !waiting.length) return;
    const [next] = waiting;
    setWaiting((now) => now.slice(1));
    if (!listed(next, labels)) send(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saving, waiting]);
  if (!sentenceLayer) return null;

  return (
    <div className="flex flex-col gap-4" data-sentence-links-settings>
      <div>
        <h2 className={TYPE.card}>{t('Sentence links')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            'Labels for a link from one sentence to another in the same document. A label reads from the linked sentence to the one it links to: 12 is an ungrammatical form of 9.',
          )}
        </p>
      </div>

      <>
        {labels.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            {t('No labels.')}
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            {labels.map((label, index) => (
              <div
                key={label}
                data-link-label={label}
                className="group flex items-center justify-between border-b px-3 py-2 last:border-b-0 hover:bg-muted/50"
              >
                {renaming?.from === label ? (
                  <div className="flex flex-1 items-center gap-2 pe-2">
                    <Input
                      autoFocus
                      aria-label={t('New name for “{label}”', { label })}
                      value={renaming.to}
                      onChange={(event) => setRenaming({ from: label, to: event.target.value })}
                      onKeyDown={(event) => {
                        if (isEnter(event)) rename();
                        if (event.key === 'Escape') setRenaming(null);
                      }}
                      className="h-8 flex-1"
                    />
                    <Button size="sm" onClick={rename} disabled={saving}>
                      {t('Rename')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                      {t('Cancel')}
                    </Button>
                  </div>
                ) : (
                  <span className="text-sm" dir="auto">
                    {label}
                  </span>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  className="ms-auto h-7 w-7"
                  title={t('Rename')}
                  aria-label={t('Rename “{label}”', { label })}
                  disabled={saving || !!renaming}
                  onClick={() => setRenaming({ from: label, to: label })}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <RowControls
                  name={label}
                  onUp={() => save(moveItem(labels, index, index - 1))}
                  onDown={() => save(moveItem(labels, index, index + 1))}
                  canUp={!saving && index > 0}
                  canDown={!saving && index < labels.length - 1}
                  onRemove={() => save(labels.filter((l) => l !== label))}
                  canRemove={!saving}
                />
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Label htmlFor={inputId}>{t('Label')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id={inputId}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isEnter(event)) add();
              }}
              className="flex-1"
            />
            <Button onClick={add} disabled={!name || duplicate}>
              <Plus className="h-4 w-4" /> {t('Add label')}
            </Button>
          </div>
          {duplicate && (
            <p className="text-sm text-muted-foreground">{t('This label is listed already.')}</p>
          )}
        </div>
      </>
    </div>
  );
};

import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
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
import { isConfigConflict } from '@ui/domain/configCells.js';
import { violationCountOf, violationsOf } from '@larc-iu/plaid-client';
import { TYPE } from '@ui/lib/typeScale.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';

// What a save that takes away a label in use is refused with.
const inUseText = (error) => {
  const values = [
    ...new Set((violationsOf(error) || []).map((v) => v.value).filter((v) => v != null)),
  ];
  return t('{n, plural, one {# link uses} other {# links use}} {labels}.', {
    n: violationCountOf(error) ?? values.length,
    labels: values.join(', '),
  });
};

/**
 * The labels a link between two sentences may take, under Settings →
 * Annotation. Each change is saved at once, as the other lists here are. A
 * project made before sentence links shows the default labels and a Set up
 * button, and nothing is written until it is pressed.
 */
export const SentenceLinksSettings = ({ project, client, onProjectUpdate }) => {
  const info = getIgtLayerInfo(project);
  const sentenceLayer = info.sentenceTokenLayer;
  const linksLayer = info.sentenceLinks;
  const labels = linkLabelsOf(linksLayer);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const inputId = useId();
  if (!sentenceLayer) return null;

  const reload = () =>
    Promise.resolve(onProjectUpdate?.()).catch((err) =>
      console.error('Failed to reload the project:', err),
    );

  // The list saved whole with the rule that holds links to it, in one batch.
  // The server refuses a list that leaves out a label links use.
  const save = async (next) => {
    setSaving(true);
    try {
      await client.batched((b) => {
        if (!linksLayer) {
          queueSentenceLinkLayers(b, sentenceLayer.id, next);
          return;
        }
        b.relationLayers.setConfig(linksLayer.id, IGT_NAMESPACE, LINK_LABELS_KEY, next, undefined, {
          expected: linksLayer.config?.[IGT_NAMESPACE]?.[LINK_LABELS_KEY] ?? null,
        });
        b.relationLayers.setConstraints(
          linksLayer.id,
          IGT_NAMESPACE,
          linksConstraints(next),
          undefined,
          { expected: linksLayer.constraints?.[IGT_NAMESPACE] ?? null },
        );
      });
      await reload();
      return true;
    } catch (error) {
      if (violationsOf(error)) notifyError(inUseText(error), t('Labels not saved'));
      else notifyError(error, t('Labels not saved'));
      if (isConfigConflict(error)) await reload();
      return false;
    } finally {
      setSaving(false);
    }
  };

  const name = draft.trim();
  const duplicate = !!name && labels.some((l) => sameNameIgnoringCase(l, name));
  const add = async () => {
    if (!name || duplicate || saving) return;
    if (await save([...labels, name])) setDraft('');
  };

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
                <span className="text-sm" dir="auto">
                  {label}
                </span>
                {linksLayer && (
                  <RowControls
                    name={label}
                    onUp={() => save(moveItem(labels, index, index - 1))}
                    onDown={() => save(moveItem(labels, index, index + 1))}
                    canUp={!saving && index > 0}
                    canDown={!saving && index < labels.length - 1}
                    onRemove={() => save(labels.filter((l) => l !== label))}
                    canRemove={!saving}
                  />
                )}
              </div>
            ))}
          </div>
        )}

        {linksLayer ? (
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
              <Button onClick={add} disabled={!name || duplicate || saving}>
                <Plus className="h-4 w-4" /> {t('Add label')}
              </Button>
            </div>
            {duplicate && (
              <p className="text-sm text-muted-foreground">{t('This label is listed already.')}</p>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <p className="text-sm text-muted-foreground">
              {t('Sentence links are not set up in this project.')}
            </p>
            <Button onClick={() => save(labels)} disabled={saving}>
              {t('Set up sentence links')}
            </Button>
          </div>
        )}
      </>
    </div>
  );
};

// Suggest a mapping: the project's assistant reads the batch's tiers and puts
// a role (and, for a field, one of the project's fields) on each row of the
// tier table, with a line saying why. The rows stay editable and nothing is
// imported or written: Import is still the person's.
//
// The button is drawn only when an assistant that takes the request is
// online for the project (useFillAssistant). An answer is held to the
// table's own choices (suggestMapping.js), and one that leaves nothing, a
// failed request, or a batch that changed while it was out (other files, or
// a role or field name changed by hand) leaves the table as it was and says
// so in one line. The assistant's disclosure, when its operator wrote one, is
// beside the button, as in the chat.

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { askFill, useFillAssistant } from '@ui/components/assistant/fill.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import { mappingRequest, readSuggestion } from '@/import/elan/suggestMapping';
import { t } from '@ui/lib/i18n.js';

/**
 * @param client  the screen's client
 * @param projectId  the project the documents go into
 * @param batch  the useElanBatch state
 * @param fields  the project's field names by scope, {Sentence, Word, Morpheme}
 * @param editable  false while a run is in flight
 * @param onApplied  called with the suggestion once it is on the rows
 */
export const SuggestMapping = ({ client, projectId, batch, fields, editable, onApplied }) => {
  const service = useFillAssistant(client, projectId, IGT_ASSISTANT.app);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');
  const [failed, setFailed] = useState(false);
  // The batch as it is now, for the answer to be checked against once it is
  // back: the click's own copy is the batch as it was then.
  const latest = useRef(batch);
  latest.current = batch;
  const stop = useRef(null);
  useEffect(() => () => stop.current?.abort(), []);

  if (!service) return null;

  const suggest = async () => {
    // The table at the click. The session's objects are replaced on every
    // change, so a change is a new object.
    const asked = {
      comparison: batch.comparison,
      roles: batch.roles,
      fieldNames: batch.fieldNames,
    };
    const request = mappingRequest({ files: batch.files, nodes: batch.nodes, fields });
    const controller = new AbortController();
    stop.current = controller;
    setBusy(true);
    setWhy('');
    setFailed(false);
    try {
      const answer = await askFill(
        client,
        projectId,
        service,
        { task: request.task, data: request.data, schema: request.schema },
        controller.signal,
      );
      const got = readSuggestion(answer, { ids: request.ids, fields });
      const now = latest.current;
      const moved =
        now.comparison !== asked.comparison ||
        now.roles !== asked.roles ||
        now.fieldNames !== asked.fieldNames;
      if (!got || moved) {
        setFailed(true);
        return;
      }
      now.applyMapping(got);
      onApplied?.(got);
      setWhy(got.why);
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error('Suggest a mapping failed:', e);
      setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          onClick={suggest}
          disabled={busy || !editable}
          aria-busy={busy || undefined}
        >
          {busy ? (
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          ) : (
            <AssistantMark className="h-4 w-4" />
          )}
          {t('Suggest a mapping')}
        </Button>
        <DisclosureButton text={service.extras?.disclosure?.trim() || null} />
      </div>
      {why && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {why}
        </p>
      )}
      {failed && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {t('No mapping was suggested.')}
        </p>
      )}
    </div>
  );
};

import { useRef, useState } from 'react';
import { notifyError } from '@ui/lib/notify.js';
import { humanizeError } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE, TRAINED_MODELS_KEY } from '@/domain/igtConfig';
import { fieldSwitchesValue, fieldsSwitchedOn } from '@/domain/trainedModels';

/**
 * The switch for each field a model may be trained for, as the Models page's
 * cards flip them: `{isOn(layerId), flip(layerId, on)}`.
 *
 * A flip shows at once and writes the project's whole `trainedModels` key,
 * one write at a time, a quick run of flips on one field sending only the
 * last. Each write expects the value the page read, and one made over a
 * newer value is refused and the page read again. A field whose switch is
 * written on is handed to `switchedOn(layerId)`.
 */
export const useFieldSwitches = ({ project, projectId, client, onProjectUpdate, switchedOn }) => {
  // A maintainer's flips not yet read back, by field: `{on, mark}`.
  const [pending, setPending] = useState(() => new Map());
  const pendingRef = useRef(pending);
  const marks = useRef(0);
  const tail = useRef(Promise.resolve());
  // The config the next write builds on: the read after the previous write,
  // or a newer project handed down since (as in ModelDocuments).
  const configRef = useRef(project?.config);
  const seen = useRef(project);
  if (seen.current !== project) {
    seen.current = project;
    configRef.current = project?.config;
  }

  const stored = fieldsSwitchedOn(project?.config);
  const isOn = (id) => (pending.has(id) ? pending.get(id).on : stored.has(id));

  const flip = (id, on) => {
    const mark = ++marks.current;
    pendingRef.current = new Map(pendingRef.current).set(id, { on, mark });
    setPending(pendingRef.current);
    tail.current = tail.current.then(async () => {
      // A later flip of the same field writes it, with every other waiting.
      if (pendingRef.current.get(id)?.mark !== mark) return;
      const sent = new Map(pendingRef.current);
      try {
        const read = configRef.current?.[IGT_NAMESPACE]?.[TRAINED_MODELS_KEY] ?? null;
        const value = fieldSwitchesValue(
          fieldsSwitchedOn(configRef.current),
          [...sent].map(([field, e]) => [field, e.on]),
        );
        // The whole key is rewritten, so a write over a value this page did
        // not read (another maintainer's switch, or another tab's) is refused
        // rather than turning that switch back.
        await client.projects.setConfig(
          projectId,
          IGT_NAMESPACE,
          TRAINED_MODELS_KEY,
          value,
          'Change the fields models are trained for',
          { expected: read },
        );
        // What was just stored, should the read after it fail.
        const base = configRef.current ?? {};
        configRef.current = {
          ...base,
          [IGT_NAMESPACE]: { ...base[IGT_NAMESPACE], [TRAINED_MODELS_KEY]: value },
        };
        const fresh = await onProjectUpdate?.();
        if (fresh?.config) configRef.current = fresh.config;
        for (const [field, e] of sent) if (e.on) switchedOn?.(field);
      } catch (err) {
        console.error('Failed to switch model training:', err);
        notifyError(humanizeError(err, t('Failed to switch model training.')));
        // Read again, so the switches show what is stored and the next flip
        // builds on it.
        try {
          const fresh = await onProjectUpdate?.();
          if (fresh?.config) configRef.current = fresh.config;
        } catch {
          // The page keeps what it had.
        }
      }
      const left = new Map(pendingRef.current);
      for (const [field, e] of sent) if (left.get(field)?.mark === e.mark) left.delete(field);
      pendingRef.current = left;
      setPending(left);
    });
  };

  return { isOn, flip };
};

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Switch } from '@ui/components/ui/switch';
import { notifyError } from '@ui/lib/notify.js';
import { humanizeError } from '@ui/lib/errors.js';
import { t } from '@ui/lib/i18n.js';
import { IGT_NAMESPACE } from '@/domain/igtConfig';
import {
  TRAINED_MODELS_KEY,
  fieldLanguage,
  fieldSwitchesValue,
  fieldsSwitchedOn,
} from '@/domain/trainedModels';
import { TASK_LABELS } from './labels.js';

/**
 * The Models page's General section: every field a model may be trained for
 * (every unit the trainer reports), grouped by task under the task's name,
 * one row per field with its switch. A maintainer flips them, and every other
 * member reads each field's state.
 *
 * A flip shows at once and writes the project's whole `trainedModels` key,
 * one write at a time, a quick run of flips on one field sending only the
 * last. Each write expects the value the page read, and one made over a
 * newer value is refused and the page read again. A translation field with no language cannot be switched on: its row
 * links to the field settings, where the language is set.
 */
export const FieldSwitches = ({
  project,
  projectId,
  client,
  tasks,
  canManage,
  onProjectUpdate,
}) => {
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
          undefined,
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

  if (!tasks.length) {
    return <p className="text-sm text-muted-foreground">{t('No field to train a model for.')}</p>;
  }

  return (
    <div className="flex flex-col gap-6" data-testid="field-switches">
      {tasks.map((g) => (
        <section key={g.task} data-task={g.task}>
          <h3 className="mb-2 text-sm font-semibold">{t(TASK_LABELS[g.task])}</h3>
          <div className="divide-y rounded-md border bg-card">
            {g.units.map((unit) => (
              <FieldRow
                key={unit.unitId}
                unit={unit}
                on={isOn(unit.layerId)}
                noLanguage={unit.task === 'translation' && !fieldLanguage(project, unit.layerId)}
                settingsHref={`/projects/${projectId}/annotation`}
                canManage={canManage}
                onFlip={(on) => flip(unit.layerId, on)}
              />
            ))}
          </div>
        </section>
      ))}
      {canManage && (
        <p className="text-sm text-muted-foreground" data-testid="switch-note">
          {t("A field's switch takes effect at the next training.")}
        </p>
      )}
    </div>
  );
};

// One field: its name and its switch, or for a member who is not a
// maintainer its state in a word. A field that is off and needs a language
// it lacks cannot be switched on. One already on can still be switched off.
const FieldRow = ({ unit, on, noLanguage, settingsHref, canManage, onFlip }) => {
  const blocked = noLanguage && !on;
  return (
    <div
      className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
      data-field={unit.layerId}
    >
      <div className="min-w-0">
        <div className="font-medium" dir="auto">
          {unit.name}
        </div>
        {noLanguage &&
          (canManage ? (
            <Link
              to={settingsHref}
              className="block text-xs text-muted-foreground underline underline-offset-2"
              data-testid="set-language"
            >
              {t("Set this field's language to train a model")}
            </Link>
          ) : (
            <span className="block text-xs text-muted-foreground" data-testid="set-language">
              {t("This field's language is not set.")}
            </span>
          ))}
      </div>
      {canManage ? (
        <Switch
          checked={on}
          disabled={blocked}
          onCheckedChange={onFlip}
          aria-label={t('Train a model for {field}', { field: unit.name ?? '' })}
        />
      ) : (
        <span className="text-muted-foreground" data-testid="field-state">
          {on ? t('On') : t('Off')}
        </span>
      )}
    </div>
  );
};

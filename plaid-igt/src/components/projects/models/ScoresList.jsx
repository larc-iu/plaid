import { t } from '@ui/lib/i18n.js';
import { scoreMetrics } from '@/domain/trainedModels';
import { METRIC_LABELS } from './labels.js';

// A score as shown: a count out of its whole, a rate or share to two places.
const shown = (kind, { value, of }) =>
  kind === 'count'
    ? t('{right, number} of {words, number}', { right: value, words: of })
    : t('{value, number}', { value: Math.round(value * 100) / 100 });

/**
 * A training's further scores, under the whole-word count that heads the
 * page: one row per score the entry carries, by name, its value, the model
 * then in use's value where it was compared, and a one-line definition.
 * Nothing at all when it carries none.
 */
export const ScoresList = ({ entry, incumbent }) => {
  const rows = scoreMetrics(entry, incumbent).filter((m) => METRIC_LABELS[m.key]);
  if (!rows.length) return null;
  return (
    <section className="mt-3" data-testid="scores">
      <h4 className="mb-1 text-sm font-semibold">{t('Scores')}</h4>
      <dl className="flex flex-col gap-1.5">
        {rows.map((m) => (
          <div key={m.key} data-metric={m.key}>
            <dt className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{t(METRIC_LABELS[m.key].name)}</span>
              <span className="tabular-nums">{shown(m.kind, m)}</span>
              {m.incumbent && (
                <span className="text-muted-foreground">
                  {t('model then in use: {value}', { value: shown(m.kind, m.incumbent) })}
                </span>
              )}
            </dt>
            <dd className="text-xs text-muted-foreground">{t(METRIC_LABELS[m.key].definition)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
};

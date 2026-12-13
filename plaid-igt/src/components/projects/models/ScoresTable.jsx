import { t } from '@ui/lib/i18n.js';
import { scoreMetrics } from '@/domain/trainedModels';
import { METRIC_LABELS } from './labels.js';

// A score as shown: a count out of its whole with its share, a rate or share
// to two places.
const shown = (kind, { value, of }) =>
  kind === 'count'
    ? t('{right, number} of {words, number} ({share, number, percent})', {
        right: value,
        words: of,
        share: of ? value / of : 0,
      })
    : t('{value, number}', { value: Math.round(value * 100) / 100 });

/**
 * A training's scores as a table for scanning: one row per score the entry
 * carries, the whole-word count first, with this training's value, the model
 * then in use's where the two were compared, and a one-line definition.
 * Nothing at all when it carries none.
 */
export const ScoresTable = ({ entry, incumbent }) => {
  const rows = scoreMetrics(entry, incumbent).filter((m) => METRIC_LABELS[m.key]);
  if (!rows.length) return null;
  const compared = !!incumbent;
  return (
    <section className="mt-4">
      <h4 className="mb-2 text-sm font-semibold">{t('Scores')}</h4>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid="scores">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">{t('Metric')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('This training')}</th>
              {compared && (
                <th className="px-3 py-2 text-right font-medium">{t('Model then in use')}</th>
              )}
              <th className="px-3 py-2 font-medium">{t('Definition')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.key} className="border-b last:border-b-0" data-metric={m.key}>
                <td className="whitespace-nowrap px-3 py-1.5 font-medium">
                  {t(METRIC_LABELS[m.key].name)}
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">
                  {shown(m.kind, m)}
                </td>
                {compared && (
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {m.incumbent ? shown(m.kind, m.incumbent) : ''}
                  </td>
                )}
                <td className="px-3 py-1.5 text-xs text-muted-foreground">
                  {t(METRIC_LABELS[m.key].definition)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};

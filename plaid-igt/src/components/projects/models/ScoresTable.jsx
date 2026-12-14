import { t } from '@ui/lib/i18n.js';
import { SPEECH_TASK, entryScores, scoreMetrics, scoreOf } from '@/domain/trainedModels';
import { METRIC_LABELS, scoreDefinition, scoreName, scoreValue } from './labels.js';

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

// The rows of an entry with a list of scores (a translation's or a
// speech-to-text model's): each in the order given, named by the app's table
// or by its key, to one decimal place.
const listedRows = (entry, incumbent) =>
  entryScores(entry).map((s) => {
    const then = incumbent ? scoreOf(incumbent, s.key) : null;
    return {
      key: s.key,
      name: scoreName(s.key),
      value: scoreValue(s.value, s.key),
      incumbent: then ? scoreValue(then.value, s.key) : null,
      definition: scoreDefinition(s.key),
    };
  });

// The rows of a gloss entry: the scores the app knows, the whole-word count
// first.
const glossRows = (entry, incumbent) =>
  scoreMetrics(entry, incumbent)
    .filter((m) => METRIC_LABELS[m.key])
    .map((m) => ({
      key: m.key,
      name: t(METRIC_LABELS[m.key].name),
      value: shown(m.kind, m),
      incumbent: m.incumbent ? shown(m.kind, m.incumbent) : null,
      definition: t(METRIC_LABELS[m.key].definition),
    }));

// The column of the model this training was compared with: the current model
// when it is still in use, the previous model when this training replaced it,
// else the model that was in use then.
const incumbentLabel = (incumbent, outcome, current) =>
  current && incumbent?.runId === current
    ? t('Current model')
    : outcome === 'promoted'
      ? t('Previous model')
      : t('Model then in use');

/**
 * A training's scores as a table for scanning: one row per score the entry
 * carries, with this training's value, the model then in use's where the two
 * were compared, and a one-line definition. `outcome` is the training's and
 * `current` the run id of the model in use now, which name that column. A gloss entry shows the scores
 * the app knows, the whole-word count first. An entry with a list of scores
 * (a translation's) shows each in its order, a key the app does not know by
 * the key. Nothing at all when it carries none.
 */
export const ScoresTable = ({ entry, incumbent, task, outcome = null, current = null }) => {
  const listed = listedRows(entry, incumbent);
  const rows = listed.length ? listed : glossRows(entry, incumbent);
  if (!rows.length) return null;
  const compared = !!incumbent;
  return (
    <section className="mt-4">
      <h4 className="mb-2 text-sm font-semibold">{t('Scores')}</h4>
      {compared && (
        <p className="mb-2 text-sm text-muted-foreground" data-testid="same-test">
          {task === SPEECH_TASK
            ? t('Both models were scored on the same test segments.')
            : t('Both models were scored on the same test sentences.')}
        </p>
      )}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid="scores">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">{t('Metric')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('New model')}</th>
              {compared && (
                <th className="px-3 py-2 text-right font-medium">
                  {incumbentLabel(incumbent, outcome, current)}
                </th>
              )}
              <th className="px-3 py-2 font-medium">{t('Definition')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.key} className="border-b last:border-b-0" data-metric={m.key}>
                <td className="whitespace-nowrap px-3 py-1.5 font-medium">{m.name}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">{m.value}</td>
                {compared && (
                  <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {m.incumbent ?? ''}
                  </td>
                )}
                <td className="px-3 py-1.5 text-xs text-muted-foreground">{m.definition}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};

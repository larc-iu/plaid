import { t } from '@ui/lib/i18n.js';
import { SPEECH_TASK, TAG_TASK, entryScores, scoreMetrics, scoreOf } from '@/domain/trainedModels';
import {
  METRIC_LABELS,
  TAG_METRIC_LABELS,
  scoreDefinition,
  scoreName,
  scoreValue,
} from './labels.js';
import { hasCaseScores, withCaseScores } from './ignoreCase.js';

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
// first. A tag entry's are named by `labels`, its field's level's.
const glossRows = (entry, incumbent, labels = METRIC_LABELS) =>
  scoreMetrics(entry, incumbent)
    .filter((m) => labels[m.key])
    .map((m) => ({
      key: m.key,
      name: t(labels[m.key].name),
      value: shown(m.kind, m),
      incumbent: m.incumbent ? shown(m.kind, m.incumbent) : null,
      definition: t(labels[m.key].definition),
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
 * the key. A tag entry (`task` tag) shows a gloss entry's counts, named for
 * its field's `level`'s words or morphemes. Nothing at all when it carries none.
 *
 * Given `onIgnoreCase`, an entry with its scores with case ignored has an
 * Ignore case checkbox by the heading, ticked as `ignoreCase` says. Ticked,
 * the table shows those scores, and the model then in use's likewise.
 */
export const ScoresTable = ({
  entry,
  incumbent,
  task,
  level = null,
  outcome = null,
  current = null,
  ignoreCase = false,
  onIgnoreCase = null,
}) => {
  const caseScores = !!onIgnoreCase && hasCaseScores(entry);
  const folded = caseScores && ignoreCase;
  const listed = folded
    ? listedRows(withCaseScores(entry), withCaseScores(incumbent))
    : listedRows(entry, incumbent);
  const rows = listed.length
    ? listed
    : glossRows(
        entry,
        incumbent,
        task === TAG_TASK
          ? TAG_METRIC_LABELS[level === 'morpheme' ? 'morpheme' : 'word']
          : undefined,
      );
  if (!rows.length) return null;
  const compared = !!incumbent;
  return (
    <section className="mt-4">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h4 className="text-sm font-semibold">{t('Scores')}</h4>
        {caseScores && (
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 cursor-pointer accent-primary"
              checked={ignoreCase}
              onChange={(event) => onIgnoreCase(event.target.checked)}
              data-testid="ignore-case"
            />
            {t('Ignore case')}
          </label>
        )}
      </div>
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

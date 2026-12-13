import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table.jsx';
import { dateTime, fullTimestamp } from '@ui/lib/formatTime.js';
import { t, tc } from '@ui/lib/i18n.js';
import { SPEECH_TASK, scoreOf } from '@/domain/trainedModels';
import { resultLabel, scoreName, scoreValue, triggerLabel } from './labels.js';

const when = (e) => e.finishedAt ?? e.startedAt;

/**
 * A unit's last trainings, newest first: when, on how many sentences (a
 * speech-to-text unit's segments), how many held out, the score, what became
 * of it and what started it. A gloss unit's score is its share of words right,
 * any other unit's its main score (`unit.mainScore`), under that score's name. A training with
 * a report or a recipe opens its page from every cell of its row
 * (`href(runId)`), and its date is drawn as a link. `onUse(entry)`, for a
 * maintainer, offers "Use this model" on each row whose model is kept and not
 * in use. `disabled` holds those buttons (the unit block says why).
 */
export const TrainingsTable = ({ unit, scope, href, onUse, disabled }) => {
  // Each cell is the link, since an anchor cannot wrap a table row.
  const linked = (render) => (e) =>
    e.report || e.recipe ? (
      <Link to={href(e.runId)} className="block px-3 py-2 no-underline hover:underline">
        {render(e)}
      </Link>
    ) : (
      <span className="block px-3 py-2">{render(e)}</span>
    );
  const columns = [
    {
      key: 'date',
      label: t('Date'),
      sort: when,
      className: 'p-0 whitespace-nowrap',
      // With the time: two trainings on one day would read alike.
      render: linked((e) => (
        <span
          title={fullTimestamp(when(e))}
          className={e.report || e.recipe ? 'underline underline-offset-2' : undefined}
        >
          {dateTime(when(e))}
        </span>
      )),
    },
    {
      key: 'sentences',
      label: unit.task === SPEECH_TASK ? t('Segments') : t('Sentences'),
      sort: (e) => e.trainSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => e.trainSentences?.toLocaleString() ?? ''),
    },
    {
      key: 'heldOut',
      label: t('Test'),
      sort: (e) => e.heldOutSentences,
      align: 'right',
      className: 'p-0 tabular-nums',
      render: linked((e) => e.heldOutSentences?.toLocaleString() ?? ''),
    },
    unit.mainScore
      ? {
          key: 'score',
          // As scored when it trained: the card's line is on the test
          // sentences of now, which may since have changed.
          label: t('{score} at training', { score: scoreName(unit.mainScore) }),
          sort: (e) => scoreOf(e.raw, unit.mainScore)?.value,
          align: 'right',
          className: 'p-0 tabular-nums',
          render: linked((e) => {
            const main = scoreOf(e.raw, unit.mainScore);
            return main ? scoreValue(main.value, main.key) : '';
          }),
        }
      : {
          key: 'score',
          label: t('Score at training'),
          sort: (e) => e.score?.share,
          align: 'right',
          className: 'p-0 tabular-nums',
          render: linked((e) =>
            e.score ? t('{share, number, percent}', { share: e.score.share }) : '',
          ),
        },
    {
      key: 'result',
      label: t('Result'),
      sort: resultLabel,
      className: 'p-0',
      render: linked(resultLabel),
    },
    {
      key: 'reason',
      label: tc('training', 'Started by'),
      sort: (e) => triggerLabel(e, unit.task),
      className: 'p-0 text-muted-foreground',
      render: linked((e) => triggerLabel(e, unit.task)),
    },
  ];
  // The action column, only where some row offers it.
  if (onUse && unit.history.some((e) => e.canUse))
    columns.push({
      key: 'use',
      label: '',
      className: 'py-1 text-right',
      render: (e) =>
        e.canUse ? (
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onUse(e)}>
            {t('Use this model')}
          </Button>
        ) : null,
    });
  return (
    <DataTable
      id="model-trainings"
      scope={scope}
      rows={unit.history}
      rowKey={(e) => e.runId}
      columns={columns}
      defaultSort={{ key: 'date', dir: 'desc' }}
      showCount={false}
    />
  );
};

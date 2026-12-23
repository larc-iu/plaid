import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, PinOff } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { markingOf } from '@/components/shared/marking.js';
import { t } from '@ui/lib/i18n.js';
import { LinkMenu } from './LinkMenu.jsx';
import { MachineMark } from './MachineMark.jsx';
import { machineMade } from './noteMarks.js';
import { sentenceOf } from './noteSearches.js';
import { IconButton, MoveButton } from './NoteSearch.jsx';
import { SentenceLine } from './SentenceLine.jsx';

/**
 * A pinned sentence as it is now. `search` is the one it
 * was pinned from and `count` that search's count, when there still is one: an
 * example the search no longer finds says so.
 */
export const NoteExample = ({
  example,
  search,
  count,
  documents,
  projectId,
  fields,
  onAccept,
  onUnpin,
  onLink,
  writing,
  onMoveBy,
  onMove,
  first,
  last,
}) => {
  // undefined while it is read, null when it is gone, false when it failed.
  const [row, setRow] = useState(undefined);
  const [attempt, setAttempt] = useState(0);
  const { doc, sentence } = example;
  useEffect(() => {
    let current = true;
    sentenceOf(documents, { doc, sentence }).then(
      (found) => current && setRow(found),
      () => current && setRow(false),
    );
    return () => {
      current = false;
    };
  }, [documents, doc, sentence, attempt]);

  const plan = count?.plan;
  const marking = useMemo(() => markingOf(plan?.elements), [plan]);
  const [found, setFound] = useState(null);
  useEffect(() => {
    let current = true;
    setFound(null);
    if (plan) {
      documents.matches(plan, doc).then(
        (matchesIn) => current && setFound(() => matchesIn),
        () => {},
      );
    }
    return () => {
      current = false;
    };
  }, [documents, plan, doc]);
  // `found` is of the search before until its effect has run.
  const matches = search && row && found ? found(row.sentence) : undefined;

  return (
    <li className="flex items-start gap-3 py-2" data-example={sentence}>
      {row ? (
        <SentenceLine
          projectId={projectId}
          row={row}
          fields={fields}
          matched={matches?.matched}
          marking={marking}
          entries={plan?.entries}
          onLink={writing ? onLink : null}
        >
          {matches === null && (
            <span>{t('No longer found by {handle}', { handle: search.handle })}</span>
          )}
        </SentenceLine>
      ) : (
        <p className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
          {row === null && t('This sentence no longer exists.')}
          {row === undefined && t('Loading…')}
          {row === false && (
            <>
              {t('Failed to load this sentence.')}
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => {
                  setRow(undefined);
                  setAttempt((n) => n + 1);
                }}
              >
                {t('Try again')}
              </Button>
            </>
          )}
        </p>
      )}
      <div className="flex shrink-0 items-center">
        {machineMade(example) && <MachineMark onAccept={onAccept} />}
        {!(first && last) && (
          <>
            <IconButton
              icon={ArrowUp}
              label={t('Move up')}
              disabled={first}
              onClick={() => onMoveBy(-1)}
            />
            <IconButton
              icon={ArrowDown}
              label={t('Move down')}
              disabled={last}
              onClick={() => onMoveBy(1)}
            />
          </>
        )}
        {row && <LinkMenu row={row} fields={fields} onLink={onLink} iconOnly />}
        {onMove && <MoveButton onClick={onMove} />}
        {row === null ? (
          <Button variant="outline" size="sm" className="h-7" onClick={onUnpin}>
            {t('Remove')}
          </Button>
        ) : (
          <IconButton icon={PinOff} label={t('Unpin')} onClick={onUnpin} />
        )}
      </div>
    </li>
  );
};

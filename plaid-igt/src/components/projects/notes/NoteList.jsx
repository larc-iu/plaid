import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table';
import { compareNames } from '@ui/domain/collation.js';
import { t } from '@ui/lib/i18n.js';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { Explained } from './Explained.jsx';
import { hasUnexpectedHits, searchesOf } from './noteModel.js';
import { reviewOf } from './noteReview.js';
import { useNoteCounts } from './useNoteCounts.js';
import { WarningMark } from './WarningMark.jsx';
import { formatNumber } from '@ui/lib/formatNumber.js';

/** The notes with how many claims each has, how many are checked and how many
 * have changed since, and any that is not saved or has a search with hits where
 * none are expected. Only the searches that expect none are counted for it, again
 * when `applied` changes. */
export const NoteList = ({ notes, problemOf, client, project, applied, hrefOf }) => {
  const layerInfo = useMemo(() => getIgtLayerInfo(project), [project]);
  const patterns = useMemo(
    () =>
      notes.flatMap((note) =>
        searchesOf(note)
          .filter((s) => s.expectNone)
          .map((s) => s.pattern),
      ),
    [notes],
  );
  const { countFor } = useNoteCounts(client, project, layerInfo, patterns, applied);
  const isUnexpected = (note) =>
    searchesOf(note).some((s) => hasUnexpectedHits(s, countFor(s.pattern)));
  const rows = useMemo(
    () =>
      notes.map((note) => {
        const states = note.claims.map((c) => reviewOf(c).state);
        const of = (state) => states.filter((s) => s === state).length;
        return {
          note,
          claims: states.length,
          checked: of('checked'),
          changed: of('changed'),
        };
      }),
    [notes],
  );

  // Each cell is the link, since an anchor cannot wrap a table row.
  const cell = ({ note }, children) => (
    <Link to={hrefOf(note.id)} className="block">
      {children}
    </Link>
  );
  const number = (key, label, width = 'w-28') => ({
    key,
    label,
    align: 'right',
    headerClassName: width,
    className: 'tabular-nums',
    render: (row) => cell(row, formatNumber(row[key])),
    sort: (row) => row[key],
  });
  const columns = [
    {
      key: 'title',
      label: t('Title'),
      render: (row) =>
        cell(
          row,
          <>
            {row.note.title.trim() ? (
              <span className="font-medium">{row.note.title}</span>
            ) : (
              <span className="text-muted-foreground">{t('Untitled')}</span>
            )}
            {isUnexpected(row.note) && (
              <Explained by={t('Found by a search marked “Expect no hits”')}>
                <WarningMark className="ms-2 align-middle text-xs">
                  {t('Unexpected hits')}
                </WarningMark>
              </Explained>
            )}
            {problemOf(row.note.id) && (
              <span className="ms-2 text-xs text-destructive">{t('Not saved')}</span>
            )}
          </>,
        ),
      sort: (row) => row.note.title,
      compare: compareNames,
    },
    number('claims', t('Claims')),
    number('checked', t('Checked')),
    number('changed', t('Edited since checked'), 'w-48'),
  ];
  return (
    <DataTable
      id="grammar-notes"
      scope={project.id}
      rows={rows}
      rowKey={(row) => row.note.id}
      columns={columns}
      defaultSort={{ key: 'title', dir: 'asc' }}
      countLabel={(v) => t('{total} {n, plural, one {note} other {notes}}', v)}
    />
  );
};

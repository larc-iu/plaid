import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { DataTable } from '@ui/components/shared/data-table';
import { compareNames } from '@ui/domain/collation.js';
import { t, tc } from '@ui/lib/i18n.js';
import { reviewOf } from './noteReview.js';

/** The notes with how many claims each has, how many are checked and how many
 * have changed since, and any that is not saved. */
export const NoteList = ({ notes, problemOf, project, hrefOf }) => {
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
  const number = (key, label) => ({
    key,
    label,
    align: 'right',
    headerClassName: 'w-28',
    className: 'tabular-nums',
    render: (row) => cell(row, row[key].toLocaleString()),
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
    number('changed', tc('claims', 'Changed')),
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

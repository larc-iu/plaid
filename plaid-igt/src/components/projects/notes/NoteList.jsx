import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { DataTable } from '@ui/components/shared/data-table';
import { compareNames } from '@ui/domain/collation.js';
import { t, tc } from '@ui/lib/i18n.js';
import { getIgtLayerInfo } from '@/domain/layerInfo';
import { reviewOf } from './noteReview.js';
import { useNoteCounts } from './useNoteCounts.js';

/** The notes with how many claims each has, how many are checked and how many
 * have changed since, and any that is not saved. Only the searches of checked claims are counted. */
export const NoteList = ({ notes, problemOf, client, project, hrefOf }) => {
  const layerInfo = useMemo(() => getIgtLayerInfo(project), [project]);
  const patterns = useMemo(
    () =>
      notes.flatMap((n) =>
        n.claims.filter((c) => c.checked).flatMap((c) => c.searches.map((s) => s.pattern)),
      ),
    [notes],
  );
  const { countFor } = useNoteCounts(client, project, layerInfo, patterns);
  const rows = useMemo(
    () =>
      notes.map((note) => {
        const states = note.claims.map((c) => reviewOf(c, countFor).state);
        const of = (state) => states.filter((s) => s === state).length;
        return {
          note,
          claims: states.length,
          checked: of('checked'),
          changed: of('changed'),
          counting: of('counting') > 0,
          failed: of('failed') > 0,
        };
      }),
    [notes, countFor],
  );

  // Each cell is the link, since an anchor cannot wrap a table row.
  const cell = ({ note }, children) => (
    <Link to={hrefOf(note.id)} className="block">
      {children}
    </Link>
  );
  const number = (key, label, shown) => ({
    key,
    label,
    align: 'right',
    headerClassName: 'w-28',
    className: 'tabular-nums',
    render: (row) => cell(row, shown(row)),
    sort: (row) => row[key],
  });
  // A count that is not known leaves both numbers open.
  const reviewed = (key) => (row) => {
    if (row.counting) return <Loader2 className="ms-auto h-3.5 w-3.5 animate-spin" />;
    if (row.failed) return <span title={t('Failed to count')}>–</span>;
    return row[key].toLocaleString();
  };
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
    number('claims', t('Claims'), (row) => row.claims.toLocaleString()),
    number('checked', t('Checked'), reviewed('checked')),
    number('changed', tc('claims', 'Changed'), reviewed('changed')),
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

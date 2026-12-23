import { useMemo, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { DataTable } from '@ui/components/shared/data-table';
import { textIncludes } from '@ui/domain/collation.js';
import { t, tc } from '@ui/lib/i18n.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/ui/select';

// How often each value occurs among the matches, instead of the matches.
//
// Grew answers this with `cluster`, which is in the unsupported residue, so the
// same pattern is re-run as a grouped aggregate: the hits are never fetched and
// the server does the counting. The fields offered are the ones a UD pattern
// can name: a node's columns and features, and a named edge's label.
const COLUMNS = ['lemma', 'upos', 'xpos'];

const SEARCH = { match: (row, query) => textIncludes(String(row.value), query) };

export const CountBy = ({ nodes, edges, rows, total, busy, onCount, onPick }) => {
  const [choice, setChoice] = useState('');
  // What the rows on screen were counted by, which is not `choice` once the
  // select has been changed again. Narrowing needs the field the values belong
  // to, so it reads this and not the picker.
  const [ran, setRan] = useState(null);

  // Every "node.field" the pattern makes available. A FEATS key is not offered
  // by name because a pattern does not say which keys exist; FEATS as a whole
  // counts the `Key=Value` strings, which is what the picker's values look like.
  const options = useMemo(() => {
    const out = [];
    // A name is a node or an edge, never both. The compiler can report a name
    // in `nodes` that is really an edge (see `e.label` in quickSearch.js), and
    // offering `e.lemma` would be offering a search that cannot match.
    const edgeNames = new Set(edges || []);
    for (const node of (nodes || []).filter((n) => !edgeNames.has(n))) {
      for (const column of COLUMNS)
        out.push({ value: `${node}.${column}`, label: `${node}.${column}` });
      out.push({ value: `${node}.FEATS`, label: `${node}.FEATS` });
    }
    for (const edge of edges || []) out.push({ value: `${edge}.label`, label: `${edge}.label` });
    return out;
  }, [nodes, edges]);

  if (!options.length) return null;

  const run = () => {
    const [node, field] = choice.split('.');
    if (!node || !field) return;
    setRan({ node, field });
    onCount({ node, field });
  };

  // A node's field becomes a clause on that node. An edge's label cannot: it
  // belongs in the arc, and rewriting the arc the pattern already has is a
  // different gesture from adding to it.
  const pick = onPick && ran && ran.field !== 'label' ? ran : null;

  const columns = [
    {
      key: 'value',
      label: t('Value'),
      sort: (r) => String(r.value).toLowerCase(),
      render: (r) =>
        pick ? (
          <button
            type="button"
            className="text-left font-medium hover:underline"
            title={t('Narrow the search to {node}.{field} = {value}', {
              node: pick.node,
              field: pick.field,
              value: r.value,
            })}
            onClick={() => onPick(pick.node, pick.field, r.value)}
          >
            {r.value}
          </button>
        ) : (
          r.value
        ),
    },
    {
      key: 'count',
      label: t('Matches'),
      align: 'right',
      className: 'tabular-nums',
      sort: (r) => r.count,
      render: (r) => r.count,
    },
    {
      key: 'share',
      label: t('Share'),
      align: 'right',
      className: 'tabular-nums text-muted-foreground',
      sort: (r) => r.count,
      render: (r) => (total ? `${Math.round((r.count / total) * 100)}%` : ''),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">{t('Count by')}</span>
        <Select value={choice} onValueChange={setChoice} disabled={busy}>
          <SelectTrigger className="h-8 w-48" aria-label={t('Count by')}>
            <SelectValue placeholder={t('Pick a field')} />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" disabled={busy || !choice} onClick={run}>
          {busy ? t('Counting…') : tc('verb', 'Count')}
        </Button>
      </div>
      {rows && (
        <DataTable
          id="search-counts"
          rows={rows}
          columns={columns}
          rowKey={(r) => r.value}
          empty={t('Nothing matched.')}
          countLabel={(v) => t('{total} {n, plural, one {value} other {values}}', v)}
          noMatch={t('No values match.')}
          defaultSort={{ key: 'count', dir: 'desc' }}
          search={SEARCH}
        />
      )}
    </div>
  );
};

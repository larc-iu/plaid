import { settleKey } from '@ui/domain/pendingIds.js';
import { madeFrom } from '@/domain/madeMorphemes.js';

// A cell key is `<kind>:<id>:<field>`, or `mf:<id>` for a morpheme's form, or
// `mf:<id>:<n>` for its piece n (from 1) when it is in several:
// `or` a word's orthography, `wa` a word's annotation, `ma` a morpheme's,
// `sa` a sentence's. The id may itself hold a colon (`virtual:<word>`), and so
// may the field.

// A cell key's kind, the row it names as written in the key, and the field
// ('' for `mf:`, or the piece's number). The one parser of a cell key: nothing else splits one.
export const cellKeyParts = (key) => {
  const k = key ?? '';
  const at = k.indexOf(':');
  if (at < 0) return { kind: k, row: '', field: '' };
  const kind = k.slice(0, at);
  const rest = k.slice(at + 1);
  const row = /^(virtual:[^:]+|[^:]+)/.exec(rest)?.[1] ?? '';
  const field = rest.slice(row.length + 1);
  return { kind, row, field };
};

/**
 * The one name of a cell through its row's life: every pending id settled, and
 * the morpheme this page made for an unanalyzed word under the virtual id it
 * was made from (madeMorphemes.js), so what is held for the cell follows it
 * when the morpheme is made and when the making is refused.
 */
export const canonicalCellKey = (key) => {
  const settled = settleKey(key);
  const { kind, row } = cellKeyParts(settled);
  if (kind !== 'ma' && kind !== 'mf') return settled;
  const virtualId = madeFrom(row);
  if (!virtualId) return settled;
  return `${kind}:${settleKey(virtualId)}${settled.slice(kind.length + 1 + row.length)}`;
};

/** The morpheme among `morphemes` that `row`, a virtual id, names now, or null. */
export const morphemeMadeFor = (morphemes, row) =>
  (morphemes || []).find((m) => {
    const from = madeFrom(m.id);
    return from != null && settleKey(from) === row;
  }) ?? null;

// Whether two cell keys name the same cell of the same row. A morpheme column
// is drawn by POSITION in its word (see _morphemes in grid.js), so after a
// refetch the same input can hold another morpheme, one another writer made.
// That is a different cell, and what was typed into it was meant for the
// first.
export const sameCell = (a, b) => {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return canonicalCellKey(a) === canonicalCellKey(b);
};

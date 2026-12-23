// Renaming a label of the project's sentence links (Settings, Annotation,
// Sentence links): every link holding the label takes the new one, in the
// same batch as the list and the rule that holds the links to it, so no
// write in it is refused for a label the list no longer has. One operation
// in History.

import { MAX_BATCH_OPS } from '@larc-iu/plaid-client';
import { sameNameIgnoringCase } from './nameMatch.js';
import { IGT_NAMESPACE } from './igtConfig.js';
import { chunk } from './bulk.js';
import { LINK_LABELS_KEY, linkLabelsOf, linksConstraints } from './sentenceLinks.js';
import { msg } from '@ui/lib/i18n.js';

// The most writes the links are sent in. A batch past MAX_BATCH_OPS is sent
// as several requests, and this one has to stay whole, with the list and the
// rule beside the links.
const MAX_WRITES = MAX_BATCH_OPS - 2;

// The most links one query names: past it the rename is refused, as a
// corpus that large would hold the write lock too long in one batch.
const MAX_LINKS = 100_000;

// What a rename is refused with (t() where shown).
const RENAME_REFUSALS = Object.freeze({
  listed: msg('This label is listed already.'),
  empty: msg('A label cannot be empty.'),
  tooMany: msg('Too many links use this label to rename it at once.'),
});

/** The audit label of a rename, as History names it. */
const OPERATION = 'Rename a sentence link label'; // i18n-ignore: an audit label, stored

/**
 * Why renaming `from` to `to` is refused, as a RENAME_REFUSALS message, or
 * null. A label already listed (in any case but `from`'s own) is refused:
 * two labels are never merged.
 */
export const renameRefusal = (labels, from, to) => {
  const name = (to ?? '').trim();
  if (!name) return RENAME_REFUSALS.empty;
  if (labels.some((l) => l !== from && sameNameIgnoringCase(l, name)))
    return RENAME_REFUSALS.listed;
  return null;
};

/**
 * Rename label `from` of the links layer `linksLayer` (as a project read
 * holds it, config and constraints) to `to`. Returns
 * `{refused}` (a RENAME_REFUSALS message) or `{renamed: n}`, the number of
 * links that took the new label. Throws what the server refuses, such as a
 * list changed since it was read (409).
 */
export async function renameLinkLabel(client, linksLayer, from, to) {
  const labels = linkLabelsOf(linksLayer);
  const refused = renameRefusal(labels, from, to);
  if (refused) return { refused };
  const name = to.trim();
  if (name === from) return { renamed: 0 };
  const res = await client.query({
    find: ['?r', '?d'],
    where: [
      ['relation', '?r', { layer: linksLayer.id, value: from }],
      ['document', '?d', {}],
      ['=', '?r.doc', '?d'],
    ],
    limit: MAX_LINKS,
  });
  if (res?.truncated) return { refused: RENAME_REFUSALS.tooMany };
  const rows = (res?.results || []).map((r) => [String(r[0]), String(r[1])]);
  // One write per document, so that each document is named on its own change:
  // "Your last edit", the project's History and the activity count read it
  // there. Where that is more writes than one batch holds, the links are
  // written together and the change names none.
  const byDocument = Map.groupBy(rows, ([, documentId]) => documentId);
  const perDocument = [...byDocument.values()].flatMap((of) => chunk(of));
  const writes = perDocument.length > MAX_WRITES ? chunk(rows) : perDocument;
  const next = labels.map((l) => (l === from ? name : l));
  await client.withOperation(OPERATION, () =>
    client.batched((b) => {
      for (const part of writes) {
        b.relations.bulkUpdate(part.map(([id]) => ({ id, value: name })));
      }
      b.relationLayers.setConfig(linksLayer.id, IGT_NAMESPACE, LINK_LABELS_KEY, next, undefined, {
        expected: labels,
      });
      b.relationLayers.setConstraints(
        linksLayer.id,
        IGT_NAMESPACE,
        linksConstraints(next),
        undefined,
        { expected: linksLayer.constraints?.[IGT_NAMESPACE] ?? null },
      );
    }),
  );
  return { renamed: rows.length };
}

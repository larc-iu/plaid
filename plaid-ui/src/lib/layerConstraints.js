// Moved to plaid-convert/src/ui/lib/layerConstraints.js, but for the
// declaration through a client, which asks a server and writes there, and is
// the apps'. The package decides (settleLayerConstraints, declareEach), and
// this asks and writes.
import { isConstraintViolation, statusOf } from '../../../plaid-convert/src/ui/lib/errors.js';
import {
  BUNDLE,
  declareEach,
  settleLayerConstraints,
} from '../../../plaid-convert/src/ui/lib/layerConstraints.js';

export * from '../../../plaid-convert/src/ui/lib/layerConstraints.js';

/**
 * Declare the rules in `wanted` whose stored list differs.
 *
 * @param {object} client - a PlaidClient
 * @param {Array<{kind: 'token'|'span'|'relation', layerId: string, namespace: string,
 *   constraints: Array<object>, stored: Array<object>|null}>} wanted
 * @param {{canManage?: boolean, repair?: boolean}} options - only a maintainer
 *   declares. With `repair: false` no stored data is changed: a rule the data
 *   breaks is left out even when it has a remedy, and is pending with its
 *   types under `repair` and the number of violations under `repairCount`.
 * @returns {Promise<{changed: boolean, repaired: boolean, pending: Array<object>}>}
 *   `changed` when a list was declared, `repaired` when stored data was
 *   changed (the caller reloads), `pending` for each layer with rules left
 *   undeclared, naming them.
 */
export async function ensureLayerConstraints(
  client,
  wanted,
  { canManage = false, repair = true } = {},
) {
  if (!canManage) return { changed: false, repaired: false, pending: [] };
  return settleLayerConstraints(
    {
      check: (w, rules) => client[BUNDLE[w.kind]].checkConstraints(w.layerId, rules),
      declareAll: (toDeclare, pendingOf) => declareOnServer(client, toDeclare, pendingOf),
    },
    wanted,
    { repair },
  );
}

/** ensureLayerConstraints' declarations through `client`, in one audited operation. */
async function declareOnServer(client, toDeclare, pendingOf) {
  const result = { changed: false, repaired: false };
  await client.withOperation(
    'Set up layer rules', // i18n-ignore: an audit label, sent to the server
    async () => {
      const toRepair = toDeclare.filter((p) => p.repair.length);
      if (toRepair.length) {
        const answers = await client.batched((b) =>
          toRepair.forEach((p) =>
            b[BUNDLE[p.entry.kind]].repairConstraints(p.entry.layerId, p.repair),
          ),
        );
        // A batch answers `{status, headers, body}` per operation.
        result.repaired = answers.some((a) => a.body?.repaired?.length > 0);
      }

      const declare = (api, w, list) =>
        api[BUNDLE[w.kind]].setConstraints(w.layerId, w.namespace, list, undefined, {
          expected: w.stored ?? null,
        });
      if (toDeclare.length > 1) {
        try {
          await client.batched((b) => toDeclare.forEach((p) => declare(b, p.entry, p.target)));
          result.changed = true;
          return;
        } catch (e) {
          if (!isConstraintViolation(e) && statusOf(e) !== 409) throw e;
        }
      }
      // One layer, or one refusal rolled the whole batch back: declare each
      // on its own, taking out the rules each refusal names.
      const one = await declareEach(
        toDeclare,
        (w, list) => declare(client, w, list),
        pendingOf,
        (w) => client[BUNDLE[w.kind]].get(w.layerId),
      );
      if (one) result.changed = true;
    },
    { kind: 'repair' },
  );
  return result;
}

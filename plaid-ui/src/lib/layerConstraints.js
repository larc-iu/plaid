// The declaration of an app's layer rules (plaid-core's layer constraints),
// shared by every app. Each app builds the list it wants for each layer it
// owns from its layer info (a pure `wantedConstraints`), and its setup (or a
// one-off script, as administrator) hands it here: a layer whose stored list
// differs is checked, repaired first when the check finds data its rules with
// a remedy would change, then declared. A rule the stored data still breaks
// (one with no remedy: two heads on a word, a cycle, an off-list value, or a
// repair a lock held off) is refused by the server. The layer is then
// declared with the rest of its list, and the refused rules are returned
// under `pending`. A later call checks only those rules, and declares them
// once the data no longer breaks them. No app calls this when a document
// opens.

import { isConstraintViolation, statusOf } from './errors.js';
import { violationCountOf, violationsOf } from '../../../plaid-client-js/src/constraints.js';

const REMEDIABLE = new Set(['coextensive', 'single-span', 'single-link', 'same-ancestor']);

const BUNDLE = { token: 'tokenLayers', span: 'spanLayers', relation: 'relationLayers' };

// A value with every object's keys in order, so two lists that differ only in
// key order compare equal.
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value;
};

/** Whether two constraint lists are the same (absent and empty alike). */
export const sameConstraints = (a, b) =>
  JSON.stringify(canonical(a?.length ? a : [])) === JSON.stringify(canonical(b?.length ? b : []));

const sameRule = (a, b) => sameConstraints([a], [b]);

/**
 * Queue on batch `b`, ahead of a settings save's declaration on a layer that
 * holds none of the app's rules yet, the repair of what core can repair (a
 * doubled annotation, say), as the declaration would have. Then only
 * a violation with no remedy refuses the save. True when it queued one.
 */
export const queueRepairOfBareLayer = (b, { kind, layerId, constraints, stored }) => {
  if (stored?.length || !constraints?.some((c) => REMEDIABLE.has(c.type))) return false;
  b[BUNDLE[kind]].repairConstraints(layerId, constraints);
  return true;
};

/** The list a layer read holds for `namespace`, or null. */
export const storedConstraints = (layer, namespace) => layer?.constraints?.[namespace] ?? null;

// The total a checkConstraints answer (camelCased) gives. A refusal's is violationCountOf's.
const violationTotal = (answer) => answer?.violationCount ?? answer?.violations?.length ?? 0;

const typesOf = (violations) => [...new Set((violations || []).map((v) => v.constraint))];

/**
 * The rules of `entry` still out when its layer holds part of the list it
 * wants (an earlier call declared the rest), else null.
 */
const stillOut = (entry) => {
  const stored = entry.stored || [];
  if (!stored.length) return null;
  if (!stored.every((s) => entry.constraints.some((c) => sameRule(s, c)))) return null;
  return entry.constraints.filter((c) => !stored.some((s) => sameRule(s, c)));
};

/**
 * What a declaration does for one entry: the list to declare, the list
 * to repair first, and the rules left pending. Reads only: the rules with a
 * remedy are repaired only when a check finds the stored data breaks them
 * (H9-FIRST-OPEN-3: a repair holds the write lock for the whole layer, and
 * clean data is the rule). The rules an earlier call left out that have no
 * remedy are checked for `pending`.
 *
 * `check(rules)` answers what the server's check of `rules` on the entry's
 * layer answers over the stored data (`{violations, violationCount}`): the
 * one thing this asks, so the decision is the same whoever answers it (a
 * server, or a reading of a plan with none).
 */
const planRules = async (entry, check, mayRepair = true) => {
  const out = stillOut(entry);
  const fixable = (out ?? entry.constraints).filter((c) => REMEDIABLE.has(c.type));
  // Every rule with a remedy is repaired when any is broken: the check lists
  // at most 100 violations, so their types do not say which are.
  const fixAnswer = fixable.length ? await check(fixable) : null;
  const repair = violationTotal(fixAnswer) > 0 ? fixable : [];
  if (repair.length && !mayRepair) {
    // Not to be repaired here: the rules that need it stay out, pending,
    // and the rest is declared as if they were not wanted.
    const rest = { ...entry, constraints: entry.constraints.filter((c) => !repair.includes(c)) };
    const plan = await planRules(rest, check, false);
    const pending = plan.pending ?? { constraints: [], violationCount: 0 };
    return {
      ...plan,
      entry,
      pending: {
        constraints: [...repair.map((c) => c.type), ...pending.constraints],
        violationCount: violationTotal(fixAnswer) + pending.violationCount,
        repair: repair.map((c) => c.type),
        repairCount: violationTotal(fixAnswer),
      },
    };
  }
  if (!out) return { entry, target: entry.constraints, repair, pending: null };
  const unfixable = out.filter((c) => !REMEDIABLE.has(c.type));
  let broken = [];
  let count = 0;
  if (unfixable.length) {
    const answer = await check(unfixable);
    count = violationTotal(answer);
    broken = typesOf(answer?.violations);
    if (count && !broken.length) broken = unfixable.map((c) => c.type);
  }
  const keep = (c) => !broken.includes(c.type);
  return {
    entry,
    target: entry.constraints.filter(keep),
    repair,
    pending: broken.length ? { constraints: broken, violationCount: count } : null,
  };
};

/**
 * The plan of each entry of `wanted` whose stored list differs (`planRules`),
 * in order, `check(entry, rules)` answering each check. With `repair: false`
 * a rule with a remedy the data breaks is pending rather than repaired.
 */
async function rulePlans(wanted, check, { repair = true } = {}) {
  const plans = [];
  for (const w of wanted.filter((x) => !sameConstraints(x.stored, x.constraints))) {
    plans.push(await planRules(w, (rules) => check(w, rules), repair));
  }
  return plans;
}

/** The plans whose list to declare differs from the one stored. */
const plansToDeclare = (plans) => plans.filter((p) => !sameConstraints(p.entry.stored, p.target));

const pendingEntry = (entry, constraints, violationCount, needs) => ({
  layerId: entry.layerId,
  kind: entry.kind,
  namespace: entry.namespace,
  constraints,
  violationCount,
  ...(needs?.repair?.length ? { repair: needs.repair, repairCount: needs.repairCount } : {}),
});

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

/**
 * What ensureLayerConstraints does, over a server given as two calls:
 * `check(entry, rules)`, a check's answer, and `declareAll(toDeclare,
 * pendingOf)`, which declares the plans `plansToDeclare` gives (repairing
 * first where a plan says), adds what a refusal names to `pendingOf`, and
 * answers `{changed, repaired}`. Answers `{changed, repaired, pending}`. The
 * app's server is a client (ensureLayerConstraints), and the converter's is
 * the planned data, so both decide in this one sequence.
 */
export async function settleLayerConstraints(server, wanted, { repair = true } = {}) {
  const result = { changed: false, repaired: false, pending: [] };
  // Reads only: each layer is checked before anything is written, so clean
  // data is declared with no repair, and a layer the data still breaks costs
  // its checks.
  const plans = await rulePlans(wanted, server.check, { repair });
  if (!plans.length) return result;
  const pendingOf = new Map();
  for (const p of plans) if (p.pending) pendingOf.set(p.entry.layerId, { ...p.pending });
  const toDeclare = plansToDeclare(plans);
  if (toDeclare.length) {
    const done = await server.declareAll(toDeclare, pendingOf);
    result.changed = !!done.changed;
    result.repaired = !!done.repaired;
  }
  result.pending = pendingAfter(plans, pendingOf);
  return result;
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

/**
 * Declare each plan of `toDeclare` on its own, `declare(entry, list)` the
 * declaration, taking out the rules each refusal names to declare the rest.
 * An empty list is declared too: it takes off a rule the layer holds and is
 * no longer wanted. What a refusal names is added to `pendingOf` (by layer
 * id). A declaration refused because another maintainer declared meanwhile
 * (409) leaves theirs, `changedElsewhere(entry)` told of it. True when a
 * list was declared. Decides nothing it asks: a server or a reading of a
 * plan with none answers the declarations.
 */
export async function declareEach(toDeclare, declare, pendingOf, changedElsewhere) {
  let changed = false;
  for (const { entry: w, target } of toDeclare) {
    let list = target;
    // The first refusal counts every violation of the rules refused.
    let counted = false;
    while (!sameConstraints(w.stored, list)) {
      try {
        await declare(w, list);
        changed = true;
        break;
      } catch (e) {
        if (isConstraintViolation(e)) {
          const named = typesOf(violationsOf(e));
          const held = pendingOf.get(w.layerId) ?? { constraints: [], violationCount: 0 };
          if (!counted) held.violationCount += violationCountOf(e);
          counted = true;
          for (const t of named) if (!held.constraints.includes(t)) held.constraints.push(t);
          pendingOf.set(w.layerId, held);
          const next = list.filter((c) => !named.includes(c.type));
          if (next.length === list.length) break;
          list = next;
        } else if (statusOf(e) === 409) {
          await changedElsewhere(w);
          break;
        } else {
          throw e;
        }
      }
    }
  }
  return changed;
}

/**
 * The pending list `ensureLayerConstraints` answers: for each plan in order,
 * its layer's rules left out (`pendingOf`, by layer id: the plans' own
 * pending, and what a declaration was refused for), with what it needs.
 * Without refusals, `pendingOf` is the plans' own pending.
 */
function pendingAfter(
  plans,
  pendingOf = new Map(plans.filter((p) => p.pending).map((p) => [p.entry.layerId, p.pending])),
) {
  const out = [];
  for (const p of plans) {
    const held = pendingOf.get(p.entry.layerId);
    if (held) out.push(pendingEntry(p.entry, held.constraints, held.violationCount, p.pending));
  }
  return out;
}

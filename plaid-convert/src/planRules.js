// The rules a plan puts in force after its last request (`rulesAfter`,
// PLAN-SHAPE.md), decided over the planned rows with the app's own
// functions: what runPlannedImport's rulesAfterInForce asks a server, a
// check here answers over the rows (served/rules.js). The layers' stored
// lists change as the server's would, and the warnings are the app's.
//
// A rule that needs a repair of the data is a PlanGap: a repair changes
// annotations, and what core does to them is not modelled here.

import {
  declareEach,
  pendingAfter,
  plansToDeclare,
  rulePlans,
  sameConstraints,
} from '../../plaid-ui/src/lib/layerConstraints.js';
import {
  igtRulesWanted,
  notInForceAfter,
  withoutRefusedLists,
} from '../../plaid-igt/src/domain/igtConstraints.js';
import { doublesIn } from '../../plaid-igt/src/domain/doubles.js';
import {
  otherRuleEntries,
  otherRulesNotInForce,
  otherRulesNotSet,
} from '../../plaid-igt/src/import/native/otherLayers.js';
import { rulesNotSetNote } from '../../plaid-igt/src/import/runProjectImport.js';
import { notInForceText } from '../../plaid-igt/src/components/projects/settings/refusedValues.js';
import {
  checkAnswer,
  checkRule,
  constraintRefusal,
  refusedValues,
  validateList,
} from './served/rules.js';
import { refused } from './served/server.js';
import { PlanGap } from './planGap.js';

const NAMESPACE = /^[a-z][a-zA-Z0-9]*$/;

/**
 * What a server answers the rule calls with over `docs` (the planned rows),
 * `layers` the planned layers by id, each `constraints` map changed by a
 * declaration as the server would change it.
 */
function rulesServer(layers, docs) {
  const layerOf = (id, kind) => {
    const layer = layers.get(id);
    if (layer?.kind !== kind) throw refused(404, { error: `Layer ${id} does not exist` });
    return layer;
  };
  return {
    check: (w, rules, limit = 100) => {
      const layer = layerOf(w.layerId, w.kind);
      return checkAnswer(docs, layer, validateList(w.kind, layer, rules, layers), limit);
    },
    refusedValues: (layerId, rule) => refusedValues(layerOf(layerId, 'span'), rule),
    declare: (w, list) => {
      const layer = layerOf(w.layerId, w.kind);
      const ns = w.namespace;
      if (!NAMESPACE.test(ns) || ['check', 'repair'].includes(ns)) {
        throw refused(400, {
          error: `Namespace "${ns}" must start with a lowercase letter and hold only letters and digits`,
        });
      }
      const cs = validateList(w.kind, layer, list, layers);
      if (!sameConstraints(w.stored ?? null, layer.constraints[ns] ?? null)) {
        throw refused(409, {
          error: "This namespace's constraints on the layer changed since they were read.",
          'constraints-changed': true,
        });
      }
      const vs = cs.flatMap((c) => checkRule(docs, { ...c, ns, layer }));
      if (vs.length) throw constraintRefusal(vs, (id) => layers.get(id)?.name);
      const next = { ...layer.constraints };
      if (cs.length) next[ns] = cs;
      else delete next[ns];
      layer.constraints = next;
    },
  };
}

/** ensureLayerConstraints' outcome for `wanted` over the planned rows: `{pending}`. */
async function ensured(server, wanted, repair) {
  const plans = await rulePlans(wanted, server.check, { repair });
  if (!plans.length) return { pending: [] };
  const pendingOf = new Map();
  for (const p of plans) if (p.pending) pendingOf.set(p.entry.layerId, { ...p.pending });
  const toDeclare = plansToDeclare(plans);
  if (toDeclare.some((p) => p.repair.length)) {
    throw new PlanGap('rules whose declaration repairs the data are not read');
  }
  // A batch of declarations stands when each would stand on its own, and
  // one refusal rolls it back for each to be declared on its own: either
  // way, each is declared on its own.
  await declareEach(
    toDeclare,
    async (w, list) => server.declare(w, list),
    pendingOf,
    async () => {},
  );
  return { pending: pendingAfter(plans, pendingOf) };
}

/**
 * The warnings putting `rulesAfter` in force gives (rulesAfterInForce's),
 * other apps' rules first, then IGT's, the layers' stored lists changed to
 * what the server would hold. `projectRead()` answers the project as read
 * now, and `readDocument(id)` a planned document as read with its body.
 */
export async function rulesAfterOfPlan({ rulesAfter, layers, docs, projectRead, readDocument }) {
  const warnings = [];
  const server = rulesServer(layers, docs);
  const kept = (err) => {
    if (err instanceof PlanGap) throw err;
  };
  for (const r of rulesAfter?.other || []) {
    try {
      const { pending } = await ensured(server, otherRuleEntries(r, new Map()), true);
      for (const p of pending) warnings.push(otherRulesNotInForce(r, p));
    } catch (err) {
      kept(err);
      warnings.push(otherRulesNotSet(r, err));
    }
  }
  if (rulesAfter?.igt) {
    const repair = !!rulesAfter.igt.repair;
    try {
      const asked = igtRulesWanted(projectRead());
      if (asked.wanted.length) {
        const { entries, notInForce } = await withoutRefusedLists(
          asked,
          async (layerId, rule) => server.refusedValues(layerId, rule),
          5,
        );
        const { pending } = await ensured(server, entries, repair);
        await notInForceAfter({ ...asked, notInForce, pending, repair }, async (layerId) => {
          const w = { kind: 'span', layerId };
          const all = server.check(w, [{ type: 'single-span' }], Infinity);
          return doublesIn(all, readDocument, layerId, 0);
        });
        warnings.push(...notInForce.map((f) => notInForceText([f])));
      }
    } catch (err) {
      kept(err);
      warnings.push(rulesNotSetNote(err));
    }
  }
  return warnings;
}

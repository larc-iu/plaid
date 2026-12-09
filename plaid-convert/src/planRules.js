// The rules a plan puts in force after its last request (`rulesAfter`,
// PLAN-SHAPE.md), decided by the app's own sequence (rulesAfterInForce in
// plaid-igt/src/import/rulesAfter.js, settleLayerConstraints in plaid-ui's
// layerConstraints.js) over a server that answers from the planned rows: a
// check here answers over the rows (served/rules.js). The layers' stored
// lists change as the server's would, and the warnings are the app's.
//
// A rule that needs a repair of the data is a PlanGap: a repair changes
// annotations, and what core does to them is not modelled here.

import { declareEach, sameConstraints, settleLayerConstraints } from './ui/lib/layerConstraints.js';
import { doublesIn } from './igt/domain/doublesIn.js';
import { rulesAfterInForce } from './igt/import/rulesAfter.js';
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
    refusedValues: (layerId, rule) => refusedValues(layerOf(layerId, 'span'), rule, layers),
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

/**
 * The server rulesAfterInForce asks, answered from `docs` (the planned
 * rows) and `layers`, `readDocument(id)` a planned document as read.
 */
function planServer(server, readDocument) {
  return {
    ensure: (wanted, { repair = true } = {}) =>
      settleLayerConstraints(
        {
          check: server.check,
          declareAll: async (toDeclare, pendingOf) => {
            if (toDeclare.some((p) => p.repair.length)) {
              throw new PlanGap('rules whose declaration repairs the data are not read');
            }
            // A batch of declarations stands when each would stand on its
            // own, since each rule is checked against the data alone, never
            // against another rule of the batch, and one refusal rolls it
            // back for each to be declared on its own: either way, each is
            // declared on its own. A rule kind that reads another layer's
            // rules would end that.
            const one = await declareEach(
              toDeclare,
              async (w, list) => server.declare(w, list),
              pendingOf,
              async () => {},
            );
            return { changed: !!one, repaired: false };
          },
        },
        wanted,
        { repair },
      ),
    refusedValues: async (layerId, rule) => server.refusedValues(layerId, rule),
    doubles: async (layerId) => {
      const all = server.check({ kind: 'span', layerId }, [{ type: 'single-span' }], Infinity);
      return doublesIn(all, readDocument, layerId, 0);
    },
  };
}

/**
 * The warnings putting `rulesAfter` in force gives, other apps' rules first,
 * then IGT's, the layers' stored lists changed to what the server would
 * hold. `projectRead()` answers the project as read now, and
 * `readDocument(id)` a planned document as read with its body. A PlanGap
 * goes through, where the app would have told a failure.
 */
export async function rulesAfterOfPlan({ rulesAfter, layers, docs, projectRead, readDocument }) {
  return rulesAfterInForce(
    planServer(rulesServer(layers, docs), readDocument),
    rulesAfter,
    async () => projectRead(),
    { passThrough: (err) => err instanceof PlanGap },
  );
}

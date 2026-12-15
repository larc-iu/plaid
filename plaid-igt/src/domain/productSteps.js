import { serviceAccepts, serviceNeeds, serviceWrites } from '@larc-iu/plaid-client';

// The steps of a dialog that runs services one after another, one step per
// product, in a fixed order (Speech-to-text, Auto-analyze). A method is known
// only by what it declares: what it writes, what must be there before it runs, and
// what it uses when handed and otherwise makes itself.

// What a service declares.
export const declaredMethod = (service) => ({
  writes: serviceWrites(service),
  needs: serviceNeeds(service),
  accepts: serviceAccepts(service),
});

/**
 * Each step's state, by fixed rules and nothing else.
 *
 * - A ticked step whose method also writes an earlier step's product holds
 *   that step: the two are one choice, ticked or unticked together, and the
 *   method is shown once, at the later step. The latest step holds first.
 * - A step whose method writes an earlier product another step already holds
 *   cannot run (`taken`), nor can one that needs a product a later step
 *   holds, since it is made too late.
 * - A step whose method needs a product runs only when an earlier step that
 *   runs makes it, or the document has it (`missing` names the product).
 *
 * @param {string[]} order  the steps' products, in the order they run
 * @param {object} methods  by product: {writes, needs, accepts}, or null
 * @param {object} ticks    the boxes as the person left them, by product
 * @param {object} has      the products the document has, by product
 * @returns {object} by product: {on, held, missing, taken}. `held` is the
 *   product of the step that holds it, `on` whether it runs.
 */
export function productSteps(order, { methods, ticks, has }) {
  const holder = {};
  const taken = {};
  for (let i = order.length - 1; i >= 0; i--) {
    const step = order[i];
    const method = methods[step];
    if (holder[step] || !method) continue;
    const earlier = method.writes.filter((p) => {
      const at = order.indexOf(p);
      return at >= 0 && at < i;
    });
    // Taken whether ticked or not, and holding only while ticked.
    if (earlier.some((p) => holder[p])) taken[step] = true;
    else if (ticks[step]) for (const p of earlier) holder[p] = step;
  }

  const out = {};
  // Who makes a product: the step that holds it, else its own step.
  const runsBefore = (product, i) => {
    const maker = holder[product] ?? product;
    const at = order.indexOf(maker);
    return at >= 0 && at < i && !!out[maker]?.on;
  };
  order.forEach((step, i) => {
    if (holder[step]) return;
    const method = methods[step];
    if (!method) {
      out[step] = { on: false, held: null, missing: null, taken: false };
      return;
    }
    // A product it needs that a later step makes is made too late for it.
    const late = method.needs.some((p) => order.indexOf(holder[p]) > i);
    if (taken[step] || late) {
      out[step] = { on: false, held: null, missing: null, taken: true };
      return;
    }
    const missing = method.needs.find((p) => !has[p] && !runsBefore(p, i)) ?? null;
    out[step] = { on: !!ticks[step] && !missing, held: null, missing, taken: false };
  });
  for (const step of order) {
    if (holder[step])
      out[step] = { on: out[holder[step]].on, held: holder[step], missing: null, taken: false };
  }
  return out;
}

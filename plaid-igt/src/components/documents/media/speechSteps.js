import { PRODUCTS, serviceAccepts, serviceNeeds, serviceWrites } from '@larc-iu/plaid-client';

// The Speech-to-text dialog's steps, one per product, in the order they run.
// Each step offers the methods that write its product, and a method is known
// only by what it declares: what it writes, what a request must hand it, and
// what it uses when handed and otherwise makes itself. A built-in speech
// detector writes segments.
const SPEECH_STEPS = Object.freeze([PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS, PRODUCTS.TRANSCRIPT]);

const NONE = Object.freeze([]);

// What a spot's chosen method declares, or null when it has none.
export function methodOf(spot) {
  if (spot?.service) {
    return {
      writes: serviceWrites(spot.service),
      needs: serviceNeeds(spot.service),
      accepts: serviceAccepts(spot.service),
    };
  }
  if (spot?.builtin) return { writes: [PRODUCTS.SEGMENTS], needs: NONE, accepts: NONE };
  return null;
}

// Which of the task's services a step offers: the step a service's last
// written product belongs to, so a service that writes two products is
// offered once, at the later step.
const lastStep = (service) =>
  serviceWrites(service).reduce((at, p) => Math.max(at, SPEECH_STEPS.indexOf(p)), -1);
export const offersSegments = (service) => lastStep(service) === 0;
export const offersSpeakers = (service) => lastStep(service) === 1;
export const offersTranscript = (service) => lastStep(service) === 2;

// Whether a transcription service hears only inside the segments a request
// hands it.
export const needsSegments = (service) => serviceNeeds(service).includes(PRODUCTS.SEGMENTS);

// Whether a transcription service hears inside the segments a request hands
// it: it needs them, or accepts them.
export const takesSegments = (service) =>
  serviceNeeds(service).includes(PRODUCTS.SEGMENTS) ||
  serviceAccepts(service).includes(PRODUCTS.SEGMENTS);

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
 * @param {object} methods  {segments, speakers, transcript}: methodOf(spot)
 * @param {object} ticks    the boxes as the person left them, by product
 * @param {object} has      the products the document has, by product
 * @returns {object} by product: {on, held, missing, taken}. `held` is the
 *   product of the step that holds it, `on` whether it runs.
 */
export function speechSteps({ methods, ticks, has }) {
  const holder = {};
  const taken = {};
  for (let i = SPEECH_STEPS.length - 1; i >= 0; i--) {
    const step = SPEECH_STEPS[i];
    const method = methods[step];
    if (holder[step] || !method) continue;
    const earlier = method.writes.filter((p) => {
      const at = SPEECH_STEPS.indexOf(p);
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
    const at = SPEECH_STEPS.indexOf(maker);
    return at >= 0 && at < i && !!out[maker]?.on;
  };
  SPEECH_STEPS.forEach((step, i) => {
    if (holder[step]) return;
    const method = methods[step];
    if (!method) {
      out[step] = { on: false, held: null, missing: null, taken: false };
      return;
    }
    // A product it needs that a later step makes is made too late for it.
    const late = method.needs.some((p) => SPEECH_STEPS.indexOf(holder[p]) > i);
    if (taken[step] || late) {
      out[step] = { on: false, held: null, missing: null, taken: true };
      return;
    }
    const missing = method.needs.find((p) => !has[p] && !runsBefore(p, i)) ?? null;
    out[step] = { on: !!ticks[step] && !missing, held: null, missing, taken: false };
  });
  for (const step of SPEECH_STEPS) {
    if (holder[step])
      out[step] = { on: out[holder[step]].on, held: holder[step], missing: null, taken: false };
  }
  return out;
}

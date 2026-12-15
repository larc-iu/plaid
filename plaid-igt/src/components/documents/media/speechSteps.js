import { PRODUCTS, serviceAccepts, serviceNeeds, serviceWrites } from '@larc-iu/plaid-client';
import { declaredMethod, productSteps } from '@/domain/productSteps.js';

// The Speech-to-text dialog's steps, one per product, in the order they run.
// Each step offers the methods that write its product, and a method is known
// only by what it declares: what it writes, what must be there before it runs, and
// what it uses when handed and otherwise makes itself. A built-in speech
// detector writes segments.
const SPEECH_STEPS = Object.freeze([PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS, PRODUCTS.TRANSCRIPT]);

const NONE = Object.freeze([]);

// What a spot's chosen method declares, or null when it has none.
export function methodOf(spot) {
  if (spot?.service) return declaredMethod(spot.service);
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

// Each step's state, by the fixed rules of productSteps.
export const speechSteps = (args) => productSteps(SPEECH_STEPS, args);

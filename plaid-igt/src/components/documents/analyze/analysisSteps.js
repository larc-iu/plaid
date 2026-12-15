import { PRODUCTS, TASKS, serviceField, serviceWrites, servesTask } from '@larc-iu/plaid-client';
import { declaredMethod, productSteps } from '@/domain/productSteps.js';

// Auto-analyze's steps that write an analysis, by what each online service
// declares and nothing else (productSteps.js). Segment and gloss is one step
// unless an online service writes only one of morphemes and glosses: then it
// is two, Segment and Gloss. A service that writes both is offered at Gloss
// and holds Segment, as one choice. Each service that writes a named field is
// a step of its own after them, Tag <field>, while the project has the field.
// Every one of these steps writes to the document, which is read again after
// each, so a step reads what the steps before it wrote there and is handed
// nothing. What a service needs says only when its step can run.
const ANALYSIS_STEPS = Object.freeze([PRODUCTS.MORPHEMES, PRODUCTS.GLOSSES]);

const writes = (service, product) => serviceWrites(service).includes(product);

// Which services a step offers. Module-level, so a spot's list is not worked
// out again on each render (useServiceSpot's `include`).
export const writesTranslation = (service) => writes(service, PRODUCTS.TRANSLATION);
export const writesMorphemesAndGlosses = (service) =>
  writes(service, PRODUCTS.MORPHEMES) && writes(service, PRODUCTS.GLOSSES);
export const offersMorphemes = (service) =>
  writes(service, PRODUCTS.MORPHEMES) && !writes(service, PRODUCTS.GLOSSES);
export const offersGlosses = (service) => writes(service, PRODUCTS.GLOSSES);

const online = (services, task) =>
  (services || []).filter((s) => s.online !== false && servesTask(s, task));

// Whether Segment and gloss is two steps: an online analysis service writes
// only one of the two.
export const splitsAnalysis = (services) =>
  online(services, TASKS.ANALYZE).some(
    (s) => writes(s, PRODUCTS.MORPHEMES) !== writes(s, PRODUCTS.GLOSSES),
  );

/**
 * The project's field a tagger names: by its layer id when it declares one,
 * else the one field of its scope with exactly its name. None when there is
 * no such field, or when two fields of the scope share the name.
 *
 * @param {{scope, name, id?}} declared  serviceField(service)
 * @param {object} existing  existingFields(project): {scope: [{name, id}]}
 * @returns {{scope, name, id} | null}
 */
const projectFieldOf = (declared, existing) => {
  if (!declared) return null;
  if (declared.id !== undefined) {
    for (const [scope, fs] of Object.entries(existing || {})) {
      const f = fs.find((x) => x.id === declared.id);
      if (f) return { scope, name: f.name, id: f.id };
    }
    return null;
  }
  // name-ok: the service itself declares which field it fills, by scope and exact name.
  const named = (existing?.[declared.scope] || []).filter((f) => f.name === declared.name);
  return named.length === 1 ? { scope: declared.scope, ...named[0] } : null;
};

// The online services that each fill a field the project has, one Tag step
// each: `{service, field}`, the field the project's own.
export const taggersOf = (services, existing) =>
  online(services, TASKS.TAG)
    .map((service) => ({ service, field: projectFieldOf(serviceField(service), existing) }))
    .filter((t) => t.field !== null);

// Each Tag step's key, under which its box is remembered.
export const tagKey = (service) => `tag:${service.serviceId}`;

/**
 * The state of each step that writes an analysis.
 *
 * @param {object} segment  Segment's chosen service, null when it is one step
 * @param {object} gloss    Gloss's (or Segment and gloss's) chosen service
 * @param {object[]} taggers the Tag steps' services, in order
 * @param {(key: string) => boolean} ticked  a step's box as the person left it
 * @param {object} has      the products the document has, by product
 * @returns {{morphemes, glosses, tags}} productSteps' state for Segment
 *   (morphemes) and Gloss (glosses), and each Tag step's `{on, missing}` by
 *   its key. A Tag step needs what an earlier step that runs makes, or what
 *   the document has.
 */
export function analysisSteps({ segment, gloss, taggers, ticked, has }) {
  const out = productSteps(ANALYSIS_STEPS, {
    methods: {
      [PRODUCTS.MORPHEMES]: segment ? declaredMethod(segment) : null,
      [PRODUCTS.GLOSSES]: gloss ? declaredMethod(gloss) : null,
    },
    ticks: { [PRODUCTS.MORPHEMES]: ticked('segment'), [PRODUCTS.GLOSSES]: ticked('analyze') },
    has,
  });
  const made = (p) => !!has[p] || !!out[p]?.on;
  const tags = {};
  for (const tagger of taggers) {
    const missing = declaredMethod(tagger).needs.find((p) => !made(p)) ?? null;
    tags[tagKey(tagger)] = { on: ticked(tagKey(tagger)) && !missing, missing };
  }
  return { morphemes: out[PRODUCTS.MORPHEMES], glosses: out[PRODUCTS.GLOSSES], tags };
}

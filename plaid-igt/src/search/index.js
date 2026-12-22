// The search pattern language: text to core queries. Framework-free, and with
// relative imports only, so plain node and the tests of another package load
// it. conformance.json is what a port of it is held to.

export { compileSearch } from './compile.js';
export { SearchPatternError } from './errors.js';
export { searchTarget } from './target.js';
export {
  countedPlaces,
  formElements,
  formOf,
  formPattern,
  joinsFor,
  placeFields,
  settledJoins,
  simplePattern,
} from './simple.js';
export { targetChoices } from './targets.js';
export { countByKeys, countResults, findMarks, findResults, findTargets } from './run.js';
export { completionAt, narrowed, valueOption } from './complete.js';
export { refinePattern } from './refine.js';

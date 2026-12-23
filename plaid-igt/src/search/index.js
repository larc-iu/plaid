// The search pattern language: text to core queries. Framework-free, and with
// relative imports only, so plain node and the tests of another package load
// it. conformance.json is what a port of it is held to.

export { compileSearch } from './compile.js';
export { SearchPatternError } from './errors.js';
export { hasSeveralMarks, patternMarks } from './marks.js';
export { searchTarget } from './target.js';
export {
  ROWS_MAX,
  countedPlaces,
  formElements,
  formOf,
  formPattern,
  joinUnder,
  joinsFor,
  placeFields,
  settledJoins,
  simplePattern,
} from './simple.js';
export { targetChoices } from './targets.js';
export { countByKeys, countResults, findResults, findTargets, otherCases } from './run.js';
export { letterCases } from './letterCases.js';
export { accepted, completionAt, narrowed, valueOption } from './complete.js';
export { entryIdsIn } from './entries.js';
export { valueMatches } from './values.js';
export { refinePattern } from './refine.js';

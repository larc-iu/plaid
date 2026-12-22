// The search pattern language: text to core queries. Framework-free, and with
// relative imports only, so plain node and the tests of another package load
// it. conformance.json is what a port of it is held to.

export { compileSearch, ROW_CAP } from './compile.js';
export { SearchPatternError } from './errors.js';
export { parse } from './parser.js';
export { searchTarget } from './target.js';
export { simplePattern } from './simple.js';
export { countByKeys, countResults, findResults } from './run.js';

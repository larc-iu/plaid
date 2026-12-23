// plaid-igt's search pattern compiler (src/search/index.js compileSearch) and
// its reading of a project (searchTarget), run over the cases
// test_search_pattern_mirror.py writes, so the agent's port can be compared
// with them: the same queries for every pattern, or the same error.
//
// Reads {targets, limits, cases: [[pattern, target index]], uncapped: [pattern],
// rules: [ignored-tokens config], names: [field name], texts: [text], projects:
// [project as the Python client gives it]} from the JSON file argv[2]. The
// uncapped patterns are read with no limits from a server.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (path) => import(pathToFileURL(resolve(REPO, path)).href);
const { compileSearch, letterCases, searchTarget } = await load("plaid-igt/src/search/index.js");
const { fieldName, quote } = await load("plaid-igt/src/search/literals.js");
const { wordValueSpec } = await load("plaid-convert/src/igt/domain/igtConfig.js");

const { targets, limits, cases, uncapped, rules, names, texts, projects } = JSON.parse(
  readFileSync(process.argv[2], "utf8"),
);
// The keys searchTarget reads, as this client spells them.
const CAMEL = { text_layers: "textLayers", token_layers: "tokenLayers", span_layers: "spanLayers" };
const camel = (x) =>
  Array.isArray(x)
    ? x.map(camel)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.entries(x).map(([k, v]) => [CAMEL[k] ?? k, k === "config" ? v : camel(v)]),
        )
      : x;
const read = (limits) => ([pattern, target]) => {
  try {
    const plan = compileSearch(pattern, targets[target], { limits });
    return {
      kind: plan.kind,
      results: plan.results,
      units: plan.units,
      byDoc: plan.byDoc(),
      sentences: plan.sentences(),
      values: plan.values?.() ?? null,
    };
  } catch (e) {
    if (e.name !== "SearchPatternError") throw e;
    return { error: { message: e.message, line: e.line, col: e.col, sourceLine: e.sourceLine } };
  }
};
// null for a pattern that cannot be read.
const looked = ([pattern]) => {
  try {
    return letterCases(pattern);
  } catch (e) {
    if (e.name !== "SearchPatternError") throw e;
    return null;
  }
};
process.stdout.write(
  JSON.stringify({
    plans: cases.map(read(limits)),
    letterCases: cases.map(looked),
    uncapped: uncapped.map((pattern) => read(undefined)([pattern, 0])),
    targets: projects.map((p) => searchTarget(camel(p))),
    wordValues: rules.map(wordValueSpec),
    names: names.map(fieldName),
    texts: texts.map(quote),
  }),
);

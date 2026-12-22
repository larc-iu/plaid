// plaid-igt's search pattern compiler (src/search/index.js compileSearch) and
// its reading of a project (searchTarget), run over the cases
// test_search_pattern_mirror.py writes, so the agent's port can be compared
// with them: the same queries for every pattern, or the same error.
//
// Reads {targets, limits, cases: [[pattern, target index]], rules: [ignored-tokens
// config], names: [field name], texts: [text]} from the JSON file argv[2].
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (path) => import(pathToFileURL(resolve(REPO, path)).href);
const { compileSearch } = await load("plaid-igt/src/search/index.js");
const { fieldName, quote } = await load("plaid-igt/src/search/literals.js");
const { wordValueSpec } = await load("plaid-convert/src/igt/domain/igtConfig.js");

const { targets, limits, cases, rules, names, texts } = JSON.parse(
  readFileSync(process.argv[2], "utf8"),
);
const read = ([pattern, target]) => {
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
process.stdout.write(
  JSON.stringify({
    plans: cases.map(read),
    wordValues: rules.map(wordValueSpec),
    names: names.map(fieldName),
    texts: texts.map(quote),
  }),
);

// plaid-igt's rule for a word a person typed whole, run over the word states
// test_typed_whole_mirror.py generates, so plaid_client.workflows.igt.derive
// can be compared with it answer by answer.
//
// Reads a JSON file of cases as argv[2] and writes the answers to stdout. The
// `@ui` alias is mapped to plaid-ui's source as vite maps it.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@ui/")) {
      const name = specifier.slice(4);
      const path = resolve(
        ROOT,
        "plaid-ui/src",
        /\.\w+$/.test(name) ? name : `${name}.js`,
      );
      return next(pathToFileURL(path).href, context);
    }
    return next(specifier, context);
  },
});

const memory = await import(
  pathToFileURL(resolve(ROOT, "plaid-igt/src/domain/analysisMemory.js")).href
);

// A word as derive.js hands it to the grid.
const tokenOf = ({ surface, morphemes }) => ({
  content: surface,
  annotations: {},
  vocabItem: null,
  morphemes: morphemes.map((m) => ({
    content: surface,
    metadata: m.metadata,
    annotations: { Gloss: m.gloss },
    vocabItem: m.link ? { id: "item" } : null,
  })),
});

const { words, pieces } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const answers = words.map((w) => {
  const token = tokenOf(w);
  return {
    form: memory.personsForm(w.morphemes[0].metadata),
    unanalyzed: memory.isUnanalyzedWord(token),
    fits: pieces.map((forms) =>
      memory.takesAnalysis(token, {
        word: { fields: {} },
        morphemes: forms.map((form) => ({ form })),
      }),
    ),
  };
});
process.stdout.write(JSON.stringify(answers));

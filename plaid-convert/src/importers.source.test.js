import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// importers.js restates two defaults that the screens compute inline, in a
// component and in a React hook, where the converter cannot run them. Each
// copy is guarded here: when the screen's own code changes, this fails, and
// the copy in importers.js is brought into step (or, better, the default
// moves into plaid-igt/src/import, which phase 3 of the converter does).

const IGT_SRC = join(dirname(fileURLToPath(import.meta.url)), '../../plaid-igt/src');
const source = (path) => readFileSync(join(IGT_SRC, path), 'utf8').replace(/\s+/g, ' ');
const squeeze = (s) => s.replace(/\s+/g, ' ').trim();

describe('the screens still compute the defaults importers.js copies', () => {
  it('the FLEx screen ticks the analysis writing systems that carry data', () => {
    expect(source('components/projects/ImportFlexProject.jsx')).toContain(
      squeeze(`const used = new Set([
        ...ir.wsUsage.wordGloss,
        ...ir.wsUsage.morphGloss,
        ...ir.wsUsage.freeTranslation,
        ...ir.wsUsage.literalTranslation,
        ...ir.wsUsage.note,
        ...ir.wsUsage.lexGloss,
        ...ir.wsUsage.lexDefinition,
      ]);
      const analysisWssAvailable = [
        ...ir.writingSystems.analysis.filter((ws) => used.has(ws)),
        ...[...used].filter((ws) => !ir.writingSystems.analysis.includes(ws)),
      ];`),
    );
  });

  it('the FLEx screen starts with every lexicon field, the file’s POS language and no variants', () => {
    const screen = source('components/projects/ImportFlexProject.jsx');
    expect(screen).toContain('setSelectedLexFields(new Set(ir.lexiconFields.map((f) => f.name)));');
    expect(screen).toContain('setPosWs(ir.posWs ?? null);');
    expect(screen).toContain('const [importVariants, setImportVariants] = useState(false);');
    expect(screen).toContain(
      'setOrthoNames(Object.fromEntries(build.orthographyWss.map((ws) => [ws, ws])));',
    );
  });

  it('the ELAN review names a new project’s fields as FieldWorks would', () => {
    const hook = source('components/projects/elan/useElanBatch.js');
    expect(hook).toContain(
      squeeze(`export const fieldTierEntries = (nodes, roles) =>
        nodes
          .map((node) => ({
            key: node.key,
            name: defaultFieldName(node),
            scope: SCOPE_OF_ROLE[roles[node.key]],
          }))
          .filter((e) => e.scope);`),
    );
    expect(hook).toContain(
      'const newFieldNames = (nodes, roles) => fieldWorksFieldNames(fieldTierEntries(nodes, roles));',
    );
    expect(hook).toContain('const [recordMediaName, setRecordMediaName] = useState(true);');
    expect(source('components/projects/ImportElanProject.jsx')).toContain(
      "setProjectName((name) => name || 'ELAN corpus');",
    );
  });
});

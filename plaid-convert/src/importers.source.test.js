import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// importers.js restates the defaults the import screens set inline, in
// components and in a React hook, where they cannot be imported. Each line
// below is the line of a screen that sets one of them, and the test fails
// when any changes: the copy in importers.js is then brought into step (or,
// better, the default moves into plaid-igt/src/import, phase 3's work).

const IGT_SRC = join(dirname(fileURLToPath(import.meta.url)), '../../plaid-igt/src');
const source = (path) => readFileSync(join(IGT_SRC, path), 'utf8').replace(/\s+/g, ' ');
const squeeze = (s) => s.replace(/\s+/g, ' ').trim();

const FLEX = 'components/projects/ImportFlexProject.jsx';
const ELAN = 'components/projects/ImportElanProject.jsx';
const ELAN_REVIEW = 'components/projects/elan/useElanBatch.js';
const CLDF = 'components/projects/ImportCldfProject.jsx';
const NATIVE = 'components/projects/ImportNativeProject.jsx';

/** [screen, the line that sets the default, what importers.js copies of it] */
const DEFAULTS = [
  [FLEX, "kind: 'FLEx',", 'the record kind of a backup'],
  [FLEX, "kind: 'FLEx .flextext',", 'the record kind of texts'],
  [FLEX, "operation: 'Import FLEx project',", 'the operation of a backup'],
  [FLEX, "operation: 'Import FLEx texts',", 'the operation of texts'],
  [FLEX, 'sourceName: name, fileCount: 1, projectName: name,', 'a backup names project and source'],
  [
    FLEX,
    'sourceName: one ? picked[0].name : `${picked[0].name} and ${picked.length - 1} more`,',
    'the source of texts',
  ],
  [
    FLEX,
    "projectName: one ? picked[0].name.replace(/\\.flextext$/i, '') : '',",
    'the name of texts',
  ],
  [
    FLEX,
    `const used = new Set([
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
    ];`,
    'the writing systems that carry data',
  ],
  [FLEX, 'setSelectedWss(new Set(analysisWssAvailable));', 'all of them ticked'],
  [FLEX, 'setSelectedTexts(new Set(build.documents.map((d) => d.guid)));', 'every text'],
  [FLEX, 'setPosWs(ir.posWs ?? null);', "the file's POS language"],
  [
    FLEX,
    'setSelectedLexFields(new Set(ir.lexiconFields.map((f) => f.name)));',
    'every lexicon field',
  ],
  [
    FLEX,
    'setOrthoNames(Object.fromEntries(build.orthographyWss.map((ws) => [ws, ws])));',
    'orthographies named by their writing system',
  ],
  [FLEX, "const [lexiconMode, setLexiconMode] = useState('new');", 'a new lexicon'],
  [FLEX, "setLexiconMode('new');", 'a new lexicon, again on read'],
  [FLEX, 'setLexiconName(null);', 'the default lexicon name'],
  [FLEX, 'const defaultLexiconName = `${projectName.trim()} Lexicon`;', 'which is this'],
  [FLEX, 'const [importVariants, setImportVariants] = useState(false);', 'no variants'],
  [ELAN, 'const batch = useElanBatch();', "the review's own defaults"],
  [ELAN, "useProjectImportRun({ client, kind: 'ELAN' })", 'the record kind'],
  [ELAN, "setProjectName((name) => name || 'ELAN corpus');", 'the project name'],
  [
    ELAN,
    'return start({ setupData: () => deriveSetupData(batch.build, projectName.trim()),',
    'no source in the record',
  ],
  [ELAN_REVIEW, 'skipEmptyTiers = false,', 'empty tiers kept'],
  [ELAN_REVIEW, 'namesFor = newFieldNames,', 'FieldWorks field names'],
  [ELAN_REVIEW, 'ignoredTokens = undefined,', "a new project's ignored tokens"],
  [
    ELAN_REVIEW,
    'const newFieldNames = (nodes, roles) => fieldWorksFieldNames(fieldTierEntries(nodes, roles));',
    'newFieldNames, copied as newProjectFieldNames',
  ],
  [
    ELAN_REVIEW,
    'const suggested = result.consistent ? result.suggested : {};',
    'the suggested roles',
  ],
  [ELAN_REVIEW, 'const placed = namesFor?.(result.nodes, suggested) ?? {};', 'names from them'],
  [
    ELAN_REVIEW,
    'const [recordMediaName, setRecordMediaName] = useState(true);',
    'the media name recorded',
  ],
  [CLDF, 'setOptions(deriveImportOptions(parsed));', "the dataset's own options"],
  [CLDF, "setProjectName(parsed.title || file.name.replace(/\\.zip$/i, ''));", 'the project name'],
  [CLDF, 'source: dataset?.title ?? null,', 'the source'],
  [
    NATIVE,
    "setProjectName(parsed.manifest.project?.name || file.name.replace(/\\.zip$/i, ''));",
    'the project name',
  ],
  [NATIVE, 'source: archive.manifest?.project?.name ?? null,', 'the source'],
  [
    NATIVE,
    'setupData: () => deriveSetupData(archive.manifest, projectName.trim(), archive.vocabularies),',
    'setup from the manifest and vocabularies',
  ],
];

describe('the screens still set the defaults importers.js copies', () => {
  for (const [file, line, what] of DEFAULTS) {
    it(`${file.split('/').pop()}: ${what}`, () => {
      expect(source(file)).toContain(squeeze(line));
    });
  }
});

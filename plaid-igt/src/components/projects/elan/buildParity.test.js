// The screen and the command line build an ELAN import through the same
// code: the same files and settings give the same documents, and so the
// same plan, a word made only of marks kept on both (RP39 H1).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildOf } from './useElanImport.js';
import { asStored, read } from '../../../../../plaid-convert/src/api.js';
import { readEaf } from '../../../../../plaid-convert/src/igt/import/elan/readEaf.js';
import { readTextGrid } from '../../../../../plaid-convert/src/igt/import/elan/readTextGrid.js';
import { withPresets } from '../../../../../plaid-convert/src/igt/import/elan/settings.js';
import { matchMediaFiles } from '../../../../../plaid-convert/src/igt/import/elan/buildDocuments.js';
import {
  planElanProject,
  planEmptyElanProject,
} from '../../../../../plaid-convert/src/igt/import/elan/plan.js';

import { getIgnoredTokensConfig } from '@/utils/tokenizationUtils';
import { eafXml, settingsOf } from '../../../../../plaid-convert/test/elanOutcomes.js';

const TYPES = { assoc: 'Symbolic_Association', subdiv: 'Symbolic_Subdivision' };
// Two speakers, words of a tier with marks alone among them ("…", "****"),
// a sentence with no words of a tier whose text holds a mark, and a gloss.
const XML = eafXml(
  [
    {
      id: 'tx@A',
      anns: [
        ['s1', 'ya … se fue ****', 0, 1000],
        ['s2', 'no sé …', 1000, 2000],
      ],
    },
    { id: 'tx@B', anns: [['b1', 'mhm ##', 2000, 2500]] },
    { id: 'ft@A', type: 'assoc', parent: 'tx@A', anns: [['f1', 'he left', 's1']] },
    {
      id: 'wd@A',
      type: 'subdiv',
      parent: 'tx@A',
      anns: [
        ['w1', 'ya', 's1'],
        ['w2', '…', 's1', 'w1'],
        ['w3', 'se', 's1', 'w2'],
        ['w4', 'fue', 's1', 'w3'],
        ['w5', '****', 's1', 'w4'],
      ],
    },
    {
      id: 'mb@A',
      type: 'subdiv',
      parent: 'wd@A',
      anns: [
        ['m1', 'ya', 'w1'],
        ['m2', '****', 'w5'],
      ],
    },
    { id: 'ge@A', type: 'assoc', parent: 'mb@A', anns: [['g1', 'already', 'm1']] },
  ],
  TYPES,
);
const CHOSEN = {
  'tx@': 'sentences',
  'wd@': 'words',
  'mb@': 'morphemes',
  'ge@': 'glosses',
  'ft@': 'onSentence',
};

// Ids in the order asked for, the same on both sides.
// The rule for words to skip the screen reads off a project made new for
// the import, as ImportElanNewProject makes it.
const NEW_PROJECT_RULE = getIgnoredTokensConfig(
  asStored(planEmptyElanProject('New', { mint: counter() })).project,
);

function counter() {
  let n = 0;
  return () => `00000000-0000-7000-8000-${String((n += 1)).padStart(12, '0')}`;
}

describe('the screen and the command line', () => {
  it('build the same documents from the same files and settings', async () => {
    const file = readEaf(XML, 'story.eaf');
    const settings = withPresets([file], settingsOf(CHOSEN, [file]));
    // The screen, into a new project.
    const screen = buildOf([file], settings, {
      ...((m) => ({ mediaByFile: m.byFile, mediaTracks: m.tracks }))(matchMediaFiles([file], [])),
      recordMediaName: true,
      keepProperties: true,
      ignoredTokens: NEW_PROJECT_RULE,
      glossField: undefined,
    });
    const fromScreen = planElanProject(screen, 'Story', { mint: counter() });
    // The command line, with the same settings as its choices.
    const { plan: fromLine } = await read(
      [{ name: 'story.eaf', bytes: new TextEncoder().encode(XML) }],
      {
        from: 'eaf',
        choices: { name: { value: 'Story' }, roles: { value: CHOSEN } },
        mint: counter(),
      },
    );
    expect(fromLine).toEqual(fromScreen);
    // Every word of the tier is a word, those of marks alone too.
    const [doc] = screen.documents;
    const words = doc.words.filter((w) => w.sentenceIndex === 0);
    expect(words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'ya',
      '…',
      'se',
      'fue',
      '****',
    ]);
    expect(words[0].morphemes.map((m) => m.fields.Gloss)).toEqual(['already']);
    // B's sentence's text holds a mark alone: the words made of the
    // text are the same on both sides (the plans above), the mark no word.
    const made = doc.words.filter((w) => w.sentenceIndex === 2);
    expect(made.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['mhm']);
  });

  // RP39's two DoReCo TextGrids, read from larc, with its settings.
  const DORECO = '/home/lgessler/.plaid_fixtures/realdata/raw/doreco-more';
  const KAMAS = `${DORECO}/kama1351/x/doreco_kama1351_core_v2.0/doreco_kama1351_PKZ_1964_SU0205.TextGrid`;
  const JEJU = `${DORECO}/jeju1234/x/doreco_jeju1234_core_v2.0/doreco_jeju1234_jeju0045.TextGrid`;
  it.skipIf(!existsSync(KAMAS) || !existsSync(JEJU))(
    'build the same documents of DoReCo TextGrids, their words of marks alone kept',
    async () => {
      for (const [path, chosen] of [
        [KAMAS, { 'tx@': 'sentences', 'wd@': 'words', 'ref@': 'onSentence', 'ft@': 'onSentence' }],
        [
          JEJU,
          {
            'tx@': 'sentences',
            'wd@': 'words',
            'mb@': 'morphemes',
            'gl@': 'glosses',
            'ps@': 'onMorpheme',
            'ft@': 'onSentence',
            'ph@': 'onWord',
          },
        ],
      ]) {
        const name = path.split('/').pop();
        const bytes = readFileSync(path);
        const file = readTextGrid(new TextDecoder().decode(bytes), name);
        const all = { ...chosen };
        for (const t of file.tiers)
          all[t.id.includes('@') ? `${t.id.split('@')[0]}@` : t.id] ??= 'out';
        const settings = withPresets([file], settingsOf(all, [file]));
        const screen = buildOf([file], settings, {
          mediaByFile: new Map(),
          mediaTracks: new Map(),
          recordMediaName: true,
          keepProperties: true,
          ignoredTokens: NEW_PROJECT_RULE,
          glossField: undefined,
        });
        const fromScreen = planElanProject(screen, 'X', { mint: counter() });
        const { plan: fromLine } = await read([{ name, bytes }], {
          from: 'textgrid',
          choices: { name: { value: 'X' }, roles: { value: all } },
          mint: counter(),
        });
        // Compared as text: a real file's plan is too big for a diff.
        expect(JSON.stringify(fromLine) === JSON.stringify(fromScreen), name).toBe(true);
        // Every word interval of a word tier is a word, marks alone too.
        const intervals = file.tiers
          .filter((t) => t.id.startsWith('wd@'))
          .reduce((n, t) => n + t.annotations.filter((a) => a.value.trim()).length, 0);
        expect(screen.stats.words, name).toBe(intervals);
      }
    },
  );
});

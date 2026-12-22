// The Search tab's old single-field search beside the pattern the simple form
// writes for the same text, match and place: the same hits, accounting,
// frequencies and spreadsheet rows. Goes with the old path.
//
//   node --import ./e2e/live/aliases.mjs e2e/live/search-differential.mjs <core url> <token file> [project id]
//
// With no project id it makes a small project of its own and deletes it.

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import PlaidClient from '@larc-iu/plaid-client';
import { createSearchCorpus, FORMS, GLOSSES } from '../searchCorpus.js';
import { getIgtLayerInfo } from '../../src/domain/layerInfo.js';
import { labelText } from '../../../plaid-ui/src/lib/bidi.js';
import { simplePattern } from '../../src/search/index.js';
import { MATCH_TYPES, searchDomains } from '../../src/components/projects/search/searchQueries.js';
import { hitLevel } from '../../src/components/projects/search/hitsCsv.js';
import * as before from '../../src/components/projects/search/searchRunner.js';
import * as after from '../../src/components/projects/search/patternRunner.js';

const [url, tokenFile, projectId] = process.argv.slice(2);
const client = new PlaidClient(url, JSON.parse(readFileSync(tokenFile)).token);
const made = projectId
  ? null
  : await createSearchCorpus(client, { name: `differential ${Date.now()}`, documents: 15 });
const project = made?.project ?? (await client.projects.get(projectId));
const layerInfo = getIgtLayerInfo(project);
const domains = searchDomains(layerInfo, project.vocabs);

const TEXTS = projectId
  ? ['f1', 'f12', 'g1', '-NMZ', 'v', '^-', 'w1$', '?']
  : [
      ...FORMS,
      ...GLOSSES,
      'v',
      'V',
      'dog',
      'k',
      'A',
      ',',
      '.',
      '?',
      '^k',
      'a$',
      'k|b',
      '\\w',
      '[^a-z]',
      'a/',
      'zz',
      'á',
      'n',
      '.*',
      ' ',
    ];
const linkOf = (d, s) => `${d}/${s}`;

const shape = (r) => ({
  totalHits: r.totalHits,
  totalDocs: r.totalDocs,
  remainingHits: r.remainingHits,
  remainingDocs: r.remainingDocs,
  groups: r.groups
    .map((g) => ({
      docId: g.docId,
      docName: g.docName,
      docHits: g.docHits,
      capped: g.capped,
      // A document with more hits than are shown shows 500 of them. The old
      // search took any 500, so its rows are not compared.
      rows: g.capped
        ? null
        : g.rows.map(
            ({ sentenceId, sentenceIndex, text, marks, hitBegin, notes, translation }) => ({
              sentenceId,
              sentenceIndex,
              text,
              marks,
              hitBegin,
              notes: notes.map(labelText),
              translation,
            }),
          ),
    }))
    .sort((a, b) => b.docHits - a.docHits || (a.docId < b.docId ? -1 : 1)),
});
const attempt = async (f) => {
  try {
    return await f();
  } catch (err) {
    return { error: err.message };
  }
};

const tally = { compared: 0, same: 0, hits: 0 };
const check = (what, a, b) => {
  tally.compared += 1;
  if (isDeepStrictEqual(a, b)) tally.same += 1;
  else
    console.log(
      `DIFFERS ${what}\n  old ${JSON.stringify(a).slice(0, 700)}\n  new ${JSON.stringify(b).slice(0, 700)}`,
    );
};
for (const domain of domains)
  for (const { id: matchType } of MATCH_TYPES)
    for (const text of TEXTS) {
      if (!text.trim()) continue;
      const what = `${domain.label} ${matchType} ${JSON.stringify(text)}`;
      const pattern = simplePattern({ text, matchType, domain });
      const [oldHits, newHits] = await Promise.all([
        attempt(() => before.runHitsSearch(client, project, layerInfo, domain, text, matchType)),
        attempt(() => after.runPattern(client, project, layerInfo, pattern)),
      ]);
      if (oldHits.error || newHits.error) {
        check(`${what} (error)`, Boolean(oldHits.error), Boolean(newHits.error));
        continue;
      }
      tally.hits += oldHits.totalHits;
      check(what, shape(oldHits), shape(newHits));
      const [oldFreq, newFreq] = await Promise.all([
        before.runFreqSearch(client, domain, text, matchType),
        after.runPattern(
          client,
          project,
          layerInfo,
          simplePattern({ text, matchType, domain, values: true }),
        ),
      ]);
      check(
        `${what} frequencies`,
        [oldFreq.totalValues, oldFreq.totalHits, oldFreq.rows, oldFreq.allRows],
        [
          newFreq.totalValues,
          newFreq.totalHits,
          newFreq.rows.map((r) => [r.values[0], r.count]),
          newFreq.allRows.map((r) => [r.values[0], r.count]),
        ],
      );
      if (!hitLevel(domain)) continue;
      const [oldCsv, newCsv] = await Promise.all([
        before.runHitsDownload(client, project, layerInfo, domain, text, matchType, { linkOf }),
        after.downloadPattern(client, project, layerInfo, pattern, { linkOf }),
      ]);
      const sorted = ({ header, rows }) => ({ header, rows: rows.map((r) => r.join('\t')).sort() });
      check(`${what} spreadsheet`, sorted(oldCsv), sorted(newCsv));
    }
console.log(tally);
if (made) await client.projects.delete(made.projectId);
process.exit(tally.compared === tally.same ? 0 : 1);

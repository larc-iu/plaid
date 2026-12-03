// A document read again after every edit works out again only what the edit
// changed: buildDocumentGraph hands back each sentence whose inputs are as
// they were (its keeper), toUmrSentences each file sentence whose sentence
// object and standing in the file are, and validateDocument each sentence's
// findings while the sentences before it answer its checks as they did. Here
// that reading is held, after every step of random edit sequences on real
// corpora, to the same reading done from scratch by a fresh document over a
// copy of the raw document: the graph, the file sentences, every finding and
// the findings by sentence, the export and what it leaves out. And a sentence
// handed back as the object of the step before must show what a fresh read
// shows of the rest of the document (the old rule, the harness's `shownKey`), since
// the canvas draws a kept sentence's block no more.
//
// The documents, the edits (the canvas's own, and what another app or person
// does to the raw document, IGT's word, morpheme and gloss edits among them)
// and the comparison are in incrementalReadingHarness.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UmrDocument } from '../src/domain/UmrDocument.js';
import { recordingClient } from './recordingClient.js';
import {
  rng,
  sliceOf,
  MAPPINGS,
  projectWith,
  pick,
  EDITS,
  OTHERS,
  check,
} from './incrementalReadingHarness.js';

test('a document read again after each edit reads as a fresh one, and keeps what the edit left', async () => {
  const SEEDS = Number(process.env.UMR_INCR_SEEDS || 100);
  const STEPS = Number(process.env.UMR_INCR_STEPS || 30);
  const tally = { kept: 0, of: 0, edits: {}, refused: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rand = rng(seed);
    const { client } = recordingClient();
    const doc = new UmrDocument({
      raw: sliceOf(rand),
      client,
      project: projectWith(pick(rand, MAPPINGS)),
    });
    // A write the server would refuse refetches: nothing to refetch here.
    doc._reload = async () => {};
    doc.onError = () => {
      tally.refused += 1;
    };
    const log = [];
    const trail = () => `seed ${seed}, steps: ${log.join(', ')}`;
    check(doc, null, trail);
    for (let step = 0; step < STEPS; step++) {
      const before = { graph: doc.graph, sentences: new Set(doc.graph.sentences) };
      const other = rand() < 0.35;
      const names = Object.keys(other ? OTHERS : EDITS);
      const name = names[Math.floor(rand() * names.length)];
      log.push(name);
      tally.edits[name] = (tally.edits[name] || 0) + 1;
      if (other) OTHERS[name](doc, rand);
      else await EDITS[name](doc, rand);
      await doc.whenSaved?.();
      const { kept, of } = check(doc, before, trail);
      if (!other) {
        tally.kept += kept;
        tally.of += of;
      }
    }
  }
  // An edit by the canvas touches a sentence or two, so most are kept. A
  // keeper that kept nothing would pass every comparison above.
  if (process.env.UMR_INCR_TALLY) console.log(JSON.stringify(tally));
  assert.ok(tally.kept / tally.of > 0.5, `kept ${tally.kept} of ${tally.of}`);
});

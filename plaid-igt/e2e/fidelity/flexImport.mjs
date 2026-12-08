// The FLEx .fwbackup import, driven the way the import screen drives it, for
// the runs that need a real FieldWorks project on a core.
//
// Two steps, kept apart because the accounting run (flexAccount.mjs) counts
// what comes out of each: `parseBackup` reads the file and builds its texts,
// `importParsed` plans the import with the screen's defaults and sends it.

import { readFileSync } from 'node:fs';
import { buildDocuments } from '../../src/import/flex/buildDocuments.js';
import { readFwbackup } from '../../src/import/flex/fwbackup.js';
import { parseFwdata } from '../../src/import/flex/fwdataParser.js';
import { runFlexImport } from '../../src/import/flex/run.js';

/**
 * Read one .fwbackup and build its texts.
 *
 * `docCap` keeps only that many of the project's smallest texts, which is what
 * makes a sweep over real corpora quick enough to run often.
 */
export function parseBackup(path, { docCap = 0 } = {}) {
  const { name, xml } = readFwbackup(new Uint8Array(readFileSync(path)));
  const ir = parseFwdata(xml);
  const build = buildDocuments(ir);
  const stats = { ...build.stats };
  if (docCap > 0 && build.documents.length > docCap) {
    build.documents = [...build.documents]
      .sort((a, b) => a.words.length - b.words.length)
      .slice(0, docCap);
  }
  return { name, ir, build, stats };
}

/** Import what `parseBackup` read as a new project, as the screen does: planned, then sent. */
export async function importParsed(client, { ir, build }, name) {
  const { projectId, result } = await runFlexImport({
    client,
    source: { format: 'fwbackup', ir, build },
    choices: { projectName: name, lexicon: { name: `${name} Lexicon` } },
  });
  return { projectId, result };
}

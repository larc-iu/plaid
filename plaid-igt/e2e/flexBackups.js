import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, haveFixture } from '../src/test/fixturesDir.js';

// The FieldWorks backups the import specs read: the made-up one every machine
// has (plaid-convert/test/fixtures.js: a lexicon of six entries, two senses
// under one of them, and one text) with a note on one sense, and the Lezgi backup, a large real file,
// where it is there (lezgi.fwbackup in the fixtures folder,
// src/test/fixturesDir.js, or the file PLAID_FWBACKUP names).

const REAL = process.env.PLAID_FWBACKUP || fixture('lezgi.fwbackup');

// A lexicon field beyond the ones the import always takes, on the first sense
// ("fish"), which the review screen offers under Lexicon fields.
const SENSE_NOTE =
  '<SocioLinguisticsNote><AStr ws="en"><Run ws="en">Said by fishers.</Run></AStr></SocioLinguisticsNote>';

// Written by a node of its own: the fixtures zip with plaid-igt's fflate,
// which Playwright's loader does not find from plaid-convert (live/aliases.mjs).
const madeUp = () =>
  Buffer.from(
    execFileSync(
      process.execPath,
      [
        '--import',
        './e2e/live/aliases.mjs',
        '--input-type=module',
        '--eval',
        "import { fwbackup } from './../plaid-convert/test/fixtures.js';" +
          "import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';" +
          "const xml = strFromU8(unzipSync(fwbackup().bytes)['Lake.fwdata']);" +
          `const note = ${JSON.stringify(SENSE_NOTE)};` +
          "const noted = xml.replace(/(<rt class=.LexSense.[^>]*>)/, '$1' + note);" +
          "process.stdout.write(Buffer.from(zipSync({ 'Lake.fwdata': strToU8(noted) })).toString('base64'));",
      ],
      { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8' },
    ),
    'base64',
  );

/** What setInputFiles takes for the made-up backup, a project named Lake. */
export const madeUpBackup = () => ({
  name: 'Lake.fwbackup',
  mimeType: 'application/zip',
  buffer: madeUp(),
});

export const LEZGI = REAL;
export const haveLezgi = () => haveFixture(LEZGI, 'PLAID_FWBACKUP or PLAID_FIXTURES');

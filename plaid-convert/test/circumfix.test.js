// A circumfix through whole conversions: a FieldWorks backup's "ge-...-t" is
// one morpheme in two pieces in the archive and read back out of it, and in a
// .flextext written from it and read again.

import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { convert, importWithoutServer, readBackFiles } from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import { snapshotOfReads } from '../src/igt/fidelity/snapshotReads.js';
import { backupXml, entry, ref, uni } from './flexBackup.js';

const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-23T12:00:00.000Z', ...options });
const gloss = (text) => `<Gloss>${uni({ en: text })}</Gloss>`;
const bundle = (form, sense) =>
  `<Form><AStr ws="qaa"><Run ws="qaa">${form}</Run></AStr></Form><Sense>${ref(sense)}</Sense>`;
const xml = backupXml({
  rts: [
    entry('ge', { qaa: 'ge- ... -t' }, { ge1: gloss('PTCP') }, { type: 'circumfix' }),
    entry('sag', { qaa: 'sag' }, { sag1: gloss('say') }, { type: 'stem' }),
  ],
  words: [
    {
      form: 'gesagt',
      bundles: [bundle('ge-', 'ge1'), bundle('sag', 'sag1'), bundle('-t', 'ge1')],
    },
  ],
});
const backup = [{ name: 'P.fwbackup', bytes: zipSync({ 'P.fwdata': strToU8(xml) }) }];

const morphemesOf = async (reads) => {
  const { documents, vocabularies } = await snapshotOfReads(reads, { media: false });
  return {
    morphemes: documents[0].tokens
      .filter((t) => t.layer === 'token:morpheme')
      .map(({ metadata: { form, pieceGaps = null } }) => [form, pieceGaps]),
    glosses: documents[0].spans
      .filter((s) => s.layer === 'span:morpheme/Gloss')
      .map((s) => s.value),
    entries: vocabularies.flatMap((v) => v.items.map((i) => i.form)).sort(),
  };
};
const MORPHEMES = {
  morphemes: [
    ['ge_t', [1]],
    ['sag', null],
  ],
  glosses: ['PTCP', 'say'],
};

it('a backup’s circumfix is one morpheme, and still one out of the archive', async () => {
  const { reads } = await importWithoutServer(backup, given({ from: 'fwbackup' }));
  const whole = { ...MORPHEMES, entries: ['ge_t', 'sag'] };
  expect(await morphemesOf(reads)).toEqual(whole);
  const { files } = await convert(backup, given({ from: 'fwbackup', to: 'plaid-igt-json' }));
  const back = await importWithoutServer(files, given({ from: 'native' }));
  expect(await morphemesOf(back.reads)).toEqual(whole);
});

it('and one again out of the .flextext written from it', async () => {
  const { files, losses } = await convert(backup, given({ from: 'fwbackup', to: 'flextext' }));
  const back = await importWithoutServer(
    readBackFiles('flextext', files),
    given({ from: 'flextext' }),
  );
  expect(await morphemesOf(back.reads)).toMatchObject(MORPHEMES);
  expect(losses.targets[0].dropped.map((f) => f.id)).toContain('token.morphemeInPieces');
});

// The loss report as the converter gives it: with every conversion for its
// target, and from `losses()` for every target on offer, with what the
// source's reader left out. The report's own module is tested in
// src/igt/fidelity/lossReport.test.js, and its truth in src/losses.test.js.
// It is here, outside src/, and reads the converter's tool, because the
// tool says what the package's messages say, in the language it is set to
// (tool/language.js, with the app's catalogs).

import { describe as group, expect, it } from 'vitest';
import { convert, describe, losses, setMessageLanguage } from '../tool/index.js';
import { ALL, cldf, eaf, fwbackup, lexiconTsv } from './fixtures.js';

const values = (described, changes) =>
  Object.fromEntries(
    Object.entries(changes).map(([id, value]) => [
      id,
      { value: typeof value === 'function' ? value(described.choices[id].value) : value },
    ]),
  );

const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

group('a conversion’s loss report', () => {
  it('says what its target has no place for, with counts and the documents to look in', async () => {
    const out = await convert(ALL().eaf, { from: 'eaf', to: 'cldf' });
    const { losses: report } = out;
    expect(structuredClone(report)).toEqual(report);
    expect(report.targets.map((t) => t.to)).toEqual(['cldf']);
    const [target] = report.targets;
    expect(target.summary.checked).toBe(true);
    expect(target.summary.present).toBe(report.features.length);
    // CLDF has no time-aligned segments (formats/cldf.js).
    const times = byId(target.lost)['alignment.times'];
    expect(times).toMatchObject({ group: 'times', unit: 'segment', count: 4, kind: 'inherent' });
    expect(times.documents).toEqual([{ document: 1, name: 'lake', count: 4 }]);
    expect(times.sentence).toBe('This format has no place for 4 time-aligned segments.');
    // Plaid's own settings and the import's stamps: the conversion made
    // them, so they are not counted.
    expect(report.fromPlaid).toBe(false);
    expect(report.features.some((f) => f.group === 'settings')).toBe(false);
  });

  it('counts Plaid’s own settings when the source is a Plaid IGT archive', async () => {
    const archive = (await convert(ALL().eaf, { from: 'eaf', to: 'plaid-igt-json' })).files;
    const back = await convert(archive, { from: 'native', to: 'elan' });
    expect(back.losses.fromPlaid).toBe(true);
    expect(back.losses.features.some((f) => f.group === 'settings')).toBe(true);
  });

  it('says how many values the export’s own settings leave out', async () => {
    // The FLEx export maps a field by what its lexicon field holds, so a
    // second gloss with no lexicon field has no line in the .flextext.
    const out = await convert(ALL().flextext, { from: 'flextext', to: 'flextext' });
    expect(out.losses.targets[0].leftOut).toEqual({
      count: 10,
      fields: 1,
      details: [{ label: 'Gloss (fr)', scope: 'Morpheme', count: 10 }],
      sentence: '10 values in 1 field left out of the export.',
    });
    const elan = await convert(ALL().flextext, { from: 'flextext', to: 'elan' });
    expect(elan.losses.targets[0].leftOut).toBeNull();
  });
});

group('losses(), without converting', () => {
  it('reports every target on offer, what a subtitle file keeps included', async () => {
    const report = await losses(ALL().eaf, { from: 'eaf' });
    const offered = (await describe(ALL().eaf, { from: 'eaf' })).targets;
    expect(report.targets.map((t) => t.to)).toEqual(offered);
    const targets = byId(report.targets.map((t) => ({ ...t, id: t.to })));
    expect(targets['plaid-igt-json'].lost).toEqual([]);
    // A subtitle file keeps the text and times, and SubRip no speaker and no
    // sentence field.
    expect(targets.srt.summary.checked).toBe(true);
    expect(targets.srt.lost.map((f) => f.id)).toEqual(
      expect.arrayContaining(['alignment.speaker', 'span.sentenceValue', 'span.morphemeValue']),
    );
    expect(targets.vtt.lost.map((f) => f.id)).not.toContain('alignment.speaker');
    expect(targets.srt.lost.find((f) => f.id === 'span.sentenceValue').sentence).toBe(
      'This format has no place for 4 sentence annotation values.',
    );
    // An .eaf holds no vocabulary, and the archive keeps everything.
    expect(targets.elan.lost).toEqual([]);
    expect(structuredClone(report)).toEqual(report);
  });

  it('offers no format of times when nothing is timed', async () => {
    const report = await losses(ALL().flextext, { from: 'flextext' });
    expect(report.targets.map((t) => t.to)).not.toContain('srt');
  });

  it('comes in French when French is chosen', async () => {
    await setMessageLanguage('fr');
    try {
      const report = await losses(ALL().eaf, { from: 'eaf' });
      const cldfTarget = report.targets.find((t) => t.to === 'cldf');
      expect(byId(cldfTarget.lost)['alignment.times'].sentence).toBe(
        'Ce format n’a pas de place pour 4 segments alignés sur le temps.',
      );
      expect(report.scope).toMatch(/^Seuls les \d+ types de données/);
      // describe's choices are labelled in French too.
      const { choices } = await describe(ALL().eaf, { from: 'eaf' });
      expect(choices.name.label).toBe('Nom du projet');
      expect(Object.values(choices).every((c) => typeof c.label === 'string')).toBe(true);
    } finally {
      await setMessageLanguage('en');
    }
  }, 30_000);
});

group('what the source’s reader did not read', () => {
  it('counts an ELAN tier given no role by its values', async () => {
    const files = ALL().eaf;
    const d = await describe(files, { from: 'eaf' });
    const choices = values(d, { roles: (r) => ({ ...r, ':utterance/ft:ft': 'off' }) });
    const report = await losses(files, { from: 'eaf', choices });
    expect(byId(report.notRead).tiersOff).toEqual({
      id: 'tiersOff',
      count: 4,
      tiers: 1,
      details: [{ label: 'ft', count: 4 }],
      kind: 'unread',
      unit: 'value',
      sentence: '4 values on 1 tier not read.',
    });
  });

  it('gives the import’s own warnings one shape, with their count', async () => {
    // The .eaf names a recording that was not given.
    const report = await losses([eaf()], { from: 'eaf' });
    const m = byId(report.notRead).messages;
    expect(m.count).toBe(report.warnings.length);
    expect(m.details).toEqual(report.warnings);
    expect(m.sentence).toBe(`${m.count} message${m.count === 1 ? '' : 's'} from the import.`);
  });

  it('counts a FLEx writing system left out, and what the backup’s reader never reads', async () => {
    const files = [fwbackup('Lake.fwbackup', { unread: true })];
    const d = await describe(files, { from: 'fwbackup' });
    expect(d.choices.analysisWss.value).toHaveLength(2);
    const report = await losses(files, {
      from: 'fwbackup',
      choices: values(d, { analysisWss: (v) => v.slice(0, 1) }),
    });
    const notRead = byId(report.notRead);
    expect(notRead.writingSystemsOff).toMatchObject({ count: 1, unit: 'writingSystem' });
    expect(notRead.pronunciations.sentence).toBe('2 pronunciations not read.');
    expect(notRead.etymologies.count).toBe(1);
    expect(notRead.reversals.sentence).toBe('3 reversal entries not read.');
    expect(notRead.pictures.count).toBe(1);
    // What the made-up backup does not hold is not mentioned.
    for (const id of ['textsOff', 'lexiconFieldsOff', 'variantsOff', 'allomorphs']) {
      expect(notRead[id]).toBeUndefined();
    }
    const plain = byId((await losses(ALL().fwbackup, { from: 'fwbackup' })).notRead);
    expect(plain).toEqual({});
  });

  it('counts a CLDF column left out by its values, and a table no part of the import reads by its rows', async () => {
    const files = [cldf('lake-cldf.zip', { speaker: true, parameters: true })];
    const report = await losses(files, {
      from: 'cldf',
      choices: { columns: { value: { Speaker: 'off' } } },
    });
    const notRead = byId(report.notRead);
    expect(notRead.columnsOff).toMatchObject({ count: 4, columns: 1 });
    expect(notRead.tablesUnread).toMatchObject({
      count: 3,
      tables: 1,
      details: [{ label: 'ParameterTable', count: 3 }],
      sentence: '3 rows in 1 table not read.',
    });
  });

  it('counts a lexicon table’s columns left out, and the rows it did not write', async () => {
    const report = await losses([lexiconTsv()], {
      from: 'lexicon',
      choices: { columns: { value: { 3: '__ignore__' } } },
    });
    const notRead = byId(report.notRead);
    expect(notRead.tableColumnsOff).toMatchObject({ columns: 1, count: 7 });
    // The second "tami" disagrees with the first, and is left out by default.
    expect(notRead.rowsNotWritten.count).toBe(1);
    expect(report.targets.map((t) => t.to)).toEqual(['plaid-igt-json']);
  });
});

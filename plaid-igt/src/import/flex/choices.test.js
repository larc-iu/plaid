import { describe, expect, it } from 'vitest';
import {
  buildFlexDocuments,
  defaultLexiconName,
  flexDefaults,
  flexSetupData,
  isMediaFile,
  readFlexFiles,
  runConfig,
  selectedBuild,
  FLEX_FORMATS,
  NEW_LEXICON_ID,
} from './choices.js';

// What the FLEx review screen starts from and what it makes of the answers,
// shared with the converter. Each test pins one of the screen's rules.

const flextext = (title, guid, gloss = 'fish') => `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text guid="${guid}">
    <item type="title" lang="en">${title}</item>
    <paragraphs><paragraph><phrases><phrase>
      <item type="txt" lang="xx">tami</item>
      <words><word><item type="txt" lang="xx">tami</item><item type="gls" lang="en">${gloss}</item></word></words>
    </phrase></phrases></paragraph></paragraphs>
  </interlinear-text>
  <languages><language lang="xx" vernacular="true"/><language lang="en"/></languages>
</document>`;
const file = (name, text = '') => new File([text], name);

/** An IR with only what flexDefaults reads. */
const ir = ({ analysis = ['en'], usage = {}, posWs = 'en', lexiconFields = [] } = {}) => ({
  writingSystems: { analysis },
  wsUsage: {
    wordGloss: [],
    morphGloss: [],
    freeTranslation: [],
    literalTranslation: [],
    note: [],
    lexGloss: [],
    lexDefinition: [],
    ...usage,
  },
  posWs,
  lexiconFields,
});
const build = (guids = ['a', 'b'], orthographyWss = []) => ({
  documents: guids.map((guid) => ({ guid, name: guid })),
  orthographyWss,
});

describe('what the review starts from', () => {
  it('takes every text, every lexicon field, and the file’s POS language', () => {
    const d = flexDefaults(ir({ lexiconFields: [{ name: 'Note', count: 3 }] }), build());
    expect(d.texts).toEqual(['a', 'b']);
    expect(d.lexiconFields).toEqual(['Note']);
    expect(d.posWs).toBe('en');
    expect(flexDefaults({ ...ir(), posWs: undefined }, build()).posWs).toBeNull();
  });

  it('ticks the analysis writing systems that carry data, the project’s order first', () => {
    const d = flexDefaults(
      ir({
        analysis: ['fr', 'en', 'de'],
        usage: { wordGloss: ['en'], freeTranslation: ['ru'], lexDefinition: ['fr'] },
      }),
      build(),
    );
    expect(d.analysisWss).toEqual(['fr', 'en', 'ru']);
  });

  it('names each orthography by its writing system, and makes a new lexicon of the default name', () => {
    const d = flexDefaults(ir(), build(['a'], ['xx-fonipa']));
    expect(d.orthographyNames).toEqual({ 'xx-fonipa': 'xx-fonipa' });
    expect([d.lexiconMode, d.lexiconName, d.variants]).toEqual(['new', null, false]);
    expect(defaultLexiconName('  Lake ')).toBe('Lake Lexicon');
  });
});

describe('the answers', () => {
  it('narrows the build to the chosen texts, each with its recording', () => {
    const wav = file('a.wav');
    const chosen = selectedBuild(build(['a', 'b', 'c']), new Set(['a', 'c']), {
      byFile: new Map([['a', wav]]),
    });
    expect(chosen.documents.map((d) => [d.guid, d.mediaFile])).toEqual([
      ['a', wav],
      ['c', null],
    ]);
  });

  it('names the orthographies as typed, trimmed, and by the writing system when blank', () => {
    const config = runConfig(
      { orthographies: [{ ws: 'a' }, { ws: 'b' }, { ws: 'c' }], fields: [] },
      { a: ' IPA ', b: '   ' },
      true,
    );
    expect(config.orthographies).toEqual([
      { ws: 'a', name: 'IPA' },
      { ws: 'b', name: 'b' },
      { ws: 'c', name: 'c' },
    ]);
    expect(config.variants).toBe(true);
  });

  it('sets up the project under its trimmed name, with the lexicon given', () => {
    const data = flexSetupData({
      projectName: ' Lake ',
      config: { orthographies: [], fields: [], documentMetadata: [] },
      vocabularies: [{ id: NEW_LEXICON_ID, name: 'Lake Lexicon' }],
    });
    expect(data.basicInfo.projectName).toBe('Lake');
    expect(data.vocabulary.vocabularies.map((v) => v.name)).toEqual(['Lake Lexicon']);
    expect(FLEX_FORMATS.fwbackup.kind).toBe('FLEx');
  });
});

describe('reading the picked files', () => {
  it('names a project after the one .flextext, and a source after all of them', async () => {
    const one = await readFlexFiles('flextext', [file('Lake.flextext', flextext('A', 't1'))]);
    expect([one.projectName, one.sourceName, one.fileCount]).toEqual(['Lake', 'Lake.flextext', 1]);
    const two = await readFlexFiles('flextext', [
      file('a.flextext', flextext('A', 't1')),
      file('b.flextext', flextext('B', 't2')),
    ]);
    expect([two.projectName, two.sourceName]).toEqual(['', 'a.flextext and 1 more']);
    expect(buildFlexDocuments('flextext', two.ir).documents).toHaveLength(2);
  });

  it('says which files it did not read, and refuses a pick with no text', async () => {
    const read = await readFlexFiles('flextext', [
      file('a.flextext', flextext('A', 't1')),
      file('notes.txt', 'x'),
    ]);
    expect(read.ir.warnings[0]).toMatch(/notes\.txt is not a \.flextext file/);
    await expect(readFlexFiles('flextext', [file('notes.txt')])).rejects.toThrow(
      /No \.flextext files/,
    );
    await expect(readFlexFiles('fwbackup', [file('a.wav')])).rejects.toThrow(/No \.fwbackup/);
    await expect(
      readFlexFiles('fwbackup', [file('a.fwbackup'), file('b.fwbackup')]),
    ).rejects.toThrow(/Choose one \.fwbackup/);
  });

  it('takes a recording by its type, or its extension when it has none', () => {
    expect(isMediaFile(new File([], 'x', { type: 'audio/wav' }))).toBe(true);
    expect(isMediaFile(file('take.MOV'))).toBe(true);
    expect(isMediaFile(file('notes.txt'))).toBe(false);
  });
});

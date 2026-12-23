import { beforeAll, describe, it, expect } from 'vitest';
import {
  joinPhrase,
  parseFlextext,
  parseFlextextFiles as parseFlextextFilesSaid,
} from './flextextParser.js';
import { buildDocuments as buildDocumentsSaid } from './buildDocuments.js';
import { buildFlexDocuments, mainWsChoices } from './choices.js';
import { deriveImportConfig } from './config.js';
import { buildFlextextDocument } from '../../export/flextext.js';
import { makeFixtureDoc, FLEXTEXT_OPTIONS } from '../../export/testFixtures.js';
import { english } from '../../../../test/english.js';

// What these give is read in English (test/english.js).
const parseFlextextFiles = (...args) => english(parseFlextextFilesSaid(...args));
const buildDocuments = (...args) => english(buildDocumentsSaid(...args));

const w = (text) => ({ kind: 'word', text });
const p = (text) => ({ kind: 'punct', text });

describe('joinPhrase (FieldWorks rebuilding a phrase from its words)', () => {
  it('puts a space between words and none before ending punctuation', () => {
    expect(joinPhrase([w('a'), w('b'), p(','), w('c'), p('.')])).toBe('a b, c. ');
  });

  it('spaces brackets and quotes by their Unicode class', () => {
    expect(joinPhrase([w('a'), p('('), w('b'), p(')'), w('c')])).toBe('a (b) c');
    expect(joinPhrase([w('a'), p('«'), w('b'), p('»'), w('c')])).toBe('a «b» c');
  });

  it('puts a lone straight quote after a word in front of a space', () => {
    expect(joinPhrase([w('said'), p('"'), w('go')])).toBe('said "go');
    expect(joinPhrase([p('"'), w('go')])).toBe('"go');
  });

  it('spaces a multi-character piece by its first and last character', () => {
    expect(joinPhrase([w('a'), p('."'), w('b')])).toBe('a." b');
    expect(joinPhrase([w('a'), p(', '), w('b')])).toBe('a, b');
  });

  it('puts a space before an inverted question mark after a word', () => {
    expect(joinPhrase([w('Dijo'), p('¿'), w('qué'), p('?')])).toBe('Dijo ¿qué? ');
  });

  it('writes the first piece as it is', () => {
    expect(joinPhrase([p('('), w('a'), p(')')])).toBe('(a) ');
    expect(joinPhrase([])).toBe('');
  });
});

const TEXT = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text guid="t-1">
    <item type="title" lang="en">A dog</item>
    <item type="title" lang="xx">Kici</item>
    <item type="title-abbreviation" lang="en">AD</item>
    <item type="source" lang="en">Abir</item>
    <item type="comment" lang="en">Told twice</item>
    <item type="genre" lang="en" guid="g-1">Narrative</item>
    <item type="date-created" lang="en">2020-01-01</item>
    <item type="notebook-record" lang="en" guid="n-1"></item>
    <paragraphs>
      <paragraph guid="p-1">
        <phrases>
          <phrase guid="s-1" begin-time-offset="0" end-time-offset="1500" speaker="Ana">
            <item type="segnum" lang="en">1.1</item>
            <words>
              <word guid="w-1">
                <item type="txt" lang="xx">Kici</item>
                <item type="txt" lang="xx-Latn">Kitsi</item>
                <morphemes>
                  <morph type="stem" guid="mt-1">
                    <item type="txt" lang="xx">kic</item>
                    <item type="cf" lang="xx">kic</item>
                    <item type="gls" lang="en">dog</item>
                    <item type="msa" lang="en">n</item>
                  </morph>
                  <morph type="suffix" guid="mt-2">
                    <item type="txt" lang="xx">-i</item>
                    <item type="gls" lang="en">ABS</item>
                  </morph>
                </morphemes>
                <item type="gls" lang="en">dog</item>
                <item type="pos" lang="en">n</item>
              </word>
              <word guid="w-2">
                <item type="txt" lang="xx">
                  <run lang="xx">aw</run>
                  <run lang="xx" style="Emphasis">ai</run>
                </item>
                <item type="gls" lang="en" analysisStatus="guess">was</item>
              </word>
              <word>
                <item type="punct" lang="xx">.</item>
              </word>
            </words>
            <item type="gls" lang="en">There was a dog.</item>
            <item type="gls" lang="ru">Была собака.</item>
            <item type="lit" lang="en">Dog was.</item>
            <item type="note" lang="en" groupid="1">Second-hand</item>
            <item type="note" lang="ru" groupid="1">Со слов</item>
            <item type="note" lang="en">Check</item>
          </phrase>
          <phrase guid="s-2">
            <item type="txt" lang="xx">It  barked.</item>
            <words>
              <word><item type="txt" lang="xx">It</item></word>
              <word><item type="txt" lang="xx">barked</item></word>
              <word><item type="punct" lang="xx">.</item></word>
            </words>
          </phrase>
        </phrases>
      </paragraph>
      <paragraph><phrases></phrases></paragraph>
      <paragraph guid="p-3">
        <phrases>
          <phrase>
            <words><word><item type="gls" lang="en">orphan</item></word></words>
            <item type="gls" lang="en">Nothing here</item>
          </phrase>
          <phrase>
            <words>
              <word>
                <item type="txt" lang="xx">Iti</item>
                <morphemes analysisStatus="guessByStatisticalAnalysis">
                  <morph><item type="txt" lang="xx">it</item></morph>
                  <morph><item type="txt" lang="xx">=i</item></morph>
                </morphemes>
              </word>
            </words>
          </phrase>
        </phrases>
      </paragraph>
    </paragraphs>
    <languages>
      <language lang="xx" font="Charis SIL" vernacular="true" />
      <language lang="xx-Latn" vernacular="true" />
      <language lang="en" font="Times New Roman" />
      <language lang="ru" />
    </languages>
    <media-files offset-type=""><media guid="m-1" location="a.wav" /></media-files>
  </interlinear-text>
</document>`;

describe('a word that is only punctuation', () => {
  it('is spaced as punctuation and still read as a word', () => {
    const xml = `<document><interlinear-text><paragraphs><paragraph><phrases><phrase><words>
      <word><item type="txt" lang="x">Cuomo</item></word>
      <word><item type="txt" lang="x">(</item></word>
      <word><item type="txt" lang="x">born</item></word>
      <word><item type="txt" lang="x">1970</item></word>
      <word><item type="txt" lang="x">)</item></word>
      <word><item type="txt" lang="x">is</item></word>
    </words></phrase></phrases></paragraph></paragraphs></interlinear-text></document>`;
    const [text] = parseFlextext(xml, 'x.flextext').texts;
    const [para] = text.paragraphs;
    expect(para.content).toBe('Cuomo (born 1970) is');
    expect(para.segments[0].analyses.map((a) => a.kind)).toEqual(Array(6).fill('word'));
  });
});

describe('a lone morph that is only the word', () => {
  const read = (morphs) =>
    parseFlextext(
      `<document><interlinear-text><paragraphs><paragraph><phrases><phrase><words>
        <word><item type="txt" lang="x">Cuomo</item><morphemes>${morphs}</morphemes></word>
      </words></phrase></phrases></paragraph></paragraphs></interlinear-text></document>`,
    ).texts[0].paragraphs[0].segments[0].analyses[0].morphemes;

  it('is no segmentation', () => {
    expect(read('<morph><item type="txt" lang="x">Cuomo</item></morph>')).toBeNull();
    expect(read('<morph></morph>')).toBeNull();
  });

  it('is kept when it says anything more', () => {
    expect(read('<morph type="stem"><item type="txt" lang="x">Cuomo</item></morph>')).toHaveLength(
      1,
    );
    expect(
      read(
        '<morph><item type="txt" lang="x">Cuomo</item><item type="gls" lang="en">name</item></morph>',
      ),
    ).toHaveLength(1);
    expect(read('<morph><item type="txt" lang="x">cuomo</item></morph>')).toHaveLength(1);
  });
});

// Each file is read before its tests, not as they are gathered: the reader
// writes its warnings through the translator, which the test setup gives the
// package then (plaid-igt/src/test/setup.js).
describe('parseFlextext', () => {
  let texts, languages, census, warnings, text;
  beforeAll(() => {
    ({ texts, languages, census, warnings } = parseFlextext(TEXT, 'dog.flextext'));
    [text] = texts;
  });

  it('reads the text-level items', () => {
    expect(text.guid).toBe('t-1');
    expect(text.names).toEqual({ en: 'A dog', xx: 'Kici' });
    expect(text.abbreviations).toEqual({ en: 'AD' });
    expect(text.source).toEqual({ en: 'Abir' });
    expect(text.description).toEqual({ en: 'Told twice' });
    expect(text.genres).toEqual(['Narrative']);
    expect(languages.map((l) => [l.lang, l.vernacular])).toEqual([
      ['xx', true],
      ['xx-Latn', true],
      ['en', false],
      ['ru', false],
    ]);
  });

  it('rebuilds each paragraph, keeping a phrase text given in the file', () => {
    expect(text.paragraphs.map((p) => p.content)).toEqual(['Kici awai. It  barked.', '', 'Iti']);
    expect(text.paragraphs[0].segments.map((s) => s.beginOffset)).toEqual([0, 11]);
  });

  it('reads words, joining runs and marking what FLEx says it guessed', () => {
    const [kici, awai, stop] = text.paragraphs[0].segments[0].analyses;
    expect(kici).toMatchObject({
      kind: 'word',
      surface: 'Kici',
      forms: { xx: 'Kici', 'xx-Latn': 'Kitsi' },
      gloss: { en: 'dog' },
      pos: { en: 'n' },
      approved: true,
      machineAgents: [],
    });
    expect(kici.morphemes).toEqual([
      {
        forms: { xx: 'kic' },
        gloss: { en: 'dog' },
        pos: { en: 'n' },
        morphType: 'stem',
        senseGuid: null,
        entryGuid: null,
        citation: { form: 'kic', homograph: '' },
      },
      {
        forms: { xx: 'i' },
        gloss: { en: 'ABS' },
        pos: null,
        morphType: 'suffix',
        senseGuid: null,
        entryGuid: null,
      },
    ]);
    expect(awai).toMatchObject({
      surface: 'awai',
      approved: false,
      machineAgents: ['guess'],
      morphemes: [],
    });
    expect(stop).toEqual({ kind: 'punct', form: '.' });
  });

  it('reads a guessed breakdown and types an untyped morph by its markers', () => {
    const [iti] = text.paragraphs[2].segments[0].analyses;
    expect(iti.machineAgents).toEqual(['guessByStatisticalAnalysis']);
    expect(iti.morphemes.map((m) => [m.forms.xx, m.morphType])).toEqual([
      ['it', null],
      ['i', 'enclitic'],
    ]);
  });

  it('reads translations, and notes grouped by groupid', () => {
    const seg = text.paragraphs[0].segments[0];
    expect(seg.freeTranslation).toEqual({ en: 'There was a dog.', ru: 'Была собака.' });
    expect(seg.literalTranslation).toEqual({ en: 'Dog was.' });
    expect(seg.notes).toEqual([{ en: 'Second-hand', ru: 'Со слов' }, { en: 'Check' }]);
  });

  it('leaves out a phrase with no text, and says so', () => {
    expect(text.paragraphs[2].segments).toHaveLength(1);
    expect(english(warnings)).toEqual([
      'A dog: 1 word with no text left out of sentence 3',
      'A dog: sentence 3 has no text and was left out with its translation',
    ]);
  });

  it('counts what it does not read', () => {
    const unread = [...census.unread.values()].map((u) => [english(u.label), u.count]);
    expect(Object.fromEntries(unread)).toEqual({
      'Notebook records': 1,
      'Media files': 1,
      'Time alignment': 1,
      Speakers: 1,
      'Lex. Entries': 1,
    });
  });

  it('refuses a file that is not a .flextext', () => {
    expect(() => parseFlextext('<html></html>')).toThrow(/no <document>/);
    expect(() => parseFlextext('<document><oops></document>')).toThrow(/not readable XML/);
  });
});

describe('parseFlextextFiles', () => {
  let ir;
  beforeAll(() => {
    ir = parseFlextextFiles([{ name: 'dog.flextext', xml: TEXT }]);
  });

  it('takes the writing systems from what the words and glosses use', () => {
    expect(ir.writingSystems).toEqual({ vernacular: ['xx', 'xx-Latn'], analysis: ['en', 'ru'] });
    expect(ir.wsUsage.wordForms).toEqual(['xx', 'xx-Latn']);
    expect(ir.wsUsage.freeTranslation).toEqual(['en', 'ru']);
    expect(ir.wsUsage.note).toEqual(['en', 'ru']);
    expect(ir.posWs).toBe('en');
    expect(ir.lexicon).toEqual([]);
  });

  it('builds documents the FLEx engine can write, aligned exactly', () => {
    const build = buildDocuments(ir);
    const [doc] = build.documents;
    expect(build.baselineWs).toBe('xx');
    expect(build.orthographyWss).toEqual(['xx-Latn']);
    expect(doc.body).toBe('Kici awai. It  barked.\n\nIti');
    expect(doc.warnings).toEqual([]);
    expect(doc.words.map((x) => doc.body.slice(x.begin, x.end))).toEqual([
      'Kici',
      'awai',
      'It',
      'barked',
      'Iti',
    ]);
    // The sentence layer partitions the body.
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([
      [0, 11],
      [11, 24],
      [24, 27],
    ]);
    expect(doc.name).toBe('Kici');
  });

  it('derives fields for every language the data is in', () => {
    const cfg = deriveImportConfig(ir, buildDocuments(ir));
    expect(cfg.fields.map((f) => `${f.scope}:${f.name}:${f.ws}`)).toEqual([
      'Word:Gloss (en):en',
      'Word:POS:en',
      'Morpheme:Gloss (en):en',
      'Morpheme:POS:en',
      'Sentence:Translation (en):en',
      'Sentence:Translation (ru):ru',
      'Sentence:Literal Translation (en):en',
      'Sentence:Note (en):en',
      'Sentence:Note (ru):ru',
    ]);
  });

  it('reads a text in two files once, and keys texts with no guid by file', () => {
    const bare = TEXT.replace('guid="t-1"', '').replace(
      /<item type="title"[^>]*>[^<]*<\/item>/g,
      '',
    );
    const many = parseFlextextFiles([
      { name: 'b.flextext', xml: TEXT },
      { name: 'a.flextext', xml: TEXT },
      { name: 'c.flextext', xml: bare },
      { name: 'c.flextext', xml: bare },
    ]);
    expect(many.texts.map((t) => t.guid)).toEqual(['t-1', 'c.flextext#1', 'c.flextext#1 (2)']);
    const names = buildDocuments(many).documents.map((d) => d.name);
    expect(names).toEqual(['c', 'c', 'Kici']);
    // Named as its document is, not by the first title in the file (H8-6).
    expect(many.warnings).toContain(
      '“Kici” is in both a.flextext and b.flextext. Read from a.flextext.',
    );
  });

  it('names the file a text in two files is read from, and says when the copies differ (H2-13-2)', () => {
    const revised = TEXT.replace('>barked<', '>BARKED<');
    expect(revised).not.toBe(TEXT);
    const many = parseFlextextFiles([
      { name: 'lez.flextext', xml: revised },
      { name: 'lez-old.flextext', xml: TEXT },
    ]);
    expect(many.warnings).toContain(
      '“Kici” is in both lez-old.flextext and lez.flextext, which differ. Read from lez-old.flextext.',
    );
  });

  it('keeps two untitled texts of one file apart', () => {
    const two = TEXT.replace(/<item type="title"[^>]*>[^<]*<\/item>/g, '')
      .replace('guid="t-1"', '')
      .replace(/(<interlinear-text[\s\S]*<\/interlinear-text>)/, '$1$1');
    const many = parseFlextextFiles([{ name: 'story.flextext', xml: two }]);
    expect(many.texts.map((t) => [t.guid, t.fallbackName])).toEqual([
      ['story.flextext#1', 'story 1'],
      ['story.flextext#2', 'story 2'],
    ]);
  });
});

describe('texts that declare their vernaculars in different orders', () => {
  const word = (orth, ipa) =>
    `<word><item type="txt" lang="ipa">${ipa}</item><item type="txt" lang="orth">${orth}</item></word>`;
  const text = (langs, words, line = '') => `<document version="2"><interlinear-text>
    <paragraphs><paragraph><phrases><phrase>${line}<words>${words}</words></phrase></phrases></paragraph></paragraphs>
    <languages>${langs.map((l) => `<language lang="${l}" vernacular="true"/>`).join('')}</languages>
  </interlinear-text></document>`;
  const first = {
    name: 'a.flextext',
    xml: text(['orth', 'ipa'], word('ka', 'kɑ') + word('mi', 'mɪ') + word('no', 'nɔ')),
  };

  const second = { name: 'b.flextext', xml: text(['ipa', 'orth'], word('chu', 'tʃu')) };

  it('have no baseline until one is chosen, however many words are in each', () => {
    const ir = parseFlextextFiles([first, second]);
    expect(buildDocuments(ir).baselineWs).toBeNull();
    expect(mainWsChoices(ir)).toEqual([
      { ws: 'orth', paragraphs: 1, sentence: 'ka mi no', headword: null },
      { ws: 'ipa', paragraphs: 1, sentence: 'tʃu', headword: null },
    ]);
    const build = buildFlexDocuments('flextext', ir, 'ipa');
    expect(build.documents.map((d) => d.body)).toEqual(['kɑ mɪ nɔ', 'tʃu']);
    expect(build.orthographyWss).toEqual(['orth']);
  });

  it('ask nothing when every paragraph reads in one of them', () => {
    const only = {
      name: 'b.flextext',
      xml: text(['ipa', 'orth'], '<word><item type="txt" lang="orth">chu</item></word>'),
    };
    const ir = parseFlextextFiles([first, only]);
    expect(mainWsChoices(ir)).toEqual([]);
    expect(buildDocuments(ir)).toMatchObject({ baselineWs: 'orth', orthographyWss: ['ipa'] });
  });

  it('all read in the one chosen, the other spelling an orthography', () => {
    const build = buildFlexDocuments('flextext', parseFlextextFiles([first, second]), 'orth');
    expect(build.baselineWs).toBe('orth');
    expect(build.orthographyWss).toEqual(['ipa']);
    const [, b] = build.documents;
    expect(b.body).toBe('chu');
    expect(b.words.map((x) => x.forms)).toEqual([{ ipa: 'tʃu', orth: 'chu' }]);
  });

  it('place the words of a sentence given in the other spelling alone', () => {
    const line = '<item type="txt" lang="ipa">tʃu kɑ</item>';
    const words = word('chu', 'tʃu') + word('ka', 'kɑ');
    const given = { name: 'b.flextext', xml: text(['ipa', 'orth'], words, line) };
    const ir = parseFlextextFiles([first, given]);
    const [, b] = buildFlexDocuments('flextext', ir, 'orth').documents;
    expect(b.body).toBe('tʃu kɑ');
    expect(b.words).toHaveLength(2);
    expect(b.warnings).toEqual([]);
  });
});

describe('a word of punctuation only', () => {
  it('stays text, and an analysis it carried is said to be lost', () => {
    const xml = TEXT.replace(
      '<item type="txt" lang="xx">Kici</item>',
      '<item type="txt" lang="xx">-</item>',
    );
    const [doc] = buildDocuments(parseFlextextFiles([{ name: 'dash.flextext', xml }])).documents;
    expect(doc.words.some((w) => w.forms.xx === '-')).toBe(false);
    expect(doc.body.startsWith('-')).toBe(true);
    expect(doc.warnings).toContain(
      '1 analyzed word of punctuation only stays plain text, without its analysis.',
    );
  });
  // lamkang.fwbackup's "--" words hold one morpheme "--" and nothing else
  // (REV-R4-IGT D6).
  it('is said to lose nothing when its morphemes hold no gloss, category or link', () => {
    const start = TEXT.indexOf('<word guid="w-1">');
    const end = TEXT.indexOf('</word>', start) + '</word>'.length;
    const xml = `${TEXT.slice(0, start)}<word guid="w-1">
                <item type="txt" lang="xx">--</item>
                <morphemes>
                  <morph guid="mt-1"><item type="txt" lang="xx">--</item></morph>
                </morphemes>
              </word>${TEXT.slice(end)}`;
    const [doc] = buildDocuments(parseFlextextFiles([{ name: 'dash.flextext', xml }])).documents;
    expect(doc.words.some((w) => w.forms.xx === '--')).toBe(false);
    expect(doc.body.startsWith('--')).toBe(true);
    expect(doc.warnings.filter((w) => /punctuation only/.test(w))).toEqual([]);
  });
});

describe('a .flextext Plaid wrote, read back', () => {
  let xml, ir, doc;
  beforeAll(() => {
    xml = buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS);
    ir = parseFlextextFiles([{ name: 'out.flextext', xml }]);
    [doc] = buildDocuments(ir).documents;
  });

  // The fixture's baseline is `spa`, which goes out, and so comes back, as
  // FLEx's own tag `es`. Its orthography `spa-x-translit` has subtags and
  // goes out as stored.
  it('comes back with its text, words and morphemes', () => {
    expect(doc.body).toBe('perros corren.');
    expect(doc.name).toBe('Test & Doc');
    expect(doc.words.map((x) => [x.forms.es, x.pos])).toEqual([
      ['perros', { en: 'NOUN' }],
      ['corren', { en: 'VERB' }],
    ]);
    expect(doc.words[0].forms['spa-x-translit']).toBe('perros-translit');
    expect(doc.words[0].morphemes.map((m) => [m.forms.es, m.morphType, m.gloss?.en])).toEqual([
      ['perro', 'stem', 'dog'],
      ['s', 'enclitic', 'PL'],
    ]);
    expect(doc.sentences[0].freeTranslation).toEqual({ en: 'The dogs run.' });
    expect(doc.source).toEqual({ en: 'Field notes' });
    expect(doc.warnings).toEqual([]);
  });

  it('counts the lexical entries it leaves behind', () => {
    expect(ir.unread).toEqual([{ label: 'Lex. Entries', count: 1 }]);
  });
});

// A FLEx category is ONE thing with a name in each analysis writing system,
// and an export writes out every one the project has turned on. Both names
// are read so the import can be told which to take, and the one it leaves is
// counted as unread.
describe('a category named in more than one writing system', () => {
  const XML = `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text guid="t-1">
    <item type="title" lang="en">Two names</item>
    <paragraphs><paragraph><phrases><phrase>
      <words>
        <word>
          <item type="txt" lang="pmy">makan</item>
          <item type="gls" lang="en">eat</item>
          <item type="pos" lang="en">v</item>
          <item type="pos" lang="id">kt.kerja</item>
          <morphemes>
            <morph type="stem">
              <item type="txt" lang="pmy">makan</item>
              <item type="gls" lang="en">eat</item>
              <item type="msa" lang="en">v</item>
              <item type="msa" lang="id">kt.kerja</item>
            </morph>
          </morphemes>
        </word>
      </words>
      <item type="gls" lang="en">eat</item>
    </phrase></phrases></paragraph></paragraphs>
    <languages>
      <language lang="pmy" vernacular="true" />
      <language lang="en" />
      <language lang="id" />
    </languages>
  </interlinear-text>
</document>`;
  let ir, build, word;
  beforeAll(() => {
    ir = parseFlextextFiles([{ name: 'two.flextext', xml: XML }]);
    build = buildDocuments(ir);
    [word] = build.documents[0].words;
  });

  it('keeps every name, and offers them most used first', () => {
    expect(word.pos).toEqual({ en: 'v', id: 'kt.kerja' });
    expect(word.morphemes[0].pos).toEqual({ en: 'v', id: 'kt.kerja' });
    expect(ir.posWss).toEqual(['en', 'id']);
    expect(ir.posWs).toBe('en');
  });

  it('counts the name it does not read as unread', () => {
    expect(ir.unread).toContainEqual({
      label: 'Parts of speech in another writing system',
      count: 2,
    });
  });

  it('reads the one the import is told to, on words and morphemes alike', () => {
    for (const [ws, value] of [
      ['en', 'v'],
      ['id', 'kt.kerja'],
    ]) {
      const config = deriveImportConfig(ir, build, { posWs: ws });
      expect(config.posWs).toBe(ws);
      expect(config.fields.filter((f) => f.kind.endsWith('Pos')).map((f) => f.ws)).toEqual([
        ws,
        ws,
      ]);
      expect(word.pos[ws]).toBe(value);
      expect(word.morphemes[0].pos[ws]).toBe(value);
    }
  });
});

describe('a morpheme written in two writing systems', () => {
  const XML = `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text>
    <paragraphs><paragraph><phrases><phrase>
      <words>
        <word>
          <item type="txt" lang="qaa">kitabu</item>
          <item type="txt" lang="qaa-Latn">kitaabu</item>
          <morphemes>
            <morph type="prefix">
              <item type="txt" lang="qaa">ki-</item>
              <item type="txt" lang="qaa-Latn">ki-</item>
              <item type="gls" lang="en">CL7</item>
            </morph>
            <morph type="stem">
              <item type="txt" lang="qaa">tabu</item>
              <item type="txt" lang="qaa-Latn">taabu</item>
              <item type="gls" lang="en">book</item>
            </morph>
          </morphemes>
        </word>
      </words>
    </phrase></phrases></paragraph></paragraphs>
    <languages>
      <language lang="qaa" vernacular="true" />
      <language lang="qaa-Latn" vernacular="true" />
      <language lang="en" />
    </languages>
  </interlinear-text>
</document>`;

  it('reads the first form and counts the other as unread', () => {
    const ir = parseFlextextFiles([{ name: 'two.flextext', xml: XML }]);
    const [word] = buildDocuments(ir).documents[0].words;
    expect(word.morphemes.map((m) => m.forms)).toEqual([{ qaa: 'ki' }, { qaa: 'tabu' }]);
    expect(ir.unread).toContainEqual({
      label: 'Morpheme forms in another writing system',
      count: 2,
    });
  });
});

describe('a phrase with two translations in one writing system', () => {
  const XML = `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text>
    <paragraphs><paragraph><phrases><phrase>
      <words><word><item type="txt" lang="qaa">kitabu</item></word></words>
      <item type="gls" lang="en">the book</item>
      <item type="gls" lang="en">bukunya</item>
    </phrase></phrases></paragraph></paragraphs>
    <languages>
      <language lang="qaa" vernacular="true" />
      <language lang="en" />
    </languages>
  </interlinear-text>
</document>`;

  it('keeps the first and counts the other as unread', () => {
    const ir = parseFlextextFiles([{ name: 'two.flextext', xml: XML }]);
    const [sentence] = buildDocuments(ir).documents[0].sentences;
    expect(sentence.freeTranslation).toEqual({ en: 'the book' });
    expect(ir.unread).toContainEqual({
      label: 'Translations repeated in one writing system',
      count: 1,
    });
  });
});

// A tone mark that is a word of its own right after "ka" keeps "ka" and the
// mark apart in the stored text (Luke, 2026-10-09). The phrase's line is read
// composed, so the paragraph is read decomposed to find its words, and the
// body is composed with the words' edges: only that character stays
// decomposed, and the text is created with those edges.
describe('a word that begins inside a character', () => {
  const word = (form, gloss) => `
              <word>
                <item type="txt" lang="xx">${form}</item>
                <item type="gls" lang="en">${gloss}</item>
              </word>`;
  const file = (line, words) => `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
  <interlinear-text guid="t-tone">
    <item type="title" lang="en">Tone</item>
    <paragraphs>
      <paragraph>
        <phrases>
          <phrase>
            <item type="txt" lang="xx">${line}</item>
            <words>${words.map(([f, g]) => word(f, g)).join('')}
            </words>
          </phrase>
        </phrases>
      </paragraph>
    </paragraphs>
  </interlinear-text>
  <languages><language lang="xx" vernacular="true"/><language lang="en"/></languages>
</document>`;
  const build = (line, words) =>
    buildDocuments(parseFlextextFiles([{ name: 'tone.flextext', xml: file(line, words) }]))
      .documents[0];

  it('places the mark on its own letter, the rest composed', () => {
    const doc = build('ka\u0301 ma cafe\u0301', [
      ['ka', 'go'],
      ['\u0301', 'H'],
      ['ma', 'there'],
      ['caf\u00e9', 'coffee'],
    ]);
    expect(doc.warnings).toEqual([]);
    expect(doc.body).toBe('ka\u0301 ma caf\u00e9');
    const chars = [...doc.body];
    expect(doc.words.map((w) => chars.slice(w.begin, w.end).join(''))).toEqual([
      'ka',
      '\u0301',
      'ma',
      'caf\u00e9',
    ]);
    expect(doc.words.map((w) => w.gloss.en)).toEqual(['go', 'H', 'there', 'coffee']);
    expect(doc.tokenEdges).toContain(2);
    expect(doc.sentences.map((s) => [s.begin, s.end])).toEqual([[0, 11]]);
  });

  it('reads a phrase whose words are all there composed, as before', () => {
    const doc = build('k\u00e1 ma', [
      ['k\u00e1', 'go'],
      ['ma', 'there'],
    ]);
    expect(doc.body).toBe('k\u00e1 ma');
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual(['k\u00e1', 'ma']);
    expect(doc.tokenEdges).toBeNull();
  });
});

describe('a sentence with an empty text line', () => {
  const read = (line) =>
    parseFlextext(`<document version="2"><interlinear-text>
      <item type="title" lang="en">T</item>
      <paragraphs><paragraph><phrases><phrase>${line}<words>
        <word><item type="txt" lang="ipa">mo</item><item type="gls" lang="en">go</item></word>
        <word><item type="txt" lang="ipa">lo</item></word>
      </words></phrase></phrases></paragraph></paragraphs>
      <languages><language lang="orth" vernacular="true"/><language lang="ipa" vernacular="true"/></languages>
    </interlinear-text></document>`).texts[0].paragraphs[0];

  it('reads the line that has text, and the words where none has', () => {
    const empty = '<item type="txt" lang="orth"></item>';
    const filled = read(`${empty}<item type="txt" lang="ipa">mo  lo</item>`);
    expect(filled.content).toBe('mo  lo');
    expect(read(empty).content).toBe('mo lo');
    expect(read('<item type="txt" lang="ipa"/>').segments[0].analyses).toHaveLength(2);
  });
});

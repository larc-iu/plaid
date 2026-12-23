import { describe, it, expect } from 'vitest';
import { parseFwdata } from './fwdataParser.js';
import { buildDocuments } from './buildDocuments.js';

// A backup of one text: `paragraphs` are [{ ws, words: [{ws: form}] }], each
// written with its words' forms in `ws`, or with `text` where it is given.
const backup = (vernacular, paragraphs) => {
  const rts = [];
  const refs = [];
  paragraphs.forEach(({ ws, words, text }, i) => {
    refs.push(`<objsur guid="p${i}" t="o" />`);
    const line = text ?? words.map((forms) => forms[ws]).join(' ');
    rts.push(
      `<rt class="StTxtPara" guid="p${i}" ownerguid="st1">
        <Contents><Str><Run ws="${ws}">${line}</Run></Str></Contents>
        <Segments><objsur guid="s${i}" t="o" /></Segments>
      </rt>
      <rt class="Segment" guid="s${i}" ownerguid="p${i}">
        <Analyses>${words.map((_, j) => `<objsur guid="w${i}-${j}" t="r" />`).join('')}</Analyses>
        <BeginOffset val="0" />
      </rt>`,
    );
    words.forEach((forms, j) => {
      const unis = Object.entries(forms).map(([tag, form]) => `<AUni ws="${tag}">${form}</AUni>`);
      rts.push(`<rt class="WfiWordform" guid="w${i}-${j}"><Form>${unis.join('')}</Form></rt>`);
    });
  });
  return parseFwdata(`<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="lp1">
  <CurVernWss><Uni>${vernacular}</Uni></CurVernWss>
  <CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
</rt>
<rt class="Text" guid="t1">
  <Contents><objsur guid="st1" t="o" /></Contents>
  <Name><AUni ws="en">Story</AUni></Name>
</rt>
<rt class="StText" guid="st1" ownerguid="t1"><Paragraphs>${refs.join('')}</Paragraphs></rt>
${rts.join('\n')}
</languageproject>`);
};

const chalu = { qaa: 'chalu', ipa: 'tʃalu' };
const shipi = { qaa: 'shipi', ipa: 'ʃipi' };
const placed = (build) => {
  const [doc] = build.documents;
  return doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''));
};

describe('the writing system a backup’s text is written in', () => {
  it('places the words of a text in a vernacular that is not listed first, and takes it as the baseline', () => {
    const build = buildDocuments(backup('ipa qaa', [{ ws: 'qaa', words: [chalu, shipi] }]));
    expect(placed(build)).toEqual(['chalu', 'shipi']);
    expect(build.stats).toMatchObject({ unalignedWords: 0, warnings: 0 });
    expect(build.baselineWs).toBe('qaa');
    expect(build.orthographyWss).toEqual(['ipa']);
  });

  it('places the words of each paragraph in its own, the baseline the one of most', () => {
    const build = buildDocuments(
      backup('ipa qaa', [
        { ws: 'qaa', words: [chalu] },
        { ws: 'ipa', words: [shipi] },
        { ws: 'qaa', words: [shipi] },
      ]),
    );
    expect(placed(build)).toEqual(['chalu', 'ʃipi', 'shipi']);
    expect(build.baselineWs).toBe('qaa');
  });

  it('counts the spellings that are neither in the text nor an orthography', () => {
    const old = { ...chalu, old: 'chaloo' };
    const build = buildDocuments(
      backup('qaa ipa', [
        { ws: 'qaa', words: [old, { ...shipi, old: 'shipi' }] },
        { ws: 'ipa', words: [shipi] },
        { ws: 'qaa', words: [old] },
      ]),
    );
    // "shipi" is spelled in `old` as the text spells it, and the paragraph in
    // ipa has no place for the spelling of the baseline.
    expect(build.spellingsLeftOut).toEqual([
      { ws: 'old', count: 2 },
      { ws: 'qaa', count: 1 },
    ]);
    expect(build.orthographyWss).toEqual(['ipa']);
  });

  it('keeps the listed order when no paragraph says otherwise, and finds a word by the forms it has', () => {
    const build = buildDocuments(
      backup('qaa ipa', [{ ws: 'en', words: [chalu, shipi], text: 'chalu shipi' }]),
    );
    expect(placed(build)).toEqual(['chalu', 'shipi']);
    expect(build.baselineWs).toBe('qaa');
  });
});

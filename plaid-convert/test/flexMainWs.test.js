import { describe as group, expect, it } from 'vitest';
import { convert as convertWith, describe as describeWith } from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import { formatMessage } from '../src/messages.js';
import { strFromU8, unzipSync } from 'fflate';

// The main writing system of FLEx texts written in two is given, never
// suggested, by the page and the command line alike (both hand the
// converter the choices of `describe` with values changed).

const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const word = (ka, ipa) =>
  `<word><item type="txt" lang="ka">${ka}</item><item type="txt" lang="ipa">${ipa}</item></word>`;
const file = (name, langs, words) => ({
  name,
  bytes: new TextEncoder().encode(`<document version="2"><interlinear-text guid="${name}">
    <item type="title" lang="en">${name}</item>
    <paragraphs><paragraph><phrases><phrase><words>${words}</words></phrase></phrases></paragraph></paragraphs>
    <languages>${langs.map((l) => `<language lang="${l}" vernacular="true"/>`).join('')}</languages>
  </interlinear-text></document>`),
});
const files = () => [
  file('a.flextext', ['ka', 'ipa'], word('chalu', 'tʃalu') + word('mi', 'mɪ')),
  file('b.flextext', ['ipa', 'ka'], word('shipi', 'ʃipi')),
];
const from = 'flextext';

group('the main writing system of FLEx texts in two', () => {
  it('is asked with a sentence of each and no suggestion', async () => {
    const { choices, problems } = await describeWith(files(), given({ from }));
    expect(choices.baselineWs.value).toBeNull();
    expect(choices.baselineWs.options.map((o) => [o.value, formatMessage(o.label)])).toEqual([
      [null, 'Not chosen'],
      ['ka', 'ka, 1 paragraph: “chalu mi”'],
      ['ipa', 'ipa, 1 paragraph: “ʃipi”'],
    ]);
    expect(problems.join('\n')).toMatch(/Choose the main writing system \(choice "baselineWs"\)/);
  });

  it('is needed to convert, and is the text of what is converted', async () => {
    await expect(convertWith(files(), given({ from, to: 'plaintext' }))).rejects.toThrow(
      /Paragraphs are in ka, ipa\. Choose the main writing system/,
    );
    const textIn = async (value) => {
      const out = await convertWith(
        files(),
        given({ from, to: 'plaintext', choices: { name: { value: 'P' }, baselineWs: { value } } }),
      );
      const texts = Object.entries(unzipSync(out.files[0].bytes)).sort(([x], [y]) =>
        x < y ? -1 : 1,
      );
      return texts.map(([, bytes]) => strFromU8(bytes)).join('\n');
    };
    expect(await textIn('ka')).toMatch(/\(1\)\s+chalu {2}mi\n[\s\S]*\(1\)\s+shipi\n/);
    expect(await textIn('ipa')).toMatch(/\(1\)\s+tʃalu {2}mɪ\n[\s\S]*\(1\)\s+ʃipi\n/);
  });

  it('refuses two orthographies of one name', async () => {
    const three = file(
      'c.flextext',
      ['ka', 'ipa', 'new'],
      '<word><item type="txt" lang="ka">a</item><item type="txt" lang="ipa">b</item><item type="txt" lang="new">c</item></word>',
    );
    const problems = async (value) =>
      (await describeWith([three], given({ from, choices: { orthographyNames: { value } } })))
        .problems;
    expect(await problems({ ipa: 'Other', new: 'other' })).toEqual([
      'Two orthographies are named "other" (choice "orthographyNames").',
    ]);
    expect(await problems({ ipa: 'Other', new: 'New' })).toEqual([]);
  });

  it('is not asked when every paragraph is in one', async () => {
    const { choices, problems } = await describeWith(files().slice(0, 1), given({ from }));
    expect(choices).not.toHaveProperty('baselineWs');
    expect(problems).toEqual([]);
  });
});

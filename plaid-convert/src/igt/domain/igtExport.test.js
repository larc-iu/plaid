import { describe, it, expect } from 'vitest';
import { formatPlain, formatTsv, formatGb4e, formatExpex, formatLeipzig } from './igtExport.js';
import { parseDelimited } from '../../ui/lib/delimited.js';

const FIELDS = {
  morphFields: ['Gloss'],
  wordFields: ['POS'],
  sentFields: ['Translation'],
  translationFields: ['Translation'],
};

const span = (v) => ({ value: v });
const SENT = {
  annotations: { Translation: span('The dogs run.') },
  tokens: [
    {
      content: 'perros',
      annotations: { POS: span('NOUN') },
      morphemes: [
        { metadata: { form: 'perro' }, annotations: { Gloss: span('dog') } },
        { metadata: { form: 's' }, annotations: { Gloss: span('PL') } },
      ],
    },
    {
      content: 'corren',
      annotations: { POS: span('VERB') },
      morphemes: [
        { metadata: { form: 'corr' }, annotations: { Gloss: span('run') } },
        { metadata: { form: 'en' }, annotations: { Gloss: span('3PL') } },
      ],
    },
    { content: '.', annotations: {}, morphemes: [] },
  ],
};

describe('formatPlain', () => {
  it('aligns segmented forms, gloss tiers, and word tiers in columns', () => {
    const out = formatPlain(SENT, FIELDS);
    expect(out).toBe(
      ['perro-s  corr-en  .', 'dog-PL   run-3PL', 'NOUN     VERB', '‘The dogs run.’'].join('\n'),
    );
  });

  it('pads by code points so astral forms align', () => {
    const s = {
      annotations: {},
      tokens: [
        {
          content: '𝕒𝕒',
          annotations: {},
          morphemes: [{ metadata: { form: '𝕒𝕒' }, annotations: { Gloss: span('x') } }],
        },
        {
          content: 'b',
          annotations: {},
          morphemes: [{ metadata: { form: 'b' }, annotations: { Gloss: span('yy') } }],
        },
      ],
    };
    const lines = formatPlain(s, { morphFields: ['Gloss'], wordFields: [], sentFields: [] }).split(
      '\n',
    );
    // "𝕒𝕒" is 2 code points wide -> second column starts after width 2 + 2 spaces.
    expect(lines[0]).toBe('𝕒𝕒  b');
    expect(lines[1]).toBe('x   yy');
  });
});

describe('untokenized baseline runs', () => {
  // Punctuation the tokenizer leaves in the baseline is a `gap` piece, not a
  // token. It gets the same inert column the Analyze grid shows it in, so a
  // gap period and a period token format identically.
  const GAP_SENT = {
    annotations: SENT.annotations,
    tokens: SENT.tokens.slice(0, 2),
    pieces: [
      { type: 'token', ...SENT.tokens[0] },
      { type: 'gap', content: ' ' },
      { type: 'token', ...SENT.tokens[1] },
      { type: 'gap', content: '. ' },
    ],
  };

  it('columns gap punctuation exactly like a punctuation token', () => {
    expect(formatPlain(GAP_SENT, FIELDS)).toBe(formatPlain(SENT, FIELDS));
    expect(formatTsv(GAP_SENT, FIELDS)).toBe(formatTsv(SENT, FIELDS));
    expect(formatGb4e(GAP_SENT, FIELDS)).toBe(formatGb4e(SENT, FIELDS));
  });

  it('drops whitespace-only gaps instead of emitting empty columns', () => {
    expect(formatTsv(GAP_SENT, FIELDS).split('\n')[0]).toBe('perro-s\tcorr-en\t.');
  });
});

describe('sentence fields in plain text and TSV', () => {
  it('quote only the free translation and name every other field (HUNT-igt polish)', () => {
    const s = { ...SENT, annotations: { ...SENT.annotations, Note: span('a note') } };
    const fields = { ...FIELDS, sentFields: ['Translation', 'Note'] };
    expect(formatPlain(s, fields).split('\n').slice(-2)).toEqual([
      '‘The dogs run.’',
      'Note: a note',
    ]);
    expect(formatTsv(s, fields).split('\n').slice(-2)).toEqual(['The dogs run.', 'Note\ta note']);
  });
});

describe('formatTsv', () => {
  it('emits one tab-separated row per tier plus translation rows', () => {
    const out = formatTsv(SENT, FIELDS);
    expect(out.split('\n')).toEqual([
      'perro-s\tcorr-en\t.',
      'dog-PL\trun-3PL\t',
      'NOUN\tVERB\t',
      'The dogs run.',
    ]);
  });

  it('collapses tabs/newlines inside cells', () => {
    const s = {
      annotations: {},
      tokens: [{ content: 'a\tb', annotations: {}, morphemes: [] }],
    };
    const out = formatTsv(s, { morphFields: [], wordFields: [], sentFields: [] });
    expect(out).toBe('a b');
  });

  it('keeps a cell that begins with a quote as it was, read back by a delimited-text reader', () => {
    const s = {
      annotations: { Translation: span('"Go away," he said.') },
      tokens: [{ content: '"Go', annotations: {}, morphemes: [] }],
    };
    const out = formatTsv(s, {
      morphFields: [],
      wordFields: [],
      sentFields: ['Translation'],
      translationFields: ['Translation'],
    });
    expect(parseDelimited(out, '\t').map((r) => r.cells)).toEqual([
      ['"Go'],
      ['"Go away," he said.'],
    ]);
  });
});

describe('formatLeipzig', () => {
  it('emits a data-gloss div with one <p> per tier and the translation', () => {
    const out = formatLeipzig(SENT, FIELDS);
    expect(out.split('\n')).toEqual([
      '<div data-gloss>',
      '  <p>perro-s corr-en .</p>',
      '  <p>dog-PL run-3PL {}</p>',
      '  <p>NOUN VERB {}</p>',
      '  <p>‘The dogs run.’</p>',
      '</div>',
    ]);
  });

  it('escapes HTML and braces a multiword cell, as leipzig.js groups words', () => {
    const s = {
      annotations: {},
      tokens: [
        {
          content: 'x',
          annotations: { POS: span('a <b> & c') },
          morphemes: [],
        },
      ],
    };
    const out = formatLeipzig(s, { morphFields: [], wordFields: ['POS'], sentFields: [] });
    expect(out).toContain('<p>{a &lt;b&gt; &amp; c}</p>');
  });

  it('escapes both quotes, as every HTML writer here does', () => {
    const s = {
      annotations: {},
      tokens: [{ content: 'x', annotations: { POS: span(`"a'b"`) }, morphemes: [] }],
    };
    const out = formatLeipzig(s, { morphFields: [], wordFields: ['POS'], sentFields: [] });
    expect(out).toContain('<p>&quot;a&#39;b&quot;</p>');
  });

  // HUNT-igt R2: leipzig.js splits a line with /{(.*?)}|([^\s]+)/g, and \s
  // matches U+00A0, so a blank cell written as NBSP vanished and an NBSP-joined
  // cell split in two, shifting the rest of the line left.
  it('keeps every line aligned through a blank cell and a multiword cell', () => {
    const s = {
      annotations: {},
      tokens: [
        {
          content: 'Las',
          annotations: {},
          morphemes: [{ metadata: { form: 'Las' }, annotations: {} }],
        },
        {
          content: 'perras',
          annotations: {},
          morphemes: [{ metadata: { form: 'perras' }, annotations: { Gloss: span('dogs') } }],
        },
        {
          content: 'comen',
          annotations: {},
          morphemes: [{ metadata: { form: 'comen' }, annotations: { Gloss: span('eat much') } }],
        },
      ],
    };
    const out = formatLeipzig(s, { morphFields: ['Gloss'], wordFields: [], sentFields: [] });
    const words = (p) => [...p.matchAll(/{(.*?)}|([^\s]+)/g)].map((m) => m[1] ?? m[2]);
    const [forms, gloss] = out
      .split('\n')
      .filter((l) => l.startsWith('  <p>'))
      .map((l) => words(l.slice(5, -4)));
    expect(forms).toEqual(['Las', 'perras', 'comen']);
    expect(gloss).toEqual(['', 'dogs', 'eat much']);
  });
});

describe('LaTeX escaping of composed characters', () => {
  // Two compose codes produce a LaTeX special (`\bs` a backslash, `\un` an
  // underscore), so a form typed with either has to come out escaped. The rest
  // of what the codes produce is Unicode and rides through untouched, which is
  // correct for XeLaTeX/LuaLaTeX and is what keeps the PDF's text layer
  // searchable. See docs/igt-guide.adoc under Analyze.
  const one = (form, gloss) => ({
    annotations: {},
    tokens: [
      {
        content: form,
        annotations: {},
        morphemes: [{ metadata: { form }, annotations: { Gloss: { value: gloss } } }],
      },
    ],
  });
  const F = { morphFields: ['Gloss'], wordFields: [], sentFields: [] };

  it('escapes a composed backslash and underscore', () => {
    const out = formatGb4e(one('a\\b', 'c_d'), F);
    expect(out).toContain('a\\textbackslash{}b');
    expect(out).toContain('c\\_d');
  });

  it('leaves IPA and the zero morph as the characters themselves', () => {
    const out = formatGb4e(one('kətʔaːŋ', '∅'), F);
    expect(out).toContain('kətʔaːŋ');
    expect(out).toContain('∅');
  });
});

describe('formatGb4e', () => {
  it('emits two aligned lines with {} for empty glosses and the translation', () => {
    const out = formatGb4e(SENT, FIELDS);
    expect(out).toContain('\\gll perro-s corr-en .\\\\');
    expect(out).toContain('     dog-\\textsc{pl} run-\\textsc{3pl} {}\\\\');
    expect(out).toContain("\\glt `The dogs run.'");
    expect(out.startsWith('\\begin{exe}')).toBe(true);
    expect(out.endsWith('\\end{exe}')).toBe(true);
  });

  it('escapes LaTeX specials', () => {
    const s = {
      annotations: {},
      tokens: [
        {
          content: 'a_b',
          annotations: {},
          morphemes: [{ metadata: { form: 'a_b' }, annotations: { Gloss: span('100%') } }],
        },
      ],
    };
    const out = formatGb4e(s, { morphFields: ['Gloss'], wordFields: [], sentFields: [] });
    expect(out).toContain('a\\_b');
    expect(out).toContain('100\\%');
  });
});

describe('formatExpex', () => {
  it('emits the gla/glb/glft block', () => {
    const out = formatExpex(SENT, FIELDS);
    expect(out).toContain('\\gla perro-s corr-en . //');
    expect(out).toContain('\\glb dog-\\textsc{pl} run-\\textsc{3pl} {} //');
    expect(out).toContain("\\glft {`The dogs run.'} //");
    expect(out.startsWith('\\ex')).toBe(true);
    expect(out.endsWith('\\xe')).toBe(true);
  });
});

describe('ExPex markup words', () => {
  it('keeps a lone + @ [ or ] a word, not a bracket', () => {
    const sent = {
      annotations: {},
      tokens: ['[', 'a', ']', '+', '@'].map((content) => ({
        content,
        annotations: {},
        morphemes: [],
      })),
    };
    expect(formatExpex(sent, FIELDS)).toContain('\\gla {}[ a {}] {}+ {}@ //');
  });
});

describe('LaTeX gloss small caps', () => {
  // One word per gloss, so each case reads as the gloss line alone.
  const glossed = (...glosses) => ({
    annotations: { Translation: span('I saw NASA.') },
    tokens: glosses.map((g, i) => ({
      content: i === 0 ? 'NASA' : `w${i}`,
      annotations: {},
      morphemes: [
        { metadata: { form: i === 0 ? 'NASA' : `w${i}` }, annotations: { Gloss: span(g) } },
      ],
    })),
  });
  const F = {
    morphFields: ['Gloss'],
    wordFields: [],
    sentFields: ['Translation'],
    translationFields: ['Translation'],
  };
  const glossLine = (s) => formatGb4e(s, F).split('\n')[3].trim().replace(/\\\\$/, '');

  it('sets each grammatical part in lowercase small caps', () => {
    expect(glossLine(glossed('1SG.NOM', 'dog-PL', 'go=3SG'))).toBe(
      '\\textsc{1sg}.\\textsc{nom} dog-\\textsc{pl} go=\\textsc{3sg}',
    );
  });

  it('leaves lexical glosses as written, in a caseless script too', () => {
    expect(glossLine(glossed('dog', 'Lindsay', '犬', 'look.after'))).toBe(
      'dog Lindsay 犬 look.after',
    );
  });

  it('sets a lower-case abbreviation beside a tag in small caps, by the tagsets rule', () => {
    expect(glossLine(glossed('go.3sg.pfv', 'pass.PST'))).toBe(
      'go.\\textsc{3sg}.\\textsc{pfv} pass.\\textsc{pst}',
    );
  });

  it('treats a capital I as grammatical, by the tagsets case rule', () => {
    expect(glossLine(glossed('I', 'A'))).toBe('\\textsc{i} \\textsc{a}');
  });

  it('sets a Turkish capital dotted I as a plain i, with no combining dot', () => {
    // String.toLowerCase gives i plus U+0307 for it outside a Turkish locale.
    expect(glossLine(glossed('\u0130STANBUL.LOC'))).toBe('\\textsc{istanbul}.\\textsc{loc}');
  });

  it('leaves a part with no letters bare and still escapes between parts', () => {
    expect(glossLine(glossed('3', 'NOM_x', '100%'))).toBe('3 \\textsc{nom}\\_x 100\\%');
  });

  it('touches neither the forms nor the translation', () => {
    const out = formatExpex(glossed('NOM'), F);
    expect(out).toContain('\\gla NASA //');
    expect(out).toContain('\\glb \\textsc{nom} //');
    expect(out).toContain("\\glft {`I saw NASA.'} //");
  });
});

describe('LaTeX small caps read a word by its morphemes', () => {
  const F = { morphFields: ['Gloss'], wordFields: [], sentFields: [] };
  const word = (...ms) => ({
    annotations: {},
    tokens: [
      {
        content: 'w',
        annotations: {},
        // As the derived view hands them out: the type the morpheme goes by.
        morphemes: ms.map(([form, morphType, gloss]) => ({
          morphType,
          metadata: { form, morphType },
          annotations: { Gloss: span(gloss) },
        })),
      },
    ],
  });
  const glossLine = (s) => formatGb4e(s, F).split('\n')[3].trim().replace(/\\\\$/, '');

  it("keeps a stem's pass beside a clitic glossed with a word", () => {
    expect(glossLine(word(['pa', 'stem', 'pass.PST'], ['ka', 'enclitic', 'and']))).toBe(
      'pass.\\textsc{pst}=and',
    );
  });

  it("reads a suffix's lower-case abbreviations as tags beside a stem", () => {
    expect(glossLine(word(['pa', 'stem', 'pass.PST'], ['ti', 'suffix', 'sbj:3.pfv']))).toBe(
      'pass.\\textsc{pst}-\\textsc{sbj}:3.\\textsc{pfv}',
    );
  });

  it('never falls back for a zero morph', () => {
    expect(glossLine(word(['go', 'stem', 'go'], ['∅', 'suffix', 'sbj:3.pfv']))).toBe(
      'go-\\textsc{sbj}:3.\\textsc{pfv}',
    );
  });

  it('still falls back for a word gloss line', () => {
    const s = {
      annotations: {},
      tokens: [{ content: 'w', annotations: { Gloss: span('pass.PST') }, morphemes: [] }],
    };
    const out = formatGb4e(s, { morphFields: [], wordFields: ['Gloss'], sentFields: [] });
    expect(out.split('\n')[3].trim()).toBe('pass.\\textsc{pst}\\\\');
  });
});

describe('LaTeX cells stay one word each', () => {
  const words = (...cells) => ({
    annotations: {},
    tokens: cells.map(([form, gloss]) => ({
      content: form,
      annotations: {},
      morphemes: [{ metadata: { form }, annotations: { Gloss: span(gloss) } }],
    })),
  });
  const F = { morphFields: ['Gloss'], wordFields: [], sentFields: [] };

  it('braces a gloss with a space in it, in both formats', () => {
    const s = words(['kalit', 'look after'], ['wa', 'go out-PST']);
    expect(formatGb4e(s, F)).toContain('     {look after} {go out-\\textsc{pst}}\\\\');
    expect(formatExpex(s, F)).toContain('\\glb {look after} {go out-\\textsc{pst}} //');
  });

  it('braces a form with a space in it', () => {
    expect(formatGb4e(words(['a b', 'x']), F)).toContain('\\gll {a b}\\\\');
  });

  it('keeps a whitespace-only cell as {} so the columns stay aligned', () => {
    expect(formatGb4e(words(['a', '  '], ['b', 'dog']), F)).toContain('     {} dog\\\\');
  });

  it('turns a line break inside a cell into one space', () => {
    expect(formatExpex(words(['a', 'look\n\nafter']), F)).toContain('\\glb {look after} //');
  });
});

describe('the free translation line reads the field whose role is translation', () => {
  // The Note field comes first and the Translation field is empty, so the
  // first filled sentence field is not the translation.
  const s = {
    annotations: { Note: span('recorded twice'), 'Literal Translation': span('dogs they run') },
    tokens: [{ content: 'perros', annotations: {}, morphemes: [] }],
  };
  const sentFields = ['Note', 'Literal Translation', 'Translation'];
  const withRole = {
    morphFields: [],
    wordFields: [],
    sentFields,
    translationFields: ['Translation'],
  };
  const noRole = { morphFields: [], wordFields: [], sentFields, translationFields: [] };

  it('is empty when the translation field is, whatever the other fields hold', () => {
    expect(formatGb4e(s, withRole)).toContain("\\glt `'");
    expect(formatExpex(s, withRole)).toContain("\\glft {`'} //");
    expect(formatLeipzig(s, withRole)).not.toContain('‘');
  });

  it('is empty when no field holds the role', () => {
    expect(formatGb4e(s, noRole)).toContain("\\glt `'");
    expect(formatExpex(s, noRole)).toContain("\\glft {`'} //");
    expect(formatLeipzig(s, noRole)).not.toContain('‘');
  });

  it('carries the translation field when it is filled', () => {
    const filled = { ...s, annotations: { ...s.annotations, Translation: span('The dogs run.') } };
    expect(formatGb4e(filled, withRole)).toContain("\\glt `The dogs run.'");
    expect(formatExpex(filled, withRole)).toContain("\\glft {`The dogs run.'} //");
    expect(formatLeipzig(filled, withRole)).toContain('<p>‘The dogs run.’</p>');
  });

  // REV-FIX5 L4: a translation per language, and a sentence translated only
  // into the second.
  it('takes the first translation field the sentence fills', () => {
    const two = {
      morphFields: [],
      wordFields: [],
      sentFields: ['Translation (en)', 'Translation (es)'],
      translationFields: ['Translation (en)', 'Translation (es)'],
    };
    const es = { ...s, annotations: { 'Translation (es)': span('Los perros corren.') } };
    expect(formatGb4e(es, two)).toContain("\\glt `Los perros corren.'");
    expect(formatExpex(es, two)).toContain("\\glft {`Los perros corren.'} //");
    expect(formatLeipzig(es, two)).toContain('<p>‘Los perros corren.’</p>');
  });
});

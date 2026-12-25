import { describe, it, expect } from 'vitest';
import {
  isUnanalyzedWord,
  extractAnalysis,
  analysisSignature,
  tallyAnalyses,
  mergeTallies,
  buildAnalysisTable,
  resolveAnalysisForForm,
  filterAnalysis,
  computeAnalysisCopyProposals,
  matchSpellings,
  suggestedAnalysis,
  analysisFor,
  personsForm,
} from './analysisMemory.js';
import { caseSpellings, sameButForCase } from './lowerForm.js';
import letterCaseCases from '../../../plaid-client-py/tests/letter_case_cases.json';
import personsFormCases from '../../../plaid-client-py/tests/persons_form_cases.json';

const MACHINE = { prov: 'inferred', provSource: 'rule:test' };
const VERIFIED = { ...MACHINE, provConfirmed: true };

// Derived-token builders mirroring derive.js output shapes.
const morph = ({
  id = 'm',
  form,
  content = '',
  morphType = null,
  vocabItem = null,
  annotations = {},
  prov = null,
} = {}) => ({
  id,
  content,
  metadata: {
    ...(form != null ? { form } : {}),
    ...(morphType != null ? { morphType } : {}),
    ...(prov || {}),
  },
  annotations,
  vocabItem,
});
const word = ({
  id = 'w',
  content,
  vocabItem = null,
  annotations = {},
  morphemes = null,
} = {}) => ({
  id,
  content,
  vocabItem,
  annotations,
  morphemes: morphemes ?? [morph({ content })],
});
const span = (value, metadata = null) => ({
  id: `s-${value}`,
  value,
  ...(metadata ? { metadata } : {}),
});
const link = (id, prov = 'human') => ({ id, linkId: `l-${id}`, prov });
const sentences = (...tokens) => [{ tokens }];

describe('isUnanalyzedWord', () => {
  it('accepts the healed default state and rejects any sign of work', () => {
    expect(isUnanalyzedWord(word({ content: 'perro' }))).toBe(true);
    // form equal to the surface is still "default"
    expect(
      isUnanalyzedWord(
        word({ content: 'perro', morphemes: [morph({ form: 'perro', content: 'perro' })] }),
      ),
    ).toBe(true);

    expect(isUnanalyzedWord(word({ content: 'perro', vocabItem: link('i1') }))).toBe(false);
    expect(isUnanalyzedWord(word({ content: 'perro', annotations: { Gloss: span('dog') } }))).toBe(
      false,
    );
    expect(
      isUnanalyzedWord(
        word({ content: 'perro', morphemes: [morph({ form: 'perr' }), morph({ form: 'o' })] }),
      ),
    ).toBe(false);
    expect(
      isUnanalyzedWord(
        word({ content: 'perro', morphemes: [morph({ form: 'perr', content: 'perro' })] }),
      ),
    ).toBe(false);
    expect(
      isUnanalyzedWord(
        word({ content: 'perro', morphemes: [morph({ content: 'perro', morphType: 'stem' })] }),
      ),
    ).toBe(false);
    expect(
      isUnanalyzedWord(
        word({
          content: 'perro',
          morphemes: [morph({ content: 'perro', annotations: { Gloss: span('dog') } })],
        }),
      ),
    ).toBe(false);
    // empty-value spans don't count as work
    expect(isUnanalyzedWord(word({ content: 'perro', annotations: { Gloss: span('') } }))).toBe(
      true,
    );
  });

  it('never targets ignored tokens', () => {
    const cfg = { type: 'unicodePunctuation', whitelist: [] };
    expect(isUnanalyzedWord(word({ content: '…' }), cfg)).toBe(false);
  });
});

describe('extractAnalysis', () => {
  const analyzed = () =>
    word({
      content: 'perros',
      morphemes: [
        morph({
          id: 'm1',
          form: 'perr',
          morphType: 'stem',
          vocabItem: link('i-perro'),
          annotations: { Gloss: span('dog') },
        }),
        morph({ id: 'm2', form: 'os', morphType: 'suffix', annotations: { Gloss: span('PL') } }),
      ],
    });

  it('captures segmentation, links, and values', () => {
    const a = extractAnalysis(analyzed());
    expect(a.morphemes).toHaveLength(2);
    expect(a.morphemes[0]).toEqual({
      form: 'perr',
      morphType: 'stem',
      vocabItemId: 'i-perro',
      fields: { Gloss: 'dog' },
    });
    expect(a.morphemes[1]).toEqual({
      form: 'os',
      morphType: 'suffix',
      vocabItemId: null,
      fields: { Gloss: 'PL' },
    });
  });

  it('records the type a linked morpheme goes by beside the one it holds', () => {
    // A linked morpheme stores no copy of its entry's type (R2): derive reads
    // the entry's onto the token, and the cards and the tagset check read it.
    const m = morph({ id: 'm2', form: 'ri', vocabItem: link('i-ri') });
    const a = extractAnalysis(
      word({
        content: 'kari',
        morphemes: [morph({ id: 'm1', form: 'ka' }), { ...m, morphType: 'enclitic' }],
      }),
    );
    expect(a.morphemes[1].morphType).toBe(null);
    expect(a.morphemes[1].goesBy).toBe('enclitic');
  });

  it('returns null for unanalyzed words', () => {
    expect(extractAnalysis(word({ content: 'perro' }))).toBe(null);
  });

  it('excludes pure machine-unverified sources but keeps any human/verified touch', () => {
    const pureMachine = word({
      content: 'perros',
      morphemes: [
        morph({
          id: 'm1',
          form: 'perr',
          prov: MACHINE,
          vocabItem: link('i-perro', 'machine'),
          annotations: { Gloss: span('dog', MACHINE) },
        }),
        morph({ id: 'm2', form: 'os', prov: MACHINE, annotations: { Gloss: span('PL', MACHINE) } }),
      ],
    });
    expect(extractAnalysis(pureMachine)).toBe(null);

    const oneVerified = word({
      content: 'perros',
      morphemes: [
        morph({
          id: 'm1',
          form: 'perr',
          prov: MACHINE,
          vocabItem: link('i-perro', 'machine'),
          annotations: { Gloss: span('dog', VERIFIED) },
        }),
        morph({ id: 'm2', form: 'os', prov: MACHINE, annotations: { Gloss: span('PL', MACHINE) } }),
      ],
    });
    expect(extractAnalysis(oneVerified)).not.toBe(null);
  });

  it('segmentation-only human work counts via the morpheme tokens', () => {
    const handSegmented = word({
      content: 'perros',
      morphemes: [morph({ id: 'm1', form: 'perr' }), morph({ id: 'm2', form: 'os' })],
    });
    expect(extractAnalysis(handSegmented)).not.toBe(null);

    const machineSegmented = word({
      content: 'perros',
      morphemes: [
        morph({ id: 'm1', form: 'perr', prov: MACHINE }),
        morph({ id: 'm2', form: 'os', prov: MACHINE }),
      ],
    });
    expect(extractAnalysis(machineSegmented)).toBe(null);
  });
});

describe('tally + majority + resolution', () => {
  const seg = (g1, g2) =>
    word({
      content: 'perros',
      morphemes: [
        morph({ id: 'm1', form: 'perr', annotations: { Gloss: span(g1) } }),
        morph({ id: 'm2', form: 'os', annotations: { Gloss: span(g2) } }),
      ],
    });

  it('the analysis seen most often wins with no tie; ties are contested and resolve to null', () => {
    const tally = tallyAnalyses(
      new Map(),
      sentences(seg('dog', 'PL'), seg('dog', 'PL'), seg('hound', 'PL')),
    );
    const table = buildAnalysisTable(tally);
    expect(resolveAnalysisForForm('perros', table).morphemes[0].fields.Gloss).toBe('dog');

    const tied = tallyAnalyses(new Map(), sentences(seg('dog', 'PL'), seg('hound', 'PL')));
    expect(resolveAnalysisForForm('perros', buildAnalysisTable(tied))).toBe(null);
    // A plurality, not a majority: 2 against 1 and 1 wins.
    const three = tallyAnalyses(
      new Map(),
      sentences(seg('dog', 'PL'), seg('dog', 'PL'), seg('hound', 'PL'), seg('cur', 'PL')),
    );
    expect(
      resolveAnalysisForForm('perros', buildAnalysisTable(three)).morphemes[0].fields.Gloss,
    ).toBe('dog');
  });

  it('a single occurrence wins', () => {
    const table = buildAnalysisTable(tallyAnalyses(new Map(), sentences(seg('dog', 'PL'))));
    expect(resolveAnalysisForForm('perros', table)).not.toBe(null);
  });

  it('merges per-document tallies and falls back to casefold', () => {
    const a = tallyAnalyses(new Map(), sentences(seg('dog', 'PL')));
    const b = tallyAnalyses(new Map(), sentences(seg('dog', 'PL'), seg('hound', 'PL')));
    const table = buildAnalysisTable(mergeTallies(a, b));
    expect(resolveAnalysisForForm('perros', table).morphemes[0].fields.Gloss).toBe('dog'); // 2 > 1
    expect(resolveAnalysisForForm('Perros', table)).not.toBe(null); // casefold tier
    expect(resolveAnalysisForForm('gatos', table)).toBe(null);
  });

  it('signatures are key-order independent', () => {
    const a1 = { word: { vocabItemId: null, fields: { A: '1', B: '2' } }, morphemes: [] };
    const a2 = { word: { vocabItemId: null, fields: { B: '2', A: '1' } }, morphemes: [] };
    expect(analysisSignature(a1)).toBe(analysisSignature(a2));
  });
});

describe('filterAnalysis', () => {
  const full = {
    word: { vocabItemId: 'i-w', fields: { Note: 'n' } },
    morphemes: [
      { form: 'perr', morphType: 'stem', vocabItemId: 'i-perro', fields: { Gloss: 'dog' } },
      { form: 'os', morphType: 'suffix', vocabItemId: null, fields: { Gloss: 'PL' } },
    ],
  };

  it('passes the whole analysis through where morphemes show', () => {
    expect(filterAnalysis(full)).toBe(full);
  });

  it('without morphemes (hidden in Analyze), keeps the word-level parts only', () => {
    const f = filterAnalysis(full, { morphemes: false });
    expect(f).toEqual({ word: full.word, morphemes: [] });
    // A single morpheme is no carrier either: nothing may land on it. Its
    // link is the one the word's chip shows (wordLink.js), so it travels as
    // the word's link (REV2-LINKS MUST-1).
    const single = {
      word: { vocabItemId: null, fields: {} },
      morphemes: [{ form: 'perro', morphType: 'root', vocabItemId: 'i-perro', fields: {} }],
    };
    expect(filterAnalysis(single, { morphemes: false })).toEqual({
      word: { vocabItemId: 'i-perro', fields: {} },
      morphemes: [],
    });
    // The word's own link wins, as on the chip.
    const both = { ...single, word: { vocabItemId: 'i-word', fields: {} } };
    expect(filterAnalysis(both, { morphemes: false }).word.vocabItemId).toBe('i-word');
    // Two morphemes keep their links hidden: none is lifted, and with
    // nothing on the word nothing is left.
    const two = {
      word: { vocabItemId: null, fields: {} },
      morphemes: [
        { form: 'perro', morphType: null, vocabItemId: 'i-perro', fields: {} },
        { form: 's', morphType: null, vocabItemId: null, fields: {} },
      ],
    };
    expect(filterAnalysis(two, { morphemes: false })).toBe(null);
  });
});

describe('computeAnalysisCopyProposals', () => {
  it('proposes only for unanalyzed words with an uncontested analysis', () => {
    const source = word({
      id: 'w-src',
      content: 'perros',
      morphemes: [
        morph({ id: 'm1', form: 'perr', annotations: { Gloss: span('dog') } }),
        morph({ id: 'm2', form: 'os', annotations: { Gloss: span('PL') } }),
      ],
    });
    const table = buildAnalysisTable(tallyAnalyses(new Map(), sentences(source)));
    const targets = sentences(
      word({ id: 'w1', content: 'perros' }), // eligible
      word({ id: 'w2', content: 'Perros' }), // casefold eligible
      word({ id: 'w3', content: 'perros', vocabItem: link('x') }), // already worked on
      word({ id: 'w4', content: 'gatos' }), // no precedent
    );
    const proposals = computeAnalysisCopyProposals({ sentences: targets, table });
    expect(proposals.map((p) => p.wordTokenId)).toEqual(['w1', 'w2']);
    expect(proposals[0].analysis.morphemes).toHaveLength(2);
  });
});

describe('the spellings asked about', () => {
  it('are each form in each letter case, once', () => {
    expect(matchSpellings(new Set(['Perros', 'perros', 'gatos']))).toEqual([
      'Perros',
      'perros',
      'PERROS',
      'gatos',
      'Gatos',
      'GATOS',
    ]);
  });
});

describe('letter case where one capital is the capital of two small letters', () => {
  const pieces = (...forms) => forms.map((form) => morph({ form, annotations: { G: span(form) } }));
  const table = (...tokens) => buildAnalysisTable(tallyAnalyses(new Map(), sentences(...tokens)));
  const forms = (content, t) => {
    const found = suggestedAnalysis(word({ content }), t);
    return found && found.morphemes.map((m) => m.form);
  };

  // plaid_client's same_but_for_case is held to the same cases
  // (tests/test_workflows_igt.py).
  it.each(letterCaseCases)('$a and $b: $same', ({ a, b, same }) => {
    expect(sameButForCase(a, b)).toBe(same);
    expect(sameButForCase(b, a)).toBe(same);
    // What the counts of other documents are asked for goes by the same rule.
    expect(caseSpellings(a).includes(b.normalize('NFC'))).toBe(same);
    expect(caseSpellings(b).includes(a.normalize('NFC'))).toBe(same);
    // And so does the suggested analysis.
    const t = table(word({ content: b, morphemes: pieces(b[0], b.slice(1)) }));
    expect(forms(a, t) != null).toBe(same);
  });

  it('writes the pieces with the letters the analyzed word has', () => {
    const t = table(
      word({ content: 'ışıklar', morphemes: pieces('ışık', 'lar') }),
      word({ content: 'straße', morphemes: pieces('straß', 'e') }),
      word({ content: 'KIZLAR', morphemes: pieces('KIZ', 'LAR') }),
    );
    expect(forms('IŞIKLAR', t)).toEqual(['ışık', 'lar']);
    expect(forms('Işıklar', t)).toEqual(['ışık', 'lar']);
    expect(forms('STRASSE', t)).toEqual(['straß', 'e']);
    expect(forms('kızlar', t)).toEqual(['kız', 'lar']);
    expect(forms('kizlar', t)).toEqual(['kiz', 'lar']);
    expect(forms('işiklar', t)).toBe(null);
  });

  it('counts a word that begins with a capital I once', () => {
    const ivans = word({ content: 'Ivans', morphemes: pieces('Ivan', 's') });
    expect(forms('IVANS', table(ivans))).toEqual(['ivan', 's']);
    expect(forms('ILGAZ', table(word({ content: 'Ilgaz', morphemes: pieces('Ilgaz') })))).toEqual([
      'ILGAZ',
    ]);
    // The one spelling a word in small letters has is the one it is read as.
    const place = (...split) => split.map((form) => morph({ form, annotations: { G: span('x') } }));
    const t = table(
      word({ content: 'Isparta', morphemes: place('Ispar', 'ta') }),
      word({ content: 'ısparta', morphemes: place('ıspar', 'ta') }),
    );
    expect(forms('ISPARTA', t)).toEqual(['ıspar', 'ta']);
  });

  it('keeps a whole word as it is spelled', () => {
    const t = table(word({ content: 'ısı', morphemes: pieces('ısı') }));
    expect(forms('ISI', t)).toEqual(['ISI']);
  });

  it('counts the two words a form in capitals can stand for together', () => {
    const kir = word({ content: 'kir', morphemes: pieces('ki', 'r') });
    const kır = word({ content: 'kır', morphemes: pieces('kı', 'r') });
    expect(forms('KIR', table(kir, kır))).toBe(null);
    expect(forms('KIR', table(kir, kır, kır))).toEqual(['kı', 'r']);
    expect(forms('Kir', table(kir, kır, kır))).toEqual(['ki', 'r']);
  });
});

describe('a form the word stores of its own', () => {
  const table = (...tokens) => buildAnalysisTable(tallyAnalyses(new Map(), sentences(...tokens)));
  const glossed = (form, ...rest) =>
    word({
      content: form,
      morphemes: [morph({ content: form, annotations: { Gloss: span('DOG') } }), ...rest],
    });

  it('emptied, stands for the word and never travels as a blank', () => {
    const emptied = word({ content: 'dog', morphemes: [morph({ form: '', content: 'dog' })] });
    expect(extractAnalysis(emptied)).toBe(null);
    const both = word({
      content: 'dog',
      morphemes: [morph({ form: '', content: 'dog', annotations: { Gloss: span('DOG') } })],
    });
    expect(analysisSignature(extractAnalysis(both))).toBe(
      analysisSignature(extractAnalysis(glossed('dog'))),
    );
  });

  it('typed as the whole word, takes no segmentation, and takes a gloss', () => {
    const typed = word({ content: 'dogs', morphemes: [morph({ form: 'dogs', content: 'dogs' })] });
    const bare = word({ content: 'dogs' });
    const split = word({
      content: 'dogs',
      morphemes: [morph({ form: 'dog' }), morph({ form: 's' })],
    });
    expect(suggestedAnalysis(bare, table(split))).not.toBe(null);
    expect(suggestedAnalysis(typed, table(split))).toBe(null);
    expect(suggestedAnalysis(typed, table(glossed('dogs')))).not.toBe(null);
  });

  const forms = (analysis) => analysis?.morphemes.map((m) => m.form);
  const typedAs = (form, metadata = {}) =>
    word({
      content: form,
      morphemes: [{ ...morph({ content: form }), metadata: { form, ...metadata } }],
    });

  it('ignores letter case, and keeps the word as it is spelled', () => {
    for (const [target, source] of [
      ['Dogs', 'dogs'],
      ['dogs', 'Dogs'],
      ['dogs', 'DOGS'],
    ]) {
      const found = suggestedAnalysis(typedAs(target), table(glossed(source)));
      expect(forms(found)).toEqual([target]);
      expect(found.morphemes[0].fields.Gloss).toBe('DOG');
      expect(forms(suggestedAnalysis(word({ content: target }), table(glossed(source))))).toEqual([
        target,
      ]);
    }
  });

  it('goes by its own spelling first, and counts the other cases together', () => {
    const as = (form, gloss) =>
      word({
        content: form,
        morphemes: [morph({ content: form, annotations: { Gloss: span(gloss) } })],
      });
    const t = table(as('mark', 'sign'), as('mark', 'sign'), as('Mark', 'NAME'), as('MARK', 'NAME'));
    const gloss = (form) =>
      suggestedAnalysis(word({ content: form }), t)?.morphemes[0].fields.Gloss;
    expect(gloss('Mark')).toBe('NAME');
    expect(gloss('mark')).toBe('sign');
    // Two against two.
    expect(gloss('mARK')).toBeUndefined();
  });

  // The rule every machine writer goes by: plaid_client's fits_typed is held to
  // the same cases (tests/test_workflows_igt.py).
  it.each(personsFormCases)('$name', ({ surface, metadata, pieces, form, fits }) => {
    expect(personsForm(metadata)).toBe(form);
    const token = word({
      content: surface,
      morphemes: [{ ...morph({ content: surface }), metadata }],
    });
    const analysis = { word: { fields: {} }, morphemes: pieces.map((p) => ({ form: p })) };
    expect(analysisFor(token, analysis) != null).toBe(fits);
  });

  it('is a person’s unless its provenance is an unverified machine’s', () => {
    const split = table(
      word({ content: 'dogs', morphemes: [morph({ form: 'dog' }), morph({ form: 's' })] }),
    );
    expect(suggestedAnalysis(typedAs('dogs', MACHINE), split)).not.toBe(null);
    for (const prov of [{}, VERIFIED, { prov: 'contributed', provSource: 'user:b' }])
      expect(suggestedAnalysis(typedAs('dogs', prov), split)).toBe(null);
  });

  it('a sentence-initial İ word follows its lowercase word', () => {
    expect(suggestedAnalysis(word({ content: 'İki' }), table(glossed('iki')))).not.toBe(null);
    expect(matchSpellings(['İki'])).toEqual(['İki', 'iki', 'Iki', 'IKI', 'İKİ']);
    expect(suggestedAnalysis(word({ content: 'iki' }), table(glossed('İki')))).not.toBe(null);
    expect(matchSpellings(['iki'])).toContain('İki');
  });
});

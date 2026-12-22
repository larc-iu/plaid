import { describe, it, expect } from 'vitest';
import { buildFlextextDocument } from './flextext.js';
import { phraseTimingFor, phraseSpeakerFor } from '../domain/sentenceSegments.js';
import { proposeMetadataMap } from './presets.js';
import { parseFlextext } from '../import/flex/flextextParser.js';
import {
  makeFixtureDoc,
  makeSentence,
  makeAlignmentToken,
  FLEXTEXT_OPTIONS,
} from './testFixtures.js';

const parse = (xml) => {
  const dom = new DOMParser().parseFromString(xml, 'text/xml');
  expect(dom.querySelector('parsererror')).toBeNull();
  return dom;
};

describe('buildFlextextDocument', () => {
  it('produces well-formed XML with the FLEx hierarchy', () => {
    const xml = buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS);
    const dom = parse(xml);
    const doc = dom.querySelector('document');
    expect(doc.getAttribute('version')).toBe('2');
    expect(dom.querySelectorAll('interlinear-text').length).toBe(1);
    expect(dom.querySelectorAll('paragraph').length).toBe(1);
    expect(dom.querySelectorAll('phrase').length).toBe(1);
    expect(dom.querySelectorAll('word').length).toBe(3); // 2 tokens + 1 punct
    expect(dom.querySelectorAll('morph').length).toBe(2);
  });

  it('escapes XML specials in the title', () => {
    const xml = buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS);
    expect(xml).toContain('Test &amp; Doc');
    const title = parse(xml).querySelector('interlinear-text > item[type="title"]');
    expect(title.textContent).toBe('Test & Doc');
    // The fixture's baseline is `spa`, which goes out as FLEx's `es`.
    expect(title.getAttribute('lang')).toBe('es');
  });

  it('emits document metadata as source/comment items', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('item[type="source"]').textContent).toBe('Field notes');
    expect(dom.querySelector('item[type="comment"]').textContent).toBe('Genre: narrative');
  });

  // The Info tab fields FLEx reads back into their own places rather than into
  // the comment they all used to land in.
  it('emits the metadata FLEx has a field for as that field', () => {
    const doc = makeFixtureDoc();
    doc.document.metadata = {
      'Title (en)': 'Running Dogs',
      Abbreviation: 'RD01',
      'Abbreviation (nl)': 'RD-nl',
      Source: 'Field notes',
      Description: 'A story about dogs',
      Researchers: 'Ana Ruiz',
      Sources: 'Bo Vega',
    };
    // The mapping the field names propose when the preset is made.
    const options = {
      ...FLEXTEXT_OPTIONS,
      metadataMap: proposeMetadataMap(Object.keys(doc.document.metadata)),
    };
    const dom = parse(buildFlextextDocument([doc], options));
    const items = [...dom.querySelectorAll('interlinear-text > item')].map((i) => [
      i.getAttribute('type'),
      i.getAttribute('lang'),
      i.textContent,
    ]);
    expect(items).toEqual([
      ['title', 'es', 'Test & Doc'],
      ['title', 'en', 'Running Dogs'],
      // No writing system in the name: the one glosses and translations use,
      // which is what a FLEx import means by an unsuffixed field name.
      ['title-abbreviation', 'en', 'RD01'],
      ['title-abbreviation', 'nl', 'RD-nl'],
      ['source', 'en', 'Field notes'],
      // FLEx calls a text's Description its comment, and everything a
      // .flextext cannot place joins it rather than replacing it. "Sources" is
      // the notebook record's people, and must not be read as the text's own
      // Source.
      ['comment', 'en', 'A story about dogs | Researchers: Ana Ruiz | Sources: Bo Vega'],
    ]);
  });

  it('maps a metadata field by the preset, never by its name', () => {
    const doc = makeFixtureDoc();
    doc.document.metadata = { Title: 'Not a title here', Origin: 'Notebook 3', Fonte: 'X' };
    const options = {
      ...FLEXTEXT_OPTIONS,
      metadataMap: { Origin: { type: 'source', lang: 'nl' }, Fonte: { type: 'title' } },
    };
    const dom = parse(buildFlextextDocument([doc], options));
    const items = [...dom.querySelectorAll('interlinear-text > item')].map((i) => [
      i.getAttribute('type'),
      i.getAttribute('lang'),
      i.textContent,
    ]);
    expect(items).toEqual([
      ['title', 'es', 'Test & Doc'],
      ['source', 'nl', 'Notebook 3'],
      ['title', 'es', 'X'],
      ['comment', 'en', 'Title: Not a title here'],
    ]);
  });

  it('proposes the mapping from the field names once, for a new preset', () => {
    expect(
      proposeMetadataMap(['Title (en)', 'Abbreviation', 'Source', 'Description', 'Sources']),
    ).toEqual({
      'Title (en)': { type: 'title', lang: 'en' },
      Abbreviation: { type: 'title-abbreviation' },
      Source: { type: 'source' },
      Description: { type: 'comment' },
    });
  });

  it('keeps one comment per writing system', () => {
    const doc = makeFixtureDoc();
    doc.document.metadata = {
      Description: 'In English',
      'Description (nl)': 'In het Nederlands',
      Genre: 'narrative',
    };
    const options = {
      ...FLEXTEXT_OPTIONS,
      metadataMap: proposeMetadataMap(Object.keys(doc.document.metadata)),
    };
    const dom = parse(buildFlextextDocument([doc], options));
    const comments = [...dom.querySelectorAll('interlinear-text > item[type="comment"]')];
    expect(comments.map((c) => [c.getAttribute('lang'), c.textContent])).toEqual([
      ['en', 'In English | Genre: narrative'],
      ['nl', 'In het Nederlands'],
    ]);
  });

  it('emits segnum, mapped phrase items, and omits empty values', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    const phrase = dom.querySelector('phrase');
    expect(phrase.querySelector('item[type="segnum"]').textContent).toBe('1');
    expect(phrase.querySelector(':scope > item[type="gls"][lang="en"]').textContent).toBe(
      'The dogs run.',
    );
    // Note maps to "note" but its value is empty → omitted.
    expect(phrase.querySelector(':scope > item[type="note"]')).toBeNull();
  });

  it('emits word txt items per writing system plus mapped word fields', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    const word = dom.querySelector('word');
    const txts = [...word.querySelectorAll(':scope > item[type="txt"]')];
    expect(txts.map((t) => [t.getAttribute('lang'), t.textContent])).toEqual([
      ['es', 'perros'],
      ['spa-x-translit', 'perros-translit'],
    ]);
    expect(word.querySelector(':scope > item[type="pos"]').textContent).toBe('NOUN');
    // Second word's Translit value is '' → no second txt item.
    const word2 = dom.querySelectorAll('word')[1];
    expect(word2.querySelectorAll(':scope > item[type="txt"]').length).toBe(1);
  });

  it('emits morph type attribute, affix-marked txt, cf, and gloss', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    const morphs = [...dom.querySelectorAll('morph')];
    expect(morphs[0].getAttribute('type')).toBe('stem');
    expect(morphs[1].getAttribute('type')).toBe('enclitic');
    expect(morphs[0].querySelector('item[type="txt"]').textContent).toBe('perro'); // stem: bare
    expect(morphs[1].querySelector('item[type="txt"]').textContent).toBe('=s'); // enclitic
    expect(morphs[0].querySelector('item[type="cf"]').textContent).toBe('perro');
    expect(morphs[1].querySelector('item[type="cf"]')).toBeNull(); // unlinked
    expect(morphs[1].querySelector('item[type="gls"]').textContent).toBe('PL');
  });

  // A typed "=" (metadata.equalsBefore) is written once (REV-CLITIC CL-10): in
  // front of the morph after it, unless the morph before already ends in "=",
  // and the same in txt and cf so FLEx matches the allomorph.
  const chain = (morphemes) => {
    const doc = makeFixtureDoc();
    const w = doc.sortedSentences[0].pieces[0];
    w.content = morphemes.map((m) => m.metadata.form).join('');
    w.morphemes = morphemes.map((m) => ({ annotations: {}, vocabItem: null, ...m }));
    const dom = parse(buildFlextextDocument([doc], { ...FLEXTEXT_OPTIONS, citationForms: true }));
    return [...dom.querySelectorAll('word')][0].querySelectorAll('morph');
  };
  const items = (morphs, type) =>
    [...morphs].map((m) => m.querySelector(`item[type="${type}"]`)?.textContent ?? null);

  it('writes a proclitic\'s "=" once, on the proclitic, with txt and cf agreeing', () => {
    const morphs = chain([
      {
        id: 'a',
        metadata: { form: 'ni', morphType: 'proclitic', morphTypeFromEquals: 'proclitic' },
        morphType: 'proclitic',
      },
      {
        id: 'b',
        metadata: { form: 'house', equalsBefore: true },
        morphType: 'stem',
        vocabItem: { id: 'v1', form: 'house', metadata: { morphType: 'stem' } },
      },
      { id: 'c', metadata: { form: 'PL' }, morphType: null },
    ]);
    expect(items(morphs, 'txt')).toEqual(['ni=', 'house', 'PL']);
    expect(items(morphs, 'cf')).toEqual([null, 'house', null]);
  });

  it('writes an interior "=" in front of the morph after it, in txt and cf alike', () => {
    const morphs = chain([
      { id: 'a', metadata: { form: 'm' }, morphType: null },
      { id: 'b', metadata: { form: 'i' }, morphType: null },
      {
        id: 'c',
        metadata: { form: 'r', equalsBefore: true },
        morphType: null,
        vocabItem: { id: 'v1', form: 'r', metadata: {} },
      },
      { id: 'd', metadata: { form: 'a' }, morphType: null },
    ]);
    expect(items(morphs, 'txt')).toEqual(['m', 'i', '=r', 'a']);
    expect(items(morphs, 'cf')).toEqual([null, null, '=r', null]);
  });

  // FLEx looks up <item type="cf"> as the entry's DECORATED LEXEME form, not
  // the citation form the name suggests (BIRDInterlinearImporter.cs says so in
  // as many words). Getting this wrong silently unlinks every morpheme whose
  // entry cites differently from its lexeme, which is 59% of Sena.
  const linkMorpheme = (doc, metadata, form = 'citation-form') => {
    for (const list of [doc.sortedSentences[0].tokens[0], doc.sortedSentences[0].pieces[0]]) {
      list.morphemes[0].vocabItem = { id: 'v1', form, metadata };
    }
    return doc;
  };

  it('sends the decorated lexeme form as cf', () => {
    const doc = linkMorpheme(makeFixtureDoc(), {
      lexemeForm: 'perr',
      morphType: 'suffix',
    });
    const morph = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS)).querySelector('morph');
    expect(morph.querySelector('item[type="cf"]').textContent).toBe('-perr');
  });

  // hn numbers the entries that go out with the same cf (flextextHnCrossClass
  // has the morph types): an entry made in Plaid beside imported ones gets its
  // number too, and a stored number on an entry spelled like no other is no
  // homograph.
  it('sends the homograph number the app shows', () => {
    const hnOf = (items, linked) => {
      const doc = makeFixtureDoc();
      doc.vocabularies = { v1: { id: 'v1', items } };
      for (const list of [doc.sortedSentences[0].tokens[0], doc.sortedSentences[0].pieces[0]]) {
        list.morphemes[0].vocabItem = { ...items.find((i) => i.id === linked), vocabId: 'v1' };
      }
      const morph = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS)).querySelector('morph');
      return morph.querySelector('item[type="hn"]')?.textContent ?? null;
    };
    const imported = { id: 'h1', form: 'perro', metadata: { homograph: 1 } };
    const made = { id: 'h2', form: 'perro', metadata: {} };
    expect(hnOf([imported, made], 'h2')).toBe('2');
    expect(hnOf([imported, made], 'h1')).toBe('1');
    expect(hnOf([{ id: 'h3', form: 'gato', metadata: { homograph: 2 } }], 'h3')).toBeNull();
  });

  it('falls back to the item form when the entry cites what it lexemes', () => {
    const doc = linkMorpheme(makeFixtureDoc(), { morphType: 'enclitic' }, 'perro');
    const morph = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS)).querySelector('morph');
    expect(morph.querySelector('item[type="cf"]').textContent).toBe('=perro');
    expect(morph.querySelector('item[type="hn"]')).toBeNull();
  });

  // A token linked to a SENSE: the lexeme form and the homograph number are
  // the headword's, the morph type the sense's own or, failing that, the
  // headword's. A hand-made sense carries none of these.
  it('reads cf and hn off the headword when the linked item is a sense', () => {
    const doc = makeFixtureDoc();
    doc.vocabularies = {
      v1: {
        id: 'v1',
        items: [
          {
            id: 'h0',
            form: 'perro',
            metadata: { lexemeForm: 'perr', morphType: 'suffix', homograph: 1 },
          },
          {
            id: 'h1',
            form: 'perro',
            metadata: { lexemeForm: 'perr', morphType: 'suffix', homograph: 2 },
          },
          { id: 's1', form: 'perro', metadata: { parent: 'h1', senseOrder: 1, gloss: 'dog' } },
        ],
      },
    };
    for (const list of [doc.sortedSentences[0].tokens[0], doc.sortedSentences[0].pieces[0]]) {
      list.morphemes[0].vocabItem = {
        id: 's1',
        vocabId: 'v1',
        form: 'perro',
        metadata: { parent: 'h1' },
      };
    }
    const morph = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS)).querySelector('morph');
    expect(morph.querySelector('item[type="cf"]').textContent).toBe('-perr');
    expect(morph.querySelector('item[type="hn"]').textContent).toBe('2');
  });

  it('omits cf entirely when citation forms are switched off', () => {
    const doc = linkMorpheme(makeFixtureDoc(), { lexemeForm: 'perr' });
    const xml = buildFlextextDocument([doc], { ...FLEXTEXT_OPTIONS, citationForms: false });
    expect(parse(xml).querySelector('item[type="cf"]')).toBeNull();
  });

  it('omits the morph type attribute for unknown morph types', () => {
    const doc = makeFixtureDoc();
    // A type the derived view does not know reads as none there.
    for (const m of [
      doc.sortedSentences[0].tokens[0].morphemes[0],
      doc.sortedSentences[0].pieces[0].morphemes[0],
    ]) {
      m.metadata.morphType = 'martian';
      m.morphType = null;
    }
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('morph').hasAttribute('type')).toBe(false);
  });

  it('renders punctuation gaps as punct words and skips whitespace gaps', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    const puncts = [...dom.querySelectorAll('item[type="punct"]')];
    expect(puncts.length).toBe(1);
    expect(puncts[0].textContent).toBe('.');
  });

  // One sentence over `body`, with a word at each [begin, content] and the
  // text between them as gaps, as derive.js computes them.
  const gapDoc = (body, words) => {
    const tokens = words.map(([begin, content], i) => ({
      id: `w${i}`,
      begin,
      end: begin + content.length,
      content,
      metadata: {},
      orthographies: {},
      annotations: {},
      vocabItem: null,
      morphemes: [],
    }));
    const pieces = [];
    let last = 0;
    for (const t of tokens) {
      if (t.begin > last) pieces.push({ type: 'gap', content: body.slice(last, t.begin) });
      pieces.push({ type: 'token', ...t });
      last = t.end;
    }
    if (last < body.length) pieces.push({ type: 'gap', content: body.slice(last) });
    return {
      document: { id: 'd1', name: 'Gaps', mediaUrl: null, metadata: {} },
      body,
      sortedSentences: [makeSentence({ begin: 0, end: body.length, tokens, pieces })],
      alignmentTokens: [],
    };
  };
  const itemsOf = (xml) =>
    [...parse(xml).querySelectorAll('word > item')].map(
      (i) => `${i.getAttribute('type')}:${i.textContent}`,
    );
  const readBack = (xml) => parseFlextext(xml, 'gaps.flextext').texts[0].paragraphs[0].content;

  it('writes a spaced run of letters no word covers as a word, its punctuation outside it', () => {
    // "talu" and "(kei)." are text the import left outside every word.
    const xml = buildFlextextDocument(
      [
        gapDoc('miro talu (kei). seka . ,', [
          [0, 'miro'],
          [17, 'seka'],
        ]),
      ],
      FLEXTEXT_OPTIONS,
    );
    expect(itemsOf(xml)).toEqual([
      'txt:miro',
      'txt:talu',
      'punct:(',
      'txt:kei',
      'punct:).',
      'txt:seka',
      'punct:. ,',
    ]);
    // The words come back as they were. Punctuation is spaced by FLEx's rule.
    expect(readBack(xml)).toBe('miro talu (kei). seka. ,');
  });

  it('leaves a run that touches a word as punctuation, joined back where it was', () => {
    // "lo" and "pa" are words of "lotupa", and "tu" between them is not one.
    const xml = buildFlextextDocument(
      [
        gapDoc('ko lotupa seri.', [
          [0, 'ko'],
          [3, 'lo'],
          [7, 'pa'],
          [10, 'seri'],
        ]),
      ],
      FLEXTEXT_OPTIONS,
    );
    expect(itemsOf(xml)).toEqual(['txt:ko', 'txt:lo', 'punct:tu', 'txt:pa', 'txt:seri', 'punct:.']);
    expect(readBack(xml)).toBe('ko lotupa seri.');
  });

  it('writes a sentence with no words as one punctuation item, as it was', () => {
    const xml = buildFlextextDocument([gapDoc('miro talu seka.', [])], FLEXTEXT_OPTIONS);
    expect(itemsOf(xml)).toEqual(['punct:miro talu seka.']);
    expect(readBack(xml)).toBe('miro talu seka.');
  });

  it('makes no word of a run of format characters', () => {
    const xml = buildFlextextDocument(
      [
        gapDoc('miro \u200F seka', [
          [0, 'miro'],
          [7, 'seka'],
        ]),
      ],
      FLEXTEXT_OPTIONS,
    );
    expect(itemsOf(xml)).toEqual(['txt:miro', 'punct:\u200F', 'txt:seka']);
  });

  it('lists languages with vernacular flags, deduped', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    const langs = [...dom.querySelectorAll('language')];
    expect(langs.map((l) => [l.getAttribute('lang'), l.getAttribute('vernacular')])).toEqual([
      ['es', 'true'],
      ['spa-x-translit', 'true'],
      ['en', null],
    ]);
  });

  // The ids a FLEx import brought in go back out as FLEx had them, or FLEx
  // makes a new writing system for each on re-import.
  it('writes the writing-system ids of a FLEx project as they were', () => {
    const opts = {
      ...FLEXTEXT_OPTIONS,
      langs: {
        ...FLEXTEXT_OPTIONS.langs,
        baseline: 'qaa-x-Kal',
        analysis: 'cmn',
        orthographies: { Translit: 'qaa-Latn-x-Kal' },
      },
    };
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], opts));
    const langs = [...dom.querySelectorAll('language')].map((l) => l.getAttribute('lang'));
    expect(langs).toEqual(['qaa-x-Kal', 'qaa-Latn-x-Kal', 'cmn']);
    const used = new Set([...dom.querySelectorAll('item')].map((i) => i.getAttribute('lang')));
    expect([...used].every((tag) => langs.includes(tag))).toBe(true);
  });

  it('splits paragraphs on baseline newlines', () => {
    const t = (begin, end, content) => ({
      content,
      begin,
      end,
      annotations: {},
      morphemes: [],
      orthographies: {},
    });
    const doc = {
      document: { name: 'P' },
      body: 'one\ntwo',
      sortedSentences: [
        makeSentence({ begin: 0, end: 3, tokens: [t(0, 3, 'one')] }),
        makeSentence({ begin: 4, end: 7, tokens: [t(4, 7, 'two')] }),
      ],
    };
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    expect(dom.querySelectorAll('paragraph').length).toBe(2);
    const segnums = [...dom.querySelectorAll('item[type="segnum"]')].map((s) => s.textContent);
    expect(segnums).toEqual(['1', '2']);
  });

  // What both importers actually produce: the sentence layer is PARTITIONING,
  // so sentences tile the body and the newline closing a paragraph sits at the
  // END of the last sentence in it, never in a gap between two. Read wrongly,
  // every export was one paragraph holding every phrase, and FLEx wrote its own
  // segment-break character into the baseline to keep them apart.
  it('splits paragraphs when the newline closes a sentence, not a gap', () => {
    const t = (begin, end, content) => ({
      content,
      begin,
      end,
      annotations: {},
      morphemes: [],
      orthographies: {},
    });
    const tiled = (body, cuts) => ({
      document: { name: 'P' },
      body,
      sortedSentences: cuts.map(([b, e, wb, we, w]) =>
        makeSentence({ begin: b, end: e, tokens: [t(wb, we, w)] }),
      ),
    });
    const dom = parse(
      buildFlextextDocument(
        [
          tiled('one\ntwo', [
            [0, 4, 0, 3, 'one'],
            [4, 7, 4, 7, 'two'],
          ]),
        ],
        FLEXTEXT_OPTIONS,
      ),
    );
    expect(dom.querySelectorAll('paragraph').length).toBe(2);
    expect(
      [...dom.querySelectorAll('paragraph')].map((p) => p.querySelectorAll('phrase').length),
    ).toEqual([1, 1]);

    // A newline INSIDE a sentence is a paragraph FLEx never segmented, and
    // does not open a new one.
    const inside = parse(
      buildFlextextDocument(
        [
          tiled('one\ntwo three', [
            [0, 8, 0, 3, 'one'],
            [8, 13, 8, 13, 'three'],
          ]),
        ],
        FLEXTEXT_OPTIONS,
      ),
    );
    expect(inside.querySelectorAll('paragraph').length).toBe(1);
  });

  // FLEx numbers lines by paragraph and keeps a paragraph for a blank line.
  // The first real user's Syntax questionnaire has five, and came back with
  // every line after the first of them numbered one lower than her own copy.
  it('keeps a blank line as an empty paragraph, so line numbers survive the round trip', () => {
    const t = (begin, end, content) => ({
      content,
      begin,
      end,
      annotations: {},
      morphemes: [],
      orthographies: {},
    });
    const tiled = (body, cuts) => ({
      document: { name: 'P' },
      body,
      sortedSentences: cuts.map(([b, e, wb, we, w]) =>
        makeSentence({ begin: b, end: e, tokens: [t(wb, we, w)] }),
      ),
    });
    // "one", a blank line, "two": the paragraph's closing newline and the
    // blank line's both belong to the first sentence (the layer partitions).
    const dom = parse(
      buildFlextextDocument(
        [
          tiled('one\n\ntwo', [
            [0, 5, 0, 3, 'one'],
            [5, 8, 5, 8, 'two'],
          ]),
        ],
        FLEXTEXT_OPTIONS,
      ),
    );
    const paragraphs = [...dom.querySelectorAll('paragraph')];
    expect(paragraphs.map((p) => p.querySelectorAll('phrase').length)).toEqual([1, 0, 1]);
    // The schema wants <phrases> even when there is nothing in it.
    expect(paragraphs[1].querySelector('phrases')).not.toBeNull();
    // Numbering is per phrase and unaffected.
    expect([...dom.querySelectorAll('item[type="segnum"]')].map((s) => s.textContent)).toEqual([
      '1',
      '2',
    ]);

    // Blank lines before the text count too.
    const leading = parse(
      buildFlextextDocument([tiled('\none', [[1, 4, 1, 4, 'one']])], FLEXTEXT_OPTIONS),
    );
    expect(
      [...leading.querySelectorAll('paragraph')].map((p) => p.querySelectorAll('phrase').length),
    ).toEqual([0, 1]);
  });

  it('wraps multiple documents as sibling interlinear-texts', () => {
    const dom = parse(
      buildFlextextDocument([makeFixtureDoc(), makeFixtureDoc()], FLEXTEXT_OPTIONS),
    );
    expect(dom.querySelectorAll('document > interlinear-text').length).toBe(2);
  });

  it('degrades on minimal options and bare sentences (no pieces)', () => {
    const doc = {
      document: {},
      body: '',
      sortedSentences: [
        makeSentence({
          begin: 0,
          end: 1,
          pieces: undefined,
          tokens: [{ content: 'x', annotations: {}, morphemes: [] }],
        }),
      ],
    };
    doc.sortedSentences[0].pieces = undefined;
    const dom = parse(buildFlextextDocument([doc], {}));
    expect(dom.querySelector('word > item[type="txt"]').getAttribute('lang')).toBe('und');
  });
});

// The FLEx importer names the field for the primary analysis writing system
// bare and suffixes the others ("Translation", "Translation (nl)"), and
// RECORDS each field's writing system on the field. The export reads the
// record and never the name: a rename cannot change the language a field
// goes out under. See resolveFieldLang.
describe('flextext field writing systems', () => {
  // One sentence, one word, three translations and two glosses: the shape the
  // FLEx importer produces for a project glossed in three languages.
  const multilingualDoc = () => ({
    document: { id: 'd1', name: 'Multi', metadata: {} },
    body: 'baba',
    sortedSentences: [
      makeSentence({
        begin: 0,
        end: 4,
        annotations: {
          Translation: { value: 'bapak' },
          'Translation (en)': { value: 'father' },
          'Translation (nl)': { value: 'vader' },
        },
        tokens: [
          {
            id: 'w1',
            begin: 0,
            end: 4,
            content: 'baba',
            metadata: {},
            orthographies: {},
            annotations: { Gloss: { value: 'bapak' }, 'Gloss (en)': { value: 'father' } },
            vocabItem: null,
            morphemes: [],
          },
        ],
      }),
    ],
    alignmentTokens: [],
    vocabularies: {},
  });

  const options = (extra = {}) => ({
    langs: { baseline: 'oni', analysis: 'pmy', orthographies: {}, fieldOverrides: {}, ...extra },
    // What the fields record, as discoverExportLayers reads it off the project.
    fieldLangs: {
      'Sentence:Translation (en)': 'en',
      'Sentence:Translation (nl)': 'nl',
      'Word:Gloss (en)': 'en',
    },
    fieldMap: {
      sentence: { Translation: 'gls', 'Translation (en)': 'gls', 'Translation (nl)': 'gls' },
      word: { Gloss: 'gls', 'Gloss (en)': 'gls' },
      morpheme: {},
    },
    citationForms: false,
  });

  const langOf = (dom, sel, text) =>
    [...dom.querySelectorAll(sel)].find((el) => el.textContent === text)?.getAttribute('lang');

  it('takes each field lang from its record, falling back to the analysis tag', () => {
    const dom = parse(buildFlextextDocument([multilingualDoc()], options()));
    expect(langOf(dom, 'phrase > item[type="gls"]', 'bapak')).toBe('pmy');
    expect(langOf(dom, 'phrase > item[type="gls"]', 'father')).toBe('en');
    expect(langOf(dom, 'phrase > item[type="gls"]', 'vader')).toBe('nl');
    expect(langOf(dom, 'word > item[type="gls"]', 'bapak')).toBe('pmy');
    expect(langOf(dom, 'word > item[type="gls"]', 'father')).toBe('en');
  });

  it('declares every writing system the fields resolve to', () => {
    const dom = parse(buildFlextextDocument([multilingualDoc()], options()));
    const langs = [...dom.querySelectorAll('languages > language')].map((l) => [
      l.getAttribute('lang'),
      l.getAttribute('vernacular'),
    ]);
    expect(langs).toEqual([
      ['oni', 'true'],
      ['pmy', null],
      ['en', null],
      ['nl', null],
    ]);
  });

  it('lets an override beat the record, and never reads a language out of a name', () => {
    const doc = multilingualDoc();
    doc.sortedSentences[0].annotations['Translation (free)'] = { value: 'loose' };
    doc.sortedSentences[0].annotations['Translation (de)'] = { value: 'Vater' };
    const opts = options({ fieldOverrides: { 'Translation (nl)': 'nld' } });
    opts.fieldMap.sentence['Translation (free)'] = 'lit';
    opts.fieldMap.sentence['Translation (de)'] = 'lit';
    const dom = parse(buildFlextextDocument([doc], opts));
    // The override is ISO 639-3 `nld`, which goes out as `nl`.
    expect(langOf(dom, 'phrase > item[type="gls"]', 'vader')).toBe('nl');
    expect(langOf(dom, 'phrase > item[type="lit"]', 'loose')).toBe('pmy');
    // "(de)" looks like a tag, and a field that records nothing still goes
    // out under the analysis tag: the name is not the record.
    expect(langOf(dom, 'phrase > item[type="lit"]', 'Vater')).toBe('pmy');
  });

  it('does not declare a language for a field that is not exported', () => {
    const opts = options();
    delete opts.fieldMap.sentence['Translation (nl)'];
    const dom = parse(buildFlextextDocument([multilingualDoc()], opts));
    const langs = [...dom.querySelectorAll('languages > language')].map((l) =>
      l.getAttribute('lang'),
    );
    expect(langs).not.toContain('nl');
  });
});

describe('phraseTimingFor', () => {
  const sentence = { begin: 0, end: 14 };

  it('uses a unique exact-extent token, rounding seconds to ms', () => {
    const timing = phraseTimingFor(sentence, [makeAlignmentToken('a', 0, 14, 1.2345, 3.5)]);
    expect(timing).toEqual({ beginMs: 1235, endMs: 3500 });
  });

  it('falls back to a unique containing token', () => {
    const timing = phraseTimingFor(sentence, [makeAlignmentToken('a', 0, 30, 0, 9.9)]);
    expect(timing).toEqual({ beginMs: 0, endMs: 9900 });
  });

  it('prefers an exact match over a containing one', () => {
    const timing = phraseTimingFor(sentence, [
      makeAlignmentToken('big', 0, 30, 0, 60),
      makeAlignmentToken('exact', 0, 14, 1, 2),
    ]);
    expect(timing).toEqual({ beginMs: 1000, endMs: 2000 });
  });

  it('skips on ambiguity and on partial overlap', () => {
    expect(
      phraseTimingFor(sentence, [
        makeAlignmentToken('a', 0, 30, 0, 5),
        makeAlignmentToken('b', 0, 20, 0, 5),
      ]),
    ).toBeNull();
    expect(phraseTimingFor(sentence, [makeAlignmentToken('a', 5, 14, 0, 5)])).toBeNull();
    expect(phraseTimingFor(sentence, [])).toBeNull();
  });
});

describe('a sentence ending on its separator', () => {
  // A transcript row's segment covers its text, and the sentence Split at
  // segments makes holds the space or line break after it too: the phrase
  // still takes the row's time and speaker. The whitespace at a sentence's
  // edges is read from its pieces.
  const sentence = {
    begin: 0,
    end: 4,
    pieces: [
      { type: 'token', begin: 0, end: 3 },
      { type: 'gap', begin: 3, end: 4, content: ' ' },
    ],
  };
  const row = { id: 'a', begin: 0, end: 3, metadata: { timeBegin: 1, timeEnd: 2, speaker: 'Ana' } };

  it('takes the row over its text', () => {
    expect(phraseTimingFor(sentence, [row])).toEqual({ beginMs: 1000, endMs: 2000 });
    expect(phraseSpeakerFor(sentence, [row])).toBe('Ana');
  });

  it('never a row over part of its text', () => {
    expect(phraseTimingFor(sentence, [{ ...row, end: 2 }])).toBeNull();
  });
});

describe('a sentence with no words', () => {
  // One piece, the sentence's text with the whitespace after it: the row over
  // the letters times it, as ELAN does (REV7-TEXT, seen).
  const row = { id: 'a', begin: 0, end: 9, metadata: { timeBegin: 0, timeEnd: 1.5 } };
  const noWords = (content) => ({
    begin: 0,
    end: [...content].length,
    pieces: [{ type: 'gap', begin: 0, end: [...content].length, content }],
  });

  it('takes the row over its letters when it ends in whitespace', () => {
    expect(phraseTimingFor(noWords('ฉันไปตลาด\n'), [row])).toEqual({ beginMs: 0, endMs: 1500 });
    expect(phraseTimingFor(noWords('ฉันไปตลาด \n'), [row])).toEqual({ beginMs: 0, endMs: 1500 });
  });

  it('reads a next-line character as whitespace, as core does', () => {
    expect(phraseTimingFor(noWords('ฉันไปตลาด\u0085'), [row])).toEqual({ beginMs: 0, endMs: 1500 });
  });

  it('reads a sentence of only whitespace whole', () => {
    expect(phraseTimingFor(noWords('  '), [{ ...row, end: 2 }])).toEqual({
      beginMs: 0,
      endMs: 1500,
    });
  });
});

describe('phraseSpeakerFor', () => {
  const sentence = { begin: 0, end: 14 };
  const tok = (begin, end, speaker) => ({
    id: `${begin}-${end}`,
    begin,
    end,
    metadata: { speaker },
  });

  it('returns the speaker of a unique exact-or-containing alignment', () => {
    expect(phraseSpeakerFor(sentence, [tok(0, 14, 'Ana')])).toBe('Ana');
    expect(phraseSpeakerFor(sentence, [tok(0, 30, 'Ben')])).toBe('Ben'); // containing
  });

  it('trims, and treats blank/absent speakers as none', () => {
    expect(phraseSpeakerFor(sentence, [tok(0, 14, '  Ana  ')])).toBe('Ana');
    expect(phraseSpeakerFor(sentence, [tok(0, 14, '   ')])).toBeNull();
    expect(phraseSpeakerFor(sentence, [{ id: 'a', begin: 0, end: 14, metadata: {} }])).toBeNull();
  });

  it('returns null on ambiguity or partial overlap (never guesses)', () => {
    // Two containing tokens, no exact match → ambiguous.
    expect(phraseSpeakerFor(sentence, [tok(0, 20, 'Ana'), tok(0, 30, 'Ben')])).toBeNull();
    expect(phraseSpeakerFor(sentence, [tok(5, 14, 'Ana')])).toBeNull(); // partial
    expect(phraseSpeakerFor(sentence, [])).toBeNull();
  });
});

describe('flextext speaker (diarization)', () => {
  const withSpeaker = (speaker, metaExtra = {}) =>
    makeFixtureDoc({
      alignmentTokens: [{ id: 'a1', begin: 0, end: 14, metadata: { speaker, ...metaExtra } }],
    });

  it('emits a phrase speaker attribute from the covering alignment', () => {
    const dom = parse(
      buildFlextextDocument(
        [withSpeaker('Speaker 1', { timeBegin: 1, timeEnd: 3 })],
        FLEXTEXT_OPTIONS,
      ),
    );
    expect(dom.querySelector('phrase').getAttribute('speaker')).toBe('Speaker 1');
  });

  it('omits the attribute when no covering alignment carries a speaker', () => {
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('phrase').hasAttribute('speaker')).toBe(false);
  });

  it('escapes XML specials in the speaker', () => {
    const xml = buildFlextextDocument([withSpeaker('A & B')], FLEXTEXT_OPTIONS);
    expect(xml).toContain('speaker="A &amp; B"');
  });

  it('resolves a speaker independently of timing (segment with no valid times)', () => {
    const phrase = parse(
      buildFlextextDocument([withSpeaker('Ana')], FLEXTEXT_OPTIONS),
    ).querySelector('phrase');
    expect(phrase.getAttribute('speaker')).toBe('Ana');
    expect(phrase.hasAttribute('begin-time-offset')).toBe(false);
  });
});

describe('flextext time alignment', () => {
  const timed = (opts = {}) =>
    makeFixtureDoc({
      alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)],
      mediaUrl: '/media/d1/recording.wav',
      ...opts,
    });

  it('emits phrase offsets in ms, media-file, and the media-files element', () => {
    const dom = parse(buildFlextextDocument([timed()], FLEXTEXT_OPTIONS));
    const phrase = dom.querySelector('phrase');
    expect(phrase.getAttribute('begin-time-offset')).toBe('1250');
    expect(phrase.getAttribute('end-time-offset')).toBe('3500');
    expect(phrase.getAttribute('media-file')).toBe('d1');
    const media = dom.querySelector('interlinear-text > media-files > media');
    expect(media.getAttribute('guid')).toBe('d1');
    expect(media.getAttribute('location')).toBe('recording.wav');
  });

  it('strips query strings from the media location and escapes specials', () => {
    const doc = timed({ mediaUrl: '/media/d1/a&b.wav?token=xyz' });
    const xml = buildFlextextDocument([doc], FLEXTEXT_OPTIONS);
    const dom = parse(xml);
    expect(dom.querySelector('media').getAttribute('location')).toBe('a&b.wav');
    expect(xml).toContain('location="a&amp;b.wav"');
  });

  it('falls back to the document name when the mediaUrl has no filename (server endpoint shape)', () => {
    const doc = timed({ mediaUrl: '/api/v1/documents/d1/media' });
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('media').getAttribute('location')).toBe('Test & Doc');
  });

  it('emits offsets without media-file when the document has no media', () => {
    const doc = makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1, 2)] });
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    const phrase = dom.querySelector('phrase');
    expect(phrase.getAttribute('begin-time-offset')).toBe('1000');
    expect(phrase.hasAttribute('media-file')).toBe(false);
    expect(dom.querySelector('media-files')).toBeNull();
  });

  it('ignores alignment tokens with invalid times', () => {
    const doc = makeFixtureDoc({
      alignmentTokens: [{ id: 'a1', begin: 0, end: 14, metadata: { timeBegin: 1 } }],
      mediaUrl: '/media/d1/x.wav',
    });
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('phrase').hasAttribute('begin-time-offset')).toBe(false);
    expect(dom.querySelector('media-files')).toBeNull();
  });

  it('is byte-identical to the untimed output when no alignment exists', () => {
    expect(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS)).toBe(
      buildFlextextDocument([makeFixtureDoc({ alignmentTokens: undefined })], FLEXTEXT_OPTIONS),
    );
    const dom = parse(buildFlextextDocument([makeFixtureDoc()], FLEXTEXT_OPTIONS));
    expect(dom.querySelector('phrase').hasAttribute('begin-time-offset')).toBe(false);
  });
});

// Luke, 2026-09-17: unreviewed analyses go to FLEx as guesses.
describe('analysisStatus', () => {
  const MACHINE = { prov: 'inferred', provSource: 'svc' };
  const CONTRIBUTED = { prov: 'contributed', provSource: 'user:a' };
  const statusOf = (doc) => {
    const dom = parse(buildFlextextDocument([doc], FLEXTEXT_OPTIONS));
    const words = [...dom.querySelectorAll('word')].filter((w) =>
      w.querySelector(':scope > morphemes, :scope > item[type="pos"]'),
    );
    return words.map((w) => ({
      morphemes: w.querySelector(':scope > morphemes')?.getAttribute('analysisStatus') ?? null,
      pos: w.querySelector(':scope > item[type="pos"]')?.getAttribute('analysisStatus') ?? null,
    }));
  };

  it('writes no status for human or verified work', () => {
    const doc = makeFixtureDoc();
    doc.sortedSentences[0].tokens[0].annotations.POS.metadata = { ...MACHINE, provConfirmed: true };
    doc.sortedSentences[0].tokens[0].morphemes[0].metadata.prov = 'contributed';
    doc.sortedSentences[0].tokens[0].morphemes[0].metadata.provConfirmed = true;
    expect(statusOf(doc)).toEqual([
      { morphemes: null, pos: null },
      { morphemes: null, pos: null },
    ]);
  });

  it('marks machine work guessByStatisticalAnalysis and contributed work guess', () => {
    const doc = makeFixtureDoc();
    const [w1, w2] = doc.sortedSentences[0].tokens;
    w1.annotations.POS.metadata = CONTRIBUTED;
    w1.morphemes[1].annotations.Gloss.metadata = MACHINE;
    w2.annotations.POS.metadata = MACHINE;
    expect(statusOf(doc)).toEqual([
      { morphemes: 'guessByStatisticalAnalysis', pos: 'guess' },
      { morphemes: null, pos: 'guessByStatisticalAnalysis' },
    ]);
  });

  it('marks the morphemes by the morpheme itself and by its lexicon link', () => {
    const doc = makeFixtureDoc();
    const w1 = doc.sortedSentences[0].tokens[0];
    w1.morphemes[1].metadata = { ...w1.morphemes[1].metadata, ...CONTRIBUTED };
    expect(statusOf(doc)[0].morphemes).toBe('guess');
    w1.morphemes[0].vocabItem.prov = 'machine';
    expect(statusOf(doc)[0].morphemes).toBe('guessByStatisticalAnalysis');
  });
});

describe('the segments of a phrase (H-EXPORT-1)', () => {
  const phraseOf = (alignmentTokens) => {
    const doc = makeFixtureDoc({ mediaUrl: '/media/x.wav', alignmentTokens });
    return buildFlextextDocument([doc], FLEXTEXT_OPTIONS);
  };

  it('gives a sentence of two segments the span from the first to the last, and their speaker', () => {
    const xml = phraseOf([
      makeAlignmentToken('a', 0, 6, 1, 2.5, 'Ana'),
      makeAlignmentToken('b', 7, 14, 3, 4, 'Ana'),
    ]);
    expect(xml).toContain('begin-time-offset="1000"');
    expect(xml).toContain('end-time-offset="4000"');
    expect(xml).toContain('speaker="Ana"');
    expect(xml).toContain('<media-files>');
  });

  it('gives no speaker where the segments disagree', () => {
    const xml = phraseOf([
      makeAlignmentToken('a', 0, 6, 1, 2.5, 'Ana'),
      makeAlignmentToken('b', 7, 14, 3, 4, 'Bo'),
    ]);
    expect(xml).toContain('end-time-offset="4000"');
    expect(xml).not.toContain('speaker=');
  });

  it('still takes a segment wider than the sentence', () => {
    const xml = phraseOf([makeAlignmentToken('a', 0, 30, 1, 2, 'Ana')]);
    expect(xml).toContain('begin-time-offset="1000"');
    expect(xml).toContain('speaker="Ana"');
  });
});

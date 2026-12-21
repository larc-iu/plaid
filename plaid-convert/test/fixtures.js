// Made-up input files for the converter's tests and the parity run, one per
// import format, in an invented language ("Lake"). Every value is invented.
// Each builder returns `{name, bytes}` as `convert` takes files.

import { strToU8, zipSync } from 'fflate';

const file = (name, text) => ({ name, bytes: strToU8(text) });

// ---------------------------------------------------------------------------
// A recording: 1.5 s of a quiet tone, PCM WAV, 8 kHz mono 16-bit.

export function wav(name = 'lake.wav', seconds = 4) {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(800 * Math.sin(i / 9)), true);
  return { name, bytes: new Uint8Array(buf) };
}

// ---------------------------------------------------------------------------
// The utterances every time-aligned fixture holds.

// Decomposed (NFD) and astral letters, which every importer and core must
// carry: an acute written as its own mark, and a Gothic letter.
const ACUTE = String.fromCodePoint(0x301);
const GOTHIC = String.fromCodePoint(0x10330);

const UTTERANCES = [
  {
    id: 'a1',
    begin: 0,
    end: 1500,
    text: 'tamika nela',
    free: 'The fish swim.',
    words: [
      {
        form: 'tamika',
        morphs: [
          ['tami', 'fish'],
          ['-ka', 'PL'],
        ],
      },
      { form: 'nela', morphs: [['nela', 'swim']] },
    ],
  },
  {
    id: 'a2',
    begin: 1500,
    end: 2600,
    text: 'ilo tami',
    free: 'A big fish.',
    words: [
      { form: 'ilo', morphs: [['ilo', 'big']] },
      { form: 'tami', morphs: [['tami', 'fish']] },
    ],
  },
  {
    id: 'a3',
    begin: 2900,
    end: 3800,
    text: 'sawé nela',
    free: 'The bird flies.',
    words: [
      { form: 'sawé', morphs: [['sawé', 'bird']] },
      { form: 'nela', morphs: [['nela', 'fly']] },
    ],
  },
  {
    id: 'a4',
    begin: 3850,
    end: 3990,
    text: `pe${ACUTE}ta ${GOTHIC}ka`,
    free: 'One story.',
    words: [
      { form: `pe${ACUTE}ta`, morphs: [[`pe${ACUTE}ta`, 'story']] },
      {
        form: `${GOTHIC}ka`,
        morphs: [
          [GOTHIC, 'one'],
          ['-ka', 'PL'],
        ],
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// ELAN: the Toolbox shape, words under utterances, morphemes under words,
// glosses under morphemes, and a free translation per utterance.

// With `note`, a top tier of its own besides, a note on each utterance's
// times, so the file has another pattern of tiers than the plain one.
export function eaf(name = 'lake.eaf', { media = 'lake.wav', note = false } = {}) {
  const recordings = [media].flat().filter(Boolean);
  const slots = [];
  const slot = (ms) => {
    const id = `ts${slots.length + 1}`;
    slots.push(`<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${ms}"/>`);
    return id;
  };
  const tier = (id, type, parent, anns) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}" PARTICIPANT="A"${
      parent ? ` PARENT_REF="${parent}"` : ''
    }>${anns.join('')}</TIER>`;
  const aligned = (id, a, b, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${a}" TIME_SLOT_REF2="${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const ref = (id, parent, v, previous) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${parent}"${
      previous ? ` PREVIOUS_ANNOTATION="${previous}"` : ''
    }><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const utt = [];
  const wd = [];
  const mb = [];
  const ge = [];
  const ft = [];
  const nt = [];
  for (const u of UTTERANCES) {
    utt.push(aligned(u.id, slot(u.begin), slot(u.end), u.text));
    if (note) nt.push(aligned(`nt-${u.id}`, slot(u.begin), slot(u.end), `said by ${u.id}`));
    ft.push(ref(`ft-${u.id}`, u.id, u.free));
    let prevWord = null;
    u.words.forEach((w, wi) => {
      const wid = `${u.id}-w${wi}`;
      wd.push(ref(wid, u.id, w.form, prevWord));
      prevWord = wid;
      let prevMorph = null;
      w.morphs.forEach(([form, gloss], mi) => {
        const mid = `${wid}-m${mi}`;
        mb.push(ref(mid, wid, form, prevMorph));
        ge.push(ref(`ge-${mid}`, mid, gloss));
        prevMorph = mid;
      });
    });
  }
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="" DATE="2026-12-08T00:00:00+00:00" FORMAT="3.0" VERSION="3.0">
<HEADER MEDIA_FILE="" TIME_UNITS="milliseconds">${recordings
    .map(
      (m) =>
        `<MEDIA_DESCRIPTOR MEDIA_URL="file:///${m}" MIME_TYPE="audio/x-wav" RELATIVE_MEDIA_URL="./${m}"/>`,
    )
    .join('')}</HEADER>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
${tier('A', 'utterance', null, utt)}
${tier('wd@A', 'wd', 'A', wd)}
${tier('mb@A', 'mb', 'wd@A', mb)}
${tier('ge@A', 'ge', 'mb@A', ge)}
${tier('ft@A', 'ft', 'A', ft)}${note ? `\n${tier('nt@A', 'utterance', null, nt)}` : ''}
<LINGUISTIC_TYPE GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="utterance" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE CONSTRAINTS="Symbolic_Subdivision" GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="false"/>
<LINGUISTIC_TYPE CONSTRAINTS="Symbolic_Subdivision" GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="mb" TIME_ALIGNABLE="false"/>
<LINGUISTIC_TYPE CONSTRAINTS="Symbolic_Association" GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="ge" TIME_ALIGNABLE="false"/>
<LINGUISTIC_TYPE CONSTRAINTS="Symbolic_Association" GRAPHIC_REFERENCES="false" LINGUISTIC_TYPE_ID="ft" TIME_ALIGNABLE="false"/>
<CONSTRAINT DESCRIPTION="Time subdivision of parent annotation's time interval, no time gaps allowed within this interval" STEREOTYPE="Time_Subdivision"/>
<CONSTRAINT DESCRIPTION="Symbolic subdivision of a parent annotation. Annotations refering to the same parent are ordered" STEREOTYPE="Symbolic_Subdivision"/>
<CONSTRAINT DESCRIPTION="1-1 association with a parent annotation" STEREOTYPE="Symbolic_Association"/>
<CONSTRAINT DESCRIPTION="Time alignable annotations within the parent annotation's time interval, gaps are allowed" STEREOTYPE="Included_In"/>
</ANNOTATION_DOCUMENT>
`;
  return file(name, text);
}

// ---------------------------------------------------------------------------
// Praat TextGrid: the utterances and their translations, a silence between.

function textgrid(name = 'lake.TextGrid') {
  const intervals = [];
  let at = 0;
  for (const u of UTTERANCES) {
    if (u.begin > at) intervals.push([at, u.begin, '', '']);
    intervals.push([u.begin, u.end, u.text, u.free]);
    at = u.end;
  }
  intervals.push([at, 4000, '', '']);
  const s = (ms) => String(ms / 1000);
  const tierOf = (n, label, pick) =>
    [
      `    item [${n}]:`,
      '        class = "IntervalTier" ',
      `        name = "${label}" `,
      '        xmin = 0 ',
      '        xmax = 4 ',
      `        intervals: size = ${intervals.length} `,
      ...intervals.flatMap((iv, i) => [
        `        intervals [${i + 1}]:`,
        `            xmin = ${s(iv[0])} `,
        `            xmax = ${s(iv[1])} `,
        `            text = "${pick(iv)}" `,
      ]),
    ].join('\n');
  const text = [
    'File type = "ooTextFile"',
    'Object class = "TextGrid"',
    '',
    'xmin = 0 ',
    'xmax = 4 ',
    'tiers? <exists> ',
    'size = 2 ',
    'item []: ',
    tierOf(1, 'utterance', (iv) => iv[2]),
    tierOf(2, 'translation', (iv) => iv[3]),
    '',
  ].join('\n');
  return file(name, text);
}

// ---------------------------------------------------------------------------
// Subtitles.

const stamp = (ms, sep) => {
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
  const sec = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  return `${h}:${m}:${sec}${sep}${String(ms % 1000).padStart(3, '0')}`;
};

export const srt = (name = 'lake.srt') =>
  file(
    name,
    UTTERANCES.map(
      (u, i) => `${i + 1}\n${stamp(u.begin, ',')} --> ${stamp(u.end, ',')}\n${u.text}\n`,
    ).join('\n'),
  );

const vtt = (name = 'lake.vtt') =>
  file(
    name,
    `WEBVTT\n\n${UTTERANCES.map(
      (u) => `${stamp(u.begin, '.')} --> ${stamp(u.end, '.')}\n${u.text}\n`,
    ).join('\n')}`,
  );

// ---------------------------------------------------------------------------
// FLEx .flextext: one text, the utterances as phrases, with a word gloss and
// POS, morphemes with their gloss and type, a free translation, and a second
// analysis language (French) on the morpheme glosses.

function flextext(name = 'lake.flextext') {
  const item = (type, lang, v) => `<item type="${type}" lang="${lang}">${v}</item>`;
  const POS = { tamika: 'n', nela: 'v', ilo: 'adj', tami: 'n', sawé: 'n' };
  const FR = {
    fish: 'poisson',
    PL: 'PL',
    swim: 'nager',
    big: 'grand',
    bird: 'oiseau',
    fly: 'voler',
    story: 'histoire',
    one: 'un',
  };
  const phrases = UTTERANCES.map(
    (u, i) => `<phrase guid="00000000-0000-4000-8000-0000000001${i}0">
${item('segnum', 'en', i + 1)}
<words>
${u.words
  .map(
    (w, wi) => `<word guid="00000000-0000-4000-8000-0000000002${i}${wi}">
${item('txt', 'lak', w.form)}
<morphemes>
${w.morphs
  .map(
    ([form, gloss]) => `<morph type="${form.startsWith('-') ? 'suffix' : 'stem'}">
${item('txt', 'lak', form)}${item('cf', 'lak', form.replace(/^-/, ''))}${item('gls', 'en', gloss)}${item('gls', 'fr', FR[gloss])}${item('msa', 'en', form.startsWith('-') ? 'n:Any' : (POS[w.form] ?? 'n'))}
</morph>`,
  )
  .join('\n')}
</morphemes>
${item('gls', 'en', w.morphs.map(([, g]) => g).join('.'))}${item('pos', 'en', POS[w.form] ?? 'n')}
</word>`,
  )
  .join('\n')}
${u === UTTERANCES[0] ? `<word>${item('punct', 'lak', '.')}</word>` : ''}
</words>
${item('gls', 'en', u.free)}
</phrase>`,
  );
  const text = `<?xml version="1.0" encoding="utf-8"?>
<document version="2">
<interlinear-text guid="00000000-0000-4000-8000-000000000100">
${item('title', 'en', 'The lake')}
<paragraphs>
<paragraph><phrases>
${phrases.join('\n')}
</phrases></paragraph>
</paragraphs>
<languages>
<language lang="lak" font="Charis SIL" vernacular="true"/>
<language lang="en" font="Charis SIL"/>
<language lang="fr" font="Charis SIL"/>
</languages>
</interlinear-text>
</document>
`;
  return file(name, text);
}

// ---------------------------------------------------------------------------
// FLEx .fwbackup: a FieldWorks project with a lexicon of six entries (one
// suffix, one entry with two senses), one text of two segments, analyses a
// person approved, an unanalyzed word and punctuation. `unread` adds what
// the import never reads: two pronunciations, an etymology, three reversal
// entries, a picture, a lexical relation, a constituent chart and two media
// files, each an object of its own. `realShapes` gives it shapes real FLEx
// projects have and the plain fixture does not: French listed first among
// the analysis writing systems and glossing only some senses (lezgi's Russian
// is so), and a sentence that starts right after the period of the one
// before, with no space.

const g = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fwdataXml({ unread = false, realShapes = false } = {}) {
  const rt = (cls, guid, body, owner) =>
    `<rt class="${cls}" guid="${guid}"${owner ? ` ownerguid="${owner}"` : ''}>${body}</rt>`;
  const os = (guid, t = 'r') => `<objsur guid="${guid}" t="${t}"/>`;
  const auni = (ws, v) => `<AUni ws="${ws}">${v}</AUni>`;
  const astr = (ws, v) => `<AStr ws="${ws}"><Run ws="${ws}">${v}</Run></AStr>`;
  const out = [];
  const LP = g(1);
  const AGENT = g(2);
  const EVAL = g(3);
  const MT = { stem: g(10), suffix: g(11) };
  const POS = { n: g(20), v: g(21), adj: g(22) };
  out.push(
    rt(
      'LangProject',
      LP,
      `<CurVernWss><Uni>lak</Uni></CurVernWss><CurAnalysisWss><Uni>${realShapes ? 'fr en' : 'en fr'}</Uni></CurAnalysisWss>`,
    ),
  );
  out.push(
    rt(
      'CmAgent',
      AGENT,
      `<Name>${auni('en', 'Default User')}</Name><Human val="True"/><Approves>${os(EVAL, 'o')}</Approves>`,
    ),
  );
  out.push(rt('CmAgentEvaluation', EVAL, '', AGENT));
  for (const [name, guid] of Object.entries(MT))
    out.push(rt('MoMorphType', guid, `<Name>${auni('en', name)}</Name>`));
  const POSNAME = { n: 'Noun', v: 'Verb', adj: 'Adjective' };
  for (const [abbr, guid] of Object.entries(POS)) {
    out.push(
      rt(
        'PartOfSpeech',
        guid,
        `<Name>${auni('en', POSNAME[abbr])}</Name><Abbreviation>${auni('en', abbr)}</Abbreviation>`,
      ),
    );
  }
  // The lexicon: [form, type, pos, senses [[en gloss, fr gloss, definition]]]
  const LEX = [
    ['tami', 'stem', 'n', [['fish', 'poisson', 'an animal of the lake']]],
    ['ka', 'suffix', 'n', [['PL', 'PL', null]]],
    [
      'nela',
      'stem',
      'v',
      [
        ['swim', 'nager', null],
        ['fly', 'voler', 'to move through the air'],
      ],
    ],
    ['ilo', 'stem', 'adj', [['big', 'grand', null]]],
    ['sawé', 'stem', 'n', [['bird', 'oiseau', null]]],
    ['kolu', 'stem', 'n', [['stone', 'pierre', 'a stone by the water']]],
  ];
  const entry = new Map();
  LEX.forEach(([form, type, pos, senses], i) => {
    const E = g(100 + i * 10);
    const A = g(101 + i * 10);
    const M = g(102 + i * 10);
    const senseGuids = senses.map((_, j) => g(103 + i * 10 + j));
    out.push(
      rt(
        'LexEntry',
        E,
        `<LexemeForm>${os(A, 'o')}</LexemeForm><Senses>${senseGuids.map((s) => os(s, 'o')).join('')}</Senses><HomographNumber val="0"/>`,
      ),
    );
    out.push(
      rt(
        type === 'stem' ? 'MoStemAllomorph' : 'MoAffixAllomorph',
        A,
        `<Form>${auni('lak', form)}</Form><MorphType>${os(MT[type])}</MorphType>`,
        E,
      ),
    );
    out.push(
      rt(
        type === 'stem' ? 'MoStemMsa' : 'MoInflAffMsa',
        M,
        `<PartOfSpeech>${os(POS[pos])}</PartOfSpeech>`,
        E,
      ),
    );
    senses.forEach(([en, fr, def], j) => {
      out.push(
        rt(
          'LexSense',
          senseGuids[j],
          `<Gloss>${auni('en', en)}${realShapes && j > 0 ? '' : auni('fr', fr)}</Gloss>${def ? `<Definition>${astr('en', def)}</Definition>` : ''}<MorphoSyntaxAnalysis>${os(M)}</MorphoSyntaxAnalysis>`,
          E,
        ),
      );
    });
    entry.set(form, { E, A, M, senses: senseGuids });
  });
  // The text's words: [form, wordGloss, pos, [[morph form, sense index]]] or a punctuation
  const words = [];
  const word = (form, gloss, pos, morphs) => {
    const n = words.length;
    const WF = g(1000 + n * 10);
    if (!morphs) {
      out.push(rt('WfiWordform', WF, `<Form>${auni('lak', form)}</Form>`));
      return WF;
    }
    const WA = g(1001 + n * 10);
    const WG = g(1002 + n * 10);
    const bundles = morphs.map((_, k) => g(1003 + n * 10 + k));
    out.push(
      rt('WfiWordform', WF, `<Form>${auni('lak', form)}</Form><Analyses>${os(WA, 'o')}</Analyses>`),
    );
    out.push(
      rt(
        'WfiAnalysis',
        WA,
        `<Category>${os(POS[pos])}</Category><Evaluations>${os(EVAL)}</Evaluations><MorphBundles>${bundles.map((b) => os(b, 'o')).join('')}</MorphBundles><Meanings>${os(WG, 'o')}</Meanings>`,
        WF,
      ),
    );
    out.push(rt('WfiGloss', WG, `<Form>${auni('en', gloss)}</Form>`, WA));
    morphs.forEach(([m, si], k) => {
      const e = entry.get(m);
      out.push(
        rt(
          'WfiMorphBundle',
          bundles[k],
          `<Morph>${os(e.A)}</Morph><Sense>${os(e.senses[si])}</Sense><Msa>${os(e.M)}</Msa>`,
          WA,
        ),
      );
    });
    words.push(WG);
    return WG;
  };
  const punct = g(1900);
  out.push(rt('PunctuationForm', punct, `<Form><Str><Run ws="lak">.</Run></Str></Form>`));
  const s1 = [
    word('tamika', 'fish.PL', 'n', [
      ['tami', 0],
      ['ka', 0],
    ]),
    word('nela', 'swim', 'v', [['nela', 0]]),
    punct,
  ];
  const s2 = [word('ilo', 'big', 'adj', [['ilo', 0]]), word('kolu', null, null, null), punct];
  const T = g(2000);
  const ST = g(2001);
  const P = g(2002);
  const SG = [g(2003), g(2004)];
  const NOTE = g(2005);
  const body = realShapes ? 'tamika nela.ilo kolu.' : 'tamika nela. ilo kolu.';
  out.push(
    rt('Text', T, `<Name>${auni('en', 'The lake')}</Name><Contents>${os(ST, 'o')}</Contents>`),
  );
  out.push(rt('StText', ST, `<Paragraphs>${os(P, 'o')}</Paragraphs>`, T));
  out.push(
    rt(
      'StTxtPara',
      P,
      `<Contents><Str><Run ws="lak">${body}</Run></Str></Contents><Segments>${SG.map((s) => os(s, 'o')).join('')}</Segments><ParseIsCurrent val="True"/>`,
      ST,
    ),
  );
  out.push(
    rt(
      'Segment',
      SG[0],
      `<BeginOffset val="0"/><FreeTranslation>${astr('en', 'The fish swim.')}${astr('fr', 'Les poissons nagent.')}</FreeTranslation><Notes>${os(NOTE, 'o')}</Notes><Analyses>${s1.map((a) => os(a)).join('')}</Analyses>`,
      P,
    ),
  );
  out.push(rt('Note', NOTE, `<Content>${astr('en', 'Told at the lake shore.')}</Content>`, SG[0]));
  out.push(
    rt(
      'Segment',
      SG[1],
      `<BeginOffset val="${realShapes ? 12 : 13}"/><FreeTranslation>${astr('en', 'A big stone.')}</FreeTranslation><Analyses>${s2.map((a) => os(a)).join('')}</Analyses>`,
      P,
    ),
  );
  if (unread) {
    const objects = [
      ['LexPronunciation', 900],
      ['LexPronunciation', 901],
      ['LexEtymology', 902],
      ['ReversalIndexEntry', 903],
      ['ReversalIndexEntry', 904],
      ['ReversalIndexEntry', 905],
      ['CmPicture', 906],
      ['LexReference', 907],
      ['DsConstChart', 908],
      ['CmFile', 909],
      ['CmFile', 910],
    ];
    for (const [cls, n] of objects) out.push(rt(cls, g(n), ''));
  }
  return `<?xml version="1.0" encoding="utf-8"?>\n<languageproject version="7000072">\n${out.join('\n')}\n</languageproject>\n`;
}

export const fwbackup = (name = 'Lake.fwbackup', { unread = false, realShapes = false } = {}) => ({
  name,
  bytes: zipSync({ 'Lake.fwdata': strToU8(fwdataXml({ unread, realShapes })) }),
});

// ---------------------------------------------------------------------------
// CLDF TextCorpus: the utterances as examples of two texts (contributions),
// with analyzed words, glosses, translations and a comment. `speaker` adds
// a column CLDF has no term for, which the import asks where to put, and
// `parameters` a ParameterTable of three rows, which no part of the import reads.

const TERMS = 'http://cldf.clld.org/v1.0/terms.rdf#';

export function cldf(name = 'lake-cldf.zip', { speaker = false, parameters = false } = {}) {
  const col = (n, term, extra = {}) => ({
    name: n,
    ...(term ? { propertyUrl: `${TERMS}${term}` } : {}),
    datatype: 'string',
    ...extra,
  });
  const metadata = {
    '@context': ['http://www.w3.org/ns/csvw', { '@language': 'en' }],
    'dc:conformsTo': `${TERMS}TextCorpus`,
    'dc:title': 'Lake stories',
    dialect: { commentPrefix: null },
    tables: [
      {
        url: 'examples.csv',
        'dc:conformsTo': `${TERMS}ExampleTable`,
        tableSchema: {
          columns: [
            col('ID', 'id'),
            col('Language_ID', 'languageReference'),
            col('Primary_Text', 'primaryText'),
            col('Analyzed_Word', 'analyzedWord', { separator: '\t', null: [] }),
            col('Gloss', 'gloss', { separator: '\t', null: [] }),
            col('Translated_Text', 'translatedText'),
            col('Comment', 'comment'),
            col('Contribution_ID', 'contributionReference'),
            col('Position', 'exampleReference', { datatype: 'integer' }),
            ...(speaker ? [col('Speaker', null)] : []),
          ],
        },
      },
      {
        url: 'contributions.csv',
        'dc:conformsTo': `${TERMS}ContributionTable`,
        tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
      },
      ...(parameters
        ? [
            {
              url: 'parameters.csv',
              'dc:conformsTo': `${TERMS}ParameterTable`,
              tableSchema: { columns: [col('ID', 'id'), col('Name', 'name')] },
            },
          ]
        : []),
    ],
  };
  const q = (v) => (/[",\n\t]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = UTTERANCES.map((u, i) => [
    `ex${i + 1}`,
    'lak',
    u.text,
    u.words.map((w) => w.morphs.map(([f]) => f.replace(/^-/, '')).join('-')).join('\t'),
    u.words.map((w) => w.morphs.map(([, gl]) => gl).join('-')).join('\t'),
    u.free,
    i === 0 ? 'said twice' : '',
    i < 2 ? 'lake' : 'birds',
    '',
    ...(speaker ? [i % 2 ? 'Ana' : 'Ben'] : []),
  ]);
  const examples = [
    `ID,Language_ID,Primary_Text,Analyzed_Word,Gloss,Translated_Text,Comment,Contribution_ID,Position${speaker ? ',Speaker' : ''}`,
    ...rows.map((r) => r.map(q).join(',')),
  ].join('\r\n');
  const contributions = ['ID,Name', 'lake,At the lake', 'birds,Birds'].join('\r\n');
  return {
    name,
    bytes: zipSync({
      'cldf-metadata.json': strToU8(JSON.stringify(metadata, null, 1)),
      'examples.csv': strToU8(`${examples}\r\n`),
      'contributions.csv': strToU8(`${contributions}\r\n`),
      ...(parameters
        ? { 'parameters.csv': strToU8('ID,Name\r\nfish,fish\r\nbird,bird\r\nstone,stone\r\n') }
        : {}),
    }),
  };
}

// ---------------------------------------------------------------------------
// A lexicon table, as a spreadsheet saves it. Its morph types are written as
// a dictionary may write them ("Suffix", "bound root"), which Bulk Add stores
// in the app's own spelling, and one form comes twice with another gloss,
// which Bulk Add leaves out unless asked to add it as an entry of its own.

export const lexiconTsv = (name = 'lake-lexicon.tsv') =>
  file(
    name,
    [
      'Form\tGloss\tPOS\tMorph type',
      'tami\tfish\tn\tRoot',
      'nela\tswim\tv\troot',
      'ilo\tbig\tadj\tbound root',
      `sawe${ACUTE}\tbird\tn\tRoot`,
      `${GOTHIC}\tone\tnum\tRoot`,
      '-ka\tPL\t\tSuffix',
      'tami\tlake fish\tn\tRoot',
      '',
    ].join('\n'),
  );

/**
 * The answers each made-up input needs to convert, by tier name: the tiers that hold the
 * sentences, the words and the morphemes, which nothing in the files states
 * (an ELAN file's top tier and its subdivisions, a TextGrid's first tier),
 * and a TextGrid's translation, a tier of its own on the sentences' very
 * times, and an ELAN file's gloss tier, under the morphemes, which no preset
 * assigns. Every other tier under them is then what the files' structure
 * sets it to. A subtitle file's cues are its sentences.
 */
export const ANSWERS = Object.freeze({
  eaf: {
    roles: { value: { A: 'sentences', 'wd@': 'words', 'mb@': 'morphemes', 'ge@': 'onMorpheme' } },
  },
  textgrid: { roles: { value: { utterance: 'sentences', translation: 'onSentence' } } },
});

/**
 * `choices` over what format `from`'s made-up input needs (ANSWERS). A tier
 * `choices` leaves null, not chosen, takes the answer.
 */
export const answered = (from, choices = {}) => {
  const own = ANSWERS[from];
  if (!own) return choices;
  const given = Object.entries(choices.roles?.value ?? {}).filter(([, v]) => v != null);
  return {
    ...own,
    ...choices,
    roles: { value: { ...own.roles.value, ...Object.fromEntries(given) } },
  };
};

/** Every made-up input, by the import format it is in, with its extra files. */
export const ALL = () => ({
  eaf: [eaf(), wav()],
  textgrid: [textgrid()],
  srt: [srt()],
  vtt: [vtt()],
  flextext: [flextext()],
  fwbackup: [fwbackup()],
  cldf: [cldf()],
  lexicon: [lexiconTsv()],
});

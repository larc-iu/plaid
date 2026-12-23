// Patterns the search and the rule matcher once read differently, or read
// differently still, each as small as it gets. A disagreement the random
// comparison finds is added here once it is settled, since a seed gives another
// pattern when the generator changes.
//
// `matches` are the matches both give, with the words by position, or `refused`
// the refusal both give. A case of a known difference (KNOWN_DIFFERENCES in
// compare.js) names it, with the matches of each side.

const rows = (...lines) => lines.map((line) => line.replaceAll(' ', '\t')).join('\n');

const NOUN_THEN_VERB = rows('1 dogs dog NOUN _ _ 2 obj _ _', '2 bark bark VERB _ _ 0 root _ _');

const SUBJECT_VERB_OBJECT = rows(
  '1 dogs dog NOUN _ _ 2 nsubj _ _',
  '2 see see VERB _ _ 0 root _ _',
  '3 cats cat NOUN _ _ 2 obj _ _',
);

export const CASES = [
  {
    why: 'one edge may answer two edge clauses',
    pattern: 'pattern { X -> Y; X -[obj]-> Y }',
    conllu: NOUN_THEN_VERB,
    matches: ['X=2 Y=1'],
  },
  {
    why: 'a named and an unnamed clause may share an edge as well',
    pattern: 'pattern { e: X -[obj]-> Y; X -> Y }',
    conllu: NOUN_THEN_VERB,
    matches: ['X=2 Y=1 | e=2>1:obj'],
  },
  {
    why: "a `without` that gives the pattern's edge name speaks of that edge",
    pattern: 'pattern { e: X -> Y } without { e: * -[obj]-> * }',
    conllu: rows(
      '1 dogs dog NOUN _ _ 2 nsubj _ _',
      '2 see see VERB _ _ 0 root _ _',
      '3 cats cat NOUN _ _ 2 obj _ _',
    ),
    matches: ['X=2 Y=1 | e=2>1:nsubj'],
  },
  {
    why: 'a value typed decomposed is the composed one that is stored, to <> too',
    pattern: 'pattern { X [lemma<>"e\u0301te\u0301"] }',
    conllu: rows('1 été été NOUN _ _ 2 obl _ _', '2 bat battre VERB _ _ 0 root _ _'),
    matches: ['X=2'],
  },
  {
    why: 'and so is a label',
    pattern: 'pattern { X [upos]; X -[^"obl:e\u0301te\u0301"]-> Y }',
    conllu: rows('1 été été NOUN _ _ 2 obl:été _ _', '2 bat battre VERB _ _ 0 root _ _'),
    matches: [],
  },
  {
    why: 'an arc over the root word is not projective, whatever the root is labelled',
    pattern: 'global { is_not_projective }',
    conllu: rows('1 a a DET _ _ 3 det _ _', '2 b b VERB _ _ 0 obj _ _', '3 c c NOUN _ _ 2 obj _ _'),
    matches: [''],
  },
  {
    why: 'an arc over a word labelled root that hangs from another is projective',
    pattern: 'global { is_projective }',
    conllu: rows(
      '1 a a DET _ _ 3 det _ _',
      '2 b b VERB _ _ 3 root _ _',
      '3 c c NOUN _ _ 0 root _ _',
    ),
    matches: [''],
  },
  {
    why: 'a word with no head under an arc is no crossing',
    pattern: 'pattern { X [upos=NOUN] } global { is_projective }',
    conllu: rows(
      '1 big big ADJ _ _ 3 amod _ _',
      '2 uh uh INTJ _ _ _ _ _ _',
      '3 dog dog NOUN _ _ 0 root _ _',
    ),
    matches: ['X=3'],
  },
  {
    why: "a word of a `without` is another word than the pattern's",
    pattern: 'pattern { X [upos=NOUN] } without { P [upos=NOUN] }',
    conllu: NOUN_THEN_VERB,
    matches: ['X=1'],
  },
  {
    why: 'the root is no dependent of itself',
    pattern: 'pattern { X [upos=VERB] } without { X -> * }',
    conllu: rows('1 Go go VERB _ _ 0 root _ _'),
    matches: ['X=1'],
  },
  {
    why: '`key = *` finds the sentences with the key and no others',
    pattern: 'global { genre = * }',
    conllu: ['# genre = news', NOUN_THEN_VERB, '', NOUN_THEN_VERB].join('\n'),
    matches: [''],
  },
  {
    why: 'a comment with no value holds no text',
    pattern: 'global { checked = "true" }',
    conllu: ['# checked', NOUN_THEN_VERB].join('\n'),
    matches: [],
  },
  {
    why: "a sentence's text ends at its last word, however it is typed or stored",
    pattern: 'global { text = "Go " }',
    conllu: [rows('1 Go go VERB _ _ 0 root _ _'), '', rows('1 Go go VERB _ _ 0 root _ _')].join(
      '\n',
    ),
    matches: ['', 'sentence 2: '],
  },
  {
    why: 'an edge neither can ask for is refused though no sentence gets to it',
    pattern: 'pattern { X [upos=CCONJ]; X -[^obj]->> Y }',
    conllu: NOUN_THEN_VERB,
    refused: 'dominates-label',
  },
  {
    why: 'to a rule the root anchor comes before the first word',
    pattern: 'pattern { X [] } without { P []; P < X }',
    conllu: NOUN_THEN_VERB,
    known: 'anchorInFilter',
    search: ['X=1'],
    rule: [],
  },
  {
    // The rule's match has X on the anchor, so no word matches. The comparison
    // still asks that a rewrite reads the document.
    why: 'a rewrite reads the document of a root relation labelled obj',
    pattern: 'pattern { X -[obj]-> Y }',
    conllu: rows('1 Go go VERB _ _ 0 obj _ _'),
    matches: [],
  },
  {
    why: 'a feature a word has twice holds both values',
    pattern: 'pattern { X [Case=Acc] }',
    conllu: rows('1 a a DET _ Case=Acc|Case=Nom 0 root _ _'),
    matches: ['X=1'],
  },
  {
    why: 'and is unlike a value when one of the two is',
    pattern: 'pattern { X [Case<>Acc] }',
    conllu: rows('1 a a DET _ Case=Nom|Case=Acc 0 root _ _'),
    matches: ['X=1'],
  },
  {
    why: '`key = *` finds a comment with no value',
    pattern: 'global { checked = * }',
    conllu: ['# checked', NOUN_THEN_VERB, '', NOUN_THEN_VERB].join('\n'),
    matches: [''],
  },
  {
    why: 'and a regex finds no text in it',
    pattern: 'global { checked = re".*" }',
    conllu: ['# checked', NOUN_THEN_VERB, '', '# checked = yes', NOUN_THEN_VERB].join('\n'),
    matches: ['sentence 2: '],
  },
  {
    why: '`!key` finds the sentences without the comment',
    pattern: 'pattern { X [upos=VERB] } global { !checked }',
    conllu: ['# checked', NOUN_THEN_VERB, '', rows('1 Go go VERB _ _ 0 root _ _')].join('\n'),
    matches: ['sentence 2: X=1'],
  },
  {
    why: '`<>` finds a comment with no value whatever it is compared with',
    pattern: 'global { checked <> "1" }',
    conllu: [
      '# checked',
      NOUN_THEN_VERB,
      '',
      '# checked = 1',
      NOUN_THEN_VERB,
      '',
      '# checked = 11',
      NOUN_THEN_VERB,
      '',
      NOUN_THEN_VERB,
    ].join('\n'),
    matches: ['', 'sentence 3: '],
  },
  {
    why: 'a `with` that holds in several ways keeps a match once',
    pattern: 'pattern { V [upos=VERB] } with { V -> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: 'two `with` blocks may use one name for two words',
    pattern: 'pattern { V [upos=VERB] } with { V -[nsubj]-> X } with { V -[obj]-> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: 'which one `with` block may not',
    pattern: 'pattern { V [upos=VERB] } with { V -[nsubj]-> X; V -[obj]-> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: [],
  },
  {
    why: 'a name of the pattern is the same word in every `with`',
    pattern: 'pattern { V [upos=VERB]; X [] } with { V -[nsubj]-> X } with { V -[obj]-> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: [],
  },
  {
    why: 'a name of a `with` is not known to a `without`',
    pattern: 'pattern { V [upos=VERB] } with { V -[obj]-> X } without { V -[iobj]-> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: "a word of a `with` is another word than the pattern's",
    pattern: 'pattern { V [upos=VERB] } with { X [upos=VERB] }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: [],
  },
  {
    why: 'unless it is written with a `$`, which another block does not share',
    pattern: 'pattern { V [upos=VERB] } with { X$ [upos=VERB] } without { X [upos=VERB] }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: "a `with` that gives the pattern's edge name speaks of that edge",
    pattern: 'pattern { e: V -> N } with { e: * -[obj]-> * }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['N=3 V=2 | e=2>3:obj'],
  },
  {
    why: 'an edge name of a `with` is its own, and no part of the match',
    pattern: 'pattern { V [upos=VERB] } with { e: V -[nsubj]-> X } with { e: V -[obj]-> X }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: 'a feature may be asked for twice, once in a `with`',
    pattern: 'pattern { X [form=re"a"] } with { X [form=re"b"] }',
    conllu: rows(
      '1 ab ab NOUN _ _ 2 obj _ _',
      '2 ba ba VERB _ _ 0 root _ _',
      '3 a a X _ _ _ _ _ _',
    ),
    matches: ['X=1', 'X=2'],
  },
  {
    why: 'a request that is a `with` alone finds each sentence once',
    pattern: 'with { X []; Y []; X << Y }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: [''],
  },
  {
    why: 'an empty `with` always holds',
    pattern: 'pattern { V [upos=VERB] } with { }',
    conllu: SUBJECT_VERB_OBJECT,
    matches: ['V=2'],
  },
  {
    why: 'to a rule the root anchor is a node of a `with` too',
    pattern: 'pattern { V [upos=VERB] } with { H -> V }',
    conllu: SUBJECT_VERB_OBJECT,
    known: 'anchorInFilter',
    search: [],
    rule: ['V=2'],
  },
  {
    // The comparison asks that a rewrite reads the document.
    why: 'a rewrite reads the document where a node of a `with` heads an odd root',
    pattern: 'pattern { V [upos=VERB] } with { H -[obj]-> V } with { H -[obj]-> V }',
    conllu: rows('1 Go go VERB _ _ 0 obj _ _'),
    known: 'anchorInFilter',
    search: [],
    rule: ['V=1'],
  },
  {
    why: 'a request with a `with` alone that the root anchor answers reads the document',
    pattern: 'with { P [!upos] }',
    conllu: rows('1 dog dog NOUN _ _ 0 root _ _'),
    known: 'anchorInFilter',
    search: [],
    rule: [''],
  },
  {
    why: 'a word is below itself where the enhanced graph goes round',
    pattern: 'pattern { X -["E:obj"|"E:det"]->> X }',
    conllu: rows('1 See see VERB _ _ _ _ 2:obj _', '2 it it PRON _ _ 0 root 0:root|1:det _'),
    matches: ['X=1', 'X=2'],
  },
  {
    why: 'and `X$` below another name for the same word there, a root alone never',
    pattern: 'pattern { X []; Y$ []; X -["E:obj"|"E:det"|"E:root"]->> Y$ }',
    conllu: rows(
      '1 See see VERB _ _ _ _ 2:obj _',
      '2 it it PRON _ _ 0 root 0:root|1:det _',
      '3 now now ADV _ _ 0 root 0:root _',
    ),
    matches: ['X=1 Y=1', 'X=1 Y=2', 'X=2 Y=1', 'X=2 Y=2'],
  },
  {
    why: 'an edge with no named end is one of the same sentence',
    pattern: 'pattern { V [upos=VERB]; * -[obj]-> * }',
    conllu: [
      rows('1 see see VERB _ _ 0 root _ _', '2 it it PRON _ _ 1 obj _ _'),
      '',
      rows('1 it it PRON _ _ 2 nsubj _ _', '2 rains rain VERB _ _ 0 root _ _'),
    ].join('\n'),
    matches: ['V=1'],
  },
  {
    why: 'and in a `without` too',
    pattern: 'pattern { V [upos=VERB] } without { * -[obj]-> * }',
    conllu: [
      rows('1 see see VERB _ _ 0 root _ _', '2 it it PRON _ _ 1 obj _ _'),
      '',
      rows('1 it it PRON _ _ 2 nsubj _ _', '2 rains rain VERB _ _ 0 root _ _'),
    ].join('\n'),
    matches: ['sentence 2: V=2'],
  },
  {
    why: 'a $ over the sentence text is the end of its words, before a sentence that follows',
    pattern: 'pattern { X [upos=VERB] } global { text = re"(barks|purrs)$" }',
    conllu: [
      rows('1 it it PRON _ _ 2 nsubj _ _', '2 barks bark VERB _ _ 0 root _ _'),
      '',
      rows('1 it it PRON _ _ 2 nsubj _ _', '2 purrs purr VERB _ _ 0 root _ _'),
    ].join('\n'),
    matches: ['X=2', 'sentence 2: X=2'],
  },
  {
    why: 'a $ after a class that leaves out a full stop is not the space after one',
    pattern: 'pattern { X [upos=VERB] } global { text = re"[^.]$" }',
    conllu: [
      rows('1 rains rain VERB _ _ 0 root _ _', '2 . . PUNCT _ _ 1 punct _ _'),
      '',
      rows('1 snows snow VERB _ _ 0 root _ _'),
      '',
      rows('1 hails hail VERB _ _ 0 root _ _', '2 . . PUNCT _ _ 1 punct _ _'),
    ].join('\n'),
    matches: ['sentence 2: X=1'],
  },
];

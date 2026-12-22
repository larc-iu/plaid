// Patterns the search and the rule matcher once read differently, or read
// differently still, each as small as it gets. A disagreement the random
// comparison finds is added here once it is settled, since a seed gives another
// pattern when the generator changes.
//
// `matches` are the matches both give, with the words by position, or `refused`
// the refusal both give. A case of a known difference (KNOWN_DIFFERENCES in
// compare.js) names it, with the matches of each side.

const rows = (...lines) =>
  lines.map((line) => line.replaceAll(" ", "\t")).join("\n");

const NOUN_THEN_VERB = rows(
  "1 dogs dog NOUN _ _ 2 obj _ _",
  "2 bark bark VERB _ _ 0 root _ _",
);

export const CASES = [
  {
    why: "one edge may answer two edge clauses",
    pattern: "pattern { X -> Y; X -[obj]-> Y }",
    conllu: NOUN_THEN_VERB,
    matches: ["X=2 Y=1"],
  },
  {
    why: "a named and an unnamed clause may share an edge as well",
    pattern: "pattern { e: X -[obj]-> Y; X -> Y }",
    conllu: NOUN_THEN_VERB,
    matches: ["X=2 Y=1 | e=2>1:obj"],
  },
  {
    why: "a `without` that gives the pattern's edge name speaks of that edge",
    pattern: "pattern { e: X -> Y } without { e: * -[obj]-> * }",
    conllu: rows(
      "1 dogs dog NOUN _ _ 2 nsubj _ _",
      "2 see see VERB _ _ 0 root _ _",
      "3 cats cat NOUN _ _ 2 obj _ _",
    ),
    matches: ["X=2 Y=1 | e=2>1:nsubj"],
  },
  {
    why: "a value typed decomposed is the composed one that is stored, to <> too",
    pattern: 'pattern { X [lemma<>"e\u0301te\u0301"] }',
    conllu: rows(
      "1 été été NOUN _ _ 2 obl _ _",
      "2 bat battre VERB _ _ 0 root _ _",
    ),
    matches: ["X=2"],
  },
  {
    why: "and so is a label",
    pattern: 'pattern { X [upos]; X -[^"obl:e\u0301te\u0301"]-> Y }',
    conllu: rows(
      "1 été été NOUN _ _ 2 obl:été _ _",
      "2 bat battre VERB _ _ 0 root _ _",
    ),
    matches: [],
  },
  {
    why: "an arc over the root word is not projective, whatever the root is labelled",
    pattern: "global { is_not_projective }",
    conllu: rows(
      "1 a a DET _ _ 3 det _ _",
      "2 b b VERB _ _ 0 obj _ _",
      "3 c c NOUN _ _ 2 obj _ _",
    ),
    matches: [""],
  },
  {
    why: "an arc over a word labelled root that hangs from another is projective",
    pattern: "global { is_projective }",
    conllu: rows(
      "1 a a DET _ _ 3 det _ _",
      "2 b b VERB _ _ 3 root _ _",
      "3 c c NOUN _ _ 0 root _ _",
    ),
    matches: [""],
  },
  {
    why: "a word with no head under an arc is no crossing",
    pattern: "pattern { X [upos=NOUN] } global { is_projective }",
    conllu: rows(
      "1 big big ADJ _ _ 3 amod _ _",
      "2 uh uh INTJ _ _ _ _ _ _",
      "3 dog dog NOUN _ _ 0 root _ _",
    ),
    matches: ["X=3"],
  },
  {
    why: "a word of a `without` is another word than the pattern's",
    pattern: "pattern { X [upos=NOUN] } without { P [upos=NOUN] }",
    conllu: NOUN_THEN_VERB,
    matches: ["X=1"],
  },
  {
    why: "the root is no dependent of itself",
    pattern: "pattern { X [upos=VERB] } without { X -> * }",
    conllu: rows("1 Go go VERB _ _ 0 root _ _"),
    matches: ["X=1"],
  },
  {
    why: "`key = *` finds the sentences with the key and no others",
    pattern: "global { genre = * }",
    conllu: ["# genre = news", NOUN_THEN_VERB, "", NOUN_THEN_VERB].join("\n"),
    matches: [""],
  },
  {
    why: "a comment with no value holds no text",
    pattern: 'global { checked = "true" }',
    conllu: ["# checked", NOUN_THEN_VERB].join("\n"),
    matches: [],
  },
  {
    why: "a sentence's text ends at its last word, however it is typed or stored",
    pattern: 'global { text = "Go " }',
    conllu: [
      rows("1 Go go VERB _ _ 0 root _ _"),
      "",
      rows("1 Go go VERB _ _ 0 root _ _"),
    ].join("\n"),
    matches: ["", "sentence 2: "],
  },
  {
    why: "an edge neither can ask for is refused though no sentence gets to it",
    pattern: "pattern { X [upos=CCONJ]; X -[^obj]->> Y }",
    conllu: NOUN_THEN_VERB,
    refused: "dominates-label",
  },
  {
    why: "to a rule the root anchor comes before the first word",
    pattern: "pattern { X [] } without { P []; P < X }",
    conllu: NOUN_THEN_VERB,
    known: "anchorInWithout",
    search: ["X=1"],
    rule: [],
  },
  {
    // The rule's match has X on the anchor, so no word matches. The comparison
    // still asks that a rewrite reads the document.
    why: "a rewrite reads the document of a root relation labelled obj",
    pattern: "pattern { X -[obj]-> Y }",
    conllu: rows("1 Go go VERB _ _ 0 obj _ _"),
    matches: [],
  },
  {
    why: "a feature a word has twice holds both values",
    pattern: "pattern { X [Case=Acc] }",
    conllu: rows("1 a a DET _ Case=Acc|Case=Nom 0 root _ _"),
    matches: ["X=1"],
  },
  {
    why: "and is unlike a value when one of the two is",
    pattern: "pattern { X [Case<>Acc] }",
    conllu: rows("1 a a DET _ Case=Nom|Case=Acc 0 root _ _"),
    matches: ["X=1"],
  },
  {
    why: "`key = *` finds a comment with no value",
    pattern: "global { checked = * }",
    conllu: ["# checked", NOUN_THEN_VERB, "", NOUN_THEN_VERB].join("\n"),
    matches: [""],
  },
  {
    why: "and a regex finds no text in it",
    pattern: 'global { checked = re".*" }',
    conllu: [
      "# checked",
      NOUN_THEN_VERB,
      "",
      "# checked = yes",
      NOUN_THEN_VERB,
    ].join("\n"),
    matches: ["sentence 2: "],
  },
  {
    why: "`!key` finds the sentences without the comment",
    pattern: "pattern { X [upos=VERB] } global { !checked }",
    conllu: [
      "# checked",
      NOUN_THEN_VERB,
      "",
      rows("1 Go go VERB _ _ 0 root _ _"),
    ].join("\n"),
    matches: ["sentence 2: X=1"],
  },
];

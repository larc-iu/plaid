// A plain word lookup, for people who do not write Grew.
//
// Grew is stronger for structure and worse for "where does `dog` occur". This
// compiles a field, a match type and a string into a Grew PATTERN string, which
// the existing compiler then turns into QL. Going through Grew rather than
// straight to QL is deliberate: there is then ONE compiler, one set of
// warnings, one residue of unsupported things, and the box can hand its pattern
// to the Grew box so a quick search is the first draft of a real one.
//
// The patterns it writes are the ones a UD annotator would write by hand:
//
//   form contains "dog"   ->  pattern { W [form=re"dog"] }
//   upos is "NOUN"        ->  pattern { W [upos="NOUN"] }
//   feats regex "Number"  ->  pattern { W [Number=re"..."] }

import { BARE_LABEL, literalRegex, quote, regexLiteral } from './literals.js';
import { msg } from '../../../plaid-ui/src/lib/i18n.js';

/** The fields a quick search can look in, in the order the picker shows them.
 * Each label is a message (the picker calls t()), UPOS and XPOS names. */
export const QUICK_FIELDS = Object.freeze([
  { value: 'form', label: msg('Form') },
  { value: 'lemma', label: msg('Lemma') },
  { value: 'upos', label: 'UPOS' }, // i18n-ignore: a CoNLL-U column name
  { value: 'xpos', label: 'XPOS' }, // i18n-ignore: a CoNLL-U column name
  { value: 'deprel', label: msg('Dependency relation') },
  { value: 'feats', label: msg('Features') },
]);

export const MATCH_TYPES = Object.freeze([
  { value: 'contains', label: msg('contains') },
  { value: 'exact', label: msg('is') },
  { value: 'regex', label: msg('matches') },
]);

// The escaping rules live in one place, because three callers need them and
// two of the positions they write into cannot be quoted at all. An arc label
// is one of those: a label that is not bare-safe is quoted. Typing two words
// here used to emit `-[a b]->` and answer with a Grew syntax error about a
// pattern the reader never wrote.

/**
 * The Grew pattern for one quick search, or null when there is nothing to
 * search for. `field` is one of QUICK_FIELDS, `match` one of MATCH_TYPES.
 */
export function quickPattern(field, match, text) {
  const needle = String(text ?? '').trim();
  if (!needle) return null;

  const value =
    match === 'exact'
      ? quote(needle)
      : regexLiteral(match === 'regex' ? needle : literalRegex(needle));

  if (field === 'deprel') {
    // A relation is between two words, and the one being looked for is the
    // dependent: "show me the nsubj relations" means show me their dependents,
    // which is the word a reader wants to land on.
    //
    // The label goes in the ARC, never as `e.label` on a named edge: the
    // compiler reads `e.something` as a feature of a NODE called e, so
    // `e.label = re"subj"` compiles to a search for a FEATS span reading
    // `label=subj` on a word: no error, no warning, no matches.
    //
    // The head is `*`, never a named node. A named head is bound to a WORD,
    // and a root's head is the sentence anchor, which is no word: the server
    // stores a root as a loop on its own word, so `H -[root]-> W` is refused
    // outright (compile.js) and `H -[re"root"]-> W` compiles and finds
    // nothing, because H and W are bound injectively. `*` binds the dependent
    // alone, which is the word this search is for, and finds roots beside
    // everything else.
    //
    // A relation is looked for in both graphs. A label regex opening with `^`
    // is about the tree alone (edgeLabel.js), which nobody typing one here
    // asked for, so it goes in a group. One opening with `^E:` or `E:` names
    // the enhanced graph itself.
    if (match === 'regex' && /^\^(?!E:)/.test(needle))
      return `pattern { * -[${regexLiteral(`(?:${needle})`)}]-> W }`;
    if (match !== 'exact') return `pattern { * -[${value}]-> W }`;
    // `E:` names the same label among the enhanced graph's own edges.
    if (BARE_LABEL.test(needle)) return `pattern { * -[${needle}|E:${needle}]-> W }`;
    return `pattern { * -[${value}|${quote(`E:${needle}`)}]-> W }`;
  }

  if (field === 'feats') {
    // A feature span stores the whole `Key=Value`, so a plain search over FEATS
    // is a search over that string. `Number=Sing` and `Number` both work.
    return `pattern { W [FEATS=${value}] }`;
  }

  return `pattern { W [${field}=${value}] }`;
}

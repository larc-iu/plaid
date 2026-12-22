import { useId, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { fieldName } from '@/search/literals.js';
import { cn } from '@ui/lib/utils.js';
import { msg, t, tx } from '@ui/lib/i18n.js';

const Toggle = ({ title, id, open, onClick, buttonRef }) => (
  <button
    ref={buttonRef}
    type="button"
    aria-expanded={open}
    aria-controls={id}
    onClick={onClick}
    className="-ms-1 flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground"
  >
    <ChevronRight
      className={cn('h-4 w-4 transition-transform rtl:-scale-x-100', open && 'rotate-90')}
    />
    {title}
  </button>
);

const C = ({ children }) => (
  <code dir="ltr" className="whitespace-pre-wrap rounded bg-muted px-1 py-0.5 font-mono text-xs">
    {children}
  </code>
);
const code = (text) => <C>{text}</C>;

// Each example is a label and the pattern for it, given this project's first
// field of morphemes, of words and of sentences, so that it runs here. One
// that needs a field the project lacks is left out.
const EXAMPLES = [
  [msg('Words beginning with ka'), () => 'w[form=/^ka/]'],
  [
    msg('Two morphemes in order, anywhere in one sentence'),
    ({ m }) => m && `m[${m}="NEG"] .. m[${m}="DECL"]`,
  ],
  [msg('Two morphemes in order in one word'), ({ m }) => m && `w{ m[${m}="PL"] .. m[${m}="ACC"] }`],
  [
    msg('Two morphemes side by side in one word'),
    ({ m }) => m && `w{ m[${m}="PL"] m[${m}="ACC"] }`,
  ],
  [
    msg('Two morphemes side by side in one word or two'),
    ({ m }) => m && `m[${m}="PL"] m[${m}="ACC"]`,
  ],
  [
    msg('Last morpheme of a word and first of the next'),
    ({ m }) => m && `w{ m[${m}="ACC"] $ } w{ ^ m[${m}="NEG"] }`,
  ],
  [msg('First morpheme of a word'), ({ m }) => m && `w{ ^ m[${m}="NEG"] }`],
  [msg('Last word of a sentence'), ({ w }) => w && `s{ w[${w}="v"] $ }`],
  [msg('Last word filled in with another value'), ({ w }) => w && `s{ w[${w}!="v"] $ }`],
  [msg('Empty field'), ({ w }) => w && `w[!${w}]`],
  [
    msg('Words of one kind without a morpheme'),
    ({ m, w }) => m && w && `w[${w}="v"]{ !m[${m}=/PST|PRS/] }`,
  ],
  [
    msg('Sentences with two morphemes in any order'),
    ({ m }) => m && `s{ m[${m}="NEG"], m[${m}="QUOT"] }`,
  ],
  [
    msg('Translation without the matching gloss'),
    ({ m, s }) => m && s && `s[${s}=/\\bnot\\b/i]{ !m[${m}="NEG"] }`,
  ],
  [msg('Forms of a morpheme, counted'), ({ m }) => m && `m[${m}="PL"]@a count by a.form`],
  [
    msg('Morphemes after a morpheme, counted'),
    ({ m }) => m && `w{ m[${m}="PL"] m[]@b } count by b.${m}`,
  ],
  [
    msg('Morpheme repeated in a word'),
    ({ morphemes }) => morphemes && 'w{ m[]@a m[]@b } where a.form = b.form',
  ],
  [
    msg('Entries linked to morphemes, counted'),
    ({ morphemes, lexicon }) => morphemes && lexicon && 'm[entry]@a count by a.entry',
  ],
  [msg('Unconfirmed values'), ({ m }) => m && `m[${m}.prov = machine | ${m}.prov = contributed]`],
];

const SYNTAX = [
  [
    msg('{s}, {w}, {m}: a sentence, a word, a morpheme. Brackets hold conditions on it'),
    { s: 's', w: 'w', m: 'm' },
  ],
  [
    msg(
      '{exact}: exactly this text. {regex}: a regular expression, found anywhere in the value. {anyCase}: in any case',
    ),
    { exact: 'pos="v"', regex: 'pos=/^v/', anyCase: 'pos=/^v/i' },
  ],
  [
    msg('{filled}: filled in. {empty}: empty. {differs}: filled in with another value'),
    { filled: 'pos', empty: '!pos', differs: 'pos!="v"' },
  ],
  [msg('{and}, {or}, {not} and parentheses combine conditions'), { and: '&', or: '|', not: '!' }],
  [
    msg(
      '{form}: the form of a word or morpheme. {entry}: the form of its lexicon entry. A field name that is not one plain word goes in backticks: {quoted}',
    ),
    { form: 'form', entry: 'entry', quoted: 'w[`Part of Speech`="v"]' },
  ],
  [
    msg(
      '{id}: one entry, whatever else is spelled like it. Chosen in the list after {entry}, or by a click on it in a count',
    ),
    { id: 'entry="ka" & entry.id="..."', entry: 'entry=' },
  ],
  [
    msg('{prov}: the origin of a value ({states})'),
    {
      prov: 'gloss.prov = machine',
      states: 'human, machine, contributed, verified, checked',
    },
  ],
  [
    msg('{next}: directly after. {later}: later in the same sentence'),
    { next: 'm[] m[]', later: 'm[] .. m[]' },
  ],
  [
    msg('{next} can cross a word boundary. {held} stays in one word'),
    { next: 'm[] m[]', held: 'w{ m[] m[] }' },
  ],
  [
    msg('{across}: the last morpheme of a word and the first of the next'),
    { across: 'w{ m[...] $ } w{ ^ m[...] }' },
  ],
  [
    msg('{body}: a word that holds a morpheme. Commas separate parts found in any order'),
    { body: 'w{ m[...] }' },
  ],
  [
    msg('{first}: first in the word. {last}: last in the word. {absent}: absent from the word'),
    { first: 'w{ ^ m[...] }', last: 'w{ m[...] $ }', absent: 'w{ !m[...] }' },
  ],
  [
    msg('{either}: either one. {optional}, {any}, {some}, {times}: repetition'),
    { either: '( m[...] | m[...] )', optional: '?', any: '*', some: '+', times: '{2,4}' },
  ],
  [
    msg('{name}: a name, for {where} and {counted}'),
    { name: 'm[]@a', where: 'where a.form = b.form', counted: 'count by a.form' },
  ],
  [
    msg('{doc}, {field}: documents by name or by a document field'),
    { doc: 'where doc = "Kula"', field: 'where doc.genre = "story"' },
  ],
  [
    msg('{totals}: the totals only. {definition}: a name for a value, before the pattern'),
    { totals: 'count', definition: 'let Case = /NOM|ACC/' },
  ],
];

/** A row of two links that open the pattern examples and the syntax in short
 * under it, one at a time. `lexicon` is whether the project has one. An example is written into the box by `onPick`, and
 * the list closes, since it can stand between the reader and the box.
 * `children` stand at the start of the row. The two links are there only when
 * `shown`. `saved(close)` draws the person's saved searches, which a link before
 * the two opens in the same place, and is null when there are none. `status`
 * stands at the end of the row. */
export const PatternHelp = ({
  layerInfo,
  lexicon = false,
  onPick,
  shown = true,
  saved = null,
  status = null,
  children,
}) => {
  const [open, setOpen] = useState(null);
  // The last saved search was deleted.
  if (open === 'saved' && !saved) setOpen(null);
  const id = useId();
  const examplesToggle = useRef(null);
  const savedToggle = useRef(null);
  const pick = (pattern) => {
    onPick(pattern);
    setOpen(null);
    examplesToggle.current.focus();
  };
  const closeSaved = () => {
    setOpen(null);
    // Gone with the last saved search.
    savedToggle.current?.focus();
  };
  const examples = useMemo(() => {
    const first = (scope) => {
      const field = layerInfo.spanLayers?.[scope]?.[0];
      return field ? fieldName(field.name) : null;
    };
    const names = {
      s: first('sentence'),
      w: first('word'),
      m: first('morpheme'),
      morphemes: Boolean(layerInfo.morphemeTokenLayer),
      lexicon,
    };
    return EXAMPLES.map(([label, write]) => [label, write(names)]).filter(([, p]) => p);
  }, [layerInfo, lexicon]);
  const toggle = (which, title, ref) => (
    <Toggle
      buttonRef={ref}
      title={title}
      id={id}
      open={open === which}
      onClick={() => setOpen(open === which ? null : which)}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {children}
        {saved && toggle('saved', t('Saved searches'), savedToggle)}
        {shown && (
          // One piece, so a narrow row wraps before both links.
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {toggle('examples', t('Pattern examples'), examplesToggle)}
            {toggle('syntax', t('Pattern syntax'))}
          </div>
        )}
        {status}
      </div>
      {saved && open === 'saved' && (
        <div id={id} className="rounded-md bg-muted/50 px-4 py-3">
          {saved(closeSaved)}
        </div>
      )}
      {shown && (open === 'examples' || open === 'syntax') && (
        <div id={id} className="rounded-md bg-muted/50 px-4 py-3">
          {open === 'examples' ? (
            <div className="flex flex-col gap-1.5">
              {examples.map(([label, pattern]) => (
                <div key={label} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <button
                    type="button"
                    className="text-start text-sm text-primary underline-offset-4 hover:underline"
                    onClick={() => pick(pattern)}
                  >
                    {t(label)}
                  </button>
                  <C>{pattern}</C>
                </div>
              ))}
            </div>
          ) : (
            <ul className="ms-5 list-disc space-y-1 text-sm">
              {SYNTAX.map(([text, pieces]) => (
                <li key={text}>
                  {tx(
                    text,
                    Object.fromEntries(Object.entries(pieces).map(([k, v]) => [k, code(v)])),
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};

// "In Plaid": one sentence of a file as the import would write it, set the
// way interlinear text is printed, beside the same stretch drawn as ELAN
// shows it. The words wrap, each with its morphemes, their values and its own
// values under it, and the sentence's values follow. Language data is in the
// text face, glosses as the Analyze grid sets them.
//
// Each part knows its key (links.js), so pointing at one marks what it was
// made from in the drawing. By keyboard the parts are one stop, the arrow
// keys going from one to the next.

import { useEffect, useRef } from 'react';
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { glossSmallCaps } from '@ui/domain/glossCase.js';
import { previewSentence } from '@/import/elan/preview.js';
import { startsRightToLeft } from './timeLayout.js';
import { useHostWords } from './hostWords.js';
import { LIT, documentPart, fieldPart, unitPart } from './links.js';

// The lines under a word, top to bottom, by what each line is of.
const LINE_ORDER = ['orthography', 'morphemes', 'morpheme', 'word'];
const LINE_LOOK = {
  orthography: 'text-sm text-muted-foreground',
  morphemes: 'text-sm',
  morpheme: 'text-sm',
  word: 'text-sm text-muted-foreground',
};

/** One part of the sentence, by its key, or plain text with none. */
const Part = ({ part, lit, on = !!lit?.has(part), as: Tag = 'span', className, ...props }) => (
  <Tag
    data-part={part ?? undefined}
    data-lit={on || undefined}
    tabIndex={part ? -1 : undefined}
    className={cn(on && LIT, className)}
    {...props}
  />
);

/**
 * One stop of the Tab key for the parts under `ref`, and the arrow keys from
 * one part to the next in the order they are read, `rtl` or not.
 */
const useOneStop = (ref, rtl) => {
  const parts = () => [...(ref.current?.querySelectorAll('[data-part]') ?? [])];
  useEffect(() => {
    const all = parts();
    if (all.length && !all.some((x) => x.tabIndex === 0)) all[0].tabIndex = 0;
  });
  return (e) => {
    const by = {
      ArrowDown: 1,
      ArrowUp: -1,
      ArrowRight: rtl ? -1 : 1,
      ArrowLeft: rtl ? 1 : -1,
    }[e.key];
    const all = parts();
    const at = all.indexOf(e.target);
    if (!by || at < 0 || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    const to = all[at + by];
    if (!to) return;
    all[at].tabIndex = -1;
    to.tabIndex = 0;
    to.focus();
  };
};

// The stretch `[from, to]` of the runs of a gloss (glossSmallCaps).
const runsIn = (runs, from, to) => {
  let at = 0;
  return runs.flatMap((r) => {
    const begin = at;
    at += r.text.length;
    const text = r.text.slice(Math.max(0, from - begin), Math.max(0, to - begin));
    return text ? [{ ...r, text }] : [];
  });
};

// A word or morpheme value, its grammatical tags in small caps, or the
// stretch of it from `from` to `to`: the tags are read off the whole value.
const Gloss = ({ value, from = 0, to = value.length }) =>
  runsIn(glossSmallCaps(value), from, to).map((p, k) =>
    p.smallCaps ? (
      <span key={k} className="plaid-sc">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );

// A word's cell of a line of morphemes, each piece a part: a morpheme, or
// its value of the field the line is of.
const Pieces = ({ line, i, lit }) => {
  const value = line.cells[i];
  let at = 0;
  return line.pieces[i].map((p, k) => {
    const from = at;
    at += p.text.length;
    const part =
      !p.ann || p.blank ? null : line.name ? fieldPart(p.ann, line.name) : unitPart(p.ann);
    return (
      <Part key={k} part={part} lit={lit}>
        {line.kind === 'morpheme' ? <Gloss value={value} from={from} to={at} /> : p.text}
      </Part>
    );
  });
};

/** The card's caption, with what the preview is behind an info icon. */
export const PlaidHeading = () => {
  const words = useHostWords();
  return (
    <span className="flex items-center gap-1">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t(words.preview)}
      </h2>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            aria-label={t('About the preview')}
            title={t('About the preview')}
          >
            <Info className="h-4 w-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 text-sm">
          {t(words.previewHelp)}
        </PopoverContent>
      </Popover>
    </span>
  );
};

/**
 * @param doc  the built document of the file shown, or null
 * @param index  the sentence of it shown, -1 for one the settings do not
 *   import
 * @param notChosen  the names of the tiers of the file not chosen yet, each
 *   a grey line after the sentence
 * @param onSentences  whether a tier of the file is assigned to Sentences
 * @param docFields  the document's fields its tiers set to Document Field
 *   fill, `[[name, value]]`, under the sentence
 * @param lit  the keys of the parts marked (links.js), or null
 */
export const ElanPlaidPreview = ({
  doc,
  index,
  notChosen = [],
  onSentences = false,
  docFields = [],
  lit = null,
}) => {
  const words = useHostWords();
  const shown = doc && index >= 0 ? previewSentence(doc, index) : null;
  const rtl = startsRightToLeft(shown?.text);
  const root = useRef(null);
  const onKeyDown = useOneStop(root, rtl);
  // Fields of the document, the same for every sentence (rule O): each value
  // on a line of its own, as imported.
  const onDocument = doc && docFields.length > 0 && (
    <dl className="flex flex-col gap-1 border-t pt-2" aria-label={t('Document fields')}>
      {docFields.map(([name, value]) => (
        <div key={name} className="flex items-baseline gap-2">
          <dt className="shrink-0 text-xs text-muted-foreground">{name}</dt>
          <Part
            as="dd"
            part={documentPart(name)}
            lit={lit}
            className="max-h-24 min-w-0 overflow-y-auto font-text whitespace-pre-line"
            dir="auto"
          >
            {value}
          </Part>
        </div>
      ))}
    </dl>
  );
  const open = notChosen.length > 0 && (
    <ul
      className="flex flex-col gap-0.5 text-xs text-muted-foreground"
      aria-label={t('Unassigned')}
    >
      {notChosen.map((name) => (
        <li key={name}>{t('{tier}: unassigned', { tier: name })}</li>
      ))}
    </ul>
  );
  if (!shown) {
    return (
      <div ref={root} onKeyDown={onKeyDown} className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {doc?.sentences?.length
            ? t(words.sentenceOut)
            : notChosen.length && !onSentences
              ? t('Assign a tier to Sentences.')
              : doc
                ? t(words.noSentences)
                : t('No sentence to show.')}
        </p>
        {onDocument}
        {open}
      </div>
    );
  }
  // The words run from the right where the sentence's first letter is of a
  // right-to-left script, whatever the lines' names are written in.
  const dir = rtl ? 'rtl' : 'ltr';
  const lines = LINE_ORDER.flatMap((kind) => shown.rows.filter((r) => r.kind === kind));
  // Its text where it is not just its words, so also where it has none.
  const ownText = !!shown.text && shown.text !== shown.words.join(' ');
  // A word made from the sentence's text is a part of the sentence, and a
  // sentence whose text is its words is shown as them.
  const sentencePart = shown.ann && unitPart(shown.ann);
  const wordParts = shown.wordAnns.map((ann) => (ann ? unitPart(ann) : sentencePart));

  return (
    <section
      ref={root}
      aria-label={t(words.preview)}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-3"
    >
      {/* The sentence's own text, where it is not just its words. */}
      {ownText && (
        <p className="font-text" dir={dir}>
          <Part part={sentencePart} lit={lit}>
            {shown.text}
          </Part>
        </p>
      )}
      {shown.words.length > 0 ? (
        <ol className="flex flex-wrap gap-x-4 gap-y-3 font-text" dir={dir}>
          {/* Each line's name, first, as the sentence fields below have theirs. */}
          {lines.length > 0 && (
            <li className="flex flex-col font-sans leading-snug text-muted-foreground">
              <span className="text-base">{t('Words')}</span>
              {lines.map((line) => (
                <span
                  key={`${line.kind}:${line.label}`}
                  className={cn(LINE_LOOK[line.kind], 'text-muted-foreground')}
                >
                  {line.label}
                </span>
              ))}
            </li>
          )}
          {shown.words.map((word, i) => (
            <li key={i} className="flex flex-col leading-snug">
              <Part
                part={wordParts[i]}
                lit={lit}
                on={!!lit && (lit.has(wordParts[i]) || (!ownText && lit.has(sentencePart)))}
                className="w-fit text-base font-medium"
              >
                {word}
              </Part>
              {lines.map((line) => {
                const value = line.cells[i];
                return (
                  <span
                    key={`${line.kind}:${line.label}`}
                    title={line.label}
                    className={cn(
                      LINE_LOOK[line.kind],
                      line.kind === 'morphemes' && shown.unanalyzed[i] && 'text-muted-foreground',
                    )}
                  >
                    {/* A line with no value here keeps its height, so the
                        values below stay beside their own labels. */}
                    {!value ? (
                      '\u00a0'
                    ) : line.pieces?.[i].length ? (
                      <Pieces line={line} i={i} lit={lit} />
                    ) : (
                      <Part
                        part={
                          line.name && shown.wordAnns[i]
                            ? fieldPart(shown.wordAnns[i], line.name)
                            : wordParts[i]
                        }
                        lit={lit}
                      >
                        {line.kind === 'word' ? <Gloss value={value} /> : value}
                      </Part>
                    )}
                  </span>
                );
              })}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{t('This sentence has no words.')}</p>
      )}
      {shown.fields.length > 0 && (
        <dl className="flex flex-col gap-1">
          {shown.fields.map(([name, value]) => (
            <div key={name} className="flex items-baseline gap-2">
              <dt className="shrink-0 text-xs text-muted-foreground">{name}</dt>
              <Part
                as="dd"
                part={shown.ann && fieldPart(shown.ann, name)}
                lit={lit}
                className="min-w-0 font-text"
                dir="auto"
              >
                {value}
              </Part>
            </div>
          ))}
        </dl>
      )}
      {onDocument}
      {open}
    </section>
  );
};

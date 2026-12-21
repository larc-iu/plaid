// "In Plaid": one sentence of a file as the import would write it, set the
// way interlinear text is printed, beside the same stretch drawn as ELAN
// shows it. The words wrap, each with its morphemes, their values and its own
// values under it, and the sentence's values follow. Language data is in the
// text face, glosses as the Analyze grid sets them. The line of the tier a
// person points at in the table is lit.

import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { glossSmallCaps } from '@ui/domain/glossCase.js';
import { previewSentence } from '@/import/elan/preview.js';
import { startsRightToLeft } from './timeLayout.js';
import { useHostWords } from './hostWords.js';

// The lines under a word, top to bottom, by what each line is of.
const LINE_ORDER = ['orthography', 'morphemes', 'morpheme', 'word'];
const LINE_LOOK = {
  orthography: 'text-sm text-muted-foreground',
  morphemes: 'text-sm',
  morpheme: 'text-sm',
  word: 'text-sm text-muted-foreground',
};

const LIT = 'rounded-sm bg-primary/10 ring-1 ring-primary/30';

// A word or morpheme value, its grammatical tags in small caps.
const Gloss = ({ value }) =>
  glossSmallCaps(value).map((p, k) =>
    p.smallCaps ? (
      <span key={k} className="plaid-sc">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );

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
 * @param lit  the line to light: `{kind: 'sentence'|'words'|'morphemes'|
 *   'field', name}`, or null
 * @param problems  what refuses the import as it is set, as text: said in
 *   place of a document the settings do not build
 * @param notChosen  the names of the tiers of the file not chosen yet, each
 *   a grey line after the sentence
 * @param docFields  the document's fields its tiers set to Document Field
 *   fill, `[[name, value]]`, under the sentence
 */
const isLitField = (lit, name) => !!lit && lit.kind === 'field' && lit.name === name;

export const ElanPlaidPreview = ({
  doc,
  index,
  lit = null,
  problems = [],
  notChosen = [],
  docFields = [],
}) => {
  const words = useHostWords();
  const shown = doc && index >= 0 ? previewSentence(doc, index) : null;
  // Fields of the document, the same for every sentence (rule O): each value
  // on a line of its own, as imported.
  const onDocument = doc && docFields.length > 0 && (
    <dl className="flex flex-col gap-1 border-t pt-2" aria-label={t('Document fields')}>
      {docFields.map(([name, value]) => (
        <div key={name} className={cn('flex items-baseline gap-2', isLitField(lit, name) && LIT)}>
          <dt className="shrink-0 text-xs text-muted-foreground">{name}</dt>
          <dd className="max-h-24 min-w-0 overflow-y-auto font-text whitespace-pre-line" dir="auto">
            {value}
          </dd>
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
  if (!doc && problems.length) {
    return (
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1 text-sm text-destructive">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        {open}
      </div>
    );
  }
  if (!shown) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {!doc
            ? notChosen.length
              ? t('Assign a tier to Sentences.')
              : t('No sentence to show.')
            : doc.sentences?.length
              ? t(words.sentenceOut)
              : t(words.noSentences)}
        </p>
        {onDocument}
        {open}
      </div>
    );
  }
  // The words run from the right where the sentence's first letter is of a
  // right-to-left script, whatever the lines' names are written in.
  const dir = startsRightToLeft(shown.text) ? 'rtl' : 'ltr';
  const lines = LINE_ORDER.flatMap((kind) => shown.rows.filter((r) => r.kind === kind));
  const isLit = (kind, name = null) =>
    !!lit && lit.kind === kind && (name == null || lit.name === name);
  const lineLit = (line) =>
    line.kind === 'morphemes' ? isLit('morphemes') : isLit('field', line.label);
  const ownText = shown.words.length > 0 && shown.text !== shown.words.join(' ');

  return (
    <section aria-label={t(words.preview)} className="flex flex-col gap-3">
      {/* The sentence's own text, where it is not just its words. */}
      {ownText && (
        <p className={cn('font-text', isLit('sentence') && LIT)} dir={dir}>
          {shown.text}
        </p>
      )}
      {shown.words.length > 0 ? (
        <ol
          className={cn(
            'flex flex-wrap gap-x-4 gap-y-3 font-text',
            isLit('sentence') && !ownText && LIT,
          )}
          dir={dir}
        >
          {/* Each line's name, first, as the sentence fields below have theirs. */}
          {lines.length > 0 && (
            <li className="flex flex-col font-sans leading-snug text-muted-foreground" aria-hidden>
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
              <span className={cn('text-base font-medium', isLit('words') && LIT)}>{word}</span>
              {lines.map((line) => {
                const value = line.cells[i];
                return (
                  <span
                    key={`${line.kind}:${line.label}`}
                    title={line.label}
                    className={cn(
                      LINE_LOOK[line.kind],
                      line.kind === 'morphemes' && shown.unanalyzed[i] && 'text-muted-foreground',
                      lineLit(line) && LIT,
                    )}
                  >
                    {/* A line with no value here keeps its height, so the
                        values below stay beside their own labels. */}
                    {!value ? (
                      '\u00a0'
                    ) : line.kind === 'word' || line.kind === 'morpheme' ? (
                      <Gloss value={value} />
                    ) : (
                      value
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
            <div
              key={name}
              className={cn('flex items-baseline gap-2', isLit('field', name) && LIT)}
            >
              <dt className="shrink-0 text-xs text-muted-foreground">{name}</dt>
              <dd className="min-w-0 font-text" dir="auto">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {onDocument}
      {open}
    </section>
  );
};

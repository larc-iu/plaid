// The ELAN wizard's preview: one sentence of a file as the import would write
// it, set the way interlinear text is printed. The words wrap, each with its
// morphemes, their values and its own values under it, and the sentence's
// values follow. Language data is in the text face, glosses as the Analyze
// grid sets them.

import { useState } from 'react';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover';
import { Button } from '@ui/components/ui/button';
import { TYPE } from '@ui/lib/typeScale.js';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { glossSmallCaps } from '@ui/domain/glossCase.js';
import { openingSentence, previewSentence } from '@/import/elan/preview.js';

// The lines under a word, top to bottom, by what each line is of.
const LINE_ORDER = ['orthography', 'morphemes', 'morpheme', 'word'];
const LINE_LOOK = {
  orthography: 'text-sm text-muted-foreground',
  morphemes: 'text-sm',
  morpheme: 'text-sm',
  word: 'text-sm text-muted-foreground',
};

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

// The heading, with what the preview is behind an info icon, as the
// assistant's notice is (AssistantDisclosure.jsx).
const Heading = ({ children }) => (
  <span className="flex items-center gap-1">
    <h2 className={TYPE.card}>{children}</h2>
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
        {t(
          'This is how one sentence of your files will look in Plaid with the choices made so far. It changes as you answer, and the arrows show other sentences. Nothing is imported until you press Import.',
        )}
      </PopoverContent>
    </Popover>
  </span>
);

/**
 * @param build  what the answers so far build (sessionBuild)
 * @param docId  the document shown (its .eaf's name), the first unless given
 */
export const ElanWizardPreview = ({ build, docId = null }) => {
  // Null until the pager moves: the opening sentence (openingSentence).
  const [at, setAt] = useState(null);
  const doc = build?.documents?.find((d) => d.id === docId) ?? build?.documents?.[0];
  const count = doc?.sentences?.length ?? 0;
  // A change of answer can shorten the document under the counter.
  const index = Math.min(at ?? openingSentence(doc), Math.max(0, count - 1));
  const shown = count ? previewSentence(doc, index) : null;
  if (!shown) {
    return (
      <>
        <Heading>{t('Preview')}</Heading>
        <p className="mt-2 text-sm text-muted-foreground">{t('Nothing yet.')}</p>
      </>
    );
  }
  const lines = LINE_ORDER.flatMap((kind) => shown.rows.filter((r) => r.kind === kind));

  return (
    <section aria-label={t('Preview')} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Heading>{t('Preview')}</Heading>
        {count > 1 && (
          <span className="ms-auto flex items-center gap-1.5">
            <span className="text-xs tabular-nums text-muted-foreground">
              {t('Sentence {i} of {n}', { i: index + 1, n: count })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7"
              aria-label={t('Previous sentence')}
              disabled={index === 0}
              onClick={() => setAt(index - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7"
              aria-label={t('Next sentence')}
              disabled={index === count - 1}
              onClick={() => setAt(index + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </span>
        )}
      </div>
      {/* The sentence's own text, where it is not just its words: read from
          the tier, with what the words leave out. */}
      {shown.words.length > 0 && shown.text !== shown.words.join(' ') && (
        <p className="font-text" dir="auto">
          {shown.text}
        </p>
      )}
      {shown.words.length > 0 ? (
        <ol className="flex flex-wrap gap-x-4 gap-y-3 font-text" dir="auto">
          {shown.words.map((word, i) => (
            <li key={i} className="flex flex-col leading-snug">
              <span className="text-base font-medium">{word}</span>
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
                    {!value ? (
                      ' '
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
            <div key={name} className="flex items-baseline gap-2">
              <dt className="shrink-0 text-xs text-muted-foreground">{name}</dt>
              <dd className="min-w-0 font-text" dir="auto">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {build.documents.length > 1 && <p className="text-xs text-muted-foreground">{doc.name}</p>}
    </section>
  );
};

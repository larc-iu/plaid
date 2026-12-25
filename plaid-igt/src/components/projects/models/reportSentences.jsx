// The held-out sentences and segments of a training's report (TrainingPage),
// one card each: its place in the list and in its document, then the model's
// answer beside the checked one.
import { Link } from 'react-router-dom';
import { detectDirection } from '@ui/domain/textDirection.js';
import { cn } from '@ui/lib/utils.js';
import { t, tc } from '@ui/lib/i18n.js';
import { APP_ROUTES } from '@/appRoutes';
import { alignedGlosses, characterDiff } from '@/domain/trainedModelReports';
import { scoreName, scoreValue } from './labels.js';

// A card: its number in the list, a link `to` its place in its document (none
// without one), and its score by `metric` where it has one. `rest` names the
// card, data-sentence or data-segment.
const ReportCard = ({ n, to, place, metric, score = null, scoreId, children, ...rest }) => (
  <li className="rounded-md border bg-card px-3 py-2 text-sm" {...rest}>
    <div className="mb-1 flex items-baseline gap-2 text-xs">
      <span className="tabular-nums text-muted-foreground">{n}</span>
      {to && (
        <Link to={to} className="underline underline-offset-2" dir="auto">
          {place}
        </Link>
      )}
      {score !== null && (
        <span className="ms-auto tabular-nums text-muted-foreground" data-testid={scoreId}>
          {scoreName(metric)} {scoreValue(score, metric)}
        </span>
      )}
    </div>
    {children}
  </li>
);

// The link and place of a sentence's card: the document and the sentence's
// number there, or the document alone in a report without it.
const sentencePlace = (sentence, projectId, docName) => ({
  to:
    sentence.documentId && APP_ROUTES.sentence(projectId, sentence.documentId, sentence.sentenceId),
  place: sentence.position
    ? t('{document}, sentence {n, number}', {
        document: docName || t('Document'),
        n: sentence.position,
      })
    : docName || t('Document'),
});

// What the model proposed, or "No analysis" in italic where it proposed
// nothing: gray, or red on a wrong word like the rest of its model lines.
export const Analysis = ({ a, part, wrong = false }) =>
  a ? (
    <span dir="auto">{a[part]}</span>
  ) : part === 'morphemes' ? (
    <span className={cn('italic', wrong ? 'text-destructive' : 'text-muted-foreground')}>
      {t('No analysis')}
    </span>
  ) : null;

// A time in a recording as the Media tab shows a segment's: minutes and
// seconds to a tenth.
const clock = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = (seconds - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
};

// How a changed run reads, as a diff does: on the correct line, what the
// model left out, red; on the model's line, what it added, green. A replaced
// character is both. Each has its own underline and words for a screen
// reader, so colour is never the only cue, and a background, so a space
// shows. Red text on its tint takes the strong red, as every diff in the app
// does: the plain one falls near 4.5:1 there.
const CHANGES = {
  'left-out': {
    className:
      'rounded-[2px] bg-destructive/15 text-destructive-strong underline decoration-dotted underline-offset-2',
    label: () => t('left out'),
  },
  added: {
    className:
      'rounded-[2px] bg-success/15 text-success-foreground underline decoration-solid underline-offset-2',
    label: () => t('added'),
  },
};

// A text with the runs that differ from the other text marked as `kind`.
const Marked = ({ runs, kind }) =>
  runs.map((r, i) =>
    r.changed ? (
      <mark
        key={i}
        className={CHANGES[kind].className}
        title={CHANGES[kind].label()}
        data-changed={kind}
      >
        {r.text}
        <span className="sr-only"> ({CHANGES[kind].label()})</span>
      </mark>
    ) : (
      <span key={i}>{r.text}</span>
    ),
  );

export const SpeechSegment = ({ n, segment, projectId, docName, ignoreCase }) => {
  const diff = segment.prediction
    ? characterDiff(segment.reference, segment.prediction, ignoreCase)
    : null;
  const cer = ignoreCase ? segment.cerIgnoringCase : segment.cer;
  const times =
    segment.start !== null && segment.end !== null
      ? `${clock(segment.start)}–${clock(segment.end)}`
      : null;
  return (
    <ReportCard
      data-segment={n}
      n={n}
      to={segment.documentId && APP_ROUTES.media(projectId, segment.documentId)}
      place={
        times
          ? t('{document}, {times}', { document: docName || t('Document'), times })
          : docName || t('Document')
      }
      metric="cer"
      score={cer}
      scoreId="segment-cer"
    >
      <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-0.5">
        <div className="contents" data-part="reference">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Correct')}</dt>
          <dd className="font-text" dir="auto">
            {diff ? <Marked runs={diff.reference} kind="left-out" /> : segment.reference}
          </dd>
        </div>
        <div className="contents" data-part="prediction">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Model')}</dt>
          <dd className="font-text" dir="auto">
            {segment.prediction ? (
              diff ? (
                <Marked runs={diff.prediction} kind="added" />
              ) : (
                segment.prediction
              )
            ) : (
              <span className="italic text-muted-foreground">{t('No transcription')}</span>
            )}
          </dd>
        </div>
      </dl>
    </ReportCard>
  );
};

// One held-out sentence of a translation report: its place in the list, its
// document and number there (a link to the sentence), then the sentence as
// the model read it, each word over its gloss where the two pair up, the
// checked translation, the model's and the sentence's chrF. No colour: a
// translation is not simply right or wrong.
export const TranslationSentence = ({ n, sentence, projectId, docName }) => {
  const columns = alignedGlosses(sentence.source, sentence.glosses);
  const rows = [
    ...(columns ? [] : [[t('Sentence'), sentence.source, 'source']]),
    // In French a bare "correct" reads oddly over a translation.
    [tc('translation', 'Correct'), sentence.reference, 'reference'],
  ];
  return (
    <ReportCard
      data-sentence={n}
      n={n}
      {...sentencePlace(sentence, projectId, docName)}
      metric="chrf"
      score={sentence.chrf}
      scoreId="sentence-chrf"
    >
      <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-0.5">
        {columns && <GlossedWords columns={columns} />}
        {rows.map(([label, value, part]) => (
          <div key={part} className="contents" data-part={part}>
            <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
            <dd className="font-text" dir="auto">
              {value}
            </dd>
          </div>
        ))}
        <div className="contents" data-part="prediction">
          <dt className="text-xs leading-5 text-muted-foreground">{t('Model')}</dt>
          <dd className="font-text" dir="auto">
            {sentence.prediction || (
              <span className="italic text-muted-foreground">{t('No translation')}</span>
            )}
          </dd>
        </div>
      </dl>
    </ReportCard>
  );
};

const ROW = 'block h-5 whitespace-nowrap leading-5';
// A sentence's word columns wrap as the Analyze tab's do: the labels are the
// first column of one wrapping row, so they show once, beside the first line,
// and the row's start padding, which the labels take back, indents every
// line after it. Logical sides, so a right-to-left sentence indents on the
// right.
const COLUMNS = 'flex flex-wrap ps-3.5';
const LABELS = '-ms-3.5 shrink-0 text-xs text-muted-foreground';

// A sentence's words, each over its gloss, in the gloss report's columns,
// wrapping in the sentence's own direction. It spans the sentence's whole
// list, its label column as wide as the list's.
const GlossedWords = ({ columns }) => (
  <div
    className={cn(COLUMNS, 'col-span-2 gap-x-3 gap-y-2 font-text')}
    dir={detectDirection(columns.map((c) => c.word).join(' '))}
    data-part="source"
    data-testid="glossed-words"
  >
    <div className={cn(LABELS, 'w-20')}>
      <span className={ROW}>{t('Sentence')}</span>
    </div>
    {columns.map((c, i) => (
      <div key={i}>
        <span className={ROW} dir="auto">
          {c.word}
        </span>
        <span className={cn(ROW, 'text-muted-foreground')} dir="auto">
          {c.gloss}
        </span>
      </div>
    ))}
  </div>
);

// A value as a tag report shows it, or "No value" in italic: gray, or red
// on a wrong word like the rest of its model line.
export const Value = ({ v, wrong = false }) =>
  v ? (
    <span dir="auto">{v}</span>
  ) : (
    <span className={cn('italic', wrong ? 'text-destructive' : 'text-muted-foreground')}>
      {t('No value')}
    </span>
  );

// One held-out sentence of a tag report: as a gloss report's, each word or
// morpheme over its correct value and the model's, the model's marked where
// it differs.
export const TagSentence = ({ n, sentence, projectId, docName }) => {
  const dir = detectDirection(sentence.words.map((w) => w.form).join(' '));
  return (
    <ReportCard data-sentence={n} n={n} {...sentencePlace(sentence, projectId, docName)}>
      <div className={cn(COLUMNS, 'gap-x-4 gap-y-3')} dir={dir} data-line>
        <div className={LABELS} aria-hidden>
          <span className={ROW} />
          <span className={ROW}>{t('Correct')}</span>
          <span className={ROW}>{t('Model')}</span>
        </div>
        {sentence.words.map((w, i) => {
          const wrong = !w.correct;
          return (
            <div key={i} className="font-text" data-wrong={wrong ? '' : undefined}>
              <span className={cn(ROW, 'font-semibold')} dir="auto">
                {w.form}
                {wrong && <span className="sr-only"> {t('wrong')}</span>}
              </span>
              <span className={ROW}>
                <Value v={w.expected} />
              </span>
              <span
                className={cn(
                  ROW,
                  wrong
                    ? 'text-destructive underline decoration-dotted underline-offset-2'
                    : 'text-muted-foreground',
                )}
                data-differs={wrong ? '' : undefined}
              >
                <Value v={w.predicted} wrong={wrong} />
              </span>
            </div>
          );
        })}
      </div>
    </ReportCard>
  );
};

// One held-out sentence: its place in the list, its document (a link to the
// sentence there), and its words in columns, the correct analysis over the
// model's, labelled once (COLUMNS). Of a wrong word's model lines, the one
// that differs from the correct line is marked, the one mark on the grid.
export const ReportSentence = ({ n, sentence, projectId, docName }) => {
  const dir = detectDirection(sentence.words.map((w) => w.form).join(' '));
  return (
    <ReportCard data-sentence={n} n={n} {...sentencePlace(sentence, projectId, docName)}>
      <div className={cn(COLUMNS, 'gap-x-4 gap-y-3')} dir={dir} data-line>
        <div className={LABELS} aria-hidden>
          <span className={ROW} />
          <span className={ROW}>{t('Correct')}</span>
          <span className={ROW} />
          <span className={ROW}>{t('Model')}</span>
          <span className={ROW} />
        </div>
        {sentence.words.map((w, i) => {
          const wrong = !w.correct;
          // Only the tier that differs from the correct one is marked: red,
          // dotted underline and words for a screen reader.
          const differs = (part) =>
            wrong && (!w.predicted || w.predicted[part] !== w.expected?.[part]);
          const model = (part) =>
            differs(part)
              ? 'text-destructive underline decoration-dotted underline-offset-2'
              : 'text-muted-foreground';
          return (
            <div key={i} className="font-text" data-wrong={wrong ? '' : undefined}>
              <span className={cn(ROW, 'font-semibold')} dir="auto">
                {w.form}
                {wrong && <span className="sr-only"> {t('wrong')}</span>}
              </span>
              <span className={ROW}>
                <Analysis a={w.expected} part="morphemes" />
              </span>
              <span className={cn(ROW, 'text-muted-foreground')}>
                <Analysis a={w.expected} part="glosses" />
              </span>
              {['morphemes', 'glosses'].map((part) => (
                <span
                  key={part}
                  className={cn(ROW, model(part))}
                  data-differs={differs(part) ? '' : undefined}
                  title={differs(part) ? t('Differs from the correct analysis') : undefined}
                >
                  <Analysis a={w.predicted} part={part} wrong={differs(part)} />
                  {differs(part) && (
                    <span className="sr-only"> ({t('Differs from the correct analysis')})</span>
                  )}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </ReportCard>
  );
};

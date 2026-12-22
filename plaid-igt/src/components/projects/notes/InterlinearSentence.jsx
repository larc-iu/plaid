import { cn } from '@ui/lib/utils';
import { detectDirection } from '@ui/domain/textDirection.js';
import { boundByPieces, glossSmallCaps } from '@/domain/tagsets.js';
import { wordCells } from '@/domain/igtExport';
import { translationFieldOf } from '@/domain/sentenceRole.js';

// One line of a word's column. A line some word of the sentence fills in is
// there for every word, so the columns stay level.
const Line = ({ field, className, children }) => (
  <span title={field} className={cn('block min-h-[1.25rem] font-text leading-5', className)}>
    {children}
  </span>
);

const Gloss = ({ value, pieces }) =>
  glossSmallCaps(value, pieces ? { bound: boundByPieces(pieces) } : undefined).map((p, i) =>
    p.smallCaps ? (
      <span key={i} className="plaid-sc">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );

/**
 * A sentence as interlinear text, its words wrapping with their glosses under
 * them: the word in its morphemes, a line a filled-in field, and the free
 * translation. `fields` is noteFields()'s, the ones "Copy as IGT" writes.
 * `matched` holds the ids of the tokens to mark.
 */
export const InterlinearSentence = ({ sentence, fields, matched }) => {
  const cells = (sentence.pieces || []).flatMap((piece) => {
    if (piece.type === 'token') {
      const hit = matched?.has(piece.id) || (piece.morphemes || []).some((m) => matched?.has(m.id));
      return [{ ...wordCells(piece, fields), hit }];
    }
    const text = (piece.content ?? '').trim();
    return text ? [{ surface: text, segmented: text, morphLines: [], wordLines: [] }] : [];
  });
  // The fields with a value on some word, each with its place in a column.
  const filled = (names, lines) =>
    names.map((name, at) => ({ name, at })).filter(({ at }) => cells.some((c) => c[lines][at]));
  const morphLines = filled(fields.morphFields, 'morphLines');
  const wordLines = filled(fields.wordFields, 'wordLines');
  const translation = translationFieldOf(fields.translationFields, sentence.annotations);
  const dir = detectDirection(cells.map((c) => c.surface).join(' '));
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <div dir={dir} className="flex w-fit max-w-full flex-wrap gap-x-3 gap-y-1.5">
        {cells.map((c, i) => (
          <span key={i} className="max-w-full">
            <Line>
              <span className={cn(c.hit && 'rounded-sm bg-highlight px-0.5')}>
                {fields.wordLine === 'surface' ? c.surface : c.segmented}
              </span>
            </Line>
            {morphLines.map(({ name, at }) => (
              <Line key={name} field={name} className="text-xs text-muted-foreground">
                <Gloss value={c.morphLines[at] ?? ''} pieces={c.morphPieces?.[at]} />
              </Line>
            ))}
            {wordLines.map(({ name, at }) => (
              <Line key={name} field={name} className="text-xs text-muted-foreground">
                <Gloss value={c.wordLines[at] ?? ''} />
              </Line>
            ))}
          </span>
        ))}
      </div>
      {translation && (
        <p dir="auto" className="font-text text-muted-foreground">
          ‘{sentence.annotations[translation].value}’
        </p>
      )}
    </div>
  );
};

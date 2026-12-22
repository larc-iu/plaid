import { memo } from 'react';
import { MARK_CLASS } from '@ui/components/shared/markParts.jsx';
import { cliticSideOfJoint, equalsBefore, joinerBetween } from '@/domain/affixMarkers.js';
import { columnUnits } from '@/domain/columnUnits.js';
import { morphFormOf } from '@/domain/igtExport.js';
import { translationFieldOf } from '@/domain/sentenceRole.js';
import { glossSmallCaps, morphemeGlossReading } from '@/domain/tagsets.js';

const FORM = 'block min-h-[1.25rem] text-sm leading-5';
const VALUE = 'block min-h-[1.25rem] text-xs leading-5 text-muted-foreground';
// The padding of the highlight stands out of the column, so the word stays
// level with the lines under it.
const WORD_HIT = `${MARK_CLASS} -ms-0.5`;
// No padding: it would cover the joint beside a morpheme.
const HIT = 'rounded-sm bg-highlight text-foreground';

const glossed = (value, reading) =>
  glossSmallCaps(value, reading).map((p, i) =>
    p.smallCaps ? (
      <span key={i} className="plaid-sc">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );

// One line of a column, there for every column so that they stay level. The
// line runs the way the sentence does and the value its own way.
const Line = ({ field, look, hit, before, after, children }) => (
  <span title={field} className={look}>
    {children && (
      <>
        {before}
        <bdi className={hit ? HIT : undefined}>{children}</bdi>
        {after}
      </>
    )}
  </span>
);

const Morphemes = ({ word, rows, matched }) => {
  const morphemes = word.morphemes || [];
  const forms = morphemes.map(morphFormOf);
  // A row's value for each morpheme, with the joint on its side of the
  // boundary: before the second of the two, or after a proclitic.
  const line = (values) => {
    const joint = (i) =>
      i > 0 && i < morphemes.length
        ? joinerBetween(
            { text: values[i - 1], morphType: morphemes[i - 1].morphType },
            {
              text: values[i],
              morphType: morphemes[i].morphType,
              equalsBefore: equalsBefore(morphemes[i].metadata),
            },
          )
        : '';
    const onLeft = (i) =>
      cliticSideOfJoint(morphemes[i - 1]?.morphType, morphemes[i]?.morphType) === 'left';
    return values.map((value, i) => ({
      value,
      before: onLeft(i) ? '' : joint(i),
      after: onLeft(i + 1) ? joint(i + 1) : '',
    }));
  };
  const formLine = line(forms);
  const fieldLines = rows.morphFields.map((name) => ({
    name,
    cells: line(morphemes.map((m) => m.annotations?.[name]?.value ?? '')),
  }));
  return (
    <span className="flex">
      {morphemes.map((m, i) => {
        const asked = matched?.get(m.id);
        return (
          <span key={m.id} className="min-w-0">
            <Line look={FORM} hit={asked} {...formLine[i]}>
              {forms[i]}
            </Line>
            {fieldLines.map(({ name, cells }) => (
              <Line key={name} field={name} look={VALUE} hit={asked?.has(name)} {...cells[i]}>
                {cells[i].value &&
                  glossed(
                    cells[i].value,
                    morphemeGlossReading(
                      morphemes.map((x, k) => ({
                        morphType: x.morphType,
                        form: forms[k],
                        gloss: cells[k].value,
                      })),
                      i,
                    ),
                  )}
              </Line>
            ))}
          </span>
        );
      })}
    </span>
  );
};

// Text no word covers, such as punctuation, set beside its word as written.
const Gaps = ({ pieces }) =>
  pieces.length > 0 && (
    <span className="text-muted-foreground">
      {pieces
        .map((p) => p.content)
        .join('')
        .trimEnd()}
    </span>
  );

const Word = ({ unit: { token: word, before, after }, rows, matched }) => {
  const asked = matched?.get(word.id);
  const hit = asked || (word.morphemes || []).some((m) => matched?.has(m.id));
  return (
    <span className="max-w-full">
      <span className={FORM}>
        <Gaps pieces={before} />
        {hit ? <mark className={WORD_HIT}>{word.content}</mark> : word.content}
        <Gaps pieces={after} />
      </span>
      {rows.orthographies.map((name) => (
        <Line key={name} field={name} look={VALUE}>
          {word.orthographies?.[name]}
        </Line>
      ))}
      {rows.morphemes && <Morphemes word={word} rows={rows} matched={matched} />}
      {rows.wordFields.map((name) => (
        <Line key={name} field={name} look={VALUE} hit={asked?.has(name)}>
          {word.annotations?.[name]?.value && glossed(word.annotations[name].value)}
        </Line>
      ))}
    </span>
  );
};

/**
 * A sentence as interlinear text, read only: a column per word, wrapping, with
 * the word, its spellings, its morphemes with their fields under each, and the
 * word's own fields, then the sentence's fields under them all.
 *
 * `fields` is interlinearFields()'s. A row no word of the sentence fills is
 * left out, and so are the morphemes of a sentence nobody has divided. `dir`
 * is the document's direction. `matched` is matchedIn()'s: the words and
 * morphemes in it are highlighted, with the fields the search named.
 */
export const InterlinearSentence = memo(({ sentence, fields, dir, matched }) => {
  const words = sentence.tokens || [];
  const morphemes = words.flatMap((w) => w.morphemes || []);
  const filled = (names, on) => names.filter((n) => on.some((x) => x.annotations?.[n]?.value));
  const rows = {
    orthographies: fields.orthographies.filter((n) => words.some((w) => w.orthographies?.[n])),
    morphemes: fields.morphemes && morphemes.some((m) => !m.virtual),
    morphFields: filled(fields.morphFields, morphemes),
    wordFields: filled(fields.wordFields, words),
  };
  const translation = translationFieldOf(fields.translationFields, sentence.annotations);
  return (
    <div dir={dir} className="flex min-w-0 flex-1 flex-col items-start gap-1 font-text">
      <div className="flex max-w-full flex-wrap gap-x-4 gap-y-2 [overflow-wrap:anywhere]">
        {columnUnits(sentence.pieces).map((unit, i) =>
          unit.token ? (
            <Word key={unit.token.id} unit={unit} rows={rows} matched={matched} />
          ) : (
            <span key={i} className={FORM}>
              <Gaps pieces={unit.before} />
            </span>
          ),
        )}
      </div>
      {filled(fields.sentFields, [sentence]).map((name) => {
        const { value } = sentence.annotations[name];
        return (
          <p key={name} title={name} className="max-w-full text-sm text-muted-foreground">
            {name === translation ? (
              <bdi>‘{value}’</bdi>
            ) : (
              <>
                <bdi className="font-sans text-xs">{name}: </bdi>
                <bdi>{value}</bdi>
              </>
            )}
          </p>
        );
      })}
    </div>
  );
});
InterlinearSentence.displayName = 'InterlinearSentence';

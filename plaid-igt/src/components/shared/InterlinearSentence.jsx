import { Fragment, memo } from 'react';
import { MARK_CLASS } from '@ui/components/shared/markParts.jsx';
import { joinerBetween } from '@/domain/affixMarkers.js';
import { columnUnits } from '@/domain/columnUnits.js';
import { morphFormOf } from '@/domain/igtExport.js';
import { jointSide, piecesInOrder } from '@/domain/wordPieces.js';
import { ENTRY, entryNumber, linkedEntries } from '@/domain/linkedEntries.js';
import { shownWordLink } from '@/domain/wordLink.js';
import { translationFieldOf } from '@/domain/sentenceRole.js';
import { glossSmallCaps, morphemeGlossReading } from '@/domain/tagsets.js';
import { elementsOfWord } from './marking.js';
import { FormLabel } from '@/components/vocabularies/FormLabel.jsx';
import { t } from '@ui/lib/i18n.js';

// Every line is as tall as every other, so a row runs level through the labels
// and all the words.
const FORM = 'block h-5 text-sm leading-5';
const VALUE = 'block h-5 text-xs leading-5 text-muted-foreground';
// The padding of the highlight stands out of the column, so the word stays
// level with the lines under it.
const WORD_HIT = `${MARK_CLASS} -ms-0.5`;
// No padding: it would cover the joint beside a morpheme.
const HIT = 'rounded-sm bg-highlight text-foreground';
// An empty value the search asked for has no text to highlight.
const EMPTY_HIT = `${HIT} inline-block h-4 w-3 align-middle`;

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
// line runs the way the sentence does and the value its own way. `hit` is the
// elements of the pattern that its value matched, if any.
const Line = ({ field, look, hit, marking, before, after, children }) => (
  <span title={field} className={look}>
    {children ? (
      <>
        {before}
        <bdi className={hit ? HIT : undefined} {...(hit && marking?.look(hit, field))}>
          {children}
        </bdi>
        {after}
      </>
    ) : (
      hit && <span className={EMPTY_HIT} {...marking?.look(hit, field)} />
    )}
  </span>
);

// The name of a row, at the start of the sentence. Not part of a selection.
// Its face sits two pixels higher in a line than the text's.
const Label = ({ children }) => (
  <span
    title={children}
    className="flex h-5 select-none font-sans text-xs leading-5 text-muted-foreground"
  >
    <span dir="auto" className="relative top-0.5 min-w-0 truncate">
      {children}
    </span>
  </span>
);

// The entries a word or morpheme is linked to, on one line, each with the
// number it has now and highlighted by itself. `asked` is a mark's `entries`.
const EntryLine = ({ entries, asked, marking, look = VALUE }) => (
  <Line field={t('Entry')} look={look} hit={!entries.length && asked?.get(ENTRY)} marking={marking}>
    {entries.length > 0 &&
      entries.map((e, i) => {
        const hit = asked?.get(e.id);
        return (
          <Fragment key={i}>
            {i > 0 && ' · '}
            <span
              data-entry={e.id}
              className={hit ? HIT : undefined}
              {...(hit && marking?.look(hit, t('Entry')))}
            >
              <FormLabel form={e.form} index={e.number} />
            </span>
          </Fragment>
        );
      })}
  </Line>
);

const Morphemes = ({ word, rows, matched, marking }) => {
  const morphemes = word.morphemes || [];
  const forms = morphemes.map(morphFormOf);
  // One column for every piece, as said: one a morpheme, but for a morpheme in
  // several pieces, whose values stand under each of them.
  const pieces = piecesInOrder(morphemes);
  // A row's value for each piece, with the joint on its side of the
  // boundary: before the second of the two, or after a proclitic.
  const line = (values) => {
    const joint = (i) =>
      i > 0 && i < pieces.length
        ? joinerBetween(
            { ...pieces[i - 1], text: values[i - 1] },
            { ...pieces[i], text: values[i] },
          )
        : '';
    const onLeft = (i) => jointSide(pieces[i - 1], pieces[i]) === 'left';
    return values.map((value, i) => ({
      value,
      before: onLeft(i) ? '' : joint(i),
      after: onLeft(i + 1) ? joint(i + 1) : '',
    }));
  };
  const formLine = line(pieces.map((p) => p.text));
  const entries = rows.morphEntries && morphemes.map(rows.entriesOf);
  const fieldLines = rows.morphFields.map((name) => ({
    name,
    cells: line(pieces.map(({ m }) => m.annotations?.[name]?.value ?? '')),
  }));
  return (
    <span className="flex">
      {pieces.map(({ m, morpheme, piece, text }, i) => {
        const asked = matched?.get(m.id);
        return (
          <span key={`${m.id}:${piece}`} data-morpheme={m.id}>
            <Line look={FORM} hit={asked?.elements} marking={marking} {...formLine[i]}>
              {text}
            </Line>
            {/* Set apart by space: a joint is no part of an entry. It stands under
                the first piece alone, as its link does in Analyze. */}
            {entries && (
              <EntryLine
                entries={piece ? [] : entries[morpheme]}
                asked={piece ? undefined : asked?.entries}
                marking={marking}
                look={i < pieces.length - 1 ? `${VALUE} pe-1.5` : VALUE}
              />
            )}
            {fieldLines.map(({ name, cells }) => (
              <Line
                key={name}
                field={name}
                look={VALUE}
                hit={asked?.fields.get(name)}
                marking={marking}
                {...cells[i]}
              >
                {cells[i].value &&
                  glossed(
                    cells[i].value,
                    morphemeGlossReading(
                      morphemes.map((x, k) => ({
                        morphType: x.morphType,
                        form: forms[k],
                        gloss: x.annotations?.[name]?.value ?? '',
                      })),
                      morpheme,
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

const Word = ({ unit: { token: word, before, after }, rows, matched, marking }) => {
  const asked = matched?.get(word.id);
  const hit = elementsOfWord(word, matched, marking);
  return (
    <span data-word={word.id}>
      <span className={FORM}>
        <Gaps pieces={before} />
        {hit ? (
          <mark className={WORD_HIT} {...marking?.look(hit)}>
            {word.content}
          </mark>
        ) : (
          word.content
        )}
        <Gaps pieces={after} />
      </span>
      {rows.wordEntries && <EntryLine {...rows.entriesOfWord(word)} marking={marking} />}
      {rows.orthographies.map((name) => (
        <Line key={name} field={name} look={VALUE}>
          {word.orthographies?.[name]}
        </Line>
      ))}
      {rows.wordFields.map((name) => (
        <Line key={name} field={name} look={VALUE} hit={asked?.fields.get(name)} marking={marking}>
          {word.annotations?.[name]?.value && glossed(word.annotations[name].value)}
        </Line>
      ))}
      {rows.morphemes && <Morphemes word={word} rows={rows} matched={matched} marking={marking} />}
    </span>
  );
};

/**
 * A sentence as interlinear text, read only, in the rows Analyze has and in
 * their order: a column per word, wrapping, with the word, its spellings, its
 * own fields and its morphemes with their fields under each, then the
 * sentence's fields. The rows are named once, at the start.
 *
 * `fields` is interlinearFields()'s. A row no word of the sentence fills is
 * left out, unless the search asked for it, and so are the morphemes of a
 * sentence nobody has divided. `dir` is the document's direction. `matched` is
 * matchesOf()'s: the words and morphemes in it are highlighted, with the
 * fields the search named, in the colours of `marking` (markingOf) when there is
 * one. `lexicons`, the document's vocabularies, is given by
 * a search that asked about entries: the entry of each word and morpheme then
 * has its row, as in Analyze. A word's column has its id in `data-word` and a
 * morpheme's in `data-morpheme`.
 */
export const InterlinearSentence = memo((props) => {
  const { sentence, fields, dir, matched, marking = null, lexicons = null } = props;
  const words = sentence.tokens || [];
  const morphemes = words.flatMap((w) => w.morphemes || []);
  const filled = (names, on) =>
    names.filter((n) =>
      on.some((x) => x.annotations?.[n]?.value || matched?.get(x.id)?.fields.has(n)),
    );
  const entriesOf = (token) =>
    linkedEntries(sentence, token).map((e) => ({ ...e, number: entryNumber(lexicons, e) }));
  // With morphemes off, a link on a word's only morpheme is the word's, as in
  // Analyze.
  const entriesOfWord = (word) => {
    const { tokenId, vocabItem } = shownWordLink(word, fields.morphemes);
    const asked = [word.id, tokenId].flatMap((id) => [...(matched?.get(id)?.entries ?? [])]);
    return { entries: entriesOf({ ...word, vocabItem }), asked: new Map(asked) };
  };
  const shows = ({ entries, asked }) => entries.length > 0 || Boolean(asked?.has(ENTRY));
  const rows = {
    entriesOf,
    entriesOfWord,
    wordEntries: lexicons && words.some((w) => shows(entriesOfWord(w))),
    morphEntries:
      lexicons &&
      morphemes.some((m) => shows({ entries: entriesOf(m), asked: matched?.get(m.id)?.entries })),
    orthographies: fields.orthographies.filter((n) => words.some((w) => w.orthographies?.[n])),
    wordFields: filled(fields.wordFields, words),
    morphemes: fields.morphemes && morphemes.some((m) => !m.virtual),
    morphFields: filled(fields.morphFields, morphemes),
  };
  const translation = translationFieldOf(fields.translationFields, sentence.annotations);
  return (
    <div
      dir={dir}
      data-interlinear
      className="grid min-w-0 flex-1 grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-1 font-text sm:grid-cols-[6rem_minmax(0,1fr)]"
    >
      <div data-labels>
        <Label>{t('Baseline')}</Label>
        {rows.wordEntries && <Label>{t('Entry')}</Label>}
        {[...rows.orthographies, ...rows.wordFields].map((name, i) => (
          <Label key={i}>{name}</Label>
        ))}
        {rows.morphemes &&
          [t('Morphemes'), ...(rows.morphEntries ? [t('Entry')] : []), ...rows.morphFields].map(
            (name, i) => <Label key={i}>{name}</Label>,
          )}
      </div>
      {/* A column wider than the block scrolls, as in Analyze: broken over two
          lines it would put its rows out of line with the others'. */}
      <div
        data-words
        className="flex flex-wrap gap-x-4 gap-y-3 overflow-x-auto overflow-y-hidden whitespace-nowrap ps-0.5 [scrollbar-width:thin]"
      >
        {columnUnits(sentence.pieces).map((unit, i) =>
          unit.token ? (
            <Word key={unit.token.id} unit={unit} rows={rows} matched={matched} marking={marking} />
          ) : (
            <span key={i} data-word className={FORM}>
              <Gaps pieces={unit.before} />
            </span>
          ),
        )}
      </div>
      {filled(fields.sentFields, [sentence]).map((name) => {
        const value = sentence.annotations?.[name]?.value;
        const hit = matched?.get(sentence.id)?.fields.get(name);
        const look = hit && marking?.look(hit, name);
        return (
          <Fragment key={name}>
            <Label>{name}</Label>
            <p
              title={name}
              data-field={name}
              className="min-w-0 ps-0.5 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]"
            >
              {value ? (
                <bdi className={hit ? HIT : undefined} {...look}>
                  {name === translation ? `‘${value}’` : value}
                </bdi>
              ) : (
                <span className={EMPTY_HIT} {...look} />
              )}
            </p>
          </Fragment>
        );
      })}
    </div>
  );
});
InterlinearSentence.displayName = 'InterlinearSentence';

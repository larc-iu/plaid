import React from 'react';
import { glossSmallCaps } from '@ui/domain/glossCase.js';
import { t } from '@ui/lib/i18n.js';

// The read-only gloss line under one word (domain/interlinearRows.js): the
// lines on the word, then its morphemes as columns, each morpheme's form over
// its values, the way plaid-umr's word rows and plaid-igt's grid draw them.
// A word with no column of its own (a multi-word token's, a word on no token)
// gets an empty block of the same height, so the rows under it stay level.
//
// Nothing in it takes focus or a click: UD shows this analysis and never
// edits it. Each value takes its own direction (`dir="auto"`), and the
// morpheme columns run the way the sentence does, since they lay out in the
// sentence's mirrored block.
export const GlossCell = React.memo(({ gloss, wordIndex, height }) => {
  const style = { height: `${height}px`, minHeight: `${height}px` };
  if (wordIndex < 0) return <div className="gloss-cell" style={style} aria-hidden />;
  const wordLines = gloss.lines.filter((line) => line.kind === 'word');
  const morphemeLines = gloss.lines.filter((line) => line.kind !== 'word');
  const columns = Math.max(0, ...morphemeLines.map((line) => line.perWord[wordIndex].length));
  return (
    <div className="gloss-cell" style={style} data-gloss-word={wordIndex}>
      {wordLines.map((line, li) => (
        <span key={li} className="gloss-line" dir="auto" title={nameOf(line)}>
          <Gloss value={line.perWord[wordIndex].join(' ')} />
        </span>
      ))}
      {columns > 0 && (
        <div className="gloss-morphemes">
          {Array.from({ length: columns }, (_, ci) => (
            <React.Fragment key={ci}>
              {ci > 0 && (
                <span className="gloss-joiner" aria-hidden>
                  {gloss.joiners[wordIndex]?.[ci] || '-'}
                </span>
              )}
              <div className="gloss-morpheme">
                {morphemeLines.map((line, li) => {
                  const values = line.perWord[wordIndex];
                  return (
                    <span
                      key={li}
                      className={`gloss-line${line.kind === 'forms' ? ' gloss-line--form' : ''}`}
                      dir="auto"
                      title={nameOf(line)}
                    >
                      {line.kind === 'forms' ? (
                        (values[ci] ?? '')
                      ) : (
                        <Gloss
                          value={values[ci] ?? ''}
                          reading={{ beside: values.filter((_, cj) => cj !== ci) }}
                        />
                      )}
                    </span>
                  );
                })}
              </div>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
});

// A line is named by its layer, as the project named it, and the forms by
// what they are.
const nameOf = (line) => (line.kind === 'forms' ? t('Morphemes') : line.layer?.name);

// A gloss as print sets it, each grammatical tag in small caps
// (glossSmallCaps), as plaid-igt and plaid-umr show one. `reading` reads a
// morpheme's gloss beside the word's other morpheme glosses.
const Gloss = ({ value, reading }) =>
  glossSmallCaps(value, reading).map((p, k) =>
    p.smallCaps ? (
      <span key={k} className="plaid-sc">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );

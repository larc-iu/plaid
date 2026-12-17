import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Check } from 'lucide-react';
import { provState, PROV_STATES } from '@larc-iu/plaid-client';
import { provCellTitle, provDoubtful, provMark } from '../../../utils/provenanceUi.js';
import { resolveColor } from '../../../utils/udVocab.js';
import { EditableCell } from './EditableCell.jsx';
import { FeaturesCell } from './FeaturesCell.jsx';
import { GlossCell } from './GlossCell.jsx';
import { useEditorSession } from './editorSession.js';
import { isEmptyMachineLemma } from '../../../domain/reviewTargets.js';
import { t } from '@ui/lib/i18n.js';

// One word's column: its form and its annotation cells.
const Column = React.memo(
  ({
    data,
    index,
    columnWidth,
    maxFeatures,
    getTabIndex,
    onNavigate,
    tokenRefs,
    lowerBandHeight = 0,
    mwtRow = false,
    mwt,
    gloss = null,
    showGloss = false,
    glossHeight = 0,
    relationInferred,
  }) => {
    const session = useEditorSession();
    const { isReadOnly, onConfirmTokens, onPrecedent, reviewable, visibleFields } = session;
    // Alt+Down asks what the project has said before about a word like this
    // one. Bound to THIS word once: an arrow function made in the render would
    // be a new prop every time, and the cells below are memoized on theirs.
    // LEMMA, XPOS and FEATS each have a precedent question of their own
    // (domain/precedent.js). UPOS has none, so it is given no gesture rather
    // than one that answers nothing.
    const askPrecedent = useMemo(
      () => (onPrecedent ? (field) => onPrecedent(field, data) : undefined),
      [onPrecedent, data],
    );

    // This word still has machine predictions a human hasn't reviewed (a span on
    // it, or its incoming dependency relation — confirmTokens covers both). When so, a
    // ✓ reveals while you're on THIS word — discoverable at the moment, teaching
    // the Ctrl+Enter shortcut (tooltip). Keyboard focus reveals it via CSS
    // (:focus-within); mouse reveal is JS with a short close-delay so the ✓
    // survives the trip up across the dependency tree's SVG (which otherwise drops
    // a pure-CSS column hover before you can reach it).
    // A lemma the assistant's discard emptied, still the machine's, holds
    // nothing to review: no mark on its cell, and no ✓ for it alone.
    const lemma = isEmptyMachineLemma(data.lemma) ? null : data.lemma;
    const wordInferred =
      relationInferred ||
      [data.form, lemma, data.xpos, data.upos, ...(data.feats || [])].some(
        (span) => !!span && reviewable(span.metadata),
      );
    const showCheck = !isReadOnly && onConfirmTokens && wordInferred;
    const [hoverShow, setHoverShow] = useState(false);
    const hideTimer = useRef(null);
    useEffect(
      () => () => {
        if (hideTimer.current) clearTimeout(hideTimer.current);
      },
      [],
    );
    const revealCheck = () => {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
      setHoverShow(true);
    };
    const hideCheckSoon = () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setHoverShow(false), 250);
    };

    return (
      <div
        className="token-column"
        style={{ width: `${columnWidth}px` }}
        onMouseEnter={showCheck ? revealCheck : undefined}
        onMouseLeave={showCheck ? hideCheckSoon : undefined}
      >
        {/* A native title rather than a tooltip primitive: there is one of these
            per word in a grid that runs to thousands, and every other affordance
            in the grid (each cell, the sentence-level Accept) explains itself the
            same way. */}
        {showCheck && (
          <button
            type="button"
            className="word-accept"
            data-show={hoverShow || undefined}
            tabIndex={-1}
            title={t("Accept this word's predictions (Ctrl/Cmd+Enter)")}
            aria-label={t("Accept this word's predictions")}
            onClick={() => onConfirmTokens([data.token.id])}
          >
            <Check width={12} height={12} />
          </button>
        )}
        {/* Token form (baseline). An unreviewed Form span (MWT components from
            the parser) gets the same marking as the cells. */}
        <div
          className={`token-form${provMark(data.form?.metadata) ? ` token-form--${provMark(data.form.metadata)}` : ''}${provDoubtful(data.form?.metadata, session.confidenceThreshold) ? ' token-form--doubtful' : ''}`}
          dir="auto"
          title={
            provState(data.form?.metadata) === PROV_STATES.HUMAN
              ? undefined
              : provCellTitle(t('Form'), data.form.metadata)
          }
          ref={(el) => {
            if (el) {
              tokenRefs.current.set(data.token.id, el);
            } else {
              tokenRefs.current.delete(data.token.id);
            }
          }}
        >
          {data.tokenForm}
        </div>

        {/* Room for the enhanced edges that hang under the words (EnhancedArcs,
            drawn over these spacers by the sentence row). */}
        {lowerBandHeight > 0 && (
          <div className="lower-band-spacer" style={{ height: lowerBandHeight }} aria-hidden />
        )}

        {/* The row that holds multi-word tokens' brackets, in every column of a
            sentence that has one. A token's bracket belongs to its first word
            and reaches across the rest, from the start of the first form to
            the end of the last, in whichever direction the sentence runs.
            Nothing in it takes focus, so the arrow keys never meet it, and a
            screen reader skips it: read in order, the label would follow the
            first word's form ("de del el"). */}
        {mwtRow && (
          <div className="mwt-row" aria-hidden>
            {mwt && (
              <div className="mwt-bracket" style={{ width: `${mwt.width}px` }}>
                <span className="mwt-bracket__form" dir="auto" title={t('Multi-word token')}>
                  {mwt.form}
                </span>
              </div>
            )}
          </div>
        )}

        {/* The read-only gloss line, in every column of a sentence that has
            one, and an empty row while it is hidden. Under the words and the
            brackets, clear of the band the enhanced edges hang in. */}
        {gloss &&
          (showGloss ? (
            <GlossCell gloss={gloss} wordIndex={gloss.columns[index]} height={glossHeight} />
          ) : (
            <div className="annotation-cell" />
          ))}

        {/* LEMMA */}
        {visibleFields.lemma ? (
          <div className="annotation-cell">
            <EditableCell
              value={data.lemma?.value}
              tokenId={data.token.id}
              tokenIndex={index}
              field="lemma"
              tokenForm={data.tokenForm}
              tabOrder={getTabIndex(index, 'lemma')}
              columnWidth={columnWidth}
              provMeta={lemma?.metadata}
              onNavigate={onNavigate}
              onPrecedent={askPrecedent}
            />
          </div>
        ) : (
          <div className="annotation-cell" />
        )}

        {/* XPOS */}
        {visibleFields.xpos ? (
          <div className="annotation-cell">
            <EditableCell
              value={data.xpos?.value}
              tokenId={data.token.id}
              tokenIndex={index}
              field="xpos"
              tokenForm={data.tokenForm}
              tabOrder={getTabIndex(index, 'xpos')}
              columnWidth={columnWidth}
              provMeta={data.xpos?.metadata}
              onNavigate={onNavigate}
              onPrecedent={askPrecedent}
            />
          </div>
        ) : (
          <div className="annotation-cell" />
        )}

        {/* UPOS */}
        {visibleFields.upos ? (
          <div className="annotation-cell">
            <EditableCell
              value={data.upos?.value}
              tokenId={data.token.id}
              tokenIndex={index}
              field="upos"
              tokenForm={data.tokenForm}
              tabOrder={getTabIndex(index, 'upos')}
              columnWidth={columnWidth}
              cellColor={
                data.upos?.value ? resolveColor(data.upos.value, session.colors?.upos) : undefined
              }
              provMeta={data.upos?.metadata}
              onNavigate={onNavigate}
            />
          </div>
        ) : (
          <div className="annotation-cell" />
        )}

        {/* FEATS */}
        {visibleFields.feats ? (
          <div
            className="features-cell"
            // Tall enough for the longest pill stack in the row, plus the
            // always-present chip input when editable.
            style={{ minHeight: `${Math.max(30, maxFeatures * 16 + (isReadOnly ? 8 : 26))}px` }}
          >
            <FeaturesCell
              feats={data.feats}
              spanIds={data.spanIds.features}
              tokenId={data.token.id}
              tokenIndex={index}
              tokenForm={data.tokenForm}
              tabOrder={getTabIndex(index, 'feats')}
              columnWidth={columnWidth}
              onNavigate={onNavigate}
              onPrecedent={askPrecedent}
            />
          </div>
        ) : (
          <div className="annotation-cell" />
        )}
      </div>
    );
  },
  // Every prop above is either a value or a reference the sentence row holds
  // steady, so the default shallow comparison is the whole rule. What used to
  // be a hand-written comparator was a second list of the document-wide props,
  // which are now read from the session: a context change re-renders its
  // readers whatever a comparator says, which is what it was for.
);

// One word's column. A word with no UD word yet (sentenceRows.js) is edited as
// any other: the first write on it makes it (ConlluDocument `_makeWords`).
export const TokenColumn = Column;

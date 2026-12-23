import React from 'react';
import { stableKey } from '@ui/domain/pendingIds.js';
import { provMark, worstMark } from './provMarks.js';
import { keys } from '../../../lib/keymap.js';
import { t } from '@ui/lib/i18n.js';

// A node a machine drafted or a contributor made wears a dashed border
// until somebody settles it (provMarks.js).
const PROV_CLASS = {
  machine: 'umr-node--machine',
  contributed: 'umr-node--contributed',
};

// "2 errors, 1 warning", for a node's accessible name: a short counted clause
// each.
const problemWords = (problems) => {
  if (!problems?.length) return null;
  const errors = problems.filter((p) => p.level === 'error').length;
  const warnings = problems.length - errors;
  return [
    errors ? t('{n, plural, one {# error} other {# errors}}', { n: errors }) : null,
    warnings ? t('{n, plural, one {# warning} other {# warnings}}', { n: warnings }) : null,
  ]
    .filter(Boolean)
    .join(', ');
};

// A document tag read aloud: the node's own end, which the tag marks with a
// dot, said in words, in the order the relation runs. `ends` are the other
// ends' variables, and `hidden` how many more there are past them.
const tagWords = (out, rel, ends, hidden) => {
  const v = { rel, ends, n: hidden };
  if (out) {
    return hidden ? t('this node {rel} {ends} and {n} more', v) : t('this node {rel} {ends}', v);
  }
  return hidden ? t('{ends} and {n} more {rel} this node', v) : t('{ends} {rel} this node', v);
};

// The most document tags a node wears, and the most other ends one tag
// lists. Past either, one fewer and a `+k` that lists them all: nearly every
// node has five or fewer, and the one that does not (an entity 26 others are
// a subset of) would otherwise be a wall.
const MAX_TAGS = 5;
const MAX_ENDS = 4;

// One node of the graph: the variable small at the left, the concept, and the
// attributes as chips. What is stored is what is seen. A node with no anchor
// is hollow (a state, so a shape and not a pattern). The grip on the bottom
// edge starts an edge drag.
//
// Every part that edits opens on a double-click (see `act` below). The ⋯,
// the chain chip, the document tags and their +N answer a single click,
// since each is a control of its own.
export const UmrNode = React.memo(function UmrNode({
  node,
  position,
  nodeRef,
  focused,
  dropTarget,
  modeTarget,
  onFocus,
  onClick,
  onGripPointerDown,
  tabIndex = -1,
  readOnly = true,
  problems = null,
  chain = null,
  onChainClick,
  docTags = null,
  onDocTagClick,
  onMenu,
  onAction,
  // How the node hangs from its parent, for its accessible name: "ARG0 of
  // leave-02". Null for a node with no parent.
  parent = null,
}) {
  // One rule for the whole node: a click FOCUSES it, and a DOUBLE-click on
  // one of its parts opens that part's editor, as Enter opens the concept.
  // A second single click only keeps focus: while a node is focused its
  // letters are commands, and an editor opened by a click meant to make sure
  // of the focus took the next command letter as the new concept.
  const editable = !!onAction;
  const act = (action) => (event) => {
    event.stopPropagation();
    onAction(action, node.id);
  };
  const worst = problems?.some((p) => p.level === 'error')
    ? 'error'
    : problems?.length
      ? 'warning'
      : null;
  const style = position
    ? { left: `${position.x - position.width / 2}px`, top: `${position.y}px` }
    : { left: 0, top: 0, visibility: 'hidden' };
  // What a screen reader says for the node: "s1p person, ARG0 of leave-02",
  // "s1l leave-02, root", then its problems.
  const label = [
    [node.var, node.concept].filter(Boolean).join(' '),
    node.root ? t('root') : parent,
    problemWords(problems),
  ]
    .filter(Boolean)
    .join(', ');
  const prov = provMark(node.metadata);
  // The tags as drawn: one per relation and direction, the other ends listed
  // in it, so four `:full-affirmative` relations are one tag.
  const tagItems = (() => {
    const byKey = new Map();
    (docTags || []).forEach((tag) => {
      const key = `${tag.source === node.id ? 'out' : 'in'} ${tag.rel}`;
      if (!byKey.has(key)) byKey.set(key, { key, tags: [] });
      byKey.get(key).tags.push(tag);
    });
    return [...byKey.values()];
  })();
  const shownItems = tagItems.length > MAX_TAGS ? tagItems.slice(0, MAX_TAGS - 1) : tagItems;
  const hiddenItems = tagItems.slice(shownItems.length).flatMap((i) => i.tags);
  // A tag is the exception to the rule above: it opens its relation on the
  // FIRST click. It is small and plainly a control of its own, and a click
  // there that only focused the node read as the tag not working.
  const clickable = !!onDocTagClick;
  const clickTag = (tag) =>
    clickable
      ? (e) => {
          e.stopPropagation();
          onDocTagClick(tag);
        }
      : undefined;
  // The rest of a node's relations, past what it shows: read off the
  // tooltip, and listed in full by a single click, like the tag ends beside
  // it. It opens a closed list, where a stray letter only filters, so the
  // second-click hazard above does not reach it.
  const more = (list, key) => (
    <span
      key={key}
      className="umr-doc-tag-end umr-doc-more"
      role={editable ? 'button' : undefined}
      title={list.map((tag) => tag.text).join('\n')}
      aria-label={t('{n} more document relations', { n: list.length })}
      onClick={editable ? act('node.docRelations') : undefined}
    >
      +{list.length}
    </span>
  );
  return (
    <div
      ref={nodeRef}
      className={[
        'umr-node',
        node.aligned ? '' : 'umr-node--unaligned',
        node.constant ? 'umr-node--constant' : '',
        node.root ? 'umr-node--root' : '',
        focused ? 'umr-node--focused' : '',
        // Its parts open on a double-click, which the hover hint says.
        editable ? 'umr-node--editable' : '',
        dropTarget ? 'umr-node--drop' : '',
        modeTarget ? 'umr-node--target' : '',
        PROV_CLASS[prov.mark] || '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      tabIndex={tabIndex}
      role="button"
      aria-label={label}
      title={prov.title || undefined}
      data-node-id={node.id}
      data-prov={prov.mark || undefined}
      data-node-var={node.var || undefined}
      onFocus={onFocus ? () => onFocus(node.id) : undefined}
      onClick={
        onClick
          ? (e) => {
              e.stopPropagation();
              onClick(node.id);
            }
          : undefined
      }
      onContextMenu={
        onMenu
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              onMenu(node.id, e.clientX, e.clientY);
            }
          : undefined
      }
    >
      {worst && (
        <span
          className={`umr-node-mark umr-node-mark--${worst}`}
          title={problems.map((p) => p.message).join('\n')}
        />
      )}
      {chain && (
        <button
          type="button"
          className="umr-chain"
          style={{ '--chain': chain.color }}
          title={t('Coreference chain {chain}: {n} mentions. Click for the next.', {
            chain: chain.index + 1,
            n: chain.size,
          })}
          aria-label={t('Next mention in coreference chain {chain}, {n} mentions', {
            chain: chain.index + 1,
            n: chain.size,
          })}
          onClick={(e) => {
            e.stopPropagation();
            onChainClick?.(chain.index, node.id);
          }}
          // Enter and Space are the chip's own: they click it. Reaching the
          // node, Enter opened the concept picker instead.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          {chain.index + 1}
        </button>
      )}
      <div className="umr-node-head">
        {node.var && (
          <span
            className="umr-node-var"
            tabIndex={-1}
            title={editable ? t('Double-click to rename') : undefined}
            onDoubleClick={editable ? act('node.variable') : undefined}
          >
            {node.var}
          </span>
        )}
        <span
          className="umr-node-concept"
          dir="auto"
          title={editable ? t('Double-click to edit the concept') : undefined}
          onDoubleClick={editable ? act('node.concept') : undefined}
        >
          {node.concept}
        </span>
      </div>
      {node.attrs.length > 0 && (
        <div className="umr-node-attrs">
          {node.attrs.map((a, i) => (
            <span
              key={i}
              className="umr-chip"
              tabIndex={-1}
              title={editable ? t('Double-click to edit the attributes') : `${a.rel} ${a.value}`}
              onDoubleClick={editable ? act('node.attributes') : undefined}
            >
              <span className="umr-chip-rel">{a.rel.replace(/^:/, '')}</span>
              <span className="umr-chip-value" dir="auto">
                {a.value}
              </span>
            </span>
          ))}
        </div>
      )}
      {tagItems.length > 0 && (
        <div className="umr-node-doc">
          {shownItems.map(({ key, tags }) => {
            const [tag] = tags;
            // Which end of the triple this node is, marked with a dot where
            // its own variable would be: `● :before s3b` on the source,
            // `s3d :before ●` on the target. A :before read backwards is a
            // real annotation error.
            const out = tag.source === node.id;
            const ends = tags.length > MAX_ENDS ? tags.slice(0, MAX_ENDS - 1) : tags;
            const endSpans = ends.map((one, i) => (
              <React.Fragment key={stableKey(one.id)}>
                {i > 0 && ' '}
                {tags.length === 1 ? (
                  one.otherVar
                ) : (
                  <span
                    className="umr-doc-tag-end"
                    role={clickable ? 'button' : undefined}
                    data-triple-id={one.id}
                    data-prov={one.prov || undefined}
                    title={one.provTitle || undefined}
                    onClick={clickTag(one)}
                  >
                    {one.otherVar}
                  </span>
                )}
              </React.Fragment>
            ));
            if (tags.length > ends.length) {
              endSpans.push(' ', more(tags.slice(ends.length), 'more'));
            }
            // One triple: the whole tag is its click. Several: each end is.
            const single = tags.length === 1;
            const hidden = tags.length - ends.length;
            const said = tagWords(out, tag.rel, ends.map((one) => one.otherVar).join(' '), hidden);
            const dot = <span aria-hidden="true">●</span>;
            // Marked when any relation it lists awaits review.
            const mark = worstMark(tags.map((one) => one.prov));
            return (
              <span
                key={key}
                className={`umr-doc-tag${mark ? ` umr-doc-tag--${mark}` : ''}`}
                data-prov={mark || undefined}
                // A tag that is not one button is a group of them, named for
                // what the whole tag says.
                role={single && clickable ? 'button' : 'group'}
                aria-label={said}
                tabIndex={single ? -1 : undefined}
                data-triple-id={single ? tag.id : undefined}
                data-group={tag.group}
                data-default={(single && tag.isDefault) || undefined}
                title={
                  single
                    ? [
                        tag.provTitle,
                        clickable
                          ? t('Click to change. {key} in the editor to delete.', {
                              key: keys.words('node.delete'),
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join('. ') || undefined
                    : undefined
                }
                onClick={single ? clickTag(tag) : undefined}
              >
                {out ? (
                  <>
                    {dot} {tag.rel} {endSpans}
                  </>
                ) : (
                  <>
                    {endSpans} {tag.rel} {dot}
                  </>
                )}
              </span>
            );
          })}
          {hiddenItems.length > 0 &&
            (() => {
              // The relations past the tags shown, marked as a tag is when
              // one of them awaits review, or the count hid it.
              const mark = worstMark(hiddenItems.map((one) => one.prov));
              return (
                <span
                  className={`umr-doc-tag umr-doc-tag--more${mark ? ` umr-doc-tag--${mark}` : ''}`}
                  data-prov={mark || undefined}
                >
                  {more(hiddenItems, 'rest')}
                </span>
              );
            })()}
        </div>
      )}
      {onMenu && (
        <button
          type="button"
          className="umr-more"
          tabIndex={-1}
          aria-label={t('Actions for {name}', { name: node.var || node.concept })}
          title={t('Actions (or right-click)')}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(node.id, r.left + r.width / 2, r.bottom);
          }}
        >
          <span aria-hidden="true">⋯</span>
        </button>
      )}
      {!readOnly && !node.constant && (
        <span
          className="umr-grip"
          title={t('Drag to a node, a word or empty space')}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            onGripPointerDown?.(e);
          }}
        />
      )}
    </div>
  );
});

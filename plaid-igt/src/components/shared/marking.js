// The highlights of a search that looks for several things: one colour for each,
// in the order the pattern names them (search/marks.js). A search for one thing
// has none of this, and the one yellow.

import { hasSeveralMarks } from '@/search/index.js';

/** How many colours there are (`--search-mark-1` and on, index.css). Past them
 * they come round again. */
export const MARK_COLOURS = 6;

/** The colour of a mark, as a CSS value. */
export const markColour = (mark) => `var(--search-mark-${(mark % MARK_COLOURS) + 1})`;

// How much of the ground the first of several marks has. The others share the
// foot, under the middle of the letters, which a border there would cross out.
const FIRST = 70;

/** The ground of something with these marks: the colour of the first, and a band
 * of each other along the foot. */
export const markFill = (marks) => {
  const [first, ...others] = marks.map(markColour);
  if (!others.length) return first;
  const at = (i) => `${Number((FIRST + ((100 - FIRST) * i) / others.length).toFixed(2))}%`;
  const bands = others.map((colour, i) => `${colour} ${at(i)} ${at(i + 1)}`);
  return `linear-gradient(to bottom, ${first} 0% ${FIRST}%, ${bands.join(', ')})`;
};

// What matched only as the word around something that is not there.
const NONE = 'hsl(var(--muted))';

/** The elements a word is highlighted for: those it matched itself, else those
 * its morphemes did. `matched` is matchesOf()'s, and `marking` markingOf()'s if
 * there is one. Null for a word nothing matched in. */
export const elementsOfWord = (word, matched, marking) => {
  const own = matched?.get(word.id)?.elements;
  const inside = (word.morphemes || []).flatMap((m) => matched?.get(m.id)?.elements ?? []);
  if (!own && !inside.length) return null;
  return own && (!marking || marking.marksAt(own).length) ? own : inside;
};

/**
 * How a hit of these `elements` (a plan's) shows which it matched, or null when
 * they are one thing: { marksAt, look }.
 *
 * `marksAt(at)` is the marks of the elements at the places `at`, each once and in
 * order. `look(at, name)` is their { style, title }, the title being the name of
 * what is marked, if any, and what it matched: `nameOf(i)` for the element at
 * `i`, or its text in the pattern.
 */
export const markingOf = (elements, nameOf = (i) => elements[i].text) => {
  if (!elements || !hasSeveralMarks(elements)) return null;
  const marked = (at) => at.filter((i) => elements[i].mark !== null);
  const marksAt = (at) =>
    [...new Set(marked(at).map((i) => elements[i].mark))].sort((a, b) => a - b);
  return {
    marksAt,
    look: (at, name = null) => {
      const marks = marksAt(at);
      const names = [...new Set(marked(at).map(nameOf))];
      return {
        style: { background: marks.length ? markFill(marks) : NONE },
        title: [name, ...names].filter(Boolean).join('\n') || undefined,
      };
    },
  };
};

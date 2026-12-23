/**
 * Two versions of a text cut into the words both begin with, the words both end
 * with, and what is between them in each: { start, before, after, end }. One
 * stretch however many edits it holds, so that it reads as text.
 */
export const changedMiddle = (was, now) => {
  const [a, b] = [was, now].map((text) => text.split(/(\s+)/));
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < most - head && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1;
  const middle = (words) => words.slice(head, words.length - tail).join('');
  return {
    start: a.slice(0, head).join(''),
    before: middle(a),
    after: middle(b),
    end: a.slice(a.length - tail).join(''),
  };
};

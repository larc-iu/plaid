// What is wrong with a search pattern, and where.
//
// Every error has a place: a 1-based line and column (in code points) and the
// text of that line, so the box can draw a caret under it. The message says
// what was found and what was expected there, in the interface's language.
//
// Plain relative imports throughout this folder: it runs in the app, under
// node, and beside the Python port that reads the same conformance file.

export class SearchPatternError extends Error {
  constructor(message, { line, col, sourceLine }) {
    super(message);
    this.name = 'SearchPatternError';
    this.line = line;
    this.col = col;
    this.sourceLine = sourceLine;
  }
}

/** The error at a place `at` ({line, col}) in the pattern `src`. */
export const errorAt = (src, at, message) =>
  new SearchPatternError(message, {
    line: at.line,
    col: at.col,
    sourceLine: src.split('\n')[at.line - 1] ?? '',
  });

// A value of only spaces is empty: a cell holding one looks empty, so it is
// stored, deleted and suggested as one.
export const blankAsEmpty = (value) => (/^\s*$/u.test(value ?? '') ? '' : value);

// Whether two readings of the same data say the same thing.
//
// A document derives its values (the sentence rows, the vocabularies read
// from the layers' configs) anew on each change to its data, so a value can be
// a new object equal to the one before it. The grid is memoized on identity,
// and a screen that keeps the old object when the new one is equal to it
// draws nothing again for a change that did not reach it.
//
// Plain objects and arrays are compared by their contents, a Map by its
// entries, anything else (a string, a number, a function) by identity.

const isPlainObject = (value) => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const sameData = (a, b) => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;

  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }

  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameData(value, b.get(key))) return false;
    return true;
  }

  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  // Counted rather than listed with Object.keys, which makes a new array per
  // object and was a third of the time over a document's rows. A plain
  // object inherits no enumerable key, so `in` sees its own.
  let count = 0;
  for (const key in a) {
    count++;
    if (!Object.prototype.hasOwnProperty.call(b, key) || !sameData(a[key], b[key])) return false;
  }
  for (const _key in b) count--;
  return count === 0;
};

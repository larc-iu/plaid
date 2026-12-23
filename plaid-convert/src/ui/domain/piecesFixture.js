// The generated half of pieces.conformance.json, and the brute-force reading
// of the rules it comes from. Nothing here uses pieces.js. An arrangement of
// a word is made first, as the row of its pieces, and its gaps are counted
// off that row, so the right layout of it is the row itself. Lists that no
// row gives (a gap past the word's end, two pieces wanting one position, a
// "_" too many) are laid out by walking a row of slots.
//
// `npx vitest run ../plaid-convert/src/ui/domain/pieces.test.js` from
// plaid-igt fails when the file and this disagree.

// Numbers from a fixed seed (mulberry32), so the cases never change.
const randomFrom = (seed) => {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
};

/** Every row of `n` pieces, each a morpheme's index, first pieces in order. */
const rowsOf = (n) => {
  let rows = [[]];
  for (let i = 0; i < n; i += 1) {
    rows = rows.flatMap((row) =>
      Array.from({ length: Math.max(-1, ...row) + 2 }, (_, m) => [...row, m]),
    );
  }
  return rows;
};

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** A row's morphemes and pieces, each piece a letter of its own. */
const caseOfRow = (row) => {
  const places = [...new Set(row)].map((m) => row.flatMap((x, i) => (x === m ? [i] : [])));
  return {
    morphemes: places.map((at) => ({
      form: at.map((i) => LETTERS[i]).join('_'),
      gaps: at.length > 1 ? at.slice(1).map((p, k) => p - at[k] - 1) : null,
    })),
    pieces: row.map((m, i) => {
      const k = places[m].indexOf(i);
      return [m, k, LETTERS[i], k > 0, k < places[m].length - 1];
    }),
  };
};

/** The layout by a row of slots, for any forms and lists. */
export const layoutBySlots = (morphemes) => {
  const slots = [];
  const firstEmpty = (from) => {
    let p = from;
    while (slots[p] !== undefined) p += 1;
    return p;
  };
  morphemes.forEach(({ form, gaps }, m) => {
    // The form cut at one "_" at a time, once for each number in the list.
    const texts = [];
    let rest = form;
    for (const _ of gaps ?? []) {
      const cut = rest.indexOf('_');
      if (cut < 0) break;
      texts.push(rest.slice(0, cut));
      rest = rest.slice(cut + 1);
    }
    texts.push(rest);
    let last = firstEmpty(0);
    slots[last] = [m, 0, texts[0], false, texts.length > 1];
    for (let k = 1; k < texts.length; k += 1) {
      last = firstEmpty(last + gaps[k - 1] + 1);
      slots[last] = [m, k, texts[k], true, k + 1 < texts.length];
    }
  });
  return slots.filter((s) => s !== undefined);
};

/** The generated cases, the same ones each time. */
export const generatedCases = () => {
  const random = randomFrom(20261223);
  const small = [1, 2, 3, 4, 5].flatMap(rowsOf);
  const large = Array.from({ length: 120 }, () => {
    const row = [];
    const n = 6 + random(3);
    while (row.length < n) row.push(random(Math.max(-1, ...row) + 2));
    return row;
  });
  const layouts = [...small, ...large].map(caseOfRow);

  const unruly = Array.from({ length: 160 }, () => {
    let letter = 0;
    const morphemes = Array.from({ length: 1 + random(4) }, () => {
      const pieces = Array.from({ length: 1 + random(4) }, () =>
        random(12) === 0 ? '' : LETTERS[letter++],
      );
      const n = random(3) ? pieces.length - 1 : random(4);
      return {
        form: pieces.join('_'),
        gaps: n ? Array.from({ length: n }, () => random(5)) : null,
      };
    });
    return { morphemes, pieces: layoutBySlots(morphemes) };
  });

  const gapsIn = (row, m) => {
    const at = row.flatMap((x, i) => (x === m ? [i] : []));
    return at.length > 1 ? at.slice(1).map((p, k) => p - at[k] - 1) : null;
  };
  const inserts = large.slice(0, 60).map((row) => {
    const at = random(row.length + 1);
    const wider = [...row.slice(0, at), 'new', ...row.slice(at)];
    const { morphemes } = caseOfRow(row);
    return {
      morphemes,
      at,
      index: [...new Set(wider)].indexOf('new'),
      gaps: morphemes.map((_, m) => gapsIn(wider, m)),
    };
  });
  const removes = large.slice(60).map((row) => {
    const { morphemes } = caseOfRow(row);
    const index = random(morphemes.length);
    const left = row.filter((m) => m !== index);
    return { morphemes, index, gaps: morphemes.map((_, m) => gapsIn(left, m)) };
  });
  return { layouts, unruly, inserts, removes };
};

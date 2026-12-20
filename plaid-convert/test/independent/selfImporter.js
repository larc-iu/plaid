// Stand-ins for the import, to prove run.mjs and check.js work before the
// import exists: the checker's own outcomes (no differences expected) and a
// deliberately broken copy of them (differences expected).
import { expectOutcomes } from './expect.js';

// An undecided outcome has neither destination nor reason. The stand-in
// gives it one, so the check does not count it as malformed.
const asImport = (o) => (o.undecided ? { ...o, why: 'undecided' } : o);

export function outcomesOf(files, settings, options) {
  return files.flatMap((f) => expectOutcomes(f, settings, options).map(asImport));
}

// The same, broken on purpose: every 5th word on no unit, every 97th
// outcome dropped, every 101st given twice, every 89th sentence field on
// the wrong unit.
export function brokenOutcomesOf(files, settings, options) {
  const out = [];
  outcomesOf(files, settings, options).forEach((o, i) => {
    if (i % 97 === 96) return;
    let x = o;
    if (o.to === 'word' && i % 5 === 0) x = { ...o, to: null, unit: null, why: 'noUnit' };
    if (o.to === 'sentenceField' && i % 89 === 0) x = { ...o, unit: `${o.unit}-wrong` };
    out.push(x);
    if (i % 101 === 100) out.push(x);
  });
  return out;
}

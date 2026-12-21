import { describe, it, expect } from 'vitest';
import {
  BECOMES as B,
  closedChoices,
  defaultField,
  keyGroups,
  leaveOutRest,
  twiceOnce,
  structuresOf,
  tierKeys,
  tierSummary,
  withPresets,
  carriesSpeaker,
  fileSpeakersOf,
  renamesOf,
  RENAMES,
  speakerChoices,
  speakerNamed,
  speakersOf,
  withNameOf,
  withRename,
  withSpeaker,
} from './settings.js';

// The key of a tier (the owner, 2026-12-20: what the same tier means), and
// the files grouped by structure for the drawings: the set of the keys of
// a file, nothing else.

const tier = (id, parentRef = null, participant = '', typeRef = 'assoc') => ({
  id,
  parentRef,
  participant,
  typeRef,
  annotations: [],
});
const TYPES = {
  assoc: { constraint: 'Symbolic_Association' },
  sub: { constraint: 'Symbolic_Subdivision' },
  inc: { constraint: 'Included_In' },
};
const file = (fileName, tiers) => ({ fileName, tiers, linguisticTypes: TYPES });
const keysOf = (f) => Object.fromEntries([...tierKeys(f)].map(([t, k]) => [t.id, k]));

describe('tierKeys', () => {
  it('writes the row names from the root and the link type, a top tier its row name', () => {
    const f = file('a.eaf', [tier('tx@A'), tier('wd@A', 'tx@A', 'A', 'sub'), tier('ft', 'wd@A')]);
    expect(keysOf(f)).toEqual({
      'tx@A': 'tx@',
      'wd@A': 'tx@ > wd@ (Symbolic_Subdivision)',
      ft: 'tx@ > wd@ > ft (Symbolic_Association)',
    });
  });

  it('gives each speaker’s tiers under each speaker’s parent one key, the ancestors being row names', () => {
    const f = file('a.eaf', [
      tier('tx@A'),
      tier('tx@B'),
      tier('base@A', 'tx@A'),
      tier('base@B', 'tx@B'),
    ]);
    expect(keysOf(f)['base@A']).toBe(keysOf(f)['base@B']);
  });

  it('tells apart one name under two parents and one name of two link types', () => {
    const a = file('a.eaf', [tier('tx'), tier('wd', 'tx', '', 'sub'), tier('ft', 'tx')]);
    const b = file('b.eaf', [tier('tx'), tier('wd', 'tx', '', 'sub'), tier('ft', 'wd')]);
    const c = file('c.eaf', [tier('tx'), tier('ft', 'tx', '', 'inc')]);
    expect(new Set([keysOf(a).ft, keysOf(b).ft, keysOf(c).ft]).size).toBe(3);
    expect(tierSummary([a, b, c]).filter((n) => n.name === 'ft')).toHaveLength(3);
  });

  it('gives two tiers whose names end and start with ">" two keys (H-SETTINGS-6)', () => {
    const f = file('a.eaf', [tier('p >'), tier('c', 'p >'), tier('p'), tier('> c', 'p')]);
    expect(keysOf(f)).toEqual({
      'p >': 'p \\>',
      c: 'p \\> > c (Symbolic_Association)',
      p: 'p',
      '> c': 'p > \\> c (Symbolic_Association)',
    });
  });

  it('takes a tier whose PARENT_REF names no tier as a top tier, and stops at a loop', () => {
    const f = file('a.eaf', [tier('ft', 'gone'), tier('x', 'y'), tier('y', 'x')]);
    expect(keysOf(f)).toEqual({
      ft: 'ft',
      x: 'y > x (Symbolic_Association)',
      y: 'x > y (Symbolic_Association)',
    });
  });

  it('keys settings, presets and the default field by the tier, the field named after its row', () => {
    const tx = { ...tier('tx@A', null, '', 'top'), annotations: [{ id: 'a', value: 'x' }] };
    const ft = { ...tier('ft@A', 'tx@A'), annotations: [{ id: 'f', ref: 'a', value: 'y' }] };
    const f = file('a.eaf', [tx, ft]);
    const s = withPresets([f], new Map([['tx@', { becomes: B.SENTENCES }]]));
    expect(s.get('tx@ > ft@ (Symbolic_Association)')).toEqual({
      becomes: B.ON_SENTENCE,
      field: 'ft',
    });
    expect(defaultField([f], 'tx@ > ft@ (Symbolic_Association)')).toBe('ft');
  });
});
const names = (list) => list.map((s) => s.files.map((f) => f.fileName));

describe('structuresOf', () => {
  it('groups files by the keys of their tiers, the most files first, a tie by first file', () => {
    const tree = [tier('tx'), tier('wd', 'tx'), tier('mb', 'wd')];
    const files = [
      file('a.eaf', [tier('utt'), tier('ft', 'utt')]),
      file('b.eaf', tree),
      file('c.eaf', [tier('mb', 'wd'), tier('tx'), tier('wd', 'tx')]),
      file('d.eaf', [tier('Words')]),
      file('e.eaf', [tier('utt'), tier('ft', 'utt')]),
      file('f.eaf', [tier('Words')]),
      file('g.eaf', tree),
    ];
    expect(names(structuresOf(files))).toEqual([
      ['b.eaf', 'c.eaf', 'g.eaf'],
      ['a.eaf', 'e.eaf'],
      ['d.eaf', 'f.eaf'],
    ]);
  });

  it('takes a tier name with a speaker as its row, so files of other speakers share a structure', () => {
    const files = [
      file('a.eaf', [tier('tx@A'), tier('tx@B'), tier('wd@A', 'tx@A')]),
      file('b.eaf', [tier('tx@C'), tier('wd@C', 'tx@C')]),
      file('c.eaf', [tier('tx@C'), tier('wd@C')]),
    ];
    expect(names(structuresOf(files))).toEqual([['a.eaf', 'b.eaf'], ['c.eaf']]);
  });

  it('tells apart one name under two parents, and one name of two link types', () => {
    const files = [
      file('a.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'wd')]),
      file('b.eaf', [tier('tx'), tier('wd', 'tx'), tier('gl', 'tx')]),
    ];
    expect(structuresOf(files)).toHaveLength(2);
    const typed = [
      file('a.eaf', [tier('tx'), tier('ft', 'tx')]),
      file('b.eaf', [tier('tx'), tier('ft', 'tx', '', 'inc')]),
    ];
    expect(structuresOf(typed)).toHaveLength(2);
  });
});

describe('closedChoices', () => {
  // Pattern 1 (a.eaf): tx, mb, ge, ps. Pattern 2 (b.eaf): tx, mb, ge, gl.
  const a = file('a.eaf', [
    tier('tx'),
    tier('mb', 'tx', '', 'sub'),
    tier('ge', 'mb'),
    tier('ps', 'mb'),
  ]);
  const b = file('b.eaf', [
    tier('tx'),
    tier('mb', 'tx', '', 'sub'),
    tier('ge', 'mb'),
    tier('gl', 'mb'),
  ]);
  const k = (f, id) => keysOf(f)[id];
  const groups = keyGroups([a, b]);
  const set = (pairs) => new Map(pairs.map(([key, becomes]) => [key, { becomes }]));

  // No tier is on Morphemes here, so each tier is under none and may reach
  // any morpheme (loose): one tier of a pattern each, as before 2026-12-21.
  const loose = (other, tier) => ({ other, under: null, loose: tier });

  it('closes Glosses to the other tiers of the pattern of the tier that has it, and nothing else', () => {
    const closed = closedChoices(groups, set([[k(a, 'ps'), B.GLOSSES]]));
    expect(closed.get(k(a, 'ge'))).toEqual(new Map([[B.GLOSSES, loose(k(a, 'ps'), k(a, 'ge'))]]));
    expect(closed.get(k(a, 'tx'))).toEqual(new Map([[B.GLOSSES, loose(k(a, 'ps'), k(a, 'tx'))]]));
    // gl is only in b.eaf, where ps is not: Glosses stays open to it.
    expect(closed.has(k(b, 'gl'))).toBe(false);
    expect(closed.has(k(a, 'ps'))).toBe(false);
  });

  it('closes a setting to a tier in two patterns by either of them', () => {
    // ge is in both patterns, gl only in the second.
    const closed = closedChoices(groups, set([[k(b, 'gl'), B.MORPH_TYPE]]));
    expect(closed.get(k(a, 'ge'))).toEqual(
      new Map([[B.MORPH_TYPE, loose(k(b, 'gl'), k(a, 'ge'))]]),
    );
    expect(closed.has(k(a, 'ps'))).toBe(false);
  });

  it('never closes Words, fields or Leave out, which may repeat', () => {
    const closed = closedChoices(
      groups,
      set([
        [k(a, 'ge'), B.ON_MORPHEME],
        [k(a, 'ps'), B.ENTRY],
        [k(a, 'tx'), B.SENTENCES],
      ]),
    );
    expect(closed.size).toBe(0);
  });

  it('gives several speakers’ tiers that are one tier one key, never in conflict', () => {
    const f = file('s.eaf', [
      tier('tx@A'),
      tier('tx@B'),
      tier('ge@A', 'tx@A', 'A'),
      tier('ge@B', 'tx@B', 'B'),
    ]);
    const ge = keysOf(f)['ge@A'];
    expect(keysOf(f)['ge@B']).toBe(ge);
    const settings = set([[ge, B.GLOSSES]]);
    expect(closedChoices(keyGroups([f]), settings).has(ge)).toBe(false);
    expect(twiceOnce(keyGroups([f]), settings)).toEqual([]);
  });

  it('names both tiers of one pattern given one setting of the two', () => {
    const settings = set([
      [k(a, 'ge'), B.GLOSSES],
      [k(a, 'ps'), B.GLOSSES],
    ]);
    expect(twiceOnce(groups, settings)).toEqual([
      {
        group: 0,
        becomes: B.GLOSSES,
        keys: [k(a, 'ge'), k(a, 'ps')],
        under: null,
        loose: [k(a, 'ge'), k(a, 'ps')],
      },
    ]);
  });

  it('refuses two such tiers that came to share a pattern, by pattern and setting', () => {
    // Set while ge and gl, ps and ty were in separate files, then c.eaf
    // came with all four.
    const c = file('c.eaf', [
      tier('tx'),
      tier('mb', 'tx', '', 'sub'),
      tier('ge', 'mb'),
      tier('gl', 'mb'),
      tier('ps', 'mb'),
    ]);
    const settings = set([
      [k(a, 'ge'), B.MORPH_TYPE],
      [k(a, 'ps'), B.GLOSSES],
      [k(b, 'gl'), B.GLOSSES],
    ]);
    expect(twiceOnce(groups, settings)).toEqual([]);
    const all = keyGroups([a, b, c]);
    const i = all.findIndex((g) => g.has(k(c, 'ps')) && g.has(k(c, 'gl')));
    expect(twiceOnce(all, settings)).toEqual([
      {
        group: i,
        becomes: B.GLOSSES,
        keys: [k(c, 'gl'), k(c, 'ps')],
        under: null,
        loose: [k(c, 'gl'), k(c, 'ps')],
      },
    ]);
    // One of them assigned elsewhere: nothing refused.
    settings.set(k(c, 'gl'), { becomes: B.ON_MORPHEME, field: 'gl' });
    expect(twiceOnce(all, settings)).toEqual([]);
  });
});

describe('leaveOutRest', () => {
  // The reviewer's L1: p1 {tx, B}, p2 {tx, B > Q}. Leaving out the rest of
  // p1 sets B, and Q, a tier of p2 alone, stays unassigned.
  const filledTier = (id, parentRef = null) => ({
    ...tier(id, parentRef),
    annotations: [{ value: id.toLowerCase() }],
  });
  const p1 = file('p1.eaf', [filledTier('tx', null), filledTier('B', null)]);
  const p2 = file('p2.eaf', [filledTier('tx', null), filledTier('B', null), filledTier('Q', 'B')]);
  const Q = keysOf(p2).Q;

  it('leaves out the tiers of the files given, and a tier under one elsewhere stays unassigned', () => {
    const chosen = new Map([['tx', { becomes: B.SENTENCES }]]);
    const rest = leaveOutRest([p1], withPresets([p1, p2], chosen));
    expect(rest.get('B')).toEqual({ becomes: B.OUT, rest: true });
    const after = withPresets([p1, p2], new Map([...chosen, ['B', rest.get('B')]]));
    expect(after.get('B').becomes).toBe(B.OUT);
    expect(after.has(Q)).toBe(false);
  });

  it('still leaves out a tier under a tier a person left out', () => {
    const chosen = new Map([
      ['tx', { becomes: B.SENTENCES }],
      ['B', { becomes: B.OUT }],
    ]);
    expect(withPresets([p1, p2], chosen).get(Q)).toEqual({ becomes: B.OUT });
  });
});

describe('speakersOf', () => {
  const f = () =>
    file('a.eaf', [
      tier('tx@Ana', null, '', 'top'),
      tier('ft', 'tx@Ana', 'PKZ'),
      tier('A', null, '', 'top'),
      tier('B', null, '', 'top'),
    ]);
  const of = (x, settings) =>
    Object.fromEntries([...speakersOf(x, settings)].map(([t, sp]) => [t.id, sp]));

  it('gives each tier the file’s speaker, and speakerless Sentences tiers their names', () => {
    const x = f();
    expect(of(x, new Map())).toEqual({ 'tx@Ana': 'Ana', ft: 'PKZ', A: '', B: '' });
    const two = new Map([
      ['A', { becomes: B.SENTENCES }],
      ['B', { becomes: B.SENTENCES }],
    ]);
    expect(of(x, two)).toEqual({ 'tx@Ana': 'Ana', ft: 'PKZ', A: 'A', B: 'B' });
  });

  it('renames a speaker of the files on every tier, gives a tier of none its own, and renames that too', () => {
    const x = f();
    let s = new Map([
      ['tx@', { becomes: B.SENTENCES }],
      ['tx@ > ft (Symbolic_Association)', { becomes: B.ON_SENTENCE, field: 'ft' }],
      ['A', withSpeaker({ becomes: B.SENTENCES }, ' Ana ')],
    ]);
    expect(of(x, s)).toEqual({ 'tx@Ana': 'Ana', ft: 'PKZ', A: 'Ana', B: '' });
    s = withRename(s, 'Ana', ' Ana López ');
    expect(renamesOf(s)).toEqual({ Ana: 'Ana López' });
    expect(of(x, s)).toEqual({ 'tx@Ana': 'Ana López', ft: 'PKZ', A: 'Ana López', B: '' });
    // Two speakers given one name are one speaker.
    s = withRename(s, 'PKZ', 'Ana López');
    expect(of(x, s).ft).toBe('Ana López');
    // A blank name, or the files' own, takes the rename away.
    s = withRename(withRename(s, 'Ana', ''), 'PKZ', 'PKZ');
    expect(s.has(RENAMES)).toBe(false);
    expect(of(x, s)).toEqual({ 'tx@Ana': 'Ana', ft: 'PKZ', A: 'Ana', B: '' });
    // A tier's own speaker trimmed, blank for none, the rest of its setting kept.
    expect(withSpeaker({ becomes: B.ON_WORD, field: 'pos', speaker: 'Bo' }, '  ')).toEqual({
      becomes: B.ON_WORD,
      field: 'pos',
    });
  });

  it('gives a speaker given to a Sentences tier of no speaker over its own name, which then holds alone (LOW-4)', () => {
    const x = f();
    let s = new Map([
      ['A', { becomes: B.SENTENCES }],
      ['B', { becomes: B.SENTENCES }],
    ]);
    // Two Sentences tiers of no speaker are each their own name's, but no
    // speaker of the files': only a tier's name gives one.
    expect(of(x, s)).toMatchObject({ A: 'A', B: 'B' });
    expect(fileSpeakersOf(x).get(x.tiers[2])).toBe('');
    // A given "Ana" on the screen: stored on its key.
    s = new Map(s).set('A', withSpeaker(s.get('A'), 'Ana'));
    expect(of(x, s)).toMatchObject({ A: 'Ana', B: 'B' });
    // B set otherwise: A keeps Ana, where the rule of two no longer holds.
    s = new Map(s).set('B', { becomes: B.OUT });
    expect(of(x, s)).toMatchObject({ A: 'Ana', B: '' });
  });

  it('stores a name typed for a tier of no speaker as the speaker it names now (MEDIUM-1)', () => {
    const names = { Ana: 'Ana López', Ben: 'Ben', Cy: 'Ana López' };
    // The name a speaker is imported under: that speaker, the one of that
    // files' name first, else the first.
    expect(speakerNamed(names, ' Ana López ')).toBe('Ana');
    expect(speakerNamed({ Cy: 'Ana', Ana: 'Ana' }, 'Ana')).toBe('Ana');
    expect(speakerNamed(names, 'Ben')).toBe('Ben');
    // A files' name, or a new name, as typed.
    expect(speakerNamed(names, 'Ana')).toBe('Ana');
    expect(speakerNamed(names, 'Zoe')).toBe('Zoe');
    expect(speakerNamed(names, '  ')).toBe('');
  });

  it('renames a merged speaker whole from any of its tiers, and an emptied box parts it (LOW-3)', () => {
    const x = f();
    let s = new Map([
      ['tx@', { becomes: B.SENTENCES }],
      ['tx@ > ft (Symbolic_Association)', { becomes: B.ON_SENTENCE, field: 'ft' }],
      ['A', { becomes: B.ON_SENTENCE, speaker: 'Zoe' }],
    ]);
    // PKZ renamed Ana: one speaker.
    s = withNameOf([x], s, 'PKZ', 'Ana').settings;
    expect(of(x, s)).toMatchObject({ 'tx@Ana': 'Ana', ft: 'Ana' });
    // Anabel typed on PKZ's tier renames both.
    const r = withNameOf([x], s, 'PKZ', 'Anabel');
    expect(r.speakers.sort()).toEqual(['Ana', 'PKZ']);
    expect(of(x, r.settings)).toMatchObject({ 'tx@Ana': 'Anabel', ft: 'Anabel' });
    // Emptied: each its own name again.
    s = withNameOf([x], r.settings, 'Ana', '').settings;
    expect(s.has(RENAMES)).toBe(false);
    expect(of(x, s)).toMatchObject({ 'tx@Ana': 'Ana', ft: 'PKZ' });
    // A tier given a new speaker's name, merged by a rename onto it, is
    // renamed with it.
    s = withNameOf([x], s, 'Ana', 'Zoe').settings;
    const z = withNameOf([x], s, 'Ana', 'Zed');
    expect(z.keys).toEqual(['A']);
    expect(of(x, z.settings)).toMatchObject({ 'tx@Ana': 'Zed', A: 'Zed' });
  });

  it('lists the speakers for the command line and the assistant', () => {
    const x = f();
    const s = withRename(
      new Map([
        ['tx@', { becomes: B.SENTENCES }],
        ['tx@ > ft (Symbolic_Association)', { becomes: B.OUT }],
        ['A', { becomes: B.ON_SENTENCE, speaker: 'Ana' }],
        ['B', { becomes: B.SENTENCES }],
      ]),
      'Ana',
      'Ana López',
    );
    expect(speakerChoices([x], s)).toEqual({
      names: { Ana: 'Ana López' },
      bare: { A: 'Ana López', B: '' },
    });
  });

  it('gives a speaker a meaning on sentences and on anything placed in a unit, never on a document field', () => {
    expect(carriesSpeaker({ becomes: B.SENTENCES })).toBe(true);
    expect(carriesSpeaker({ becomes: B.GLOSSES })).toBe(true);
    expect(carriesSpeaker({ becomes: B.ON_DOCUMENT })).toBe(false);
    expect(carriesSpeaker({ becomes: B.OUT })).toBe(false);
    expect(carriesSpeaker(undefined)).toBe(false);
  });
});

// The independent checker's own answer: from one parsed file (readEaf or
// readTextGrid, never changed) and the settings (one per tier, by key), the
// outcome every annotation of the file must have, written from the rules
// in docs/elan-wizard/REBUILD.md, REBUILD-DESIGN.md sections A and B, and
// the owner's rulings at the end of CONTRACT.md. It shares no code with the
// import: brute force, one plain loop per rule.
//
// The edge rulings at the end of REBUILD.md decide the cases the checker
// first left open. Where the documents still leave a case open, the outcome
// is `undecided` with a short description and no destination or reason, and
// the checker does not compare that annotation.

/** The 12 settings, by the words of REBUILD-DESIGN.md. A name absent is not chosen. */
export const BECOMES = Object.freeze({
  SENTENCES: 'sentences',
  WORDS: 'words',
  MORPHEMES: 'morphemes',
  ON_SENTENCE: 'on every sentence',
  ON_WORD: 'on every word',
  SPELLING: 'spelling',
  GLOSSES: 'glosses',
  ONCE_PER_ENTRY: 'once per entry',
  ON_MORPHEME: 'on every morpheme',
  MORPHEME_TYPE: 'morpheme type',
  ON_DOCUMENT: 'on the document',
  LEAVE_OUT: 'leave out',
});

// The level of unit a setting needs, and the destination it gives.
const NEEDS = {
  [BECOMES.WORDS]: ['sentence', 'word'],
  [BECOMES.ON_SENTENCE]: ['sentence', 'sentenceField'],
  [BECOMES.MORPHEMES]: ['word', 'morpheme'],
  [BECOMES.ON_WORD]: ['word', 'wordField'],
  [BECOMES.SPELLING]: ['word', 'wordField'],
  [BECOMES.GLOSSES]: ['morpheme', 'morphemeField'],
  [BECOMES.ONCE_PER_ENTRY]: ['morpheme', 'morphemeField'],
  [BECOMES.ON_MORPHEME]: ['morpheme', 'morphemeField'],
  [BECOMES.MORPHEME_TYPE]: ['morpheme', 'morphemeField'],
};

// Which field of a unit a setting fills, so values of one field of one unit
// can be joined and measured.
const FIELD_GROUP = {
  [BECOMES.ON_SENTENCE]: 'field',
  [BECOMES.ON_WORD]: 'field',
  [BECOMES.SPELLING]: 'spelling',
  [BECOMES.GLOSSES]: 'field',
  [BECOMES.ONCE_PER_ENTRY]: 'entry',
  [BECOMES.ON_MORPHEME]: 'field',
  [BECOMES.MORPHEME_TYPE]: 'type',
};

export const FIELD_LIMIT = 10240;

// FieldWorks' morph type names (MoMorphType), which a Morpheme Type value
// must be one of.
const MORPH_TYPE_NAMES = [
  'stem',
  'bound stem',
  'root',
  'bound root',
  'prefix',
  'suffix',
  'infix',
  'circumfix',
  'simulfix',
  'suprafix',
  'infixing interfix',
  'prefixing interfix',
  'suffixing interfix',
  'clitic',
  'enclitic',
  'proclitic',
  'particle',
  'phrase',
  'discontiguous phrase',
];

const blank = (a) => String(a.value ?? '').trim() === '';

// A link the file's slots do not settle (linkParent), and the outcome of a
// value that hangs on one.
const UNDECIDED = Object.freeze({ undecided: true });
const UNPLACED = 'the file’s slots place no parent of it or of a unit it may go to';

/**
 * The tier name and speaker, by the owner's tier name rule (REBUILD.md,
 * rulings after role-play round 10): an id holding an "@", split at the
 * last one with both parts non-empty, is on the row "base@" and its speaker
 * is the part after the "@". Any other id is on the row of its whole id,
 * its speaker the PARTICIPANT the file declares. The PARTICIPANT never
 * changes the row.
 */
export function tierNameOf(tier) {
  const id = String(tier.id ?? '').normalize('NFC');
  const declared = String(tier.participant ?? '').trim();
  const at = id.lastIndexOf('@');
  if (at >= 0) {
    const base = id.slice(0, at).trim();
    const speaker = id.slice(at + 1).trim();
    if (base && speaker) return { name: `${base}@`, speaker };
  }
  return { name: id, speaker: declared };
}

/**
 * The key of a tier, by the owner's ruling of 2026-12-20 (evening) on
 * what the same tier means: tiers are the same tier, with one setting,
 * where they have the same row name (tierNameOf), the same link type to
 * their parent (the ELAN constraint of the tier's linguistic type, none for
 * a top tier, a TextGrid or subtitle tier) and the same chain of row names
 * of their ancestors up to the root. Written as the import writes it: the
 * row names from the root down to the tier joined by " > ", in each a
 * backslash doubled and a backslash put before a ">" with a space or the
 * name's start or end on each side,
 * then the link type in brackets where there is one. A parent
 * reference naming no tier of the file makes a top tier.
 */
export function tierKeyOf(file, tier) {
  const parentOf = (t) => {
    if (!t.parentRef) return null;
    for (const x of file.tiers) if (x.id === t.parentRef) return x;
    return null;
  };
  const names = [];
  const seen = [];
  let cur = tier;
  while (cur && !seen.includes(cur)) {
    seen.push(cur);
    const name = tierNameOf(cur).name.split('\\').join('\\\\');
    let escaped = '';
    for (let i = 0; i < name.length; i += 1) {
      const gt =
        name[i] === '>' &&
        [' ', undefined].includes(name[i - 1]) &&
        [' ', undefined].includes(name[i + 1]);
      escaped += gt ? '\\>' : name[i];
    }
    names.unshift(escaped);
    cur = parentOf(cur);
  }
  const parent = parentOf(tier);
  const type = parent ? (file.linguisticTypes?.[tier.typeRef]?.constraint ?? null) : null;
  return names.join(' > ') + (type ? ` (${type})` : '');
}

/** The setting of a key: a Map or a plain object, `{becomes, field}` or a bare string. */
export function settingOf(settings, name) {
  let s;
  if (settings instanceof Map) s = settings.get(name);
  else if (settings && Object.prototype.hasOwnProperty.call(settings, name)) s = settings[name];
  if (s == null) return null;
  if (typeof s === 'string') return { becomes: s, field: null, speaker: '' };
  return { becomes: s.becomes ?? null, field: s.field ?? null, speaker: s.speaker ?? '' };
}

/**
 * Every annotation of one file and its outcome, in file order (tiers, then
 * annotations), blank ones included. An outcome:
 *   {file, tier, name, key, speaker, ann, blank, to, unit, why, text, ownTimes, undecided}
 * `unit` is the annotation id of the sentence, word or morpheme it is or
 * sits on. `undecided` is null, or a short description and then `to`,
 * `unit` and `why` are all null.
 *
 * options: {fieldLimit = 10240, glossField = 'Gloss', renames = {}}, `renames`
 * the speakers' new names by the files' names (the owner, 2026-12-21: a
 * speaker edit renames that speaker on every tier).
 */
export function expectOutcomes(file, settings, options = {}) {
  const limit = options.fieldLimit ?? FIELD_LIMIT;
  const glossField = options.glossField ?? 'Gloss';

  // The tiers, each with its name, key, speaker and setting.
  const tiers = file.tiers.map((tier) => {
    const { name, speaker } = tierNameOf(tier);
    const key = tierKeyOf(file, tier);
    const s = settingOf(settings, key);
    const becomes = s ? s.becomes : null;
    if (becomes != null && !Object.values(BECOMES).includes(becomes)) {
      throw new Error(`unknown setting for ${key}: ${becomes}`);
    }
    let field = s?.field ?? name;
    if (becomes === BECOMES.GLOSSES) field = glossField;
    return { tier, name, key, speaker, becomes, field, given: String(s?.speaker ?? '').trim() };
  });
  // The speaker of sentences from tiers with none (same rulings): where
  // two or more tiers set to Sentences in the file have no speaker, each
  // one's sentences take the tier's own name as their speaker.
  const noSpeaker = tiers.filter((t) => t.becomes === BECOMES.SENTENCES && t.speaker === '');
  if (noSpeaker.length >= 2) for (const t of noSpeaker) t.speaker = t.tier.id;
  // A tier still with no speaker takes the one given to its key, and then
  // every speaker with a new name has it.
  const renames = options.renames ?? {};
  for (const t of tiers) {
    if (t.speaker === '') t.speaker = t.given;
    if (t.speaker && Object.prototype.hasOwnProperty.call(renames, t.speaker))
      t.speaker = renames[t.speaker];
  }

  const tierOf = new Map(); // annotation object -> tier entry
  const byId = new Map(); // annotation id -> annotation, the first of an id
  for (const t of tiers) {
    for (const a of t.tier.annotations) {
      tierOf.set(a, t);
      if (!byId.has(a.id)) byId.set(a.id, a);
    }
  }
  const tierById = new Map();
  for (const t of tiers) if (!tierById.has(t.tier.id)) tierById.set(t.tier.id, t);

  // Times as integers: milliseconds in an .eaf, microseconds in a TextGrid
  // (its times unrounded, A-H7).
  const ownTimes = (a) => {
    if (a.kind === 'ref') return null;
    if (a.beginSeconds != null && a.endSeconds != null) {
      return [Math.round(a.beginSeconds * 1e6), Math.round(a.endSeconds * 1e6)];
    }
    if (a.beginMs != null && a.endMs != null) return [a.beginMs, a.endMs];
    return null;
  };
  // Its own times, else those of its nearest linked ancestor with times
  // (REBUILD.md, ruling on links and inherited times). linkParent is below.
  // UNDECIDED where a link on the way is.
  const timesOf = (a) => {
    const seen = new Set();
    let cur = a;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const own = ownTimes(cur);
      if (own) return own;
      cur = linkParent(cur);
      if (cur === UNDECIDED) return UNDECIDED;
    }
    return null;
  };

  // Placement among units by times, the one function of REBUILD.md and its
  // edge rulings. A unit holds the instants in (start, end]. In order: the
  // units counted are the value's own speaker's where that speaker has units
  // here, else all (rule P). A unit on the very times of the value. A value
  // holding the midpoints of two or more units is over. Else the unit
  // holding the value's midpoint, the shortest, then the earliest start.
  // Ties (rulings after role-play round 10): where two or more units of the
  // same priority have identical times and all hold the value, it belongs
  // to none, `over`. Else in another speaker's unit, or in none.
  // `units`: [{ann, speaker, b, e}] in file order. Returns {unit} or {why}.
  const placeAmong = (t, speaker, units) => {
    const own = speaker !== '' && units.some((u) => u.speaker === speaker);
    const counted = own ? units.filter((u) => u.speaker === speaker) : units;
    const exact = counted.filter((u) => u.b === t[0] && u.e === t[1]);
    if (exact.length >= 2) return { why: 'over', tie: true };
    if (exact.length === 1) return { unit: exact[0] };
    const mids = counted.filter((u) => {
      const um2 = u.b + u.e;
      return 2 * t[0] < um2 && um2 <= 2 * t[1];
    });
    if (mids.length >= 2) return { why: 'over' };
    const m2 = t[0] + t[1];
    const holds = (u) => 2 * u.b < m2 && m2 <= 2 * u.e;
    const h = counted.filter(holds);
    if (h.length) {
      const sorted = [...h].sort((x, y) => x.e - x.b - (y.e - y.b) || x.b - y.b);
      const [best] = sorted;
      const same = sorted.filter((u) => u.b === best.b && u.e === best.e);
      if (same.length >= 2) return { why: 'over', tie: true };
      return { unit: best };
    }
    if (own && units.some((u) => u.speaker !== speaker && holds(u))) return { why: 'otherSpeaker' };
    return { why: 'noUnit' };
  };

  // Where a slot lies, from the EAF format alone (written apart from the
  // import, which follows chains of shared slots). A slot is a point. An
  // annotation with two different slots says its start slot is at or before
  // its end slot. A slot with a time is before every slot of a later time.
  // Two different slots of the same time, or a slot with no time, are
  // ordered only by what the annotations say. The order of TIME_ORDER says
  // nothing here. `before(u, v)`: the file says slot u is at or before v.
  const slotTime = new Map();
  const after = new Map(); // node -> nodes known at or after it
  const edge = (u, v) => {
    if (!after.has(u)) after.set(u, new Set());
    after.get(u).add(v);
  };
  const slotted = (x) => x.kind !== 'ref' && x.slotIndex != null && x.endSlotIndex != null;
  for (const t of tiers) {
    for (const a of t.tier.annotations) {
      if (!slotted(a)) continue;
      if (a.beginMs != null) slotTime.set(a.slotIndex, a.beginMs);
      if (a.endMs != null) slotTime.set(a.endSlotIndex, a.endMs);
      if (a.slotIndex !== a.endSlotIndex) edge(a.slotIndex, a.endSlotIndex);
    }
  }
  // A timed slot leads to the next time, which leads to every slot of it.
  const times = [...new Set(slotTime.values())].sort((x, y) => x - y);
  const rank = new Map(times.map((ms, i) => [ms, i]));
  for (const [slot, ms] of slotTime) {
    edge(slot, `next ${rank.get(ms)}`);
    edge(`at ${rank.get(ms)}`, slot);
  }
  for (let i = 0; i + 1 < times.length; i += 1) edge(`next ${i}`, `at ${i + 1}`);
  const reached = new Map();
  const before = (u, v) => {
    if (u === v) return true;
    const tu = slotTime.get(u);
    const tv = slotTime.get(v);
    if (tu != null && tv != null && tu !== tv) return tu < tv;
    if (!reached.has(u)) {
      const seen = new Set([u]);
      const todo = [u];
      while (todo.length) {
        for (const y of after.get(todo.pop()) ?? []) {
          if (!seen.has(y)) {
            seen.add(y);
            todo.push(y);
          }
        }
      }
      reached.set(u, seen);
    }
    return reached.get(u).has(v);
  };
  // The parent annotations the file says hold a child: those starting at or
  // before its start and ending at or after its end.
  const holders = (a, pt) =>
    pt.tier.annotations.filter(
      (p) =>
        slotted(p) && before(p.slotIndex, a.slotIndex) && before(a.endSlotIndex, p.endSlotIndex),
    );

  // The link parent: the annotation a reference names, null for none, or
  // UNDECIDED. For a timed annotation on a tier with a parent tier, the
  // parent tier's annotation the same placement function gives (edge ruling
  // 4). Where that ties between parents of the same times (M3), the one parent
  // the file’s slots say holds it, else none. For an untimed one, the
  // one parent the file's slots say holds it, none where two do (edge ruling
  // 8). Where no parent is said to, the one whose slots hold its slots
  // listed in TIME_ORDER (edge ruling 8), none where two do or its slots are
  // listed in reverse, and undecided where none does: the file does not
  // place it.
  const linkParent = (a) => {
    if (a.kind === 'ref') return byId.get(a.ref) ?? null;
    const t = tierOf.get(a);
    if (!t.tier.parentRef) return null;
    const pt = tierById.get(t.tier.parentRef);
    if (!pt) return null;
    const own = ownTimes(a);
    if (own) {
      const units = [];
      for (const p of pt.tier.annotations) {
        const pt2 = ownTimes(p);
        if (pt2) units.push({ ann: p, speaker: pt.speaker, b: pt2[0], e: pt2[1] });
      }
      const r = placeAmong(own, t.speaker, units);
      if (r.unit) return r.unit.ann;
      if (!r.tie || !slotted(a)) return null;
      const held = holders(a, pt);
      return held.length === 1 ? held[0] : null;
    }
    if (!slotted(a) || a.slotIndex === a.endSlotIndex) return null;
    const held = holders(a, pt);
    if (held.length) return held.length === 1 ? held[0] : null;
    if (a.slotIndex > a.endSlotIndex) return null;
    const listed = pt.tier.annotations.filter(
      (p) => slotted(p) && p.slotIndex <= a.slotIndex && a.endSlotIndex <= p.endSlotIndex,
    );
    if (listed.length) return listed.length === 1 ? listed[0] : null;
    return UNDECIDED;
  };

  const out = new Map(); // annotation -> {to, unit, why, text, undecided}
  // Words and morphemes whose outcome is undecided: whatever hangs on them is.
  const undecidedUnits = new Set();
  const sentenceUnits = new Set();
  const wordUnits = new Set();
  const morphemeUnits = new Set();

  // Is this annotation a unit of the level, at a step of the order of
  // REBUILD-DESIGN.md A5? While words are placed, every annotation of a
  // Sentences tier is a provisional sentence.
  const isUnit = (p, level, step) => {
    if (level === 'sentence') {
      return step === 'words' ? tierOf.get(p).becomes === BECOMES.SENTENCES : sentenceUnits.has(p);
    }
    if (level === 'word') return wordUnits.has(p);
    return morphemeUnits.has(p);
  };

  // The ruling on links and inherited times: climb the links. The first
  // annotation met on a tier set to the level needed decides: it is the unit,
  // or, not being one (blank, or not imported), the value is in none.
  // `met` is false when the chain never meets such a tier.
  const LEVEL_TIER = {
    sentence: BECOMES.SENTENCES,
    word: BECOMES.WORDS,
    morpheme: BECOMES.MORPHEMES,
  };
  const climb = (a, level, step) => {
    const seen = new Set([a]);
    let cur = a;
    for (;;) {
      const p = linkParent(cur);
      if (p === UNDECIDED) return { undecided: true };
      if (!p || seen.has(p)) return { met: false };
      seen.add(p);
      if (tierOf.get(p).becomes === LEVEL_TIER[level]) {
        if (undecidedUnits.has(p)) return { undecided: true };
        return { met: true, unit: isUnit(p, level, step) ? p : null };
      }
      cur = p;
    }
  };

  // The units of a level at a step, in file order, with their times. The
  // units of a level do not change within a step.
  const unitsCache = new Map();
  const unitsAt = (level, step) => {
    const key = `${level}\u0000${step}`;
    if (unitsCache.has(key)) return unitsCache.get(key);
    const list = [];
    unitsCache.set(key, list);
    for (const t of tiers) {
      for (const a of t.tier.annotations) {
        if (undecidedUnits.has(a) && tierOf.get(a).becomes === LEVEL_TIER[level])
          list.unsure = true;
        if (!isUnit(a, level, step)) continue;
        const tt = timesOf(a);
        if (tt === UNDECIDED) list.unsure = true;
        else if (tt) list.push({ ann: a, speaker: t.speaker, b: tt[0], e: tt[1] });
      }
    }
    return list;
  };

  // Links first and decisive, and only where the chain never meets a tier
  // of the level, the times, its own or inherited.
  const place = (a, level, dest, step) => {
    const c = climb(a, level, step);
    if (c.undecided) return { undecided: UNPLACED };
    if (c.met) return c.unit ? { to: dest, unit: c.unit.id } : { why: 'noUnit' };
    const t = timesOf(a);
    if (t === UNDECIDED) return { undecided: UNPLACED };
    if (!t) return { why: 'noUnit' };
    const units = unitsAt(level, step);
    if (units.unsure) return { undecided: UNPLACED };
    const r = placeAmong(t, tierOf.get(a).speaker, units);
    return r.unit ? { to: dest, unit: r.unit.ann.id } : { why: r.why };
  };

  const annsOf = (becomesList) => {
    const list = [];
    for (const t of tiers) {
      if (becomesList.includes(t.becomes)) for (const a of t.tier.annotations) list.push(a);
    }
    return list;
  };

  const wordAnns = annsOf([BECOMES.WORDS]);
  const morphemeAnns = annsOf([BECOMES.MORPHEMES]);

  // Steps 2 and 3: every annotation of a Sentences tier is a provisional
  // sentence. Words are placed among them. Blank words are empty.
  for (const a of wordAnns) {
    if (blank(a)) out.set(a, { why: 'empty' });
    else out.set(a, place(a, 'sentence', 'word', 'words'));
    if (out.get(a).undecided) undecidedUnits.add(a);
  }

  // Step 4: sentences final, and their text.
  const wordsOf = (s) => {
    const list = wordAnns.filter((w) => {
      const o = out.get(w);
      return o.to === 'word' && o.unit === s.id && byId.get(s.id) === s;
    });
    const timed = list.map((w) => timesOf(w));
    if (timed.every((x) => x && x !== UNDECIDED)) {
      const order = list.map((w, i) => i);
      order.sort((i, j) => timed[i][0] - timed[j][0] || i - j);
      return order.map((i) => list[i]);
    }
    return list;
  };
  for (const s of annsOf([BECOMES.SENTENCES])) {
    const words = wordsOf(s);
    if (blank(s)) {
      if (!words.length && undecidedUnits.size) {
        out.set(s, { undecided: UNPLACED });
        continue;
      }
      if (words.length) {
        out.set(s, { to: 'sentence', unit: s.id, text: 'words' });
        sentenceUnits.add(s);
      } else out.set(s, { why: 'empty' });
      continue;
    }
    sentenceUnits.add(s);
    if (!words.length) {
      out.set(s, { to: 'sentence', unit: s.id, text: 'line' });
      continue;
    }
    const text = textOf(
      s.value,
      words.map((w) => String(w.value).trim()),
    );
    out.set(s, { to: 'sentence', unit: s.id, ...text });
  }
  for (const w of wordAnns) if (out.get(w).to === 'word') wordUnits.add(w);

  // Step 5: morphemes placed among the words. A blank one placed on a word
  // is a provisional morpheme.
  const provisional = new Set();
  for (const a of morphemeAnns) {
    const r = place(a, 'word', 'morpheme', 'morphemes');
    if (r.undecided) {
      out.set(a, r);
      undecidedUnits.add(a);
      continue;
    }
    if (blank(a)) {
      if (r.to === 'morpheme') {
        provisional.add(a);
        morphemeUnits.add(a);
        out.set(a, r);
      } else out.set(a, { why: 'empty' });
      continue;
    }
    out.set(a, r);
    if (r.to === 'morpheme') morphemeUnits.add(a);
  }

  // Step 6: fields of every level, and every other setting.
  for (const t of tiers) {
    const b = t.becomes;
    if (b === BECOMES.SENTENCES || b === BECOMES.WORDS || b === BECOMES.MORPHEMES) continue;
    for (const a of t.tier.annotations) {
      if (blank(a)) out.set(a, { why: 'empty' });
      else if (b == null) out.set(a, { why: 'notChosen' });
      else if (b === BECOMES.LEAVE_OUT) out.set(a, { why: 'leftOut' });
      else if (b === BECOMES.ON_DOCUMENT) out.set(a, { to: 'document', unit: null });
      else out.set(a, place(a, NEEDS[b][0], NEEDS[b][1], 'fields'));
    }
  }

  // Step 7: a field whose joined value on one unit is over the limit makes
  // each of its values too long. The document field joins with line breaks.
  // Morpheme Type values are the morpheme's type: where those of one
  // morpheme, joined by spaces, are not one of FieldWorks' morph type names
  // (any case), each is not a type (H4).
  const groups = new Map();
  for (const t of tiers) {
    for (const a of t.tier.annotations) {
      const o = out.get(a);
      if (!o || o.undecided) continue;
      let key = null;
      if (o.to === 'document') key = `D\u0000${t.field}`;
      else if (o.to && o.to.endsWith('Field')) {
        key = `${o.to}\u0000${o.unit}\u0000${FIELD_GROUP[t.becomes]}\u0000${t.field}`;
      }
      if (key == null) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
  }
  // Characters as the server counts them (edge ruling 6): plaid-core
  // sql/metadata.clj max-metadata-string-length is (* 10 1024) and is tested
  // with Clojure's `count` on a Java String, which is UTF-16 units, so
  // JavaScript's `length`. Measured as stored: each value trimmed, joined
  // with one space (edge ruling 8).
  for (const list of groups.values()) {
    const seps = list.length - 1;
    const stored = list.reduce((n, a) => n + String(a.value).trim().length, seps);
    const type = tierOf.get(list[0]).becomes === BECOMES.MORPHEME_TYPE;
    const joined = list.map((a) => String(a.value).trim().toLowerCase()).join(' ');
    if (type && !MORPH_TYPE_NAMES.includes(joined)) {
      for (const a of list) out.set(a, { why: 'notAType' });
    } else if (stored > limit) for (const a of list) out.set(a, { why: 'tooLong' });
  }

  // Step 8: a blank morpheme with a field value kept on it (step 7) is a
  // morpheme, else empty. A word's only morpheme with no field values kept
  // and the word's own spelling is the same as its word.
  const fieldsOn = new Map(); // unit id -> count of field outcomes on it
  for (const [, o] of out) {
    if (o.to === 'morphemeField') fieldsOn.set(o.unit, (fieldsOn.get(o.unit) ?? 0) + 1);
  }
  for (const a of provisional) {
    if (!fieldsOn.get(a.id)) {
      out.set(a, { why: 'empty' });
      morphemeUnits.delete(a);
    }
  }
  const morphemesOn = new Map(); // word id -> its morphemes
  for (const m of morphemeAnns) {
    const o = out.get(m);
    if (o.to !== 'morpheme') continue;
    if (!morphemesOn.has(o.unit)) morphemesOn.set(o.unit, []);
    morphemesOn.get(o.unit).push(m);
  }
  for (const w of wordUnits) {
    const ms = morphemesOn.get(w.id) ?? [];
    if (ms.length !== 1) continue;
    const m = ms[0];
    if (blank(m) || fieldsOn.get(m.id)) continue;
    if (String(m.value).trim() === String(w.value).trim()) out.set(m, { why: 'sameAsWord' });
  }

  // The list, in file order.
  const list = [];
  for (const t of tiers) {
    for (const a of t.tier.annotations) {
      const o = out.get(a) ?? { why: t.becomes == null ? 'notChosen' : 'leftOut' };
      const unitKind = o.to === 'word' || o.to === 'morpheme';
      list.push({
        file: file.fileName,
        tier: t.tier.id,
        name: t.name,
        key: t.key,
        speaker: t.speaker,
        ann: a.id,
        blank: blank(a),
        to: o.undecided ? null : (o.to ?? null),
        unit: o.undecided ? null : (o.unit ?? null),
        why: o.undecided ? null : (o.why ?? null),
        text: o.to === 'sentence' && !o.undecided ? (o.text ?? null) : null,
        textUndecided: o.textUndecided ?? null,
        ownTimes: unitKind && !o.undecided ? ownTimes(a) != null : null,
        undecided: o.undecided ?? null,
      });
    }
  }
  return list;
}

/** Every file's outcomes, files in batch order. */
export function expectAll(files, settings, options) {
  return files.flatMap((f) => expectOutcomes(f, settings, options));
}

// Are the words found in the line, in order? Three plain readings of
// "found": as substrings, as substrings standing on their own (no letter or
// digit beside them), and as substrings with case folded. The text is
// decided where all three agree.
function foundInOrder(line, forms, bounded) {
  const wordChar = /[\p{L}\p{N}\p{M}]/u;
  let pos = 0;
  for (const f of forms) {
    let at = line.indexOf(f, pos);
    if (bounded) {
      while (
        at >= 0 &&
        ((at > 0 && wordChar.test(line[at - 1])) ||
          (at + f.length < line.length && wordChar.test(line[at + f.length])))
      ) {
        at = line.indexOf(f, at + 1);
      }
    }
    if (at < 0) return false;
    pos = at + f.length;
  }
  return true;
}

function textOf(line, forms) {
  const plain = foundInOrder(line, forms, false);
  const bounded = foundInOrder(line, forms, true);
  const folded = foundInOrder(
    line.toLowerCase(),
    forms.map((f) => f.toLowerCase()),
    false,
  );
  if (plain === bounded && plain === folded) return { text: plain ? 'line' : 'words' };
  return {
    text: null,
    textUndecided: 'its words are found in the line in one reading of "found" and not in another',
  };
}

// The independent checker's own answer: from one parsed file (readEaf or
// readTextGrid, never changed) and the settings (one per tier name), the
// outcome every annotation of the file must have, written from the rules
// in docs/elan-wizard/REBUILD.md, REBUILD-DESIGN.md sections A and B, and
// the owner's rulings at the end of CONTRACT.md. It shares no code with the
// import: brute force, one plain loop per rule.
//
// Where the documents leave a case open, the outcome is `undecided` with a
// short description and no destination or reason. The checker then does not
// compare that annotation. A case is open when two plain readings of the
// written rules give different outcomes for it: each reading is computed and
// the outcome is decided only where they agree.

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

const blank = (a) => String(a.value ?? '').trim() === '';

/**
 * The tier name and speaker of REBUILD-DESIGN.md B1, from the tier's id and
 * the PARTICIPANT the file declares. readEaf marks a speaker it read from the
 * name with `nameSpeaker`, so the declared participant is the participant
 * only when that mark is absent.
 */
export function tierNameOf(tier) {
  const id = String(tier.id ?? '').normalize('NFC');
  const declared = tier.nameSpeaker ? '' : String(tier.participant ?? '').trim();
  const at = id.lastIndexOf('@');
  if (at >= 0) {
    const base = id.slice(0, at).trim();
    const speaker = id.slice(at + 1).trim();
    if (base && speaker) {
      if (declared && declared !== speaker) return { name: id, speaker: declared };
      return { name: base, speaker };
    }
  }
  return { name: id, speaker: declared };
}

/** The setting of a name: a Map or a plain object, `{becomes, field}` or a bare string. */
export function settingOf(settings, name) {
  let s;
  if (settings instanceof Map) s = settings.get(name);
  else if (settings && Object.prototype.hasOwnProperty.call(settings, name)) s = settings[name];
  if (s == null) return null;
  if (typeof s === 'string') return { becomes: s, field: null };
  return { becomes: s.becomes ?? null, field: s.field ?? null };
}

const codePoints = (s) => [...s].length;

/**
 * Every annotation of one file and its outcome, in file order (tiers, then
 * annotations), blank ones included. An outcome:
 *   {file, tier, name, speaker, ann, blank, to, unit, why, text, ownTimes, undecided}
 * `unit` is the annotation id of the sentence, word or morpheme it is or
 * sits on. `undecided` is null, or a short description and then `to`,
 * `unit` and `why` are all null.
 *
 * options: {fieldLimit = 10240, glossField = 'Gloss'}
 */
export function expectOutcomes(file, settings, options = {}) {
  const limit = options.fieldLimit ?? FIELD_LIMIT;
  const glossField = options.glossField ?? 'Gloss';

  // The tiers, each with its name, speaker and setting.
  const tiers = file.tiers.map((tier) => {
    const { name, speaker } = tierNameOf(tier);
    const s = settingOf(settings, name);
    const becomes = s ? s.becomes : null;
    if (becomes != null && !Object.values(BECOMES).includes(becomes)) {
      throw new Error(`unknown setting for ${name}: ${becomes}`);
    }
    let field = s?.field ?? name;
    if (becomes === BECOMES.GLOSSES) field = glossField;
    return { tier, name, speaker, becomes, field };
  });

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
  // Its own times, or for a reference annotation its parent's, in turn.
  const timesOf = (a) => {
    const seen = new Set();
    let cur = a;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (cur.kind !== 'ref') return ownTimes(cur);
      cur = byId.get(cur.ref);
    }
    return null;
  };

  // The link parent: the annotation a reference names, or for a timed
  // annotation on a tier with a parent tier, the parent tier's annotation
  // holding its midpoint, else the one whose time slots hold its slots.
  const linkParent = (a) => {
    if (a.kind === 'ref') return { parent: byId.get(a.ref) ?? null };
    const t = tierOf.get(a);
    if (!t.tier.parentRef) return { parent: null };
    const pt = tierById.get(t.tier.parentRef);
    if (!pt) return { parent: null };
    const own = ownTimes(a);
    if (own) {
      const m2 = own[0] + own[1];
      const inside = pt.tier.annotations.filter((p) => {
        const pt2 = ownTimes(p);
        return pt2 && 2 * pt2[0] < m2 && m2 < 2 * pt2[1];
      });
      if (inside.length === 1) return { parent: inside[0] };
      if (inside.length > 1) {
        return { undecided: 'its midpoint is inside two annotations of its parent tier' };
      }
      const edge = pt.tier.annotations.filter((p) => {
        const pt2 = ownTimes(p);
        return pt2 && (2 * pt2[0] === m2 || 2 * pt2[1] === m2);
      });
      if (edge.length) {
        return { undecided: 'its midpoint is on the edge of an annotation of its parent tier' };
      }
    }
    if (a.slotIndex == null || a.endSlotIndex == null) return { parent: null };
    const bySlot = pt.tier.annotations.filter(
      (p) =>
        p.slotIndex != null &&
        p.endSlotIndex != null &&
        p.slotIndex <= a.slotIndex &&
        a.endSlotIndex <= p.endSlotIndex,
    );
    if (bySlot.length === 1) return { parent: bySlot[0] };
    if (bySlot.length > 1) {
      return { undecided: 'its time slots are inside two annotations of its parent tier' };
    }
    return { parent: null };
  };

  const out = new Map(); // annotation -> {to, unit, why, text, undecided}
  const sentenceUnits = new Set();
  const wordUnits = new Set();
  const morphemeUnits = new Set();

  // The level of an annotation met on a climb, at a step of the order of
  // REBUILD-DESIGN.md A5: 'sentence', 'word', 'morpheme', null when it is
  // not a unit, 'unknown' when the step cannot know yet.
  const levelOf = (p, step) => {
    const b = tierOf.get(p).becomes;
    if (b === BECOMES.SENTENCES) {
      if (step === 'words') return 'sentence';
      return sentenceUnits.has(p) ? 'sentence' : null;
    }
    if (b === BECOMES.WORDS) {
      if (step === 'words') return 'unknown';
      return wordUnits.has(p) ? 'word' : null;
    }
    if (b === BECOMES.MORPHEMES) {
      if (step !== 'fields') return 'unknown';
      return morphemeUnits.has(p) ? 'morpheme' : null;
    }
    return null;
  };

  const climb = (a, step) => {
    const seen = new Set([a]);
    let cur = a;
    let passed = false;
    for (;;) {
      const lp = linkParent(cur);
      if (lp.undecided) return { undecided: lp.undecided };
      const p = lp.parent;
      if (!p || seen.has(p)) return { unit: null, passed };
      seen.add(p);
      const level = levelOf(p, step);
      if (level === 'unknown') {
        return { undecided: 'linked under a tier of words or morphemes not yet placed' };
      }
      if (level) return { unit: p, level, passed };
      passed = true;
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
        let is;
        if (level === 'sentence') {
          is = step === 'words' ? t.becomes === BECOMES.SENTENCES : sentenceUnits.has(a);
        } else if (level === 'word') is = wordUnits.has(a);
        else is = morphemeUnits.has(a);
        if (!is) continue;
        const tt = timesOf(a);
        if (tt) list.push({ ann: a, speaker: t.speaker, b: tt[0], e: tt[1] });
      }
    }
    return list;
  };

  // One reading of placement among units by times. `mid` is how a midpoint
  // on a unit's edge is read ('point': the point rule, a unit ending there
  // first; 'startOpen': [begin, end)). `over` is whether a unit's midpoint on
  // the value's own edge is held ('inclusive') or not ('strict').
  const amongOne = (t, { own, counted, others }, dest, mid, over) => {
    const exact = counted.find((u) => u.b === t[0] && u.e === t[1]);
    if (exact) return { to: dest, unit: exact.ann.id };
    const mids = counted.filter((u) => {
      const um2 = u.b + u.e;
      return over === 'inclusive'
        ? 2 * t[0] <= um2 && um2 <= 2 * t[1]
        : 2 * t[0] < um2 && um2 < 2 * t[1];
    });
    if (mids.length >= 2) return { why: 'over' };
    const m2 = t[0] + t[1];
    const holders = (list) => {
      if (mid === 'startOpen') return list.filter((u) => 2 * u.b <= m2 && m2 < 2 * u.e);
      const ending = list.filter((u) => 2 * u.b < m2 && m2 <= 2 * u.e);
      return ending.length ? ending : list.filter((u) => 2 * u.b === m2);
    };
    const h = holders(counted);
    if (h.length) {
      const sorted = [...h].sort((x, y) => x.e - x.b - (y.e - y.b) || x.b - y.b);
      if (
        sorted.length > 1 &&
        sorted[0].e - sorted[0].b === sorted[1].e - sorted[1].b &&
        sorted[0].b === sorted[1].b
      ) {
        return { undecided: 'two units of the very same times hold its midpoint' };
      }
      return { to: dest, unit: sorted[0].ann.id };
    }
    if (own && holders(others).length) {
      return { why: 'otherSpeaker' };
    }
    return { why: 'noUnit' };
  };

  const same = (x, y) =>
    (x.to ?? null) === (y.to ?? null) &&
    (x.unit ?? null) === (y.unit ?? null) &&
    (x.why ?? null) === (y.why ?? null);

  // The units a speaker's value is placed among (rule P): its own speaker's
  // where that speaker has units of the level, else every speaker's.
  const countedCache = new Map();
  const countedFor = (level, step, speaker) => {
    const key = `${level}\u0000${step}\u0000${speaker}`;
    if (!countedCache.has(key)) {
      const units = unitsAt(level, step);
      const own = speaker !== '' && units.some((u) => u.speaker === speaker);
      countedCache.set(key, {
        own,
        counted: own ? units.filter((u) => u.speaker === speaker) : units,
        others: own ? units.filter((u) => u.speaker !== speaker) : [],
      });
    }
    return countedCache.get(key);
  };

  const among = (a, t, level, dest, step) => {
    const speaker = tierOf.get(a).speaker;
    const units = countedFor(level, step, speaker);
    const mids = t[0] === t[1] ? ['point'] : ['point', 'startOpen'];
    const readings = [];
    for (const mid of mids) {
      for (const over of ['inclusive', 'strict']) {
        readings.push({ mid, over, r: amongOne(t, units, dest, mid, over) });
      }
    }
    const undecided = readings.find((x) => x.r.undecided);
    if (undecided) return undecided.r;
    if (readings.every((x) => same(x.r, readings[0].r))) return readings[0].r;
    const byMid = readings.some((x) => x.over === 'inclusive' && !same(x.r, readings[0].r));
    return {
      undecided: byMid
        ? "its midpoint is on a unit's edge, and the readings of that edge differ"
        : "a unit's midpoint is on its own edge, and the readings of that edge differ",
    };
  };

  const place = (a, level, dest, step) => {
    const c = climb(a, step);
    if (c.undecided) return { undecided: c.undecided };
    const byLink = c.unit
      ? c.level === level
        ? { to: dest, unit: c.unit.id }
        : { why: 'noUnit' }
      : null;
    if (byLink && !c.passed) return byLink;
    const t = timesOf(a);
    const byTimes = t ? among(a, t, level, dest, step) : { why: 'noUnit' };
    if (!byLink) return byTimes;
    // Linked under an annotation that is not a unit, then a unit: the design
    // follows the link, the owner's ruling places a tier linked under a tier
    // that is not a unit by its times. Decided only where both agree.
    if (byTimes.undecided) return byTimes;
    if (same(byLink, byTimes)) return byLink;
    const gives = (r) => r.why ?? 'a unit';
    if (!t) {
      return {
        undecided: `linked under a non-unit, then a unit, with no times: the link gives ${gives(byLink)}, by times it is in none`,
      };
    }
    return {
      undecided:
        byLink.to && byTimes.to
          ? 'linked under a non-unit, then a unit: the link and the times give two different units'
          : `linked under a non-unit, then a unit: the link gives ${gives(byLink)}, the times give ${gives(byTimes)}`,
    };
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
  }

  // Step 4: sentences final, and their text.
  const wordsOf = (s) => {
    const list = wordAnns.filter((w) => {
      const o = out.get(w);
      return o.to === 'word' && o.unit === s.id && byId.get(s.id) === s;
    });
    const timed = list.map((w) => timesOf(w));
    if (timed.every(Boolean)) {
      const order = list.map((w, i) => i);
      order.sort((i, j) => timed[i][0] - timed[j][0] || i - j);
      return order.map((i) => list[i]);
    }
    return list;
  };
  for (const s of annsOf([BECOMES.SENTENCES])) {
    const words = wordsOf(s);
    if (blank(s)) {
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

  // Step 7: a blank morpheme with a field value on it is a morpheme, else
  // empty. A word's only morpheme with no field values and the word's own
  // spelling is the same as its word.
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

  // Step 8: a field whose joined value on one unit is over the limit makes
  // each of its values too long. The document field joins with line breaks.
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
  for (const list of groups.values()) {
    const seps = list.length - 1;
    const raw = list.reduce((n, a) => n + codePoints(String(a.value)), seps);
    const trimmed = list.reduce((n, a) => n + codePoints(String(a.value).trim()), seps);
    const units16 = list.reduce((n, a) => n + String(a.value).length, seps);
    const verdicts = [raw > limit, trimmed > limit, units16 > limit];
    if (verdicts.every((v) => v === verdicts[0])) {
      if (verdicts[0]) for (const a of list) out.set(a, { why: 'tooLong' });
    } else {
      for (const a of list) {
        out.set(a, {
          undecided: 'its field is over the limit or not depending on how characters are counted',
        });
      }
    }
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

// For the tests of the build from outcomes (src/igt/import/elan/outcomes.js):
// small made-up .eaf files, settings, and the check that every count of a
// build is a sum over its outcomes.

import { BECOMES as B, fieldOf, tierKeys, tierName } from '../src/igt/import/elan/settings.js';

// An .eaf from tiers `{id, type, parent, participant, anns}`, an annotation
// `[id, value, beginMs, endMs]` (null times: a slot with no time) or
// `[id, value, ref, previous]`.
export function eafXml(tiers, types = {}) {
  const slots = [];
  const body = tiers
    .map((t) => {
      const anns = t.anns
        .map(([id, value, a, b]) => {
          if (typeof a === 'string')
            return `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${a}"${b ? ` PREVIOUS_ANNOTATION="${b}"` : ''}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
          slots.push(a, b);
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="ts${slots.length - 1}" TIME_SLOT_REF2="ts${slots.length}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.type ?? 'top'}"${t.parent ? ` PARENT_REF="${t.parent}"` : ''}${t.participant ? ` PARTICIPANT="${t.participant}"` : ''}>${anns}</TIER>`;
    })
    .join('\n');
  const allTypes = { top: null, ...types };
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((v, i) => `<TIME_SLOT TIME_SLOT_ID="ts${i + 1}"${v == null ? '' : ` TIME_VALUE="${v}"`}/>`).join('')}</TIME_ORDER>
${body}
${Object.entries(allTypes)
  .map(
    ([id, c]) =>
      `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="${c === null || c === 'Included_In' || c === 'Time_Subdivision'}"${c ? ` CONSTRAINTS="${c}"` : ''}/>`,
  )
  .join('')}
</ANNOTATION_DOCUMENT>`;
}

// Settings by tier key from `{tier: becomes}` or `{tier: {becomes, field}}`,
// a tier given by its key or, for a test's ease, by its row name, which
// sets every tier of that name in `files`. Without `files`, by key alone.
export const settingsOf = (o, files = []) => {
  const out = new Map();
  for (const [k, v] of Object.entries(o)) {
    const s = typeof v === 'string' ? { becomes: v } : v;
    out.set(k, s);
    for (const f of files)
      for (const [tier, key] of tierKeys(f)) if (tierName(tier).name === k) out.set(key, s);
  }
  return out;
};

/**
 * Every count of the build a sum over its outcomes: per document the
 * sentences, the words from tiers, the morphemes, the words' and morphemes'
 * own times, each unit's fields (one entry for each field its outcomes
 * name, holding every value) and the lines of each field of the document.
 * Returns the gaps, each a line.
 */
export function sumsOf(files, build, settings, options = {}) {
  const gaps = [];
  const say = (file, what, doc, outs) => {
    if (doc !== outs) gaps.push(`${file} ${what}: ${doc} in the document, ${outs} outcomes`);
  };
  build.documents.forEach((doc, i) => {
    const file = files[i].fileName;
    const outs = build.outcomes.filter((o) => o.file === file);
    const n = (to) => outs.filter((o) => o.to === to).length;
    say(file, 'sentences', doc.sentences.length, n('sentence'));
    const fromTiers = doc.words.filter((w) => w.annotation);
    say(file, 'words', fromTiers.length, n('word'));
    say(file, 'morphemes', fromTiers.flatMap((w) => w.morphemes).length, n('morpheme'));
    // Each unit's fields as written, by its annotation.
    const units = new Map();
    for (const s of doc.sentences) units.set(s.annotation, s.fields);
    for (const w of fromTiers) {
      units.set(w.annotation, w.fields);
      for (const m of w.morphemes) units.set(m.annotation, m.fields);
    }
    const named = new Map();
    for (const o of outs) {
      if (!o.to?.endsWith('Field') || settings.get(o.key).becomes === B.MORPH_TYPE) continue;
      const name = fieldOf(settings.get(o.key), o.name, options);
      const key = `${o.unit}\u0000${name}`;
      named.set(key, [...(named.get(key) ?? []), o]);
      const value = units.get(o.unit)?.[name];
      if (!String(value ?? '').includes(String(o.value).trim()))
        gaps.push(`${file} ${o.ann} of ${o.name} is not in ${name} of ${o.unit}`);
    }
    // Every entry of a unit's field is one the outcomes give, or the line
    // a sentence made of its words keeps.
    const kept = outs.filter((o) => o.to === 'sentence' && o.kept);
    const entries = [...units.values()].reduce(
      (k, fields) => k + Object.values(fields).filter((v) => String(v ?? '').trim()).length,
      0,
    );
    const keptOwn = kept.filter((o) => !named.has(`${o.ann}\u0000${o.kept}`));
    say(file, 'field entries', entries, named.size + keptOwn.length);
    const lines = outs.filter((o) => o.to === 'document');
    for (const o of lines) {
      const name = fieldOf(settings.get(o.key), o.name, options);
      if (!String(doc.metadata[name] ?? '').includes(String(o.value).trim()))
        gaps.push(`${file} ${o.ann} is not a line of ${name}`);
    }
  });
  const own = (to) => build.outcomes.filter((o) => o.to === to && o.ownTimes).length;
  const onWords = build.documents.flatMap((d) => d.words).filter((w) => w.timing).length;
  if (build.stats.wordTimes !== onWords) gaps.push('word times');
  if (build.stats.wordTimes + build.stats.wordTimesNotKept !== own('word'))
    gaps.push('word times not kept');
  if (build.stats.morphTimes !== own('morpheme')) gaps.push('morpheme times');
  return gaps;
}

// Sentence-context rows for hits inside one document's tree (view/
// documentView.js, or the editor's IgtDocument, which reads the same): the
// project Search tab, the vocabulary concordance and a LIFT export's examples
// all read a hit's sentence through these. Pure.

import { cpSlice } from '../../client/codepoint.js';
import { translationFieldOf, translationFieldsOf } from '../domain/sentenceRole.js';
import { message } from '../../messages.js';

const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};

// Locate hit entity ids inside one derived document. Returns sentence-grouped
// rows: { sentenceId, sentenceIndex, marks: [{begin,end}], notes: [parts] }.
// A note is parts as plaid-ui's labelParts gives them (a string drawn as it
// is, { isolate } in a <bdi>, and a message, which the screen shows in its
// language), so a value reads in its own direction and its
// copied text is the value itself (H2-8-1, REV-G4-R2-1). NoteLine.jsx draws
// them.
export function locateHits(doc, domain, hitIds) {
  const bySentence = new Map();
  const sentences = doc.sentences || [];
  const row = (s, idx) => {
    let r = bySentence.get(s.id);
    if (!r) {
      r = { sentenceId: s.id, sentenceIndex: idx, sentence: s, marks: [], notes: [], tokenIds: [] };
      bySentence.set(s.id, r);
    }
    return r;
  };
  // `hit` is the token (word or morpheme) that matched, recorded so a row can
  // name what it found. The mark always covers the word.
  const mark = (r, token, hit = token) => {
    if (!r.marks.some((m) => m.begin === token.begin && m.end === token.end)) {
      r.marks.push({ begin: token.begin, end: token.end });
    }
    if (hit?.id && !r.tokenIds.includes(hit.id)) r.tokenIds.push(hit.id);
  };

  const sentenceScope = domain.kind === 'span' && domain.scope === 'sentence';
  sentences.forEach((s, idx) => {
    if (sentenceScope) {
      const span = s.annotations?.[domain.field];
      if (span?.id && hitIds.has(span.id)) {
        const r = row(s, idx);
        r.notes.push([`${domain.field}: `, { isolate: [String(span.value ?? '')] }]);
      }
      return;
    }
    for (const tok of s.tokens || []) {
      if ((domain.kind === 'token' || domain.kind === 'lexicon') && hitIds.has(tok.id)) {
        mark(row(s, idx), tok);
      }
      if (domain.kind === 'span' && domain.scope === 'word') {
        const span = tok.annotations?.[domain.field];
        if (span?.id && hitIds.has(span.id)) {
          const r = row(s, idx);
          mark(r, tok);
          r.notes.push([`${domain.field}: `, { isolate: [String(span.value ?? '')] }]);
        }
      }
      for (const m of tok.morphemes || []) {
        if ((domain.kind === 'morpheme' || domain.kind === 'lexicon') && hitIds.has(m.id)) {
          const r = row(s, idx);
          mark(r, tok, m);
          if (domain.kind === 'morpheme')
            r.notes.push([message('morpheme:'), ' ', { isolate: [morphFormOf(m)] }]);
        }
        if (domain.kind === 'span' && domain.scope === 'morpheme') {
          const span = m.annotations?.[domain.field];
          if (span?.id && hitIds.has(span.id)) {
            const r = row(s, idx);
            mark(r, tok);
            r.notes.push([
              { isolate: [morphFormOf(m)] },
              ` · ${domain.field}: `,
              { isolate: [String(span.value ?? '')] },
            ]);
          }
        }
      }
    }
  });
  return [...bySentence.values()];
}

// Build sentence-context rows for one derived document: slice the sentence text
// (code points), rebase the hit marks to be sentence-relative, and pull the
// translation from the field whose role is translation (none without one).
// Shared by project search + the vocab concordance.
// Sentence fields come from the doc's OWN layerInfo, so this works for documents
// from any project (the vocab concordance spans projects).
export function buildContextRows(doc, domain, hitIds) {
  const translationFields = translationFieldsOf(doc.layerInfo.spanLayers?.sentence);
  return locateHits(doc, domain, hitIds)
    .map((r) => {
      const s = r.sentence;
      const base = s.begin;
      const text = cpSlice(doc.body || '', s.begin, s.end);
      const field = translationFieldOf(translationFields, s.annotations);
      const translation = (field && s.annotations[field].value) || '';
      return {
        sentenceId: r.sentenceId,
        sentenceIndex: r.sentenceIndex,
        text,
        marks: r.marks
          .map((m) => ({ begin: m.begin - base, end: m.end - base }))
          .sort((a, b) => a.begin - b.begin),
        // Absolute offset of the first hit, for the editor to focus that word.
        hitBegin: r.marks.length ? Math.min(...r.marks.map((m) => m.begin)) : null,
        notes: r.notes,
        translation,
        // The matched tokens (word or morpheme ids), for a row to act on.
        tokenIds: r.tokenIds,
      };
    })
    .sort((a, b) => a.sentenceIndex - b.sentenceIndex);
}

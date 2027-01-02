// Load-time invariant checker for IGT documents.
//
// Runs when a document opens (IgtDocument.validateOnOpen, which writes nothing)
// and reports anything wrong. It is deliberately NARROW: plaid-core already
// enforces the structural invariants at write time — token extent bounds
// (begin<=end, within text), referential integrity (spans reference existing
// tokens in the right layer/doc), span non-emptiness, parent containment,
// overlap modes, vocab-link integrity — so re-checking them here would be pure
// noise. This only covers the APP-LEVEL contracts the server cannot know:
//
//   Genuinely un-healable contracts where the right repair needs a human
//   (we cannot pick it unambiguously), so we only warn. An orphan morpheme or
//   a doubled annotation cannot be stored any more: the server's layer rules
//   refuse or repair them in the write that would make one
//   (igtConstraints.js).
//
// Pure function. Returns findings [{severity, code, message, context}]; the
// caller logs the lot and surfaces one consolidated toast. Never throws.

import { conflictingPairs, hasValidTimes } from './alignmentTimes.js';
import { checkTimings, readTiming, wordsBySegment } from './wordTimes.js';
import { collectMweLinks } from './mwe.js';
import { pieceGapsOf, separatorsIn } from '@ui/domain/pieces.js';
import { msg, t } from '@ui/lib/i18n.js';

const SEVERITY = { ERROR: 'error', WARNING: 'warning', NOTE: 'note' };

// What is said of the words whose time is wrong, by `checkTimings`' problem.
const WORD_TIME_PROBLEMS = {
  reversed: [
    'word-time-reversed',
    msg(
      '{n, plural, one {# word has a time that does not end after it starts.} other {# words have a time that does not end after it starts.}}',
    ),
  ],
  outside: [
    'word-time-outside',
    msg(
      '{n, plural, one {# word has a time outside the time of its segment.} other {# words have a time outside the time of their segment.}}',
    ),
  ],
  overlap: [
    'word-time-overlap',
    msg(
      '{n, plural, one {# word has a time that overlaps another word in its segment.} other {# words have a time that overlaps another word in their segment.}}',
    ),
  ],
};

export function validateIgtDocument(
  layerInfo,
  alignmentTokens = [],
  { sentences = [], vocabularies = {} } = {},
) {
  const findings = [];
  const add = (severity, code, message, context = {}) =>
    findings.push({ severity, code, message, context });

  // --- Un-healable app contracts (warn, a repair needs a human) ---
  // Alignment timing must be non-inverted (timeEnd >= timeBegin). It lives in
  // opaque token metadata the server does not validate, and the repair (swap
  // the bounds vs. clear them) is ambiguous, so we only report it.
  // A multi-word expression is drawn in the sentence of its first word. One
  // whose words sit in several sentences, or on a word that no longer exists,
  // is drawn short (partial) or not at all; only a person can say what it
  // should cover now.
  try {
    const drawn = new Set();
    for (const s of sentences || []) {
      for (const m of s.mwes || []) {
        drawn.add(m.linkId);
        if (m.partial) {
          add(
            SEVERITY.WARNING,
            'mwe-partial',
            t(
              'The multi-word expression "{form}" has words outside sentence {n}, or on words that no longer exist. Only its words in that sentence are shown.',
              { form: m.item?.form ?? '', n: (sentences.indexOf(s) ?? 0) + 1 },
            ),
            { linkId: m.linkId, sentenceId: s.id, tokens: m.tokenIds },
          );
        }
      }
    }
    for (const m of collectMweLinks(vocabularies)) {
      if (drawn.has(m.linkId)) continue;
      add(
        SEVERITY.WARNING,
        'mwe-undrawn',
        t(
          'The multi-word expression "{form}" has fewer than two words in the sentence of its first word, so it is not shown. Merge the sentences back to show it.',
          { form: m.item?.form ?? '' },
        ),
        { linkId: m.linkId, tokens: m.tokenIds },
      );
    }
  } catch (err) {
    add(
      SEVERITY.ERROR,
      'mwe-check-failed',
      t('Multi-word expression check threw: {error}', { error: String(err?.message || err) }),
    );
  }

  // A morpheme in several pieces has a "_" in its form for each gap in its
  // list. Everything reads the shorter of the two, and which one is wrong is a
  // person's to say.
  (sentences || []).forEach((s, i) => {
    for (const word of s.tokens || []) {
      for (const m of word.morphemes || []) {
        const gaps = pieceGapsOf(m.metadata);
        if (!gaps || gaps.length === separatorsIn(m.metadata.form)) continue;
        add(
          SEVERITY.WARNING,
          'pieces-mismatch',
          t(
            'The morpheme "{form}" in sentence {n} is in several pieces, and its form does not have one "_" for each gap between them.',
            { form: m.metadata.form ?? '', n: i + 1 },
          ),
          { id: m.id, sentenceId: s.id, gaps },
        );
      }
    }
  });

  conflictingPairs(alignmentTokens || []).forEach(([a, b]) => {
    add(
      SEVERITY.WARNING,
      'alignment-time-overlap',
      t(
        'Two segments overlap in time without different speakers ({aBegin}-{aEnd} and {bBegin}-{bEnd}). Only cross-talk between labelled speakers may overlap.',
        {
          aBegin: String(a.metadata?.timeBegin),
          aEnd: String(a.metadata?.timeEnd),
          bBegin: String(b.metadata?.timeBegin),
          bEnd: String(b.metadata?.timeEnd),
        },
      ),
      { ids: [a.id, b.id], speakers: [a.metadata?.speaker ?? null, b.metadata?.speaker ?? null] },
    );
  });

  (alignmentTokens || []).forEach((token) => {
    const tb = token.metadata?.timeBegin;
    const te = token.metadata?.timeEnd;
    if (typeof tb === 'number' && typeof te === 'number' && te < tb) {
      add(
        SEVERITY.WARNING,
        'alignment-time-inverted',
        t('A segment ends ({end}) before it starts ({begin}).', {
          end: String(te),
          begin: String(tb),
        }),
        { id: token.id, begin: token.begin, end: token.end, timeBegin: tb, timeEnd: te },
      );
    }
  });

  // The times of words (wordTimes.js), one finding for each kind of fault with
  // the words that have it. A time out of date is no fault: the count of them
  // is a note, which shows no notice (plaid-ui integrityToast.js).
  const timed = (sentences || [])
    .flatMap((s) => s.tokens || [])
    .filter((word) => readTiming(word.metadata));
  if (timed.length) {
    const faults = new Map();
    let outOfDate = 0;
    for (const { segment, words } of wordsBySegment(timed, alignmentTokens || [])) {
      const checked = checkTimings(
        words.map((word) => ({ text: word.content, timing: readTiming(word.metadata) })),
        segment && hasValidTimes(segment) ? segment.metadata : null,
      );
      outOfDate += checked.outOfDate.length;
      for (const { index, problem } of checked.problems) {
        if (!faults.has(problem)) faults.set(problem, []);
        faults.get(problem).push(words[index].id);
      }
    }
    for (const [problem, [code, message]] of Object.entries(WORD_TIME_PROBLEMS)) {
      const ids = faults.get(problem);
      if (ids) add(SEVERITY.WARNING, code, t(message, { n: ids.length }), { ids });
    }
    if (outOfDate) {
      add(
        SEVERITY.NOTE,
        'word-time-out-of-date',
        t(
          '{n, plural, one {# word has a time that was set on another spelling of it.} other {# words have a time that was set on another spelling of them.}}',
          { n: outOfDate },
        ),
        { count: outOfDate },
      );
    }
  }

  return findings;
}

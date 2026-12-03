// What a comment in this app is attached to, said in words.
//
// A comment carries only `(entityType, entityId)`, which is enough where the
// badge sits and useless in a Comments tab, which would otherwise be a list of
// uuids. This walks the document once and builds `entityId -> descriptor` so a
// thread can say "Sentence 4".
//
// Comments here are SENTENCE and DOCUMENT level only, by ruling: no per-word or
// per-annotation threads. So the index is small, and a thread that names
// anything else is on a layer this app does not show: the Comments tab files it
// under "On other layers" while the document holds it, and as outdated once it
// is gone.
//
// `anchorCaption` lives in plaid-ui: it does not depend on what a document
// looks like. Re-exported so this file is the one place the app asks about an
// anchor.

import { anchorExcerpt, documentAnchor, quoted } from '@ui/domain/commentAnchors';
import { language, t } from '@ui/lib/i18n.js';

export { anchorCaption } from '@ui/domain/commentAnchors';

/**
 * The anchor index for one document: its own thread, and one per sentence.
 *
 * A sentence is labelled by its `sent_id` when it has one, since that is the
 * name the corpus already gave it and the one that will still mean something in
 * an exported file. Its position is the fallback and always the sub-heading, so
 * a reader can find it either way.
 *
 * `order` is the position for text-order sorting: the document first, then each
 * sentence in turn.
 */
export function buildAnchorIndex(doc, kept = keptAnchors) {
  const index = new Map();
  if (!doc) return index;

  index.set(doc.id, documentAnchor(doc));

  const lang = language();
  (doc.sentences || []).forEach((sentence, index_) => {
    // A row an edit left as it was is the same object (keptSentenceRows), and
    // its anchor is the one worked out for it at the same place before.
    const known = kept?.get(sentence);
    if (known && known.index_ === index_ && known.lang === lang) {
      index.set(sentence.id, known.anchor);
      return;
    }
    const anchor = sentenceAnchor(sentence, index_);
    kept?.set(sentence, { index_, lang, anchor });
    index.set(sentence.id, anchor);
  });

  return index;
}

// Each row's anchor, by the row, while the row is kept.
const keptAnchors = new WeakMap();

function sentenceAnchor(sentence, index_) {
  const sentId = sentence.sentenceToken?.metadata?.sent_id;
  const position = t('Sentence {n}', { n: index_ + 1 });
  const excerpt = anchorExcerpt(sentence.text);
  return {
    kind: 'sentence',
    label: sentId ? String(sentId) : position,
    detail: sentId ? `${position} · ${quoted(excerpt)}` : quoted(excerpt),
    excerpt,
    sentenceIndex: index_,
    sentenceId: sentence.id,
    jumpId: sentence.id,
    order: [index_],
  };
}

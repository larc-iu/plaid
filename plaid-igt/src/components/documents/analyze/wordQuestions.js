import { baselineLossSentence } from '../baseline/useBaselineOperations.js';
import { countSubWordAnnotationLoss } from '@/domain/annotationLoss.js';
import { hasLoss, lossPhrase } from '@ui/domain/annotationLoss.js';
import { removedStretches } from '@ui/lib/editLog.js';
import { t } from '@ui/lib/i18n.js';

// What the question before a word is split or joined in Analyze says, or ''
// when nothing is lost and none is asked.

/** A word respelled with a space, by its `gaps` (respell.js splitWord): what Edit text asks. */
export function splitQuestion(doc, gaps) {
  const words = (doc.layerInfo?.primaryTokenLayer?.tokens || []).map((w) => [w.begin, w.end]);
  const removed = removedStretches(doc.body || '', gaps, words);
  return removed.length ? baselineLossSentence(doc, removed) : '';
}

/** `words` joined into one: what a merge of them on the Tokenize tab counts. */
export function joinQuestion(doc, words) {
  const loss = countSubWordAnnotationLoss(doc.layerInfo, doc.vocabularies, words);
  if (!hasLoss(loss)) return '';
  const what = lossPhrase(loss);
  const cut = lossPhrase(loss.shortened);
  return [
    t('Joins {n} words.', { n: words.length }),
    what && t('Deletes {what}.', { what }),
    cut && t('Shortens {cut}.', { cut }),
  ]
    .filter(Boolean)
    .join(' ');
}

// The words for how a structure's turn went, in the waiting view, the chat's
// working line and its messages (useElanAssistant.js).

import { t } from '@ui/lib/i18n.js';

// Why a structure had no answer, from the service's code (plaid-agent
// core/fill.py WHY), or null where the page has no words for it.
export const WHY = {
  busy: () => t('assistant busy'),
  'too-long': () => t('request too long'),
  timeout: () => t('no reply in time'),
  empty: () => t('empty answer'),
  cut: () => t('answer cut off'),
  unreadable: () => t('unreadable answer'),
  'spend-limit': () => t('spending limit reached'),
  refused: () => t('request refused'),
  'bad-request': () => t('request not valid'),
  failed: () => t('service error'),
};

/**
 * A structure's state in a run (useElanAssistant `line`), with its count
 * where `counts`: what the service said of its call, or the result.
 */
export const stateText = (line, { counts = true } = {}) => {
  switch (line.phase) {
    case 'sent':
      return t('sent, no reply yet');
    case 'thinking':
      return counts
        ? t('thinking, {n, plural, one {# character} other {# characters}}', { n: line.chars })
        : t('thinking');
    case 'writing':
      return counts
        ? t('writing, {n, plural, one {# character} other {# characters}}', { n: line.chars })
        : t('writing');
    case 'again':
      return counts && line.chars
        ? t('asking again, {n, plural, one {# character} other {# characters}}', {
            n: line.chars,
          })
        : t('asking again');
    case 'done':
      return line.set
        ? t('done, {n, plural, one {# tier assigned} other {# tiers assigned}}', { n: line.set })
        : t('done, no change');
    case 'failed':
      return WHY[line.why] ? t('no answer ({why})', { why: WHY[line.why]() }) : t('no answer');
    default:
      return t('waiting');
  }
};

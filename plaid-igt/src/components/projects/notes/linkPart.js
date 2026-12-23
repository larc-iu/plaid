// A link in the prose of a note as SafeMarkdown draws it: a small chip with the
// form and its gloss, or the number and opening words of a sentence. It is an
// anchor to the place in Analyze while there is one.

import { t } from '@ui/lib/i18n.js';
import { hrefOfTarget } from './noteLinks.js';

const CHIP =
  'rounded border px-1 py-px text-[0.95em] !text-foreground !no-underline [box-decoration-break:clone]';
const LOOK = {
  ok: 'border-border bg-muted/60 hover:bg-accent',
  gone: 'border-dashed border-muted-foreground/60 !text-muted-foreground',
};
const QUIET = 'text-muted-foreground';
const MARK = {
  changed: () => t('changed'),
  gone: () => t('deleted'),
};

const OPENING = 4;
/** The opening words of a sentence's text. */
export const openingOf = (text) => {
  const words = text.split(' ');
  return words.length > OPENING ? `${words.slice(0, OPENING).join(' ')} …` : text;
};

/** The part for a link that stands so (standingOf). */
export const linkPart = ({ state, at, reads, link }, projectId) => {
  const { text, gloss, number } = reads;
  const parts = link.token
    ? [
        { own: true, className: 'font-text', text },
        ...(gloss ? [{ text: ' ' }, { own: true, className: QUIET, text: `‘${gloss}’` }] : []),
      ]
    : [
        { className: QUIET, text: `#${number}` },
        { text: ' ' },
        { own: true, className: 'font-text', text: openingOf(text) },
      ];
  const mark = MARK[state]?.();
  if (mark) parts.push({ text: ' ' }, { className: 'text-xs italic', text: mark });
  return {
    name: link.handle,
    className: `${CHIP} ${LOOK[state] ?? LOOK.ok}`,
    href: at ? hrefOfTarget(projectId, at) : undefined,
    parts,
  };
};

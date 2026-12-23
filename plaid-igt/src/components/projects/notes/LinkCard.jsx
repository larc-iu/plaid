import { useEffect, useRef, useState } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@ui/components/ui/popover';
import { t } from '@ui/lib/i18n.js';
import { SentenceLine } from './SentenceLine.jsx';

const OPEN_AFTER_MS = 250;
const CLOSE_AFTER_MS = 200;

const Reading = ({ reads: { text, gloss, document, number } }) => (
  <>
    <bdi className="font-text">{text}</bdi>
    {gloss && <bdi> ‘{gloss}’</bdi>}, <bdi className="font-text">{document}</bdi> #{number}
  </>
);

/** The sentence a link is to, with the piece of it highlighted, or how a deleted
 * one read. */
const Target = ({ standing: { state, at, link }, page }) => {
  const token = at && (at.morpheme ?? at.word);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {state === 'gone' && <p>{t('Deleted from its text.')}</p>}
      {state === 'error' && <p>{t('Failed to load this sentence.')}</p>}
      {state !== 'ok' && (
        <p className="text-muted-foreground" data-linked-as>
          {t('When linked:')} <Reading reads={link.was} />
        </p>
      )}
      {at && (
        <SentenceLine
          projectId={page.projectId}
          row={at.row}
          fields={page.fields}
          matched={
            token && new Map([[token.id, { elements: [0], fields: new Map(), entries: new Map() }]])
          }
        />
      )}
    </div>
  );
};

/** Prose whose links (linkPart) show their sentence while the pointer or the
 * keyboard is on them. */
export const LinkCard = ({ page, children }) => {
  const [handle, setHandle] = useState(null);
  const anchor = useRef(null);
  const timer = useRef(null);
  const after = (ms, next) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setHandle(next), ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const over = (ms) => (e) => {
    const chip = e.target.closest?.('[data-part]');
    if (!chip) return;
    anchor.current = chip;
    after(ms, chip.dataset.part);
  };
  const leave = (e) => {
    if (e.target.closest?.('[data-part]')) after(CLOSE_AFTER_MS, null);
  };
  const standing = handle && page.readHandle(handle).link;
  return (
    <div onMouseOver={over(OPEN_AFTER_MS)} onMouseOut={leave} onFocus={over(0)} onBlur={leave}>
      {children}
      <Popover open={!!standing} onOpenChange={(open) => !open && setHandle(null)}>
        <PopoverAnchor virtualRef={anchor} />
        {standing && (
          <PopoverContent
            align="start"
            collisionPadding={8}
            className="max-h-96 w-[36rem] max-w-[calc(100vw-1rem)] overflow-y-auto p-3"
            data-link-card
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onMouseEnter={() => clearTimeout(timer.current)}
            onMouseLeave={() => after(CLOSE_AFTER_MS, null)}
          >
            <Target standing={standing} page={page} />
          </PopoverContent>
        )}
      </Popover>
    </div>
  );
};

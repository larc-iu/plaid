import { Tooltip, TooltipContent, TooltipTrigger } from '@ui/components/ui/tooltip';
import { t } from '@ui/lib/i18n.js';

/**
 * The mark after a test document's name (a held-out one) in the Documents list: a quiet
 * gray chip, since colour is kept for scope and provenance. Its meaning is in
 * a tooltip and, for a screen reader, in the link's own text.
 */
export const HeldOutMark = () => (
  <Tooltip>
    <TooltipTrigger asChild>
      <span
        className="ms-2 inline-block rounded border px-1.5 align-[0.1em] font-sans text-xs font-normal text-muted-foreground"
        data-held-out
      >
        {t('Test')}
        <span className="sr-only">
          {' '}
          {t('Models are scored on this document and do not learn from it.')}
        </span>
      </span>
    </TooltipTrigger>
    <TooltipContent>
      {t('Models are scored on this document and do not learn from it.')}
    </TooltipContent>
  </Tooltip>
);

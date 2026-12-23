import { Check } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { t } from '@ui/lib/i18n.js';

/** Says a part of a note is machine-made and unchecked, with the button that
 * accepts it as it is. */
export const MachineMark = ({ onAccept }) => (
  <span
    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs"
    data-machine-made
  >
    <span className="plaid-prov--machine">{t('Machine-made')}</span>
    <Button
      variant="ghost"
      size="icon"
      className="h-6 w-6 text-muted-foreground"
      title={t('Accept')}
      aria-label={t('Accept')}
      onClick={onAccept}
    >
      <Check className="h-3.5 w-3.5" />
    </Button>
  </span>
);

import { useState } from 'react';
import { Button } from '@ui/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@ui/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/ui/select';
import { t } from '@ui/lib/i18n.js';
import { RoleChoice } from './SearchEditor.jsx';

/** Where a loose search or example goes: a claim, and a role in it. */
export const MoveDialog = ({ claims, onMove, onClose }) => {
  const [claimId, setClaimId] = useState(claims[0].id);
  const [role, setRole] = useState('evidence');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('Move to claim')}</DialogTitle>
        </DialogHeader>
        <Select value={claimId} onValueChange={setClaimId}>
          <SelectTrigger aria-label={t('Claim')} className="[&>span]:truncate">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-w-md">
            {claims.map((c, i) => (
              <SelectItem key={c.id} value={c.id}>
                {t('{n}. {claim}', { n: i + 1, claim: c.claim || t('Untitled') })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div>
          <RoleChoice value={role} onChange={setRole} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button onClick={() => onMove(claimId, role)}>{t('Move')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

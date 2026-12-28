import { useEffect, useId, useState } from 'react';
import { Button } from '../ui/button.jsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.jsx';
import { Input } from '../ui/input.jsx';
import { byteSize } from '../../lib/byteSize.js';
import { isEnter } from '../../lib/chords.js';
import { humanizeError } from '../../lib/errors.js';
import { notifyError } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';

const UNITS = { MB: 1_000_000, GB: 1_000_000_000 };

// A limit as a number and its unit, exactly: GB where it comes to tenths.
const asAmount = (bytes) => {
  const unit = bytes >= UNITS.GB && bytes % (UNITS.GB / 10) === 0 ? 'GB' : 'MB';
  return { amount: String(bytes / UNITS[unit]), unit };
};

const choiceOf = ({ ownLimit, maxBytes }) => {
  if (!ownLimit) return 'server';
  return maxBytes == null ? 'none' : 'own';
};

/**
 * How much a project's files may take together, for an admin to set: the
 * server's setting, a size of the project's own, or no limit. `usage` is the
 * project's `fileUsage`, and `onSaved` has the caller read the project again.
 */
export function ChangeLimitDialog({ client, projectId, usage, onClose, onSaved }) {
  const [choice, setChoice] = useState(() => choiceOf(usage));
  const [{ amount, unit }, setLimit] = useState(() =>
    usage.maxBytes == null ? { amount: '', unit: 'GB' } : asAmount(usage.maxBytes),
  );
  const [saving, setSaving] = useState(false);
  // The server's limits, null until they are read. No size among them is no
  // limit.
  const [server, setServer] = useState(null);
  const name = useId();

  useEffect(() => {
    let open = true;
    client.server
      .limits()
      .then((limits) => open && setServer(limits))
      .catch(() => {});
    return () => {
      open = false;
    };
  }, [client]);

  const bytes = Math.round(Number(amount) * UNITS[unit]);
  const valid = choice !== 'own' || (bytes > 0 && bytes <= Number.MAX_SAFE_INTEGER);

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      await client.projects.setFilesLimit(projectId, { server: null, own: bytes, none: 0 }[choice]);
      await onSaved?.();
      onClose();
    } catch (error) {
      notifyError(humanizeError(error), t('Failed to change the limit'));
      setSaving(false);
    }
  };

  let serverLabel = t('Server setting');
  if (server) {
    serverLabel = server.projectFilesBytes
      ? t('Server setting ({max})', { max: byteSize(server.projectFilesBytes) })
      : t('Server setting (no limit)');
  }

  const option = (value, label) => (
    <label className="flex cursor-pointer items-center gap-2">
      <input
        type="radio"
        name={name}
        value={value}
        className="h-4 w-4 accent-primary"
        checked={choice === value}
        disabled={saving}
        onChange={() => setChoice(value)}
        onKeyDown={(e) => isEnter(e) && save()}
      />
      {label}
    </label>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('File limit')}</DialogTitle>
          <DialogDescription>{t('Recordings count toward the limit.')}</DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label={t('File limit')} className="flex flex-col gap-3 text-sm">
          {option('server', serverLabel)}
          <div className="flex items-center gap-2">
            {option('own', t('Limit for this project'))}
            <Input
              type="number"
              min="0"
              step="any"
              className="w-28"
              aria-label={t('Limit size')}
              value={amount}
              disabled={saving}
              // Not on focus: Tab passes through here on its way to Save.
              onClick={() => setChoice('own')}
              onChange={(e) => {
                setChoice('own');
                setLimit({ amount: e.target.value, unit });
              }}
              onKeyDown={(e) => isEnter(e) && save()}
            />
            <select
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              aria-label={t('Limit unit')}
              value={unit}
              disabled={saving}
              onChange={(e) => {
                setChoice('own');
                setLimit({ amount, unit: e.target.value });
              }}
            >
              <option value="MB">{t('MB')}</option>
              <option value="GB">{t('GB')}</option>
            </select>
          </div>
          {option('none', t('No limit'))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t('Cancel')}
          </Button>
          <Button onClick={save} disabled={!valid || saving}>
            {saving ? t('Saving…') : t('Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

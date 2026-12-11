import { useState } from 'react';
import { ServiceRunDialog } from './ServiceRunDialog.jsx';
import { ServiceMethodRow } from './ServiceMethodRow.jsx';
import { ServiceRunButton } from './ServiceRunButton.jsx';
import { heldBy, runHeldNotice } from './runHeld.js';
import { t } from '../../lib/i18n.js';

// A run of one service spot: the button and the dialog behind it, with one
// method row. The dialog closes when the run is started, and the run belongs
// to the caller: the banner over the document shows it, with Stop. While it
// holds the document (`writeLock` names it by `label`), the button turns and
// is disabled. `onRun` is started as the dialog closes. `onLaunch`, given
// instead, keeps the dialog open until the run has started, and open with
// the reason when it did not (ServiceRunDialog).
//
// What blocks a run is said in the dialog, beside the Run it disables:
// `blockedHint` (the app's own reason), else another run holding the document
// (`writeLock`). No service online is the method row's to say, once: with a
// `noun`, as "No parsing service is online for this project.", or "Looking
// for a parsing service." while `isDiscovering`. A caller that translates
// passes those two sentences whole instead, as `noneOnline` and `searching`
// (each wins over `noun` for its own state). `blocked` disables Run with
// nothing said. Each time the dialog opens, a destructive opt-in such as
// Overwrite is off again (useServiceParams' `disarm`), so it covers one run
// only. `onOpen` runs each time the dialog opens. `size` is the
// button's (`sm` on an annotation tab's RunBar). `children` sit under the
// method row: what else the run takes (the channels of a recording, say).
export function ServiceSpotDialog({
  label,
  icon,
  description,
  spot,
  onRun,
  onLaunch = null,
  onCloseWhileStarting = null,
  writeLock = null,
  blockedHint = null,
  noun = null,
  searching = null,
  noneOnline = null,
  isDiscovering = false,
  onOpen = null,
  disabled = false,
  blocked = false,
  size,
  children = null,
}) {
  const [open, setOpen] = useState(false);
  const running = heldBy(writeLock, label);
  // The lock is this spot's own while its run starts (`onLaunch`): the dialog
  // is waiting for that run, not blocked by it.
  const notice = blockedHint ?? (running ? null : runHeldNotice(writeLock));
  const emptyHint = isDiscovering
    ? (searching ?? (noun ? t('Looking for a {noun} service.', { noun }) : undefined))
    : (noneOnline ??
      (noun ? t('No {noun} service is online for this project.', { noun }) : undefined));

  return (
    <>
      <ServiceRunButton
        label={label}
        icon={icon}
        onClick={() => {
          spot.params.disarm?.();
          setOpen(true);
          onOpen?.();
        }}
        running={running}
        disabled={disabled || running}
        size={size}
      />

      <ServiceRunDialog
        open={open}
        onOpenChange={setOpen}
        title={label}
        icon={icon}
        description={description}
        notice={notice}
        runLabel={label}
        onRun={() => {
          setOpen(false);
          onRun();
        }}
        onLaunch={onLaunch}
        onCloseWhileStarting={onCloseWhileStarting}
        runDisabled={
          blocked || !!notice || !!spot.empty || Object.keys(spot.params.errors).length > 0
        }
      >
        <ServiceMethodRow spot={spot} emptyHint={emptyHint} />
        {children}
      </ServiceRunDialog>
    </>
  );
}

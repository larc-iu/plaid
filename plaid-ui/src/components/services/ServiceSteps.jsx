import { useState } from 'react';
import { ChevronDown, ChevronRight, Info } from 'lucide-react';
import { getServiceSummary } from '@larc-iu/plaid-client';
import { Button } from '../ui/button.jsx';
import { Label } from '../ui/label.jsx';
import { Switch } from '../ui/switch.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.jsx';
import { SafeMarkdown } from '../shared/markdown.jsx';
import { useDisarmOnShow } from '../../hooks/useServiceSpot.js';
import { ServiceMethodChoice, ServiceMethodOptions } from './ServiceMethodRow.jsx';
import { t } from '../../lib/i18n.js';

// The steps of a run of several, one line each: a checkbox with the step's
// name, its method, its Options when the method declares any, and a help
// popover. A step that cannot run says why in its method's place. The Options
// of one step are open at a time, none when the dialog opens (the dialog
// mounts its body each time it opens). Used by Auto-analyze and Speech-to-text.
//
//   lines:    [{ stepKey, label, on, disabled, spot, unavailable, note,
//              help, replace, replaces }], in the order the steps run.
//              `note` says why a step that cannot run is off, under its
//              line, and keeps its method's picker usable, so another method
//              that can run may be chosen.
//              `replace` labels a method's one-run opt-in `overwrite`, drawn
//              as a switch of its own, and `replaces` says it while the
//              options are closed. Without `replace`, `overwrite` is one more
//              option of the method's.
//   onToggle: (stepKey, on) when a step's checkbox changes.
//   idPrefix: what the lines' element ids start with, so two dialogs' ids
//             stay apart.
export function ServiceSteps({ lines, onToggle, idPrefix }) {
  const [openOptions, setOpenOptions] = useState(null);
  return (
    // One grid for every line, each line a subgrid of it, so the names'
    // column is as wide as the longest name and no name wraps.
    <div className="grid grid-cols-[max-content_minmax(0,1fr)_auto_auto] gap-x-3 gap-y-1">
      {lines.map((line) => (
        <StepLine
          key={line.stepKey}
          {...line}
          idPrefix={idPrefix}
          onToggle={onToggle}
          optionsOpen={openOptions === line.stepKey}
          onOptions={(show) => setOpenOptions(show ? line.stepKey : null)}
        />
      ))}
    </div>
  );
}

// Whether a step's chosen method has options to show: it runs, and its method
// declares any.
const hasOptions = ({ on, unavailable, spot }) =>
  !!on && !unavailable && (spot?.params?.schema?.length ?? 0) > 0;

// Whether the line draws the shared one-run opt-in `overwrite` as a switch of
// its own: the method declares it, and the step says what it replaces.
const hasReplace = (spot, replace) =>
  !!replace && !!spot?.params?.schema?.some((p) => p.key === 'overwrite' && p.type === 'boolean');

// What a step's line says about its options while they are closed: an option
// that keeps Run disabled (a required one not set), else a replace switch
// that is on.
const optionsFact = (line) => {
  if (!hasOptions(line)) return null;
  const { params } = line.spot;
  const error = Object.values(params.errors ?? {})[0];
  if (error) return { text: error, error: true };
  if (hasReplace(line.spot, line.replace) && params.values?.overwrite === true) {
    return { text: line.replaces };
  }
  return null;
};

// One step on one line. Its options open under its method, inside its own
// group, so they end before the next step.
const StepLine = (line) => {
  const {
    stepKey,
    label,
    on,
    disabled = false,
    onToggle,
    spot = null,
    unavailable = null,
    help,
    note = null,
    replace,
    idPrefix,
    optionsOpen,
    onOptions,
  } = line;
  // The one-run opt-ins go back to their defaults each time the dialog opens.
  useDisarmOnShow(spot);
  const id = `${idPrefix}-step-${stepKey}`;
  const optionsId = `${idPrefix}-options-${stepKey}`;
  const withOptions = hasOptions(line);
  const shown = optionsOpen && withOptions;
  const fact = note ? { text: note, note: true } : shown ? null : optionsFact(line);
  let methodShown = null;
  if (unavailable) methodShown = <p className="text-sm text-muted-foreground">{unavailable}</p>;
  else if (spot)
    methodShown = (
      <ServiceMethodChoice spot={spot} disabled={!on && !note} compact ariaLabel={t('Method')} />
    );
  return (
    <div role="group" aria-label={label} className="col-span-4 grid grid-cols-subgrid items-center">
      <label htmlFor={id} className="flex min-h-9 items-center gap-2 text-sm font-medium">
        <input
          id={id}
          type="checkbox"
          className="h-4 w-4 accent-primary"
          checked={on}
          disabled={disabled}
          onChange={(e) => onToggle(stepKey, e.target.checked)}
          aria-label={label}
        />
        <span className={disabled ? 'text-muted-foreground' : undefined}>{label}</span>
      </label>
      <div className={`min-w-0 ${on || unavailable || note ? '' : 'opacity-60'}`}>
        {methodShown}
      </div>
      <div>
        {withOptions && (
          <button
            type="button"
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            aria-expanded={shown}
            aria-controls={shown ? optionsId : undefined}
            onClick={() => onOptions(!shown)}
          >
            {shown ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            )}
            {t('Options')}
          </button>
        )}
      </div>
      <StepHelp label={t('About this step')} text={help} spot={unavailable ? null : spot} />
      {fact && (
        <p
          className={`col-start-2 col-end-5 pb-1 text-xs ${fact.error ? 'font-medium text-destructive' : fact.note ? 'text-muted-foreground' : 'font-medium text-foreground'}`}
        >
          {fact.text}
        </p>
      )}
      {shown && (
        <div
          id={optionsId}
          className="col-start-2 col-end-5 mb-2 mt-1 flex flex-col gap-2 border-s-2 ps-3"
        >
          <StepOptions idPrefix={`${idPrefix}-${stepKey}`} spot={spot} replace={replace} />
        </div>
      )}
    </div>
  );
};

// What a step does, and what its chosen method is: a built-in's line, or a
// service's own summary (its author's Markdown, through the shared renderer).
const StepHelp = ({ label, text, spot }) => {
  const service = spot?.service ?? null;
  const builtin = spot?.builtin ?? null;
  const summary = service ? getServiceSummary(service) : null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground"
          aria-label={label}
        >
          <Info className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      {/* Never taller than the room the window leaves it, or its end is off
          screen where no scrolling reaches it. */}
      <PopoverContent
        align="end"
        collisionPadding={8}
        className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-96 flex-col gap-2 overflow-y-auto"
      >
        <p className="text-sm">{text}</p>
        {builtin?.description && (
          <p className="text-sm text-muted-foreground">{builtin.description}</p>
        )}
        {service && summary && (
          <div>
            {service.serviceName && (
              <p className="mb-1 text-sm font-semibold">{service.serviceName}</p>
            )}
            <SafeMarkdown className="text-sm text-muted-foreground" breaks={false}>
              {summary}
            </SafeMarkdown>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};

// One step's options: its replace switch, labelled by what it replaces, then
// whatever else its method declares, and Reset for this step's alone.
const StepOptions = ({ idPrefix, spot, replace }) => {
  const switchId = `${idPrefix}-overwrite`;
  const withReplace = hasReplace(spot, replace);
  return (
    <>
      {withReplace && (
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            checked={spot.params.values?.overwrite === true}
            onCheckedChange={(v) => spot.params.setParam('overwrite', v)}
          />
          <Label htmlFor={switchId} className="text-sm font-normal">
            {replace}
          </Label>
        </div>
      )}
      <ServiceMethodOptions
        spot={spot}
        omit={withReplace ? ['overwrite'] : null}
        idPrefix={idPrefix}
        inlineBooleans
      />
    </>
  );
};

import { Label } from '../ui/label.jsx';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/select.jsx';
import { ServiceSummary } from './ServiceSummary.jsx';
import { ServiceParamForm } from './ServiceParamForm.jsx';
import { useDisarmOnShow } from '../../hooks/useServiceSpot.js';
import { t } from '../../lib/i18n.js';

// A spot's method and its options: the one block every run dialog uses, and
// the reason a built-in and a registered service look the same on screen.
// "Method" rather than "Service" or "Algorithm" because the list holds both.
//
// A destructive opt-in such as Overwrite covers one run: the row turns it
// off each time it is shown (useServiceParams' `disarm`). A run dialog
// mounts its rows each time it opens, so this holds in every dialog,
// whether the dialog's page outlives it (Transcribe on the Media tab) or
// not. A project default of on comes back on.
//
// The row is three parts, each exported for a dialog that lays them out
// apart (Auto-analyze puts the choice on its step's line and the options in
// a collapsed section): `ServiceMethodChoice`, `ServiceMethodOptions`, and
// useServiceSpot's `useDisarmOnShow`.
export function ServiceMethodRow({ spot, disabled = false, label = t('Method'), emptyHint }) {
  const { options, service, builtin } = spot;
  useDisarmOnShow(spot);
  // What the chosen method does, in a line. A service's longer summary stays
  // behind the info popover.
  const description = service?.description || builtin?.description || null;
  if (!options.length) {
    return emptyHint ? <p className="text-sm text-muted-foreground">{emptyHint}</p> : null;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <Label className="text-xs">{label}</Label>
        {service && <ServiceSummary service={service} />}
      </div>
      <ServiceMethodChoice spot={spot} disabled={disabled} />
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
      <ServiceMethodOptions spot={spot} disabled={disabled} />
    </div>
  );
}

// The method itself. One method is not a choice, so it is stated rather than
// offered. `compact` draws the picker as wide as its choice, for a line it
// shares with other things.
export function ServiceMethodChoice({ spot, disabled = false, compact = false, ariaLabel }) {
  const { options, selection, choose } = spot;
  if (!options.length) return null;
  if (options.length === 1) return <p className="text-sm">{options[0].label}</p>;
  return (
    <Select value={selection ?? ''} onValueChange={choose} disabled={disabled}>
      <SelectTrigger
        aria-label={ariaLabel}
        className={compact ? 'h-8 w-auto max-w-full gap-1 px-2' : undefined}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// The chosen method's declared parameters, and Reset once they differ from
// the defaults. `omit` names parameters the caller draws itself. `idPrefix`
// keeps the ids of two spots' forms in one dialog apart. `inlineBooleans` is
// ServiceParamForm's.
export function ServiceMethodOptions({
  spot,
  disabled = false,
  omit = null,
  idPrefix,
  inlineBooleans = false,
}) {
  const { params, fields } = spot;
  const schema = omit ? params.schema.filter((p) => !omit.includes(p.key)) : params.schema;
  if (!schema.length) return null;
  return (
    <>
      <ServiceParamForm
        schema={schema}
        values={params.values}
        errors={params.errors}
        onChange={params.setParam}
        fields={fields}
        disabled={disabled}
        idPrefix={idPrefix}
        inlineBooleans={inlineBooleans}
      />
      {params.isDirty && (
        <button
          type="button"
          onClick={params.reset}
          disabled={disabled}
          className="self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          {t('Reset options')}
        </button>
      )}
    </>
  );
}

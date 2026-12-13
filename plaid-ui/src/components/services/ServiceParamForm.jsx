import { Label } from '../ui/label.jsx';
import { Input } from '../ui/input.jsx';
import { Switch } from '../ui/switch.jsx';
import { Textarea } from '../ui/textarea.jsx';
import { Slider } from '../ui/slider.jsx';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/select.jsx';
import { t } from '../../lib/i18n.js';

// Renders a service's declared parameter schema as a form. Each field reports
// edits via onChange(key, value); the parent holds the values + validation
// `errors` (see useServiceParams). Returns null when the service declares no
// parameters.
//
// `fields` ({scope: [field name]}) is the project's annotation fields, which a
// `field` parameter is chosen from. Without it such a parameter is a text box.
// `idPrefix` keeps two forms in one dialog from sharing control ids.
// `inlineBooleans` draws a yes-or-no option as one row, its switch beside its
// label, for a form that sits in a narrow block under a line.
export function ServiceParamForm({
  schema,
  values,
  onChange,
  errors = {},
  fields = null,
  disabled = false,
  idPrefix = 'svc-param',
  inlineBooleans = false,
}) {
  if (!schema || schema.length === 0) return null;
  return (
    <div className="flex flex-wrap items-start gap-4">
      {schema.map((param) => (
        <ParamField
          key={param.key}
          param={param}
          value={values?.[param.key]}
          error={errors?.[param.key]}
          onChange={(v) => onChange(param.key, v)}
          fields={fields}
          disabled={disabled}
          idPrefix={idPrefix}
          inline={inlineBooleans && param.type === 'boolean'}
        />
      ))}
    </div>
  );
}

const FIELD_WIDTH = 260;

function ParamField({ param, value, error, onChange, fields, disabled, idPrefix, inline }) {
  const id = `${idPrefix}-${param.key}`;
  if (inline) {
    const note = error || param.description;
    return (
      <div className="flex w-full flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <Switch id={id} checked={!!value} onCheckedChange={onChange} disabled={disabled} />
          <Label htmlFor={id} className="text-sm font-normal">
            {param.label}
            {param.required ? ' *' : ''}
          </Label>
        </div>
        {note && (
          <p className={`ms-11 text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}>
            {note}
          </p>
        )}
      </div>
    );
  }
  const names = param.type === 'field' ? fields?.[param.scope] : null;
  const control = Array.isArray(names)
    ? fieldControl(id, names, value, onChange, disabled)
    : renderControl(id, param, value, onChange, disabled);
  // Every field is one column wide, so the fields of each row line up with the
  // rows above and below whatever their labels and descriptions say. Only a
  // list of choices may grow past it, to show its longest choice whole.
  return (
    <div
      className="flex flex-col gap-1.5"
      style={param.type === 'enum' ? { minWidth: FIELD_WIDTH } : { width: FIELD_WIDTH }}
    >
      <Label htmlFor={id} className="flex items-baseline justify-between gap-3 text-xs">
        <span>
          {param.label}
          {param.required ? ' *' : ''}
        </span>
        {param.type === 'number' && param.slider && (
          <span className="tabular-nums text-muted-foreground">{value ?? param.default}</span>
        )}
      </Label>
      {control}
      {error ? (
        <p className="text-xs text-destructive" style={{ maxWidth: 260 }}>
          {error}
        </p>
      ) : param.description ? (
        <p className="text-xs text-muted-foreground" style={{ maxWidth: 260 }}>
          {param.description}
        </p>
      ) : null}
    </div>
  );
}

// Snap a dragged value onto the declared step, so 0.15000000000000002 never
// reaches a service or a localStorage cache.
function round(value, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  return Number(value.toFixed(decimals));
}

// One of the project's fields at the parameter's scope.
function fieldControl(id, names, value, onChange, disabled) {
  return (
    <Select value={value ?? ''} onValueChange={onChange} disabled={disabled || !names.length}>
      <SelectTrigger id={id} style={{ width: 200 }}>
        <SelectValue placeholder={names.length ? t('Choose a field') : t('No fields')} />
      </SelectTrigger>
      <SelectContent>
        {names.map((name) => (
          <SelectItem key={name} value={name}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function renderControl(id, param, value, onChange, disabled) {
  switch (param.type) {
    case 'boolean':
      return <Switch id={id} checked={!!value} onCheckedChange={onChange} disabled={disabled} />;
    case 'number':
      // A number with a range and `slider` is dragged, not typed: the value
      // reads out beside the label so the control still states where it sits.
      if (param.slider && Number.isFinite(param.min) && Number.isFinite(param.max)) {
        const step = param.step || 1;
        const current = Number.isFinite(value) ? value : (param.default ?? param.min);
        return (
          <Slider
            id={id}
            aria-label={param.label}
            value={[current]}
            min={param.min}
            max={param.max}
            step={step}
            disabled={disabled}
            onValueChange={([v]) => onChange(round(v, step))}
          />
        );
      }
      return (
        <Input
          id={id}
          type="number"
          value={value ?? ''}
          min={param.min}
          max={param.max}
          step={param.step}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
          style={{ width: 200 }}
        />
      );
    case 'enum':
      // As wide as its longest choice needs, so a long one is read whole.
      return (
        <Select value={value ?? ''} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger id={id} style={{ minWidth: 200, width: 'auto', maxWidth: '100%' }}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(param.options || []).map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case 'multiselect': {
      const selected = Array.isArray(value) ? value : [];
      const toggle = (optValue, on) =>
        onChange(on ? [...selected, optValue] : selected.filter((v) => v !== optValue));
      return (
        <div className="flex flex-col gap-1">
          {(param.options || []).map((opt) => (
            <label key={opt.value} className="flex items-center gap-2 text-sm">
              <Switch
                checked={selected.includes(opt.value)}
                onCheckedChange={(on) => toggle(opt.value, on)}
                disabled={disabled}
              />
              {opt.label}
            </label>
          ))}
        </div>
      );
    }
    case 'string':
    default:
      if (param.multiline) {
        return (
          <Textarea
            id={id}
            value={value ?? ''}
            placeholder={param.placeholder}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            style={{ width: 260 }}
          />
        );
      }
      return (
        <Input
          id={id}
          type="text"
          value={value ?? ''}
          placeholder={param.placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          style={{ width: 200 }}
        />
      );
  }
}

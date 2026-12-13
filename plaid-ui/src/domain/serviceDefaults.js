// Project-level service defaults: which service (or app built-in) each
// integration spot should use by default, plus default parameter values.
// Stored in project config under the app's own namespace (`configNamespace`):
//
//   config.<app>.serviceDefaults = {
//     [task]: { service: { serviceId } | { builtin }, params: { ... },
//               fieldParams: { [param key]: span layer id } }
//   }
//
// `params` belong to the method `service` names. `fieldParams` are the
// project's default fields for the task, each named by its span layer's id so
// a rename never breaks it: they fill a `field` parameter of that key on every
// method of the task (a service's gloss field, say) with the field's current
// name, under the named method's own `params`. Setup and a one-off backfill
// write them, and maintainers edit them in Services settings.
//
// Maintainers edit this on the Services settings tab; editors read it to seed
// their selection. Per-user localStorage still overrides on top (resolution
// order: valid localStorage -> project default -> the first online service
// that declares `preferWhenNoDefault` -> spot built-in -> first online
// service).
//
// Selections are encoded as strings, shared by localStorage values and select
// option values:
//   'service:<serviceId>'  an external service
//   'builtin:<name>'       an app built-in implementation
//
// The built-in NAMES belong to the app that implements them, so each app keeps
// its own list of them.

import { prefersWhenNoDefault } from '@larc-iu/plaid-client';
import { configNamespace } from '../lib/uiConfig.js';

export const encodeServiceSelection = (serviceId) => `service:${serviceId}`;
export const encodeBuiltinSelection = (name) => `builtin:${name}`;

// 'service:x' / 'builtin:y' -> {kind, id}; null for anything else.
export const decodeSelection = (value) => {
  if (typeof value !== 'string') return null;
  if (value.startsWith('service:')) return { kind: 'service', id: value.slice('service:'.length) };
  if (value.startsWith('builtin:')) return { kind: 'builtin', id: value.slice('builtin:'.length) };
  return null;
};

// The config's {service: {serviceId}|{builtin}} shape <-> selection string.
export const selectionFromConfig = (entry) => {
  const svc = entry?.service;
  if (svc?.serviceId) return encodeServiceSelection(svc.serviceId);
  if (svc?.builtin) return encodeBuiltinSelection(svc.builtin);
  return null;
};

export const selectionToConfig = (selection) => {
  const decoded = decodeSelection(selection);
  if (!decoded) return null;
  return decoded.kind === 'service' ? { serviceId: decoded.id } : { builtin: decoded.id };
};

// The project's default entry for a spot: {service, params, fieldParams} or null.
export const readSpotDefault = (project, task) =>
  project?.config?.[configNamespace()]?.serviceDefaults?.[task] || null;

// A spot entry's default fields, {param key: span layer id}.
export const fieldParamsOf = (entry) =>
  entry?.fieldParams && typeof entry.fieldParams === 'object' ? entry.fieldParams : {};

// The same with each id read as the field's current name, through `fieldIds`
// ({scope: {name: id}}). An id no field has any more is left out.
export const fieldParamNames = (entry, fieldIds) => {
  const nameOf = new Map();
  for (const byName of Object.values(fieldIds || {})) {
    for (const [name, id] of Object.entries(byName || {})) nameOf.set(id, name);
  }
  return Object.fromEntries(
    Object.entries(fieldParamsOf(entry))
      .filter(([, id]) => nameOf.has(id))
      .map(([key, id]) => [key, nameOf.get(id)]),
  );
};

// Pick the selection an editor should start from. `services` are the spot's
// task-matching services; only ONLINE ones are runnable. `builtins` is a list
// of built-in names (always runnable). Returns a selection string or null.
// A service that says it prefers to be chosen where nothing else was (a model
// trained on this project, say) comes after the person's own choice and the
// project's default, and before the app's built-in. `builtinsLast` puts the
// built-in after the first online service too, for a spot whose built-in is
// the fallback when no service is online.
export const resolveInitialSelection = ({
  services = [],
  builtins = [],
  cached,
  projectDefault,
  builtinsLast = false,
}) => {
  const valid = (selection) => {
    const decoded = decodeSelection(selection);
    if (!decoded) return false;
    if (decoded.kind === 'builtin') return builtins.includes(decoded.id);
    return services.some((s) => s.serviceId === decoded.id && s.online !== false);
  };
  if (valid(cached)) return cached;
  const dflt = selectionFromConfig(projectDefault);
  if (valid(dflt)) return dflt;
  const preferred = services.find((s) => s.online !== false && prefersWhenNoDefault(s));
  if (preferred) return encodeServiceSelection(preferred.serviceId);
  const firstOnline = services.find((s) => s.online !== false);
  if (builtins.length && !(builtinsLast && firstOnline)) {
    return encodeBuiltinSelection(builtins[0]);
  }
  return firstOnline ? encodeServiceSelection(firstOnline.serviceId) : null;
};

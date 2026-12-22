import { useCallback, useEffect, useMemo, useState } from 'react';
import { filterServicesByTask, getParamSchema } from '@larc-iu/plaid-client';
import {
  decodeSelection,
  encodeServiceSelection,
  encodeBuiltinSelection,
  fieldParamNames,
  readSpotDefault,
  resolveInitialSelection,
  selectionFromConfig,
} from '../domain/serviceDefaults.js';
import { appPrefix } from '../lib/uiConfig.js';
import { useServiceParams } from './useServiceParams.js';

const EMPTY = [];

// One integration spot: the methods available for a task, which one is chosen,
// and that method's parameter form. A "method" is an app built-in or a
// registered service, and the two are interchangeable to a caller — which is
// what lets someone bring their own tokenizer or speech detector.
//
// Selection resolves cached choice -> project default -> first online service
// that declares `preferWhenNoDefault` -> first built-in -> first online
// service, and a choice is remembered per user in localStorage.
// A service that goes offline between runs falls back rather than leaving a
// dead selection in the box.
//
//   task:       one of TASKS
//   include:    (service) => boolean, which of the task's services the spot
//               offers, all of them when null. A module-level function, so
//               the list is not worked out again on each render.
//   project:    the open project (for its serviceDefaults)
//   services:   everything discovery returned, online or not
//   builtins:   [{ name, label, schema? }], always runnable, listed first
//   storageId:  localStorage namespace for this spot, e.g. 'tokenize'
//   seedParams: values to sit UNDER the project's defaults, for an argument the
//               app can answer from the project itself (UD seeds `language`).
//               A function of the chosen method's schema, or a plain object.
//   fields:     {scope: [field name]}, the project's annotation fields, which a
//               `field` parameter is chosen from. Null where there are none.
//   fieldRoles: {scope: {field name: role}}, the role each field's stored
//               Lexicon field holds, which fills a `field` parameter naming it.
//   fieldIds:   {scope: {field name: span layer id}}, what reads the project's
//               default fields (stored by id) as names.
// `params` without the keys the schema declares as field parameters.
const withoutFieldParams = (schema, params) => {
  const fieldKeys = new Set((schema || []).filter((p) => p?.type === 'field').map((p) => p.key));
  return Object.fromEntries(Object.entries(params || {}).filter(([k]) => !fieldKeys.has(k)));
};

export function useServiceSpot({
  task,
  include = null,
  project,
  services,
  builtins = EMPTY,
  storageId,
  seedParams = null,
  fields = null,
  fieldRoles = null,
  fieldIds = null,
}) {
  const selectionKey = `${appPrefix()}_${storageId}_service`;
  const [choice, setChoice] = useState(null);

  // Only ONLINE services can take work; discovery also returns services that
  // were seen on this project once and have since gone away.
  const online = useMemo(
    () =>
      filterServicesByTask(services, task).filter(
        (s) => s.online !== false && (!include || include(s)),
      ),
    [services, task, include],
  );

  const options = useMemo(() => {
    const fromBuiltins = builtins.map((b) => ({
      value: encodeBuiltinSelection(b.name),
      label: b.label,
      builtin: b,
      service: null,
    }));
    const fromServices = online.map((s) => ({
      value: encodeServiceSelection(s.serviceId),
      label: s.serviceName || s.serviceId,
      builtin: null,
      service: s,
    }));
    return [...fromBuiltins, ...fromServices];
  }, [builtins, online]);

  const projectDefault = readSpotDefault(project, task);

  // The user's live choice wins while it names a method that is still there;
  // otherwise fall back to the resolution order.
  const resolved = useMemo(
    () =>
      resolveInitialSelection({
        services: online,
        builtins: builtins.map((b) => b.name),
        cached: choice ?? readStored(selectionKey),
        projectDefault,
      }),
    [online, builtins, choice, selectionKey, projectDefault],
  );
  const selection = options.some((o) => o.value === resolved)
    ? resolved
    : (options[0]?.value ?? null);
  const selected = options.find((o) => o.value === selection) ?? null;

  const choose = useCallback(
    (value) => {
      setChoice(value);
      try {
        if (value) localStorage.setItem(selectionKey, value);
        else localStorage.removeItem(selectionKey);
      } catch {
        /* a blocked store only loses the choice for next time */
      }
    },
    [selectionKey],
  );

  // The chosen method's declared parameters: a service's `extras.parameters`,
  // or a built-in's own schema. Both persist under the spot's namespace.
  const decoded = decodeSelection(selection);
  const schema = useMemo(
    () =>
      selected?.service ? getParamSchema(selected.service) : (selected?.builtin?.schema ?? EMPTY),
    [selected],
  );
  const seeded = useMemo(
    () => (typeof seedParams === 'function' ? seedParams(schema) : seedParams),
    [seedParams, schema],
  );
  const params = useServiceParams({
    schema,
    // Remembered per project: a language typed in one is no answer in another.
    storageKey:
      selection && project?.id
        ? `${appPrefix()}_${storageId}_params_${project.id}_${selection}`
        : null,
    seedParams: seeded,
    fields,
    fieldRoles,
    fieldIds,
    // A project default's params belong to the method it names, and to no
    // other. Its default fields go to every method of the task. A field
    // parameter comes only from those, never from a name in `params`.
    defaultParams: {
      ...(projectDefault && selectionFromConfig(projectDefault) === selection
        ? withoutFieldParams(schema, projectDefault.params)
        : {}),
      ...fieldParamNames(projectDefault, fieldIds),
    },
  });

  return {
    options,
    selection,
    choose,
    service: selected?.service ?? null,
    builtin: selected?.builtin ?? null,
    isBuiltin: decoded?.kind === 'builtin',
    params,
    fields,
    // Nothing can run: no built-in, and no service online for this task.
    empty: options.length === 0,
  };
}

// Turns a spot's destructive opt-ins off once per showing of the component
// that calls it, not each time the form changes. A run dialog's method row
// calls it (ServiceMethodRow), so a ticked Overwrite covers one run. A step
// line shown with no method (a held step) disarms the spot it gains later.
export function useDisarmOnShow(spot) {
  const disarm = spot?.params?.disarm;
  const shown = !!spot;
  useEffect(() => {
    if (shown) disarm?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
}

const readStored = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

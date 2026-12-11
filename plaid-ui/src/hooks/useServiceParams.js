import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { buildDefaultValues, coerceParamValues } from '@larc-iu/plaid-client';
import { resolveFieldParams } from '../domain/serviceFields.js';

// Destructive per-run opt-ins that must NOT persist across dialog opens/sessions:
// they reset to their (safe, default-OFF) schema value every (re)init and are
// never written to localStorage, so a one-time enable can't silently re-arm and
// clobber human-verified work on a later "innocent" re-run. `overwrite` is the
// shared destructive flag across the tokenizer / ASR / FST services. A project
// default (config.serviceDefaults) is still honored — that's an explicit choice.
const NON_PERSISTENT_PARAMS = new Set(['overwrite']);

// Form state for one declared parameter schema. Seeds from the schema's
// defaults, overlaid with the project's default params for this method,
// overlaid with any cached values; persists edits in localStorage; exposes live
// validation `errors`, a `coerced()` to merge into the request payload, and a
// `reset()` back to the seeded state.
//
// The schema is whatever the selected METHOD declares — a service's
// `extras.parameters` or an app built-in's own schema — so a built-in with
// options (speech detection) runs through the same path as a service.
// `useServiceSpot` is the normal caller.
//
// The merge order, lowest first: the schema's own defaults, `seedParams`, the
// project's defaults for this method, the user's cached values. `seedParams` is
// what an app can answer from the project itself (UD seeds a parse service's
// `language` from the project's language). It sits lowest of the three because
// it is the broadest statement: an argument a maintainer set for this spot, or
// one this user last ran with, is the more specific answer.
//
//   schema:        the parameter descriptors (see plaid-client serviceSchema)
//   storageKey:    full localStorage key, or null to keep values in memory
//   seedParams:    app-supplied values under the project's, else null
//   defaultParams: project-level defaults for THIS method, else null
//   fields:        {scope: [field name]}, the project's annotation fields, for
//                  a `field` parameter. Whatever the merge settles on for one
//                  is then checked against them (domain/serviceFields.js).
//   fieldRoles:    {scope: {field name: role}}, the role each field's stored
//                  Lexicon field holds, which fills a parameter naming it.
//   fieldIds:      {scope: {field name: span layer id}}, what a remembered
//                  field parameter is kept by.
//
// A `field` parameter's schema default is never used: a field is never chosen
// by name. It comes from the project's defaults, this user's last run, or the
// one field whose Lexicon field holds the parameter's `role`.
// A field parameter is remembered by its field's span layer id, never by its
// name, so a rename keeps it (`fieldIds`: {scope: {name: id}}). Without the
// ids a field parameter is not remembered at all.
const toRemembered = (schema, values, fieldIds) => {
  const out = { ...values };
  for (const p of schema || []) {
    if (p?.type !== 'field' || !p.key) continue;
    const id = fieldIds?.[p.scope]?.[out[p.key]];
    if (id) out[p.key] = id;
    else delete out[p.key];
  }
  return out;
};
const fromRemembered = (schema, remembered, fieldIds) => {
  const out = { ...remembered };
  for (const p of schema || []) {
    if (p?.type !== 'field' || !p.key || !(p.key in out)) continue;
    const name = Object.entries(fieldIds?.[p.scope] || {}).find(([, id]) => id === out[p.key])?.[0];
    if (name) out[p.key] = name;
    else delete out[p.key];
  }
  return out;
};

export function useServiceParams({
  schema,
  storageKey,
  seedParams = null,
  defaultParams = null,
  fields = null,
  fieldRoles = null,
  fieldIds = null,
}) {
  const [values, setValues] = useState({});

  // Latest values, so setParam can persist without recreating on every change.
  const valuesRef = useRef(values);
  valuesRef.current = values;

  // Read through refs, so what the callback CLOSES OVER is always current
  // while what it DEPENDS ON is the content below, not objects a caller
  // rebuilds every render.
  const seedRef = useRef(seedParams);
  seedRef.current = seedParams;
  const defaultRef = useRef(defaultParams);
  defaultRef.current = defaultParams;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const fieldRolesRef = useRef(fieldRoles);
  fieldRolesRef.current = fieldRoles;
  const fieldIdsRef = useRef(fieldIds);
  fieldIdsRef.current = fieldIds;

  // A schema is stable for the life of a method, so seeding is keyed on the
  // storage key rather than on schema identity (re-discovery replaces a
  // service object without changing what it declares).
  //
  // It is keyed on what the two param sources SAY as well, because they do not
  // all arrive at once: discovery is one small GET and a project is not, so a
  // caller can have its storage key before it has anything to seed with. UD's
  // parse spot did, and opened on the schema's default language rather than
  // the project's, for anyone who had never touched the dialog.
  const seedSignature = JSON.stringify(seedParams ?? null);
  const defaultSignature = JSON.stringify(defaultParams ?? null);
  const fieldsSignature = JSON.stringify([fields ?? null, fieldRoles ?? null, fieldIds ?? null]);

  const seed = useCallback(
    ({ useCache = true } = {}) => {
      const defaults = buildDefaultValues(schema);
      const seeded = seedRef.current || {};
      const projectParams = defaultRef.current || {};
      let cached = {};
      if (useCache && storageKey) {
        try {
          const raw = localStorage.getItem(storageKey);
          if (raw) cached = fromRemembered(schema, JSON.parse(raw) || {}, fieldIdsRef.current);
        } catch {
          /* ignore malformed cache */
        }
      }
      const merged = { ...defaults };
      for (const param of schema) if (param?.type === 'field' && param.key) merged[param.key] = '';
      for (const k of Object.keys(defaults)) {
        if (seeded[k] !== undefined) merged[k] = seeded[k];
        if (projectParams[k] !== undefined) merged[k] = projectParams[k];
        // Destructive opt-ins are never re-seeded from the cache — they reset
        // to the schema/project default on each open (NON_PERSISTENT_PARAMS).
        if (cached[k] !== undefined && !NON_PERSISTENT_PARAMS.has(k)) merged[k] = cached[k];
      }
      return resolveFieldParams(schema, merged, fieldsRef.current, fieldRolesRef.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey, seedSignature, defaultSignature, fieldsSignature],
  );

  // A re-seed replaces the form, and `seed()` deliberately does not restore a
  // destructive opt-in from the cache. On the FIRST seed that is the point.
  // On a LATER one it is not: the caller re-seeds because its project data
  // finally arrived, which is a moment the user may already have spent
  // ticking Overwrite, and clearing that tick without saying so turns a "yes,
  // replace the human work" into a silent no. So a later re-seed keeps what
  // is on screen for those, and only those.
  const seeded = useRef(false);
  useEffect(() => {
    if (!schema.length) {
      setValues({});
      seeded.current = false;
      return;
    }
    const next = seed();
    if (seeded.current) {
      for (const k of NON_PERSISTENT_PARAMS) {
        if (k in valuesRef.current) next[k] = valuesRef.current[k];
      }
    }
    seeded.current = true;
    setValues(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  const persist = useCallback(
    (next) => {
      if (!storageKey) return;
      try {
        // Persist everything EXCEPT destructive opt-ins, so they can't re-arm
        // on the next open. They still toggle live within the open dialog.
        const toPersist = toRemembered(schema, next, fieldIdsRef.current);
        for (const k of NON_PERSISTENT_PARAMS) delete toPersist[k];
        localStorage.setItem(storageKey, JSON.stringify(toPersist));
      } catch {
        /* ignore quota / serialization errors */
      }
    },
    [storageKey, schema],
  );

  const setParam = useCallback(
    (key, value) => {
      const next = { ...valuesRef.current, [key]: value };
      persist(next);
      setValues(next);
    },
    [persist],
  );

  // Back to the schema and project defaults, forgetting this user's cache.
  const reset = useCallback(() => {
    if (storageKey) {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        /* nothing to undo */
      }
    }
    setValues(seed({ useCache: false }));
  }, [seed, storageKey]);

  // The destructive opt-ins back to what a fresh form gives them, the rest
  // as they are. A dialog calls it each time it opens: a spot whose page
  // outlives its dialog (Transcribe on the Media tab) kept a ticked
  // Overwrite for the next run, which then replaced a person's work again.
  const disarm = useCallback(() => {
    const fresh = seed({ useCache: false });
    const next = { ...valuesRef.current };
    let changed = false;
    for (const k of NON_PERSISTENT_PARAMS) {
      if (k in next && next[k] !== fresh[k]) {
        next[k] = fresh[k];
        changed = true;
      }
    }
    if (changed) setValues(next);
  }, [seed]);

  // Live coercion: cleaned values + validation errors keyed by param key.
  const { values: coercedValues, errors } = useMemo(
    () => coerceParamValues(schema, values),
    [schema, values],
  );

  // True once the form differs from what a fresh seed would produce, which is
  // what decides whether a Reset control is worth showing.
  const isDirty = useMemo(() => {
    if (!schema.length) return false;
    const fresh = seed({ useCache: false });
    return Object.keys(fresh).some((k) => JSON.stringify(fresh[k]) !== JSON.stringify(values[k]));
  }, [schema, seed, values]);

  // Cleaned values ready to merge into a request payload.
  const coerced = useCallback(() => coercedValues, [coercedValues]);

  // `values` stays RAW: the form binds to it, and coercing mid-keystroke would
  // clamp a half-typed number under the cursor. `coerced()` is the payload.
  return { schema, values, setParam, reset, disarm, isDirty, coerced, coercedValues, errors };
}

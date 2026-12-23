import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import {
  filterServicesByTask,
  servesTask,
  getParamSchema,
  buildDefaultValues,
  CONFIDENCE_KEY,
  PLAID_NAMESPACE,
  readConfidenceThreshold,
} from '@larc-iu/plaid-client';
import { resolveFieldParams } from '../../domain/serviceFields.js';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { ServiceParamForm } from '../services/ServiceParamForm.jsx';
import { ServiceSummary } from '../services/ServiceSummary.jsx';
import { Loading } from './Loading.jsx';
import { notifySuccess, notifyError } from '../../lib/notify.js';
import { humanizeError } from '../../lib/errors.js';
import { dateTime } from '../../lib/formatTime.js';
import { t } from '../../lib/i18n.js';
import {
  expectStored,
  isConfigConflict,
  sameConfig,
  storedConfig,
  withStoredConfig,
} from '../../domain/configCells.js';
import { useLatestCall } from '../../hooks/useLatestCall.js';
import { useUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { configNamespace } from '../../lib/uiConfig.js';
import {
  encodeServiceSelection,
  encodeBuiltinSelection,
  decodeSelection,
  fieldParamNames,
  fieldParamsOf,
  selectionFromConfig,
  selectionToConfig,
} from '../../domain/serviceDefaults.js';

// The threshold as the field shows it, a whole percentage.
const asPercent = (value) => Math.round(value * 100);
const thresholdText = (config) => String(asPercent(readConfidenceThreshold(config)));
// The field's text as a stored threshold, or null when it is not a whole
// number from 0 to 100.
const parseThreshold = (text) => {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n <= 100 ? n / 100 : null;
};

const lastSeenText = (svc) => {
  if (!svc.lastSeenAt) return t('never seen online');
  return t('last seen {when}', { when: dateTime(svc.lastSeenAt) || svc.lastSeenAt });
};

/** Whether a service is reachable, and when it last was if it is not. */
const ServiceStatus = ({ service }) => (
  <>
    <Badge
      variant="outline"
      className={
        service.online
          ? 'border-success/40 bg-success/10 text-success-foreground'
          : 'border-border bg-muted text-muted-foreground'
      }
    >
      {service.online ? t('online') : t('offline')}
    </Badge>
    {!service.online && (
      <span className="text-xs text-muted-foreground">{lastSeenText(service)}</span>
    )}
  </>
);

/** Forget a service that is not currently connected. */
const ForgetButton = ({ service, onDiscard }) => (
  <Button
    variant="ghost"
    size="icon"
    className="h-7 w-7 text-muted-foreground hover:text-destructive"
    title={t('Forget this service. It reappears if it reconnects.')}
    aria-label={t('Forget {name}', { name: service.serviceName || service.serviceId })}
    onClick={() => onDiscard(service.serviceId)}
  >
    <Trash2 className="h-4 w-4" />
  </Button>
);

// Services a person cannot choose a default from: each one's name, whether it
// is reachable, and the way to forget it.
const ServiceListCard = ({ title, description, services, canManage, onDiscard }) => (
  <Card>
    <CardHeader className="pb-3">
      <CardTitle>{title}</CardTitle>
      <CardDescription>{description}</CardDescription>
    </CardHeader>
    <CardContent className="space-y-2">
      {services.map((svc) => (
        <div key={svc.serviceId} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{svc.serviceName || svc.serviceId}</span>
          <ServiceStatus service={svc} />
          <ServiceSummary service={svc} />
          {!svc.online && canManage && <ForgetButton service={svc} onDiscard={onDiscard} />}
        </div>
      ))}
    </CardContent>
  </Card>
);

// One selectable row (a built-in or a service) within a spot card.
function OptionRow({ spotKey, value, label, checked, onSelect, disabled, badge, children }) {
  const id = `svc-default-${spotKey}-${value}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="radio"
        id={id}
        name={`svc-default-${spotKey}`}
        className="h-4 w-4 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={() => onSelect(value)}
      />
      <label htmlFor={id} className="cursor-pointer text-sm">
        {label}
      </label>
      {badge}
      {children}
    </div>
  );
}

// One spot's card: every service ever seen for its task (online or not) plus
// any app built-ins, a default selection, and default parameter values for the
// selected default service.
function SpotCard({
  spot,
  services,
  draftEntry,
  onChange,
  onDiscard,
  canManage,
  fields,
  fieldRoles,
  fieldIds,
}) {
  const spotServices = useMemo(
    () => filterServicesByTask(services, spot.key),
    [services, spot.key],
  );
  const selection = selectionFromConfig(draftEntry) || 'none';
  const decoded = decodeSelection(selection);
  const selectedService =
    decoded?.kind === 'service'
      ? spotServices.find((s) => s.serviceId === decoded.id) || null
      : null;
  // A service's own options. Its field parameters are the task's default
  // fields, below, shared by every method of the task.
  const paramSchema = useMemo(
    () => getParamSchema(selectedService).filter((p) => p?.type !== 'field'),
    [selectedService],
  );
  // Only the keys of those options: a field parameter is never kept by name
  // in `params`, so saving drops one an older setting left there.
  const paramValues = useMemo(() => {
    const stored = draftEntry?.params || {};
    return Object.fromEntries(
      paramSchema.map((p) => [p.key, stored[p.key] ?? buildDefaultValues([p])[p.key]]),
    );
  }, [paramSchema, draftEntry]);
  // Every field parameter the task's methods take, once per key. Shown only
  // where the app gives the fields' ids, which they are stored by.
  const fieldSchema = useMemo(() => {
    const byKey = new Map();
    for (const svc of spotServices) {
      for (const p of getParamSchema(svc)) {
        if (p?.type === 'field' && p.key && !byKey.has(p.key)) {
          byKey.set(p.key, { ...p, default: '', required: false });
        }
      }
    }
    return [...byKey.values()];
  }, [spotServices]);
  // As the run dialog seeds them: a stored default field, else the one field
  // holding the parameter's role.
  const fieldValues = useMemo(
    () =>
      resolveFieldParams(
        fieldSchema,
        {
          ...Object.fromEntries(fieldSchema.map((p) => [p.key, ''])),
          ...fieldParamNames(draftEntry, fieldIds),
        },
        fields,
        fieldRoles,
      ),
    [fieldSchema, draftEntry, fields, fieldRoles, fieldIds],
  );
  const fieldParams = fieldParamsOf(draftEntry);
  const hasFields = Object.keys(fieldParams).length > 0;

  const setSelection = (value) => {
    const service = selectionToConfig(value);
    if (service) onChange({ service, params: {}, ...(hasFields ? { fieldParams } : {}) });
    else onChange(hasFields ? { fieldParams } : null);
  };
  const setParam = (key, value) => {
    onChange({ ...(draftEntry || {}), params: { ...paramValues, [key]: value } });
  };
  // Stored by the field's span layer id, so a rename keeps it.
  const setField = (key, value) => {
    const scope = fieldSchema.find((p) => p.key === key)?.scope;
    const id = value ? fieldIds?.[scope]?.[value] : null;
    const next = { ...fieldParams };
    if (id) next[key] = id;
    else delete next[key];
    const { fieldParams: _gone, ...rest } = draftEntry || {};
    const entry = Object.keys(next).length ? { ...rest, fieldParams: next } : rest;
    onChange(Object.keys(entry).length ? entry : null);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>{t(spot.label)}</CardTitle>
        <CardDescription>{spot.description && t(spot.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {spot.builtins.length === 0 && spotServices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('No service for this task has connected to this project.')}
          </p>
        ) : (
          <div className="space-y-2">
            <OptionRow
              spotKey={spot.key}
              value="none"
              label={t('No default (pick per use)')}
              checked={selection === 'none'}
              onSelect={setSelection}
              disabled={!canManage}
            />
            {spot.builtins.map((b) => (
              <OptionRow
                key={b.name}
                spotKey={spot.key}
                value={encodeBuiltinSelection(b.name)}
                label={t(b.label)}
                checked={selection === encodeBuiltinSelection(b.name)}
                onSelect={setSelection}
                disabled={!canManage}
                badge={<Badge variant="secondary">{t('built-in')}</Badge>}
              />
            ))}
            {spotServices.map((svc) => (
              <OptionRow
                key={svc.serviceId}
                spotKey={spot.key}
                value={encodeServiceSelection(svc.serviceId)}
                label={svc.serviceName || svc.serviceId}
                checked={selection === encodeServiceSelection(svc.serviceId)}
                onSelect={setSelection}
                disabled={!canManage}
                badge={<ServiceStatus service={svc} />}
              >
                <ServiceSummary service={svc} />
                {!svc.online && canManage && <ForgetButton service={svc} onDiscard={onDiscard} />}
              </OptionRow>
            ))}
          </div>
        )}

        {fieldSchema.length > 0 && fieldIds && (
          <div className="mt-3 border-t pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t('Default fields')}</p>
            <ServiceParamForm
              schema={fieldSchema}
              values={fieldValues}
              onChange={setField}
              fields={fields}
              disabled={!canManage}
            />
          </div>
        )}
        {selectedService && paramSchema.length > 0 && (
          <div className="mt-3 border-t pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              {t('Default options for {name}', {
                name: selectedService.serviceName || selectedService.serviceId,
              })}
            </p>
            <ServiceParamForm
              schema={paramSchema}
              values={paramValues}
              onChange={setParam}
              fields={fields}
              disabled={!canManage}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const NO_SPOTS = [];

/**
 * A project's service registry: every service ever seen on it, online or not,
 * one card per integration spot, with a default service and default parameters
 * per spot. Defaults are stored under the app's own `configNamespace`, and an
 * editor seeds from them (a per-user localStorage choice still wins).
 *
 * `spots` is the app's, being a list of places in its own UI, and
 * `spotsWithoutDefault` the places that run every service of their task, so
 * there is none to choose (`{ key, label, description }`): those are listed.
 * `fieldsOf(project)` gives the project's
 * annotation fields as {scope: [field name]}, for a `field` parameter to be
 * chosen from, and `fieldRolesOf(project)` the role each one's Lexicon field
 * holds ({scope: {field name: role}}), which fills a parameter naming it, and
 * `fieldIdsOf(project)` each one's span layer id ({scope: {field name: id}}),
 * which the task's default fields are stored by.
 */
export const ServiceDefaultsSettings = ({
  projectId,
  client,
  spots,
  spotsWithoutDefault = NO_SPOTS,
  canManage = true,
  onProjectLoaded,
  fieldsOf,
  fieldRolesOf,
  fieldIdsOf,
  showConfidence = false,
}) => {
  const namespace = configNamespace();
  const [project, setProject] = useState(null);
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  // The project's confidence threshold (`plaid.confidence`), shared by every
  // app, saved with the defaults.
  const [threshold, setThreshold] = useState('50');
  const thresholdValue = parseThreshold(threshold);
  // Changed when it differs from the stored one as the field shows it: typing
  // that number back is no change, and nor is a stored 0.375 shown as 38.
  const thresholdDirty =
    showConfidence &&
    (thresholdValue === null ||
      asPercent(thresholdValue) !== asPercent(readConfidenceThreshold(project?.config)));

  // Whether anything on the page is unsaved, for a reload that must not
  // throw it away.
  const unsavedRef = useRef(false);
  unsavedRef.current = dirty || thresholdDirty;
  useUnsavedDraft(unsavedRef.current ? 'The change to the service settings' : null, null, {
    one: t('The change to the service settings is not saved. Leaving loses it.'),
  });
  // The draft as it is now, for a Save that lands after a change made while
  // it was out: that change stays unsaved.
  const draftNow = useRef(draft);
  draftNow.current = draft;

  const begin = useLatestCall();
  // `keepUnsaved` is a refresh: which services are online, and the settings too
  // unless a change to them is unsaved, when the read starts or when it lands.
  const load = useCallback(
    async ({ keepUnsaved = false } = {}) => {
      if (!client) return;
      const servicesOnly = keepUnsaved && unsavedRef.current;
      // The project can change under this screen, and a discovery is slow enough
      // that the project just left can answer last.
      const isCurrent = begin();
      setLoading(true);
      try {
        const [p, svcs] = await Promise.all([
          servicesOnly ? null : client.projects.get(projectId),
          client.messages.discoverServices(projectId),
        ]);
        if (!isCurrent()) return;
        // A forgotten registration's claim (seen false, an admin's listing)
        // is not a service this screen offers or forgets.
        setServices((svcs || []).filter((s) => s.seen !== false));
        if (servicesOnly || (keepUnsaved && unsavedRef.current)) return;
        setProject(p);
        setDraft(storedConfig(p, namespace, 'serviceDefaults') || {});
        setThreshold(thresholdText(p?.config));
        onProjectLoaded?.(p);
        setDirty(false);
      } catch (error) {
        if (!isCurrent()) return;
        notifyError(humanizeError(error), t('Failed to load the services'));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    // `onProjectLoaded` is the app's and is redefined every render; naming it
    // here would reload on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, client, begin, namespace],
  );

  useEffect(() => {
    load();
  }, [load]);

  // The online/offline picture goes stale while the tab is hidden; refresh on
  // return. The settings are read again too, unless one is unsaved.
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) load({ keepUnsaved: true });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [load]);

  const setSpotEntry = (task, entry) => {
    setDraft((prev) => {
      const next = { ...prev };
      if (entry) next[task] = entry;
      else delete next[task];
      return next;
    });
    setDirty(true);
  };

  const save = async () => {
    if (!client || (showConfidence && thresholdValue == null)) return;
    setSaving(true);
    // A read still out is from before this save, and would show the old
    // settings as the stored ones.
    begin();
    setLoading(false);
    try {
      // Written only when changed, expecting what the page read, so a save by
      // someone else since is refused rather than written over. The
      // threshold goes in the same batch, so a refusal of either writes
      // neither.
      const defaultsChanged = !sameConfig(
        draft,
        storedConfig(project, namespace, 'serviceDefaults') || {},
      );
      await client.withOperation('Change the service defaults', () =>
        client.batched(async (b) => {
          if (defaultsChanged) {
            b.projects.setConfig(
              projectId,
              namespace,
              'serviceDefaults',
              draft,
              undefined,
              expectStored(project, namespace, 'serviceDefaults'),
            );
          }
          if (thresholdDirty) {
            b.projects.setConfig(
              projectId,
              PLAID_NAMESPACE,
              CONFIDENCE_KEY,
              { threshold: thresholdValue },
              undefined,
              expectStored(project, PLAID_NAMESPACE, CONFIDENCE_KEY),
            );
          }
        }),
      );
      if (thresholdDirty) {
        setProject((p) =>
          withStoredConfig(p, PLAID_NAMESPACE, CONFIDENCE_KEY, { threshold: thresholdValue }),
        );
      }
      if (defaultsChanged) {
        setProject((p) => withStoredConfig(p, namespace, 'serviceDefaults', draft));
      }
      setDirty(!sameConfig(draftNow.current, draft));
      notifySuccess(t('Settings saved'));
    } catch (error) {
      notifyError(humanizeError(error), t('Failed to save the defaults'));
      // Someone else saved since: show what is stored now.
      if (isConfigConflict(error)) load();
    } finally {
      setSaving(false);
    }
  };

  const discard = async (serviceId) => {
    if (!client) return;
    try {
      await client.messages.discardService(projectId, serviceId);
      await load({ keepUnsaved: true });
    } catch (error) {
      notifyError(humanizeError(error), t('Failed to forget the service'));
    }
  };

  // Seen services that match none of this app's tasks would otherwise be
  // invisible (and undeletable); surface them so the registry stays tidy.
  const unmatched = useMemo(
    () =>
      services.filter(
        (s) => ![...spots, ...spotsWithoutDefault].some((spot) => servesTask(s, spot.key)),
      ),
    [services, spots, spotsWithoutDefault],
  );

  if (loading && !project) {
    return <Loading />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-xl text-sm text-muted-foreground">
          {t('Set a default service and its options for each task.')}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => load({ keepUnsaved: true })}
          disabled={loading}
        >
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('Refresh')}
        </Button>
      </div>

      {!canManage && (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('Read-only. Only project maintainers can change defaults.')}
        </p>
      )}

      {spots.map((spot) => (
        <SpotCard
          key={spot.key}
          spot={spot}
          services={services}
          draftEntry={draft[spot.key] || null}
          onChange={(entry) => setSpotEntry(spot.key, entry)}
          onDiscard={discard}
          canManage={canManage}
          fields={project ? (fieldsOf?.(project) ?? null) : null}
          fieldRoles={project ? (fieldRolesOf?.(project) ?? null) : null}
          fieldIds={project ? (fieldIdsOf?.(project) ?? null) : null}
        />
      ))}

      {spotsWithoutDefault.map((spot) => {
        const own = filterServicesByTask(services, spot.key);
        return (
          own.length > 0 && (
            <ServiceListCard
              key={spot.key}
              title={t(spot.label)}
              description={t(spot.description)}
              services={own}
              canManage={canManage}
              onDiscard={discard}
            />
          )
        );
      })}

      {unmatched.length > 0 && (
        <ServiceListCard
          title={t('Other services')}
          description={t('Seen on this project, not used by any task here.')}
          services={unmatched}
          canManage={canManage}
          onDiscard={discard}
        />
      )}

      {showConfidence && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>{t('Low confidence')}</CardTitle>
            <CardDescription>
              {t('A machine value below this confidence gets a heavier underline.')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Label htmlFor="confidence-threshold">{t('Threshold')}</Label>
              <Input
                id="confidence-threshold"
                inputMode="numeric"
                dir="ltr"
                className="w-20"
                value={threshold}
                disabled={!canManage}
                aria-invalid={thresholdValue == null}
                onChange={(e) => setThreshold(e.target.value)}
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
            {thresholdValue == null && (
              <p className="text-xs text-destructive-strong">
                {t('Enter a whole number from 0 to 100.')}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {canManage && (
        <Button
          onClick={save}
          disabled={
            (!dirty && !thresholdDirty) || (showConfidence && thresholdValue == null) || saving
          }
        >
          {saving ? t('Saving…') : t('Save defaults')}
        </Button>
      )}
    </div>
  );
};

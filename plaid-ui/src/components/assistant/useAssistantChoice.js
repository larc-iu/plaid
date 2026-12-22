import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { assistantsAmong } from './useAssistantAvailable.js';
import { onAssistantGone, serviceCache } from './jobs.js';
import { readChoice, remembered, rememberedAt, saveChoice } from './rememberedChoice.js';
import { discoverServices } from '../../lib/discoverServices.js';
import { humanizeError } from '../../lib/errors.js';
import { notifyError } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';

// Which assistant answers: discovery, the choice a reader may still make, and
// the one a conversation is already bound to.
//
// A conversation keeps the assistant it started with: its earlier answers were
// that model's, and swapping models halfway through a thread makes the whole
// thread hard to read. So the picker is offered while a conversation is still
// new, and again only if the assistant it started with has gone offline, where
// the alternative is not being able to go on at all.
//
// The pick for new conversations is remembered per person and project
// (rememberedChoice.js). While the one remembered is offline the first online
// answers, and the pick is kept. A stand-in picked for a conversation whose
// assistant went offline is that conversation's alone.
//
// `meta` is the open conversation's sidebar entry, which is where the binding
// is recorded.

// How often discovery is asked again while no assistant is online.
const REDISCOVER_EVERY_MS = 15 * 1000;

export const useAssistantChoice = ({ client, userId, projectId, app, meta }) => {
  const [services, setServices] = useState([]);
  const [discovering, setDiscovering] = useState(true);
  const [standIn, setStandIn] = useState(null); // {convId, serviceId}
  const [, redraw] = useReducer((n) => n + 1, 0);

  const discover = useCallback(async () => {
    try {
      const found = (await discoverServices(client, projectId)) || [];
      serviceCache.set(projectId, found);
      setServices(found);
    } catch (e) {
      console.error('[Assistant] discovery failed', e);
      if (!serviceCache.has(projectId)) setServices([]);
    } finally {
      setDiscovering(false);
    }
  }, [client, projectId]);

  const refresh = useCallback(() => {
    setDiscovering(true);
    discover();
  }, [discover]);

  // Show what we already know about this project while re-checking, so
  // switching tabs does not blank the assistant picker every time. The cold
  // start (a project whose service has not registered yet) is handled by
  // useAssistantAvailable, which gates the panel, the rail and the tab.
  useEffect(() => {
    const cached = serviceCache.get(projectId);
    setServices(cached || []);
    setDiscovering(!cached);
    discover();
  }, [discover, projectId]);

  // An assistant a request found gone is looked for again at once, so the
  // panel says none is online rather than offering one that is not there.
  useEffect(
    () =>
      onAssistantGone((gone) => {
        if (gone === projectId) refresh();
      }),
    [projectId, refresh],
  );

  // Only ONLINE assist services OF THIS APP can take a turn: a conversation's
  // record is namespaced by the app, the same value the service advertises, so
  // another app's assistant could not find one of ours.
  const assistants = useMemo(() => assistantsAmong(services, app), [services, app]);
  const pinned = meta?.serviceId
    ? (assistants.find((s) => s.serviceId === meta.serviceId) ?? null)
    : null;

  // The remembered pick matters, and is read, only where there is more than
  // one to choose between. No assistant is offered until it is known, so a
  // message never goes to another one in that moment.
  const several = assistants.length > 1;
  const at = rememberedAt({ userId, app, projectId });
  const settling = several && !pinned && !remembered.has(at);
  useEffect(() => {
    if (!settling) return undefined;
    let alive = true;
    readChoice({ client, userId, app, projectId })
      .catch((e) => {
        console.error('[Assistant] could not read the remembered assistant', e);
        return null;
      })
      .then((serviceId) => {
        if (!remembered.has(at)) remembered.set(at, serviceId);
        if (alive) redraw();
      });
    return () => {
      alive = false;
    };
  }, [settling, at, client, userId, app, projectId]);

  const online = (id) => assistants.find((s) => s.serviceId === id);
  const service = settling
    ? null
    : (pinned ??
      (standIn && standIn.convId === meta?.id ? online(standIn.serviceId) : null) ??
      online(remembered.get(at)) ??
      assistants[0] ??
      null);

  const choose = (serviceId) => {
    if (meta?.serviceId) {
      setStandIn({ convId: meta.id, serviceId });
      return;
    }
    remembered.set(at, serviceId);
    redraw();
    if (!userId) return;
    saveChoice({ client, userId, app, projectId }, serviceId).catch((e) =>
      notifyError(humanizeError(e, t('Failed to save the choice of assistant.'))),
    );
  };

  // An assistant that restarts, or starts after the page loaded, is found
  // without a reload: while none is online for this conversation, discovery
  // is asked again now and then, and whenever the page comes back into view.
  const missing = !settling && (!service || (!!meta?.serviceId && !pinned));
  useEffect(() => {
    if (!missing) return undefined;
    const again = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') discover();
    };
    const timer = setInterval(again, REDISCOVER_EVERY_MS);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [missing, discover]);

  return {
    services,
    discovering,
    settling,
    refresh,
    assistants,
    service,
    choose,
    canChoose: several && !pinned && !settling,
    // The conversation's own assistant is offline, so a reply now would come
    // from a different one. Say so rather than switching quietly.
    wentOffline: !!meta?.serviceId && !pinned,
    model: service?.extras?.model,
  };
};

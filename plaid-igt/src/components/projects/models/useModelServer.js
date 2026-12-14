import { useCallback, useEffect, useState } from 'react';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { controlService } from '@/domain/trainedModels';

// The project's control service for trained models: whether it is running,
// and a request to it. The status names its id, and before any status the
// service says itself that it is the one (`controlService`), so nothing here
// spells one. Every answer comes at once (nothing waits on a model), hence the
// timeout.
const TIMEOUT_MS = 30000;
// While the service is not running, discovery is asked again this often, so
// a server that starts shows the tab's content without a reload.
const REDISCOVER_MS = 15000;
/** `live` when discovery failed before it ever answered. */
export const FAILED = 'failed';

/**
 * `{live, request, retry}`. `live` is null until discovery first answers, then
 * whether the service is running. A model server runs the service on every
 * IGT project it covers, so `live` says whether one runs for the project.
 * `serviceId` is the id the status names, or null before any status.
 * Discovery that fails leaves `live` as it was, or `FAILED` when nothing is
 * known yet: Plaid did not answer, which says nothing of the model server.
 * Discovery is asked again whenever `tick` changes, when the page comes back
 * into view, on `retry()`, and every `REDISCOVER_MS` while the service is not
 * known to run. A request refused because the service is not there makes
 * `live` false at once.
 * `request(data)` sends one request and answers the service's reply, or
 * rejects with the service's own sentence.
 */
export const useModelServer = (client, projectId, serviceId, tick = 0) => {
  const [live, setLive] = useState(null);
  // The id of the control service discovery found, which `request` asks.
  const [found, setFound] = useState(serviceId);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    discoverServices(client, projectId).then(
      (services) => {
        if (!alive) return;
        const service = controlService(services, serviceId);
        if (service) setFound(service.serviceId);
        setLive(!!service);
      },
      () => alive && setLive((was) => was ?? FAILED),
    );
    return () => {
      alive = false;
    };
  }, [client, projectId, serviceId, tick, again]);

  // Back into view, ask again. Not known to run, ask again now and then.
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState !== 'hidden') setAgain((n) => n + 1);
    };
    document.addEventListener('visibilitychange', ask);
    const timer = live === false || live === FAILED ? setInterval(ask, REDISCOVER_MS) : null;
    return () => {
      document.removeEventListener('visibilitychange', ask);
      if (timer) clearInterval(timer);
    };
  }, [live]);

  const request = useCallback(
    async (data) => {
      try {
        return await client.messages.requestService(
          projectId,
          found,
          data,
          TIMEOUT_MS,
          undefined,
          undefined,
          { noOperation: true },
        );
      } catch (err) {
        if (err?.notLive) setLive(false);
        throw err;
      }
    },
    [client, projectId, found],
  );

  const retry = useCallback(() => setAgain((n) => n + 1), []);

  return { live, request, retry };
};

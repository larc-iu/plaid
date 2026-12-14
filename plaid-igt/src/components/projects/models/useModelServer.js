import { useCallback, useEffect, useState } from 'react';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { serviceLive } from '@/domain/trainedModels';

// The project's control service for trained models: whether it is running,
// and a request to it. The status names its id, so nothing here spells one.
// Every answer comes at once (nothing waits on a model), hence the timeout.
const TIMEOUT_MS = 30000;
// While the service is not running, discovery is asked again this often, so
// a server that starts shows the tab's content without a reload.
const REDISCOVER_MS = 15000;

/**
 * `{live, request}`. `live` is null until discovery first answers, then
 * whether the service is running. A model server runs the service on every
 * IGT project it covers, so `live` says whether one runs for the project.
 * Discovery is asked again whenever `tick` changes, when the page comes back
 * into view, and every `REDISCOVER_MS` while the service is not running. A
 * request refused because the service is not there makes it false at once.
 * `request(data)` sends one request and answers the service's reply, or
 * rejects with the service's own sentence.
 */
export const useModelServer = (client, projectId, serviceId, tick = 0) => {
  const [live, setLive] = useState(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (!serviceId) {
      setLive(false);
      return undefined;
    }
    let alive = true;
    discoverServices(client, projectId).then(
      (services) => alive && setLive(serviceLive(services, serviceId)),
      () => alive && setLive(false),
    );
    return () => {
      alive = false;
    };
  }, [client, projectId, serviceId, tick, again]);

  // Back into view, ask again. Not running, ask again now and then.
  useEffect(() => {
    if (!serviceId) return undefined;
    const ask = () => {
      if (document.visibilityState !== 'hidden') setAgain((n) => n + 1);
    };
    document.addEventListener('visibilitychange', ask);
    const timer = live === false ? setInterval(ask, REDISCOVER_MS) : null;
    return () => {
      document.removeEventListener('visibilitychange', ask);
      if (timer) clearInterval(timer);
    };
  }, [serviceId, live]);

  const request = useCallback(
    async (data) => {
      try {
        return await client.messages.requestService(
          projectId,
          serviceId,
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
    [client, projectId, serviceId],
  );

  return { live, request };
};

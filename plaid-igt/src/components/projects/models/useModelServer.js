import { useCallback, useEffect, useState } from 'react';
import { discoverServices } from '@ui/lib/discoverServices.js';
import { serviceLive } from '@/domain/trainedModels';

// The project's control service for trained models: whether it is running,
// and a request to it. The status names its id, so nothing here spells one.
// Every answer comes at once (nothing waits on a model), hence the timeout.
const TIMEOUT_MS = 30000;

/**
 * `{live, request}`. `live` is null until discovery answers, then whether the
 * service is running. It is asked again whenever `tick` changes, and a
 * request refused because the service is not there makes it false at once.
 * `request(data)` sends one request and answers the service's reply, or
 * rejects with the service's own sentence.
 */
export const useModelServer = (client, projectId, serviceId, tick = 0) => {
  const [live, setLive] = useState(null);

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
  }, [client, projectId, serviceId, tick]);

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

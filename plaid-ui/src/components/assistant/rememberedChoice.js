import { useEffect, useReducer } from 'react';

// The assistant one person picked for one project, kept on their account so
// it follows them across devices. `store` is the conversation store's
// {client, userId, app, projectId}.
//
// The key is not under `<app>:assistant:`, which holds conversations.

const choiceKey = ({ app, projectId }) => `${app}:assistant-choice:${projectId}`;

// What this page has read or picked, by user and key: a service id, or null
// for none. Read once a page load, so a pick made on another device never
// changes the assistant under a message being typed.
export const remembered = new Map();

const rememberedAt = (store) => `${store.userId} ${choiceKey(store)}`;

// The service id kept, or null. Read as a listing: a get of a key never saved
// is a 404, which the browser logs as an error.
const readChoice = async (store) => {
  if (!store.userId) return null;
  const key = choiceKey(store);
  const entries = await store.client.userData.list(store.userId, {
    prefix: key,
    includeValues: true,
  });
  return (entries || []).find((e) => e.key === key)?.value?.serviceId ?? null;
};

export const saveChoice = (store, serviceId) =>
  store.client.userData.put(store.userId, choiceKey(store), { serviceId });

// The pick as this page holds it, read from the account while `wanted` and not
// read yet: `{settling, kept, keep}`, `settling` true until it is known, `kept`
// a service id or null, also where the read failed, and `keep` changes it on
// this page alone.
export const useRememberedChoice = ({ client, userId, app, projectId }, wanted) => {
  const [, redraw] = useReducer((n) => n + 1, 0);
  const at = rememberedAt({ userId, app, projectId });
  const settling = wanted && !remembered.has(at);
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
  const keep = (serviceId) => {
    remembered.set(at, serviceId);
    redraw();
  };
  return { settling, kept: remembered.get(at) ?? null, keep };
};

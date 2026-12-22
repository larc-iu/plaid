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

export const rememberedAt = (store) => `${store.userId} ${choiceKey(store)}`;

// The service id kept, or null. Read as a listing: a get of a key never saved
// is a 404, which the browser logs as an error.
export const readChoice = async (store) => {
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

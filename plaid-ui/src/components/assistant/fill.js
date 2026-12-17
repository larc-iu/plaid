import { useEffect, useState } from 'react';
import { assistantsAmong } from './useAssistantAvailable.js';
import { serviceCache } from './jobs.js';
import { discoverServices } from '../../lib/discoverServices.js';
import { uuidv4 } from '../../../../plaid-client-js/src/ids.js';

// One structured answer from the project's assistant, for a form the reader
// would otherwise fill by hand (plaid_agent/core/fill.py, the `fill` op). The
// page sends what to do, the data and a JSON schema of the answer, and gets
// back an object for its own code to check. Nothing is written and no
// conversation is kept.

// Advertised by an assistant that takes the `fill` op, as `extras.fill`.
export const FILL_PROTOCOL = 1;

// How long the service may say nothing. It makes one model call, whose own
// deadline is shorter.
const FILL_TIMEOUT_MS = 5 * 60 * 1000;

// The assistant a form asks: of this app's assistants online for the project
// that take the `fill` op, the first by service id. A fixed order, so the
// same project always asks the same one, and no picker.
export const fillAssistantAmong = (services, app) =>
  assistantsAmong(services, app)
    .filter((s) => s.extras?.fill === FILL_PROTOCOL)
    .sort((a, b) => (a.serviceId < b.serviceId ? -1 : a.serviceId > b.serviceId ? 1 : 0))[0] ??
  null;

// That assistant for a project, or null while discovery has not answered and
// when there is none. Read once, from the services the assistant panel
// already found when it has them.
export const useFillAssistant = (client, projectId, app) => {
  const cached = projectId ? serviceCache.get(projectId) : null;
  const [service, setService] = useState(() => (cached ? fillAssistantAmong(cached, app) : null));
  useEffect(() => {
    if (!client || !projectId) return undefined;
    let alive = true;
    discoverServices(client, projectId)
      .then((found) => {
        if (!alive) return;
        serviceCache.set(projectId, found || []);
        setService(fillAssistantAmong(found, app));
      })
      .catch(() => {
        // No list, no button: a form is whole without it.
        if (alive && !serviceCache.has(projectId)) setService(null);
      });
    return () => {
      alive = false;
    };
  }, [client, projectId, app]);
  return service;
};

// Ask `service` for one answer. `data` and `schema` are objects, sent as JSON
// text because the client re-cases the keys of a request and of its result,
// which would change a schema's keywords. Resolves to the answer, an object,
// or rejects (the service's error, a stop through `signal`, or an answer that
// is not an object).
export const askFill = async (client, projectId, service, { task, data, schema }, signal) => {
  const result = await client.messages.requestService(
    projectId,
    service.serviceId,
    { op: 'fill', task, data: JSON.stringify(data), schema: JSON.stringify(schema) },
    FILL_TIMEOUT_MS,
    undefined,
    signal,
    { requestId: uuidv4(), noOperation: true },
  );
  const answer = result?.kind === 'filled' ? JSON.parse(result.answer) : null;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
    throw new Error('The assistant gave no answer.');
  }
  return answer;
};

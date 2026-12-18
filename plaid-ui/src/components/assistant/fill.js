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

// This app's assistants online for the project that take the `fill` op, by
// service id: a fixed order, so the same project always offers the same one
// first.
export const fillAssistantsAmong = (services, app) =>
  assistantsAmong(services, app)
    .filter((s) => s.extras?.fill === FILL_PROTOCOL)
    .sort((a, b) => (a.serviceId < b.serviceId ? -1 : a.serviceId > b.serviceId ? 1 : 0));

// How often, and how many times, a project with no assistant is looked at
// again. An assistant takes up a project made a moment ago at its next look
// at the project list, half a minute at most.
// A test shortens the wait.
export const lookAgain = { ms: 5000, times: 18 };

// Those assistants for a project, [] while discovery has not answered and
// when there are none. Read from the services the assistant panel already
// found when it has them, then from discovery, which is asked again while it
// finds none: a project just made has no assistant yet.
export const useFillAssistants = (client, projectId, app) => {
  const cached = projectId ? serviceCache.get(projectId) : null;
  const [services, setServices] = useState(() => (cached ? fillAssistantsAmong(cached, app) : []));
  useEffect(() => {
    if (!client || !projectId) return undefined;
    let alive = true;
    let timer = null;
    let looks = 0;
    const look = () => {
      looks += 1;
      discoverServices(client, projectId)
        .then((found) => {
          if (!alive) return;
          serviceCache.set(projectId, found || []);
          const among = fillAssistantsAmong(found, app);
          setServices(among);
          if (!among.length && looks < lookAgain.times) timer = setTimeout(look, lookAgain.ms);
        })
        .catch(() => {
          // No list, no button: a form is whole without it.
          if (alive && !serviceCache.has(projectId)) setServices([]);
        });
    };
    look();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, projectId, app]);
  return services;
};

// The assistant a form with one button asks: the first of those, or null. No
// picker.
export const useFillAssistant = (client, projectId, app) =>
  useFillAssistants(client, projectId, app)[0] ?? null;

/**
 * No answer, and the service's code for why (plaid-agent core/fill.py WHY:
 * 'busy', 'too-long', 'timeout', ...), or null where it gave none.
 */
export class NoAnswer extends Error {
  // `said`: what the model wrote where it called no tool, its words whole
  // (plaid-agent core/fill.py said_of), or null.
  constructor(why = null, said = null) {
    super('The assistant gave no answer.');
    this.why = why;
    this.said = said;
  }
}

// Ask `service` for one answer. `data` and `schema` are objects, sent as JSON
// text because the client re-cases the keys of a request and of its result,
// which would change a schema's keywords. Resolves to the answer, an object,
// or rejects (the service's error, a stop through `signal`, or NoAnswer with
// the service's reason or none). `onProgress` hears how far the service is,
// `{phase, chars}` (plaid-agent core/fill.py FillProgress): `sent`,
// `thinking` and `writing` with a count of characters, `again`.
export const askFill = async (
  client,
  projectId,
  service,
  { task, data, schema },
  signal,
  onProgress,
) => {
  const result = await client.messages.requestService(
    projectId,
    service.serviceId,
    { op: 'fill', task, data: JSON.stringify(data), schema: JSON.stringify(schema) },
    FILL_TIMEOUT_MS,
    onProgress ? (p) => p?.phase && onProgress({ phase: p.phase, chars: p.chars ?? 0 }) : undefined,
    signal,
    { requestId: uuidv4(), noOperation: true },
  );
  if (result?.kind === 'unfilled') {
    throw new NoAnswer(result.why ?? null, typeof result.said === 'string' ? result.said : null);
  }
  const answer = result?.kind === 'filled' ? JSON.parse(result.answer) : null;
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new NoAnswer();
  return answer;
};

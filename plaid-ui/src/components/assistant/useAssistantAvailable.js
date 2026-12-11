import { useEffect, useState } from 'react';
import { TASKS, filterServicesByTask } from '@larc-iu/plaid-client';
import { serviceCache } from './jobs.js';
import { discoverServices } from '../../lib/discoverServices.js';
import { t } from '../../lib/i18n.js';

// Whether any assistant is online for a project, for the screens that offer to
// open one.
//
// A control that opens an empty panel is worse than no control, so the button
// beside a document waits on this. It shares `serviceCache` with the panel
// itself, so opening one costs no second round trip, and it answers from the
// cache first: a page that already knows the answer must not flicker the
// control away and back on every navigation.
//
// `null` means "not known yet", which callers should treat as "do not offer
// it": showing the control and then withdrawing it is the flicker this avoids.
//
// `app` is this app's own tag, and it is not optional. UD and IGT share
// projects, so both apps' assistants register on the same one, and a
// conversation's record is namespaced by the app it was started in: an app
// that offered the OTHER app's assistant sent every turn to a service that
// then could not find the conversation. The service advertises its app in
// `extras.app`, which is the same value that keys the records.
//
// A service someone else runs, where its runner is not a maintainer, takes no
// one's requests but its runner's (`servesYou`), so it is not offered.
//
// And only one that writes the conversation record itself, taking a request
// for each thing the reader does (`extras.record` 4, plaid_agent/core/ops.py):
// this page writes none of it. The assistants are restarted with a deploy.
// Every request names it too (`record`), and a service of another protocol
// refuses it with "This page is out of date. Reload it to keep going.": a
// page left open over a deploy keeps the list it found.
export const RECORD_PROTOCOL = 4;

export const assistantsAmong = (services, app) =>
  filterServicesByTask(services || [], TASKS.ASSIST).filter(
    (s) =>
      s.online !== false &&
      s.extras?.app === app &&
      s.extras?.record === RECORD_PROTOCOL &&
      s.servesYou !== false,
  );

// Who runs an assistant, for the line beside its name: "run by Ana", or "run
// by you". Nothing when discovery did not say.
export const runByLine = (service) =>
  service?.runByYou
    ? t('run by you')
    : service?.runnerName
      ? t('run by {name}', { name: service.runnerName })
      : '';

export const useAssistantAvailable = (client, projectId, app) => {
  const cached = serviceCache.get(projectId);
  const [available, setAvailable] = useState(
    cached ? assistantsAmong(cached, app).length > 0 : null,
  );

  useEffect(() => {
    if (!client || !projectId) return undefined;
    let alive = true;
    let timer = null;
    const known = serviceCache.get(projectId);
    if (known) setAvailable(assistantsAmong(known, app).length > 0);

    // Ask again, a few times, while the answer is "none". This hook is what
    // gates the header button, the edge rail and the Assistant tab, so a single
    // probe decided the whole assistant was absent. On a project created a
    // moment ago it always is: the probe is answered inside half a second, and
    // the service registers afterwards. Nothing on screen then said an
    // assistant existed, and the only way to find out was to navigate off the
    // project and back, which happens to remount this hook.
    //
    // The window is the service's, not a guess: a `--all` service registers on
    // new projects once per PROJECT_SYNC_INTERVAL_S, 30s
    // (plaid-client-py/src/plaid_client/service.py:250). These steps total 49s,
    // so a whole sync fits inside them. Then it stops. This is a cold start,
    // not a heartbeat.
    const backoff = [2000, 4000, 8000, 15000, 20000];
    let attempt = 0;
    const again = () => {
      if (alive && attempt < backoff.length) timer = setTimeout(probe, backoff[attempt++]);
    };
    const probe = () =>
      discoverServices(client, projectId)
        .then((found) => {
          if (!alive) return;
          serviceCache.set(projectId, found || []);
          const ok = assistantsAmong(found, app).length > 0;
          setAvailable(ok);
          if (!ok) again();
        })
        .catch((e) => {
          // Discovery failed rather than came back empty. Keep whatever the
          // cache said; a network blip should not hide a working assistant.
          if (!alive) return;
          if (!serviceCache.has(projectId)) setAvailable(false);
          // A project that is gone or closed to the reader (the panel holds
          // the last one it was about, a deleted one too) answers the same
          // every time.
          if (e?.status === 404 || e?.status === 403) return;
          again();
        });
    probe();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [client, projectId, app]);

  return available;
};

import { useEffect, useState } from 'react';
import { PAGE_BUILD, isNewBuild, serverBuild } from '../lib/build.js';

/** How often a tab in view asks which build the server serves. */
export const CHECK_PERIOD_MS = 5 * 60 * 1000;

// Whether the server now serves a newer build than this page runs.
//
// Asked every five minutes while the tab is in view, once each time the tab is
// shown again, and once each time the browser is back online. Not at mount: a
// page just loaded is the server's build. A person who left a tab open over a
// deploy hears of it before the old code writes much more. Once true it stays
// true, and nothing more is asked, until the page is reloaded. A failed read
// (the server down or restarting) is no answer and is asked again the next
// time. Off where the page has no build (a run from source, the dev server,
// and every e2e page but the one spec that gives its page a build).
export const useNewVersion = ({
  pageBuild = PAGE_BUILD,
  readBuild = serverBuild,
  period = CHECK_PERIOD_MS,
} = {}) => {
  const [isNew, setNew] = useState(false);

  useEffect(() => {
    if (!pageBuild || isNew) return undefined;
    let alive = true;
    // One read at a time: the timer and a tab shown again can coincide.
    let asking = false;
    const check = () => {
      if (asking || document.visibilityState !== 'visible') return;
      asking = true;
      Promise.resolve()
        .then(readBuild)
        .then((build) => {
          if (alive && isNewBuild(pageBuild, build)) setNew(true);
        })
        .catch(() => {})
        .finally(() => {
          asking = false;
        });
    };
    const timer = setInterval(check, period);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
    };
  }, [pageBuild, readBuild, period, isNew]);

  return isNew;
};

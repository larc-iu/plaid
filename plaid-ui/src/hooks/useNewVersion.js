import { useEffect, useState } from 'react';
import { PAGE_BUILD, isNewBuild, serverBuild } from '../lib/build.js';

// Whether the server now serves a newer build than this page runs.
//
// Asked once each time the tab is shown again, never on a timer while it is in
// view: a person who comes back to a tab left open over a deploy hears of it
// before a lazy part fails to load. Once true it stays true, and nothing more
// is asked, until the page is reloaded. A failed read is no answer and is
// asked again the next time. Off where the page has no build (a run from
// source).
export const useNewVersion = ({ pageBuild = PAGE_BUILD, readBuild = serverBuild } = {}) => {
  const [isNew, setNew] = useState(false);

  useEffect(() => {
    if (!pageBuild || isNew) return undefined;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      readBuild()
        .then((build) => {
          if (alive && isNewBuild(pageBuild, build)) setNew(true);
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', check);
    };
  }, [pageBuild, readBuild, isNew]);

  return isNew;
};

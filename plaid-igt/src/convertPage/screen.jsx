// The ELAN, TextGrid and subtitle screen on the converter's page
// (page/convert.js of the converter's folder), built into a static file of its own by
// vite.convert-page.config.js. The page's small shell around the app's
// screen (ElanScreen.jsx): no project, no assistant, no recordings and no
// run. The page keeps its own output format, Convert and download, which
// sit in the screen's action card, and it converts with the settings made
// here (choices.js).
//
// The page has no address of its own to keep a tab in: a memory router
// holds the pattern shown while the page is open, and the tabs are buttons.

import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PageScreen } from './PageScreen.jsx';
import '@ui/index.css';
import './screen.css';

/**
 * The screen in `host` for `files` (Files, or `{name, bytes}` with a
 * `text()`), its action card titled `title`, holding the page's element
 * `slot` and giving it back to `home` when it goes. `onState` is given
 * `{ready, choices, settings}` on each change: whether every tier is set,
 * the choices the converter takes for the settings, and the settings
 * themselves, `{chosen, by}`, which `start` takes for a new screen of other
 * files: those of tiers still in the files stay. Returns the unmount.
 */
export function mountScreen(host, { files, title, slot, home, onState, start = null }) {
  const root = createRoot(host);
  host.classList.add('plaid-screen');
  root.render(
    <MemoryRouter>
      <PageScreen
        files={files}
        title={title}
        slot={slot}
        home={home}
        onState={onState}
        start={start}
      />
    </MemoryRouter>,
  );
  return () => {
    root.unmount();
    host.classList.remove('plaid-screen');
  };
}

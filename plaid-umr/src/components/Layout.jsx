import { AppShell } from '@ui/components/shared/AppShell.jsx';
import { UMR_ASSISTANT } from './assistant/adapter.js';
import { keys } from '../lib/keymap.js';
import { RUN_NOTICES } from '../domain/runNotices.js';
import { msg } from '@ui/lib/i18n.js';

// The app shell, which is plaid-ui's: the header band, the assistant panel and
// its chip and rail, and the one container every screen renders into. What this
// app tells it is which assistant answers here, which keymap a person's own
// bindings lie over, and where its user guide is. It has no destinations of its
// own beside Projects, which the nav names as plaid-igt's does, so the three
// headers read alike.
const NAV = [
  { to: '/projects', label: msg('Projects'), match: (path) => path.startsWith('/projects') },
];

export const Layout = () => (
  <AppShell
    adapter={UMR_ASSISTANT}
    keymap={keys}
    nav={NAV}
    runNotices={RUN_NOTICES}
    guideHref="https://larc-iu.github.io/plaid/umr-guide.html"
  />
);

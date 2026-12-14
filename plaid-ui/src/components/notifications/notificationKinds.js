import { configNamespace } from '../../lib/uiConfig.js';

// How the bell shows a notification, and where its link goes.
//
// A notification carries a `kind` its sender chose (`models.training-failed`)
// and a small `data` object. An app that knows a kind registers a function
// that gives the notice's `{title, body}` in the reader's language from the
// notification, `kind` and `data` included. A kind nobody registered shows
// the `title` and `body` its sender wrote. The registry is per page: each
// app registers its own kinds from its entry point, and plaid-ui registers
// none.

const renderers = new Map();

/** Show notifications of `kind` with `render(notification)`, which returns `{title, body}`. */
export const registerNotificationKind = (kind, render) => {
  renderers.set(kind, render);
};

/** The `{title, body}` the bell shows for `notification`. */
export const noticeText = (notification) => {
  const render = renderers.get(notification.kind);
  if (render) return render(notification);
  return { title: notification.title, body: notification.body };
};

/**
 * Where a notification's link goes. A link is `/<app>/<page>`, the app's
 * served path and a page of that app (`/igt/projects/ID?tab=models`). The
 * apps route on the URL fragment, so a page of this app is `#/<page>`, which
 * opens in place, and a page of another app is `/<app>/#/<page>`, where the
 * server serves that app. The app's own name is its `configNamespace`
 * (`igt`, `ud`, `umr`), which is also the path it is served under.
 * A link that names no app (`/`, `/?x`) is a page of this app.
 * `{href, here}` says the address and whether it is a page of this app.
 */
export const noticeHref = (link) => {
  // The app is a plain name, so no link, whatever core let through, can make
  // the address leave this site: anything else stays a page of this app.
  const match = /^\/([A-Za-z0-9_-]+)([/?#].*)?$/.exec(link);
  if (!match) return { href: `#${link}`, here: true };
  const app = match[1];
  const rest = match[2] || '/';
  const page = rest.startsWith('/') ? rest : `/${rest}`;
  const here = app === configNamespace();
  return { href: here ? `#${page}` : `/${app}/#${page}`, here };
};

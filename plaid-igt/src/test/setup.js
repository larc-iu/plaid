// What main.jsx does before it renders, for tests that mount a component from
// plaid-ui. The package refuses to build a storage key for an app that named no
// prefix, so a list mounted without this fails loudly rather than remembering
// its sort somewhere nobody chose.
import { beforeAll } from 'vitest';
import { configureUi } from '@ui/lib/uiConfig.js';
import { APP_ROUTES } from '../appRoutes.js';

// The shared package's own tests run here as well as this app's, and a shared
// screen reads the mounting app's routes the moment it has a link to draw. So
// this says what main.jsx says: without it every such screen throws on mount
// instead of testing anything.
configureUi({
  appPrefix: 'plaid_igt',
  configNamespace: 'igt',
  appName: 'Plaid IGT',
  appRoutes: APP_ROUTES,
});

// Nothing scrolls in a test environment, and jsdom does not define
// scrollIntoView at all, so a component that scrolls something into view after
// a render (the assistant's transcript, a list reaching a row) throws on mount
// under a `// @vitest-environment jsdom` pragma. happy-dom defines it as a
// no-op, which is why this is here rather than in any one test file: what
// needs it is whichever environment a test asks for.
Element.prototype.scrollIntoView ??= () => {};

// A test environment decodes no media, and its canPlayType answers "" for
// every type, which would send each chosen recording to a load that never
// finishes (domain/media/playableRecording.js). Here every type is playable,
// and a test about a refusal passes its own `canPlay`.
if (typeof HTMLMediaElement !== 'undefined') {
  HTMLMediaElement.prototype.canPlayType = () => 'maybe';
}

// The language layer, as main.jsx loads it: it gives plaid-convert's code its
// translator (plaid-convert/src/messages.js), whichever module a test imports.
// Loaded before each file's tests but after its imports, so a file that mocks
// what the layer imports (intl-messageformat) has its mock in the layer too.
beforeAll(async () => {
  await import('@ui/lib/i18n.js');
});

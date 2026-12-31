// What the shared assistant screen needs from an app's adapter.
//
// The adapter is a plain object with no shape anywhere, so a member that was
// never added, or was renamed on one side, showed up as a blank where a
// document name should be, a plan row with no link, a citation rendered as raw
// markup, or a crash five components down. UD's `textName` was missing for a
// week and every plan card said "the text" instead of naming what it rewrites.
//
// Checked once, in development, where the adapter enters the shared half.
// Nothing is checked in a release build: the apps' own adapters are the only
// ones there are, and a thrown error in the panel would take the screen behind
// it down with it.

// Every member the shared half reads. An adapter may carry more (each app's own
// helpers build these out of each other) and that is not an error.
export const ADAPTER_MEMBERS = [
  // Which app's conversations these are. The record keys carry it and the
  // service advertises the same value in `extras.app`.
  'app',
  // The tab's opening line, and the examples under it.
  'intro',
  'examples',
  // What a plan is rewriting when it changes the text rather than an
  // annotation of it, in this app's words.
  'textName',
  // Where a conversation lives in this app.
  'convHref',
  // Citations: what one may look like, what it is called, where it links, how
  // it is drawn, and how it exports.
  'CITE_RE',
  'citationTitle',
  'citationHref',
  'citationToMarkdown',
  'ExampleCard',
  // A planned change: the heading it files under, and the place it names.
  'groupOf',
  'changePlace',
  // Reading one of this app's own links back, so a click can scroll the screen
  // behind the panel instead of navigating.
  'parseCitationHref',
  // Whether this app's assistant can read a project, from the project as a
  // listing gives it (with its layers): whether it is set up for this app.
  // "Add project" offers only those.
  'opensProject',
];
// Optional: `projectLanguage(project)`, the project's language as this app
// names it ('' when unset), which "Add project" shows to tell two projects of
// one name apart.
// Optional: `textRewrites`, the whole sentence saying how many changes rewrite
// the text, as a message marked with msg() taking `n`:
//   msg('{n, plural, one {# change rewrites your text.} other {# changes rewrite your text.}}')
// Read in place of `textName`, which only fills a sentence built around it.
// Optional: `rowText(row)`, what a plan row says beside its place, where the
// default (`change`, else `label`) does not fit (PLAIN_ASSISTANT).
// Optional: `hrefFrom(href, subject)`, a change's link as it stands on the
// screen the panel is beside (`subject`, null for none), for an app whose link
// carries the way back to it (igt's lexicon).
// Optional: `writesFirst(plan)`, whether `writeFirst` writes this plan, so a
// preflight is asked before it. Optional: `writeFirst({client, projectId, plan,
// operation})`, the app's own
// write of a plan the service may not make with its delegated token (igt's
// tagset settings), made with the user's session before the approval is
// sent, as the one operation `operation` names ({message, kind, ref}, as the
// service opens one for a plan, `planOperation`), on `client`, one of its own. It returns at once for any
// other plan, and an error it throws is the approval's, with nothing sent. It
// resolves true when it wrote something.
// Its `approval` ({client, userId, serviceId}) is the page's shared client, the
// approver and the assistant that proposed the plan, for a plan of the
// approver's own things (the plan's `own`: igt's grammar notes).
// Optional: `ChangeDetail`, the component drawing a plan row that has a
// `detail` (what the service says of a change one line does not hold), given
// `{detail, op, projectId, applied}`, `op` the stored change while the plan is
// undecided and `applied` once the change was written.
// Optional: `JobCard`, the component drawing a job card a reply carries (an
// unattended job the app's assistant drafted), given `{card, projectId, client,
// conversationId, readOnly, busy, onSettle, onGrow}`, `conversationId` the
// conversation the card is in. `busy` is the plan card's: a turn runs, so the card
// waits. `onSettle({outcome, brief, reason, activeJob})` tells the service how
// the card ended once the page has started the job, or did not. `onGrow()` is
// called once the card has drawn more of itself after a read of its own, so
// the chat keeps the card's buttons in view.
// An app with no jobs has none, and its replies carry no card.
// Optional: `SearchCard`, the component drawing a search a reply wrote for the
// reader to run in the app (one of the reply's `searches`), given `{card}`. A
// `card` holds `project` and `pattern`, and whatever else the app's own service
// and card agree on. Beside it, `searchLine(card)`: what the card says the
// search found, as one line for the Markdown export.

export const missingFromAdapter = (adapter) =>
  adapter ? ADAPTER_MEMBERS.filter((k) => adapter[k] == null) : ADAPTER_MEMBERS;

export const assertAdapter = (adapter) => {
  const missing = missingFromAdapter(adapter);
  if (missing.length) {
    // i18n-ignore: a development-only invariant error
    throw new Error(`The assistant adapter is missing: ${missing.join(', ')}.`);
  }
};

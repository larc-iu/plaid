import { Link, useNavigate } from 'react-router-dom';
import { DOC_GUTTER } from '@ui/lib/pageWidth.js';
import { cpSlice } from '@larc-iu/plaid-client';
import { useStrictClient } from './contexts/StrictModeContext.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { DocumentProvider } from './contexts/DocumentContext.jsx';
import { IgtDocument } from '../../domain/IgtDocument.js';
import { igtWordCount } from './igtWordCount.js';
import { readInitialized, readImportState } from '@/domain/igtConfig';
import { UnfinishedImport } from '../projects/UnfinishedImport.jsx';
import { notifyError, notifyWarning } from '@/utils/feedback';
import { announceLinkConflict } from '@ui/lib/cellConflict.js';
import { DocumentEditorShell } from '@ui/components/shared/DocumentEditorShell.jsx';
import { DocumentDetailsPage } from '@ui/components/shared/DocumentDetailsPage.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { ExportRunner } from '@/components/export/ExportRunner.jsx';
import { DocumentTokenize } from './tokenize/DocumentTokenize.jsx';
import { TOKEN_ROLE_WORDS } from '@/domain/restoreSummary.js';
import { RUN_NOTICES } from './runNotices.js';
import { DocumentMetadata } from './metadata/DocumentMetadata.jsx';
import { DocumentBaseline } from './baseline/DocumentBaseline.jsx';
import { AnalyzeIsland } from './analyze/AnalyzeIsland.jsx';
import { Suspended } from '@ui/components/shared/Suspended';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { useDocumentPermissions } from './hooks/useDocumentPermissions.js';
import { readOnlyReason } from '@ui/domain/permissions.js';
import { useSentenceFocus } from './hooks/useSentenceFocus.js';
import { useComposeProject } from '@/hooks/useCompose';
import { IGT_ASSISTANT } from '../projects/assistant/adapter.js';
import { AssistantButton } from '../projects/assistant/AssistantButton.jsx';
import { DocumentHistoryChanges } from './history/DocumentHistoryChanges.jsx';
import { useEntryChanges } from './history/useEntryChanges.js';
import { t, tx, msg } from '@ui/lib/i18n.js';

// The Media tab (the timeline, waveform, speech detection, and recording
// conversion) and the Comments tab ride in their own chunks.
const DocumentMedia = lazyNamed(() => import('./media/DocumentMedia.jsx'), 'DocumentMedia');
const CommentsTab = lazyNamed(() => import('./comments/CommentsTab.jsx'), 'CommentsTab');

// A document's screen: plaid-ui's shell, with what is IGT's. The tab rides in
// `?tab=` (every link to a tab of a document has always said so), and the body
// is drawn here, under one `DocumentProvider` that every tab and the Analyze
// island read.

// The tabs, in the order every app keeps: the work tabs, then Comments,
// Export, Details. The labels are messages: the shell's tab row shows them
// through t().
const TABS = [
  { value: 'baseline', label: msg('Baseline') },
  { value: 'media', label: msg('Media') },
  { value: 'tokenize', label: msg('Tokenize') },
  { value: 'analyze', label: msg('Analyze') },
  { value: 'comments', label: msg('Comments') },
  // Opened now and then, so they wait under More.
  { value: 'export', label: msg('Export'), sense: 'noun', more: true },
  { value: 'details', label: msg('Details'), more: true },
];

// Tabs whose body gets the whole width instead of the form-width column. Both
// are horizontally scrolling views (the interlinear editor, and the media
// timeline, whose content is `duration * pixelsPerSecond` wide with the
// container as the viewport), so every extra pixel is another slice visible
// without scrolling.
const WIDE_TABS = ['analyze', 'media'];

// Landing on Analyze when the document is already tokenized: the work surface
// shouldn't be buried behind Baseline. A document with no tokens yet has its
// work ahead of it, at Baseline.
const landing = (doc) => {
  try {
    return (doc.sentences || []).some((s) => s.tokens.length > 0) ? 'analyze' : null;
  } catch {
    // The derivation is not ready: stay on Baseline.
    return null;
  }
};

const IGT_SHELL = {
  // A run rejoined after a reload words its counts as the tab that started it
  // does. Auto-analyze records each step's task (analyze, translate, tag).
  runNotices: RUN_NOTICES,
  // The user rides along for the provenance convention: a person whose work
  // the project reviews (plaid.review) is a contributor, whose edits are
  // stamped as such (IgtDocument.contributorId).
  loadDocument: ({ client, projectId, documentId, project, user }) =>
    IgtDocument.load(client, { projectId, documentId, user, project }),
  // A refusal the document makes before anything is sent (a guard, a check)
  // comes without a label: nothing was written, which is the fact. A link edit
  // refused because someone changed what it changes first is said as a cell's
  // conflict is: who, and what.
  onDocumentError: ({ doc, documentId, user }) => {
    const linkConflict = announceLinkConflict({
      client: doc.client,
      documentId,
      me: user?.id,
      warn: (message) => notifyWarning(message),
    });
    return (message, err, label) =>
      err?.linkConflict
        ? linkConflict(err.linkConflict)
        : notifyError(err ?? message, label ?? t('Not changed'));
  },
  assistantApp: IGT_ASSISTANT.app,
  documentPath: (projectId, documentId) => `/projects/${projectId}/documents/${documentId}`,
  tabs: {
    list: TABS,
    editor: 'analyze',
    wide: WIDE_TABS,
    // Comments hang live threads on the document, so a past state has none.
    past: TABS.map((entry) => entry.value).filter((value) => value !== 'comments'),
    long: ['baseline', 'analyze'],
    query: { fallback: 'baseline', landing },
  },
  renderTab: (tab, context) => <DocumentBody tab={tab} context={context} />,
  // The check on open is about the document, whatever tab it opens on.
  validateOnOpen: true,
  // The Analyze grid says how its saves are going itself. Every other tab
  // shows the shell's status.
  ownSaveStatus: ['analyze'],
  roleWords: TOKEN_ROLE_WORDS,
  // Beside History, only on a window too narrow for the panel: a link to the
  // project's Assistant tab, the one way to the assistant there.
  headerActions: ({ projectId, client }) => (
    <AssistantButton projectId={projectId} client={client} narrowOnly size="sm" />
  ),
  // What a History entry changed, read once for the view of it and for the
  // marks in the grid. The view is keyed by the entry, so an Undo dialog open
  // on one is not left open on the next.
  useHistoryChanges: useEntryChanges,
  historyChanges: (context) => <HistoryChanges key={context.pastEntry.id} context={context} />,
  // Landing on a sentence: the ?focusSentence= handoff, and a citation asking
  // for one of this document's sentences while the reader is on the grid.
  useFocusHere: useSentenceFocus,
  sentenceRef: (sentence, i) => `s${i + 1}`,
  // A token carries `content`, not the running text, so the hint is cut from
  // the body by the sentence's own offsets. Code points, like every offset in
  // this app.
  sentenceHint: (sentence, doc) => cpSlice(doc?.body || '', sentence.begin, sentence.end),
  wordCount: (doc) => igtWordCount(doc),
};

// Every write goes through a client in strict mode for this document
// (StrictModeProvider), so a stale write is refused instead of clobbering.
export const DocumentDetail = () => (
  <DocumentEditorShell app={IGT_SHELL} client={useStrictClient()} />
);

// What a History entry changed, as the reader signed in sees it.
const HistoryChanges = ({ context }) => {
  const { user } = useAuth();
  return <DocumentHistoryChanges context={context} user={user} />;
};

// What a project with nothing safe to open in it says in place of a tab.
const Gate = ({ children }) => (
  <div role="status" className="mt-2 rounded-md border bg-muted px-4 py-3 text-sm">
    {children}
  </div>
);

// The body under the shell's chrome, whichever tab is open. It stays mounted
// across a tab switch, since it is the same component in the same place.
const DocumentBody = ({ tab, context }) => {
  const {
    projectId,
    client,
    doc,
    project,
    asOf,
    pastEntry,
    comments,
    writeLockHeld,
    acquireWriteLock,
    runSlot,
    assistantAvailable,
    goToTab,
    place,
    highlight,
  } = context;
  const { user, client: session } = useAuth();
  const navigate = useNavigate();
  const permissions = useDocumentPermissions(project);
  // A code bound under Settings applies in the grid and every other field here.
  useComposeProject(project);
  const isViewingHistorical = !!asOf;

  // A project whose import did not finish does not open, its documents
  // included: it is only deleted.
  if (readImportState(project?.config)) {
    return (
      <Gate>
        <UnfinishedImport
          client={session}
          project={{ id: projectId, name: project?.name, config: project?.config }}
          canManage={permissions.canManage}
          onDeleted={() => navigate('/projects', { replace: true })}
        />
      </Gate>
    );
  }

  // Reaching a document in a project never set up for IGT means a link
  // straight to this URL: the project door (ProjectDetail) sends a maintainer
  // to the setup wizard before they can get here. Say so and offer the way
  // there rather than redirecting, and rather than handing over an editor
  // whose fields and orthographies were never configured.
  if (!readInitialized(project?.config)) {
    return (
      <Gate>
        {permissions.canManage
          ? tx('This project is not set up for IGT. <a>Set it up</a>.', {
              a: (c) => (
                <Link className="underline" to={`/projects/${projectId}/setup`}>
                  {c}
                </Link>
              ),
            })
          : t('This project is not set up for IGT. A project maintainer can set it up.')}
      </Gate>
    );
  }

  // A service run writing to this document takes the editor read-only for as
  // long as it writes: the run outlives its dialog, and it ends in a reload
  // that would discard anything typed underneath it. See useWriteLock.
  // Read-only from the click on a history entry, not from the snapshot landing:
  // nothing may land on the live document in the window between.
  const readOnly = permissions.isReadOnly || !!pastEntry || !!writeLockHeld;
  // The wide tabs run to the window's edge, and take the chrome's inset.
  const inset = WIDE_TABS.includes(tab) ? DOC_GUTTER : undefined;

  return (
    <DocumentProvider
      value={{
        doc,
        client,
        readOnly,
        asOf,
        // From the click on a history entry, before its snapshot lands.
        leftForPast: !!pastEntry,
        comments,
        // Whether this user may edit at all, ignoring any run in flight. What
        // gates a run's own controls, so the button carrying its progress does
        // not vanish the moment the run starts. Off from the click on a
        // history entry, as readOnly is, and as the shared shell keys it for
        // ud and umr: not from the snapshot landing.
        canWrite: permissions.canWrite && !pastEntry,
        canManage: permissions.canManage,
        writeLock: writeLockHeld,
        acquireWriteLock,
        // The banner of a run that holds no lock (speech detection).
        runSlot,
        assistantOnline: !!assistantAvailable,
        // How a tab sends the reader to another tab. AnalyzeIsland hands it
        // to the island, which is not React and has no context to read.
        goToTab,
        // Where the reader was before the page changed what it shows, and the
        // changes of the History entry open, to be marked in the grid, or null.
        place,
        highlight,
      }}
    >
      {!isViewingHistorical && permissions.isReadOnly && (
        <div className={inset}>
          <Notice tone="info" className="mb-4">
            <p className="font-medium">{t('Read-only')}</p>
            <p className="text-xs">{readOnlyReason(project, user)}</p>
          </Notice>
        </div>
      )}

      {/* Only the active tab's body is mounted. */}
      <div className={inset}>
        {tab === 'baseline' && <DocumentBaseline />}
        {tab === 'media' && (
          <Suspended>
            <DocumentMedia />
          </Suspended>
        )}
        {tab === 'tokenize' && <DocumentTokenize />}
        {tab === 'analyze' && <AnalyzeIsland />}
        {tab === 'comments' && (
          <Suspended>
            <CommentsTab />
          </Suspended>
        )}
        {tab === 'export' && (
          <div className="flex flex-col gap-6">
            <div className="rounded-lg border bg-card p-4">
              <ExportRunner
                client={client}
                project={project}
                defaultScope={{ type: 'document', id: doc.id, name: doc.document.name }}
                canManage={permissions.canManage}
                asOf={asOf}
              />
            </div>
          </div>
        )}
        {tab === 'details' && <DocumentDetailsPage metadata={DocumentMetadata} context={context} />}
      </div>
    </DocumentProvider>
  );
};

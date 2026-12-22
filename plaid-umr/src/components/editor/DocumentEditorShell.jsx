import { useParams } from 'react-router-dom';
import { DocumentEditorShell as Shell } from '@ui/components/shared/DocumentEditorShell.jsx';
import { useDocumentClient } from '@ui/hooks/useDocumentClient.js';
import { UMR_ASSISTANT } from '../assistant/adapter.js';
import { UmrDocument } from '../../domain/UmrDocument.js';
import { useUmrServices } from './hooks/useUmrServices.js';
import { TOKEN_ROLE_WORDS, UMR_LAYER_WORDS } from '../../domain/restoreSummary.js';
import { COMPARE_SPOT, DRAFT_SPOT } from '../../utils/serviceDefaults.js';
import { draftNotice } from '../../domain/draftNotice.js';
import { compareNotice } from '../../domain/compareNotice.js';
import { msg } from '@ui/lib/i18n.js';

// Parent route of a document's tabs: plaid-ui's shell, with what is UMR's. The
// one integration spot, Draft, is the shell's one services instance, so a run
// started on the Annotate tab keeps its lock, its banner and its progress on
// another tab.
const UMR_SHELL = {
  loadDocument: async ({ client, projectId, documentId, project, user }) =>
    UmrDocument.load(client, { documentId, projectId, project: await project, user }),
  useServices: useUmrServices,
  // A Draft or Compare rejoined after a reload words its counts as the spot does.
  runNotices: { [DRAFT_SPOT.key]: draftNotice, [COMPARE_SPOT.key]: compareNotice },
  assistantApp: UMR_ASSISTANT.app,
  documentPath: (projectId, documentId) => `/projects/${projectId}/documents/${documentId}`,
  // The order is every app's: the work tabs, then Comments, Export, Details.
  // There is no Text Editor tab: the text and the tokens under it are made in
  // Plaid IGT, and this app reads them.
  tabs: {
    list: [
      { value: 'annotate', label: msg('Annotate') },
      { value: 'compare', label: msg('Compare') },
      { value: 'comments', label: msg('Comments') },
      // Opened now and then, so they wait under More.
      { value: 'export', label: msg('Export'), sense: 'noun', more: true },
      { value: 'details', label: msg('Details'), more: true },
    ],
    editor: 'annotate',
    past: ['annotate', 'export', 'details'],
  },
  roleWords: TOKEN_ROLE_WORDS,
  layerWords: UMR_LAYER_WORDS,
  // A citation names a sentence by its number and may name a node (`var`),
  // which the annotation editor's ?sent= and ?var= take.
  focusParams: (focus) =>
    focus?.sentence ? { sent: String(focus.sentence), var: focus.var || null } : null,
  // The number the sentence goes by, the file's own in a document numbered
  // by its file, as the assistant reads it.
  sentenceRef: (sentence) => `s${sentence.number ?? sentence.index}`,
};

// The document's own client, in strict mode, whichever tab is open.
export const DocumentEditorShell = () => {
  const { documentId } = useParams();
  return <Shell app={UMR_SHELL} client={useDocumentClient(documentId)} />;
};

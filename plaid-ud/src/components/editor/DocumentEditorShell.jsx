import { useParams } from 'react-router-dom';
import { DocumentEditorShell as Shell } from '@ui/components/shared/DocumentEditorShell.jsx';
import { useDocumentClient } from '@ui/hooks/useDocumentClient.js';
import { ConlluDocument } from '../../domain/ConlluDocument.js';
import { useEditorServices } from './hooks/useEditorServices.js';
import { UD_ASSISTANT } from '../assistant/adapter.js';
import { TOKEN_ROLE_WORDS } from '../../domain/restoreSummary.js';
import { TASKS } from '@larc-iu/plaid-client';
import { parseNotice } from '../../domain/parseNotice.js';
import { tokenizeNotice } from '../../domain/tokenizeNotice.js';
import { msg } from '@ui/lib/i18n.js';

// Parent route of the document tabs (/edit, /annotate, /comments, /export,
// /details): plaid-ui's shell, with what is UD's. The Text Editor's dialog and
// the Annotate toolbar's button share the shell's one services instance, so
// they are the same run rather than two.
const UD_SHELL = {
  // The project and the user ride along so the document writes as this person
  // (provenance convention: see ConlluDocument.writer). The document is read
  // beside the project.
  loadDocument: ({ client, projectId, documentId, project, user }) =>
    ConlluDocument.load(client, { projectId, documentId, project, user }),
  useServices: useEditorServices,
  // A Parse or Tokenize rejoined after a reload words its counts as its spot does.
  runNotices: { [TASKS.PARSE]: parseNotice, [TASKS.TOKENIZE]: tokenizeNotice },
  assistantApp: UD_ASSISTANT.app,
  documentPath: (projectId, documentId) => `/projects/${projectId}/documents/${documentId}`,
  // The order is every app's: the work tabs, then Comments, Export, Details.
  // The labels are messages: the shell's tab row shows them through t().
  tabs: {
    list: [
      { value: 'edit', label: msg('Text Editor') },
      { value: 'annotate', label: msg('Annotate') },
      { value: 'comments', label: msg('Comments') },
      // Opened now and then, so they wait under More.
      { value: 'export', label: msg('Export'), sense: 'noun', more: true },
      { value: 'details', label: msg('Details'), more: true },
    ],
    editor: 'annotate',
    past: ['annotate', 'export', 'details'],
    long: ['annotate', 'edit'],
  },
  roleWords: TOKEN_ROLE_WORDS,
  // A citation names a sentence by the id the annotation editor's ?sent= takes.
  focusParams: (focus) => (focus ? { sent: focus } : null),
  sentenceRef: (sentence, i) => `s${i + 1}`,
  // The Text Editor and Annotate slow down with the document's length.
  wordCount: (doc) => doc?.layerInfo?.wordTokenLayer?.tokens?.length,
};

// The document's own client, in strict mode, whichever tab is open.
export const DocumentEditorShell = () => {
  const { documentId } = useParams();
  return <Shell app={UD_SHELL} client={useDocumentClient(documentId)} />;
};

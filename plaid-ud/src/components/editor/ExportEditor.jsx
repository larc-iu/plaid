import { useCallback, useEffect, useState } from 'react';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { DocumentFileExport } from '@ui/components/shared/DocumentFileExport.jsx';
import { useDocumentEditor } from '@ui/hooks/useDocumentEditor.js';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { conlluRefusal } from '../../domain/conlluSerialize.js';
import { ConlluPreview } from './ConlluPreview.jsx';
import { t, tc } from '@ui/lib/i18n.js';

export const ExportEditor = () => {
  // Project, document and the breadcrumbs/tab strip all come from
  // DocumentEditorShell, which guarantees both are loaded before this renders.
  const { doc, project, reload } = useDocumentEditor();
  useDocumentTitle(tc('noun', 'Export'), doc?.name, project?.name);
  // The file is written from this page's copy, so it is read again first: an
  // edit saved from another tab is in the server's document and not in it.
  const [unread, setUnread] = useState(false);
  const readAgain = useCallback(async () => setUnread((await reload?.()) === false), [reload]);
  useEffect(() => {
    readAgain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const conlluContent = doc.toConllu();
  // Why there is no file to take, a document with no tokens say.
  const refusal = conlluRefusal(conlluContent);
  // What the notation cannot carry, said where the file is taken rather than
  // discovered when it is read back.
  const losses = refusal ? [] : doc.conlluLosses();

  return (
    <DocumentFileExport
      heading="CoNLL-U" // i18n-ignore: a format name
      extension=".conllu"
      name={doc?.name}
      content={conlluContent}
      refused={Boolean(refusal)}
      notice={
        <>
          {unread && (
            <LoadError onRetry={readAgain}>
              {t('The document could not be read again. Recent changes may not be in this file.')}
            </LoadError>
          )}
          {refusal ? (
            <Notice>{refusal}</Notice>
          ) : (
            losses.length > 0 && (
              <Notice tone="warning">
                <p className="font-medium">
                  {t('This file cannot say everything the document does.')}
                </p>
                <ul className="mt-1 list-disc ps-5">
                  {losses.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </Notice>
            )
          )}
        </>
      }
    >
      {/* Sized to the document up to 400 rows: a treebank is read by
          scrolling one long column, not by scrolling a box inside a page. */}
      <ConlluPreview content={conlluContent} />
    </DocumentFileExport>
  );
};

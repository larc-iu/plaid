import { useCallback, useEffect, useState } from 'react';
import { DocumentFileExport } from '@ui/components/shared/DocumentFileExport.jsx';
import { useDocumentEditor } from '@ui/hooks/useDocumentEditor.js';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { LoadError } from '@ui/components/shared/LoadError.jsx';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { DOC_GUTTER } from '@ui/lib/pageWidth.js';
import { useRepairOnOpen } from './hooks/useRepairOnOpen.js';
import { ExportProblems, LeftOutOfExport } from './ExportProblems.jsx';
import { t, tc } from '@ui/lib/i18n.js';

export const ExportEditor = () => {
  // Project, document and the breadcrumbs/tab strip all come from
  // DocumentEditorShell, which guarantees both are loaded before this renders.
  const { doc, project, reload } = useDocumentEditor();
  useDocumentTitle(tc('noun', 'Export'), doc?.name, project?.name);
  // The repair on open, as Annotate runs it, so the file carries the names
  // it gives (a sentence IGT moved renumbers its variables).
  const reconciling = useRepairOnOpen();
  // The file is written from this page's copy, so it is read again once the
  // repair has ended: an edit saved elsewhere is not in it.
  const [unread, setUnread] = useState(false);
  const readAgain = useCallback(async () => setUnread((await reload?.()) === false), [reload]);
  useEffect(() => {
    if (!reconciling) readAgain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconciling]);
  // The vocabularies, for the type each linked morpheme goes by, which sets
  // the joints of the gloss lines. The file is written again once they are
  // read.
  useEffect(() => {
    doc?.loadLexicon?.().catch((err) => console.warn('Could not read the vocabularies:', err));
  }, [doc]);

  if (reconciling) return <Loading label={t('Checking this document…')} className={DOC_GUTTER} />;
  // A value the file cannot hold refuses the export and is listed instead.
  const problems = doc.exportProblems;
  // What the file leaves out, when it is written at all.
  const leftOut = problems.length ? [] : (doc.leftOutOfExport ?? []);
  return (
    <DocumentFileExport
      heading="UMR" // i18n-ignore: a format name
      extension=".umr"
      name={doc?.name}
      content={problems.length ? '' : doc.toUmr()}
      notice={
        <>
          {unread && (
            <LoadError onRetry={readAgain}>
              {t('The document could not be read again. Recent changes may not be in this file.')}
            </LoadError>
          )}
          {problems.length > 0 ? (
            <ExportProblems problems={problems} />
          ) : (
            leftOut.length > 0 && <LeftOutOfExport parts={leftOut} />
          )}
        </>
      }
      refused={problems.length > 0}
    />
  );
};

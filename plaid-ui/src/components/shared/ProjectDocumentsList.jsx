import { DocumentTable } from './DocumentTable.jsx';
import { LoadError } from './LoadError.jsx';
import { SectionHeader } from './SectionHeader.jsx';
import { t } from '../../lib/i18n.js';

/**
 * A project's Documents tab body in every app: the heading (for a screen
 * reader, as on every project tab), and the table of documents with the app's
 * way to make a new document at the end of its search row (for a writer), so
 * the controls take no row of their own.
 *
 * - `newDocument`: a component drawn in the table's search row when `canEdit`,
 *   given `{ projectId, documents }`.
 * - `actions`: the app's other controls, drawn beside it when `canEdit`.
 * - `project`: the project, whose plaid an empty list shows.
 * - `wordLayerId`, `seedLayerId`, `wordValue`: what `DocumentTable` counts.
 * - `href(documentId, counts)`: where a row opens.
 * - `nameMark(document)`: a small mark after a document's name, or nothing.
 * - `fields`: names of document metadata keys, each shown as a column.
 * - `progress`: `{columns, read}`, counts the app shows as columns (DocumentTable).
 * - `error` and `onRetry`: a listing that failed, said above the table.
 */
export const ProjectDocumentsList = ({
  projectId,
  project,
  documents,
  client,
  canEdit,
  newDocument: NewDocument,
  actions = null,
  wordLayerId,
  seedLayerId,
  wordValue,
  href,
  nameMark,
  fields,
  progress,
  error = '',
  onRetry,
}) => (
  <div>
    <SectionHeader title={t('Documents')} />

    {error && (
      <LoadError onRetry={onRetry} className="mb-4">
        {error}
      </LoadError>
    )}

    <DocumentTable
      documents={documents}
      client={client}
      projectId={projectId}
      project={project}
      wordLayerId={wordLayerId}
      seedLayerId={seedLayerId}
      wordValue={wordValue}
      href={href}
      nameMark={nameMark}
      fields={fields}
      progress={progress}
      defaultSort={{ key: 'updated', dir: 'desc' }}
      actions={
        canEdit && (NewDocument || actions) ? (
          <>
            {NewDocument && <NewDocument projectId={projectId} documents={documents} />}
            {actions}
          </>
        ) : null
      }
    />
  </div>
);

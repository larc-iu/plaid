import { Link } from 'react-router-dom';
import { InterlinearSentence } from '@/components/shared/InterlinearSentence.jsx';
import { hitTo } from '@/components/projects/search/hitLinks.js';
import { t } from '@ui/lib/i18n.js';

/** A sentence of the project as interlinear text, under a link that opens it in
 * Analyze. `marking` is markingOf()'s of its search. `entries` is whether its
 * search asked about entries, which are then shown. `mark` stands before the link and `children` after it. */
export const SentenceLine = ({
  projectId,
  row,
  fields,
  matched,
  marking = null,
  entries = false,
  mark = null,
  children = null,
}) => (
  <div className="flex min-w-0 flex-1 flex-col gap-1">
    <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
      {mark}
      <Link
        to={hitTo(projectId, row.doc.document.id, row.sentence.id)}
        title={t('Open in Analyze')}
        className="hover:text-foreground hover:underline"
      >
        <bdi className="font-text">{row.doc.document.name}</bdi> #{row.index + 1}
      </Link>
      {children}
    </div>
    <InterlinearSentence
      sentence={row.sentence}
      fields={fields}
      dir={row.doc.textDirection}
      matched={matched}
      marking={marking}
      lexicons={entries ? row.doc.vocabularies : null}
    />
  </div>
);

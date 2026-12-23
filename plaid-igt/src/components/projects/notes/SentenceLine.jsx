import { Link } from 'react-router-dom';
import { InterlinearSentence } from '@/components/shared/InterlinearSentence.jsx';
import { hitTo } from '@/components/projects/search/hitLinks.js';
import { t } from '@ui/lib/i18n.js';
import { morphemesOf, targetOf } from './noteLinks.js';
import './notes.css';

/** A sentence of the project as interlinear text, under a link that opens it in
 * Analyze. `marking` is markingOf()'s of its search. `entries` is whether its
 * search asked about entries, which are then shown. `children` stand after the link.
 * With `onLink`, a word or morpheme clicked is linked (targetOf), a word of one
 * morpheme as the word. */
export const SentenceLine = ({
  projectId,
  row,
  fields,
  matched,
  marking = null,
  entries = false,
  children = null,
  onLink = null,
}) => {
  const link = (e) => {
    // The second click of a double one is no other link.
    if (e.detail > 1) return;
    const id = e.target.closest('[data-word]')?.dataset.word;
    const word = row.sentence.tokens?.find((w) => w.id === id);
    if (!word) return;
    const morphemes = morphemesOf(word);
    const part = e.target.closest('[data-morpheme]')?.dataset.morpheme;
    const morpheme = morphemes.length > 1 ? morphemes.find((m) => m.id === part) : undefined;
    onLink(targetOf({ row, word, morpheme }, fields));
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <Link
          to={hitTo(projectId, row.doc.document.id, row.sentence.id)}
          title={t('Open in Analyze')}
          className="hover:text-foreground hover:underline"
        >
          <bdi className="font-text">{row.doc.document.name}</bdi> #{row.index + 1}
        </Link>
        {children}
      </div>
      <div
        className={onLink ? 'note-linkable flex min-w-0' : 'flex min-w-0'}
        // The text being written keeps the caret.
        onMouseDown={onLink && ((e) => e.preventDefault())}
        onClick={onLink && link}
      >
        <InterlinearSentence
          sentence={row.sentence}
          fields={fields}
          dir={row.doc.textDirection}
          matched={matched}
          marking={marking}
          lexicons={entries ? row.doc.vocabularies : null}
        />
      </div>
    </div>
  );
};

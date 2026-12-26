import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { APP_ROUTES } from '@/appRoutes.js';
import { FROM_PARAM, readFromText } from '@/domain/fromText.js';
import { isolate } from '@ui/lib/bidi.js';
import { t } from '@ui/lib/i18n.js';

/**
 * The way back to the text the lexicon was opened from (`?from=`,
 * domain/fromText.js): a link to its Analyze tab at the sentence. Nothing for
 * an address that names none, or one this person cannot read.
 */
export const BackToText = ({ client }) => {
  const [searchParams] = useSearchParams();
  const from = searchParams.get(FROM_PARAM);
  // `{from, name}`, so a name read for one address never labels another.
  const [read, setRead] = useState(null);

  useEffect(() => {
    const place = readFromText(from);
    if (!place || !client) return undefined;
    let alive = true;
    client.documents.get(place.documentId).then(
      (doc) => {
        if (alive && doc?.project === place.projectId) setRead({ from, name: doc.name });
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [client, from]);

  if (!read || read.from !== from) return null;
  const { projectId, documentId, sentenceId } = readFromText(from);
  return (
    <Link
      to={APP_ROUTES.sentence(projectId, documentId, sentenceId)}
      className="inline-flex max-w-full items-center gap-1.5 self-start text-sm font-medium hover:underline"
    >
      <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="truncate">{t('Back to {name}', { name: isolate(read.name) })}</span>
    </Link>
  );
};

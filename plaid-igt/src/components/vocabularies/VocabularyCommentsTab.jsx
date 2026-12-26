import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { CommentsBrowser } from '@ui/components/shared/CommentsBrowser';
import { buildEntryAnchorIndex } from '@/domain/commentAnchors';
import { FROM_PARAM, withFromText } from '@/domain/fromText.js';
import { humanizeError } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';

// Every thread on a vocabulary's entries: the vocabulary's counterpart of the
// document Comments tab. The entries are what threads are labeled by (and what
// tells an outdated thread from a current one), so they are loaded here first.
export const VocabularyCommentsTab = ({
  vocabularyId,
  client,
  store,
  fields,
  canWrite,
  canDeleteAny,
}) => {
  const [searchParams] = useSearchParams();
  const from = searchParams.get(FROM_PARAM);
  const [items, setItems] = useState(null);
  const [failed, setFailed] = useState(null);

  useEffect(() => {
    if (!client || !vocabularyId) return undefined;
    let alive = true;
    setFailed(null);
    client.vocabLayers
      .get(vocabularyId, true)
      .then((v) => {
        if (alive) setItems(v.items || []);
      })
      .catch((err) => {
        if (!alive) return;
        console.error('Error reading the entries for the comments:', err);
        setFailed(err);
      });
    return () => {
      alive = false;
    };
  }, [client, vocabularyId]);

  // name-ok: A15 built-in entry key
  const hasGloss = useMemo(() => (fields || []).some((f) => f.name === 'gloss'), [fields]);
  const anchors = useMemo(
    () => (items ? buildEntryAnchorIndex(items, { glossField: hasGloss ? 'gloss' : null }) : null),
    [items, hasGloss],
  );

  // Without the entries no thread can be told current from outdated.
  if (failed) {
    return (
      <Notice tone="error" role="alert" className="my-4">
        <p className="font-medium">{t('Failed to load the entries')}</p>
        <p>{humanizeError(failed)}</p>
      </Notice>
    );
  }
  if (!anchors) {
    return <p className="py-6 text-sm text-muted-foreground">{t('Loading comments…')}</p>;
  }
  return (
    <CommentsBrowser
      store={store}
      anchors={anchors}
      canWrite={canWrite}
      canDeleteAny={canDeleteAny}
      jumpHref={(itemId) => withFromText(`/vocabularies/${vocabularyId}?item=${itemId}`, from)}
      jumpTitle={t('Open the entry')}
      emptyText={t('No entry has comments yet. Open an entry to add one.')}
      positionLabel={t('By entry')}
    />
  );
};

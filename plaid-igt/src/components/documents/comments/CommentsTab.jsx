import { useEffect, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { buildAnchorIndex } from '@/domain/commentAnchors';
import { documentEntityIds } from '@ui/domain/commentAnchors';
import { CommentsBrowser } from '@ui/components/shared/CommentsBrowser';
import { APP_ROUTES } from '@/appRoutes';
import { t } from '@ui/lib/i18n.js';

// The document's Comments tab: every thread in the document, described by the
// shared IgtDocument, with the document's own thread pinned first.
//
// The browser is plaid-ui's, shared with plaid-ud. Its threads render in REACT;
// the lit-html thread under island/ stays, because that one mounts inside the
// interlinear editor where React cannot go. Two renderings, one store, and
// both read their rules (who may edit, who may delete) off it.
export const CommentsTab = () => {
  const { doc, comments, canWrite, canManage } = useDocumentCtx();
  const { projectId, documentId } = useParams();
  useDocumentModel(doc);

  // Live while the tab is open, as the shared Comments page is in plaid-ud
  // and plaid-umr: another user's comment shows without a reload.
  useEffect(() => comments?.watchLive(), [comments]);

  // Anchor labels are derived from the document and only change when its DATA
  // changes, so they are memoized on dataVersion, the same gate the grid uses.
  const version = doc?.dataVersion ?? 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const anchors = useMemo(() => buildAnchorIndex(doc), [doc, version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const present = useMemo(() => documentEntityIds(doc?.raw), [doc, version]);

  return (
    <CommentsBrowser
      store={comments}
      anchors={anchors}
      // A comment on a layer this app does not show is not outdated.
      present={present}
      pinnedId={doc?.id ?? null}
      canWrite={canWrite}
      canDeleteAny={canManage}
      // Deep-link into the interlinear editor, focused on the sentence the
      // thread hangs off.
      jumpHref={(sentenceId) => APP_ROUTES.sentence(projectId, documentId, sentenceId)}
      jumpTitle={t('Show in the interlinear editor')}
      emptyText={t(
        'Nothing else in this document has comments yet. Add one from the Analyze tab by hovering a word or a sentence.',
      )}
      positionLabel={t('In text order')}
    />
  );
};

import { Button } from '@ui/components/ui/button';
import { CommentThread } from '@ui/components/shared/CommentThread.jsx';
import { useCommentStore } from '@ui/domain/useCommentStore.js';
import { humanizeError } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';

// One vocabulary entry's thread, for the entry panel on the vocabulary page.
// Keyed by the entry, so a half-typed comment is never carried into another
// entry's thread.
export const EntryComments = ({ store, itemId, caption, canWrite, canPost, canDeleteAny }) => {
  useCommentStore(store);
  if (!itemId) return null;
  if (!store.isLoaded && store.error)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-destructive" role="alert">
          {humanizeError(store.error, store.error)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            store.clearError();
            store.load();
          }}
        >
          {t('Retry')}
        </Button>
      </div>
    );
  if (!store.isLoaded)
    return <p className="text-sm text-muted-foreground">{t('Loading comments…')}</p>;
  // A comment refused later is said by its toast. The store is the whole
  // vocabulary's, so its error here could be about another entry's comment.
  return (
    <div className="-mx-3">
      <CommentThread
        key={itemId}
        store={store}
        comments={store.threadFor(itemId)}
        canWrite={canWrite}
        canPost={canPost}
        canDeleteAny={canDeleteAny}
        entityType="vocab-item"
        entityId={itemId}
        anchorLabel={caption}
      />
    </div>
  );
};

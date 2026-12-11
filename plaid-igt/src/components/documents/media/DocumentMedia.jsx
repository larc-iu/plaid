import React from 'react';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { useMediaOperations } from './useMediaOperations.js';
import { MediaPlayer } from './MediaPlayer.jsx';
import { Timeline } from './Timeline.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { useServerLimits } from '@/hooks/useServerLimits';
import { MediaUpload } from './MediaUpload.jsx';
import { TranscribeDialog } from './TranscribeDialog.jsx';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { DELETE_BUTTON_CLASS } from '@ui/lib/destructive.js';
import { DeleteSegmentsDialog } from './DeleteSegmentsDialog.jsx';
import { t, tx } from '@ui/lib/i18n.js';

// Every panel but the timeline is held to a reading width and centred, so a
// wide window has room beside them where the wheel scrolls the page and not
// the transcript's own box. The timeline keeps the window's width.
const NARROW_PANEL = 'mx-auto w-full max-w-[960px]';

export function DocumentMedia() {
  const { doc, readOnly, canWrite, writeLock, asOf } = useDocumentCtx();
  useDocumentModel(doc);
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  // Use media operations hook
  const mediaOps = useMediaOperations();
  const [searchParams] = useSearchParams();
  // The Tokenize tab, with the rest of the query kept.
  const tokenizeTo = (() => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'tokenize');
    return `?${next}`;
  })();
  const limits = useServerLimits();

  // The transcript's header and footer, made again only when what they show
  // changes, so the transcript (memoized) is not drawn again for nothing.
  const isProcessing = mediaOps.isProcessing;
  const isUploading = mediaOps.isUploading;
  const segmentCount = mediaOps.alignmentTokens.length;
  const headerActions = React.useMemo(
    () =>
      // canWrite, not readOnly: Transcribe carries its own run's progress.
      !canWrite ? null : (
        <>
          <TranscribeDialog mediaOps={mediaOps} readOnly={readOnly} />
          <Button
            variant="outline"
            className={DELETE_BUTTON_CLASS}
            onClick={() => setDeleteOpen(true)}
            disabled={isProcessing || isUploading || !!writeLock || !segmentCount}
          >
            {t('Delete segments')}
          </Button>
        </>
      ),
    [canWrite, mediaOps, readOnly, isProcessing, isUploading, writeLock, segmentCount],
  );
  const footer = React.useMemo(
    () =>
      // Where sentences come from, said where the segments are. A transcript
      // writes every segment onto one line, so the Baseline tab's "Each line
      // becomes a sentence" is not the rule here, and a transcriber who does
      // not scan the Tokenize toolbar carries one sentence of the whole
      // recording into Analyze.
      segmentCount > 0 && canWrite ? (
        <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
          {tx(
            '<link>Split at segments</link>, on the Tokenize tab, makes each of these a sentence.',
            {
              link: (c) => (
                <Link to={tokenizeTo} className="underline underline-offset-4">
                  {c}
                </Link>
              ),
            },
          )}
        </p>
      ) : null,
    [segmentCount, canWrite, tokenizeTo],
  );

  // If no media, show upload interface
  if (!doc.document.mediaUrl) {
    return (
      <div className={`flex flex-col gap-6 ${NARROW_PANEL}`}>
        <MediaUpload
          onUpload={mediaOps.handleMediaUpload}
          onCancel={mediaOps.cancelUpload}
          isUploading={mediaOps.isUploading}
          progress={mediaOps.uploadProgress}
          convertProgress={mediaOps.convertProgress}
          maxBytes={limits?.mediaFileBytes ?? null}
          readOnly={readOnly}
          knownSpeakers={doc.knownSpeakers}
        />
        {/* Timed rows with no recording (from ELAN, say): shown, not edited. */}
        {mediaOps.alignmentTokens.length > 0 && (
          <TranscriptList mediaOps={mediaOps} readOnly playback={false} />
        )}
      </div>
    );
  }

  return (
    // pb-24: room under the transcript for a popover anchored near the bottom
    // of the timeline, which would otherwise have nowhere to open into.
    // data-media-keys: the boxes under here take the tab's seek chords (see
    // useMediaOperations); a box outside it, in a dialog or the assistant,
    // keeps Shift+Arrow for selecting.
    <div className="flex flex-col gap-6 pb-24" data-media-keys="">
      {/* Media Player. Speech detection sits in its header: it acts on the
          recording, and its proposals surface on the timeline and transcript. */}
      <div className={NARROW_PANEL}>
        <MediaPlayer mediaOps={mediaOps} readOnly={readOnly} canWrite={canWrite} past={!!asOf} />
      </div>

      {/* Timeline: the one panel that runs the window's width. */}
      <div className="relative">
        <Timeline mediaOps={mediaOps} readOnly={readOnly} />
      </div>

      {/* Transcript: the segments as rows, for transcribing by ear. Transcribe
          and Clear segments live in its header, beside what they change. */}
      <div className={NARROW_PANEL}>
        <TranscriptList
          mediaOps={mediaOps}
          readOnly={readOnly}
          headerActions={headerActions}
          footer={footer}
        />
        <DeleteSegmentsDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          doc={doc}
          alignmentTokens={mediaOps.alignmentTokens}
        />
      </div>
    </div>
  );
}

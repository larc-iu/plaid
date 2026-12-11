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
import { useFillWindow } from './useFillWindow.js';
import { cn } from '@ui/lib/utils';
import { t, tx } from '@ui/lib/i18n.js';

// The tab is one screen: the player is a row of controls, the timeline runs
// the window's width under it, and the transcript takes the height that is
// left and scrolls inside itself, so the three are in view together. Under
// FILL_FLOOR the page scrolls again rather than squeeze the rows away.
const FILL_FLOOR = 520;

// The transcript is held to a reading width and centred. A video sits beside
// it from 1280 px wide, and above the player row when narrower (MediaPlayer
// puts its element into the slot).
const READING_WIDTH = 'mx-auto w-full max-w-[960px]';
const LAYOUT = cn(
  'grid grid-cols-1 grid-rows-[auto_auto_auto_minmax(0,1fr)]',
  "[grid-template-areas:'video'_'player'_'timeline'_'transcript']",
  'min-[1280px]:grid-cols-[minmax(0,1fr)_auto] min-[1280px]:grid-rows-[auto_auto_minmax(0,1fr)]',
  "min-[1280px]:[grid-template-areas:'player_player'_'timeline_timeline'_'transcript_video']",
);
// Shown only once the player has found a picture in the recording.
const VIDEO_SLOT = cn(
  'hidden has-[video[data-picture]]:block [grid-area:video]',
  'mb-2 min-[1280px]:mb-0 min-[1280px]:ml-4 min-[1280px]:w-[380px] min-[1280px]:self-start',
  // Narrow, a strip above the player as tall as the rows can spare.
  '[&>video]:mx-auto [&>video]:h-[120px] [&>video]:w-auto',
  'min-[1280px]:[&>video]:h-auto min-[1280px]:[&>video]:max-h-full min-[1280px]:[&>video]:w-full',
);

// A press on one of the tab's own buttons, switches or toggles leaves the
// focus where it was, so Space goes on playing and pausing after a click and
// never presses the clicked control again. The keyboard still reaches them by
// Tab. A dialog the tab opens is not in its box and keeps its own behaviour,
// and so does a transcript row, whose buttons act on the row being typed in.
const keepFocusOnPress = (e) => {
  if (e.button !== 0 || !e.currentTarget.contains(e.target)) return;
  if (e.target.closest('[data-segment-id]')) return;
  if (e.target.closest('button, [role="switch"], [role="checkbox"]')) e.preventDefault();
};

export function DocumentMedia() {
  const { doc, readOnly, canWrite, writeLock, asOf } = useDocumentCtx();
  useDocumentModel(doc);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const fill = useFillWindow(FILL_FLOOR);
  // Where the player puts its video element: a box of the layout's own.
  const [videoSlot, setVideoSlot] = React.useState(null);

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

  // The player's run opener and the transcript's header and footer, made
  // again only when what they show changes, so the player and the transcript
  // (memoized) are not drawn again for nothing.
  const isProcessing = mediaOps.isProcessing;
  const isUploading = mediaOps.isUploading;
  const segmentCount = mediaOps.alignmentTokens.length;
  const playerActions = React.useMemo(
    () =>
      // canWrite, not readOnly: Transcribe carries its own run's progress.
      !canWrite ? null : <TranscribeDialog mediaOps={mediaOps} readOnly={readOnly} />,
    [canWrite, mediaOps, readOnly],
  );
  const headerActions = React.useMemo(
    () =>
      !canWrite ? null : (
        <Button
          variant="outline"
          size="sm"
          className={DELETE_BUTTON_CLASS}
          onClick={() => setDeleteOpen(true)}
          disabled={isProcessing || isUploading || !!writeLock || !segmentCount}
        >
          {t('Delete segments')}
        </Button>
      ),
    [canWrite, isProcessing, isUploading, writeLock, segmentCount],
  );
  const footer = React.useMemo(
    () =>
      // Where sentences come from, said where the segments are. A transcript
      // writes every segment onto one line, so the Baseline tab's "Each line
      // becomes a sentence" is not the rule here, and a transcriber who does
      // not scan the Tokenize toolbar carries one sentence of the whole
      // recording into Analyze.
      segmentCount > 0 && canWrite ? (
        <p className="mt-1 truncate text-xs text-muted-foreground">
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
      <div ref={fill} className={cn('flex flex-col gap-3', READING_WIDTH)}>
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
          <div className="min-h-0 flex-1">
            <TranscriptList mediaOps={mediaOps} readOnly playback={false} />
          </div>
        )}
      </div>
    );
  }

  return (
    // data-media-keys: the boxes under here take the tab's seek chords (see
    // useMediaOperations); a box outside it, in a dialog or the assistant,
    // keeps Shift+Arrow for selecting.
    <div ref={fill} className={LAYOUT} data-media-keys="" onMouseDown={keepFocusOnPress}>
      <div ref={setVideoSlot} data-media-video="" className={VIDEO_SLOT} />

      {/* The player: one row of controls. Speech detection and Transcribe
          sit at its end: they act on the recording, and what they make
          shows on the timeline and in the transcript. */}
      <div className="mb-2 [grid-area:player]">
        <MediaPlayer
          mediaOps={mediaOps}
          readOnly={readOnly}
          canWrite={canWrite}
          past={!!asOf}
          videoSlot={videoSlot}
          actions={playerActions}
        />
      </div>

      {/* Timeline: the one panel that runs the window's width. */}
      <div className="relative mb-2 [grid-area:timeline]">
        <Timeline mediaOps={mediaOps} readOnly={readOnly} />
      </div>

      {/* Transcript: the segments as rows, for transcribing by ear. Delete
          segments lives in its header, beside what it changes. */}
      <div className={cn('min-h-0 [grid-area:transcript]', READING_WIDTH)}>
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

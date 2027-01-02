import React from 'react';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { useMediaOperations } from './useMediaOperations.js';
import { useSoundView } from './useSoundView.js';
import { MediaPlayer } from './MediaPlayer.jsx';
import { AlignView } from './align/AlignView.jsx';
import { Timeline } from './Timeline.jsx';
import { TranscriptList } from './TranscriptList.jsx';
import { useServerLimits } from '@/hooks/useServerLimits';
import { MediaUpload } from './MediaUpload.jsx';
import { TranscribeDialog } from './TranscribeDialog.jsx';
import { useLocation } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { DELETE_BUTTON_CLASS } from '@ui/lib/destructive.js';
import { DeleteSegmentsDialog } from './DeleteSegmentsDialog.jsx';
import { useFillWindow } from './useFillWindow.js';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';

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

// The two views of the recording, in the address (`?view=`): the transcript
// under the timeline, and one segment with its words at their times. Which
// segment is Align's own (`?segment=`).
const VIEWS = ['transcript', 'align'];
const VIEW_CLEARS = ['segment'];

// A press on one of the tab's own buttons, links, switches or toggles leaves
// the focus where it was, so Space goes on playing and pausing after a click
// and never presses the clicked control again, nor do Enter and the arrows act
// on a link or on Transcript | Align. The keyboard still reaches them by
// Tab. A dialog the tab opens is not in its box and keeps its own behaviour,
// and so does a transcript row, whose buttons act on the row being typed in.
// Any press in the tab takes the focus off the document's own tabs, which
// would go on taking the arrows.
const keepFocusOnPress = (e) => {
  if (e.button !== 0 || !e.currentTarget.contains(e.target)) return;
  const held = document.activeElement;
  if (held?.getAttribute('role') === 'tab' && !e.currentTarget.contains(held)) held.blur();
  if (e.target.closest('[data-segment-id]')) return;
  if (e.target.closest('a, button, [role="switch"], [role="checkbox"]')) e.preventDefault();
};

export function DocumentMedia() {
  const { doc, readOnly, canWrite, writeLock, asOf } = useDocumentCtx();
  useDocumentModel(doc);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const fill = useFillWindow(FILL_FLOOR);
  // Where the player puts its video element: a box of the layout's own.
  const [videoSlot, setVideoSlot] = React.useState(null);

  const [view, setView, viewHref] = useTabParam(VIEWS, 'transcript', {
    param: 'view',
    clears: VIEW_CLEARS,
  });
  const { pathname } = useLocation();

  // Use media operations hook
  const mediaOps = useMediaOperations({ transcriptKeys: view === 'transcript' });
  const sound = useSoundView(mediaOps, view);
  const limits = useServerLimits();

  // The player's run opener and the transcript's header, made
  // again only when what they show changes, so the player and the transcript
  // (memoized) are not drawn again for nothing.
  const isProcessing = mediaOps.isProcessing;
  const isUploading = mediaOps.isUploading;
  const segmentCount = mediaOps.alignmentTokens.length;
  const proposalCount = mediaOps.vad?.proposals?.length ?? 0;
  const playerActions = React.useMemo(
    () =>
      // canWrite, not readOnly: the opener survives the lock its own run
      // takes, and speech detection alone runs while another run holds the
      // document.
      !canWrite ? null : <TranscribeDialog mediaOps={mediaOps} />,
    [canWrite, mediaOps],
  );
  const viewSwitch = React.useMemo(
    () => (
      <Tabs value={view} onValueChange={setView} className="mr-1 shrink-0">
        <TabsList aria-label={t('View')}>
          <TabsTrigger value="transcript" to={viewHref(pathname, 'transcript')}>
            {t('Transcript')}
          </TabsTrigger>
          <TabsTrigger value="align" to={viewHref(pathname, 'align')}>
            {t('Align')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
    ),
    [view, setView, viewHref, pathname],
  );
  const headerActions = React.useMemo(
    () =>
      !canWrite ? null : (
        <Button
          variant="outline"
          size="sm"
          className={DELETE_BUTTON_CLASS}
          onClick={() => setDeleteOpen(true)}
          disabled={isProcessing || isUploading || !!writeLock || !(segmentCount || proposalCount)}
        >
          {t('Delete segments')}
        </Button>
      ),
    [canWrite, isProcessing, isUploading, writeLock, segmentCount, proposalCount],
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

      {/* The player: one row of controls. Transcribe sits at its end: it
          acts on the recording, and what it makes shows on the timeline
          and in the transcript. The row is pinned:
          in a window too short for the tab the page scrolls, and the row
          stays at the window's top over what scrolls under it. */}
      <div data-media-player="" className="sticky top-0 z-20 bg-background pb-2 [grid-area:player]">
        <MediaPlayer
          mediaOps={mediaOps}
          readOnly={readOnly}
          past={!!asOf}
          videoSlot={videoSlot}
          leading={viewSwitch}
          actions={playerActions}
        />
      </div>

      {view === 'align' ? (
        <div className="min-h-0 [grid-column:transcript] [grid-row:timeline-start/transcript-end]">
          <AlignView mediaOps={mediaOps} sound={sound} readOnly={readOnly} />
        </div>
      ) : (
        <>
          {/* Timeline: the one panel that runs the window's width. */}
          <div className="relative mb-2 [grid-area:timeline]">
            <Timeline mediaOps={mediaOps} sound={sound} readOnly={readOnly} />
          </div>

          {/* Transcript: the segments as rows, for transcribing by ear. Delete
          segments lives in its header, beside what it changes. */}
          <div className={cn('min-h-0 [grid-area:transcript]', READING_WIDTH)}>
            <TranscriptList mediaOps={mediaOps} readOnly={readOnly} headerActions={headerActions} />
            <DeleteSegmentsDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              doc={doc}
              alignmentTokens={mediaOps.alignmentTokens}
              proposals={mediaOps.vad?.proposals}
              onDiscardProposals={mediaOps.vad?.clear}
              detecting={mediaOps.vad?.status === 'running'}
            />
          </div>
        </>
      )}
    </div>
  );
}

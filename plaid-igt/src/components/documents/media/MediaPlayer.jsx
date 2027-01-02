import { memo, useState, useRef, useCallback, useDeferredValue, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@ui/components/ui/button';
import { Slider } from '@ui/components/ui/slider';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from '@ui/components/ui/tooltip';
import { cn } from '@ui/lib/utils';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { Play, Pause, Rewind, FastForward, Volume2, Trash2, Repeat } from 'lucide-react';
import { formatTime } from '@/domain/media/formatTime.js';
import { MediaHelpPopover } from './MediaHelp.jsx';
import { ChannelList } from './ChannelList.jsx';
import { PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX, PLAYBACK_RATE_STEP } from './useMediaOperations.js';
import { useClockTime, useRunningTime } from './playbackClock.js';
import { t } from '@ui/lib/i18n.js';

// MediaError codes, named here since jsdom has no MediaError.
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;

// The seek bar reads the clock itself, so it is the only thing that re-renders
// as the recording plays. While playing it is drawn again only when the thumb
// would move by a 2000th of the bar, under a pixel on any screen, not on every
// frame: a Radix slider drawn sixty times a second was a third of the main
// thread. While it is paused, or has the focus, it holds the exact time: an
// arrow key steps from the value the slider holds, and a rounded one stuck the
// arrows on a recording longer than 2000 seconds.
const SEEK_BAR_STEPS = 2000;
export const SeekBar = ({ clock, max, onSeek, disabled, playing = false }) => {
  const [focused, setFocused] = useState(false);
  const running = playing && !focused;
  const time = useClockTime(clock, running && max > 0 ? max / SEEK_BAR_STEPS : 0);
  // On a slow machine one drawing of the slider takes a whole frame, and at
  // one every frame nothing of a lower priority was ever drawn: another tab
  // clicked while the recording played did not open. Deferred, the slider
  // waits for that instead, and this component alone is drawn every frame.
  const deferred = useDeferredValue(time);
  return (
    <SeekSlider
      time={running ? deferred : time}
      max={max}
      onSeek={onSeek}
      onFocusChange={setFocused}
      disabled={disabled}
    />
  );
};

const SeekSlider = memo(function SeekSlider({ time, max, onSeek, onFocusChange, disabled }) {
  return (
    <Slider
      value={[time || 0]}
      max={max}
      onValueChange={([v]) => onSeek(v)}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
      disabled={disabled}
      className="flex-1"
      aria-label={t('Playback position')}
    />
  );
});

// Where playback is, as text. Its digits redraw a few times a second while the
// recording plays, and only they do: the player around them does not.
const RunningTime = ({ clock, playing }) => {
  const time = useRunningTime(clock, playing);
  return (
    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {formatTime(time || 0)}
    </span>
  );
};

// `past`: the document is shown as of an earlier time. History keeps no
// recording, so the one drawn and played here is the one the document has now.
// `videoSlot`: where a picture goes (see below). `leading`: what stands before
// the transport. `actions`: openers of runs on
// the recording that the tab supplies, at the end of the row.
export const MediaPlayer = memo(function MediaPlayer({
  mediaOps,
  readOnly = false,
  past = false,
  videoSlot,
  leading = null,
  actions = null,
}) {
  // Destructure what we need from mediaOps
  const {
    authenticatedMediaUrl: mediaUrl,
    isLoadingMedia,
    mediaLoadError,
    lengthMismatch,
    clock,
    duration,
    isPlaying,
    volume,
    handleTimeUpdate: onTimeUpdate,
    handleDurationChange: onDurationChange,
    handlePlayingChange: onPlayingChange,
    handleVolumeChange: onVolumeChange,
    setMediaElement: onMediaElementReady,
    mediaReady: ready,
    mediaSwapping: swapping = false,
    handleMediaLoaded: onMediaLoaded,
    handleSeek: onSeek,
    handleDeleteMedia: onDeleteMedia,
    playbackRate,
    handlePlaybackRateChange: onPlaybackRateChange,
    loopSegment,
    setLoopSegment,
  } = mediaOps;

  const mediaRef = useRef(null);
  // `{message, retry}`: what went wrong with the element, and whether a new
  // link could cure it (anything but a file that does not decode).
  const [mediaError, setMediaError] = useState(null);
  // A new link or a new recording starts with no error of the old one's.
  useEffect(() => setMediaError(null), [mediaUrl]);
  // 'unknown' until loadedmetadata tells us whether the file has a picture: an
  // audio-only file must never show the big black video box (it used to,
  // because the default was 'video' and the box only hid once metadata said
  // otherwise — and stayed if the file never loaded).
  const [mediaType, setMediaType] = useState('unknown');
  // The element gets its link a moment after the tab opens (see
  // useMediaOperations), and a skip or a seek made before it has read the
  // recording's metadata is lost: the element is at 0 with no duration, and
  // stays there once the metadata lands. So the transport
  // waits until this URL's metadata has loaded (`ready`, kept by the hook, which
  // gates the keys and the transcript rows the same way), and again for a new
  // file.
  // A WebM from MediaRecorder carries no duration, and the element reports
  // Infinity at loadedmetadata. A seek past the end makes it read the file to
  // its end and learn the real one, which arrives as a durationchange. While
  // that runs the file is not loaded yet, so nothing seeks or plays it.
  const findingEndRef = useRef(false);
  const reportDuration = (element) => {
    const d = element.duration;
    if (!Number.isFinite(d) || d <= 0) return false;
    onDurationChange?.(d);
    return true;
  };
  const endFound = (element) => {
    if (!findingEndRef.current) return;
    findingEndRef.current = false;
    element.currentTime = 0;
    onMediaLoaded?.(mediaUrl);
  };

  // Hand the element to the tab as a ref callback rather than from an effect.
  // An effect runs after the render that mounted the element, and whatever it
  // tells the tab arrives too late for that render: the timeline drew its
  // first frame with no element at all. A ref callback runs at commit, and
  // runs again with null when the element goes.
  const attachMedia = useCallback(
    (element) => {
      mediaRef.current = element;
      onMediaElementReady?.(element);
    },
    [onMediaElementReady],
  );

  const togglePlayback = async () => {
    // While the element takes another source of the recording, the tab keeps
    // what is asked for until it has loaded.
    if (mediaOps.keepWhileSwapping?.()) return;
    if (mediaRef.current) {
      try {
        // The element, not `isPlaying`, which is drawn after its events.
        if (!mediaRef.current.paused) {
          mediaRef.current.pause();
        } else {
          await mediaRef.current.play();
        }
        setMediaError(null);
      } catch (error) {
        // Two of the three ways `play()` rejects say nothing about the file.
        // An AbortError is a seek or a pause landing on top of the play, which
        // happens whenever a segment is played from a row, and a NotAllowedError
        // is the browser's autoplay policy. Neither is a codec, and the banner
        // they used to raise is sticky: it stayed over a recording that was
        // playing.
        if (error?.name === 'AbortError' || error?.name === 'NotAllowedError') return;
        console.error('Media playback error:', error);
        setMediaError({
          message: t('This browser cannot play this format. Use MP4, WebM, MP3, or WAV.'),
          retry: false,
        });
      }
    }
  };

  const seekTo = (time) => {
    if (mediaRef.current) {
      mediaRef.current.currentTime = time; // a seek never pauses
      onTimeUpdate && onTimeUpdate(time); // Update state immediately
      onSeek && onSeek(time); // Notify parent of seek
    }
  };

  const skipTime = (seconds) => {
    if (mediaRef.current) {
      const newTime = Math.max(0, Math.min(duration, mediaRef.current.currentTime + seconds));
      mediaRef.current.currentTime = newTime; // a skip never pauses
      onTimeUpdate && onTimeUpdate(newTime); // Update state immediately
      onSeek && onSeek(newTime); // Notify parent of seek
    }
  };

  // The element plays audio as well as video. A picture shows in the layout's
  // own slot (`videoSlot`), beside the transcript on a wide window. Without a
  // slot (`undefined`) it shows here, and while the slot is not yet mounted
  // (`null`) it waits for it rather than mount twice and load twice.
  const element = (
    <video
      ref={attachMedia}
      src={mediaUrl}
      controls={false} // We provide custom controls
      data-picture={mediaType === 'video' ? '' : undefined}
      className="block w-full rounded-lg bg-black"
      style={{
        maxHeight: videoSlot ? undefined : '400px',
        display: mediaType === 'video' ? 'block' : 'none',
      }}
      // Playing once the sound moves, not when it is asked for: `play` comes
      // at once, also when the element has yet to fetch what it plays, and the
      // buttons said Pause over silence for as long as that took.
      onPlaying={() => {
        onPlayingChange && onPlayingChange(true);
      }}
      onPause={() => {
        onPlayingChange && onPlayingChange(false);
      }}
      onDurationChange={(e) => {
        if (reportDuration(e.target)) endFound(e.target);
      }}
      onSeeked={(e) => {
        // The seek past the end landed without a durationchange: what
        // the element has now is all there is to know.
        reportDuration(e.target);
        endFound(e.target);
      }}
      onLoadedMetadata={(e) => {
        findingEndRef.current = false;
        if (!reportDuration(e.target) && e.target.duration === Infinity) {
          findingEndRef.current = true;
          e.target.currentTime = Number.MAX_SAFE_INTEGER;
        } else {
          onMediaLoaded?.(mediaUrl);
        }

        // Detect if this is actually a video or just audio
        const video = e.target;
        if (video.videoWidth === 0 || video.videoHeight === 0) {
          setMediaType('audio');
        } else {
          setMediaType('video');
        }

        // Ensure parent gets the media element reference
        if (onMediaElementReady) {
          onMediaElementReady(e.target);
        }
      }}
      onError={(e) => {
        // A link stops working when it expires or the session ends. The
        // element says only that it failed, so a new link is tried once
        // before the failure is put down to the file.
        const code = e.currentTarget.error?.code;
        if (mediaOps.relinkMedia?.(code)) return;
        console.error('Media error:', e);
        setMediaError(
          code === MEDIA_ERR_NETWORK
            ? { message: t('The recording stopped loading.'), retry: true }
            : {
                message: t('Failed to load media. This format may not be supported.'),
                retry: code !== MEDIA_ERR_DECODE,
              },
        );
      }}
      // On the link, the header and a few seconds, then nothing until a play
      // or a seek. With `auto` Chrome read the whole of a small recording
      // through the link at the same time as the whole-file read
      // (useMediaOperations), so on a slow line the file came down twice at
      // once and the waveform of a compressed recording, which waits for that
      // read, took twice as long (an MP3 of 1.6 MB at 1.5 Mbit/s: 19 s,
      // against 11 s read once). The file itself, once here (a blob: URL),
      // is in memory and read whole as before: with `metadata` the element
      // left its read of it open, and it was cut off as a failed request.
      preload={mediaUrl?.startsWith('blob:') ? 'auto' : 'metadata'}
    />
  );

  const iconButton = (label, Icon, onClick, extra = {}) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={onClick}
          disabled={!ready}
          aria-label={label}
          {...extra}
        >
          <Icon className="h-4 w-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );

  return (
    <TooltipProvider>
      {videoSlot === undefined ? element : videoSlot ? createPortal(element, videoSlot) : null}
      {/* One row: the transport, where playback is on the seek bar, speed and
          volume, then what acts on the recording as a whole. It wraps on a
          narrow window rather than drop anything. */}
      <div
        className="flex min-h-12 flex-wrap items-center gap-x-1 gap-y-1 rounded-lg border bg-card px-2 py-1"
        data-player=""
      >
        {leading}
        {iconButton(t('Skip back 5 seconds'), Rewind, () => skipTime(-5))}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              className="h-9 w-9 shrink-0 rounded-full"
              onClick={togglePlayback}
              disabled={!ready && !swapping}
              aria-label={isPlaying ? t('Pause') : t('Play')}
            >
              {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{isPlaying ? t('Pause') : t('Play')}</TooltipContent>
        </Tooltip>
        {iconButton(t('Skip forward 5 seconds'), FastForward, () => skipTime(5))}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={loopSegment ? 'secondary' : 'ghost'}
              size="icon"
              className={cn('h-8 w-8 shrink-0', loopSegment && 'text-primary')}
              onClick={() => setLoopSegment(!loopSegment)}
              aria-label={t('Loop segment')}
              aria-pressed={!!loopSegment}
            >
              <Repeat className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{loopSegment ? t('Loop segment: on') : t('Loop segment')}</TooltipContent>
        </Tooltip>

        {/* Where playback is, the seek bar, and how long the recording is. */}
        <div className="flex min-w-[12rem] flex-1 items-center gap-2 px-2">
          <RunningTime clock={clock} playing={isPlaying} />
          <SeekBar
            clock={mediaOps.clock}
            max={duration || 100}
            onSeek={seekTo}
            disabled={!ready}
            playing={isPlaying}
          />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatTime(duration || 0)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <span className="sr-only">{t('Speed')}</span>
          <Slider
            value={[playbackRate ?? 1]}
            min={PLAYBACK_RATE_MIN}
            max={PLAYBACK_RATE_MAX}
            step={PLAYBACK_RATE_STEP}
            onValueChange={([v]) => onPlaybackRateChange(v)}
            className="w-[88px]"
            aria-label={t('Playback speed')}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="w-11 text-right text-xs tabular-nums text-foreground hover:text-primary"
                onClick={() => onPlaybackRateChange(1)}
                aria-label={t('Reset speed')}
              >
                {(playbackRate ?? 1).toFixed(2)}×
              </button>
            </TooltipTrigger>
            <TooltipContent>{t('Reset to 1×')}</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex shrink-0 items-center gap-1 pl-2">
          <Volume2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Slider
            value={[volume]}
            onValueChange={([v]) => onVolumeChange(v)}
            min={0}
            max={1}
            step={0.1}
            className="w-[72px]"
            aria-label={t('Volume')}
          />
        </div>

        {mediaUrl && (
          <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
            {actions}
            <MediaHelpPopover />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={onDeleteMedia}
                  disabled={readOnly}
                  aria-label={t('Delete media file')}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('Delete media file')}</TooltipContent>
            </Tooltip>
          </div>
        )}
      </div>

      {/* What the row cannot hold: which recording a past version plays, the
          link or the element failing, and the wait for the link. */}
      {past && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('The document’s current recording')}
        </p>
      )}
      {/* Media error. `mediaLoadError` is the request for the media link
          failing; `mediaError` is the element failing to read or play
          what the link gave it, after a new link was tried. */}
      {(mediaLoadError || mediaError) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2">
          <p className="text-sm font-medium text-destructive">{t('Playback error')}</p>
          <p className="text-sm text-muted-foreground">
            {mediaLoadError
              ? t('Failed to load media: {error}', { error: mediaLoadError })
              : mediaError.message}
          </p>
          {/* A link refused while signed out works again once signed
              back in, a dropped connection once it is back, and nothing
              else would ask for it. A file that does not decode would
              fail the same way. */}
          {(mediaLoadError || mediaError.retry) && mediaOps.retryMedia && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setMediaError(null);
                mediaOps.retryMedia();
              }}
            >
              {t('Try again')}
            </Button>
          )}
        </div>
      )}
      {/* A recording whose sound and length disagree plays on a clock that
          is not the sound's (soundLength.js). It still plays, so this is a
          fact, not an alarm, for whoever can upload it again. A video's
          length is its picture's, which its sound may be shorter than. */}
      {lengthMismatch && !readOnly && mediaType === 'audio' && (
        <Notice tone="info" className="mt-2" data-length-mismatch="">
          {t(
            'The recording has {sound} of sound, but its timeline runs to {length}. Convert the file to MP3 or PCM WAV and upload it again.',
            {
              sound: formatTime(lengthMismatch.sound),
              length: formatTime(lengthMismatch.length),
            },
          )}
        </Notice>
      )}
      {/* Until the link arrives the player is inert, so say so. */}
      {isLoadingMedia && (
        <p className="mt-1 text-xs text-muted-foreground">{t('Loading media…')}</p>
      )}

      {/* The channels of a recording with a speaker per channel: the
          speaker on each, Mute and Solo. Only when the document says its
          channels are speakers (channelSpeakers), never for a recording
          uploaded plainly, whatever its channel count. */}
      {mediaOps.channelCount >= 2 && mediaOps.channelSpeakers && (
        <div className="mt-2">
          <ChannelList
            count={mediaOps.channelCount}
            speakers={mediaOps.channelSpeakers}
            knownSpeakers={mediaOps.doc?.knownSpeakers ?? []}
            muted={mediaOps.channelMix?.muted}
            solo={mediaOps.channelMix?.solo}
            onToggleMute={mediaOps.toggleChannelMute}
            onToggleSolo={mediaOps.toggleChannelSolo}
            onSpeakerChange={mediaOps.setChannelSpeaker}
            onRemove={mediaOps.removeChannelSpeakers}
            readOnly={readOnly}
          />
        </div>
      )}
    </TooltipProvider>
  );
});

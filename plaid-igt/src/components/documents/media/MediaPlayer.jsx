import { memo, useState, useRef, useCallback, useEffect } from 'react';
import { Button } from '@ui/components/ui/button';
import { Slider } from '@ui/components/ui/slider';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from '@ui/components/ui/tooltip';
import { cn } from '@ui/lib/utils';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Rewind,
  FastForward,
  Volume2,
  Trash2,
  Repeat,
} from 'lucide-react';
import { formatTime } from './formatTime.js';
import { MediaHelp, MediaHelpButton } from './MediaHelp.jsx';
import { VadDetection } from './VadDetection.jsx';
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
  const time = useClockTime(clock, playing && !focused && max > 0 ? max / SEEK_BAR_STEPS : 0);
  return (
    <Slider
      value={[time || 0]}
      max={max}
      onValueChange={([v]) => onSeek(v)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      disabled={disabled}
      className="flex-1"
    />
  );
};

// Where playback is, as text. Its digits redraw a few times a second while the
// recording plays, and only they do: the player around them does not.
const RunningTime = ({ clock, playing }) => {
  const time = useRunningTime(clock, playing);
  return <span className="text-sm text-muted-foreground">{formatTime(time || 0)}</span>;
};

// `past`: the document is shown as of an earlier time. History keeps no
// recording, so the one drawn and played here is the one the document has now.
export const MediaPlayer = memo(function MediaPlayer({
  mediaOps,
  readOnly = false,
  canWrite = false,
  past = false,
}) {
  // Destructure what we need from mediaOps
  const {
    authenticatedMediaUrl: mediaUrl,
    isLoadingMedia,
    mediaLoadError,
    clock,
    duration,
    isPlaying,
    volume,
    handleTimeUpdate: onTimeUpdate,
    handleDurationChange: onDurationChange,
    handlePlayingChange: onPlayingChange,
    handleVolumeChange: onVolumeChange,
    handleSkipToBeginning: onSkipToBeginning,
    handleSkipToEnd: onSkipToEnd,
    setMediaElement: onMediaElementReady,
    mediaReady: ready,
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
  const [helpOpen, setHelpOpen] = useState(false);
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

  return (
    <TooltipProvider>
      <div className="rounded-lg border bg-card p-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">{t('Recording')}</h3>
            <MediaHelpButton open={helpOpen} onToggle={() => setHelpOpen((v) => !v)} />
            {past && (
              <span className="text-xs text-muted-foreground">
                {t('The document’s current recording')}
              </span>
            )}
          </div>
          {mediaUrl && (
            <div className="flex items-center gap-2">
              {/* Detection writes nothing, so it stays available even while
                  another run holds the document's write lock. */}
              <VadDetection
                mediaOps={mediaOps}
                readOnly={!canWrite}
                disabled={mediaOps.isLoadingMedia || !mediaOps.mediaBlob}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9"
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

        <div className="flex flex-col gap-4">
          {helpOpen && <MediaHelp />}

          {/* Media error. `mediaLoadError` is the request for the media link
              failing; `mediaError` is the element failing to read or play
              what the link gave it, after a new link was tried. */}
          {(mediaLoadError || mediaError) && (
            <div className="rounded-md border border-destructive/50 bg-destructive/5 p-3">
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
                  className="mt-2"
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

          {/* Until the link arrives the player is inert, so say so. */}
          {isLoadingMedia && <p className="text-sm text-muted-foreground">{t('Loading media…')}</p>}

          {/* Media Element - Use video element for everything since it can play both video and audio */}
          <video
            ref={attachMedia}
            src={mediaUrl}
            controls={false} // We provide custom controls
            style={{
              width: '100%',
              maxHeight: '400px',
              backgroundColor: '#000',
              borderRadius: '8px',
              display: mediaType === 'video' ? 'block' : 'none',
            }}
            onPlay={() => {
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
            preload="auto"
          />

          {/* Transport Controls */}
          <div className="flex items-center justify-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10"
                  onClick={onSkipToBeginning}
                  disabled={!ready}
                  aria-label={t('Skip to beginning')}
                >
                  <SkipBack className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('Skip to beginning')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10"
                  onClick={() => skipTime(-5)}
                  disabled={!ready}
                  aria-label={t('Skip back 5 seconds')}
                >
                  <Rewind className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('Skip back 5 seconds')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  className="h-12 w-12"
                  onClick={togglePlayback}
                  disabled={!ready}
                  aria-label={isPlaying ? t('Pause') : t('Play')}
                >
                  {isPlaying ? <Pause className="h-6 w-6" /> : <Play className="h-6 w-6" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{isPlaying ? t('Pause') : t('Play')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10"
                  onClick={() => skipTime(5)}
                  disabled={!ready}
                  aria-label={t('Skip forward 5 seconds')}
                >
                  <FastForward className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('Skip forward 5 seconds')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10"
                  onClick={onSkipToEnd}
                  disabled={!ready}
                  aria-label={t('Skip to end')}
                >
                  <SkipForward className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('Skip to end')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={loopSegment ? 'secondary' : 'ghost'}
                  size="icon"
                  className={cn('ml-2 h-10 w-10', loopSegment && 'text-primary')}
                  onClick={() => setLoopSegment(!loopSegment)}
                  aria-label={t('Loop segment')}
                  aria-pressed={!!loopSegment}
                >
                  <Repeat className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {loopSegment ? t('Loop segment: on') : t('Loop segment')}
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Time Display and Seek Bar */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-1">
              <RunningTime clock={clock} playing={isPlaying} />
              <span className="text-sm text-muted-foreground">{formatTime(duration || 0)}</span>
            </div>

            <SeekBar
              clock={mediaOps.clock}
              max={duration || 100}
              onSeek={seekTo}
              disabled={!ready}
              playing={isPlaying}
            />
          </div>

          {/* The channels of a recording with a speaker per channel: the
              speaker on each, Mute and Solo. Only when the document says its
              channels are speakers (channelSpeakers), never for a recording
              uploaded plainly, whatever its channel count. */}
          {mediaOps.channelCount >= 2 && mediaOps.channelSpeakers && (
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
          )}

          {/* Speed on the left, volume on the right: volume is where players
              keep it, and the speed slider must not sit in its place. */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">{t('Speed')}</span>
              <Slider
                value={[playbackRate ?? 1]}
                min={PLAYBACK_RATE_MIN}
                max={PLAYBACK_RATE_MAX}
                step={PLAYBACK_RATE_STEP}
                onValueChange={([v]) => onPlaybackRateChange(v)}
                className="w-[160px]"
                aria-label={t('Playback speed')}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="w-14 text-right text-sm tabular-nums text-foreground hover:text-primary"
                    onClick={() => onPlaybackRateChange(1)}
                    aria-label={t('Reset speed')}
                  >
                    {(playbackRate ?? 1).toFixed(2)}×
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t('Reset to 1×')}</TooltipContent>
              </Tooltip>
            </div>
            <div className="flex items-center gap-2">
              <Volume2 className="h-4 w-4" />
              <Slider
                value={[volume]}
                onValueChange={([v]) => onVolumeChange(v)}
                min={0}
                max={1}
                step={0.1}
                className="w-[150px]"
                aria-label={t('Volume')}
              />
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
});

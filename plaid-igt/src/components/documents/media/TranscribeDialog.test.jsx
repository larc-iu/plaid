import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { TranscribeDialog } from './TranscribeDialog.jsx';

// What the dialog hands the shared run dialog: Run waits while speech
// detection runs, the built-in in this tab as well as a service, since the
// proposals it would send are being replaced.
const seen = [];
vi.mock('@ui/components/services/ServiceSpotDialog.jsx', () => ({
  ServiceSpotDialog: (props) => {
    seen.push(props);
    return null;
  },
}));
vi.mock('../contexts/DocumentContext.jsx', () => ({
  useDocumentCtx: () => ({ writeLock: null }),
}));

const SERVICE = { serviceId: 'asr', extras: { tasks: ['transcribe'], regions: true } };
const mediaOps = (over = {}) => ({
  transcribeSpot: { service: SERVICE },
  handleTranscribe: vi.fn(),
  isUploading: false,
  isProcessing: false,
  channelSpeakers: null,
  channelCount: 1,
  vad: { status: 'ready', proposals: [{ id: 'p', timeBegin: 1, timeEnd: 2 }] },
  ...over,
});
let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
const shown = async (ops) => {
  await view?.unmount();
  seen.length = 0;
  view = await renderComponent(<TranscribeDialog mediaOps={ops} />);
  return seen.at(-1);
};

describe('TranscribeDialog', async () => {
  it('runs when nothing else does, and counts the proposals it fills', async () => {
    const props = await shown(mediaOps());
    expect(props.blocked).toBe(false);
    expect(props.blockedHint).toBeNull();
    expect(props.description).toBe('Text is written into the 1 proposed segment.');
  });

  it('waits while the built-in detector runs, and says why', async () => {
    const props = await shown(mediaOps({ vad: { status: 'running', proposals: [] } }));
    expect(props.blocked).toBe(true);
    expect(props.blockedHint).toBe('Speech detection is running. One run at a time on a document.');
  });

  it('launches through onLaunch with the chosen channels, and answers what the run answers', async () => {
    const ops = mediaOps({
      handleTranscribe: vi.fn(async () => 'Whisper is not running on this project.'),
    });
    const props = await shown(ops);
    expect(props.onRun).toBeUndefined();
    expect(await props.onLaunch()).toBe('Whisper is not running on this project.');
    expect(ops.handleTranscribe).toHaveBeenCalledTimes(1);
  });

  it('waits while a detection service runs', async () => {
    expect((await shown(mediaOps({ isProcessing: true }))).blocked).toBe(true);
  });
});

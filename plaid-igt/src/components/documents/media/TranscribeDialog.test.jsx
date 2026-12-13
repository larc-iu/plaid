// The Media tab's one run dialog. Its Method lists the transcription services
// and "Proposed segments only". A service that takes proposed segments is
// offered "Detect speech first", on when it asks for it, and a service that
// segments for itself is offered nothing. Detection's own method shows when
// detection runs. Proposed segments only is the old Speech detection dialog:
// Discard only when a run left something to throw away, Detect starts fresh,
// and the dialog closes once the run has started, or stays open with why.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { TranscribeDialog } from './TranscribeDialog.jsx';

let writeLock = null;
vi.mock('../contexts/DocumentContext.jsx', () => ({
  useDocumentCtx: () => ({ writeLock }),
}));

const SELF = { serviceId: 'self', serviceName: 'Self ASR', extras: { tasks: ['transcribe'] } };
const REGIONS = {
  serviceId: 'regions',
  serviceName: 'Regions ASR',
  extras: { tasks: ['transcribe'], regions: true },
};
const ASKS = {
  serviceId: 'asks',
  serviceName: 'Asks ASR',
  extras: { tasks: ['transcribe'], regions: true, detectSpeechFirst: true },
};
const params = () => ({
  schema: [],
  errors: {},
  values: {},
  setParam: vi.fn(),
  isDirty: false,
  reset: vi.fn(),
  disarm: vi.fn(),
});
// A spot on `service`, or on the built-in "Proposed segments only" when null.
const transcribeSpot = (service) => ({
  options: [
    ...(service ? [{ value: `service:${service.serviceId}`, label: service.serviceName }] : []),
    { value: 'builtin:proposed-segments', label: 'Proposed segments only', builtin: {} },
  ],
  selection: service ? `service:${service.serviceId}` : 'builtin:proposed-segments',
  choose: vi.fn(),
  service,
  builtin: service ? null : { description: 'Speech detection proposes segments, with no text.' },
  isBuiltin: !service,
  params: params(),
  fields: null,
});
const detectSpot = {
  options: [{ value: 'builtin:silero', label: 'Default', builtin: { description: 'Silero' } }],
  selection: 'builtin:silero',
  choose: vi.fn(),
  service: null,
  builtin: { description: 'Silero' },
  isBuiltin: true,
  params: params(),
  fields: null,
};
const mediaOps = ({ service = null, vad = {}, ...over } = {}) => ({
  transcribeSpot: transcribeSpot(service),
  detectSpot,
  handleTranscribe: vi.fn(async () => null),
  handleDetectSpeech: vi.fn(async () => null),
  showTranscribeRun: vi.fn(),
  isUploading: false,
  isProcessing: false,
  isLoadingMedia: false,
  authenticatedMediaUrl: 'blob:recording',
  channelSpeakers: null,
  channelCount: 1,
  vad: {
    proposals: [],
    status: 'idle',
    error: null,
    cancel: vi.fn(),
    clear: vi.fn(),
    ...vad,
  },
  ...over,
});

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
  writeLock = null;
});
const opener = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Speech-to-text');
const dialog = () => document.querySelector('[role="dialog"]');
const button = (text) =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const box = () => dialog().querySelector('input[type="checkbox"]');
const open = async (ops) => {
  view = await renderComponent(<TranscribeDialog mediaOps={ops} />);
  await view.step(() => opener().click());
  return ops;
};

describe('the method', () => {
  it('a service that segments for itself is offered no detection', async () => {
    await open(mediaOps({ service: SELF }));
    expect(box()).toBe(null);
    expect(dialog().textContent).not.toContain('Speech detection');
    expect(dialog().textContent).toContain('Segments and their text are written to this document.');
  });

  it('a service that takes proposed segments is offered detection, off unless it asks', async () => {
    await open(mediaOps({ service: REGIONS }));
    expect(box().checked).toBe(false);
    expect(dialog().textContent).toContain('Detect speech first');
    expect(dialog().textContent).not.toContain('Silero');
    await view.step(() => box().click());
    expect(box().checked).toBe(true);
    // Detection's own method and options, under the box.
    expect(dialog().textContent).toContain('Speech detection');
    expect(dialog().textContent).toContain('Silero');
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes.',
    );
  });

  it('a service that asks for detection first starts with the box on, and the run detects first', async () => {
    const ops = await open(mediaOps({ service: ASKS }));
    expect(box().checked).toBe(true);
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
    expect(dialog()).toBe(null);
  });

  // Detection would replace the proposals on the document, hand edits and
  // all, so with some there the box starts off even for a service that asks.
  it('with proposals on the document the box starts off, and the proposals are filled', async () => {
    const ops = await open(
      mediaOps({ service: ASKS, vad: { proposals: [{ id: 'p', timeBegin: 1, timeEnd: 2 }] } }),
    );
    expect(box().checked).toBe(false);
    expect(dialog().textContent).toContain('Text is written into the 1 proposed segment.');
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: false });
  });

  it('turned on over proposals on the document, says detection replaces them', async () => {
    const proposals = [
      { id: 'p', timeBegin: 1, timeEnd: 2 },
      { id: 'q', timeBegin: 3, timeEnd: 4 },
    ];
    const ops = await open(mediaOps({ service: ASKS, vad: { proposals } }));
    await view.step(() => box().click());
    expect(dialog().textContent).toContain(
      'Speech detection runs again and replaces the 2 proposed segments.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
  });

  // A second run is the rerun it always was: on a document with segments the
  // box starts off even for a service that asks.
  it('with segments on the document the box starts off, and the run is the rerun', async () => {
    const ops = await open(mediaOps({ service: ASKS, alignmentTokens: [{ id: 's1' }] }));
    expect(box().checked).toBe(false);
    expect(dialog().textContent).toContain(
      'A new segment replaces a machine segment under it that nobody has checked.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: false });
  });

  it('turned on over segments, says only the gaps are transcribed', async () => {
    const ops = await open(mediaOps({ service: ASKS, alignmentTokens: [{ id: 's1' }] }));
    await view.step(() => box().click());
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes. Only the stretches between segments are transcribed, and the segments are left as they are.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
  });

  it('proposed segments only runs speech detection, with its own method', async () => {
    const ops = await open(mediaOps());
    expect(box()).toBe(null);
    expect(dialog().textContent).toContain('Silero');
    await view.step(async () => button('Detect').click());
    expect(ops.handleDetectSpeech).toHaveBeenCalledWith({ channels: null });
    expect(ops.handleTranscribe).not.toHaveBeenCalled();
    expect(dialog()).toBe(null);
  });

  it('stays open with the reason when the run did not start', async () => {
    const ops = mediaOps();
    ops.handleDetectSpeech = vi.fn(async () => 'The recording has not loaded.');
    await open(ops);
    await view.step(async () => button('Detect').click());
    expect(dialog().querySelector('[role="alert"]').textContent).toBe(
      'The recording has not loaded.',
    );
  });
});

describe('what blocks a run', () => {
  it('Transcribe waits while speech detection runs, and says why', async () => {
    await open(mediaOps({ service: SELF, isProcessing: true }));
    expect(dialog().textContent).toContain(
      'Speech detection is running. One run at a time on a document.',
    );
    expect(button('Transcribe').disabled).toBe(true);
  });

  it('another run holding the document stops Transcribe, not detection alone', async () => {
    writeLock = { label: 'Auto-analyze' };
    await open(mediaOps({ service: SELF }));
    expect(button('Transcribe').disabled).toBe(true);
    await view.unmount();
    await open(mediaOps());
    expect(button('Detect').disabled).toBe(false);
  });

  it('detection waits for the recording', async () => {
    await open(mediaOps({ authenticatedMediaUrl: null }));
    expect(button('Detect').disabled).toBe(true);
  });

  it('the button turns and does not open while a run goes on', async () => {
    view = await renderComponent(
      <TranscribeDialog mediaOps={mediaOps({ vad: { status: 'running' } })} />,
    );
    expect(opener().disabled).toBe(true);
    expect(opener().querySelector('svg.animate-spin')).not.toBe(null);
  });
});

describe('proposed segments only, after a run', () => {
  const after = async (vad) => {
    await open(mediaOps({ vad: { status: 'ready', hasAnalysis: true, ...vad } }));
    const text = dialog().textContent;
    const buttons = [...dialog().querySelectorAll('button')].map((b) => b.textContent.trim());
    await view.unmount();
    view = null;
    return { text, buttons };
  };

  it('offers no Discard when the run found no speech', async () => {
    const { text, buttons } = await after({ foundCount: 0 });
    expect(text).toContain('No speech found');
    expect(buttons).not.toContain('Discard');
  });

  it('offers Discard when the run found speech, proposed or all used up', async () => {
    const proposed = await after({
      proposals: [{ id: 'vad-1', timeBegin: 1, timeEnd: 2 }],
      foundCount: 1,
    });
    expect(proposed.text).toContain('1 proposed segment');
    expect(proposed.buttons).toContain('Discard');
    const left = await after({ foundCount: 2 });
    expect(left.text).toContain('No proposals left');
    expect(left.buttons).toContain('Discard');
  });

  it('says that Detect brings back discarded proposals, only when there are some', async () => {
    const one = await after({ foundCount: 2, discardedCount: 1 });
    expect(one.text).toContain('1 discarded proposal comes back on Detect.');
    const none = await after({ foundCount: 2, discardedCount: 0 });
    expect(none.text).not.toContain('discarded');
  });

  it('names the method that made the proposals (H2-3-1)', async () => {
    const { text } = await after({
      proposals: [
        { id: 'vad-1', timeBegin: 1, timeEnd: 2 },
        { id: 'vad-2', timeBegin: 3, timeEnd: 4 },
      ],
      foundCount: 2,
      madeBy: { key: 'service:h3:detect', name: 'Scripted detector' },
    });
    expect(text).toContain('2 proposed segments from “Scripted detector”');
  });
});

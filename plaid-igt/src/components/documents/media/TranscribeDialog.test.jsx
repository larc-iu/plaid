// The Media tab's one run dialog: two steps, one line each, Detect speech
// then Transcribe, drawn as Auto-analyze's are. With no transcription service
// online Transcribe cannot be ticked and says why, and Detect speech alone is
// the old Speech detection dialog: Discard only when a run left something to
// throw away, Detect starts fresh. A service that takes proposed segments may
// detect first, ticked when it asks for it. While a service that segments
// for itself transcribes, Detect speech cannot be ticked. The dialog closes
// once the run has started, or stays open with why.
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
const params = (schema = [], values = {}) => ({
  schema,
  errors: {},
  values,
  setParam: vi.fn(),
  isDirty: false,
  reset: vi.fn(),
  disarm: vi.fn(),
});
// A spot on `service`, or with nothing online when null.
const transcribeSpot = (service, schema, values) => ({
  options: service ? [{ value: `service:${service.serviceId}`, label: service.serviceName }] : [],
  selection: service ? `service:${service.serviceId}` : null,
  choose: vi.fn(),
  service,
  builtin: null,
  isBuiltin: false,
  params: params(schema, values),
  fields: null,
});
const OVERWRITE = {
  key: 'overwrite',
  label: 'Overwrite human-edited annotations',
  type: 'boolean',
  default: false,
};
const THRESHOLD = { key: 'threshold', label: 'Speech threshold', type: 'number', default: 0.5 };
const detectSpot = (schema = []) => ({
  options: [{ value: 'builtin:silero', label: 'Default', builtin: { description: 'Silero' } }],
  selection: 'builtin:silero',
  choose: vi.fn(),
  service: null,
  builtin: { description: 'Silero' },
  isBuiltin: true,
  params: params(schema),
  fields: null,
});
const mediaOps = ({
  service = null,
  detectSchema,
  transcribeSchema,
  transcribeValues,
  vad = {},
  ...over
} = {}) => ({
  transcribeSpot: transcribeSpot(service, transcribeSchema, transcribeValues),
  detectSpot: detectSpot(detectSchema),
  isDiscovering: false,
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
  localStorage.clear();
});
const opener = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Speech-to-text');
const dialog = () => document.querySelector('[role="dialog"]');
const button = (text) =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const detectBox = () => dialog().querySelector('#speech-to-text-step-detect');
const transcribeBox = () => dialog().querySelector('#speech-to-text-step-transcribe');
const line = (name) => dialog().querySelector(`[role="group"][aria-label="${name}"]`);
const open = async (ops) => {
  view = await renderComponent(<TranscribeDialog mediaOps={ops} />);
  await view.step(() => opener().click());
  return ops;
};

describe('the steps', () => {
  it('with no transcription service online, Transcribe cannot be ticked and Detect speech is', async () => {
    const ops = await open(mediaOps());
    expect(transcribeBox().checked).toBe(false);
    expect(transcribeBox().disabled).toBe(true);
    expect(line('Transcribe').textContent).toContain('No speech-to-text service is online.');
    expect(detectBox().checked).toBe(true);
    expect(detectBox().disabled).toBe(false);
    expect(line('Detect speech').textContent).toContain('Default');
    await view.step(async () => button('Detect').click());
    expect(ops.handleDetectSpeech).toHaveBeenCalledWith({ channels: null });
    expect(ops.handleTranscribe).not.toHaveBeenCalled();
  });

  it('says services are being looked for while they are', async () => {
    await open(mediaOps({ isDiscovering: true }));
    expect(line('Transcribe').textContent).toContain('Discovering services…');
  });

  it('a service that segments for itself bars Detect speech while it transcribes', async () => {
    const ops = await open(mediaOps({ service: SELF }));
    expect(transcribeBox().checked).toBe(true);
    expect(line('Transcribe').textContent).toContain('Self ASR');
    expect(detectBox().checked).toBe(false);
    expect(detectBox().disabled).toBe(true);
    expect(line('Detect speech').textContent).toContain(
      'The speech-to-text service finds its own segments.',
    );
    expect(dialog().textContent).toContain('Segments and their text are written to this document.');
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: false });
  });

  it('with Transcribe off, Detect speech is free and ticked, and runs alone', async () => {
    const ops = await open(mediaOps({ service: SELF }));
    await view.step(() => transcribeBox().click());
    expect(detectBox().disabled).toBe(false);
    expect(detectBox().checked).toBe(true);
    await view.step(async () => button('Detect').click());
    expect(ops.handleDetectSpeech).toHaveBeenCalledWith({ channels: null });
    expect(ops.handleTranscribe).not.toHaveBeenCalled();
  });

  it('with both steps off, the button reads Run and is disabled', async () => {
    await open(mediaOps({ service: SELF }));
    await view.step(() => transcribeBox().click());
    await view.step(() => detectBox().click());
    expect(button('Run').disabled).toBe(true);
  });

  it('with both steps off, Run is disabled', async () => {
    await open(mediaOps());
    await view.step(() => detectBox().click());
    expect(button('Run').disabled).toBe(true);
  });

  // A project default of Overwrite on comes back each time the dialog opens,
  // so the line says it while Options is closed.
  it('an Overwrite that is on is said on the Transcribe line while Options is closed', async () => {
    await open(
      mediaOps({
        service: SELF,
        transcribeSchema: [OVERWRITE],
        transcribeValues: { overwrite: true },
      }),
    );
    expect(dialog().querySelector('#speech-to-text-options-transcribe')).toBe(null);
    expect(line('Transcribe').textContent).toContain(
      'Replaces segments a person made, checked or annotated.',
    );
  });

  it("a step's options are closed until Options is pressed", async () => {
    await open(mediaOps({ detectSchema: [THRESHOLD] }));
    expect(dialog().textContent).not.toContain('Speech threshold');
    const options = [...line('Detect speech').querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Options',
    );
    expect(options.getAttribute('aria-expanded')).toBe('false');
    await view.step(() => options.click());
    expect(dialog().textContent).toContain('Speech threshold');
  });

  it('a service that takes proposed segments is offered detection, off unless it asks', async () => {
    await open(mediaOps({ service: REGIONS }));
    expect(detectBox().checked).toBe(false);
    expect(detectBox().disabled).toBe(false);
    await view.step(() => detectBox().click());
    expect(detectBox().checked).toBe(true);
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes.',
    );
  });

  it('a service that asks for detection first starts with the box on, and the run detects first', async () => {
    const ops = await open(mediaOps({ service: ASKS }));
    expect(detectBox().checked).toBe(true);
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
    expect(dialog()).toBe(null);
  });

  // Detection would replace the proposals on the document, hand edits and
  // all, so with some there Detect speech starts off even for a service that asks.
  it('with proposals on the document the box starts off, and the proposals are filled', async () => {
    const ops = await open(
      mediaOps({ service: ASKS, vad: { proposals: [{ id: 'p', timeBegin: 1, timeEnd: 2 }] } }),
    );
    expect(detectBox().checked).toBe(false);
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
    await view.step(() => detectBox().click());
    expect(dialog().textContent).toContain(
      'Speech detection runs again and replaces the 2 proposed segments.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
  });

  // A second run is the rerun it always was: on a document with segments the
  // Detect speech starts off even for a service that asks.
  it('with segments on the document the box starts off, and the run is the rerun', async () => {
    const ops = await open(mediaOps({ service: ASKS, alignmentTokens: [{ id: 's1' }] }));
    expect(detectBox().checked).toBe(false);
    expect(dialog().textContent).toContain(
      'A new segment replaces a machine segment under it that nobody has checked.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: false });
  });

  it('turned on over segments, says only the gaps are transcribed', async () => {
    const ops = await open(mediaOps({ service: ASKS, alignmentTokens: [{ id: 's1' }] }));
    await view.step(() => detectBox().click());
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes. Only the stretches between segments are transcribed, and the segments are left as they are.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({ channels: null, detectFirst: true });
  });

  it('Detect speech alone closes the dialog once it has started', async () => {
    await open(mediaOps());
    await view.step(async () => button('Detect').click());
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

describe('Detect speech alone, after a run', () => {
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

describe('Transcribe remembered per user, Detect speech never', () => {
  const reopen = async (ops) => {
    await view.unmount();
    view = null;
    return open(ops);
  };
  const PROPOSALS = [{ id: 'p', timeBegin: 1, timeEnd: 2 }];

  it('a stored unticked Transcribe opens on detection alone', async () => {
    await open(mediaOps({ service: REGIONS, vad: { proposals: PROPOSALS } }));
    await view.step(() => transcribeBox().click());
    // Transcribe off: detection is the only thing to run.
    expect(detectBox().checked).toBe(true);
    const ops = await reopen(mediaOps({ service: REGIONS, vad: { proposals: PROPOSALS } }));
    expect(transcribeBox().checked).toBe(false);
    expect(detectBox().checked).toBe(true);
    await view.step(async () => button('Detect').click());
    expect(ops.handleDetectSpeech).toHaveBeenCalledWith({ channels: null });
  });

  it('the rule decides Detect speech whatever was ticked last time', async () => {
    await open(mediaOps({ service: ASKS }));
    expect(detectBox().checked).toBe(true);
    await view.step(() => detectBox().click());
    // A fresh document: on again.
    await reopen(mediaOps({ service: ASKS }));
    expect(detectBox().checked).toBe(true);
    // A document with proposals: off, though it was ticked a moment ago.
    await reopen(mediaOps({ service: ASKS, vad: { proposals: PROPOSALS } }));
    expect(detectBox().checked).toBe(false);
    await view.step(() => detectBox().click());
    await reopen(mediaOps({ service: ASKS, vad: { proposals: PROPOSALS } }));
    expect(detectBox().checked).toBe(false);
  });

  it('writes nothing about Detect speech', async () => {
    await open(mediaOps({ service: REGIONS }));
    await view.step(() => detectBox().click());
    expect(Object.keys(localStorage)).toEqual([]);
    await view.step(() => transcribeBox().click());
    expect(Object.entries(localStorage)).toEqual([
      ['plaid_igt_speech_to_text_transcribe', 'false'],
    ]);
  });

  it('a step that cannot run is unticked without changing what is stored', async () => {
    await open(mediaOps({ service: REGIONS }));
    await view.step(() => transcribeBox().click());
    await view.step(() => transcribeBox().click());
    expect(transcribeBox().checked).toBe(true);
    // No service bars Transcribe.
    await reopen(mediaOps());
    expect(transcribeBox().checked).toBe(false);
    await reopen(mediaOps({ service: REGIONS }));
    expect(transcribeBox().checked).toBe(true);
  });
});

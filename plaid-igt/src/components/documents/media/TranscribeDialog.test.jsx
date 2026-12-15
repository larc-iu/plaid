// The Media tab's one run dialog: three steps, one line each, Detect speech,
// Identify speakers (only while a service for it is online) and Transcribe,
// drawn as Auto-analyze's are. Transcribe with no service online cannot be
// ticked and says why, and Detect speech alone is
// the old Speech detection dialog: Discard only when a run left something to
// throw away, Detect starts fresh. A service that needs or accepts proposed
// segments may detect first, ticked on a fresh document. One that needs them
// runs only after detection or on proposals. A service that segments for
// itself holds Detect speech while it transcribes. The dialog closes once the
// run has started, or stays open with why.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { TranscribeDialog } from './TranscribeDialog.jsx';

let writeLock = null;
vi.mock('../contexts/DocumentContext.jsx', () => ({
  useDocumentCtx: () => ({ writeLock }),
}));

const SELF = {
  serviceId: 'self',
  serviceName: 'Self ASR',
  extras: { tasks: ['transcribe'], writes: ['segments', 'transcript'] },
};
// Hears inside proposed segments when there are some, and finds its own.
const REGIONS = {
  serviceId: 'regions',
  serviceName: 'Regions ASR',
  extras: { tasks: ['transcribe'], writes: ['transcript'], accepts: ['segments'] },
};
// Hears only inside proposed segments.
const ASKS = {
  serviceId: 'asks',
  serviceName: 'Asks ASR',
  extras: { tasks: ['transcribe'], writes: ['transcript'], needs: ['segments'] },
};
// The two kinds of speaker identification, fakes: one names the speaker of
// each segment it is handed, the other finds segments with their speakers.
const LABELLER = {
  serviceId: 'labeller',
  serviceName: 'Fake labeller',
  extras: { tasks: ['detect-speech'], writes: ['speakers'], needs: ['segments'] },
};
const DIARIZER = {
  serviceId: 'diarizer',
  serviceName: 'Fake diarizer',
  extras: { tasks: ['detect-speech'], writes: ['segments', 'speakers'] },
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
const serviceSpot = (service, schema, values) => ({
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
  speakers = null,
  detectSchema,
  transcribeSchema,
  transcribeValues,
  vad = {},
  ...over
} = {}) => ({
  transcribeSpot: serviceSpot(service, transcribeSchema, transcribeValues),
  detectSpot: detectSpot(detectSchema),
  speakersSpot: serviceSpot(speakers),
  isDiscovering: false,
  handleTranscribe: vi.fn(async () => null),
  handleFindSpeech: vi.fn(async () => null),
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
const speakersBox = () => dialog().querySelector('#speech-to-text-step-speakers');
// What a run is asked to do: the spots it runs, by which step.
const detecting = (ops) => ({ channels: null, detectWith: ops.detectSpot, labelWith: null });
const plain = { channels: null, detectWith: null, labelWith: null };
const groups = () =>
  [...dialog().querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'));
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
    expect(ops.handleFindSpeech).toHaveBeenCalledWith(detecting(ops));
    expect(ops.handleTranscribe).not.toHaveBeenCalled();
  });

  it('with no speaker identification service online, there is no Identify speakers step', async () => {
    await open(mediaOps({ service: REGIONS }));
    expect(speakersBox()).toBe(null);
    expect(groups()).toEqual(['Detect speech', 'Transcribe']);
    await view.unmount();
    // With one, the steps in the order they run.
    await open(mediaOps({ service: REGIONS, speakers: LABELLER }));
    expect(groups()).toEqual(['Detect speech', 'Identify speakers', 'Transcribe']);
  });

  it('says services are being looked for while they are', async () => {
    await open(mediaOps({ isDiscovering: true }));
    expect(line('Transcribe').textContent).toContain('Discovering services…');
    expect(speakersBox()).toBe(null);
  });

  it('a service that segments for itself holds Detect speech while it transcribes', async () => {
    const ops = await open(mediaOps({ service: SELF }));
    expect(transcribeBox().checked).toBe(true);
    expect(line('Transcribe').textContent).toContain('Self ASR');
    expect(detectBox().checked).toBe(true);
    expect(detectBox().disabled).toBe(false);
    expect(line('Detect speech').textContent).toContain('By the same method as Transcribe.');
    expect(line('Detect speech').textContent).not.toContain('Default');
    expect(dialog().textContent).toContain('Segments and their text are written to this document.');
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(plain);
  });

  it('unticking the held Detect speech unticks Transcribe with it', async () => {
    await open(mediaOps({ service: SELF }));
    await view.step(() => detectBox().click());
    expect(transcribeBox().checked).toBe(false);
    expect(detectBox().checked).toBe(false);
    expect(line('Detect speech').textContent).toContain('Default');
    expect(button('Run').disabled).toBe(true);
    expect(localStorage.getItem('plaid_igt_speech_to_text_transcribe')).toBe('false');
  });

  it('with Transcribe off, Detect speech is free and ticked, and runs alone', async () => {
    const ops = await open(mediaOps({ service: SELF }));
    await view.step(() => transcribeBox().click());
    expect(detectBox().disabled).toBe(false);
    expect(detectBox().checked).toBe(true);
    await view.step(async () => button('Detect').click());
    expect(ops.handleFindSpeech).toHaveBeenCalledWith(detecting(ops));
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

  it('a service that accepts proposed segments starts with detection on, and runs without it', async () => {
    const ops = await open(mediaOps({ service: REGIONS }));
    expect(detectBox().checked).toBe(true);
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes.',
    );
    await view.step(() => detectBox().click());
    expect(detectBox().checked).toBe(false);
    expect(transcribeBox().disabled).toBe(false);
    expect(dialog().textContent).toContain('Segments and their text are written to this document.');
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(plain);
  });

  it('a service that needs proposed segments starts with the box on, and the run detects first', async () => {
    const ops = await open(mediaOps({ service: ASKS }));
    expect(detectBox().checked).toBe(true);
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(detecting(ops));
    expect(dialog()).toBe(null);
  });

  it('a service that needs proposed segments cannot run with none and no detection', async () => {
    await open(mediaOps({ service: ASKS }));
    await view.step(() => detectBox().click());
    expect(transcribeBox().checked).toBe(false);
    expect(transcribeBox().disabled).toBe(true);
    expect(line('Transcribe').textContent).toContain(
      'Works only inside proposed segments. Tick Detect speech.',
    );
    expect(button('Run').disabled).toBe(true);
    // Ticked again, Transcribe is back as it was.
    await view.step(() => detectBox().click());
    expect(transcribeBox().checked).toBe(true);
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
    expect(ops.handleTranscribe).toHaveBeenCalledWith(plain);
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
    expect(ops.handleTranscribe).toHaveBeenCalledWith(detecting(ops));
  });

  // A second run is the rerun it always was: on a document with segments the
  // Detect speech starts off even for a service that asks.
  it('with segments on the document the box starts off, and the run is the rerun', async () => {
    const ops = await open(mediaOps({ service: REGIONS, alignmentTokens: [{ id: 's1' }] }));
    expect(detectBox().checked).toBe(false);
    expect(dialog().textContent).toContain(
      'A new segment replaces a machine segment under it that nobody has checked.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(plain);
  });

  // With segments and no proposals, a service that needs proposals has
  // nothing to run in, and detection throws nothing away.
  it('a service that needs proposed segments starts with the box on over segments with no proposals', async () => {
    const ops = await open(mediaOps({ service: ASKS, alignmentTokens: [{ id: 's1' }] }));
    expect(detectBox().checked).toBe(true);
    expect(transcribeBox().disabled).toBe(false);
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(detecting(ops));
  });

  // Detection starts fresh, so it would bring back what a person discarded.
  it('with every proposal discarded, Detect speech starts unticked, and Transcribe says why it cannot run', async () => {
    const ops = mediaOps({ service: ASKS, vad: { proposals: [], discardedCount: 2 } });
    ops.transcribeSpot.options.push({ value: 'service:regions', label: 'Regions ASR' });
    await open(ops);
    expect(detectBox().checked).toBe(false);
    expect(transcribeBox().disabled).toBe(true);
    expect(line('Transcribe').textContent).toContain(
      'Works only inside proposed segments. Tick Detect speech.',
    );
    expect(line('Transcribe').querySelector('[aria-label="Method"]').disabled).toBe(false);
  });

  it('a service that needs proposed segments keeps its picker while it cannot run', async () => {
    const ops = mediaOps({ service: ASKS });
    ops.transcribeSpot.options.push({ value: 'service:regions', label: 'Regions ASR' });
    await open(ops);
    await view.step(() => detectBox().click());
    expect(transcribeBox().disabled).toBe(true);
    const picker = line('Transcribe').querySelector('[aria-label="Method"]');
    expect(picker.disabled).toBe(false);
  });

  it('turned on over segments, says only the gaps are transcribed', async () => {
    const ops = await open(mediaOps({ service: REGIONS, alignmentTokens: [{ id: 's1' }] }));
    await view.step(() => detectBox().click());
    expect(dialog().textContent).toContain(
      'Text is written into the segments speech detection proposes. Only the stretches between segments are transcribed, and the segments are left as they are.',
    );
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith(detecting(ops));
  });

  it('Detect speech alone closes the dialog once it has started', async () => {
    await open(mediaOps());
    await view.step(async () => button('Detect').click());
    expect(dialog()).toBe(null);
  });

  it('stays open with the reason when the run did not start', async () => {
    const ops = mediaOps();
    ops.handleFindSpeech = vi.fn(async () => 'The recording has not loaded.');
    await open(ops);
    await view.step(async () => button('Detect').click());
    expect(dialog().querySelector('[role="alert"]').textContent).toBe(
      'The recording has not loaded.',
    );
  });
});

describe('Identify speakers', () => {
  const PROPOSALS = [{ id: 'p', timeBegin: 1, timeEnd: 2 }];

  it('a service that names the speaker of each segment runs after detection, before Transcribe', async () => {
    const ops = await open(mediaOps({ service: ASKS, speakers: LABELLER }));
    expect(speakersBox().checked).toBe(true);
    expect(line('Identify speakers').textContent).toContain('Fake labeller');
    await view.step(async () => button('Transcribe').click());
    expect(ops.handleTranscribe).toHaveBeenCalledWith({
      channels: null,
      detectWith: ops.detectSpot,
      labelWith: ops.speakersSpot,
    });
  });

  it('it needs proposed segments, and runs alone on those of the document', async () => {
    await open(mediaOps({ speakers: LABELLER }));
    await view.step(() => detectBox().click());
    expect(speakersBox().disabled).toBe(true);
    expect(line('Identify speakers').textContent).toContain(
      'Works only inside proposed segments. Tick Detect speech.',
    );
    await view.unmount();
    const withProposals = await open(
      mediaOps({ speakers: LABELLER, vad: { proposals: PROPOSALS } }),
    );
    await view.step(() => detectBox().click());
    expect(speakersBox().checked).toBe(true);
    await view.step(async () => button('Identify speakers').click());
    expect(withProposals.handleFindSpeech).toHaveBeenCalledWith({
      channels: null,
      detectWith: null,
      labelWith: withProposals.speakersSpot,
    });
  });

  it('a service that finds segments with their speakers holds Detect speech, and detects in its place', async () => {
    const ops = await open(mediaOps({ speakers: DIARIZER }));
    expect(detectBox().checked).toBe(true);
    expect(line('Detect speech').textContent).toContain('By the same method as Identify speakers.');
    await view.step(async () => button('Detect').click());
    expect(ops.handleFindSpeech).toHaveBeenCalledWith({
      channels: null,
      detectWith: ops.speakersSpot,
      labelWith: null,
    });
  });

  it('unticked, the held Detect speech is its own again', async () => {
    await open(mediaOps({ speakers: DIARIZER }));
    await view.step(() => speakersBox().click());
    expect(detectBox().checked).toBe(true);
    expect(line('Detect speech').textContent).toContain('Default');
    // It finds segments, so it is never remembered.
    expect(localStorage.getItem('plaid_igt_speech_to_text_speakers')).toBe(null);
  });

  it('cannot run beside a transcription service that finds its own segments', async () => {
    await open(mediaOps({ service: SELF, speakers: DIARIZER }));
    expect(speakersBox().disabled).toBe(true);
    expect(line('Identify speakers').textContent).toContain(
      'The speech-to-text service finds its own segments.',
    );
    expect(line('Detect speech').textContent).toContain('By the same method as Transcribe.');
  });

  // It would replace the proposals, hand edits and all, so a remembered tick
  // does not count: it starts as Detect speech would.
  it('a service that finds segments with their speakers starts by the Detect speech rule, not by what was stored', async () => {
    localStorage.setItem('plaid_igt_speech_to_text_speakers', 'true');
    await open(mediaOps({ service: REGIONS, speakers: DIARIZER, vad: { proposals: PROPOSALS } }));
    expect(speakersBox().checked).toBe(false);
    expect(detectBox().checked).toBe(false);
    expect(line('Detect speech').textContent).toContain('Default');
    await view.unmount();
    // On a fresh document the rule ticks it.
    await open(mediaOps({ service: REGIONS, speakers: DIARIZER }));
    expect(speakersBox().checked).toBe(true);
  });

  it('a labeller beside a transcription service that finds its own segments cannot run', async () => {
    await open(mediaOps({ service: SELF, speakers: LABELLER, vad: { proposals: PROPOSALS } }));
    expect(speakersBox().disabled).toBe(true);
    expect(line('Identify speakers').textContent).toContain(
      'The speech-to-text service finds its own segments.',
    );
  });

  it('a speaker service coming or going leaves the ticks of this opening alone', async () => {
    const ops = mediaOps({ service: REGIONS, speakers: LABELLER });
    await open(ops);
    await view.step(() => detectBox().click());
    expect(detectBox().checked).toBe(false);
    await view.rerender(
      <TranscribeDialog mediaOps={{ ...ops, speakersSpot: serviceSpot(null) }} />,
    );
    expect(speakersBox()).toBe(null);
    expect(detectBox().checked).toBe(false);
    expect(transcribeBox().checked).toBe(true);
    await view.rerender(<TranscribeDialog mediaOps={ops} />);
    expect(detectBox().checked).toBe(false);
  });

  it('is remembered per user', async () => {
    await open(mediaOps({ service: ASKS, speakers: LABELLER }));
    await view.step(() => speakersBox().click());
    await view.unmount();
    await open(mediaOps({ service: ASKS, speakers: LABELLER }));
    expect(speakersBox().checked).toBe(false);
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
    expect(ops.handleFindSpeech).toHaveBeenCalledWith(detecting(ops));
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

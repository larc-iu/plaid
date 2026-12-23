import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// A recording's print is read from its bytes (mediaFingerprint.js, tested on
// its own). Here a recording is named by its id.
vi.mock('../../../domain/media/mediaFingerprint.js', () => ({
  mediaFingerprint: async (blob) => (blob ? `print:${blob.id}` : null),
}));

const { useVadProposals, VAD_METADATA_KEY } = await import('./useVadProposals.js');

// Detection is expensive and its cuts are a real piece of work, so they are
// kept on the document instead of dying with the tab. They are still
// proposals: no segment exists until somebody types into one.

const BLOB = { id: 'take-1', size: 4096 };
const REGIONS = [
  { timeBegin: 0.42, timeEnd: 3.1 },
  { timeBegin: 3.8, timeEnd: 7.55 },
];

function Probe({
  saved,
  onPersist,
  tokens = [],
  blob = BLOB,
  method = 'builtin',
  methodName = null,
  onReady,
  mediaKey = blob ? `blob:${blob.id}` : null,
  mediaPrint = null,
}) {
  const vad = useVadProposals({
    mediaBlob: blob,
    mediaKey,
    mediaPrint,
    alignmentTokens: tokens,
    params: {},
    methodKey: method,
    methodName,
    saved,
    onPersist,
  });
  onReady?.(vad);
  return <output>{vad.proposals.map((p) => p.id).join(' ')}</output>;
}

const shown = (r) => r.container.querySelector('output').textContent;
// The shape on the document: begin and end in turn, no objects (the server
// counts keys through every level, and 300 cuts as objects blew its cap).
const kept = (regions, dismissed = []) => ({
  media: 'print:take-1',
  method: 'builtin',
  regions: regions.flatMap((r) => [r.timeBegin, r.timeEnd]),
  dismissed,
});

// Keys the way the server counts them: every key of every map, at any depth.
const serverKeyCount = (v) =>
  Array.isArray(v)
    ? v.reduce((n, x) => n + serverKeyCount(x), 0)
    : v && typeof v === 'object'
      ? Object.keys(v).length + Object.values(v).reduce((n, x) => n + serverKeyCount(x), 0)
      : 0;

describe('useVadProposals persistence', () => {
  afterEach(() => vi.useRealTimers());

  it('restores the cuts the document kept for this recording', async () => {
    const r = await renderComponent(<Probe saved={kept(REGIONS)} />);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.unmount();
  });

  it("a service's times are proposed to the millisecond, as they are kept", async () => {
    let api;
    const r = await renderComponent(<Probe onReady={(v) => (api = v)} />);
    await r.step(() =>
      api.acceptServiceRegions([
        { timeBegin: 0.42049, timeEnd: 3.10002 },
        { timeBegin: 5.0001, timeEnd: 5.0003 },
      ]),
    );
    expect(api.proposals).toEqual([{ id: 'vad-0.420-3.100', timeBegin: 0.42, timeEnd: 3.1 }]);
    await r.unmount();
  });

  it('ignores cuts measured from a different recording', async () => {
    const other = await renderComponent(<Probe saved={{ ...kept(REGIONS), media: 'print:x' }} />);
    expect(shown(other)).toBe('');
    await other.unmount();
  });

  it('does not bring back cuts on a replacement recording of the same length', async () => {
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} blob={{ id: 'take-2', size: BLOB.size }} />,
    );
    expect(shown(r)).toBe('');
    await r.unmount();
  });

  it('sends no waiting write once the recording is deleted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onPersist = vi.fn();
    let api;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.rerender(<Probe saved={kept(REGIONS)} onPersist={onPersist} blob={null} />);
    await r.step(() => vi.advanceTimersByTime(2000));
    await r.unmount();
    expect(onPersist).not.toHaveBeenCalled();
  });

  it('keeps a long recording within the server key cap', async () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ timeBegin: i * 2, timeEnd: i * 2 + 1 }));
    const onPersist = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let api;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    // Dismissing one changes the payload, so the whole thing is written.
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalled();
    expect(serverKeyCount(kept(many))).toBeLessThan(500);
    expect(serverKeyCount(onPersist.mock.calls.at(-1)[0])).toBeLessThan(10);
    await r.unmount();
  });

  // The audit log's name for a write is what was done since the write before.
  it('a run that finds what is kept already writes nothing, and names no later write', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    await r.step(() => api.acceptServiceRegions(REGIONS));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => api.dismiss('vad-3.800-7.550'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist.mock.calls.map((c) => c[1])).toEqual(['Discard 2 proposed segments']);
    await r.unmount();
  });

  it('a run edited before its write says both, and counts the proposals on the tab', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    // A third stretch has a segment, so the tab does not propose it.
    const tokens = [{ id: 's1', metadata: { timeBegin: 9, timeEnd: 10 } }];
    const r = await renderComponent(
      <Probe tokens={tokens} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    const found = [...REGIONS, { timeBegin: 9, timeEnd: 10 }];
    await r.step(() => api.acceptServiceRegions(found));
    await r.step(() => vi.advanceTimersByTime(2000));
    await r.step(() => api.acceptServiceRegions([...found, { timeBegin: 9.5, timeEnd: 11 }]));
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist.mock.calls.map((c) => c[1])).toEqual([
      'Detect speech (2 proposed segments)',
      'Detect speech and edit proposals (1 proposed segment)',
    ]);
    await r.unmount();
  });

  it('does not write back what it just restored', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    const r = await renderComponent(<Probe saved={kept(REGIONS)} onPersist={onPersist} />);
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('keeps a discard, and drops the key when everything is cleared', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledWith(
      kept(REGIONS, ['vad-0.420-3.100']),
      'Discard proposed segment',
    );

    onPersist.mockClear();
    await r.step(() => api.clear());
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledWith(null, 'Discard proposed segments');
    await r.unmount();
  });

  // A new run starts fresh, so the dialog says how many discarded proposals
  // it would bring back: those a segment does not cover.
  it('counts the discarded proposals a new run would bring back', async () => {
    let api = null;
    const r = await renderComponent(
      <Probe
        saved={kept(REGIONS, ['vad-0.420-3.100', 'vad-3.800-7.550'])}
        tokens={[{ metadata: { timeBegin: 4, timeEnd: 5 } }]}
        onReady={(v) => (api = v)}
      />,
    );
    expect(shown(r)).toBe('');
    expect(api.discardedCount).toBe(1);
    await r.unmount();
  });

  it('keeps the channel of a proposal on a recording with a speaker per channel', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const perChannel = (dismissed = []) => ({
      ...kept(REGIONS, dismissed),
      speakers: ['Ana', 'Ben'],
      channels: [0, 1],
    });
    const r = await renderComponent(
      <Probe saved={perChannel()} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    expect(shown(r)).toBe('vad-0-0.420-3.100 vad-1-3.800-7.550');
    await r.step(() => api.dismiss('vad-0-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledWith(
      perChannel(['vad-0-0.420-3.100']),
      'Discard proposed segment',
    );
    await r.unmount();
    // Back after a reload, the discarded one stays discarded.
    const again = await renderComponent(<Probe saved={perChannel(['vad-0-0.420-3.100'])} />);
    expect(shown(again)).toBe('vad-1-3.800-7.550');
    await again.unmount();
  });

  it('leaves a proposal that became a segment out, without rewriting the cuts', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    // A segment now covers the first cut's stretch of time.
    const tokens = [{ id: 't1', metadata: { timeBegin: 0.4, timeEnd: 3.2 } }];
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} tokens={tokens} />,
    );
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('writes nothing at all for a reader, who cannot', async () => {
    vi.useFakeTimers();
    const r = await renderComponent(<Probe saved={kept(REGIONS)} onPersist={null} />);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(5000));
    await r.unmount();
  });

  it('sends a write still inside its delay when the tab is left', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    await r.step(() => api.dismiss('vad-3.800-7.550'));
    // Navigating away well inside the 1.5s debounce used to cancel the write.
    await r.step(() => vi.advanceTimersByTime(100));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
    expect(onPersist).toHaveBeenCalledWith(
      kept(REGIONS, ['vad-3.800-7.550']),
      'Discard proposed segment',
    );
  });

  // A History version holds its own cuts, and leaving it for the document now
  // shows the document's again (they stayed the version's until a reload,
  // and the next discard wrote the version's back over them).
  it('shows the cuts the document holds when they change from outside', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    const now = kept(REGIONS, ['vad-0.420-3.100']);
    const past = kept(REGIONS);
    const r = await renderComponent(<Probe saved={now} onPersist={onPersist} />);
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.rerender(<Probe saved={past} onPersist={null} />);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.rerender(<Probe saved={null} onPersist={null} />);
    expect(shown(r)).toBe('');
    await r.rerender(<Probe saved={now} onPersist={onPersist} />);
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('does not take its own write, read back in the server’s key order, for a change', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} onPersist={onPersist} onReady={(v) => (api = v)} />,
    );
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    const written = onPersist.mock.calls.at(-1)[0];
    const reordered = Object.fromEntries(Object.entries(written).reverse());
    await r.rerender(<Probe saved={reordered} onPersist={onPersist} onReady={(v) => (api = v)} />);
    // Another discard made straight after is kept, not undone by a restore.
    await r.step(() => api.dismiss('vad-3.800-7.550'));
    expect(shown(r)).toBe('');
    await r.unmount();
  });

  it('names the metadata key it keeps them under', () => {
    expect(VAD_METADATA_KEY).toBe('speechDetection');
  });
});

// A service run that returns nothing is not a run that found no speech. The
// difference is the whole of `abandonServiceRun`: it is what a stopped run
// takes, and taking the other one instead threw the kept cuts away.
describe('useVadProposals: a service run that produced nothing', () => {
  afterEach(() => vi.useRealTimers());

  const keptForService = (regions) => ({
    media: 'print:take-1',
    method: 'svc:detect',
    regions: regions.flatMap((r) => [r.timeBegin, r.timeEnd]),
    dismissed: [],
  });

  it('leaves the cuts alone and stops looking busy', async () => {
    let api = null;
    const r = await renderComponent(
      <Probe saved={keptForService(REGIONS)} method="svc:detect" onReady={(v) => (api = v)} />,
    );
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.step(() => api.beginServiceRun());
    expect(api.status).toBe('running');
    await r.step(() => api.abandonServiceRun());
    expect(api.status).toBe('ready');
    expect(api.error).toBe(null);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.unmount();
  });

  it('writes nothing back, so a stop cannot erase what the document kept', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe
        saved={keptForService(REGIONS)}
        method="svc:detect"
        onPersist={onPersist}
        onReady={(v) => (api = v)}
      />,
    );
    await r.step(() => api.beginServiceRun());
    await r.step(() => api.abandonServiceRun());
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('goes idle rather than ready when there was nothing there to keep', async () => {
    let api = null;
    const r = await renderComponent(<Probe method="svc:detect" onReady={(v) => (api = v)} />);
    await r.step(() => api.beginServiceRun());
    await r.step(() => api.abandonServiceRun());
    expect(api.status).toBe('idle');
    await r.unmount();
  });

  it('is not what an empty result does, which really does clear them', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe
        saved={keptForService(REGIONS)}
        method="svc:detect"
        onPersist={onPersist}
        onReady={(v) => (api = v)}
      />,
    );
    await r.step(() => api.acceptServiceRegions([]));
    expect(shown(r)).toBe('');
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).toHaveBeenCalledWith(null, 'Detect speech (no speech found)');
    await r.unmount();
  });
});

// A proposal that meets a segment is dropped only when the two could not
// stand together as segments: one speaker's proposals survive over another
// speaker's segments (cross-talk), as the segments themselves may.
describe('useVadProposals over segments', () => {
  const seg = (id, b, e, speaker) => ({
    id,
    metadata: { timeBegin: b, timeEnd: e, ...(speaker ? { speaker } : {}) },
  });
  const spoken = (speakers) => ({ ...kept(REGIONS), speakers });

  it("keeps a labelled proposal over another speaker's segment, drops the rest", async () => {
    const tokens = [seg('a', 0, 1, 'Ben'), seg('b', 4, 5, 'Ana'), seg('c', 7, 8)];
    const r = await renderComponent(<Probe saved={spoken(['Ana', 'Ana'])} tokens={tokens} />);
    // The first proposal (0.42 to 3.1, Ana) meets Ben's segment: cross-talk, kept.
    // The second (3.8 to 7.55, Ana) meets Ana's own segment and an unlabelled one: dropped.
    expect(shown(r)).toBe('vad-0.420-3.100');
    await r.unmount();
  });

  it('an unlabelled proposal is dropped by any segment it meets', async () => {
    const tokens = [seg('a', 0, 1, 'Ben')];
    const r = await renderComponent(<Probe saved={kept(REGIONS)} tokens={tokens} />);
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.unmount();
  });
  it('keeps each proposal the same object across a write to the segments', async () => {
    // A proposal row is memoized on its proposal: a write that leaves a
    // proposal where it was must not hand the row a new one.
    let vad = null;
    const saved = kept(REGIONS);
    const r = await renderComponent(
      <Probe saved={saved} tokens={[seg('a', 9, 10)]} onReady={(v) => (vad = v)} />,
    );
    const [first, second] = vad.proposals;
    await r.rerender(
      <Probe
        saved={saved}
        tokens={[seg('a', 9, 10), seg('b', 11, 12)]}
        onReady={(v) => (vad = v)}
      />,
    );
    expect(vad.proposals[0]).toBe(first);
    expect(vad.proposals[1]).toBe(second);
    // A segment over the second one leaves it out, and the first as it was.
    await r.rerender(<Probe saved={saved} tokens={[seg('c', 4, 5)]} onReady={(v) => (vad = v)} />);
    expect(vad.proposals).toEqual([first]);
    expect(vad.proposals[0]).toBe(first);
    await r.unmount();
  });
});

// The owner's ruling of 2026-11-18 (H2-3-1): kept proposals show whatever
// method is chosen, under the method that made them, until a new run.
describe('useVadProposals: kept proposals under another method', () => {
  afterEach(() => vi.useRealTimers());

  const bySvc = (dismissed = []) => ({
    media: 'print:take-1',
    method: 'service:h3:detect',
    methodName: 'Scripted detector',
    regions: REGIONS.flatMap((r) => [r.timeBegin, r.timeEnd]),
    dismissed,
  });

  it("shows a service's proposals with the built-in chosen, as with the service offline or another browser's choice", async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe
        saved={bySvc()}
        method="builtin:silero"
        methodName="Default"
        onPersist={onPersist}
        onReady={(v) => (api = v)}
      />,
    );
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    expect(api.madeBy).toEqual({ key: 'service:h3:detect', name: 'Scripted detector' });
    // Shown is not rewritten, and a discard keeps them under their own method.
    await r.step(() => vi.advanceTimersByTime(5000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledWith(bySvc(['vad-0.420-3.100']), 'Discard proposed segment');
    await r.unmount();
  });

  it('keeps showing them when the method is changed', async () => {
    const r = await renderComponent(<Probe saved={bySvc()} method="service:h3:detect" />);
    await r.rerender(<Probe saved={bySvc()} method="builtin:silero" />);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.unmount();
  });

  it('a new run replaces them, under the method that ran', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const r = await renderComponent(
      <Probe
        saved={bySvc()}
        method="service:other"
        methodName="Other detector"
        onPersist={onPersist}
        onReady={(v) => (api = v)}
      />,
    );
    await r.step(() => api.acceptServiceRegions([{ timeBegin: 9, timeEnd: 10 }]));
    expect(shown(r)).toBe('vad-9.000-10.000');
    expect(api.madeBy).toEqual({ key: 'service:other', name: 'Other detector' });
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledWith(
      {
        media: 'print:take-1',
        method: 'service:other',
        methodName: 'Other detector',
        regions: [9, 10],
        dismissed: [],
      },
      'Detect speech (1 proposed segment)',
    );
    await r.unmount();
  });
});

// The print read by range from the link (mediaFingerprintByRange), before the
// whole file is in.
describe('useVadProposals before the file', () => {
  afterEach(() => vi.useRealTimers());

  // The print is a network read, seconds on a slow line, so the kept cuts
  // show at once and the print only checks them.
  it('shows the kept cuts before the print is read, and keeps them on the same print', async () => {
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} blob={null} mediaKey="blob:take-1" />,
    );
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.rerender(
      <Probe saved={kept(REGIONS)} blob={null} mediaKey="blob:take-1" mediaPrint="print:take-1" />,
    );
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.unmount();
  });

  it('drops the cuts shown before the print when it is of another recording, writing nothing', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const props = { saved: kept(REGIONS), onPersist, onReady: (v) => (api = v), blob: null };
    const r = await renderComponent(<Probe {...props} mediaKey="blob:take-1" />);
    expect(shown(r)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.rerender(<Probe {...props} mediaKey="blob:take-1" mediaPrint="print:take-2" />);
    expect(shown(r)).toBe('');
    expect(api.hasAnalysis).toBe(false);
    expect(api.status).toBe('idle');
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('shows nothing when the recording is of another length than the print kept', async () => {
    const at = (size) => `/api/v1/documents/d/media?v=1797036248202-${size}`;
    const saved = { ...kept(REGIONS), media: '41277644:fe81fd29990db8fb' };
    const other = await renderComponent(<Probe saved={saved} blob={null} mediaKey={at(4096)} />);
    expect(shown(other)).toBe('');
    await other.unmount();
    const same = await renderComponent(<Probe saved={saved} blob={null} mediaKey={at(41277644)} />);
    expect(shown(same)).toBe('vad-0.420-3.100 vad-3.800-7.550');
    await same.unmount();
  });

  it('keeps a discard made before the print once the print agrees', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const props = { saved: kept(REGIONS), onPersist, onReady: (v) => (api = v), blob: null };
    const r = await renderComponent(<Probe {...props} mediaKey="blob:take-1" />);
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).not.toHaveBeenCalled();
    await r.rerender(<Probe {...props} mediaKey="blob:take-1" mediaPrint="print:take-1" />);
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenLastCalledWith(
      kept(REGIONS, ['vad-0.420-3.100']),
      'Discard proposed segment',
    );
    await r.unmount();
  });

  it('shows none for a print of another recording', async () => {
    const r = await renderComponent(
      <Probe saved={kept(REGIONS)} blob={null} mediaKey="blob:take-1" mediaPrint="print:x" />,
    );
    expect(shown(r)).toBe('');
    await r.unmount();
  });

  it('keeps a discard made before the file landed once it lands', async () => {
    vi.useFakeTimers();
    const onPersist = vi.fn();
    let api = null;
    const props = {
      saved: kept(REGIONS),
      onPersist,
      onReady: (v) => (api = v),
      mediaKey: 'blob:take-1',
      mediaPrint: 'print:take-1',
    };
    const r = await renderComponent(<Probe {...props} blob={null} />);
    await r.step(() => api.dismiss('vad-0.420-3.100'));
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.rerender(<Probe {...props} blob={BLOB} />);
    expect(shown(r)).toBe('vad-3.800-7.550');
    await r.step(() => vi.advanceTimersByTime(2000));
    expect(onPersist).toHaveBeenLastCalledWith(
      kept(REGIONS, ['vad-0.420-3.100']),
      'Discard proposed segment',
    );
    await r.unmount();
  });
});

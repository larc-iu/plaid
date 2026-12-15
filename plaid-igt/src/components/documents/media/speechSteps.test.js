import { describe, expect, it } from 'vitest';
import {
  methodOf,
  offersSegments,
  offersSpeakers,
  offersTranscript,
  speechSteps,
  takesSegments,
} from './speechSteps.js';

const service = (extras) => ({ serviceId: 'x', extras });
const m = (writes, { needs = [], accepts = [] } = {}) => ({ writes, needs, accepts });

const DETECTOR = m(['segments']);
const MMS = m(['transcript'], { needs: ['segments'] });
const WHISPER = m(['transcript'], { accepts: ['segments'] });
const FUSED = m(['segments', 'transcript']);
const LABELLER = m(['speakers'], { needs: ['segments'] });
const DIARIZER = m(['segments', 'speakers']);

const ALL = { segments: true, speakers: true, transcript: true };
const run = (methods, ticks = ALL, has = {}) => speechSteps({ methods, ticks, has });
const ons = (out) => [out.segments.on, out.speakers.on, out.transcript.on];

describe('which step offers a service', () => {
  it('the step of the last product it writes', () => {
    const detector = service({ writes: ['segments'] });
    const diarizer = service({ writes: ['segments', 'speakers'] });
    const labeller = service({ writes: ['speakers'], needs: ['segments'] });
    const fused = service({ writes: ['segments', 'transcript'] });
    expect([detector, diarizer, labeller, fused].map(offersSegments)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect([detector, diarizer, labeller, fused].map(offersSpeakers)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(offersTranscript(fused)).toBe(true);
    // Nothing declared is offered nowhere.
    const bare = service({ tasks: ['transcribe'] });
    expect([offersSegments(bare), offersSpeakers(bare), offersTranscript(bare)]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('a transcriber takes segments when it needs or accepts them', () => {
    expect(takesSegments(service({ writes: ['transcript'], needs: ['segments'] }))).toBe(true);
    expect(takesSegments(service({ writes: ['transcript'], accepts: ['segments'] }))).toBe(true);
    expect(takesSegments(service({ writes: ['segments', 'transcript'] }))).toBe(false);
  });

  it('a built-in writes segments, and no method is null', () => {
    expect(methodOf({ builtin: { name: 'silero' } })).toEqual(DETECTOR);
    expect(methodOf({ service: null, builtin: null })).toBe(null);
  });
});

describe('speechSteps', () => {
  it('runs each ticked step that has a method', () => {
    const out = run({ segments: DETECTOR, speakers: null, transcript: WHISPER });
    expect(ons(out)).toEqual([true, false, true]);
    expect(out.speakers).toEqual({ on: false, held: null, missing: null, taken: false });
  });

  it('a transcriber that needs segments runs after a detection, or on a document with proposals', () => {
    const methods = { segments: DETECTOR, speakers: null, transcript: MMS };
    expect(run(methods).transcript).toMatchObject({ on: true, missing: null });
    const alone = run(methods, { segments: false, transcript: true });
    expect(alone.transcript).toMatchObject({ on: false, missing: 'segments' });
    expect(
      run(methods, { segments: false, transcript: true }, { segments: true }).transcript.on,
    ).toBe(true);
  });

  it('one that accepts segments runs with or without a detection', () => {
    const methods = { segments: DETECTOR, speakers: null, transcript: WHISPER };
    expect(ons(run(methods, { segments: false, transcript: true }))).toEqual([false, false, true]);
  });

  it('a transcriber that finds its own segments holds Detect speech', () => {
    const out = run({ segments: DETECTOR, speakers: null, transcript: FUSED });
    expect(out.segments).toEqual({ on: true, held: 'transcript', missing: null, taken: false });
    // Unticked, it holds nothing, and Detect speech is its own again.
    const off = run(
      { segments: DETECTOR, speakers: null, transcript: FUSED },
      { segments: true, transcript: false },
    );
    expect(off.segments).toMatchObject({ on: true, held: null });
    expect(off.transcript.on).toBe(false);
  });

  it('a speaker labeller needs segments, and hands them on to the transcriber', () => {
    const methods = { segments: DETECTOR, speakers: LABELLER, transcript: MMS };
    expect(ons(run(methods))).toEqual([true, true, true]);
    const noDetect = run(methods, { segments: false, speakers: true, transcript: true });
    expect(noDetect.speakers.missing).toBe('segments');
    expect(noDetect.transcript.missing).toBe('segments');
  });

  it('a diarizer that writes segments and speakers holds Detect speech, and makes segments for the transcriber', () => {
    const out = run({ segments: DETECTOR, speakers: DIARIZER, transcript: MMS });
    expect(out.segments).toMatchObject({ on: true, held: 'speakers' });
    expect(ons(out)).toEqual([true, true, true]);
    // The diarizer unticked, MMS needs Detect speech again.
    const off = run(
      { segments: DETECTOR, speakers: DIARIZER, transcript: MMS },
      { segments: false, speakers: false, transcript: true },
    );
    expect(off.transcript.missing).toBe('segments');
  });

  it('the later step holds first, and an earlier step that would hold the same is taken', () => {
    const out = run({ segments: DETECTOR, speakers: DIARIZER, transcript: FUSED });
    expect(out.segments.held).toBe('transcript');
    expect(out.speakers).toEqual({ on: false, held: null, missing: null, taken: true });
  });

  it('a labeller beside a transcriber that finds its own segments cannot run, proposals or not', () => {
    const methods = { segments: DETECTOR, speakers: LABELLER, transcript: FUSED };
    const taken = { on: false, held: null, missing: null, taken: true };
    expect(run(methods).speakers).toEqual(taken);
    expect(run(methods, ALL, { segments: true }).speakers).toEqual(taken);
  });
});

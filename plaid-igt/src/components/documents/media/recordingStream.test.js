import { describe, it, expect } from 'vitest';
import { encodeWav } from '../../../domain/media/wavFixture.js';
import { arrivingBytes, readArriving } from './recordingStream.js';
import { wavEnvelopeOf } from './wavEnvelope.js';

// The whole recording read as it arrives. What matters: the envelope computed
// on the way is the one the whole file gives (wavEnvelopeOf over its Blob,
// which is what the waveform drew before), to the bit, however the bytes are
// cut on the way; every stretch of it handed over early is already final; and
// the file at the end is the file.

// A tone with a shape that changes along it, so a bucket in the wrong place
// shows.
const tone = (seconds, rate, phase = 0) =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, i) => Math.sin(i / 5 + phase) * (((i + phase * 3) % 9) / 9),
  );

// A response whose body comes in pieces of the given sizes, in turn.
const arriving = (bytes, sizes, headers = {}) => {
  let at = 0;
  let k = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) {
        controller.close();
        return;
      }
      const n = sizes[k % sizes.length];
      k += 1;
      controller.enqueue(bytes.slice(at, at + n));
      at += n;
    },
  });
  return new Response(body, {
    headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(bytes.length), ...headers },
  });
};

const run = async (response, envelope) => {
  const said = [];
  await readArriving(response, { envelope, post: (message) => said.push(message) });
  return said;
};

const same = (a, b) => expect(Array.from(a)).toEqual(Array.from(b));

describe('arrivingBytes', () => {
  it('gives a read once its bytes are here, across the pieces they came in', async () => {
    const bytes = arrivingBytes();
    let got = null;
    const reading = bytes.read(2, 7).then((b) => {
      got = b;
    });
    bytes.push(Uint8Array.from([0, 1, 2, 3]));
    await Promise.resolve();
    expect(got).toBeNull();
    bytes.push(Uint8Array.from([4, 5, 6, 7, 8]));
    await reading;
    expect(Array.from(got)).toEqual([2, 3, 4, 5, 6]);
  });

  it('gives what there is of a read past the end once the file has ended', async () => {
    const bytes = arrivingBytes();
    bytes.push(Uint8Array.from([0, 1, 2]));
    const reading = bytes.read(1, 10);
    bytes.end();
    expect(Array.from(await reading)).toEqual([1, 2]);
  });

  it('lets go of what was read and keeps nothing once stopped', async () => {
    const bytes = arrivingBytes();
    bytes.push(Uint8Array.from([0, 1]));
    bytes.push(Uint8Array.from([2, 3]));
    bytes.release(2);
    expect(Array.from(await bytes.read(2, 4))).toEqual([2, 3]);
    bytes.stop();
    bytes.push(Uint8Array.from([4]));
    expect(bytes.loaded).toBe(5);
    expect(Array.from(await bytes.read(4, 5))).toEqual([0]);
  });

  it('fails a waiting read when the file does', async () => {
    const bytes = arrivingBytes();
    const reading = bytes.read(0, 4);
    bytes.fail(new Error('gone'));
    await expect(reading).rejects.toThrow('gone');
  });
});

describe('readArriving', () => {
  const rate = 8000;
  const seconds = 7.3;
  const stereo = encodeWav([tone(seconds, rate), tone(seconds, rate, 2)], rate);
  const mono = encodeWav([tone(seconds, rate, 1)], rate);

  for (const [name, sizes] of [
    ['one piece', [1 << 30]],
    ['pieces of odd sizes', [1, 7, 4093, 3, 65536, 17]],
    ['a byte at a time at first', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000]],
  ]) {
    it(`computes the envelope the whole file gives, to the bit (${name})`, async () => {
      const said = await run(arriving(stereo, sizes), { duration: seconds, perChannel: true });
      const done = said.find((m) => m.type === 'done');
      const whole = await wavEnvelopeOf(new Blob([stereo]), seconds, true);
      same(done.result.envelope.peaks, whole.envelope.peaks);
      expect(done.result.envelope.level).toBe(whole.envelope.level);
      expect(done.result.envelopes).toHaveLength(2);
      done.result.envelopes.forEach((lane, c) => {
        same(lane.peaks, whole.envelopes[c].peaks);
        expect(lane.level).toBe(whole.envelopes[c].level);
      });
      expect(done.result.channelCount).toBe(2);
      // The file is the file.
      same(new Uint8Array(await done.blob.arrayBuffer()), stereo);
      expect(done.blob.type).toBe('audio/wav');
    });
  }

  it('hands over each stretch of the envelope as it is final, in order, with the channels first', async () => {
    const said = await run(arriving(stereo, [3000]), { duration: seconds, perChannel: true });
    const whole = await wavEnvelopeOf(new Blob([stereo]), seconds, true);
    const kinds = said.map((m) => m.type);
    expect(kinds[0]).toBe('head');
    expect(said[0].total).toBe(stereo.length);
    expect(kinds.indexOf('channels')).toBeLessThan(kinds.indexOf('slice'));
    expect(said.find((m) => m.type === 'channels').channels).toBe(2);
    const slices = said.filter((m) => m.type === 'slice');
    expect(slices.length).toBeGreaterThan(2);
    let next = 0;
    for (const slice of slices) {
      expect(slice.from).toBe(next);
      expect(slice.buckets).toBe(whole.envelope.peaks.length);
      same(slice.mono, whole.envelope.peaks.subarray(slice.from, slice.to));
      slice.lanes.forEach((lane, c) =>
        same(lane, whole.envelopes[c].peaks.subarray(slice.from, slice.to)),
      );
      next = slice.to;
    }
    expect(next).toBe(whole.envelope.peaks.length);
    expect(kinds[kinds.length - 1]).toBe('done');
  });

  it('says how far it has come, ending at the whole', async () => {
    let clock = 0;
    const said = [];
    await readArriving(arriving(mono, [1000]), {
      envelope: null,
      post: (m) => said.push(m),
      now: () => (clock += 60),
    });
    const loaded = said.filter((m) => m.type === 'progress').map((m) => m.loaded);
    expect(loaded.length).toBeGreaterThan(3);
    expect([...loaded].sort((a, b) => a - b)).toEqual(loaded);
    expect(loaded[loaded.length - 1]).toBe(mono.length);
  });

  it('computes nothing on the way for a file that is not a WAV, and still gives the file', async () => {
    const bytes = new TextEncoder().encode('ID3 not a wav at all '.repeat(500));
    const said = await run(arriving(bytes, [100]), { duration: 1, perChannel: false });
    expect(said.some((m) => m.type === 'slice' || m.type === 'channels')).toBe(false);
    const done = said.find((m) => m.type === 'done');
    expect(done.result).toBeNull();
    same(new Uint8Array(await done.blob.arrayBuffer()), bytes);
  });

  it('computes nothing on the way when not asked, or when the length is not said', async () => {
    const unasked = await run(arriving(mono, [1000]), null);
    expect(unasked.find((m) => m.type === 'done').result).toBeNull();
    const response = new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(mono);
          c.close();
        },
      }),
    );
    const untold = await run(response, { duration: seconds, perChannel: false });
    expect(untold[0]).toEqual({ type: 'head', total: null });
    expect(untold.find((m) => m.type === 'done').result).toBeNull();
  });

  it('gives a mono envelope with no lanes for one channel', async () => {
    const said = await run(arriving(mono, [5000]), { duration: seconds, perChannel: true });
    const done = said.find((m) => m.type === 'done');
    const whole = await wavEnvelopeOf(new Blob([mono]), seconds, true);
    same(done.result.envelope.peaks, whole.envelope.peaks);
    expect(done.result.envelopes).toBeNull();
    expect(said.filter((m) => m.type === 'slice').every((m) => m.lanes === null)).toBe(true);
  });

  it('refuses a failed answer, and a read that breaks off', async () => {
    await expect(run(new Response('no', { status: 403 }), null)).rejects.toThrow('HTTP 403');
    let sent = 0;
    const breaking = new Response(
      new ReadableStream({
        pull(c) {
          if (sent > 2) c.error(new Error('connection reset'));
          else c.enqueue(mono.slice(sent * 100, (sent += 1) * 100));
        },
      }),
      { headers: { 'Content-Length': String(mono.length) } },
    );
    await expect(run(breaking, { duration: seconds, perChannel: false })).rejects.toThrow(
      'connection reset',
    );
  });
});

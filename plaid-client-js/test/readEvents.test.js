// The one reader of an event stream's lines, for the channels and for a
// service request (src/sse.js).
import { test } from "node:test";
import assert from "node:assert/strict";

import { readEvents } from "../src/sse.js";

const bodyOf = (chunks) => {
  const left = chunks.map((c) => (typeof c === "string" ? new TextEncoder().encode(c) : c));
  return {
    cancelled: false,
    getReader() {
      return {
        read: async () => (left.length ? { done: false, value: left.shift() } : { done: true }),
        cancel: async () => {
          this.cancelled = true;
        },
      };
    },
  };
};

const all = async (chunks, onRead = () => true) => {
  const events = [];
  for await (const e of readEvents(bodyOf(chunks), onRead)) events.push([e.eventType, e.data]);
  return events;
};

test("an event cut anywhere across two reads is one event", async () => {
  const stream = new TextEncoder().encode('event: progress\r\ndata: {"m":"né"}\r\n\r\nevent: result\ndata: {}\n\n');
  const whole = await all([stream]);
  assert.deepEqual(whole, [["progress", '{"m":"né"}'], ["result", "{}"]]);
  for (let i = 1; i < stream.length; i += 1) {
    assert.deepEqual(await all([stream.slice(0, i), stream.slice(i)]), whole, `cut at ${i}`);
  }
});

test("a comment, an event with no data and one the stream ends inside give nothing", async () => {
  assert.deepEqual(await all([": keepalive\n\n", "event: a\n\n", "event: b\ndata: 1\n"]), []);
});

test("onRead is asked before each read is looked at, and false ends the reading", async () => {
  let reads = 0;
  const events = await all(["event: a\ndata: 1\n\n", "event: b\ndata: 2\n\n"], () => (reads += 1) < 2);
  assert.deepEqual(events, [["a", "1"]]);
});

test("a caller that leaves the loop does not cancel the body", async () => {
  const body = bodyOf(["event: a\ndata: 1\n\n"]);
  for await (const _ of readEvents(body, () => true)) break;
  assert.equal(body.cancelled, false);
});

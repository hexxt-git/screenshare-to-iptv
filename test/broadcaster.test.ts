import { expect, test } from "bun:test";
import { Broadcaster } from "../src/broadcaster.ts";

const PAT = packet(0, false, 1);
const PMT = packet(0x1000, false, 2);

function packet(pid: number, keyframe: boolean, marker: number): Uint8Array {
  const bytes = new Uint8Array(188);
  bytes.set([0x47, pid >> 8, pid & 0xff, keyframe ? 0x30 : 0x10, keyframe ? 7 : 0, keyframe ? 0x50 : 0]);
  bytes[187] = marker;
  return bytes;
}

/** A sink that records the marker byte of every packet it receives. */
function recorder(writableLength = 0) {
  const markers: number[] = [];
  return {
    markers,
    writableLength,
    write(bytes: Uint8Array) {
      for (let i = 187; i < bytes.length; i += 188) markers.push(bytes[i]!);
    },
  };
}

test("a client that joins late starts at the last keyframe with tables first", () => {
  const broadcaster = new Broadcaster(1024 * 1024);
  broadcaster.push(Buffer.concat([PAT, PMT, packet(0x100, true, 10), packet(0x100, false, 11)]));
  broadcaster.push(Buffer.concat([packet(0x100, true, 20), packet(0x101, true, 21)]));

  const sink = recorder();
  broadcaster.subscribe(sink);
  broadcaster.push(packet(0x100, false, 22));
  expect(sink.markers).toEqual([1, 2, 20, 21, 22]);
});

test("packets split across chunks are reassembled", () => {
  const broadcaster = new Broadcaster(1024 * 1024);
  const sink = recorder();
  broadcaster.subscribe(sink);
  const data = Buffer.concat([PAT, PMT, packet(0x100, true, 10), packet(0x100, false, 11)]);
  for (let i = 0; i < data.length; i += 100) broadcaster.push(data.subarray(i, i + 100));
  expect(sink.markers).toEqual([1, 2, 10, 11]);
});

test("a client waits for a keyframe when none has been seen", () => {
  const broadcaster = new Broadcaster(1024 * 1024);
  broadcaster.push(Buffer.concat([PAT, PMT, packet(0x100, false, 5)]));
  const sink = recorder();
  broadcaster.subscribe(sink);
  broadcaster.push(packet(0x100, true, 10));
  expect(sink.markers).toEqual([1, 2, 10]);
});

test("a slow client skips to the next keyframe once it catches up", () => {
  const broadcaster = new Broadcaster(1024 * 1024);
  const sink = recorder();
  broadcaster.subscribe(sink);
  broadcaster.push(Buffer.concat([PAT, PMT, packet(0x100, true, 10)]));

  sink.writableLength = 64 * 1024 * 1024;
  broadcaster.push(packet(0x100, false, 11));
  sink.writableLength = 0;
  broadcaster.push(packet(0x100, false, 12));
  broadcaster.push(packet(0x100, true, 20));
  expect(sink.markers).toEqual([1, 2, 10, 1, 2, 20]);
});

test("an unsubscribed client receives nothing more", () => {
  const broadcaster = new Broadcaster(1024 * 1024);
  const sink = recorder();
  const unsubscribe = broadcaster.subscribe(sink);
  unsubscribe();
  broadcaster.push(Buffer.concat([PAT, PMT, packet(0x100, true, 10)]));
  expect(sink.markers).toEqual([]);
  expect(broadcaster.clientCount).toBe(0);
});

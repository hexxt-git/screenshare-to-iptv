export const MIN_MBPS = 0.2;
export const MAX_MBPS = 50;

export interface Settings {
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
}

interface Rung {
  minMbps: number;
  height: number;
  fps: number;
}

// From bench/quality.ts: on screen content a higher resolution scores better even at
// low bitrates, while 60 fps only pays off once bits are plentiful.
const LADDER: Rung[] = [
  { minMbps: 12, height: 1440, fps: 60 },
  { minMbps: 6, height: 1440, fps: 30 },
  { minMbps: 1.5, height: 1080, fps: 30 },
  { minMbps: 0, height: 720, fps: 30 },
];

// MPEG-TS packet headers, PES headers and tables.
const CONTAINER_OVERHEAD = 0.04;

const even = (n: number) => 2 * Math.round(n / 2);

const MAX_BACKLOG_SECONDS = 2;

/** How much unsent stream a live viewer may build up before skipping ahead, in bytes. */
export const backlogBytes = (mbps: number) => Math.max(128 * 1024, (mbps * 1e6 * MAX_BACKLOG_SECONDS) / 8);

/** Splits a total bitrate budget into picture size, frame rate, video and audio. */
export function settingsFor(mbps: number, display: { width: number; height: number }): Settings {
  const rung = LADDER.find((r) => mbps >= r.minMbps)!;
  const height = Math.min(rung.height, display.height);
  const audioKbps = mbps >= 4 ? 192 : mbps >= 1.5 ? 128 : 64;
  return {
    width: even((height * display.width) / display.height),
    height: even(height),
    fps: rung.fps,
    audioKbps,
    videoKbps: Math.floor(mbps * 1000 * (1 - CONTAINER_OVERHEAD) - audioKbps),
  };
}

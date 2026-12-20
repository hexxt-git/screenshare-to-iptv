// Scores encoder settings against reference screen content with VMAF.
//
//   bun bench/quality.ts <experiment> [work dir]
//
// Prints one JSON line per run: clip, settings, achieved bitrate, encode speed, VMAF.

import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { referenceClips, REFERENCE } from "./clips.ts";

interface Run {
  mbps: number;
  height: number;
  fps: number;
  /** ffmpeg video encoder arguments, given the video bitrate in kbit/s. */
  encoder: (kbps: number, fps: number) => string[];
  label: string;
}

const SCORE_SIZE = "1920x1248";

const x264 = (preset: string, extra: string[] = []) => (kbps: number, fps: number) => [
  "-c:v", "libx264", "-preset", preset, "-profile:v", "high",
  "-b:v", `${kbps}k`, "-maxrate", `${kbps}k`, "-bufsize", `${kbps * 2}k`, "-g", String(fps * 2), ...extra,
];

const videotoolbox = (codec: string) => (kbps: number, fps: number) => [
  "-c:v", `${codec}_videotoolbox`, "-b:v", `${kbps}k`, "-maxrate", `${kbps}k`, "-bufsize", `${kbps * 2}k`,
  "-g", String(fps * 2), "-realtime", "1", ...(codec === "hevc" ? ["-tag:v", "hvc1"] : ["-profile:v", "high"]),
];

const experiments: Record<string, () => Run[]> = {
  /** Which picture size and frame rate wins at each bitrate. */
  ladder: () =>
    [2, 4, 6, 10, 16, 25].flatMap((mbps) =>
      [720, 1080, 1440].flatMap((height) =>
        [30, 60].map((fps) => ({ mbps, height, fps, encoder: x264("fast"), label: "x264 fast" })),
      ),
    ),
};

function even(n: number) {
  return 2 * Math.round(n / 2);
}

function score(reference: string, encoded: string): number {
  const graph = [
    `[0:v]scale=${SCORE_SIZE}:flags=bicubic,fps=${REFERENCE.fps},setpts=PTS-STARTPTS[distorted]`,
    `[1:v]scale=${SCORE_SIZE}:flags=bicubic,setpts=PTS-STARTPTS[reference]`,
    `[distorted][reference]libvmaf=n_threads=10:log_fmt=json:log_path=/dev/stdout`,
  ].join(";");
  const result = Bun.spawnSync(
    ["ffmpeg", "-v", "error", "-i", encoded, "-i", reference, "-lavfi", graph, "-f", "null", "-"],
    { stderr: "inherit" },
  );
  const match = result.stdout.toString().match(/"vmaf":\s*\{[^}]*"mean":\s*([\d.]+)/);
  if (!match) throw new Error(`No VMAF score for ${encoded}`);
  return Number(match[1]);
}

const name = process.argv[2] ?? "ladder";
const workDir = process.argv[3] ?? join(import.meta.dir, "../.build/bench");
const runs = experiments[name]?.();
if (!runs) throw new Error(`Unknown experiment ${name}. Known: ${Object.keys(experiments).join(", ")}`);

const clips = referenceClips(workDir);
const resultsFile = join(workDir, `${name}.jsonl`);
mkdirSync(workDir, { recursive: true });

for (const run of runs) {
  const width = even((run.height * REFERENCE.width) / REFERENCE.height);
  const kbps = Math.floor(run.mbps * 1000 * 0.96 - (run.mbps >= 4 ? 192 : 128));
  for (const [clip, reference] of Object.entries(clips)) {
    const encoded = join(workDir, "encoded.ts");
    const started = performance.now();
    const result = Bun.spawnSync(
      ["ffmpeg", "-v", "error", "-y", "-i", reference,
       "-vf", `scale=${width}x${run.height}:flags=lanczos,fps=${run.fps}`,
       ...run.encoder(kbps, run.fps), "-an", encoded],
      { stderr: "inherit" },
    );
    if (!result.success) throw new Error(`Encode failed: ${run.label}`);
    const seconds = (performance.now() - started) / 1000;
    const line = {
      clip, mbps: run.mbps, size: `${width}x${run.height}`, fps: run.fps, label: run.label,
      kbps: Math.round((statSync(encoded).size * 8) / REFERENCE.seconds / 1000),
      speed: Number((REFERENCE.seconds / seconds).toFixed(2)),
      vmaf: Number(score(reference, encoded).toFixed(2)),
    };
    console.log(JSON.stringify(line));
    appendFileSync(resultsFile, JSON.stringify(line) + "\n");
  }
}

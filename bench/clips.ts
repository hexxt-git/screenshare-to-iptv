import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Reference clips stand in for a 16:10-ish Retina screen. */
export const REFERENCE = { width: 2880, height: 1872, fps: 60, seconds: 6 };

const root = join(import.meta.dir, "..");
const size = `${REFERENCE.width}x${REFERENCE.height}`;
const rate = String(REFERENCE.fps);

function run(command: string[], what: string) {
  if (!Bun.spawnSync(command, { stderr: "inherit" }).success) throw new Error(`Could not ${what}`);
}

/** A tall image of this project's source code, as an editor would show it. */
function codeImage(dir: string, fontSize: number): string {
  const renderer = join(dir, "render-text");
  if (!existsSync(renderer)) {
    run(["swiftc", "-O", "-suppress-warnings", join(import.meta.dir, "render-text.swift"), "-o", renderer], "build renderer");
  }
  const textFile = join(dir, "source.txt");
  const files = readdirSync(join(root, "src")).map((name) => join(root, "src", name));
  writeFileSync(textFile, [join(root, "native/capture.swift"), ...files].map((path) => readFileSync(path, "utf8")).join("\n"));

  const image = join(dir, `code-${fontSize}.png`);
  if (!existsSync(image)) run([renderer, textFile, String(REFERENCE.width), String(fontSize), image], "render text");
  return image;
}

/** ffmpeg input arguments and a filtergraph whose output is labelled [out]. */
function clipSources(dir: string): Record<string, string[]> {
  const loop = (image: string) => ["-loop", "1", "-framerate", rate, "-i", image];
  const crop = `crop=${REFERENCE.width}:${REFERENCE.height}:0`;
  return {
    // Reading and scrolling code or documents.
    text: [...loop(codeImage(dir, 30)), "-filter_complex", `[0:v]${crop}:'t*240'[out]`],
    // A video playing in a window over a static desktop.
    window: [
      ...loop(codeImage(dir, 26)),
      "-f", "lavfi", "-i", `testsrc2=s=1600x900:r=${rate}`,
      "-filter_complex", `[0:v]${crop}:0[desk];[desk][1:v]overlay=x=640:y=480[out]`,
    ],
    // Full-screen motion with fine detail, like games or sport.
    motion: [
      "-f", "lavfi", "-i", `mandelbrot=s=${size}:r=${rate}:start_scale=3:end_scale=0.05:end_pts=${REFERENCE.seconds * REFERENCE.fps}`,
      "-filter_complex", "[0:v]hue=H=t*40[out]",
    ],
  };
}

/** Renders the lossless reference clips once and returns their paths. */
export function referenceClips(dir: string): Record<string, string> {
  mkdirSync(dir, { recursive: true });
  const clips: Record<string, string> = {};
  for (const [name, sources] of Object.entries(clipSources(dir))) {
    const path = join(dir, `${name}.mkv`);
    clips[name] = path;
    if (existsSync(path)) continue;
    console.log(`Rendering ${name} reference...`);
    run(
      ["ffmpeg", "-v", "error", "-y", ...sources, "-map", "[out]", "-t", String(REFERENCE.seconds), "-r", rate,
       "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", path],
      `render ${name}`,
    );
  }
  return clips;
}

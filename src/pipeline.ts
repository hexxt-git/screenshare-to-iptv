import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { Broadcaster } from "./broadcaster.ts";
import { encoderArgs, type Source } from "./encoder.ts";
import { log, logQuiet, logStream } from "./log.ts";
import type { Settings } from "./settings.ts";

const RESTART_DELAY_MS = 2000;
const STATS_INTERVAL_MS = 60_000;
// Exit codes of native/capture.swift that a restart cannot fix.
const FATAL_CAPTURE_EXITS = new Set([10, 11, 12]);

interface Options {
  settings: Settings;
  broadcaster: Broadcaster;
  workDir: string;
  source: Source;
}

/** Runs capture and encoding until `stop` is called, restarting them if they die. */
export class Pipeline {
  private processes: Subprocess[] = [];
  private stopped = false;
  private stopping = Promise.withResolvers<void>();

  constructor(private options: Options) {}

  /** Resolves when the pipeline is stopped or capture ends for good. */
  async run() {
    while (!this.stopped) {
      const fatal = await this.runOnce();
      this.options.broadcaster.reset();
      if (fatal || this.stopped) return;
      log(`pipeline interrupted, restarting in ${RESTART_DELAY_MS / 1000}s`);
      await Promise.race([Bun.sleep(RESTART_DELAY_MS), this.stopping.promise]);
    }
  }

  stop() {
    this.stopped = true;
    this.stopping.resolve();
    this.killAll();
  }

  private killAll() {
    for (const process of this.processes) process.kill("SIGKILL");
  }

  private async runOnce(): Promise<boolean> {
    const { settings, broadcaster, workDir, source } = this.options;
    const helper = source.kind === "screen" ? source.helper : undefined;
    const fifos = helper ? this.makeFifos() : undefined;

    const args = encoderArgs({ source, fifos, settings, hlsDir: workDir });
    logQuiet(`encoder command: ${args.join(" ")}`);
    const encoder = Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    log(`encoder started (pid ${encoder.pid})`);
    this.processes = [encoder];
    const outputs = [logStream("ffmpeg:", encoder.stderr)];

    let capture: Subprocess<"ignore", "ignore", "pipe"> | undefined;
    if (helper && fifos) {
      const { width, height, fps } = settings;
      const app = source.kind === "screen" && source.app ? [source.app] : [];
      capture = Bun.spawn([helper, "stream", `${width}`, `${height}`, `${fps}`, fifos.video, fifos.audio, ...app], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      log(`capture started (pid ${capture.pid})`);
      this.processes.push(capture);
      outputs.push(logStream("capture:", capture.stderr));
    }

    let bytes = 0;
    const started = Date.now();
    const pump = (async () => {
      for await (const chunk of encoder.stdout) {
        bytes += chunk.length;
        broadcaster.push(chunk);
      }
    })();
    const stats = setInterval(() => {
      const seconds = (Date.now() - started) / 1000;
      log(
        `encoder output ${((bytes * 8) / seconds / 1e6).toFixed(2)} Mbps average, ` +
          `${(bytes / 1e6).toFixed(1)} MB in ${Math.round(seconds)}s, ${broadcaster.clientCount} live viewers`,
      );
    }, STATS_INTERVAL_MS);

    await Promise.race(this.processes.map((process) => process.exited));
    clearInterval(stats);
    const fatal = FATAL_CAPTURE_EXITS.has(capture?.exitCode ?? 0);
    this.killAll();
    await Promise.all([pump, ...outputs, ...this.processes.map((process) => process.exited)]);
    log(`encoder exited with ${encoder.exitCode ?? encoder.signalCode}`);
    if (capture) log(`capture exited with ${capture.exitCode ?? capture.signalCode}`);
    return fatal;
  }

  private makeFifos() {
    const fifos = { video: join(this.options.workDir, "video.raw"), audio: join(this.options.workDir, "audio.raw") };
    for (const path of Object.values(fifos)) {
      rmSync(path, { force: true });
      if (!Bun.spawnSync(["mkfifo", path]).success) throw new Error(`Could not create ${path}`);
    }
    return fifos;
  }
}

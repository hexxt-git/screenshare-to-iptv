import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { Broadcaster } from "./broadcaster.ts";
import { encoderArgs, type Source } from "./encoder.ts";
import type { Settings } from "./settings.ts";

const RESTART_DELAY_MS = 2000;
// Exit codes of native/capture.swift that a restart cannot fix.
const FATAL_CAPTURE_EXITS = new Set([10, 11]);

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
      console.error("Stream interrupted, restarting...");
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

    const encoder = Bun.spawn(encoderArgs({ source, fifos, settings, hlsDir: workDir }), {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    this.processes = [encoder];

    let capture: Subprocess | undefined;
    if (helper && fifos) {
      const { width, height, fps } = settings;
      capture = Bun.spawn([helper, "stream", `${width}`, `${height}`, `${fps}`, fifos.video, fifos.audio], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      });
      this.processes.push(capture);
    }

    const pump = (async () => {
      for await (const chunk of encoder.stdout) broadcaster.push(chunk);
    })();

    await Promise.race(this.processes.map((process) => process.exited));
    const fatal = FATAL_CAPTURE_EXITS.has(capture?.exitCode ?? 0);
    this.killAll();
    await Promise.all([pump, ...this.processes.map((process) => process.exited)]);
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

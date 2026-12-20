import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Broadcaster } from "./broadcaster.ts";
import { buildCapture, displaySize } from "./capture.ts";
import { Pipeline } from "./pipeline.ts";
import { startServer } from "./server.ts";
import { MAX_MBPS, MIN_MBPS, settingsFor } from "./settings.ts";
import { openFunnel } from "./tailscale.ts";

const USAGE = `Stream this computer's screen and sound as an IPTV channel.

Usage: bun start [Mbps] [options]

  Mbps            Total bitrate, ${MIN_MBPS} to ${MAX_MBPS} (default 6). Resolution and
                  frame rate are picked to give the best picture for it.
  --port <n>      Local port (default 8080)
  --local         Do not open the Tailscale Funnel
  --test          Stream a test pattern instead of the screen
  --help          Show this help
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        port: { type: "string", default: "8080" },
        local: { type: "boolean", default: false },
        test: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    return fail(`${(error as Error).message}\n\n${USAGE}`);
  }
}

const { values, positionals } = readArgs();
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const mbps = Number(positionals[0] ?? 6);
if (!(mbps >= MIN_MBPS && mbps <= MAX_MBPS)) fail(`Mbps must be a number from ${MIN_MBPS} to ${MAX_MBPS}.`);
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Port must be a number from 1 to 65535.");

const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find((address) => address?.family === "IPv4" && !address.internal && !address.address.startsWith("100."))?.address;

const workDir = mkdtempSync(join(tmpdir(), "screenshare-"));
process.on("exit", () => rmSync(workDir, { recursive: true, force: true }));

try {
  const helper = values.test ? undefined : buildCapture();
  const settings = settingsFor(mbps, helper ? displaySize(helper) : { width: 3840, height: 2160 });
  const broadcaster = new Broadcaster();
  const server = await startServer({ port, hlsDir: workDir, broadcaster });
  const pipeline = new Pipeline({ settings, broadcaster, workDir, helper });
  const funnel = values.local ? undefined : openFunnel(port);

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => pipeline.stop());
  process.on("exit", () => funnel?.close());

  console.log(`\n${mbps} Mbps: ${settings.width}x${settings.height}, ${settings.fps} fps\n`);
  console.log(`Local     http://localhost:${port}/playlist.m3u`);
  if (lanAddress) console.log(`Network   http://${lanAddress}:${port}/playlist.m3u`);
  funnel?.url.then((url) => console.log(`Internet  ${url}/playlist.m3u`));
  funnel?.exited.then(() => console.error("Tailscale Funnel closed."));
  console.log("\nOpen an address without /playlist.m3u to watch in a browser. Ctrl+C stops.\n");

  await pipeline.run();
  server.closeAllConnections();
  server.close();
  process.exit(0);
} catch (error) {
  fail((error as Error).message);
}

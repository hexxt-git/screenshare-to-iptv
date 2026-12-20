import { logQuiet, logStream } from "./log.ts";

interface Status {
  BackendState: string;
  Self?: { DNSName?: string };
}

export interface Funnel {
  /** Resolves with the public address once the funnel is live. */
  url: Promise<string>;
  exited: Promise<number>;
  close(): void;
}

function status(): Status {
  const result = Bun.spawnSync(["tailscale", "status", "--json"]);
  if (result.stdout.length === 0) throw new Error("Tailscale is not available. Is the app installed and open?");
  return JSON.parse(result.stdout.toString());
}

/** Exposes a local port on the public internet until `close` is called. */
export function openFunnel(port: number): Funnel {
  if (status().BackendState !== "Running") {
    console.log("Connecting Tailscale...");
    const up = Bun.spawnSync(["tailscale", "up"], { stdout: "inherit", stderr: "inherit" });
    if (!up.success) throw new Error("Could not connect Tailscale.");
  }
  const host = status().Self?.DNSName?.replace(/\.$/, "");
  if (!host) throw new Error("Tailscale has no DNS name for this computer. Enable MagicDNS.");

  // The macOS launcher is a shell script that does not forward signals, so the
  // command gets its own process group and the whole group is signalled.
  const process = Bun.spawn(["tailscale", "funnel", "--yes", String(port)], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  logStream("funnel:", process.stderr);

  const { promise, resolve } = Promise.withResolvers<string>();
  (async () => {
    const decoder = new TextDecoder();
    let output = "";
    let shown = 0;
    let live = false;
    for await (const chunk of process.stdout) {
      const text = decoder.decode(chunk, { stream: true });
      for (const line of text.split("\n")) if (line.trim()) logQuiet(`funnel: ${line.trim()}`);
      if (live) continue;
      output += text;
      if (output.includes("Available on the internet")) {
        live = true;
        resolve(`https://${host}`);
      } else if (output.includes("https://login.tailscale.com")) {
        console.log(output.slice(shown).trimEnd());
        shown = output.length;
      }
    }
  })();

  return {
    url: promise,
    exited: process.exited,
    close() {
      if (process.exitCode === null) globalThis.process.kill(-process.pid, "SIGTERM");
    },
  };
}

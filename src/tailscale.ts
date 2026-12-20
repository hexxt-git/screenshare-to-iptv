interface Status {
  BackendState: string;
  Self?: { DNSName?: string };
}

function status(): Status {
  const result = Bun.spawnSync(["tailscale", "status", "--json"]);
  if (result.stdout.length === 0) throw new Error("Tailscale is not available. Is the app installed and open?");
  return JSON.parse(result.stdout.toString());
}

/** Exposes a local port on the public internet. The funnel closes with the returned process. */
export function openFunnel(port: number) {
  if (status().BackendState !== "Running") {
    console.log("Connecting Tailscale...");
    const up = Bun.spawnSync(["tailscale", "up"], { stdout: "inherit", stderr: "inherit" });
    if (!up.success) throw new Error("Could not connect Tailscale.");
  }
  const host = status().Self?.DNSName?.replace(/\.$/, "");
  if (!host) throw new Error("Tailscale has no DNS name for this computer. Enable MagicDNS.");

  const process = Bun.spawn(["tailscale", "funnel", "--yes", String(port)], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
  });
  return { url: `https://${host}`, process };
}

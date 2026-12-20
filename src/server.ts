import { join } from "node:path";
import type { Broadcaster } from "./broadcaster.ts";

const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Screen</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  video { width: 100%; height: 100%; object-fit: contain; }
</style>
<video src="/hls/live.m3u8" controls autoplay muted playsinline></video>
</html>
`;

/** Public origin of a request, taking the Tailscale proxy into account. */
function originOf(request: Request): string {
  const url = new URL(request.url);
  const protocol = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  return `${protocol}://${host}`;
}

function playlist(origin: string): string {
  return [
    "#EXTM3U",
    '#EXTINF:-1 tvg-id="screen.hls" tvg-name="Screen" group-title="Computer",Screen',
    `${origin}/hls/live.m3u8`,
    '#EXTINF:-1 tvg-id="screen.ts" tvg-name="Screen (low delay)" group-title="Computer",Screen (low delay)',
    `${origin}/live.ts`,
    "",
  ].join("\n");
}

export function startServer(options: { port: number; hlsDir: string; broadcaster: Broadcaster }) {
  const { port, hlsDir, broadcaster } = options;

  const sendPlaylist = (request: Request) =>
    new Response(playlist(originOf(request)), { headers: { ...HEADERS, "Content-Type": "audio/x-mpegurl" } });

  return Bun.serve({
    port,
    hostname: "0.0.0.0",
    idleTimeout: 0,
    routes: {
      "/": () => new Response(PAGE, { headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } }),
      "/playlist.m3u": sendPlaylist,
      "/playlist.m3u8": sendPlaylist,

      "/live.ts": (request) =>
        new Response(request.method === "HEAD" ? null : broadcaster.subscribe(), {
          headers: { ...HEADERS, "Content-Type": "video/mp2t" },
        }),

      "/hls/:file": async (request) => {
        const name = request.params.file;
        if (!/^(live\.m3u8|\d+\.ts)$/.test(name)) return new Response("Not found", { status: 404 });
        const file = Bun.file(join(hlsDir, name));
        if (!(await file.exists())) return new Response("Not ready", { status: 404, headers: HEADERS });
        const type = name.endsWith(".ts") ? "video/mp2t" : "application/vnd.apple.mpegurl";
        return new Response(file, { headers: { ...HEADERS, "Content-Type": type } });
      },
    },
    fetch: () => new Response("Not found", { status: 404 }),
  });
}

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Broadcaster } from "./broadcaster.ts";
import { log, logQuiet } from "./log.ts";
import { type Credentials, xtream } from "./xtream.ts";

const HLS_JS = Bun.resolveSync("hls.js/dist/hls.min.js", import.meta.dir);
const HEADERS ={ "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Screen</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  video { width: 100%; height: 100%; object-fit: contain; }
</style>
<video controls autoplay muted playsinline></video>
<script src="/hls.min.js"></script>
<script>
  const video = document.querySelector("video");
  const source = "/hls/live.m3u8";
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = source;
  } else if (Hls.isSupported()) {
    const hls = new Hls({ liveSyncDurationCount: 2 });
    hls.loadSource(source);
    hls.attachMedia(video);
  }
</script>
</html>
`;

/** Public origin of a request, taking the Tailscale proxy into account. */
function originOf(request: IncomingMessage): string {
  const header = (name: string) => request.headers[name]?.toString().split(",")[0]?.trim();
  const protocol = header("x-forwarded-proto") ?? "http";
  const host = header("x-forwarded-host") ?? header("host") ?? "localhost";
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

function reply(response: ServerResponse, status: number, type: string, body?: string) {
  response.writeHead(status, { ...HEADERS, "Content-Type": type });
  response.end(body);
}

/** The HLS playlist with absolute segment paths, so it works from any URL. */
async function sendHlsPlaylist(hlsDir: string, response: ServerResponse) {
  const text = await Bun.file(join(hlsDir, "live.m3u8")).text().catch(() => undefined);
  if (!text) return reply(response, 404, "text/plain", "Not ready");
  reply(response, 200, "application/vnd.apple.mpegurl", text.replace(/^(\d+\.ts)$/gm, "/hls/$1"));
}

async function sendHlsFile(hlsDir: string, name: string, response: ServerResponse) {
  if (name === "live.m3u8") return sendHlsPlaylist(hlsDir, response);
  if (!/^\d+\.ts$/.test(name)) return reply(response, 404, "text/plain", "Not found");
  const path = join(hlsDir, name);
  const info = await stat(path).catch(() => undefined);
  if (!info) return reply(response, 404, "text/plain", "Not ready");
  const type = name.endsWith(".ts") ? "video/mp2t" : "application/vnd.apple.mpegurl";
  response.writeHead(200, { ...HEADERS, "Content-Type": type, "Content-Length": info.size });
  if (response.req.method === "HEAD") return response.end();
  createReadStream(path)
    .on("error", () => response.destroy())
    .pipe(response);
}

function sendLiveStream(broadcaster: Broadcaster, request: IncomingMessage, response: ServerResponse) {
  response.writeHead(200, { ...HEADERS, "Content-Type": "video/mp2t" });
  if (request.method === "HEAD") return response.end();
  request.socket.setNoDelay(true);
  const client = clientOf(request);
  const unsubscribe = broadcaster.subscribe(response, (event) => log(`viewer ${client} ${event}`));
  log(`viewer ${client} joined the live stream (${broadcaster.clientCount} watching)`);
  request.on("close", () => {
    unsubscribe();
    log(`viewer ${client} left the live stream (${broadcaster.clientCount} watching)`);
  });
}

const clientOf = (request: IncomingMessage) =>
  request.headers["x-forwarded-for"]?.toString() ?? request.socket.remoteAddress ?? "?";

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;

/** Logs every request when it ends: who, what, result, size, time and the headers players vary on. */
function logRequest(request: IncomingMessage, response: ServerResponse, path: string) {
  const started = Date.now();
  const sentBefore = request.socket.bytesWritten;
  const headers = ["user-agent", "range", "referer", "x-forwarded-proto", "host"]
    .map((name) => request.headers[name] && `${name}="${request.headers[name]}"`)
    .filter(Boolean)
    .join(" ");
  const quiet = /^\/hls\/\d+\.ts$/.test(path) || path === "/hls.min.js";
  (quiet ? logQuiet : log)(`http ${clientOf(request)} ${request.method} ${request.url} started ${headers}`);
  response.on("close", () => {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const sent = megabytes(request.socket.bytesWritten - sentBefore);
    const ended = response.writableFinished ? "" : " (closed early)";
    const line = `http ${clientOf(request)} ${request.method} ${request.url} ${response.statusCode} ${sent} ${seconds}s${ended} ${headers}`;
    (quiet ? logQuiet : log)(line);
  });
}

/** True if something already accepts connections on the loopback port. */
async function portTaken(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

export async function startServer(options: {
  port: number;
  hlsDir: string;
  broadcaster: Broadcaster;
  credentials: Credentials;
}) {
  const { port, hlsDir, broadcaster, credentials } = options;
  // macOS lets another program hold 127.0.0.1 while this one holds 0.0.0.0,
  // and Funnel would then forward to the other program.
  if (await portTaken(port)) throw new Error(`Port ${port} is already in use. Pick another with --port.`);

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    logRequest(request, response, path);
    if (request.method === "POST") {
      // Some Xtream apps post their login as a form.
      let body = "";
      for await (const chunk of request) if ((body += chunk).length > 4096) break;
      for (const [key, value] of new URLSearchParams(body)) url.searchParams.set(key, value);
    } else if (request.method !== "GET" && request.method !== "HEAD") {
      return reply(response, 405, "text/plain");
    }

    const api = xtream(request, url, credentials);
    if (api) {
      if ("denied" in api) return reply(response, 401, "text/plain", "Wrong username or password");
      if ("json" in api) return reply(response, 200, "application/json", JSON.stringify(api.json));
      if ("text" in api) return reply(response, 200, api.type, api.text);
      if (api.stream === "hls") return void sendHlsPlaylist(hlsDir, response);
      return sendLiveStream(broadcaster, request, response);
    }

    if (path === "/") return reply(response, 200, "text/html; charset=utf-8", PAGE);
    if (path === "/hls.min.js") {
      response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "max-age=86400" });
      return void createReadStream(HLS_JS).pipe(response);
    }
    if (path === "/playlist.m3u" || path === "/playlist.m3u8")
      return reply(response, 200, "audio/x-mpegurl", playlist(originOf(request)));
    if (path === "/live.ts") return sendLiveStream(broadcaster, request, response);
    if (path.startsWith("/hls/")) return void sendHlsFile(hlsDir, path.slice(5), response);
    reply(response, 404, "text/plain", "Not found");
  });

  server.requestTimeout = 0;
  server.keepAliveTimeout = 30_000;

  return new Promise<typeof server>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "EADDRINUSE" ? new Error(`Port ${port} is already in use. Pick another with --port.`) : error),
    );
    server.listen(port, "0.0.0.0", () => resolve(server));
  });
}

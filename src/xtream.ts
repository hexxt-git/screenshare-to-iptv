// A minimal Xtream Codes API, which many TV IPTV apps speak instead of plain M3U.

import type { IncomingMessage } from "node:http";

const STREAM_ID = 1;
const CATEGORY_ID = "1";

export type XtreamReply =
  | { json: unknown }
  | { text: string; type: string }
  | { stream: "ts" | "hls" }
  | { denied: true };

export interface Credentials {
  username: string;
  password: string;
}

interface Origin {
  protocol: string;
  host: string;
  port: string;
}

function originOf(request: IncomingMessage): Origin {
  const header = (name: string) => request.headers[name]?.toString().split(",")[0]?.trim();
  const forwarded = header("x-forwarded-proto");
  const protocol = forwarded ?? "http";
  const [host = "localhost", port] = (header("x-forwarded-host") ?? header("host") ?? "localhost").split(":");
  // Some players leave the port out of Host; a direct request still arrived on this server's port.
  const fallback = forwarded ? (protocol === "https" ? "443" : "80") : String(request.socket.localPort);
  return { protocol, host, port: port ?? fallback };
}

function account(username: string, password: string, origin: Origin) {
  const now = Math.floor(Date.now() / 1000);
  return {
    user_info: {
      username,
      password,
      message: "",
      auth: 1,
      status: "Active",
      // Some apps read a missing date as already expired.
      exp_date: "4102444800",
      is_trial: "0",
      active_cons: "0",
      created_at: String(now),
      max_connections: "100",
      allowed_output_formats: ["m3u8", "ts"],
    },
    server_info: {
      url: origin.host,
      // Apps build stream URLs from url and port, often ignoring the protocol fields.
      port: origin.port,
      https_port: origin.protocol === "https" ? origin.port : "443",
      server_protocol: origin.protocol,
      rtmp_port: "0",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      timestamp_now: now,
      time_now: new Date().toISOString().slice(0, 19).replace("T", " "),
    },
  };
}

const CATEGORY = { category_id: CATEGORY_ID, category_name: "Computer", parent_id: 0 };

const streamUrl = (username: string, password: string, origin: Origin, extension: string) =>
  `${origin.protocol}://${origin.host}:${origin.port}/live/` +
  `${encodeURIComponent(username)}/${encodeURIComponent(password)}/${STREAM_ID}.${extension}`;

function channel(username: string, password: string, origin: Origin) {
  return {
    num: 1,
    name: "Screen",
    stream_type: "live",
    stream_id: STREAM_ID,
    stream_icon: "",
    epg_channel_id: "",
    added: "0",
    category_id: CATEGORY_ID,
    category_ids: [Number(CATEGORY_ID)],
    custom_sid: "",
    tv_archive: 0,
    // Some apps play this URL as is instead of building one from server_info.
    direct_source: streamUrl(username, password, origin, "ts"),
    container_extension: "ts",
    tv_archive_duration: 0,
  };
}

function playerApi(action: string | null, username: string, password: string, origin: Origin): unknown {
  switch (action) {
    case null:
    case "":
      return account(username, password, origin);
    case "get_live_categories":
      return [CATEGORY];
    case "get_live_streams":
      return [channel(username, password, origin)];
    case "get_short_epg":
    case "get_simple_data_table":
      return { epg_listings: [] };
    default:
      return [];
  }
}

function m3u(username: string, password: string, origin: Origin, output: string | null): string {
  const extension = output === "m3u8" || output === "hls" ? "m3u8" : "ts";
  return [
    "#EXTM3U",
    `#EXTINF:-1 tvg-id="" tvg-name="Screen" tvg-logo="" group-title="Computer",Screen`,
    streamUrl(username, password, origin, extension),
    "",
  ].join("\n");
}

/** Answers an Xtream Codes request, or returns undefined when the path is not one. */
export function xtream(request: IncomingMessage, url: URL, credentials: Credentials): XtreamReply | undefined {
  // People often paste a playlist address as the server, so apps send /playlist.m3u/player_api.php.
  const path = url.pathname.replace(/^.*\/((?:player_api|panel_api|get|xmltv)\.php)$/, "/$1");
  const username = url.searchParams.get("username") ?? "";
  const password = url.searchParams.get("password") ?? "";
  const allowed = (user: string, pass: string) => user === credentials.username && pass === credentials.password;

  if (path === "/player_api.php" || path === "/panel_api.php") {
    if (!allowed(username, password)) return { json: { user_info: { auth: 0 } } };
    return { json: playerApi(url.searchParams.get("action"), username, password, originOf(request)) };
  }
  if (path === "/get.php") {
    if (!allowed(username, password)) return { denied: true };
    return { text: m3u(username, password, originOf(request), url.searchParams.get("output")), type: "audio/x-mpegurl" };
  }
  if (path === "/xmltv.php")
    return { text: '<?xml version="1.0" encoding="UTF-8"?>\n<tv></tv>\n', type: "application/xml" };

  // .../<user>/<pass>/<id>.<ext>, usually under /live.
  const match = path.match(/\/([^/]+)\/([^/]+)\/(\d+)(?:\.(ts|m3u8))?$/);
  if (!match || Number(match[3]) !== STREAM_ID) return undefined;
  if (!allowed(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!))) return { denied: true };
  return { stream: match[4] === "m3u8" ? "hls" : "ts" };
}

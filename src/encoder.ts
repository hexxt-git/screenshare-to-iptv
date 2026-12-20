import type { Settings } from "./settings.ts";

const SEGMENT_SECONDS = 1;

/** What the channel shows. */
export type Source =
  | { kind: "screen"; helper: string; app?: string }
  | { kind: "file"; path: string; hasAudio: boolean }
  | { kind: "test" };

export function videoArgs({ fps, videoKbps }: Settings): string[] {
  return [
    "-c:v", "libx264",
    "-preset", "fast",
    "-profile:v", "high",
    "-b:v", `${videoKbps}k`,
    "-maxrate", `${videoKbps}k`,
    "-bufsize", `${videoKbps}k`,
    "-g", String(fps * SEGMENT_SECONDS),
    // No lookahead or B-frames, so frames leave the encoder as soon as they arrive.
    "-x264-params", "rc-lookahead=0:sync-lookahead=0:bframes=0:mbtree=0",
  ];
}

export interface EncoderInput {
  source: Source;
  /** Raw stream FIFOs written by the capture helper, for a screen source. */
  fifos?: { video: string; audio: string };
  settings: Settings;
  hlsDir: string;
}

function inputArgs({ source, fifos, settings }: EncoderInput): { input: string[]; audio: string; resize: boolean } {
  const { width, height, fps } = settings;
  const silence = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"];
  switch (source.kind) {
    case "screen":
      return {
        input: [
          "-f", "rawvideo", "-pixel_format", "nv12",
          "-video_size", `${width}x${height}`, "-framerate", String(fps), "-i", fifos!.video,
          "-f", "f32le", "-ar", "48000", "-ch_layout", "stereo", "-i", fifos!.audio,
        ],
        audio: "1:a",
        resize: false,
      };
    case "file":
      return {
        input: ["-re", "-stream_loop", "-1", "-i", source.path, ...(source.hasAudio ? [] : silence)],
        audio: source.hasAudio ? "0:a:0" : "1:a",
        resize: true,
      };
    case "test":
      return {
        input: [
          "-re", "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${fps}`,
          "-re", "-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:sample_rate=48000",
        ],
        audio: "1:a",
        resize: false,
      };
  }
}

/** Encodes once, writing HLS files to `hlsDir` and MPEG-TS to stdout. */
export function encoderArgs(options: EncoderInput): string[] {
  const { settings, hlsDir } = options;
  const { width, height, fps, audioKbps } = settings;
  const { input, audio, resize } = inputArgs(options);

  const filters = [
    ...(resize ? [`scale=${width}:${height}:flags=lanczos`, `fps=${fps}`] : []),
    "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    "format=yuv420p",
  ];

  const hls = [
    "f=hls",
    `hls_time=${SEGMENT_SECONDS}`,
    "hls_list_size=10",
    "hls_flags=delete_segments+independent_segments+append_list+omit_endlist+temp_file",
    `hls_segment_filename=${hlsDir}/%d.ts`,
  ].join(":");

  return [
    "ffmpeg", "-hide_banner", "-loglevel", "warning", "-nostats", "-nostdin",
    ...input,
    "-map", "0:v:0", "-map", audio,
    "-vf", filters.join(","),
    ...videoArgs(settings),
    "-c:a", "aac_at", "-b:a", `${audioKbps}k`, "-ac", "2", "-ar", "48000",
    "-muxdelay", "0", "-muxpreload", "0",
    "-f", "tee", `[${hls}]${hlsDir}/live.m3u8|[f=mpegts:flush_packets=1]pipe:1`,
  ];
}

/** Picture size and whether there is sound, for a video file. */
export function probeVideo(path: string): { width: number; height: number; hasAudio: boolean } {
  const result = Bun.spawnSync(
    ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "json", path],
    { stderr: "pipe" },
  );
  if (!result.success) throw new Error(`Cannot read video ${path}: ${result.stderr.toString().trim()}`);
  const streams: { codec_type: string; width?: number; height?: number }[] = JSON.parse(result.stdout.toString()).streams;
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video?.width || !video.height) throw new Error(`${path} has no video.`);
  return { width: video.width, height: video.height, hasAudio: streams.some((stream) => stream.codec_type === "audio") };
}

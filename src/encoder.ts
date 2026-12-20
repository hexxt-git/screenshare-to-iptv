import type { Settings } from "./settings.ts";

const SEGMENT_SECONDS = 2;

export function videoArgs({ fps, videoKbps }: Settings): string[] {
  return [
    "-c:v", "libx264",
    "-preset", "fast",
    "-profile:v", "high",
    "-b:v", `${videoKbps}k`,
    "-maxrate", `${videoKbps}k`,
    "-bufsize", `${videoKbps * 2}k`,
    "-g", String(fps * SEGMENT_SECONDS),
  ];
}

export interface EncoderInput {
  /** Raw stream FIFOs, or undefined to encode a generated test pattern. */
  fifos?: { video: string; audio: string };
  settings: Settings;
  hlsDir: string;
}

/** Encodes once, writing HLS files to `hlsDir` and MPEG-TS to stdout. */
export function encoderArgs({ fifos, settings, hlsDir }: EncoderInput): string[] {
  const { width, height, fps, audioKbps } = settings;
  const input = fifos
    ? [
        "-f", "rawvideo", "-pixel_format", "nv12",
        "-video_size", `${width}x${height}`, "-framerate", String(fps), "-i", fifos.video,
        "-f", "f32le", "-ar", "48000", "-ch_layout", "stereo", "-i", fifos.audio,
      ]
    : [
        "-re", "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${fps}`,
        "-re", "-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:sample_rate=48000",
      ];

  const hls = [
    "f=hls",
    `hls_time=${SEGMENT_SECONDS}`,
    "hls_list_size=8",
    "hls_flags=delete_segments+independent_segments+append_list+omit_endlist+temp_file",
    `hls_segment_filename=${hlsDir}/%d.ts`,
  ].join(":");

  return [
    "ffmpeg", "-hide_banner", "-loglevel", "warning", "-nostats", "-nostdin",
    ...input,
    "-map", "0:v", "-map", "1:a",
    "-vf", "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,format=yuv420p",
    ...videoArgs(settings),
    "-c:a", "aac_at", "-b:a", `${audioKbps}k`, "-ac", "2",
    "-f", "tee", `[${hls}]${hlsDir}/live.m3u8|[f=mpegts:flush_packets=1]pipe:1`,
  ];
}

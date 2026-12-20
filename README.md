# screenshare-to-iptv

Streams this Mac's screen and system sound as an IPTV channel, served straight from this
computer and published on the internet with Tailscale Funnel. No other server is involved.

- **Capture**: a small ScreenCaptureKit helper (`native/capture.swift`) grabs the main display
  and system audio, with no virtual audio driver needed.
- **Encoding**: ffmpeg encodes once to H.264 and AAC and writes both formats from that one encode.
- **Serving**: a Bun server offers an M3U playlist with two channels:
  - **Screen**: HLS, which smart TVs, IPTV apps and browsers play.
  - **Screen (low delay)**: continuous MPEG-TS with less delay. New viewers start at the latest
    keyframe, and a viewer whose connection falls behind skips ahead.

## Requirements

- macOS 13 or later, with the Xcode command line tools (`xcode-select --install`)
- [Bun](https://bun.sh) and ffmpeg (`brew install ffmpeg`)
- Tailscale, with Funnel allowed for this machine. On first run the tool prints the link that enables it.

The first run asks for screen recording permission for your terminal: allow it under
System Settings > Privacy & Security > Screen & System Audio Recording, then restart the terminal.

## Use

```sh
bun install
bun start          # 6 Mbps
bun start 12       # 12 Mbps
bun start --help
```

The only quality setting is the total bitrate in Mbps. Resolution and frame rate are chosen to
give the best picture at that bitrate. Pick a value comfortably below your upload speed.

The tool prints playlist addresses:

- `https://<machine>.<tailnet>.ts.net/playlist.m3u` from anywhere, through Funnel
- `http://<lan-ip>:8080/playlist.m3u` from your home network, which avoids the Funnel relay

Add a playlist address to the TV's IPTV app (TiviMate, IPTV Smarters, VLC and so on). Opening an
address without `/playlist.m3u` plays the stream in a browser.

Options: `--port <n>`, `--local` (no Funnel), `--test` (a test pattern instead of the screen).

The stream has no password: anyone with an address can watch.

## Development

```sh
bun test
bun run typecheck
```

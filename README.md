# screenshare-to-iptv

Turn your computer's screen and sound into an IPTV channel you can watch on a TV, phone or
browser, from anywhere. It runs entirely on your computer and is published with Tailscale
Funnel, so you need no extra server or account beyond Tailscale.

## Setup

You need [Bun](https://bun.sh), ffmpeg and [Tailscale](https://tailscale.com/download).
It currently runs on macOS 13 or later, with the Xcode command line tools installed.

```sh
brew install ffmpeg
xcode-select --install
git clone https://github.com/hexxt-git/screenshare-to-iptv.git
cd screenshare-to-iptv
bun install
```

## Usage

```sh
bun start          # 3 Mbps
bun start 8        # any bitrate from 0.5 to 50 Mbps
```

On first run:

- macOS asks for screen recording permission for your terminal. Allow it under System Settings >
  Privacy & Security > Screen & System Audio Recording, then restart the terminal.
- If Funnel is not enabled on your tailnet, the tool prints a link that enables it.

It then prints the playlist addresses:

| Address | Use it from |
| --- | --- |
| `https://<machine>.<tailnet>.ts.net/playlist.m3u` | anywhere |
| `http://<local-ip>:9137/playlist.m3u` | your home network, with less delay |

Add one to an IPTV app (TiviMate, IPTV Smarters, VLC and so on), or open the address without
`/playlist.m3u` in a browser. Apps that ask for an **Xtream Codes** login take the address without
`/playlist.m3u` as the server, with username `u` and password `p` (change them with
`--username` and `--password`). Press Ctrl+C to stop streaming.

The stream has no password, so anyone with the address can watch.

### Options

| Option | Does |
| --- | --- |
| `[Mbps]` | Total bitrate. Resolution and frame rate are picked for the best picture. Stay below your upload speed. |
| `--app <name>` | Show only one app's windows and sound, e.g. `--app chrome` |
| `--video <file>` | Loop a video file instead of the screen |
| `--username <u>`, `--password <p>` | Xtream Codes login, default `u` / `p` |
| `--port <n>` | Local port, default 9137 |
| `--local` | Skip Tailscale Funnel |
| `--test` | Stream a test pattern instead of the screen |

## How it works

A small ScreenCaptureKit helper captures the screen and system audio, with no virtual audio
driver needed. ffmpeg encodes them once to H.264 and AAC. A Bun server then offers two channels:
HLS, which plays almost everywhere, and a continuous MPEG-TS stream with lower delay.

## Development

```sh
bun test
bun run typecheck
bun bench/quality.ts ladder   # VMAF scores for resolution and frame rate per bitrate
```

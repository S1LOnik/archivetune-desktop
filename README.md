# ArchiveTune Desktop

Desktop music player for Linux (Wayland/X11), Windows and Apple Silicon (preview) inspired by the mobile app [`S1LOnik/ArchiveTune`](https://github.com/S1LOnik/ArchiveTune) (V16). Current release: **v16.8.0**. Built on an enhanced Electron + Dual-Deck `mpv` IPC architecture.

Version 16.8.0 adds Apple Music, Yandex Music, VK Music and Zvuk alongside YouTube and Spotify. Library scans and lyrics requests share work, and delayed playback responses are ignored after a source switch.

On Linux, choose **Wallpaper** as the theme color source to follow Caelestia’s `~/.local/state/caelestia/scheme.json` live. The floating SDR glass panels, account controls and source switcher update without restarting.

## Key Features Ported from the ArchiveTune Mobile App

- **Dual-Deck `mpv` Engine (`Deck A` + `Deck B`) & Smart DJ Automix**:
  - Real simultaneous two-deck audio playback over JSON IPC sockets (`src/main/player.ts`).
  - Direct TypeScript port of `SmartDjAutomixManager.kt` (`src/main/automix.ts`): BPM rhythm resolution, 2/4/8-bar phrase alignment, downbeat phase sync seek, DJ S-curve volume crossfade, midpoint Bass Swap crossover (`p = 0.5` high-pass filter cut), and Tempo Warping (`0.85x..1.15x` within `±15%` BPM delta).
- **10-Band Parametric Equalizer & DSP**:
  - Live `lavfi=[anequalizer=...]` filter graph across `31Hz, 62Hz, 125Hz, 250Hz, 500Hz, 1kHz, 2kHz, 4kHz, 8kHz, 16kHz` (`-12dB..+12dB`) with presets (`Flat`, `Bass Boost`, `Vocal`, `Electronic`, `Rock`, `Acoustic`, `Harman`) + `dynaudnorm` loudness normalization.
- **Universal Audio Fallback Matrix & Multi-Source Search (`src/main/providers.ts`)**:
  - In **Settings → Accounts & Sources**, choose an Apple Music storefront or add a Yandex Music OAuth token, VK Music audio access token, or Zvuk X-Auth-Token. Tokens use Electron secure storage when available and otherwise last for the session. Backups omit them.
  - Apple Music offers public search, artist and album metadata, and playback-only previews as a last resort. Set `APPLE_MUSIC_DEVELOPER_TOKEN` for optional ISRC lookup. Direct Yandex audio requires `YANDEX_MUSIC_SIGNING_SALT` in the app environment. Unavailable streams fall through to enabled providers.
  - JSON and M3U8 playlists retain track IDs for all four services.
  - Direct port of `TrackMatching.kt` (token overlap, version mismatch rejection for `remix/live/acoustic/demo`, `±45s` duration tolerance).
  - Streams and searches across **Tidal Lossless** (`HI_RES_LOSSLESS` / `LOSSLESS` FLAC via hifi API), **YouTube Music** (fast direct InnerTube JSON API + `yt-dlp` fallback), **SoundCloud** (dynamic `client_id` + API v2), **Deezer**, and **Spotify**.
- **10-Provider Waterfall Lyrics + Word-by-Word Karaoke + Romaji + Translation (`src/main/lyrics.ts`)**:
  - Queries **YouLyPlus (LyricsPlus)**, **BetterLyrics (TTML XML word-sync + Kugou + QQ)**, **LRCLib** (Enhanced LRC + fuzzy search), and **SimpMusic**.
  - Supports syllable/word-level active fill animations, Japanese Kana Romanization, live Cloud Translation (`RU`, `EN`, `JA`, `KO`, `ES`), and **Lyrics Share Card PNG generator**.
- **Motion Video Canvas (`:canvas` port in `src/main/canvas.ts`)**:
  - Direct binary Protobuf wire encoder/decoder for `SpotifyCanvazProtocol.kt` (`spclient.wg.spotify.com/canvaz-cache/v0/canvases`) + `TidalCanvasProvider.kt` (`1280x1280.mp4` animated video covers).
- **8 Expressive Player Styles (`src/renderer/components/NowPlayingOverlay.tsx`)**:
  - `Flamingo`, `V8 Immersive`, `V10 Expressive`, `BitChord`, `SimpMusic`, `SpatialFlow`, `TikTok Rail`, and `Classic` with `0.85x` cover spring compression on pause/scrubbing, dynamic artwork color extraction, and spring recoil buttons.
- **Persistent Storage (`src/main/db.ts`) & Desktop Integration (`src/main/desktop.ts`)**:
  - Transactional state + SQLite (`archivetune.db`) mirror for settings, liked songs, playlists, history, and queue.
  - System Tray, Close-to-Tray, Global Media Shortcuts, Discord Rich Presence (native IPC), and Last.fm Audioscrobbler 2.0.

## Install

Download the x64 AppImage or tar.gz for Linux, or the x64 installer or
portable executable for Windows, from [GitHub Releases](https://github.com/S1LOnik/archivetune-desktop/releases).

- Install `mpv` and make it available on your `PATH` for playback.
- Install Java 17 or newer for native Spotify playback.
- Install `yt-dlp` for YouTube fallback, `ffmpeg` for audio analysis and exports,
  and `sqlite3` for the library database mirror.
- On Linux, make the AppImage executable before opening it. If FUSE is unavailable,
  extract the tar.gz and run the `archivetune-desktop` executable from the extracted directory.

## Desktop updates

Open **Settings → About and updates** to check the latest desktop release and read its changelog. ArchiveTune checks once at startup and marks Settings when an update is available.

- Source checkouts need a clean worktree and a fast-forward to the release tag. The updater fetches the tag from the desktop repository, installs locked dependencies, and builds locally.
- Linux AppImages update in place. For a Linux tarball, the updater extracts the new release into ArchiveTune’s user data directory and **Restart** launches that copy. Future starts from the original tarball installation also open the updated copy. Packaged updates require the matching asset on the published GitHub release.
- Other package formats can use [GitHub Releases](https://github.com/S1LOnik/archivetune-desktop/releases).

## macOS preview

Download the `ArchiveTune-macOS-arm64` artifact from a successful [GitHub Actions build](https://github.com/S1LOnik/archivetune-desktop/actions/workflows/build.yml) and open the DMG. This test build has no Developer ID signature or Apple notarization. Gatekeeper may block it on first launch.

Install the playback and conversion tools with `brew install mpv yt-dlp ffmpeg`. Install a Java 17+ runtime registered with macOS for native Spotify playback. The preview targets Apple Silicon and has no macOS Control Center integration.

## Build from source

Use Node.js 24, Python 3, and JDK 17 or newer. Run `npm ci` before building.

```bash
# Development mode (Vite HMR + Electron)
npm run dev

# Production build
npm run build

# Launch compiled production build
npx electron dist/main/index.js

# Build Linux AppImage / directory bundle
npm run dist:linux
```

The audio-analysis build uses Rust/WASM when the Rust toolchain (1.85+) has the
`wasm32-unknown-unknown` target installed (`rustup target add wasm32-unknown-unknown`).
Otherwise AutoMix and acoustic quality analysis use the TypeScript worker.

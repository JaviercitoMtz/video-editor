<img src="docs/images/icon.png" alt="Video Editor icon" width="96">

# Video Editor

A free, open-source desktop video editor that AI agents can drive. Made by [MTZ Studios](https://mtzstudios.dev).

**[⬇ Download for Windows](https://github.com/JaviercitoMtz/video-editor/releases/latest)** · [How to install](#install) · [Leer en español](README.md)

![Review mode: every clip an agent placed waits for the owner to accept it](docs/images/review-mode.png)

Video Editor is a multi-track timeline editor for Windows (Electron + React + FFmpeg). While it runs, it serves an HTTP API on `http://127.0.0.1:7899`, so Claude Code, Codex or any script can read the timeline, send edits and check the result. Ctrl+Z undoes a batch of timeline edits in one step. Imported media stays in the bin. The review panel identifies the clips added by an agent so you can decide which ones to keep.

Everything runs on your computer. There is no account, no cloud service and no subscription.

## What it does

- **Timeline editing.** Video, voice, sound, music, text and effect tracks. Split, trim, ripple delete, speed, keyframes, cross-dissolves, fades, source crop, freeze frames and solid colors.
- **Text and captions.** Four title templates, local Whisper transcription with word-level timing, seven caption presets and six bundled fonts. Import or export SRT and WebVTT in **Textos ▸ Subtítulos**. These files carry text and timing. Styling stays in the project.
- **Paste attributes.** Copy a clip with Ctrl+C, select other clips of the same kind and press Ctrl+Alt+V to choose which settings to copy. Keyframe timing scales to each target's duration.
- **Silence removal.** One call detects and ripple-deletes pauses across all tracks, with an optional dissolve and sound at each cut.
- **Effects.** Shake, zooms, pulse, wiggle, spin, glitch, blur, flash, vignette, grayscale, sepia, invert and fade to black. Press Ctrl+K to find an effect or title by name and add it at the playhead.
- **Transcript editing.** In Textos ▸ Subtítulos, search for a phrase, select words with Shift and the arrow keys and listen to the splice before cutting. The cut affects all tracks in the active sequence. Ctrl+Z restores them. Captions with no reliable word times are selectable as whole segments.
- **Subject tracking.** Attach a title, overlay or censorship mask to a high-contrast detail. Inspect the samples before applying, then refine the path by hand. Blur and pixelation support both rectangles and ellipses.
- **Multicam.** Select videos on separate tracks and open Estructura (Alt+6). Sync two to nine cameras by sound or enter manual offsets. Focus the monitor and press 1–9 to switch angles during playback. Linked audio follows the active angle.
- **Probar MP4.** Check grading, stabilization and audio processing with the export engine. Preview up to six seconds around the playhead or up to fifteen between I and O. All four tools are available through Ctrl+K.
- **Export.** FFmpeg export with x264 or NVENC, and a command-line renderer that works without opening the editor.
- **Agent API.** Dry-run previews, revision and sequence checks, idempotency keys, named checkpoints, background jobs with progress, and static and render verification.

The interface and the project documentation are in Spanish. The API, its error messages and [`AGENTS.md`](AGENTS.md) are in English, because that is what agents read.

**Re-exporting older projects.** Flash now follows the preview brightness curve and Glitch shifts its color channels in the preview direction. Review those effects if you need to reproduce an older MP4. Saved project settings are unchanged.

## Use it with an AI agent

1. Start the editor (`npm run dev`, or the installed app).
2. Give your agent [`AGENTS.md`](AGENTS.md). Claude Code and Codex read it automatically when they work inside this repository. For an agent working elsewhere, copy the file into its project or paste it into the conversation.
3. Ask for the edit in plain language, for example "import `C:/videos/take1.mp4`, remove the silences and add Spanish subtitles".

Check that the API is up:

```bash
curl -s http://127.0.0.1:7899/ping
# {"ok":true,"app":"video-editor","version":2}
```

A small edit, sent as one undoable batch:

```bash
curl -s -X POST http://127.0.0.1:7899/command -H "Content-Type: application/json" -d '{
  "commands": [
    { "op": "addText", "template": "headline", "text": "HELLO", "at": 1.5, "duration": 2 },
    { "op": "addEffect", "type": "sepia", "at": 1.5, "duration": 2 }
  ]
}'
```

`GET /capabilities` lists command fields, effects and styles. Before editing an open project, read `/doc`, preview the batch at `/command/preview` and send `expectedRevision` and `expectedSequenceId` when applying it. [`AGENTS.md`](AGENTS.md) is the full reference.

![Censoring a region directly on the viewer](docs/images/censor-region.png)

## Install

1. Open the [latest release](https://github.com/JaviercitoMtz/video-editor/releases/latest) and, under **Assets**, download `Video-Editor-Setup-<version>.exe`. It runs on 64-bit Windows 10 and 11.
2. Run it. The installer is not signed, so Windows SmartScreen shows a warning: choose "More info" and then "Run anyway".
3. Choose whether to install for yourself or for all users, and the folder. When it finishes there is a shortcut on the desktop and in the Start menu.

To update, download the new version and install it over the old one. Your projects and autosave are kept. The installer already includes FFmpeg, so there is nothing else to install.

You can also build it from source:

```bash
git clone https://github.com/JaviercitoMtz/video-editor.git
cd video-editor
npm install
npm run dev        # run the editor with hot reload
npm run package    # build the Windows installer into release/
```

Requirements:

- Windows 10 or 11. The editor is developed and tested on Windows only. macOS and Linux are untested.
- Node.js 22.12.0 or newer for development and packaging.
- An NVIDIA GPU is optional. It enables NVENC export and the large Whisper model on WebGPU.

The installer includes FFmpeg and ffprobe. For source builds, `npm install` downloads them. Each Whisper model needs a connection to Hugging Face on first use. The word-timed variant may require a new download if you only have the previous model cached. Audio processing stays on your computer.

Windows packaging pins a prerelease of `electron-builder` 27 and uses ASAR 4. Distribution is manual. On Windows x64, run `npm run package:dir` followed by `node scripts/smoke-package.cjs` to check the ASAR contents, native Windows binaries and resources, import a synthetic reel and compare decoded video and audio with the local build.

## Render without the editor

```bash
npm run build
node scripts/render.cjs --project "C:/projects/my-video.json" --out "C:/videos/out.mp4" --verify
```

The command prints one JSON result and uses its own temporary profile, so it does not disturb an open editor.

## Development

```bash
npm run typecheck   # TypeScript, main and renderer
npm test            # unit and FFmpeg integration tests (vitest)
npm run test:electron   # build, then drive the real app with Playwright
node scripts/smoke-multicam.cjs
node scripts/smoke-multicam-sync.cjs
node scripts/smoke-reference-preview.cjs
```

- `src/shared/` holds the document model and the pure edit operations.
- `src/renderer/` holds the React interface and the preview compositor.
- `src/main/` holds the Electron main process: the FFmpeg export compiler, media probing and the agent API.

A new clip property has to work in both engines, the preview and the export. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and the interface guide in [`docs/interfaz.md`](docs/interfaz.md).

## Security

The agent API listens on `127.0.0.1` only and rejects requests from other hosts and from web pages on other origins. It has no password: any program running on your computer can call it while the editor is open, and it can read and write the media and project files you point it at. See [`SECURITY.md`](SECURITY.md).

## License

The source code is under the [MIT License](LICENSE). The bundled fonts, the FFmpeg binaries and the other dependencies keep their own licenses, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

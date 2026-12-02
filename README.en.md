<img src="docs/images/icon.png" alt="Video Editor icon" width="96">

# Video Editor

A free, open-source desktop video editor that AI agents can drive. Made by [MTZ Studios](https://mtzstudios.dev).

[Leer en español](README.md)

![Review mode: every clip an agent placed waits for the owner to accept it](docs/images/review-mode.png)

Video Editor is a multi-track timeline editor for Windows (Electron + React + FFmpeg). While it runs, it serves an HTTP API on `http://127.0.0.1:7899`, so Claude Code, Codex or any script can read the timeline, send edits and check the result. You keep control: each batch of agent commands is one undo step, and every clip an agent places is marked and waits in a review panel until you accept it.

Everything runs on your computer. There is no account, no cloud service and no subscription.

## What it does

- **Timeline editing.** Video, voice, sound, music, text and effect tracks. Split, trim, ripple delete, speed, keyframes, cross-dissolves, fades, source crop, freeze frames and solid colors.
- **Automatic subtitles.** Local Whisper transcription with word-level timing, seven caption presets and six bundled fonts.
- **Silence removal.** One call detects and ripple-deletes pauses across all tracks, with an optional dissolve and sound at each cut.
- **Effects.** Shake, zooms, pulse, wiggle, spin, glitch, blur, flash, vignette and fade to black, placed as clips on an effects track.
- **Regional censorship.** Pixelate or blur a rectangle of the picture over a time range.
- **Export.** FFmpeg export with x264 or NVENC, and a command-line renderer that works without opening the editor.
- **Agent API.** Dry-run previews, revision checks, idempotency keys, named checkpoints, background jobs with progress, and static and render verification.

The interface and the project documentation are in Spanish. The API, its error messages and [`AGENTS.md`](AGENTS.md) are in English, because that is what agents read.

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
    { "op": "addText", "text": "HELLO", "at": 1.5, "duration": 2 },
    { "op": "addEffect", "type": "zoom-in", "at": 1.5, "duration": 2 }
  ]
}'
```

`GET /capabilities` lists every command, job type and known limitation. [`AGENTS.md`](AGENTS.md) is the full reference.

![Censoring a region directly on the viewer](docs/images/censor-region.png)

## Install

Download the Windows installer from the [latest release](https://github.com/JaviercitoMtz/video-editor/releases/latest) and run it. The installer is not signed, so Windows SmartScreen shows a warning the first time: choose "More info" and then "Run anyway".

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
- Node.js 22 or newer.
- An NVIDIA GPU is optional. It enables NVENC export and the large Whisper model on WebGPU.

The installer includes FFmpeg and ffprobe; when building from source, `npm install` downloads them. The first transcription downloads a Whisper model from Hugging Face (the large model is about 1 GB). After that the editor works offline.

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
```

- `src/shared/` holds the document model and the pure edit operations.
- `src/renderer/` holds the React interface and the preview compositor.
- `src/main/` holds the Electron main process: the FFmpeg export compiler, media probing and the agent API.

A new clip property has to work in both engines, the preview and the export. See [`CONTRIBUTING.md`](CONTRIBUTING.md) and the interface guide in [`docs/interfaz.md`](docs/interfaz.md).

## Security

The agent API listens on `127.0.0.1` only and rejects requests from other hosts and from web pages on other origins. It has no password: any program running on your computer can call it while the editor is open, and it can read and write the media and project files you point it at. See [`SECURITY.md`](SECURITY.md).

## License

The source code is under the [MIT License](LICENSE). The bundled fonts, the FFmpeg binaries and the other dependencies keep their own licenses, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

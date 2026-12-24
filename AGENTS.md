# Agent guide — video-editor

Custom CapCut-style desktop video editor (Electron + React). This file tells AI agents (Claude Code, Codex, Gemini, scripts) how to work on the codebase and where to find the automation API reference.

## Driving the running editor (HTTP API)

When the app is running (`npm run dev` or packaged), it serves `http://127.0.0.1:7899` (override with `VIDEO_EDITOR_AGENT_PORT`). Check availability with `curl -s http://127.0.0.1:7899/ping` and read state with `GET /doc` (owner review actions stay in the UI).

- **Full API reference:** read [docs/agent-api.md](docs/agent-api.md) before driving the editor. It covers timeline effects & regional censorship, reel building blocks, `POST /command` ops and batch/link semantics, API v2 (`/capabilities`, `/command/preview`, `/checkpoints`, `/jobs`, `contentWorkflow`, `/macros/*`, `/verify`, `/preview-render`), error codes, media import, silence removal, SRT/VTT subtitles, transcript cutting, motion tracking, multicam sync, automatic subtitles, text/MTZ reel styling, project persistence, headless export (`scripts/render.cjs`), and MTZ reel import (`scripts/import-reel.cjs`).
- **UI architecture & screens:** see [docs/interfaz.md](docs/interfaz.md).

### Editing etiquette — don't over-edit

- Read `GET /doc` first; make the smallest edit that fulfills the request.
- Prefer one macro call (`/remove-silences`, `/auto-subtitles`) over dozens of `/command` micro-edits; prefer ONE `/command` batch per user request so a single Ctrl+Z reverts your whole edit.
- Don't move, restyle, or delete user-placed (`origin.by: "user"` / `source: "manual"`) or owner-accepted (`origin.accepted: true`) clips unless explicitly asked. `source: "transcription"` is yours to regenerate.
- Don't stack effects or transitions "to taste" — add only what was requested, with default intensity unless told otherwise.

## Codebase notes

- `src/shared/` — document model + pure ops (`ops.ts`), fully unit-tested.
  Every edit is an immutable transform on `ProjectDocument`.
- `src/renderer/` — React UI. Preview compositing in `player/PlaybackController.ts`.
- `src/main/` — Electron main: ffmpeg export compiler (`ffmpeg/compile.ts`),
  media probing (`services/media.ts`), the agent API (`agent/agent-api.ts`).
- New clip properties must land in BOTH engines: preview (`PlaybackController`)
  and export (`compile.ts`), plus the UI panel.
- Tests: `npm test` (vitest, includes real-ffmpeg integration tests).
  Typecheck: `npm run typecheck`. Dev: `npm run dev`.

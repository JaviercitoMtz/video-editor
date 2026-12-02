# Contributing

Thanks for wanting to improve Video Editor. Issues and pull requests are welcome
in English or Spanish.

## Before you start

- For a bug, open an issue with the steps, what you expected and what happened.
  A saved project file (`.json`) that reproduces it helps a lot. Remove private
  media paths first if you prefer.
- For a new feature, open an issue before writing code so the approach can be
  agreed first.

## Set up

```bash
npm install
npm run dev
```

Windows 10 or 11 and Node.js 22 or newer. The project is developed and tested
on Windows only.

## Rules of the codebase

- Every edit is an immutable transform on `ProjectDocument`, in
  `src/shared/document/ops.ts`, with unit tests next to it.
- A new clip property has to land in both engines: the preview
  (`src/renderer/src/player/PlaybackController.ts`) and the export
  (`src/main/ffmpeg/compile.ts`), plus its panel in the interface.
- Anything the interface can do should also be reachable through the agent API
  (`src/main/agent/agent-api.ts` and `src/renderer/src/agent/bridge.ts`), and
  documented in `AGENTS.md`.
- Interface text is in Spanish and follows `docs/interfaz.md`. API messages and
  code comments are in English.

## Before you open a pull request

```bash
npm run typecheck
npm test
npm run test:electron   # for changes to the interface or the main process
```

All three must pass. Describe what you changed and how you tested it. Keep a
pull request to one topic.

## License

By contributing you agree that your contribution is released under the MIT
License of this project.

# Agent guide — video-editor

Custom CapCut-style desktop video editor (Electron + React). This file tells
AI agents (Claude Code, Codex, scripts) how to work on the codebase **and how
to drive the running editor** to perform video edits for the user.

## Driving the editor: local automation API

When the app is running (`npm run dev` or the packaged app) it serves an HTTP
API on `http://127.0.0.1:7899` (override with `VIDEO_EDITOR_AGENT_PORT`).
Use the API for editing and rendering. Owner review actions stay in the UI.
Check it's up:

```bash
curl -s http://127.0.0.1:7899/ping
# {"ok":true,"app":"video-editor","version":2}
```

### Read the timeline

```bash
curl -s http://127.0.0.1:7899/doc
# { doc: { assets, tracks: [{ id, kind: video|audio|text|effect, clips: [...] }] },
#   playhead, selectedClipId, duration, revision, activeSequenceId }
```

Effects ("youtuber kit") — two ways to use them, both in preview + export:

- **Timeline effect** (CapCut-style, affects everything below it over a range):
  `{ "op": "addEffect", "type": "glitch", "at": 2, "duration": 1.5, "intensity": 0.8 }`
  — lands as a clip on the FX track (created on demand); move/trim/split/remove
  it like any clip. Types: `shake | zoom-in | zoom-out | pulse | wiggle | spin`
  (motion) plus `glitch | blur | flash | grayscale | sepia | invert | vignette | program-fade` (pixel).
- **Per-clip motion effect** (also in Properties ▸ Movimiento tab ▸ Movimiento del clip — runs for the WHOLE
  clip, so prefer a timeline effect unless that is what you want):
  `{ "op": "update", "clipId": "...", "patch": { "effect": { "type": "shake" } } }`
  — motion types only; composes with `transform`/`keyframes`. Remove with
  `"effect": null`.

Optional params include `intensity` (0..1, default 1 for grayscale, sepia and
invert, 0.5 otherwise), `freq` (Hz, spin = rev/s) and `intensityKeyframes`
(points with clip-relative `t` in seconds and `value` in 0..1). Points override
base intensity and interpolate linearly. A 50% invert produces a gray frame.
For example, fade to black and white over two seconds with
`{"op":"addEffect","type":"grayscale","at":1,"duration":2,"intensityKeyframes":[{"t":0,"value":0},{"t":2,"value":1}]}`.
Color treatments act before titles, subtitles and regional masks.

**Regional censorship** uses `addEffect` with `type: "blur"` and
`region.mode` set to `blur` or `pixelate`. The optional `shape` is `rectangle`
(default) or `ellipse`. Supply the bounding box as fractions of the program
canvas measured from the top left. Each box must fit inside the canvas.
To animate the box, supply `region.keyframes` in strictly increasing
clip-relative seconds. Position and size interpolate linearly and hold at
the ends. A regional effect has constant intensity. For example, this mask
moves right and grows slightly over three seconds.

```json
{
  "op": "addEffect", "type": "blur", "at": 2, "duration": 3, "intensity": 0.75,
  "region": {
    "mode": "pixelate", "shape": "ellipse", "x": 0.2, "y": 0.3, "width": 0.2, "height": 0.2,
    "keyframes": [
      { "t": 0, "x": 0.2, "y": 0.3, "width": 0.2, "height": 0.2 },
      { "t": 3, "x": 0.6, "y": 0.3, "width": 0.25, "height": 0.25 }
    ]
  }
}
```

Regions can overlap and run after video effects and before text over
`[start,end)`. Use **Efectos ▸ Censura** and **Propiedades ▸ Zona** to draw,
animate or track a mask. Review the entire exported interval on moving
subjects, especially if the subject leaves the frame.

Clip shapes (see `src/shared/types/document.ts` for every field):
- **video/audio clips**: `{ id, assetId, start, inPoint, outPoint, speed?, volume?, muted? }`
  — `start` is timeline seconds; `inPoint/outPoint` are source seconds.
- **text clips**: `{ id, start, end, text, style: { fontFamily, fontSize, color, x, y, ... } }`
  — `x`/`y` normalized 0..1.

### Reel building blocks

Send each object below as a command. Creation results include clip IDs and accept an
optional `ref` for provenance.

- Vignette: `{ "op": "addEffect", "type": "vignette", "at": 2, "duration": 1.5, "intensity": 1 }`.
  Darkens the edges of the composited video over `[at, at + duration)`, before region
  censorship and text. Edit the effect and its 0–1 intensity in Properties.
- **Program fade**. Use `{ "op": "addEffect", "type": "program-fade", "at": 2, "duration": 1, "intensity": 1 }`
  to fade the composited image to black after text, including titles and subtitles.
- Solid color: `{ "op": "addColor", "color": "#000000", "at": 0, "duration": 5, "trackId": "video-base" }`.
  Places a canvas-sized still on a video track. It needs no media file. Use
  `update` with `patch: { "color": "#112233", "opacity": 0.5 }` or the color input
  in Properties. The clip supports the usual still timing, transforms and fades.
- Freeze frame: `{ "op": "freezeFrame", "clipId": "clip_video", "at": 5, "duration": 0.5 }`.
  `at` is a timeline time inside the source clip, including its end for a final
  hold. The result is a separate silent still on the same track immediately after
  the source, or at the optional `start`. A locked destination or an occupied
  interval rejects the command. The linked audio stays in place. In Properties ▸
  Básico, **Congelar cuadro** creates a 0.5 s hold from the playhead. Edit its timing and
  fades like a still.
- Source crop: `{ "op": "update", "clipId": "clip_video", "patch": { "crop": { "x": 0.1, "y": 0, "width": 0.8, "height": 1 } } }`.
  Normalized source coordinates. The rectangle must fit inside the source with
  positive width and height. The compositor fits the cropped image before applying
  transforms and keyframes. Partial updates merge into the current crop (initially
  the full frame). Use `"crop": null` to reset, or edit the numbers in Properties ▸
  Básico ▸ Encuadre.

### Edit: POST /command

Send one or many commands. Timeline edits in a batch form **one undo step**.
Selection and playhead changes are outside timeline history. Imported assets
remain in the media bin after undo. Adding an asset clears redo. The response
includes the updated document.

```bash
curl -s -X POST http://127.0.0.1:7899/command -H "Content-Type: application/json" -d '{
  "commands": [
    { "op": "addText", "text": "HOLA", "at": 1.5, "duration": 2,
      "style": { "fontSize": 120, "color": "#FFDD00" } },
    { "op": "split", "clipId": "clip_abc", "times": [3, 6, 9] },
    { "op": "remove", "clipId": "clip_def", "ripple": true },
    { "op": "update", "clipId": "clip_ghi", "patch": { "speed": 2, "volume": 0.5 } }
  ]
}'
```

Available ops (see `AgentCommand` in `src/shared/agent/commands.ts`):

| op | payload | notes |
|---|---|---|
| `addMedia` | `assetId, at?, trackId?, ref?` | video clips with audio auto-detach their audio track |
| `addMarker` | `time, label?, color?` | Main timeline only. Time is in seconds, color is `#RRGGBB`. Returns `markerId`. |
| `updateMarker` | `markerId, patch` | Main timeline only. Supply at least one of `time`, `label`, `color`. |
| `removeMarker` | `markerId` | Remove an existing marker on the main timeline. |
| `updateTrack` | `trackId, patch` | Supply at least one of `name`, `locked`, `hidden`, `muted`, `gain` (0–2), `pan` (−1 to 1). |
| `groupClips` | `clipIds` | At least two distinct editable clips on unlocked tracks in the active sequence. Returns `groupId`. |
| `ungroupClips` | `clipIds` or `groupId` | Choose exactly one. Dissolves the entire referenced group or groups. Every member must be editable in the active sequence. |
| `setCanvas` | `width, height, fps?` | Main timeline only. Even integers from 64 to 7680 pixels. Frame rate from 1 to 240, unchanged if omitted. |
| `addText` | `text, at, duration?, trackId?, template?, preset?, style?, animIn?, animOut?, animInDuration?, animOutDuration?, source?, speaker?, words?, karaoke?, motionPath?, ref?` | First unlocked text track by default. Template first, preset second, explicit fields last. Words and motion points use clip-relative seconds. |
| `importSubtitles` | `format, content, at?, preset?` | Import SRT or WebVTT text in a new track. The optional offset defaults to 0. |
| `cutTranscript` | `anchor, focus?` or `range: {start,end}` | Ripple-delete a spoken selection from the active sequence. |
| `createMulticam` | `clipIds, offsets?` | Group cameras on separate tracks. Supplying offsets opts into trimming to the shared interval. |
| `cutMulticam` | `angle, at` and either `groupId` or `clipId` | Switch camera at timeline time, including linked audio. |
| `pasteAttributes` | `sourceClipId, clipIds, groups` | Copy selected settings to distinct, unlocked clips of the same track kind. |
| `split` | `clipId, at` or `times: number[]` | Cuts must be inside the requested clip. Linked audio splits with it. |
| `remove` | `clipId, ripple?` | `ripple: true` closes the gap |
| `move` | `clipId, start` | |
| `update` | `clipId, patch` | any clip field: `speed`, `volume`, `muted`, `opacity`, `transform`, `adjust`, `text`, `style`, `transitionIn/Out`, `fadeIn/Out`, `effect` |
| `detachAudio` | `clipId` | manual detach (automatic on add) |
| `addEffect` | `type, at?, duration?, intensity?, intensityKeyframes?, freq?, region?, ref?` | Timeline effect on the FX track (default 3s at the playhead). |
| `removeTimeRanges` | `ranges: [{start,end}]` | Ripple-delete across tracks in the active sequence. A blocked edit or a cut with no effect is rejected. |
| `duplicate` / `addTrack` / `setPlayhead` / `select` / `setProjectName` | `clipId` / `kind` / `t` / `clipId` / `name` | Select accepts null to clear the selection. |
| `addSfx` | `assetId, at, volume?, ref?` | Place a registered audio asset. |
| `undo` / `redo` | | History-only batches. Each command acts separately. Preview is unsupported. |
| `addAsset` | `asset` | prefer `POST /import` which probes the file for you |
| `setDoc` / `replaceDoc` | `doc` | Send as a standalone command. `setDoc` resets history. `replaceDoc` keeps one undo step. |

For example, `{"op":"pasteAttributes","sourceClipId":"a","clipIds":["b","c"],"groups":["style","animation"]}`
copies the look and animation of a title. Read `commands.attributes.groups` in
`GET /capabilities` for the exact fields by clip kind. Select only groups
present on the source. Each group replaces its fields as a unit. Keyframe
times scale to each target's duration. This preserves the target media, text,
words, timing, speed and links. Regional effects cannot be sources or targets.
An incompatible target rejects the batch. Read `updatedClipIds` in the
command result. A successful no-op reports `reason: "unchanged"`.

Timing patches through `update` report `applied`, `reason` and `actual: {start,end}`
in `commandResults`. An unlinked video or audio timing update uses the nearest fitting gap
on its track; text and FX clips keep the requested window (they may overlap).
Linked media and speed changes use the requested anchor and
reject collisions without changing the batch. Stills always play at 1×.

`move` also accepts `trackId`, `includeLinked` and a collision policy:
`reject | overwrite | insert | stack | swap`. Read `commandResults` in input
order. Each entry has `applied`. Creation includes `clipId`, `trackId`, actual
`start` in seconds and `createdClips` for all pieces (including detached audio).
A relocated clip also includes a `reason`, such as `relocated_to_free_slot`.
Moves retain the requested and actual destinations and blocking clips.
A command that cannot apply returns HTTP 400 with `code: "command_not_applied"`,
`details.index` and `commandResults`. Earlier edits are rolled back and later
commands are skipped.

Moves preserve linked A/V timing. Moving only one member in time with
`includeLinked: false` returns `incompatible-link`. An overwrite that would
cut linked tracks at different times is rejected as a unit. A single-clip
ripple removal shifts the affected tracks together and returns
`incompatible-link` if another linked pair would be shifted on only one track.

`update` merges `style`, `transform`, `adjust`, `audio` and `effect` field by
field. Set an optional object to `null` to clear it. Text requires `style`
and an FX clip requires `effect`. Unknown fields for the clip type and invalid
values such as `transform.scale: 0` fail the batch.

Send `origin: { batch?, label? }` at the request level to tag the clips
created by the batch. Agent clips carry `origin.by: "agent"`. UI clips carry
`origin.by: "user"`. An optional per-command `ref` on `addMedia`, `addText`,
`addEffect` or `addSfx` is a stable external identifier, for example
`reel:subs:12`, for callers to match before regenerating. A user edit to an
agent clip preserves its origin and sets `origin.touchedByUser: true`.

`origin.accepted: true` means the owner reviewed an agent clip and kept it.
Only the owner sets or clears it, with **Aceptar** and **Volver a pendiente**
in the Revisión panel (or the agent strip at the top of Properties). Accepting keeps `by: "agent"`, `batch`, `label`, `ref`
and `touchedByUser`, and is not itself an edit. A later owner edit still sets
`touchedByUser` and keeps `accepted`. `GET /doc` returns the field as stored.
The API cannot change it: `update` rejects `origin` in the patch, and the
request-level `origin` accepts only `batch` and `label`. Reel regeneration
protects accepted clips like edited ones and reports them with the reason
`owner-accepted` (`owner-edited` when the clip was also edited). Don't modify
or remove an accepted clip unless the user explicitly asks.

`addText` defaults to `source: "agent"`. Use `source: "transcription"` for
regenerable speech captions and `"subtitle"` for fixed captions. Ordinary UI
titles use `"manual"`. **Textos ▸ Lista ▸ Edición en lote…** can filter and
edit text from any source.

Use the editable title templates `headline`, `lower-third`, `chapter` and
`callout` from **Textos ▸ Títulos**. For example,
`{"op":"addText","template":"lower-third","at":2,"duration":4,"text":"Ana · Dirección"}`.
The template scales to the project canvas. A `preset` modifies the style and
explicit values take precedence. An explicit `trackId` must be an unlocked text
track. Without it the editor picks the first unlocked text track.

### MCP server (`node scripts/mcp-server.cjs`)

Run with Node.js 20+ from the repository root. For example, register the
stdio server with a Codex CLI client from PowerShell using an absolute path.

```powershell
codex mcp add video-editor -- node (Resolve-Path .\scripts\mcp-server.cjs).Path
```

The adapter connects to the running editor on `127.0.0.1:7899`. If the editor
uses another port, set `VIDEO_EDITOR_AGENT_PORT` to the same value for both
processes. With the editor closed, only the ten base tools are listed.
Refresh the tool list after opening the editor to discover `cmd_<op>` tools
from `GET /capabilities`. Each executes one live operation. Use
`preview_commands` to simulate a batch, then `run_commands` with the revision
and sequence from `get_doc`. Both `capture_frame` and `contact_sheet` return
a PNG and text with preview approximations.

### Agent API v2: plan safely, then verify

- `GET /capabilities` — read `commands.operations` for the public commands
  and their required and optional fields. See `commands.batch` for request
  controls, limits and history rules. The `effects`, `region`, `attributes`,
  `subtitles`, `text`, `transcript`, `multicam` and `tracking` entries under
  `commands` include supported values.
  Cross-field constraints still apply, e.g. a split needs `at` or `times`.
- `GET /doc` — send `revision` and `activeSequenceId` back as
  `expectedRevision` and `expectedSequenceId` on preview and apply.
  Both are optional. A null sequence requires the main timeline. A mismatch
  returns HTTP 409 with `revision_conflict`. The `duration` field describes
  the entire project. Use `sequenceDuration` for the active timeline, in seconds.
- `POST /command/preview` — dry-run a command batch without touching document,
  history, selection or autosave. Returns a document diff and command results.
- `POST /command` — send a single command or a `commands` array. Keep
  `dryRun`, `force`, preconditions, `origin` and `idempotencyKey` at the request
  level. Boolean flags require JSON booleans. A rejected command rolls back
  the batch. Never mix history operations with edits.
- Only `/command`, `/command/preview`, `/macros/apply` and `/edit/apply-variant`
  accept `dryRun: true`. Other endpoints reject it with HTTP 400. Omit this
  flag when requesting a plan or creating an analysis job.
- Use a fresh `idempotencyKey` for each new request. Retry an identical
  request, including its original preconditions, for `idempotentReplay: true`
  while the resulting revision, sequence and project session still match.
  A changed request or destination returns HTTP 409. The in-memory cache
  holds 200 results. After a restart or eviction, check the document before
  retrying. Use different keys for preview and apply.
- `POST /checkpoints` / `GET /checkpoints` / `POST /checkpoints/:id` — named,
  in-memory checkpoints and undoable rollback. Undo and redo retain the media
  needed by the restored clips. Restoring a checkpoint follows the project
  replacement rules below.
- `POST /jobs`, `GET /jobs/:id`, `DELETE /jobs/:id` — background work with
  progress and cancellation. Types include `analyze`, `transcribe`,
  `autoSubtitles`, `detectSilences`, `removeSilences`, `export`,
  `renderPreview`, `verifyRender`, `trackMotion`, `syncMulticam` and `contentWorkflow`.
  Pass `expectedRevision` and `expectedSequenceId` **inside `payload`** for
  transcription, subtitle, silence-removal, tracking, sync, export and preview jobs.
  The corresponding direct routes take these fields at the top level.
- `removeSilences` and `autoSubtitles` bind to the project, revision and
  sequence active when the request is dispatched. A changed destination ends
  the job with `state: "failed"` and `code: "revision_conflict"` before edits
  are applied. The legacy endpoints report the conflict as HTTP 409.
  Cancellation before commit leaves the timeline intact. Once the commit has
  started, the job reports its actual result.
- `contentWorkflow` is the recommended long-video entry point. Its payload can
  set `mode` (`tiktok|longform`), `targetDuration`, `aspectRatio`, `language`,
  `quality` (`fast|quality`), `transcribe`, and optional semantic
  `visualEvents`. It analyzes scene/audio/speech signals, rejects likely
  Whisper hallucinations, persists the analysis, and returns `fast`,
  `balanced`, and `narrative` edit-plan variants without editing the timeline.
- `POST /edit/variants` plans from agent-supplied moment candidates;
  `POST /edit/apply-variant` accepts a persisted plan `artifactId`, a variant,
  `expectedRevision`, and optional `dryRun`. Applying remains one undo step.
  Plans include `sequenceId`. Older plans without it require the main timeline.
- `GET /artifacts`, `GET /artifacts/:id`, `DELETE /artifacts/:id` — persistent
  analysis and plan outputs that survive an app restart.
- `GET /events` — Server-Sent Events for job/document progress.
- `POST /analyze` — metadata, scene cuts, audio energy/peaks, silences,
  thumbnails and contact sheets. OCR is reported unsupported until an engine is
  configured.
- `POST /macros/plan` / `POST /macros/apply` — deterministic plans for
  `removeDeadAir`, `removeFillerWords`, `makeHighlightCut`, `createHook`,
  `duckMusicUnderSpeech`, `reframeVertical`, and `captionSpeech`.
- Macro and variant planning and application accept `expectedSequenceId`.
  Inside a nested sequence, generated edits and `pasteAttributes` destinations
  are limited to that sequence. The main timeline is the composite view.
  To change the project canvas, return to the main timeline. Application
  results include `activeSequenceId`, `sequenceDuration` and project `duration`.
  Highlight cuts and variants must preserve video or audio if present.
  A title over a gap alone is insufficient in that case.
- `POST /verify` — static timeline/media/audio/subtitle validation.
  The `subtitle.outside_canvas` warning uses estimated glyph widths, line
  wrapping and the text anchor. Inspect the actual preview for font-specific
  metrics, outline, shadows and animated motion.
- `POST /preview-render` — starts a range-render job (maximum five minutes),
  optionally followed by output verification.
- `POST /verify-render` — checks an allowed render for decode errors, black
  ranges, missing streams and audio peak/clipping risk.

Prefer `/jobs` for analysis, transcription and export. Direct legacy endpoints
remain available for compatibility but hold one HTTP request open.

### Inspect the edited program

- `GET /frame?t=1.5&maxWidth=640` captures the active sequence at timeline
  seconds `t` (default current playhead, finite and nonnegative). Width is
  capped at the smaller of the canvas width and `maxWidth` (320–1920,
  default 1280). Add `&format=png` for raw PNG bytes and, when applicable,
  a comma-separated `X-Preview-Approximations` header.
- `POST /contact-sheet` with `{"times":[0,1.5,3],"columns":3,"thumbWidth":320}`
  returns one time-labelled PNG grid in the supplied order. Omit `times` or
  use `{"cuts":true}` to sample visible clip starts and midpoints across the
  edit, falling back to the playhead. Supply 1–24 times. `maxFrames` limits
  either mode (1–24, default 9). Columns range from 1 to 6 (default 3)
  and thumbnail widths from 96 to 640 px (default 320).

JSON includes `time` or `frames` with per-frame times and warnings, `columns`
for a sheet, `width`, `height`, `mimeType`, `base64`, `dataUrl`, `approximations`,
`revision` and `activeSequenceId`. See `GET /capabilities` under `preview`.
The viewer briefly seeks and restores playback without editing. Let one
capture finish before starting another. The program includes the real libass
overlay when ready and the final fade. Check warnings such as `lut-3d`,
`stabilization` or `basic-text-and-ass-animations` and use `/preview-render`
when the exact exported result matters.

### API errors

Use `code` and `commandResults` for decisions. The English `error` describes
the failing field, the expected input and the received value. When available,
`details.field`, `details.expected` and `details.received` provide the same
information in separate fields. Private text and file paths are redacted,
and large values are summarized. Invalid project documents identify the
first failing field using paths such as `setDoc.doc.tracks[0].clips[1].outPoint`.

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | Invalid request body, endpoint input or project document. |
| 400 | `command_not_applied` | Rejected command. `details.index` is the zero-based index and `commandResults` stays in input order. |
| 400 | `empty_edit_plan` | A highlight selection or variant would leave no material. Choose ranges containing clips. |
| 404 | `artifact_not_found` | Artifact ID was not found. |
| 404 | `edit_plan_not_found` | Artifact ID did not resolve to an edit plan. |
| 409 | `revision_conflict` | The document revision, project, sequence or active edit changed. |
| 409 | `unsaved_changes` | Project replacement requires a save or explicit `force: true`. |
| 409 | `idempotency_conflict` | The key was already used for a different request or destination. |
| 409 | `locked_track` | A generated macro or variant would alter a locked track. |
| 409 | `sequence_scope` | A nested edit requested a project-wide canvas change. |
| 409 | `stale_edit_plan` | The edit plan was built for a different revision. |

Host and origin checks return HTTP 403 with `error` and `details`. A failed
background job reports its error inside `job` and includes its code and
details when available.

For example, a preview of `addEffect` with `intensity: 2` returns HTTP 400.

```json
{
  "error": "addEffect.intensity must be in the range [0, 1]. Received 2.",
  "code": "command_not_applied",
  "details": {
    "index": 0,
    "op": "addEffect",
    "field": "addEffect.intensity",
    "expected": "in the range [0, 1]",
    "received": 2
  },
  "commandResults": [
    {
      "applied": false,
      "reason": "addEffect.intensity must be in the range [0, 1]. Received 2."
    }
  ]
}
```

### Import media

```bash
curl -s -X POST http://127.0.0.1:7899/import -H "Content-Type: application/json" \
  -d '{ "path": "C:/videos/toma1.mp4", "at": 0 }'
# probes the file, registers the asset, and (if `at` given) adds it to the timeline
```

### Remove silences (one call)

```bash
curl -s -X POST http://127.0.0.1:7899/remove-silences -H "Content-Type: application/json" \
  -d '{ "noiseDb": -35, "minDuration": 0.5, "pad": 0.1,
        "transition": 0.25, "sound": true, "soundVolume": 0.4 }'
# detects silences in the main audio-bearing clip (or pass "clipId"),
# ripple-deletes them across all tracks in the active sequence.
# Returns the removed ranges and the new project duration.
# Optional seam dressing: "transition" adds a cross-dissolve at every cut
# (seconds, or true = 0.25); "sound" drops a cut SFX on its own audio track
# (true = built-in synthesized whoosh, or a path to your own sample).
# The dressing is a second undo step, committed together with the ripple delete.
```

Use `POST /detect-silences` (same body) to preview the ranges without editing.
The Audio ▸ Silencios panel binds prepared ranges to the project revision and
sequence. Prepare the ranges again after a timeline edit or sequence change.

### Exchange subtitles as SRT or WebVTT

Use **Textos ▸ Subtítulos** or send UTF-8 content inline. The editor creates
a new text track in the active sequence in one undo step. Import accepts up to
1,000,000 characters and 10,000 cues. `at` adds a nonnegative offset in seconds.
Invalid input rejects the entire import. The default style scales to the canvas.

```json
{
  "op": "importSubtitles",
  "format": "srt",
  "content": "1\n00:00:00,250 --> 00:00:02,000\nHola, mundo\n",
  "at": 3,
  "preset": "minimal-white"
}
```

`GET /subtitles?format=vtt&includeTitles=false` returns JSON with `format`,
`count`, `content`, `revision` and `activeSequenceId`. Save `content` as UTF-8.
The default format is `srt`. Only nonempty captions on visible text tracks in
the active sequence are included. Export from the main timeline selects
captions with no sequence ID. Open a nested sequence to export its captions.
Optionally filter by `trackId` or include
other text with `includeTitles=true`. An empty selection returns an empty
string. The interchange carries plain text and millisecond timing. Styling,
placement, animations and karaoke timing stay in the project.

### Cut an interview by words

Use **Textos ▸ Subtítulos ▸ Editar por transcripción** or search with Ctrl+K.
In the API, `GET /transcript` returns `{units,count,revision,activeSequenceId}`
from captions, timed text and source transcripts on the selected sequence.
Here `null` selects only clips on the main sequence. Each unit contains
`text`, timeline `start` and `end`, `precision` (`word` or `segment`), `source`
and optional `speaker` and `clipId`. Without reliable word boundaries a
whole phrase is one selectable unit.

1. To cut units 3 through 5 inclusive, preview
   `{"op":"cutTranscript","anchor":3,"focus":5}` via `/command/preview`.
   Indices start at zero and refer to the document at that point in the batch.
   Read the transcript again after a cut.
2. To hear the splice first, use `POST /preview-render` or a `renderPreview`
   job. Supply an absolute `path` ending in `.mp4`, `from` and `to` in the
   resulting timeline (up to 300 seconds) and `transcriptCut: {"anchor":3,"focus":5}`.
   The job renders a copy, reports the removed interval and leaves history
   unchanged. Defaults are half resolution and CRF 28. Use `settings` to
   override them and `verify: false` to skip verification.
3. Send the reviewed command to `/command` with the same revision and
   sequence preconditions. The cut includes intervening pauses and ripples
   all tracks in that sequence as one undo step. Cuts that would move a
   locked or accepted clip, split an unaligned caption or remove all media
   are rejected.

For a rejected command, inspect `details.reason` and the failing command's
`reason`. A failed splice preview exposes the same reason in
`job.details.reason`. The list is in `commands.transcript.rejectionReasons`
on `/capabilities`. For `partial_word` or `unaligned_caption`, expand the
selection. For `locked_track` or `accepted_clip`, leave protected material
alone. Check linked source timing for `incompatible_link`. A stale revision
or sequence precondition still returns HTTP 409 `revision_conflict`.

For a temporary transcript, `POST /transcribe` or the `transcribe` job
returns `{segments,units,revision,activeSequenceId}` without adding captions.
Use the selected units' absolute times, e.g.
`{"op":"cutTranscript","range":{"start":4.96,"end":5.96}}`. Use the same
`range` inside `transcriptCut` when previewing. Temporary indices belong
only to that result.

### Track a subject or animate a title

`addText` and `update` accept `motionPath`, for example
`[{"t":0,"dx":0,"dy":0},{"t":2,"dx":0.25,"dy":-0.1}]`. Each point adds a
normalized offset to `style.x` and `style.y`. Times are strictly increasing,
relative to the clip. Use `patch: {"motionPath":null}` to clear the path or
`pasteAttributes` with group `textMotion` to retime it for another title.

To follow a high-contrast feature, select a text clip, regional effect or
graphic above another video track. The box covers the feature in the first
sample. This job analyzes the underlying video locally.

```json
{
  "type": "trackMotion",
  "payload": {
    "clipId": "title", "at": 2, "duration": 3, "placement": "above",
    "bounds": { "x": 0.2, "y": 0.3, "width": 0.15, "height": 0.2 }
  }
}
```

`at` is a timeline time, defaulting to the clip start. Duration defaults to
the remaining clip up to 60 seconds. Use `above`, `center` or `offset`
(preserve initial separation). Masks follow the box itself. Analysis accepts
up to 4K and 120 fps and samples at up to 15 fps with a 480 px maximum side.
Choose a detail at least 8 px wide and tall in that sample.

Poll `GET /jobs/:id`. Inspect `result.points`, `confidence` and any `lostAt`
(times relative to the clip). Tracking stops at an uncertain match. A
missing or null `patch` means there is no usable path. Review partial tracks
before applying. Use `update` with `result.clipId` and `result.patch` in a
preview, then apply with `expectedRevision: result.revision` and
`expectedSequenceId: result.activeSequenceId` at request level. A bad box
identifies `trackMotion.bounds`. A frame read failure reports
`motion_analysis_failed`. Cancellation leaves the document unchanged.

### Synchronize and switch cameras

Use **Estructura ▸ Multicámara** or submit
`{"type":"syncMulticam","payload":{"clipIds":["takeA","takeB"]}}` to
`POST /jobs`. The job compares linked microphones or camera sound against
camera 1. It analyzes up to 45 timeline seconds and 90 source seconds per
camera, in 10 ms steps, for 2–9 cameras. Check the proposed `range`,
`offsets` and per-camera correlation in `cameras`. Weak or ambiguous sound
can require manual offsets. The job only proposes changes. Camera sync,
transcription, waveforms and export use source timestamps, including silence
before a late audio stream and gaps between audio packets.

Use separate unlocked video tracks in the same sequence. Camera numbers
start at 1 in document video-track order. Without `offsets` the clips must
already share a start and end. Supplying `offsets`, even `{}`, trims all
takes and their linked audio to a common interval. Values are signed source
seconds by video clip ID. Preview the proposed group with the job's
preconditions and check the returned range. A batch can create the group
and choose a new angle using a member clip ID.

```json
{
  "commands": [
    { "op": "createMulticam", "clipIds": ["takeA","takeB"], "offsets": { "takeA": 0, "takeB": 0.4 } },
    { "op": "cutMulticam", "clipId": "takeA", "angle": 2, "at": 3.5 }
  ]
}
```

Read `groupId` from the applied creation result for later switches.
Only the active camera and its linked audio play. Independent audio
continues. Hidden or already active angles cannot be selected.

### Automatic subtitles (one call)

```bash
curl -s -X POST http://127.0.0.1:7899/auto-subtitles -H "Content-Type: application/json" \
  -d '{ "preset": "youtube-bold", "style": { "fontSize": 72, "y": 0.85 } }'
# transcribes the program audio with local Whisper and lands every caption
# as a text clip, all as ONE undo step. Takes a while on first run (model download).
```

- Presets: `youtube-bold` (default), `thick-outline`, `drop-shadow`,
  `yellow-highlight`, `neon-cyan`, `minimal-white`, `mtz-reel`. `style` overrides on top.
- `language` (ISO code, e.g. `"es"`): ALWAYS set it when you know the spoken
  language — auto-detection on small models mis-detects and hallucinates.
  `model`: `tiny` (default, fastest) | `base` | `small` (CPU/WASM) | `large`
  (whisper-large-v3-turbo on WebGPU — best quality, ~1GB first download, needs
  a GPU; the go-to when quality matters). Consecutive duplicate segments
  (Whisper loop hallucinations) are dropped automatically.
- Captions are built from word-level timestamps regrouped into short lines
  (`maxChars`, default 32) that break on pauses and sentence ends — accurate
  timing even with several speakers. Falls back to Whisper's own sentence
  chunks if the model has no word alignment.
- With no new segments, the document and undo history stay unchanged. With
  new segments, re-running replaces unprotected `source: "transcription"`
  clips in the active sequence. Fixed captions, locked transcripts and accepted
  or owner-edited transcripts stay in place. New captions that overlap them
  are skipped. Other texts stay
  in place. Pass `"replace": false` to skip removals.
- The API returns `added` (inserted clips), `segments` (recognized segments)
  and `preserved` (the number of protected transcripts retained).
- Both operations accept `sourceTrackId` or `clipId` to isolate video or
  audio. If supplied together, the clip must belong to that track. The
  default follows the active camera and linked microphone on the first
  populated video track, falling back to audio for audio-only sequences.
  Small built-in models request word alignment and can fall back to the
  older model. The first use may download new weights. Full model IDs are
  passed through unchanged.

### Text styling and the MTZ reel preset

`fontSize` is the CSS em size in pixels at the project canvas resolution.
`fontWeight` accepts numeric CSS weights 100–900. A legacy `bold: true`
requests weight 700 and `false` requests 400. In a patch with both fields,
`fontWeight` takes precedence. The shared ASS builder uses the bundled font's
Windows ascent and descent divided by units per em to convert CSS px into
ASS size.

| Bundled family | Real weights used for new typography |
|---|---|
| Anton | 400 |
| Bebas Neue | 400 |
| Montserrat | 400, 700, 900 |
| Oswald | 400, 700 |
| Poppins | 400, 700 |
| Roboto | 400, 700 |

Bundled families use the closest real weight, preferring the lighter face on a tie.
`POST /verify` reports `subtitle.font_weight_not_bundled` for that substitution.
It reports `subtitle.font_not_bundled` for other families, including Arial and
Impact. Those faces depend on fonts available to each engine. The editor uses
Windows metrics for Arial and Impact as a best effort.

`outlineWidth` measures the outline outside the glyph. A CSS
`-webkit-text-stroke: 18px #000` with `paint-order: stroke fill` becomes
`outlineWidth: 9` and `outlineColor: "#000000"`. Chromium and libass can draw
different joins at sharp corners. `shadowOffsetX` and `shadowOffsetY` are signed
canvas px, positive right and down. Old presets and migrated clips retain their
diagonal shadow approximation until an axis is edited. `shadowBlur` is a
distance approximation in ASS and explicit axis offsets take priority.

The **Reel MTZ** preset sets Montserrat 900, 80 px, `uppercase: true`, a
9 px black outline and a 6 px black downward shadow. It keeps the clip's
position and `style.color`. For speaker colors, assign `style.color` per clip
using the reel palette (MTZ reel defaults to `#FFC61A` for `j` and
`#FFFFFF` for `o`). `uppercase` applies at render time and keeps the original
text and word timing editable.

Projects that contain legacy-styled clips keep the previous ASS kerning setting
for the whole subtitle track. Projects containing only current typography use
ASS kerning to match Chromium's letter spacing.

### Editing etiquette — don't over-edit

- Read `GET /doc` first; make the smallest edit that fulfills the request.
- Prefer one macro call (`/remove-silences`, `/auto-subtitles`) over dozens of
  `/command` micro-edits; prefer ONE `/command` batch per user request so a
  single Ctrl+Z reverts your whole edit.
- Don't move, restyle or delete clips the user placed by hand unless asked.
  Text clips carry provenance: `source: "transcription"` is yours to regenerate,
  `source: "manual"` is the user's.
- Don't stack effects/transitions "to taste" — add only what was requested,
  with default intensity unless told otherwise.

### Project persistence

```bash
curl -s -X POST http://127.0.0.1:7899/save-project -d '{ "path": "C:/projects/mi-video.json" }'
curl -s -X POST http://127.0.0.1:7899/load-project -d '{ "path": "C:/projects/mi-video.json" }'
```

- `/load-project`, `setDoc`, `replaceDoc` and checkpoint restore return
  HTTP 409 with `code: "unsaved_changes"` if the current project is dirty.
  Save it first, or pass `force: true` at the request level to confirm replacement.
- **Archivo ▸ Abrir proyecto…** and **Archivo ▸ Recuperar copias…** in the UI
  share the same replacement path. Before a
  replacement, the editor writes a uniquely named copy of the open project.
  It appears as **Antes de abrir** in **Recuperar copias** and has its own `recoveryId`
  in API responses. A failed copy or a concurrent revision change stops the
  replacement.
- The app also autosaves the timeline (debounced) and restores it on launch,
  so a restart never loses state. Saving via the API marks the project clean
  without clearing undo history.
- `setDoc` (and `addAsset`) via `/command` auto-allow their asset paths — no
  need to re-`/import` files just to make the preview stream them.
- Saved projects use `schemaVersion: 3`. Files without a version are treated
  as version 1. On open, v1/v2 projects convert subtitle sizes to CSS em px and
  retain their legacy font selection, wrapping, and ASS rounding. Reading
  projects and recovery copies also drops legacy outgoing dissolves, which
  had no visual effect. New edits accept dissolve only on `transitionIn`. A higher
  version is rejected with a message naming the file version and the supported
  version. Saving rejects
  clips with missing asset references.

### Export

Use **Probar MP4** in the viewer or Ctrl+K to render six seconds around
the playhead or the first 15 seconds between I and O in the active
sequence. It uses the last export choices, up to 4K at 60 fps, 64 MiB and
three minutes of preparation. This short render includes stabilization,
normalization and LUTs. The fast viewer approximates regular 3D LUTs up to
65³ and 8 MiB using WebGL2. Review final audio levels over the full export.

```bash
curl -s -X POST http://127.0.0.1:7899/export -H "Content-Type: application/json" \
  -d '{ "path": "C:/videos/out.mp4", "settings": { "crf": 20, "fps": 30 } }'
```

`POST /export`, the `export` job and MCP `export_video` render the active view
by default, like `/frame`. Use `scope: "main"` for the full composite or
`scope: "sequence"` with an existing `sequenceId` for a specific sequence.
Supplying only `sequenceId` implies `"sequence"`. Omit it for `"active"` and
`"main"`. Optional `range: { "start": 0, "end": 2.5 }` is in seconds and
must fit the selected view. Invalid targets and ranges return HTTP 400.

Pass `expectedRevision` and `expectedSequenceId` from `GET /doc` to check
the editor state, even when exporting a different sequence. A mismatch
returns HTTP 409 `revision_conflict`. Put all export fields inside `payload`
for `POST /jobs`. The job snapshots the selected view before entering the queue.

Render a saved project without opening the editor. Build the local checkout
first with `npm run build`.

```powershell
node scripts/render.cjs --project "C:/projects/mi-video.json" --out "C:/videos/out.mp4" --verify
# Packaged Windows app with Node.js on PATH. The launcher is next to Video Editor.exe.
node "C:/apps/Video Editor/render.cjs" --project "C:/projects/mi-video.json" --out "C:/videos/out.mp4" --verify
```

- Settings default to the Export button's defaults. Override with `--quality high|medium|low`,
  `--crf 0..51`, `--fps`, `--encoder auto|software|nvenc`, `--preset` (x264),
  `--scale` (percent), `--resource-mode balanced|performance`, or `--no-limiter`.
- `--from` and `--to` select a time range in seconds, with omitted endpoints
  defaulting to the beginning or end of the timeline.
- The command prints one JSON result with `ok`, `path`, `duration` in seconds,
  `elapsedMs`, and optional `verification` or `error`. Progress goes to stderr.
  Exit codes are 0 for success, 1 for failure and 130 for cancellation.
- `npm run --silent render --` also launches the source command. Invoke the
  script directly for Ctrl+C on Windows so the launcher can finish cleanup
  and return the final JSON before the parent command exits.
- Render uses an isolated temporary profile and leaves the open editor and its
  Agent API alone. Ctrl+C cancels the render and removes the partial output.

### Import an MTZ reel

Build the checkout with `npm run build`, then point the importer at the
**folder containing `reel.json`**.

```powershell
node scripts/import-reel.cjs --reel "C:/shorts/reel-folder" --project "C:/projects/reel.project.json"
node scripts/import-reel.cjs --reel "C:/shorts/reel-folder" --project "C:/projects/reel.project.json" --out "C:/videos/reel.mp4" --verify
```

The command runs in an isolated profile and emits one JSON result on stdout.
`--out` runs the existing headless renderer after writing the project.
`--verify` validates that render and requires `--out`. The result has `ok`,
`path`, `duration`, `notices`, document `verification`, and optional `render`
or `error`. In the Windows package, use the `import-reel.cjs` next to
`Video Editor.exe` with Node.js.

The Electron smokes and headless launchers remove their temporary profiles on
exit. Set `VIDEO_EDITOR_SMOKE_KEEP=1` to keep a profile and its diagnostics.

- **API** — `POST /import-reel` with
  `{ "path": "C:/shorts/reel-folder", "expectedRevision": "<optional /doc revision>", "force": true }`.
  Omit `force` to receive 409 `unsaved_changes` for a dirty editor. A stale
  revision returns 409 `revision_conflict`. On success, the response includes
  the new document and revision, `recoveryId`, `notices`, `regenerated`,
  and the merge `report`. The previous state is saved as **Antes de abrir**
  under **Recuperar copias** before the open or regeneration commits.
- **UI** — **Archivo ▸ Abrir reel MTZ…**. Choose the reel folder, then
  read the import notices with **Archivo ▸ Avisos del reel** (also flagged in the
  top bar). Save the resulting project with the
  usual project save action.

The importer reads the source and assets in place. Local image paths must
stay inside the reel folder after resolving links. Named assets use
`MTZ_REEL_HOME` (default `~/.mtz-reel`), the image index when needed,
and the previous render's `assets/img` or `assets/sfx` as fallbacks. Source,
image and sound errors name the source piece or missing file.

For compatibility, the API accepts the legacy preset ID `clip-studio`. The importer reads `CLIP_STUDIO_HOME` when `MTZ_REEL_HOME` is unset and falls back to `~/.clip-studio` when neither variable is set and the new default folder is absent.
Previously imported projects retain their reel identity, clip references and owner decisions on regeneration.

| MTZ reel field | Editable editor pieces |
|---|---|
| `fuente`, `tramos` | Original video asset, trimmed video clips and voice clips. A section splits at changes in framing, zoom or tilt. |
| `encuadre`, `encuadres`, `zooms` | Source crop and transform of each video fragment. Temporary framing inherits base settings. A 1× zoom can pan. |
| `gamma` | Gamma adjustment on the source video and freeze frame. |
| `subs`, `personas` | Editable transcription text with speaker colors, Montserrat 900 at 80 px, black outline and shadow. Timing follows the next subtitle, the enclosing source cut and title suppression. A card can split a caption into pieces at different vertical positions. |
| `titulo` | Editable quoted title, dedicated title animation, camera cut, three repeating transparent speed-line stills and optional sound. |
| `vinetas` | Transparent ellipse still on its own video track, sharing tilt keyframes when needed. |
| `inclinados` | Crop-first scale and rotation keyframes with a cut back to the straight image. |
| `imagenes` | Black underlying clip and a still sized as a card or to cover the full canvas. They move together as a group and can be ungrouped. |
| `sonidos` | Audio clips with the requested gain and source duration limit. |
| `salida` | Global fade effect after text, silent freeze frame and voice fade-out. Default 0.8 s fade and 0.5 s hold. `false` yields a hard cut. |

All reel positions begin in source time. The importer removes trimmed gaps
and rounds mapped event positions to milliseconds using the MTZ reel
rules. It writes schema 3 with a 1080×1920 canvas at 30 fps. `notices`
identifies dropped, approximated and style-warning pieces by `ref`, including
subtitles suppressed by a title. The HTML renderer's custom layers outside
`reel.json` have no editable source in the standard import format.

**Provenance and regeneration.** The canonical reel folder identifies the
import batch. Each generated clip carries `origin.by: "agent"`, a readable
`label` and a `ref`. Repeated fields use their type and source start for
identity, such as `subs:13.2` or `tramos:13.2`. Equal timestamps get
`~2`, `~3` suffixes. Object entries in lists can supply a unique `id` to
retain identity when the source start changes. Without an explicit ID, a
different source start identifies a new piece. A slash suffix identifies the
component, such as `tramos:13.2/voz`, `imagenes:24.7/imagen`,
`titulo/texto/inicio` or `salida/cola`. Video and caption subdivisions use
the boundary's piece reference instead of the subdivision's array index.

Reopening the **same folder** over its project merges in one undo step.
Untouched clips take the new spec. Clips edited or accepted by the owner
retain their current content and track (report reasons `owner-edited` and
`owner-accepted`). Manual additions remain. The saved project keeps
a list of owner-deleted references, which stay removed on later imports even
if the spec still includes them. The API report carries the current and
proposed pieces where available, and identifies linked partners or
overlapping proposals that were skipped to preserve the owner's edits.
Direct moves, trims, text/style and relationship edits mark
`touchedByUser`. A pure position shift to open or close timeline space does
not. Existing `touchedByUser: true` and `accepted: true` flags continue to
protect clips.

Run `node scripts/smoke-reel-corpus.cjs` after building to validate an
optional real corpus through the isolated Agent API. Set
`VIDEO_EDITOR_REEL_CORPUS` to a folder whose subfolders each contain a
`reel.json`; without it the script skips. The script reports a
temporary folder containing projects and `corpus.json`. Render selected
projects into that folder as `<id>.editor.mp4`, then run
`python scripts/compare-reel-corpus.py <temp-folder> <sheet-folder>` to
make same-frame comparison sheets and collect luminance SSIM and audio
measurements. The corpus is read-only.

### Replicating an edit style

1. `GET /doc` on a reference project (or ask the user what they want).
2. Compose the same structure with `/command` batches: text styles, split
   rhythm, speed ramps, transitions (`update` with `transitionIn/Out`).
3. Everything is plain JSON — copy a clip's `style` object verbatim to clone
   a look.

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

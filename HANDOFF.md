# Handoff: where the work stands (2026-12-07)

For the next chat. Read this, then `C:\Users\Admin\Human Review.md` (the user's latest notes).

## State

- All tests pass (391) and the Studio builds. The working tree has a lot of **uncommitted** changes since commit
  `4a10524`. Commit or stage only when the user asks.
- The user's Studio server must be restarted after schema changes: it reads the schema once at startup.

## Done in the last session (uncommitted)

- **Layer status:** `unpublished` (the default) or `published`. Unpublished layers are left out of packs, streams,
  renders and the mix (compiled apart as `compiled.unpublished`; `loadProject` gives only `unpublishedLayers`).
  - Studio: a status light (green = published and saved, orange = unsaved, none = unpublished) and a
    "Save & publish" split button that saves one layer.
- **Library and Studio UI:**
  - Shift/Ctrl selection and Ctrl+A / Ctrl+D (`studio/src/model/selection.ts`).
  - "Add to a layer" with "+ New set…".
  - "New layer" uses `NewLayerDialog` with `withFiles`.
  - The key editor's readout keeps a stable height.
  - The page is served with no-cache.
  - The bottom player's "More" (variants) menu is gone.
- **Engine:**
  - Looped always-on layers with their own `epochCrossfade` keep the outgoing loop playing through the join.
  - Burst now plays in in-turn layers with spacing from the start (it was ignored there before).
- **Config:** `bg` `epochCrossfade` 20; `room` `transition: slow`; `breath` `fadeOut` 0.15; `alien_language` burst
  moved to its `main` set, and the layer published.

## Done since (design-gap #5 and #2, uncommitted)

- **#5: per-set and per-point settings.**
  - Sets take `pitch`, `position` and `jitter`. Sets in a `together` layer also take `spacingFrom` and
    `crossfade`, so a bed and one-shots can share a layer.
  - Response points take `pitch` and `position`, and per-set `jitter`, `pitch` and `position`.
  - Pitch ranges blend between points. Position switches at a point.
  - Engine fixes:
    - A `per-appearance` set in a centred layer now gets its own spot.
    - A `centre` set in a `per-appearance` layer stays centred.
    - Stems keep one shared spot unless a stem set has its own position.
  - Studio: a "<set>'s own settings" panel in the set inspector, and jitter, pitch and position in the key panel.
    Notes in `checks.ts` flag per-set clock settings that a layer ignores.
- **#2: `startAt: "anywhere"`** (layer or set).
  - The first sound of each appearance or epoch joins its file part-way, at the point that file has reached on the
    shared clock. A seeded anchor per file sets that point; for crossfaded loops the period is the length less the
    crossfade.
  - Effects:
    - Long files are heard in full over time.
    - An always-on bed that picks the same file in the next epoch carries on seamlessly.
    - Later sounds play from the beginning.
    - Stems join at one point.
    - A join never lands in a file's last 10 s.
  - Events carry `fileOffset`. `chunkProcessor` trims it sample-exactly before shaping.
  - **Not switched on for any layer yet.** That's the user's choice. Candidates:
    - `hum` (a 394 s file) and `dementia` (309 s): director beds.
    - `bg`: always-on, with tones up to 155 s.
  - Only these two files are longer than 300 s now (the audit's 546 s files are no longer in published layers).
- Tests: `tests/integration/setOverrides.test.js`, `tests/integration/startAt.test.js`, and render tests
  "joining a file part-way".

## Done since (design-gap #1, per-file settings, uncommitted)

- **Format:** `sets.<name>.fileSettings: { "<path>": { volume, weight, trimStart, trimEnd, fadeIn, fadeOut } }`, a
  map beside `files` (which stays a list of paths, so loading, packs and the phone are unchanged).
  - `volume` is linear like every other volume; the Studio shows dB.
  - Only for listed files (no folder).
- **Engine:**
  - compile copies the map to `layer.fileSettings`.
  - The loader (`fileOptions` in audio.js) keys it by the name each file was found under, so moved files keep it.
  - `ownFiles` in soundscape.js shortens lengths by the trims and lines up weights with `validFiles`.
  - `finishEvent` applies the level, fades and `trimStart` (added to `fileOffset`).
- **Weights:**
  - In the shuffle bag, a whole number is that many places per round and a fraction is the chance of one more
    (like `pickWeight`).
  - The weighted picker balances toward shares in proportion to weight.
  - With no weights, no extra random draws, so existing output is unchanged.
- **Studio:**
  - Each file row in a set has a ⚙ popover (level dB, pick weight, trims, fades) and a violet summary badge.
  - Remove drops a file's settings. Move, merge, split and move-to-layer carry them along. Library moves re-key
    them, and rejects drop them.
  - Checks: a note for settings left for files not in the set, and a warning for a trimmed stem.
  - Previews include a file's own level.
- **Not done:** cue points (`starts`). `startAt` and FILES-SPEC's quiet regions cover most of it. Ask first.
- Tests: `tests/integration/fileSettings.test.js` (13).

## Done since (stem level presets, uncommitted; the user asked 2026-12-07)

- **Stem levels editor, "Start from":** a slider for how many stems play at a time (1 to all), plus a shape.
  - Stems come in order. Once that many are playing, the oldest leaves as the next comes in: 2 of 4 gives
    1 → 1+2 → 2+3 → 3+4, and "all" gives the plain build.
  - Shapes: Build, Base dips, Even.
  - Apply writes `stemLevels` (one point per stem, from 0 to 1.8), editable after.
  - Generator: `studio/src/model/stems.ts`.
- **Any number of stems:**
  - The editor uses the layer's sets.
  - The schema allows 1–16 levels per point.
  - compile maps levels to the stem sets by name, in order (numbered sets compile as before).
- Stem colours in the editor now match the set colours.
- Tests: `tests/unit/stemPresets.test.js` (7). All 389 pass.

## Done since (drag to reorder sets, uncommitted; the user asked 2026-12-07)

- Set chips at the top of a layer can be dragged to change the order (`reorderSet`, which the set menu's Move up /
  down already used). In-turn layers start each appearance with the first set: the user wants `necro_wheezer` to
  start with `breathe_in` (it lists `breathe_out` first; left for the user to drag).
- Tests: `tests/integration/setOrder.test.js` (2).

## Next (the user approved all of these, 2026-12-07)

1. **Rest of the design-gap audit**, from the user's notes in Human Review.md (summarised at the top of the audit):
   - **Position modes (intent 12):** a fixed pan, alternating left/right, and "central-ish".
   - **Distance (15):** per layer, changing over time.
   - **Density curve (32):** more layers during highs.
   - **#4 intensity-aware picking:** related to the user's note that some tags rise or fall with intensity
     (proportional or inverse). That relationship comes later.
   - **Later or out of scope:** scenes and cross-layer triggers (#8, #9), and day/night keyframes (37).
2. **TAGS-SPEC.md** (draft 2): pair rules `together` / `overlap`, companions, set tags. Open: E, F.
3. **FILES-SPEC.md:** quiet regions, `enter` / `leave: "quiet"`, threshold fades, loop help. Per-file settings
   are built (question 2 answered: per set). Open: questions 1, 3 and 4.
4. **PLAN.md** has the roadmap at the top.

## How the user likes to work

- Plan before tuning: for sound and mix questions that aren't settled, write options and questions first. Clear
  verdicts are acted on.
- Delegating smaller independent tasks to one agent is fine. Don't run UI agent audits unless asked (a
  design-gap audit was asked for and is done).
- Ask about decisions that need the user's input, with a recommended option.

# Handoff: where the work stands (2026-12-07)

For the next chat. Read this, then `C:\Users\Admin\Human Review.md` (the user's latest notes).

## State

- All tests pass (530, 2026-12-09 late) and the Studio builds. Work up to the ducking and the audit fixes is committed on `feature/ui` (the user asked on
  2026-12-08 to do sections 1–5 of the work list, commit included). Otherwise commit only when asked.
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

## Done since (position modes, design-gap intent 12, uncommitted)

- `position` (layer, set, response key, a key's set) now also takes:
  - `"near-centre"`: a new spot per sound, within ±0.25 of the middle (`NEAR_CENTRE` in scheduler.js).
  - `"alternate"`: sounds swap sides (0.3–0.9 from the middle); the first side is random each appearance or
    epoch. The side is kept in the clock's state (`lastEventEndTimes[layer].side`, stems `state.side`).
  - A number from -1 (hard left) to 1 (hard right): a fixed spot. Numbers blend between response keys.
- The new modes draw their spot when a sound starts (the together path used to draw every sub-block); the older
  modes keep their draws, so existing output is unchanged. A burst in an in-turn layer gives each sound its own
  spot with the new modes (older modes: one spot per run, as before).
- Studio: `PositionPicker` (layer inspector with an L–R slider; set panel and key panel with a number).
- Tests: `tests/integration/positionModes.test.js` (7).

## Done since (distance, design-gap intent 15, uncommitted; the user chose "wall graded" 2026-12-08)

- `distance`: 0 close (as recorded) to 1 far, behind a wall. A number or a range `[near, far]`. Set on the
  layer, a set, a response key or a key's set, combined like spacing (a set wins over its layer; keys blend,
  numbers and ranges alike). `distanceVaries` (layer or set): a range is drawn `per-sound` (default) or
  `per-appearance` (from its own seed, so setting a distance never changes which files play). Stems share the
  appearance's draw. compile keeps a range in the engine (a number becomes [d, d]).
- Engine: `finishEvent` puts `event.distance` on sounds (none at 0). Positions still draw their old `dist`,
  which stays unused (applying it would have moved every per-sound layer far away).
- Render: `src/processor/distance.js`, the review's 4_wall_graded chain: up to 24 + 8 dB quieter, air low-pass
  16 kHz → 1.8 kHz, steep wall low-pass 16 kHz → 700 Hz, echo 10 % → 70 % wet (taps up to 0.23 s). Applied before
  the fades, inside the sound's length. Distance 0 is untouched (the demo's nearest step still had 10 % echo).
- Studio: `DistanceInput` (from / to) in the layer inspector, the set's own settings, and the key panel;
  "Distance varies" beside it. Distance ranges count as random for the seed control.
- Not done: no layer uses it yet; the Studio's level previews and meters don't include it.
- Tests: `tests/integration/distance.test.js` (6), render "distance (wall graded)" (2).

## Done since (density curve, design-gap intent 32, uncommitted; the user chose "lanes open with intensity")

- Director config `density: [{ at, layers }]` (mode v2 only; project schema). A point at 0 sets the base lanes
  (instead of `maxLayers`); each higher point opens one more "high lane" per extra layer.
- A high lane opens for every high that reaches its level: from when that high climbs past the level until it
  falls back below it (or its cut), padded by `densityPad` (default 20 s) each side. Windows of overlapping highs
  merge into one stay. The layer is the first in a seeded order (per lane and group) that isn't on in a base lane
  or a lower high lane and fits the tag limits. Base lanes are exactly as before.
- `stateless.js`: `highWindow`, `highGroup`, `highLaneGroups`, `highPick`, `highLaneActivations`; wired
  into `activationsInRange`, `activationAt` and `choicesInRange` (Why panel). `globalIntensity.js` now
  exposes `high`, `every` and `longest`. The forecast's `lanes` stat is the base lanes.
- Not on for deadspace yet (the user's call). A start: `"density": [{ "at": 0, "layers": 3 }, { "at": 1.5, "layers": 4 }]`.
  High lanes don't follow transitionSpacing (their edges can fall near other lanes' edges). "Sparse at calm"
  (fewer lanes at low intensity) is not built.
- Tests: `tests/integration/density.test.js` (5).

## Done since (intensity-aware picking, design-gap #4, uncommitted)

- Layer `pickRange: [min, max]` (global intensity, mode v2; schema "Picked at intensity", Basics section like pick
  weight). A lane only takes the layer for a stay whose mean global intensity (sampled every 10 s) is inside it,
  in base lanes and high lanes alike, so a highs-only layer ([1.2, 2]) mostly plays in the density curve's high
  lanes. Layers without it are untouched. A stay that merges pieces or moves at a handover can drift a little
  outside the range.
- Why panel: a new reason, "intensity" (with the stay's mean and the range). `DIRECTOR_FIELDS` has `pickRange`.
- Tests: `tests/integration/pickRange.test.js` (4).
- Later (the user's note): tags whose layers rise or fall with intensity (proportional or inverse).

## Done since (2026-12-08: sections 1–3 of the work list, ducking, audit fixes)

- **Disabled sets** (the user asked): `sets.<name>.disabled: true` keeps a set in the layer but nothing plays it.
  compile takes it out with its point values, `on` entries and stem level column (`withoutSets`) and keeps it
  in `disabledSets`; decompile gives it back (at the end, without its point values: nothing but tests uses
  decompile). Studio: "Disable set / Enable set" in the set's menu; the chip is greyed, struck through, "off".
- **Stingers:** `small` disabled; medium from the first cut (1.5), large from 1.85. Cuts still start at 1.5.
- **E12:** an onCut `stop` layer (music) fades out over the 0.25 s *before* a cut (`CUT_LEAD`), so it is gone as
  the stinger starts. Stinger audibility is checked before the fade.
- **Ducking:** layer `duck: { tags, by, attack, release }` (defaults 6 dB, 0.3 s, 1.5 s). While a ducking layer's
  sound plays, layers with those tags (all others if none) go down; down starts `attack` s before the sound.
  Overlapping ducks don't stack; a pair ducking each other is ignored. The ducked layer's plan key includes
  the duckers' (plan cache). Studio: a "Ducks others" behaviour card.
- **deadspace config:** annc, anti and guide_annc duck `music` and `room` by 6 dB; stingers duck everything by
  6 dB; wheezer starts with `breathe_in`; annc `distance [0, 0.5]` per appearance (its far copy was already
  gone); the 13 published creature layers: `distance` 0.2–0.6 at calm → 0–0.2 at 2, per appearance;
  director `density` 3 lanes, 4 from 1.5. No layer is highs-only, so no `pickRange` is set.
  `startAt: anywhere` was already on for hum, dementia and bg.
- **Mini-audit (agent) fixes:** high-lane groups are a fixed point (the same from any query window; it was
  window-dependent with dense highs); per-sound distance is hashed from the sound (no chain draws, so
  adding it moves no other pick, and a second pass never redraws; distance is always recorded, 0 renders
  as recorded); high lanes honour fractional pickWeight; a stem with its own `alternate` keeps its own side.
- Studio: the key table has an "other" column (jitter, pitch, position, distance); the favicon is the stream
  logo (gear with yellow bars): `node scripts/make-favicon.js` → `studio/public/favicon.png`.
- Tests: disabledSets (3), ducking (3), density (+1 dense highs), distance (+1), cuts (updated).

## Done since (tag pair rules, TAGS-SPEC draft 3 steps 1–3)

- tags.json: `"<tag>": { "with": { "<other>": { "together": 0–1, "overlap": 0–1 } } }` (both ways; on either tag;
  compile → director `tagPairs`). Same-tag rules work (`hunter` with `hunter`).
- Director (`stateless.js`, "pair rules" and "companions"): each stay rolls once per rule (seeded by its
  `blockId`, now on raw pieces). A layer is only picked over a lower-lane layer of the other tag if both
  rolls succeeded (companions don't roll); handovers between layers kept apart go "under".
- Companions: a successful roll with no partner in a lower lane brings one (seeded pick among the other
  tag's layers, free there, within tag limits and pair rules) into the lane above, which gives up its pieces
  around it. Placed from the partner's raw stay (so lanes never wait on the lane above: handovers count every
  lane); the played span comes from the partner's final activation, shifted for `overlap` (by
  L(1−o)/(1+o), before or after, seeded). At overlap 1 it shares the partner's fades. Dropped when the partner
  is in the top lane, an earlier stay's companion covers that time, or no layer fits. A same-layer companion
  right after another carries on from its end.
- Exactness: failed rolls are exact (kept apart); successes are an upper bound (drops). On deadspace with
  `hunter` (0.8, 0.5): mus_hunter 32/53 appearances with necro_hunter; necro_hunter 3/14 (music limit 1).
- Studio: Rules → Tags pair rows with Together / Overlap sliders; "Plays with" lists pairs; Why panel reason
  "pair"; Listen badges a companion "with <partner>".
- vitest ignores `.claude/**` (agent worktrees); git ignores `.claude/worktrees/`.
- Tests: `tests/integration/pairRules.test.js` (6).
- Not done from TAGS-SPEC: set tags (§3), the forecast line "4 % → 22 %", same-start alignment beyond sharing
  the span (held loops start at the activation start, so they align when the spans match).

## Done since (more director work, section 4 of the work list)

- **Fewer layers at calm:** density points inside the base level's range (global `base.range` top, 0.9 by
  default) gate the lanes above the calm count by the piece's mean level (`laneLevel`); points above it open
  high lanes as before. E.g. `[{at:0,layers:2},{at:0.6,layers:3},{at:1.5,layers:4}]`. A gated lane's handovers
  can move other lanes' edges a little (over/under alternate across lanes).
- **Stay length (E15):** layer `stay: [min, max]` s ("Stays for"), drawn per stay from its id. Shorter stays
  carry on into the lane's next piece while the layer is free (raw pieces carry `blockStart`); longer ones end
  early. Anchor slots still cap a stay at maxExtended.
- **Tags following intensity:** tags.json `intensity: "rises" | "falls"`, `strength` 0–1 (director
  `tagIntensity`). Taken for a piece with a chance from its mean level: rises from 1 − s at a mean of 0.4 to 1
  at 1.2 (falls the other way), rolled per piece; Why reason "intensity" with `follows`. Studio: "With
  intensity" in each Rules → Tags card. Not set on deadspace.
- Tests: density (+1), `stayLength.test.js` (4), `tagIntensity.test.js` (2).

## Done since (2026-12-08: FILES-SPEC quiet regions and loop help, first option)

- **Quiet regions** (FILES-SPEC §2): each file's level envelope (RMS dBFS per 50 ms, 8 kHz mono decode) is
  measured once and kept by fingerprint in `<project>/cache/envelopes/<id>.json` (`src/utils/envelopes.js`), so a
  moved file isn't measured again and any threshold can be tried without decoding.
  - Pure maths in `src/utils/quiet.js`: `quietRegions(envelope, { thresholdDb = 12, level, minLength = 1, loops })`
    (dB under the file's median, or an absolute `level`). With `loops`, a stretch across the seam is one region,
    given as `[start, end]` with end past the length. Also `builtInFades` (head / tail) and `autoCrossfade`.
  - Server: `GET /api/quiet?path=&threshold=&min=&loops=1` (regions, median, head, tail, autoCrossfade).
  - Library: quiet regions shaded violet on the scrub bar (across the seam when a layer loops the file), with a
    "N quiet" note listing them.
  - Not done: shading in the set's file list; `enter` / `leave: "quiet"` and threshold fades (next in §8).
- **Loop help, auto crossfade** (§5, option 1): `crossfade: "auto"` (layer or set). Each sound is overlapped by
  the next by that file's own head + tail and fades in over its head and out over its tail, so a held loop's
  built-in fades overlap and the dip fills in. Stems use the longest stem's fades.
  - The fades come only from the measurement: the loader adds `fades` (per set, `[head, tail]` lined up with
    `validFiles`) for layers that use "auto", kept in the layer's audio cache, so packs carry them. Trims shrink
    them. Not measured: a plain loop.
  - Engine: `crossfadeSeconds` / `autoCrossfade` (quiet.js); the scheduler's `crossfadeFor` and `joinPart` and
    soundscape's `finishEvent` read them. Other layers: no change, no extra draws.
  - Schema `definitions.crossfade` (seconds or "auto"); compile passes it through. Studio: "From the file's own
    fades" tick by Loop crossfade (layer inspector and the set's own settings).
  - Not switched on for any layer (the user's choice). Candidates: the layers the Library flags "loops with a dip".
- **Listen to the seam:** Library buttons "▶ Seam" (the 4 s around the join, end → start, plain) and "▶ Seam, auto
  crossfade". `GET /api/seam?path=&crossfade=auto|<s>&seconds=4` renders it with FFmpeg (`src/utils/seam.js`).
- Tests: `tests/unit/quiet.test.js` (11), `tests/integration/autoCrossfade.test.js` (8), `tests/render/seam.test.js`,
  and the routes in `tests/integration/library.test.js`.

## Done since (playlists and set tags; the user also had `Amb Cats/mus` flattened)

- **Playlist on the clock:** layer `playlist: true` with files in turn. The files (all sets, in order) are one
  loop on the absolute clock (their lengths plus the spacing at that moment); each appearance or epoch starts
  with the file playing then, joined part-way (`playlistAt` in soundscape.js), and runs on in order.
- **Set tags** (TAGS-SPEC §3): `sets.<name>.tags`; compile gives the layer `setTags` (every set) when any set
  has tags. With `hold: set` the director picks the set per stay (`heldSet`, seeded by the stay id, steered to
  a set a pair rule ties to something in a lower lane, fitting tag limits and pair rules), activations carry
  `set`, and the soundscape plays it. Tag counting, pair rules, handovers and companions now work on items
  (layer + set: `itemTags`); a companion can be a layer whose held set has the wanted tag. In layers whose sets
  switch with intensity, set tags only matter to pair rules (not limits). Studio: "This set's own tags".
  `DIRECTOR_FIELDS` gained `holdSet` and `setTags`.
- **Library:** the user asked to collapse `Amb Cats/mus`'s 27 "Dead_Space_2_Ingame_OST…" subfolders into `mus`:
  done (417 files, no name clashes, nothing in the project referred to them).
- Tests: `playlist.test.js` (2), `setTags.test.js` (4).

## Done since (FILES-SPEC §3–4: quiet points and fades that follow the file)

- Layer `enter: "quiet"` / `leave: "quiet"`, `quiet: { below, minLength }` (defaults 12 dB under the file's median,
  1 s), `fadeFollows`. The loader adds each file's quiet regions `[start, end, fallStart]` (`quietOf` in
  envelopes.js, from the cached envelope; in the layer audio cache, so packs carry them; held loops join the seam).
- **enter:** an appearance's first sound joins one of its file's quiet regions (seeded per appearance) and fades
  in across it (up to 10 s). Not on always-on epochs; a playlist takes precedence.
- **leave:** the sound playing at retirement T ends in the region nearest T, preferring the latest one up to
  30 s before, else the first up to 10 s after (the user: "before, or a little after"); it fades across the
  region (up to 10 s), is held at its level until then (no director fade-out), and nothing starts after.
  No region in the window: as before.
- **fadeFollows** (FILES-SPEC §4, as far as built): the leave fades over the stretch where the file is already
  falling into the quiet point (`fallingInto`), ending where it goes quiet. Cuts at always-on epoch joins and
  `onCut` eases don't snap yet.
- Trims (per-file `trimStart`) aren't taken into account by enter's region pick (rare together).
- Tests: `quietPoints.test.js` (5), quiet.test.js (+1).

## Done since (second mini-audit fixes)

- Companions: one rule choice (`companionRule`) for placing and for the "earlier companion covers this time"
  check (two rules could put two companions in one lane); no companion in a lane resting at calm.
- Held sets (set tags) are kept through a stay across slots even without pair rules or `stay` (`heldTagged`).
- Density: without a point at 0, `maxLayers` is the calm lane count (steady points used to add ungated lanes).
- Quiet regions are read in trimmed time (a file's `trimStart`); leave holds only the activation's own fade-out
  (`presenceAt(layer, t, noFadeOut)`), so a music cut still stops it; the soundscape always plays the
  director's held set; plan keys include quiet regions.
- Tests: regressions in pairRules, setTags, density, quietPoints.

## The DS2 in-game OST in `Amb Cats/mus` (analysed 2026-12-08, nothing set up yet)

- `audits/2026-12-08-ds2-ost-stems.md`: 34 areas with stems; per area Ambient Core 1 / Core 2 (A, B) plus "Ambient"
  = A + B already mixed, and Chase Buildup / Layer (C, D) plus "Chase Peak" = C + D. Every mix fitted its stems
  (loudness envelopes, 10–35 dB residual). ~10 s longer stems carry a decay tail past the loop point. 93 files are
  standalone cues. Suggested (the user's call): one four-stem layer per area, mixes left out, tails trimmed.
- **Layers built (the user chose one four-stem layer per area, 2026-12-09):** 35 unpublished `mus_ds2_*` stems
  layers: sets core1, core2, buildup, layer (two-stem where an area has only one pair; Processing Facility split
  into ambient and chase, its chase stems being 516 s). Stem levels: the "2 at a time, build" preset. Stems up
  to 15 s longer than the shortest in the layer have `trimEnd` (the decay tails); Sequence 05's double Core 1 is
  trimmed to its first pass. Settings as the other music layers (onCut stop, slow, buildIn 90, startAt anywhere,
  volume 0.4) with pickWeight 0.25, so publishing many doesn't swamp the music. Not listened to yet.
- Engine: a stems layer whose sets hold one file each plays them as one piece whatever their names (pieceKey
  only matched names differing by a number). Test: `stemsByPosition.test.js`.
- The "48 problems" badge the user saw was their Studio server running the old schema (disk: 0 problems).

## Done since (2026-12-09: STREAM-SPEC steps 1–3, and scaffolding for 4–7; nothing streamed)

- **Step 1, measure:** `npm run stream-bench` (chunk render speed with 1 and 2 workers; 15 s segments at 720p15
  still + panel, 720p15 and 1080p30 animated, x264 veryfast and h264_qsv, alone and alongside the audio). The
  dev box's numbers are in STREAM-SPEC §1.3.
- **Step 2:**
  - `<project>/stream.json` (`src/project/schema/stream.schema.json`, loaded by `load.js` like the others;
    `src/stream/config.js` reads it, fills defaults and runs the checks, each with a fix).
  - Migration: `npm run migrate-stream` (`src/stream/migrate.js`). deadspace moved: `stream.json`, and
    `stream/deadspace-background.jpg` (copied; `assets/` keeps its copy). project.json's `stream` block is gone;
    the schema still accepts it (deprecated), and the loader reads it with a warning when there's no stream.json.
  - Loop cache: `out/stream/<project>/loop-<hash>.mp4`, the hash of the visuals, size/fps/bitrate, project name,
    image and font files and `BUILDER_VERSION`. A second start doesn't rebuild.
  - Start phase T mod L: `-ss` with `-stream_loop` broke stream-copy timestamps (each pass restarted at the seek
    point), so a start remuxes a rotated copy of the loop from the keyframe at or before the phase
    (`loop-phase.mp4`, about a second).
  - Dry run: no key → real time to FFmpeg's null output (forever) or `out/stream/<project>/<stream>/dry-run.mkv`
    with `--minutes`; `--record` writes `test.mkv`, `--preview 30` writes `preview.mp4`. `scripts/stream.js`
    takes `--project` / `--stream`, writes `status.json` every 5 s and stops on a `stop` file there.
  - Not done: the 3-hour soak. A 60 s drift check (stream-copied rotated loop vs audio, four passes) is in the
    tests.
- **Step 3:**
  - Layers with `pan`, `zoom`, `drift`, `breathe` (`src/stream/loop.js`): each image is scaled once, then
    moved per frame by FFmpeg expressions of the frame number modulo its period. Breathing is one colour mixer
    per opacity level (1/200 steps) enabled on its frames (sendcmd landed early: frames queue between it and
    its target). Pan and drift move in whole pixels; zoom is smooth.
  - Bar text: `static`, `ticker` (one pass per period, the divisor of the loop nearest the speed asked for),
    `rotate` (lines × hold divides the loop, 0.6 s fades), `{project}`. Font: DejaVu Sans Bold in
    `assets/fonts/` with its licence.
  - deadspace: the background (pan 40×12 px / 120 s, zoom 1.04 / 60 s) and a generated tileable fog
    (`scripts/make-fog.js`; drift −1 / 120 s, breathe 0.25–0.6 / 40 s), rotating text, 1080p30 at 4500k, and
    a `debug` stream (segments, not built). A 2-minute render: `out/stream/deadspace-2min.mp4` (gitignored).
    The 120 s loop took about 6 min to build here (x264 medium) and is 40 MB.
- **Scaffolding (marked "not built yet" in code and UI):**
  - Studio **Streams** place: a card per stream (kind, mode, size, bitrates, status "not running (streaming not
    built yet)"), Start / Stop disabled, a working **Preview 30 s** (a job running `stream.js --preview 30`,
    played in the card), YouTube title / description with Copy, the visuals read-only (no editor yet).
  - Header **project menu**: the current project and the others under `projects/`; switching is not built (it
    says to restart with `--project`). **New project…** works: `projects/<slug>/` from a template
    (`src/project/create.js`: project.json, tags.json, empty layers/, stream.json with a main stream; a library
    from autoamb.local.json or its own audio/). "Copy rules from" and "Add a library" are not built.
  - Server: `GET /api/streams`, `POST /api/streams/preview`, `POST /api/streams/start|stop` (501),
    `GET /api/projects`, `POST /api/projects/new`, `/stream-files/<project>/<stream>/preview.mp4`.
  - `src/stream/secrets.js`: the secrets folder's paths and a key mask; nothing reads a key.
  - `src/stream/debugPanel.js`: the panel's signature, a placeholder SVG and the TODO (step 7). No rasteriser.
- Tests: `tests/unit/streamConfig.test.js`, `tests/render/streamLoop.test.js` (seamless joins, period checks,
  cache, phase, drift, dry run), `tests/integration/newProject.test.js`, `tests/integration/studioStreams.test.js`.
- The engine, director and scheduler are unchanged.

## Done since (stream build: mini-audit fixes, 2026-12-09)

- Loop builds write a unique `.part` each (two builds of one loop can't corrupt the cache); the newest 3 loops
  per project are kept and stale temp files / work folders (over an hour) removed (`pruneLoops`).
- `stream.js`: the rotated loop is per run (`loop-phase-<pid>.mp4`, removed on exit); a preview keeps its own
  status and stop files (`…/<stream>/preview/`), so it can't disturb a running stream.
- Studio server: POST/PUT from another site (an Origin that isn't the Studio's host) get 403.
- `filterPath` escapes both FFmpeg levels (paths with `'`, `[`, `,` or `;` work); New project refuses Windows
  device names (con, nul, com1…).
- Tests: newProject (+1), studioStreams (cross-site), streamLoop (+2).

## Done since (2026-12-09: v10 phone marks)

- Pack v10 pulled from the phone to `out/packs/v10` (replays need it); marks in `out/marks/marks-2026-12-09T06-19-54-229Z.json`,
  triaged in PLAN.md "Phone marks, 2026-12-08 / 09".
- The seven necro layers added 2026-12-08 (corruption, exploder, feeder, guardian, pack, ubermorph, wheezer) now
  match the older ones: volume 0.2 → 0.45 with intensity, `necro` tag, `pickWeight` 0.2. Uncommitted.
- Open for the user: whispers options, and the "even spreading" (golden-ratio rolls) idea.
- `stream.json` main stream: the user's YouTube title and description (2026-12-09).
- **SOUNDSCAPE-SPEC.md**: the user answered §8 (Layer stays separate; approximate is fine with a badge; the
  forecast can be a middle view; all overlays, default none; start on the keyframe grid). **Built 2026-12-09:**
  - Studio places are now Layer | Soundscape. Soundscape: left nav (Director, Project defaults, streams, tags),
    middle Timeline / Forecast / Picture / Runs, right editor for the selection. Old places map across.
  - Picture (`PictureView.tsx`): the cached loop at T mod L (exact), else a canvas drawing with loop.js's maths
    (approximate; the logo's motion is shared via `src/stream/logoMotion.js`); YouTube overlay (desktop at
    854/1280/1920, mobile, thumbnails; sizes in `studio/src/model/ytOverlay.json`), safe area, F = full screen.
    URL params: `?place=soundscape&view=picture&stream=debug&overlay=desktop&player=theatre&safe=1&at=<epoch>`.
  - Visuals editor (`VisualsEditor.tsx`) in the stream panel: bar font (any installed font, by name), text mode,
    lines, rotate timing (line, gap, transition fade/slide/cut and its length), layer motions, render settings.
    Unsaved edits draw in the Picture; Save writes stream.json after the checks. A rotating line's slot is
    transition + line + transition + gap (the user, 2026-12-09).
  - `visuals.bar.font` (looked up in stream/, assets/fonts/, system fonts; not shipped: Lucida's licence). The
    logo is Lucida Sans Demibold Italic (from `Downloads/AutoAmb Text.psd`); the bar text is Lucida Sans Regular.
  - deadspace visuals: background static (pan and zoom removed, the user's call); fog unchanged pending a choice.
- **Real time (the user's rule: what plays at wall time T is what was generated for T):** real-time runs start at
  a future T on the 30 s grid (chunks and keyframes), render from T − lead (`render.lead`, default 60), start the
  encoder at T (spawned 0.5 s early). `npm run stream -- --capacity` measures; every run logs per-chunk times to
  `out/stream/<p>/<s>/runs/`; `src/stream/capacity.js` simulates lead and buffer. Dev box (i5-7200U): 2 workers
  6.5× real time, slowest chunk 19 s of 15; needs buffer 2–3, lead 30–45 s. 10-min rehearsal: least margin 47 s.
- **Going live (first tries, 2026-12-09 evening):**
  - Keys: `%USERPROFILE%\.autoamb\keys.json`, by project *folder* name (`deadspace/debug`). The Datacord key was
    refused by YouTube; the user made a new debug key (set via the Studio's "Save key", `POST /api/streams/key`).
  - Studio: "Start test stream" (confirm) / Stop / live log in the stream card; the run is detached (survives the
    Studio) and logs to `out/stream/<p>/<s>/live.log`. CLI: `npm run stream -- --stream debug --live`.
  - Network: port 1935 (RTMP) is blocked here, and FFmpeg's GnuTLS fails YouTube's RTMPS handshake, so RTMPS goes
    through `src/stream/rtmpsTunnel.js` (FFmpeg → plain RTMP on loopback → Node TLS → a.rtmps.youtube.com:443,
    `-rtmp_tcurl` set). Every FFmpeg spawn has `windowsHide` (a detached run opened a console per FFmpeg).
  - A dead encoder now fails the writer (it waited for 'drain' forever). `-rw_timeout` was tried and removed: it
    ended a healthy stream after ~45 s (the RTMP side waits on quiet reads).
  - It went live for ~44 s (ended by that timeout). **YouTube saved the session as a video; the user doesn't want
    that.** Not solved: needs YouTube Studio settings or the API (a broadcast without recording); ask first.
- **Upload is the limit on the dev PC:** measured 0.89 Mbit/s up. The 1080p loop averages ~2.1 Mbit/s (+0.19 audio),
  so a 1080p run sent at ~0.4× real time ("YouTube is not receiving enough video"). The debug stream is now 854×480,
  30 fps, 500k video, 96k audio (~0.62 Mbit/s). Runs log "N s behind the clock" (streamer `behind`) when sending
  can't keep up; the underrun count only sees rendering. The streaming machine wants ≥ 3–5 Mbit/s up for 1080p.
- **Next (the user, 2026-12-09):** the streaming machine gets the code tomorrow or Friday: set-up, seeing logs, simple
  remote connection and changes.
- **480p "Preparing" on YouTube:** the 480p loop had a non-square pixel aspect (SAR 1280:1281, from scaling a 16:9
  image to 854×480); the builder now ends with `setsar=1` (1080p loops were already 1:1, unchanged). A 5-min run
  after the fix kept time (21 chunks, 0 underruns, ~2–3 s steady behind) and **played well on YouTube** (the user).
  YouTube then warned "audio bitrate (0) lower than recommended 128 Kbps": debug audio raised 96k → 128k; check on
  the next run whether the "(0)" goes (it may be the FLV metadata, not the audio).
- **Stream profiles (the user, 2026-12-09):** debug stays low (854×480, 30 fps, 500k video, 128k audio) for testing
  from the dev PC; main stays full (1920×1080, 30 fps, 4500k, 192k).
- **YouTube settings to control from the Studio later (API; verify field names first). Agreed with the user:**
  - recording **off** (no saved video; `recordFromStart`), auto-stop **off** (a drop or restart keeps the same
    broadcast), added delay **off** (`monitorStream.broadcastStreamDelayMs`), latency **normal**;
  - DVR **on** (the user: "might as well"); live chat **on, no slow mode** (the user expects little traffic), set by
    the Studio;
  - title / description / category / privacy from stream.json, a thumbnail from the loop, made-for-kids **no**,
    embedding on; the key stays on variable resolution / frame rate.
  - The Datacord OAuth token's scopes are unchecked. Until this is built, each test run is saved as a video.
- **Logo version text:** `visuals.bar.logo.subtext` (Studio: "Logo version text") redraws the title image with new
  text in the original's style (`src/stream/logoTitle.js`: old "(v0.1)" flood-filled out, new text drawn at full
  size; calibrated at 656 px, x 7045, y 737: 98.8 % overlap with the original). Unset: the original image, so loop
  keys don't change. The user wants later: the title text, font, colours, outline and size editable too.
- Root `node_modules` was found empty on 2026-12-09 and restored with `npm ci` (the Studio uses the root one; `studio/node_modules` is not needed).

## Next (the user approved all of these, 2026-12-07)

1. **Rest of the design-gap audit**, from the user's notes in Human Review.md (summarised at the top of the audit):
   - **Later or out of scope:** scenes and cross-layer triggers (#8, #9), and day/night keyframes (37).
2. **TAGS-SPEC.md** (draft 3): built (pair rules, companions, set tags). Not built: the forecast line "x % → y %".
3. **FILES-SPEC.md:** built: quiet regions, loop help (auto crossfade, seam listen), `enter` / `leave: "quiet"`,
   fades that follow the file (for leaves). Not built: loop points, seam graph, snapping epoch / cut fades. Per-file settings
   are built (question 2 answered: per set). Questions 1 and 3 answered 2026-12-08 (leave before or a little
   after; auto loop crossfade first); 4 defaults to per layer + per set. Not built.
4. **PLAN.md** has the roadmap at the top.
5. **STREAM-SPEC.md** (draft 1, from an audit and a design agent; audit in `audits/2026-12-09-streaming-audit.md`):
   the picture as layers rendered ahead (still / periodic / stepped). Normal streams use one cached, seamless,
   pre-encoded loop that is stream-copied. Debug streams use segments rendered ahead, stepping every 10 s. A
   `stream.json` per project, several projects in the Studio, a Streams place, YouTube settings by hand first.
   The user answered questions 1, 2, 5 and 8; the rest use the recommended defaults. Build order in §8. Steps
   1–3 built 2026-12-09 (above); next is step 4, the unlisted YouTube test (needs the user's key in
   `%USERPROFILE%\.autoamb\keys.json`), then 5–7 over the scaffolding. The dev PC isn't the streaming machine. The old Datacord bot's logs may hold the stream key (don't
   open them).

## How the user likes to work

- Plan before tuning: for sound and mix questions that aren't settled, write options and questions first. Clear
  verdicts are acted on.
- Delegating smaller independent tasks to one agent is fine. Don't run UI agent audits unless asked (a
  design-gap audit was asked for and is done).
- Ask about decisions that need the user's input, with a recommended option.

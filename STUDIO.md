# V2 config as data, and the Studio UI (design)

Goal: everything about a soundscape can be changed either by editing JSON files
or in the Studio, and both stay in step. No setting lives only in code.

## The idea in one picture

```
soundscapes/deadspace/*.json  ──load──▶  validate (schema)  ──compile──▶  engine config (today's shape)
        ▲                                     │                                  │
        │ save (one layer = one file)         │ schema also drives               ▼
        └──────────────  Studio  ◀────────────┘ the Studio's forms         engine (unchanged, stateless)
```

- **JSON is the source of truth.** One file per layer, so a Studio save touches one
  file and git diffs stay readable.
- **A JSON Schema** describes every option: type, range, default, units, help text,
  and which Studio widget edits it. The loader validates against it, and the Studio
  builds its forms from it. A new engine option is added to the schema once, and it
  then shows up in the Studio with no UI code.
- **A compile step** turns the friendly JSON into the engine's current internal shape
  (`calm_in_frequency`, `1 / x`, ...). The engine itself doesn't change, and a golden
  test proves the compiled JSON equals today's `config.js` exactly, so the migration
  changes nothing audible.
- **The engine is stateless**, so a saved change takes effect at once: the Studio
  rebuilds the soundscape and the next render or chunk uses it. No restart, no state to migrate.
- Packs for the phone carry the *compiled* config, so the phone needs no schema or validator.

## Files

```
soundscapes/deadspace/
  soundscape.json        name, seed, master volume, chunking, fileOrder, stream, director (global, transitions, ...)
  tags.json              every tag: limit, exclusions, (later) affinities, colour, description
  layers/breath.json     one file per layer
  layers/necro_slasher.json
  ...
schema/
  soundscape.schema.json, tags.schema.json, layer.schema.json
studio.local.json        (gitignored) machine-specific: library path, ports
```

Comments can't live in JSON, so every object may carry `"notes"` (shown in the Studio
next to the field). The explanations in today's `config.js` move there.

## Friendlier layer format

Three things change from today's shape; the compile step converts them back:

1. **Seconds, not rates.** `"spacing": 2` (seconds) instead of `frequency: 1 / 2`.
   A layer says what the spacing is measured from: `"spacingFrom": "end"` (today's
   `bufferBetweenSounds`: silence after a sound ends; 0 = gapless) or `"start"`
   (start to start). `variance` becomes `"jitter"` (seconds).
2. **Per-set values nest under the set**, instead of `<set>_<prop>` string keys.
3. **Intensity keys are a list** of points, and the sets that are on are listed by name
   (`"on"`), instead of a `_weight: 0/1` per set.
4. **Files can be linked by name, not only by pattern.** A set has any of `files`
   (patterns), `include` (exact file names added by hand) and `exclude` (exact names
   left out even when a pattern matches). The Studio edits these as you add, remove
   or move files, so patterns stay for "everything like this" and names cover the
   exceptions. A set can be a plain list (`include` only); "Freeze to list" turns a
   set's current matches into one. File measurements (duration, loudness) are kept
   per folder in `cache/files-<folder>.json`, so re-linking only measures new files.
5. **Bursts and held sets.** `"burst": { "count": [4, 14], "gap": [0.07, 0.22] }` (on the
   layer or a set) turns each trigger into a quick run of sounds (keypresses, chirps); the
   spacing is then between runs. `"holdSet": true` makes each activation keep to one set
   (announcements from one area). Stems layers show *pieces*: each piece's stems are
   paired by name, so pieces never mix.

Breath, today 40 lines of JS with helpers:

```json
{
  "name": "breath",
  "folder": "isc",
  "tags": ["clarke"],
  "always": true,
  "rhythm": true,
  "volume": 1,
  "play": "sets-in-turn",
  "spacingFrom": "end",
  "jitter": 0.15,
  "directionality": "none",
  "sets": {
    "calm_in":      { "files": ["isac_vx_breathing_hlmt01_(0[0-4]).ogg"], "spacing": 2 },
    "calm_out":     { "files": ["isac_vx_breathing_hlmt01_(0[5-9]).ogg"], "spacing": 0.3 },
    "laboured_in":  { "files": ["isac_vx_breathing_hlmt01_(10|12|19|2[01]).ogg"], "spacing": 1.4 },
    "asphyx":       { "files": ["isac_vx_breath_asphyxiation_hlmt01_\\d{2}.ogg"], "spacing": 0.9 }
  },
  "intensity": [
    { "at": 0,    "volume": 1.6, "on": ["calm_in", "calm_out"] },
    { "at": 0.6,  "volume": 1.3, "on": ["calm_in", "calm_out", "laboured_in", "laboured_out"] },
    { "at": 1.85, "volume": 0.6, "on": ["asphyx", "heavy_out"], "sets": { "asphyx": { "volume": 0.25 } } }
  ],
  "notes": "Louder tiers are louder files (calm ~-43 dB ... asphyxiation ~-15 dB), so the gain eases off as intensity rises."
}
```

**Presets** replace the JS helpers. A layer can say `"preset": "bed"` (tiers that
crossfade with intensity), `"stems"` (stem build) or `"heartbeat"` (BPM per point
instead of two frequencies), with only that preset's parameters:

```json
{ "name": "comm", "preset": "bed", "folder": "amb", "tags": ["room"],
  "sets": { "very_healthy": { "files": ["amb_comm_array_very_healthy.exa.ogg"] }, "broken": { "files": ["..."] } },
  "tiers": [ { "at": 0, "set": "very_healthy", "volume": 0.18 }, { "at": 1.5, "set": "broken", "volume": 0.22 } ] }
```

```json
{ "name": "heartbeat", "preset": "heartbeat", "always": true, "rhythm": true, "folder": "isc",
  "sets": { "systolic": { "files": ["marker_heartbeat_01_boom_ba_seq_00.ogg"] }, "diastolic": { "files": ["..._01.ogg"] } },
  "systole": 0.4,
  "intensity": [ { "at": 0, "bpm": 45, "volume": 0.07 }, { "at": 2, "bpm": 140, "volume": 0.5 } ] }
```

The Studio shows a preset's own form (e.g. tiers on an intensity strip), with an
"Expand to custom" button that turns it into a plain layer.

**Groups are tags.** Necromorph *variants* become their own layers (`necro_slasher`,
`necro_brute`, `necro_lurker`, ...), each with its sound types (skitter, snarl, roar)
as tiers, all tagged `necro`. The tag's limit then picks "a few variants this time".
Whispers and computer sounds split the same way.

## The Studio (`npm run studio`, desktop browser)

A small local Node server (no framework) and a single page (Preact + htm, kept in
the repo, no build step). Five views:

**1. Layers.** A list grouped by tag, with each layer's state now (on/off, intensity,
presence). Clicking a layer opens its editor:

```
breath  [isc]  tags: clarke ✕ +        always ☑  rhythm ☑   volume [1.0 ]   transition [any ▾]
──────────────────────────────────────────────────────────────────────────────────────────────
Sets                         files (live match)                  spacing   ▶ audition
  calm_in    isac_vx_breathing_hlmt01_(0[0-4]).ogg   5 files ▸   2.0 s     ▶ set   ▶ each file
  calm_out   isac_vx_breathing_hlmt01_(0[5-9]).ogg   5 files ▸   0.3 s     ▶
  + add set
Intensity   0 ───────── 0.6 ───── 0.9 ───── 1.3 ───── 1.6 ──── 1.85 ── 2
  on        ████calm████████████                                       (drag edges)
            ............█████laboured███████████
                                          ......████heavy██████
  volume    ╲___________________________________________╲___           (drag points)
Audition: [ at 1.0 ▶ ]  [ sweep 0→2→0 ▶ ]  [ solo in the live mix ]
```

- File patterns match **live** as you type: the match list shows count, durations and
  loudness, and a play button on every file.
- The intensity editor is a chart: drag points, see the curve. Under it sits the same
  data as a plain table, for exact numbers.
- Audition renders the layer alone (at an intensity, or as a sweep) and plays it in the browser.
- Save writes `layers/<name>.json`, validated first; errors show on the field.

**2. Director.** Every director setting (global curve, highs, transitions, durations,
lanes), with a live graph of the global intensity over the next hours as you change
it. Tags: limits, exclusions, colours.

**3. Timeline.** Any window of time (it's all stateless, so any time works): the global
curve on top, then one lane per layer (presence × intensity as a filled band, its
sounds as ticks), and phone marks as pins. Drag across a region to render and play
it, with per-layer solo/mute.

**4. Library.** The audio folders, with what's used and unused (the coverage report,
live), copy duplicates, and play buttons. "Add to set..." on any file or selection.

**5. Live.** Play the soundscape live in the browser. Manual mode: switch layers in and
out (with their normal transitions) and hold the global intensity with a slider,
instead of the director. This is a stand-in director object with the same calls
(`activationsInRange`, `intensityAt`, `presenceAt`), which the engine already accepts.

### Server API (sketch)

| Call | What |
| --- | --- |
| `GET /api/soundscape` | raw JSON files, compiled config, schemas |
| `PUT /api/layers/:name` (and soundscape, tags) | validate, write the file, rebuild |
| `GET /api/match?folder&patterns` | files a pattern matches, with duration/loudness |
| `GET /audio/:folder/:file` | a library file (range requests, for seeking) |
| `GET /api/timeline?from&to&step` | global + per-layer intensity/presence, activations, sounds, marks |
| `POST /api/render` | render a window (solo/mute, intensity override) to FLAC; cached by content hash |
| `GET /live.flac`, `POST /api/manual` | live stream; manual-mode state |

The JSON files can also be edited in an editor while the Studio runs: it watches
them and reloads. Git is the history; the Studio shows which layers changed since
the last commit, and can revert one.

## Build order

1. **Schema + compile + converter.** Write the schemas; compile JSON to the engine
   shape; convert today's `config.js` to JSON once (presets kept). Golden test:
   compiled JSON == `config.js` exactly. Switch `index`, `stream`, `pack`, `review`,
   `replay` to load the soundscape folder.
2. **Studio, read-only:** layers, sets with live file matches and playback, the
   timeline with graphs and render-to-play, the library.
3. **Studio editing:** schema-driven forms, the intensity chart, presets, audition, save with validation.
4. **Live and manual mode.**
5. Then phase 2 content (necro variants, splits, bursts, tag affinities) is done
   *in* the Studio, which is the real test of it.

---

# Studio v2 plan (2026-12-03)

Goal (the user's words, short): make changes in the Studio without Claude tuning values or making test
renders; every setting visible as a clear option with a line of help; hear changes in (near) real time;
stay usable as more rules arrive. Mock-ups: the "AutoAmb Studio redesign" design canvas (layer editor,
intensity editor, director). Sources: a read-only audit of every schema field, `compile.js` and the engine.

## Traps found in the audit (fix or lint first)

- A layer measuring spacing from the start with no spacing set never plays, with no warning; `spacing: 0` there
  is skipped. Spacing blends between points as a rate (1/s), so halfway from 10 s to 2 s is ~3.3 s, and in
  "end" mode a 0 (gapless) neighbour makes the curve non-monotonic.
- `play` is usually implicit: "end" mode with several sets silently becomes in-turn (breath, annc). In-turn with
  "start" mode is a different code path that ignores `on`, `phases`, `burst` and `crossfade`.
- A point without `volume` means 1, not "blend"; a point without `on` (when others have it) turns every set on.
- A set's `weight` is only on/off; point-level per-set volume *replaces* the point volume while set-level
  volume *multiplies*. `pitch` changes pitch only (length kept), though it says pitch/speed.
- Missing `director.mode` means the old V1 director; `minLayers` is never read; tag `color` is unused.
- Presets hide their values (bed, stems, heartbeat), and a layer's own fields override them silently
  (`tiers` + `intensity`, `stemFiles` + `sets`). `wholeFiles` silently disables `onCut: "stop"`.
- `pickWeight` ≥ 1 is rounded to whole turns; below 1 it is a chance: two settings in one.
- Fixed in the Studio already: "Play it out" on a trigger layer (stinger) had no spacing; it now plays its
  sounds 2 s apart.

## Config model: small core plus opt-in modules

A layer has a **kind** (how it schedules), **when it plays**, a few core fields, and **modules** it opts into,
each one nested object shown only when added (as `burst` already is). New rules (affinities, chains, distance,
near/far, manual) arrive as modules, not as more flat fields.

| kind | replaces | examples | spacing means |
| --- | --- | --- | --- |
| scatter | together, start | drip, necro, typing | start to start, per set |
| sequence | in-turn (end or start) | breath, annc | wait before each set's turn |
| playlist | files-in-turn | guide_annc | gap between files |
| bed | preset bed | rooms, drones | loops; tiers crossfade |
| stems | preset stems | music | between pieces |
| pulse | preset heartbeat | heartbeat | from BPM |

- **When it plays**: director (default) / always (with rhythm, epoch crossfade) / at a cut (stingers).
  Director-only fields (pick frequency, fade speed, ramp-in, on cut, whole files) show only for "director".
- **Intensity points**: a point pins only what it lists (the rest blends); `on` carries forward; drop `weight`;
  per-set volume at a point becomes a trim that multiplies. Spacing blended in seconds is an audible change:
  behind a switch, with A/B review renders, then the default.
- **Stems** (from the stems review): a **loudness target per intensity** plus where each stem enters and how
  earlier stems sit under the newest. Every piece is matched to the target, whatever its stems (variants B-D
  in `out/review/stems/`). Pick by ear before building it.
- **Renames** (labels first via schema `x-label`, JSON keys later in one migration with a "compiles the same"
  golden test): directionality → pan, transition → fade speed, buildIn → ramp-in, pickWeight → turns + chance,
  holdFile/holdSet → hold module, follow/restIntensity → response module, slotCrossfade → alwaysCrossfade,
  maxLayers → lanes; remove minLayers, V1-only fields; V2 the default.
- **Schema annotations** drive the forms: `x-label`, `x-help` (one line), `x-level` (core / more / expert),
  `x-when` (show condition), `x-scale` (log seconds, dB), `x-default-from`, `x-module`, `x-preview`.
- **Lints** in `load.js`: the traps above as errors or warnings, shown inline in the Studio.

## Studio

- **Drafts**: edits stay in the browser until Save; every preview (audition, timeline, render) uses the draft.
  Unsaved dots, a Changes drawer with a diff, undo/redo, revert, and a `.history` copy on save.
- **Layer editor**: header (kind, when it plays, tags, save), then cards: Sound sources (sets as cards with
  "on at 0.8-1.4" and override chips), Intensity, Timing, When it plays, Space, Level, and expert settings
  behind one switch. Inherited values show greyed with their source ("from bed", "project default").
- **Intensity editor**: lanes over 0-2 (volume per set, sets on, spacing, BPM), draggable points, a probe
  with a readout and "loop here", a keyframe table for exact numbers, and a shaded band showing where the
  layer actually spends its time. For stems, a loudness-target lane and stem entry points.
- **Hear it** (right panel): shape, a plan strip of every sound the layer will play (instant, no render),
  Quick play (browser WebAudio from the plan, under a second) or Accurate render (seconds), A/B saved vs draft,
  seed and new take, checks.
- **Director** and **Tags**: forms with the next 6 h graph and stats (highs/hour, stingers/hour, time on per
  layer) recomputed in the browser on every change; tag limits, exclusions, colours.
- **Preview tiers**: graphs and checks instantly (engine modules served to the browser: compile, intensity and
  the whole director run there unchanged); plan strip ~0.1-0.3 s (new `/api/plan`); quick WebAudio loop
  < 1 s; accurate solo render ~4 s per minute; full mix as now.

## Phases

1. **Drafts and preview of unsaved edits**: overrides on audition/render/timeline, `/api/check` with lints,
   `/api/plan`, static `/lib/` route, history on save; the JSON editor becomes a live draft with A/B and a plan strip.
2. **Schema-driven layer form**: annotations and copy for every field, the form renderer, sections, levels,
   inherited badges, undo/redo, JSON tab kept as an escape hatch.
3. **Intensity editor and plan view.**
4. **Quick play in the browser** (WebAudio from the plan; accurate render one click away).
5. **Config model v3**: kinds, when-it-plays, modules, renames, with a migration script and a compile-equality
   test; audible changes (spacing blend, stem loudness target) each behind a switch with review renders;
   a new phone pack.
6. **Director and Tags forms with live stats.**
7. **Manual mode and new modules** (affinities, chains, distance/occlusion, near/far).

---

# Studio design review, round 2 (2026-12-03)

User feedback on the mock-ups: the layer editor is alright but cramped; the intensity editor is good
(a keyframe editor); the director screen is not useful (metrics don't help set up, experiment with or review
config); flows need more thought, built from real layers; pick a UI framework so we don't design at the
"elemental" level. The mock-ups were hand-written markup, no framework; they stay as a rough guide only.

## What the first mock-up got wrong

1. **It laid out fields instead of designing tasks.** Everything shows at once (sets, intensity, timing,
   space, level, preview, checks) because the screen never decides what you are doing. Hence cramped.
2. **It hid the real complexity: values live at three levels.** Layer, set and intensity point (and the
   project default above them). "Spacing" can be set in four places. The mock shows set chips and a layer
   jitter slider, but never says which value wins or where to change it. Fix: one **inspector** that follows
   the selection (layer / set / point), and every field says where its value comes from and what overrides it.
3. **Rare decisions were given the most space.** Kind and "when it plays" are chosen once, at creation;
   they don't need big button rows on every screen. A line in the header with "change…" is enough.
4. **Two graphs with different x axes, both called intensity.** The response editor (x = intensity 0-2:
   what the layer does at each level) and the test run (x = time: a shape to play) look alike. Name them
   apart: **Response** and **Test run**, and never draw them in the same style.
5. **Hearing was scattered.** Loop at probe, render at probe, hear it, quick, accurate, A/B: six buttons in
   three places. Fix: one always-visible **transport bar** that states what you are hearing (this layer alone /
   in the mix), along what (test-run shape / a real moment / held at a point), which version (saved / draft),
   and the seed, with play and A/B.
6. **Checks floated in a side panel**, detached from the fields they are about. They belong at the field.
7. **The director screen answered the wrong question.** "Highs per hour" doesn't help anyone set up a
   layer. The useful questions are "why is this layer playing now, or not?" and "what rules govern it?"
   (tags, limits, exclusions, later affinities, cut behaviour). Parked until rules are richer; it should
   become an explainer, not a dashboard.
8. **No flows were designed**, only one screen: no way shown to create a layer, split one, or fix a phone mark.

## Flows, from real layers

- **F1 New layer from files** (e.g. the Bench UI sounds, or splitting `computer` into voices). Start in the
  Library: filter, listen, select files → "New layer from these" → kind suggested from the files (long loops →
  bed, short one-shots → scatter, numbered parts of one piece → stems), with a sentence on each → sets proposed
  from the file names (e.g. `cfs_hunter_*`, `vox_hunter_regen_*`, `hunter_quad_roar_*` → vox / regen / roar),
  editable → one default response point → test run (sweep) → tune in the editor.
- **F2 Fix something heard on the phone.** Marks list → open a mark → the moment on the timeline with what
  was playing → pick the layer → its editor opens with the probe at the intensity it had then, and the
  transport set to "this moment, in the mix" → edit → A/B at the same moment → save → push a pack.
- **F3 Shape how a layer responds** (e.g. necro_hunter: regen from 0.8, roar from 1.4, spacing tighter at the
  top). Response editor: a lane per value (volume, spacing per set, which sets are on); add and drag points;
  test run with a sweep or steps; listen; adjust.
- **F4 Split a layer into variants** (the necro split): select files in a layer → "move to a new layer" →
  the new layer copies the tags and settings → the director treats them as alternatives (shared tag).
- **F5 Sequences with pairs** (breath): sets shown as in/out pairs per tier; reorder tiers by dragging;
  add a tier; the response editor shows which tier plays where.
- **F6 Music** (stems): waits on the stems decision (PLAN.md, review round 3).
- **F7 Relationships**: from a layer, "plays with / never with / limited by" (its tags' rules), editable
  there, with the Tags screen as the full matrix.

## Layout direction (replaces the three-column mock)

- Two panes plus an inspector: a collapsible layer list on the left; the **work area** in the middle (the
  layer's sets and its response editor, which deserve the space); a right **inspector** for whatever is
  selected; the **transport bar** along the bottom, on every screen.
- Progressive disclosure: the inspector shows the few settings that matter for the selection; "more" and
  "expert" fold away; settings that don't apply to the kind are hidden, not disabled.

## UI framework

Needs: dense dark UI; sliders with two thumbs, segmented buttons, number inputs with units, tag and combo
inputs, popovers, drawers, resizable panes, trees and tables; forms generated from our JSON schemas; state
for drafts and undo; and two custom canvases (the response editor and the timeline) in any case.

| Option | Gives us | Lacks |
| --- | --- | --- |
| daisyUI 5 (Tailwind) | Good-looking classes and themes, no JS | Styling only: no behaviour (no combobox, two-thumb slider, tree, resizable panes, positioned popovers), no state; we'd still build widgets by hand |
| Web Awesome 3 (was Shoelace) | Web components that work in plain JS, no build; slider with range mode, tabs, dialog, drawer, split panel, tree, tooltip | No state or schema forms; we'd pair it with Lit or Preact for reactivity |
| React + Mantine (Vite build) | The most complete widget set (range slider, segmented control, number input, tags/combobox, popover, drawer, accordion, tree, notifications, command palette), compact sizes, dark theme; official `@rjsf/mantine` turns our JSON schemas into forms | A build step, and a rewrite of the Studio client (about 900 lines today, so small) |

Recommendation: **React + Mantine**, with react-jsonschema-form's Mantine theme for the inspector forms
(our schema annotations become its uiSchema: grouping, labels, help, show-when). It removes the most
hand-built UI. If a build step is unwanted, Web Awesome + Lit is the fallback. Not daisyUI: it styles
elements but would leave us building the behaviour.

---

# Studio design review, round 3: fresh-eyes review (2026-12-03)

An independent reviewer (no knowledge of the design notes above; read the code, schemas, real layers and
the mock-ups) walked six real tasks through the round-2 mock-ups.

**Verdict:** right direction (sets first, keyframe response editor, value sources in the inspector, transport
with seed, marks on a timeline), but drawn around one kind of layer (necro_hunter, a "together" scatter).
26 of 56 real layers are presets (19 bed, 6 stems, 1 heartbeat) plus a trigger layer (stinger), and none of
these are designed; 3 of the 6 tasks stall at step one. As drawn, the owner could tune necro_hunter alone.

## Blocking

1. **The keyframe model doesn't match the engine.** A point without `volume` plays at 1×; without `on` it
   turns every set on; without spacing it falls back to the set/layer value; spacing blends as a rate; and
   moving a point moves every value on it. Fix: one track per property (volume; each set's on-range as a
   bar with draggable edges; each set's spacing), compiled into complete points on save; curves drawn with
   the engine's own `utils/intensity.js` so what's drawn is what plays; an exact-number table underneath.
2. **The listening it promises doesn't exist yet.** Audition and render use only the saved project;
   linking files writes to disk at once (no draft); there is no quick renderer, and two renderers would
   sound different. Fix: drafts sent with each render; one renderer, streamed chunk by chunk from the
   playhead, re-rendering from the next chunk after an edit ("applied at 0:45"); Saved/Draft keeps position
   and seed (render both, swap); every edit goes through one draft.
3. **No editors for preset and trigger layers.** Stems: levels come from `STEM_BUILD` in `compile.js`,
   invisible and shared by all stems layers; beds use `tiers`; heartbeat uses `bpm`; stinger's x axis is the
   cut's peak and nothing plays below `cut.minPeak`. Fix: one frame with a response view per kind (stems:
   a lane per stem plus the `buildIn` ramp; bed: tier crossfades; heartbeat: BPM; trigger: set ranges with
   the impossible region greyed), and preset defaults shown as a source you can override.

## Major

- **No home for director and tag settings** (cuts, highs, fades, lanes, tag limits and exclusions, later
  affinities). The owner rejected a metrics dashboard, not a settings page: a Rules page, plus a "plays with"
  panel on each layer (e.g. annc: speech limit 1 shared with guide_annc and computer; music excludes speech).
- **No answer to "why doesn't it play?"** The director drops a layer silently (chance below 1, rounding above
  1, tag limits counting busy and always-on layers, exclusions, 3 lanes for ~50 layers), and a layer can be on
  but silent (a set matching 0 files, all sets off at its usual intensity, spacing longer than the activation,
  spacing 0 in start mode). Fix: a per-layer "next 24 h" panel with reasons, and "find the next time it
  plays" (the current Studio has it; the mock-up dropped it). Needs the director to record why it skipped.
- **The mark round trip isn't trustworthy.** Changing tags, adding a layer or a pick weight re-plans every
  lane, so the 12:13:33 moment in Draft has different layers. Fix: warn, and offer "keep this moment's
  line-up" (replay the old activations with the new layer settings; the engine accepts an injected director).
  Also draw sound events and fades on the lanes, link back to the mark, and store marks in the project.
- **Breath tier card misleads.** Tier order only sets the round-robin where tiers overlap; intensity comes
  from the points. Fix: tiers as draggable range bars; spacing and volume per phase; a "+ tier" flow (name,
  in files, out files or reuse another tier's, range); a loudness strip to sort breaths by.
- **"Spacing measured from" hides a mode switch.** "Sound end" with several sets quietly makes them take
  turns. Fix: play order as its own visible choice (together / in turn / phases / files in turn / later chain).
- **Save, undo and compare are vague.** One global change list with undo, a diff on save, conflicts when a
  file changes outside the Studio, and error states (bad patterns, 0-file sets, failed checks, failed renders).
- **New-layer flow:** missing kinds (always-on, triggered, heartbeat); a new scatter layer with no spacing is
  silent, so write a default; one folder per layer; "add these files to an existing set" from the Library.
- **Growth:** "Add behaviour" mixes modes (chain) and modifiers (burst). Lanes should come from the schema
  (jitter, pan, pitch, later distance); modes go in the play-order control; unbuilt features shown as such.

## Minor

dB everywhere (linear in a tooltip), ideally estimated LUFS per intensity; "from here to the next point";
set volume multiplies but per-point set volume replaces: name them differently; multi-tag layers in the list;
one spacing row per set; the "most of its time" band must come from a real 24-48 h run (for stinger: the spread
of cut peaks); hide dead settings (`minLayers`); explain pick-weight rounding.

## Framework

React + Mantine fits the forms, drawers, command palette, notifications and dark theme. Gaps: no data grid
(TanStack Table / mantine-react-table), no dB/log slider scale (map it), and a generic JSON-schema form
library is less useful than mapping our `x-ui` hints by hand. Custom regardless: the response editor
(SVG + d3-scale), the timeline (canvas), a waveform/loudness strip (wavesurfer.js), the chain graph
(xyflow), the audio transport (Web Audio streaming, instant A/B), and the draft store with undo
(zustand + immer patches, TanStack Query). This replaces STUDIO.md's "Preact + htm, no build step": a Vite
build, decided on purpose.

## Reviewer's alternative structure

Three places plus two drawers: **Layer** (response tracks per kind, "plays with", "why / when it plays"),
**Listen** (one timeline for a real moment, a mark or manual mode: events, fades, cuts, solo/mute, "keep this
line-up", Draft vs Saved vs As-heard at the same spot), **Rules** (director, tags, exclusions, affinities with
a global-curve preview). Drawers: **Library** and **Changes**. Marks are an inbox that opens Listen; one
transport across all three.

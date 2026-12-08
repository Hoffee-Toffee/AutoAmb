# Design-gap audit: what a sound designer can and can't say (2026-12-07)

> **Status (2026-12-07, later):**
>
> - **#5 done.** Sets and response points take `pitch` and `position`, and sets take `jitter`. Pitch ranges blend
>   between points, and position switches at a point. Sets in a `together` layer also take their own `spacingFrom`
>   and `crossfade`, so a bed and one-shots can share a layer (see "Notes from the checking").
> - **#2 done as an option.** `startAt: "anywhere"` works on a layer or a set. Intents 9 and 10 are now Yes, and
>   16 is closer.
> - **#1 done** (except cue points). Each set has `fileSettings` by path: volume, weight, trims and fades. Intents
>   5, 6 and 7 are now Yes.
> - **12 done.** `position` takes a fixed spot (-1 to 1), `near-centre` and `alternate`, on a layer, set or key.
> - **15 done.** `distance` (0-1 or a range, per sound or per appearance) on a layer, set or key, rendered as the
>   review's graded wall.
> - **32 done** (more layers during highs): director `density`, extra lanes open during highs. Not on yet.
> - **#4 done:** layer `pickRange` (global intensity range a lane takes it in).
> - **User decisions** are in `C:\Users\Admin\Human Review.md`:
>   - Scenes and cross-layer triggers (#8, #9) are later or out of scope.
>   - Day/night keyframes (37) are later.
>   - Fixed pan modes (12) and distance over time (15) are wanted.
>   - A density curve (32) is wanted.
>   - Per-file settings (#1) also take a pick weight (intent 5). They're stored per set entry, which is safer, though
>     a file moved between sets loses them.

A paper audit, not a UI run. I read the layer schema (`src/project/schema/layer.schema.json`), `src/project/compile.js`,
the director (`src/director/stateless.js`, `globalIntensity.js`), the soundscape and scheduler
(`src/engine/soundscape.js`, `src/scheduler/scheduler.js`, `src/utils/intensity.js`, `src/utils/audio.js`), the
renderer (`src/processor/chunkProcessor.js`), the stream (`src/stream/streamer.js`, `visuals.js`), the specs
(STUDIO-SPEC, LIBRARY-SPEC, TAGS-SPEC, PLAN, Notes) and these layers: `annc`, `breath`, `stinger`, `mus_hunter`,
`necro_slasher`, `typing`, `bg`, `alarm`. Then I tested 44 design intents against them.

Verdicts: **Yes** = expressible now, **Partly** = possible with a workaround or only part of it, **No** = not possible.
Overall: 10 Yes, 17 Partly, 17 No.

## Summary: top 10 gaps

Ranked by how often a designer would hit the gap, then by how cheap it is to close.

| # | Gap | Hits | Size | Needs a decision? |
|---|---|---|---|---|
| 1 | **No per-file settings.** You can't trim a file's head or tail, set its own gain or fade, start it at an offset or quiet point, or make it rarer. | Very often | Medium | Yes: the file-entry format (LIBRARY-SPEC already proposes `{ path, id }` objects) |
| 2 | **Long files are cut and always start at 0.** Always-on layers re-plan every 5 min (`constantEpoch`), and each epoch starts its file from the beginning, so the second half of anything longer than about 5 min is never heard. Director layers stop at 3–12 min. | Often (beds, field recordings, music) | Medium | Yes: how a long file keeps its place statelessly |
| 3 | **No ducking.** One layer can't turn others down (PA over speech, stinger over everything, music under a voice). The only option is to stop them from overlapping at all (tag `limit` / `excludes`). | Often | Medium | Small one: which layers duck, by how much, and how fast |
| 4 | **The director ignores intensity when it picks.** A layer that should only appear during highs still takes a lane at calm and sits there silent with every set off. | Often | Small–medium | No |
| 5 | **The engine already supports per-set and per-point pitch and position, but the schema doesn't expose them.** `valueAt` reads `<set>_pitchSpeedRange`, `<set>_directionality` and the same keys at intensity points. | Sometimes | Small | No |
| 6 | **Tag affinities aren't built** ("Hunter theme with Hunter sounds"). The spec is ready (TAGS-SPEC.md). | Often | Medium | Yes: TAGS-SPEC questions A–D |
| 7 | **Panning is random only.** There's no fixed pan, no alternating L/R, no movement over a sound, and distance isn't used: `dist` is drawn but never rendered. | Sometimes | Medium | Partly (E11 distance review renders exist) |
| 8 | **No events beyond the cut.** You can't trigger on a high starting or peaking, script a scene ("lights fail → alarm → silence" every ~20 min), or have one layer answer another. | Sometimes, but these are big moments | Medium–large | Yes: the event and scene model |
| 9 | **No memory across activations.** `files-in-turn` restarts from file 1 at every activation or epoch, and shuffle bags reset too, so a playlist that runs in order all day can't be made. | Sometimes (radio, music, announcements) | Medium | Yes: playlists keyed to absolute time |
| 10 | **Density and length don't vary by layer or intensity.** `maxLayers` is fixed (`minLayers` is read nowhere), and activation length is one range for every layer (E15), so music can't run for a whole piece while drips come and go. | Often | Medium | Small one: the curve shape |

Next after these: schedules, time of day and external input (theme H), cross-layer one-shot spacing (C2),
per-layer filters/EQ/reverb (theme I), visuals that react (J1), more than one soundscape per stream (J2).

## All intents

| # | Intent | Verdict | How / what's missing |
|---|---|---|---|
| **Single layer** | | | |
| 1 | Keyboard typing: runs of keypresses, then a pause | Yes | `burst: { count, gap }` at layer or set level, with `spacing` between runs (`typing.json`). |
| 2 | Breath where every inhale gets its exhale, getting heavier with intensity | Yes | `play: "in-turn"` + `phases: ["in","out"]`, `<tier>_in/_out` sets switched by `on` at points, `rhythm: true` (`breath.json`). |
| 3 | Heartbeat whose BPM follows intensity | Yes | `preset: "heartbeat"` with `bpm` per point and `systole`. |
| 4 | Footsteps whose pace rises with tension | Yes | `spacing` (and per-set `spacing`) at intensity points; `jitter` for looseness. |
| 5 | One rare variant file that plays about 1 in 20 times | Partly | No per-file weight (files are plain strings, `definitions.libraryPath`). Workarounds: put the rare file in its own layer with a low `pickWeight`, or in a `together` set with a long `spacing`. Neither gives "1 in 20 picks". |
| 6 | Turn one file down 4 dB | Partly | `normalize` evens loudness automatically, but there's no manual per-file gain. The workaround is a one-file set with its own set `volume`, which clutters the layer. |
| 7 | Fade or trim one file with a sharp tail (breath `hlmt01_05`, PLAN 2026-12-05) | No | `fadeIn` / `fadeOut` exist only per layer or per set. There's no head/tail trim at all. PLAN lists per-file settings as "later". |
| 8 | A loop file with a built-in fade-in/out that should be trimmed so it loops cleanly (Ch03 stems, PLAN 2026-12-03) | Partly | `crossfade` with `spacingFrom: "end"` overlaps back-to-back sounds and can hide a short dip (`crossfadeFor` in the scheduler). The faded part can't be cut off, so a 2 s dip stays audible. |
| 9 | Start a long recording at a random point, or at a marked quiet point | No | Events always start at 0. The renderer's `offset` (`atrim start_sample`) is only used to resume a sound across chunks. Nothing in the schema sets one. |
| 10 | A 9-minute field recording as an always-on bed, heard in full | No | Always-on layers are planned in `constantEpoch` (300 s) chains. Each epoch picks a file and plays it from 0, then cuts it at the epoch end plus `epochCrossfade` (`cutAtEpochEnd`). Four `amb` files are longer than 300 s (up to 546 s), so their second half is never heard. `render.constantEpoch` can only be raised for the whole project. |
| 11 | A creature that stays in one spot each time it appears | Yes | `position: "per-appearance"`. |
| 12 | A radio fixed hard left | No | Positions are random only (`generatePosition`: a gaussian around ±0.5). There's no fixed pan value. |
| 13 | Footsteps alternating L/R | Partly | The library has pre-panned `_l` / `_r` files (e.g. `alen_fol_arm_swing_01_l_*`). Two in-turn sets with `position: "centre"` alternate them as recorded. The engine can't alternate the pan of a mono file. |
| 14 | A shuttle passing overhead, left to right | No | Pan is fixed per sound. There's no movement over a sound's length (the "vectors" in Notes.md were never built). |
| 15 | A creature heard muffled behind a wall, then close | No | `dist` is drawn per sound and passed to the renderer, but never applied. Distance and occlusion are E11 (review renders exist in `out/review/distance/`). |
| 16 | An engine hum that pitches up as intensity rises | Partly | Pitch is a random range per sound (`pitch`). The engine already reads `pitchSpeedRange` per set and per intensity point (`getInterpolatedLayerData` → `valueAt`), but the schema and compile only expose the layer-level `pitch`. It's also a random range, not a set pitch. |
| 17 | The upgrade bench: start → work (repeats) → end | Partly | `phases` gives a fixed in-turn order (start → work → end), but the middle can't repeat a random number of times and there's no branching. This is chains (E9), not built. |
| 18 | A radio that plays a playlist in order, no repeats, all day | No | `play: "files-in-turn"` plays list order, but every activation (and every 5-min epoch for always-on layers) is a new chain that starts at file 1 (`setIndex: 0` in `createChain`). Shuffle bags (`fileOrder: "shuffle"`) also reset per chain, so "no repeats" only holds within one activation. |
| 19 | A rare event layer that plays at most once an hour | Partly | A low `pickWeight` (e.g. 0.1) lowers its share, and a `spacing` longer than an activation gives about one sound per activation. There's no hard cooldown, so two can still land close together. |
| **Across layers** | | | |
| 20 | Four creature variants that share one "creature" turn | Yes | `pickWeight` fractions (0.2 each) plus a shared tag with `limit: 1` (`necro_*`, `tags.json`). |
| 21 | Music never under speech | Yes | `tags.json`: `music.excludes: ["vocal","speech"]`. |
| 22 | The Hunter theme much more likely while Hunter necro sounds play | Partly | Today the only option is to merge them into one layer. Affinities (`with: { tag: factor }`) are specced in TAGS-SPEC.md but not built (E8). |
| 23 | Call and response: a distant creature sometimes answers another | Partly | Inside one layer, two in-turn sets or `phases` always answer. Across layers there's no "follows" relation, and no chance that the answer is skipped. |
| 24 | A PA announcement ducks other speech and music | Partly | `speech` `limit: 1` (and the exclusions) stop overlap entirely. Nothing lowers other layers while one plays: there's no ducking or sidechain. |
| 25 | Everything ducks under a stinger | Partly | At a cut, `onCut: "stop"` silences music and `ease` / `instant` drop the others with the global level. That only works for cuts and isn't a general duck. The planned pre-fade before a stinger (E12) isn't built. |
| 26 | Never two loud one-shots within 3 s, across all layers | No | Each layer's chain is scheduled on its own. `transitionSpacing` only spaces activation starts and ends, not sounds. |
| 27 | Announcements from one area per appearance | Yes | `hold: "set"` (`annc.json`), with `wholeFiles: true` so a file is never cut off. |
| **Director and intensity** | | | |
| 28 | Rain that thickens with intensity, thunder only at peaks | Partly | Rain: `preset: "bed"` with thin → heavy `tiers`. Thunder can be a set in the same layer, `on` from 1.5, but `hold`, `crossfade`, `position` and `spacingFrom` are layer-wide, so it inherits bed settings. As its own layer it is picked at any intensity and sits silent below 1.5. There's no "at a peak" trigger: `trigger` only has `cut`. |
| 29 | A creature that approaches far → near, then attacks | Partly | Sets growl → snarl → roar → attack switched by `on` at points (`necro_slasher.json`), with volume rising. This follows the global level, not the activation's own arc, so it can retreat mid-approach or never reach the attack. No distance (see 15). |
| 30 | Music where stem 3 only enters after 2 min at high intensity | Partly | `stemLevels` sets stem levels by intensity, and `buildIn` caps intensity by time since start. There's no dwell condition ("held above X for N s"), and no per-stem build-in. |
| 31 | Alarms only appear while tense | Partly | Turn every set off below 1.2 with `on`. The director still picks the layer at calm, so it takes a lane while silent (the Why tab reports these as on-but-silent spans). Picking ignores intensity: `DIRECTOR_FIELDS` has no intensity gate. |
| 32 | More layers during highs, sparse at calm | No | `maxLayers` is a fixed number of lanes. `minLayers` is read nowhere (STUDIO-SPEC §12). The "vibe" level (PLAN §1) isn't built. |
| 33 | Music runs for its whole piece (8 min) while drips come and go | Partly | `pickWeight: 2` makes repeats (which extend) more likely, up to `maxExtended` (720 s). Activation length can't be set per layer (E15). |
| 34 | A stinger as a high starts (a jump scare on the rise) | No | `trigger` only has `cut`. Highs (start, top, hold end) are known statelessly in `globalIntensity.js`, but no trigger reads them. |
| 35 | Every ~20 min a scripted scene: lights fail, alarm, then silence | No | Highs are random per slot (`every`, `chance`). A cut gives a drop, but there's no multi-layer sequence, no forced silence, and no fixed period. |
| 36 | Rest moments: strip to room tone for a minute now and then | Partly | Cuts stop music only (`onCut: "stop"`). There's no "rest" state that empties the lanes. |
| **Timing and schedule** | | | |
| 37 | Day and night ambiences crossfading by time of day | No | Time is absolute UTC seconds, but nothing reads the time of day. The global base is seeded noise (`base.knot`, `range`). |
| 38 | Intensity from a schedule, or live from chat or an API | No | `createSoundscape(..., { director })` accepts a replacement in code, and the Studio drives solo auditions from drawn shapes (`soloSetup` in `server.js`). Neither is reachable from a project or a stream. Manual mode is E7. |
| 39 | A weather state that lasts for hours, or a seasonal layer (only in October) | No | Activations last at most `maxExtended`, and always-on layers never stop. There's no calendar or long-period state. |
| **Mixing and loudness** | | | |
| 40 | Even out files and hit about −16 LUFS with a safety limiter | Yes | `normalize` (project/layer), `render.masterVolume`, `render.limiter`. |
| 41 | Radio voices through a band-pass, a creature in a reverberant hall | No | The renderer applies only volume envelopes, fades, pan and pitch (`chunkProcessor.js`). There are no filters or reverb per layer or set. |
| **Streaming and visuals** | | | |
| 42 | Visuals that react to intensity, or show the playing music piece | No | The picture is a pre-encoded 15 s loop sent with stream copy (`visuals.js`), so nothing reacts. Global intensity is cheap to compute for any time, so the data exists. |
| 43 | Two soundscapes on one stream (alternate Dead Space / another game, or layer two projects) | No | The streamer takes one soundscape from one project (`streamer.js`, `AUTOAMB_PROJECT`). |
| 44 | A restarted stream picks up exactly where it was | Yes | Stateless by design: (seed, time). |

## Themes and suggested approaches

Ideas only, not designs. All of them keep the engine stateless: everything must stay a function of (seed, time).

### A. Per-file settings (gaps 1; intents 5–9)
- **Hits:** very often. Every library has odd files: sharp tails, baked-in fades, one loud take, a quiet spot to
  start from.
- **Size:** medium.
- **Idea:** let a set's file entry be a string *or* an object: `{ path, id, gain, trim: [start, end], fadeIn, fadeOut,
  weight, starts: [s, …] }`.
  - LIBRARY-SPEC §2.3 already plans `{ path, id }`, so this is the same change.
  - Trim and start use the renderer's existing `atrim start_sample` path. The scheduler would treat a trimmed file's
    length as `end − start`.
  - `weight` feeds `weightedRandomFile` and the shuffle bag (a weighted bag).
  - `starts` lists cue points to start from, picked from the chain's seed.
- **Studio:** the waveform in the Library drawer (STUDIO-SPEC §10) is the natural editor, and it already plans to
  show head/tail silence.
- **Decision:** the object format, and whether trims live on the file (all layers) or on the file's entry in a set
  (per use). I'd suggest per entry, with an optional library-wide default later.

### B. Long files and memory across activations (gaps 2, 9; intents 10, 18, 19)
- **Hits:** often for beds, field recordings, music and radio.
- **Size:** medium.
- **Long files:** today's chains start every file at 0. A stateless option is to place long files on the absolute
  timeline:
  - "where this file would be now" = (t − anchor) mod length, with the anchor seeded per file;
  - each epoch or activation then *joins* the file in progress instead of restarting it.
  - Or a per-layer epoch length, so a bed's epoch matches its file.
- **Playlists:** "in order all day" can also come from absolute time.
  - Index = which slot of a seeded, day-long permutation the current time falls in. This works if slots are spaced
    by average file length, or if files are laid end to end from a daily anchor (cheap to compute, since lengths
    are known).
  - Shuffle bags could be seeded per hour instead of per chain, so "no repeats" spans activations.
- **Cooldown:** "at most once per N minutes" can be checked statelessly against the layer's previous activation,
  since the director can already list activations for any window.
- **Decision:** how a layer should behave when it returns, picking up where the timeline is or starting fresh. This
  is probably per layer.

### C. Cross-layer mixing (gap 3; intents 24–26)
- **Hits:** often. Ducking is basic game-mix vocabulary.
- **Size:** medium for ducking, larger for one-shot spacing.
- **C1 Ducking:** e.g. `duck: { by: ["speech", "stinger"], amount: -8 dB, attack, release }` on the layer being
  ducked, keyed by tags.
  - The ducking layer's events for a window are already known (`eventsInWindow` gathers every layer), so a duck
    envelope can be computed per chunk and multiplied in at render time.
  - Chains stay independent, so plans and the plan cache are unaffected.
- **C2 Global one-shot spacing** ("never two loud hits within 3 s"): harder, because it couples chains.
  - A render-time pass could drop or delay the lower-priority sound by a fixed rule (e.g. layer order or a
    `priority` field).
  - That stays deterministic if the pass looks back far enough.
  - **Decision:** whether to drop or delay the sound.

### D. Intensity-aware director (gaps 4, 10; intents 31–33, 36)
- **Hits:** often.
- **Size:** small to medium.
- **Picking range:** a layer field such as `pickRange: [1.2, 2]`. A lane only takes the layer when global intensity
  over the piece is inside the range (global is a pure function of time, so this is stateless). This also removes
  most on-but-silent spans.
- **Density curve:** `lanesAt: [{ at: 0, lanes: 2 }, { at: 1.5, lanes: 4 }]`. Lanes above the curve stay empty for
  that piece. A "rest" is the same curve dipping to 0 lanes now and then.
- **Per-layer activation length (E15):** `duration: [min, max]` on the layer, overriding the director's pieces.
- **Decision:** whether density follows intensity or has its own seeded curve (the "musicality / saturation" idea
  in PLAN.md).

### E. Events, triggers and scenes (gap 8; intents 17, 23, 28, 29, 34, 35)
- **Hits:** sometimes, but these are the moments a stream gets remembered for.
- **Size:** medium for triggers, large for scenes.
- **More triggers:** extend `trigger` with `high-start`, `peak`, `high-end`, and `after: <layer>` (with a chance and
  a delay range). Highs and cuts are already listed statelessly. An `after` trigger needs the other layer's events,
  which `eventsInWindow` has.
- **Scenes:** a project-level list, e.g.
  `{ every: 1200, jitter: 300, steps: [{ at: 0, layer: "lights_fail" }, { at: 4, layer: "alarm", for: 60 }, { at: 70, silence: 30 }] }`.
  - The director forces those activations and blocks lanes for silence.
  - It fits the stateless model, since scene times come from (seed, slot).
- **Chains (E9)** cover the in-layer version (the bench). Scenes cover the cross-layer version.
- **Decision:** the scene model and how it overrides lanes and tag rules.

### F. Space: position, motion, distance (gap 7; intents 12–15, 29)
- **Hits:** sometimes.
- **Size:** medium.
- **Position:** `position` could also take a number (fixed pan), `alternate`, or a sweep `[from, to]` over each sound.
  A sweep needs a pan envelope in the renderer: a `pan` expression in place of today's constant gains.
- **Distance:** apply `dist` with whichever treatment won the distance review (wall/low-pass, then air + reverb +
  volume). Let distance follow intensity per layer, so "approaches" is one setting.
- **Decision:** the distance treatment, which is still open in PLAN.md.

### G. Expose what the engine already does (gap 5; intent 16)
- **Hits:** sometimes.
- **Size:** small.
- **What to add:** per-set `pitch` and `position`, plus `pitch` (and possibly `position`) at intensity points. The
  scheduler already reads `<set>_pitchSpeedRange` / `<set>_directionality`, with point overrides, through `valueAt`.
- **Work:** compile.js mappings (`SET_FIELDS`, `POINT_FIELDS` / `POINT_SET_FIELDS`) and schema entries. Check that
  `getInterpolatedLayerData` gets the set name everywhere it's called.
- **Bonus:** this also lets a thunder set in a rain bed sit at its own position (intent 28).

### H. Clock, schedule and outside input (intents 37–39)
- **Hits:** less often for Dead Space; more for "cosy" streams (rain, cafés, cities).
- **Size:** medium to large.
- **Time of day and calendar:** a layer or set `when` (hours, weekdays, months, in the stream's time zone), or a
  global-intensity "day curve" added to the base. Both are pure functions of absolute time.
- **Schedules:** a project-level list of intensity keyframes in wall-clock time, overriding the global level.
- **External input (chat, API):** this breaks "pure function of time" unless every input is logged with its time and
  replayed from the log.
- **Decision:** whether replayability (marks, packs, the phone) must survive external input. If it must, inputs
  become part of the pack and mark data. E7 (manual director as a recorded timeline) is the same mechanism.

### I. Effects per layer or set (intent 41)
- **Hits:** sometimes (radio voices, big halls, underwater).
- **Size:** medium.
- **Idea:** a small fixed menu (low-pass, band-pass "radio", reverb amount) as ffmpeg filters in each event's chain.
  Reverb tails need the event's length extended.
- Partly overlaps with the distance treatment (F), so the two could share one design.

### J. Streaming and visuals (intents 42, 43)
- **J1 Reacting visuals:**
  - **Hits:** often for a 24/7 stream (viewers see a still picture).
  - **Size:** large, because video is stream-copied today.
  - **Options, cheapest first:**
    1. a few pre-encoded loops (calm / tense / high) switched at chunk boundaries by the global level;
    2. a live overlay encoded at low fps;
    3. a "now playing" text overlay for music.
- **J2 Several soundscapes per stream:**
  - **Hits:** rarely, until other games are added.
  - **Size:** large.
  - **Idea:** a stream-level playlist of projects by time, e.g. switching every few hours with a crossfade. Each
    project stays stateless, and the switch times are a function of time.

### K. Tag affinities (gap 6; intent 22)
- **Hits:** often (pairing themes with their creatures, keeping families together).
- **Size:** medium.
- **Status:** specced in TAGS-SPEC.md and waiting on its questions A–D. This audit found no reason to change the
  proposal.
- **Note:** set tags (TAGS-SPEC §2.2) would also help intent 28: a "thunder" set tagged `loud` could count toward a
  loud-hit rule (C2).

## Notes from the checking
- **Shuffle bags reset per chain.** "Every file once before repeats" holds within one activation or one 5-min epoch,
  not across them (`shuffleBagFile`, a bag per chain's state object). The `fileOrder` help text doesn't say so, and
  a designer would expect it to hold longer.
- **One layer can't mix a bed and one-shots.** `spacingFrom`, `hold`, `crossfade` and `position` are layer-wide, so
  a looped bed with sparse one-shots in the same layer inherits bed settings (intent 28). Per-set overrides for
  these would make mixed layers practical. Alternatively, intensity gating (D) would make the two-layer version
  clean.
- **Parallel edits.** While I was working, `status: "draft"` was renamed to `"unpublished"` in the schema and
  compile.js (uncommitted). The report is unaffected.

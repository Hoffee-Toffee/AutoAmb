# AutoAmb Studio: design spec (draft 3, 2026-12-04)

The written design that each round is audited against before any visual redesign. Draft 2 answered audit 1;
draft 3 makes the fixes from audit 2 (pass with minor fixes). Both audits are kept at the end. Older notes (settings audit, design rounds 2 and 3) are in STUDIO.md for history.

**Goal.** The owner sets up, experiments with and reviews soundscape config alone: every setting understandable
from its label and one line of help, changes heard within seconds, and still usable as new rules arrive
(tag affinities, chains, distance/occlusion, manual mode). Claude is for new engine features, not for tuning.

**Principles.**
1. **What you see is what plays.** Curves, ranges and plans are computed by the engine's own code. Anything
   estimated (e.g. loudness before a render) is labelled "estimate" and defined.
2. **Hear before you save.** Every edit is a draft; every listening tool plays the draft.
3. **One place per decision**, and every value shows where it comes from (engine default, preset, project
   default, layer, set, point) and what overrides it.
4. **Each kind of layer gets its own response editor**; sets, files, inspector and transport look the same everywhere.
5. **Not built yet is said plainly**: features the engine lacks appear (if at all) as "not built yet", never as controls.
6. **Settings come from the schema**: a new rule's *inspector fields* appear from its schema block (label, help,
   level, show-when, unit). Chart lanes and graph editors are custom code, added per feature.

## 1. Glossary

| Term | Meaning |
| --- | --- |
| Soundscape / project | One complete config and library (Dead Space) |
| Layer | One sound source the director turns on and off, with one intensity |
| Set | A named group of a layer's files (patterns plus include/exclude) |
| Kind | How a layer schedules its sounds (section 3); decides its response editor |
| When it plays | Picked by the director, always on, or on an event (a cut) |
| Play order | For one-shot and sequence layers: sets together, in turn, in pairs, files in turn |
| Pair | Breath-style sets `<name>_in` + `<name>_out` that always follow each other (engine: `phases`) |
| Bed tier | A bed's set that peaks at one intensity and crossfades into its neighbours (engine: `tiers`) |
| Stem / piece | Stems: parts of one music piece played together; a piece is one stem group by name |
| Intensity | 0 (calm) to 2 (peak). Global: the soundscape's; layer: what that layer does now |
| Point (key) | A value pinned at an intensity on one track; values blend between points |
| High / cut | A rise and fall of global intensity / a high that ends by dropping at once (stops music, fires a stinger) |
| Activation | One stretch of a layer being on (fade in, play, fade out) |
| Take | One render with a given seed; "new take" changes the seed |
| Draft / variant | Unsaved edits / a named snapshot of a layer's draft, for comparing |
| Mark | A time and a note logged on the phone, tied to the pack it was heard on |

## 2. Structure

Three places, two drawers, Marks & Packs, and one transport bar.

| Place | For |
| --- | --- |
| **Layer** | Building and tuning one layer: header, sets, response editor, inspector, "plays with", "why / when it plays" |
| **Listen** | Hearing and inspecting real moments: a timeline around a mark, a time, a cut, a join or a layer's next activation; manual mode |
| **Rules** | How the soundscape moves and how layers relate: director, tags, project defaults |

- **Library drawer** (from anywhere): section 10.
- **Changes drawer**: every unsaved edit across files, undo history, a diff per file, save with a note, discard,
  conflicts when a file changed outside the Studio.
- **Marks & Packs**: the phone marks inbox and pack building/pushing (section 11).
- **Transport bar**, always at the bottom: section 7.
- The current plain-JS Studio (`src/studio/public`) is **replaced**, not extended. The server API is kept and grown.

## 3. Kinds, and how real layers map

The Studio reads a layer's kind from its JSON and always writes the fields explicitly on save (it never relies on
an implicit mode). The 56 Dead Space layers:

| Kind | Made by (JSON) | Layers | Response editor |
| --- | --- | --- | --- |
| **One-shots** (scatter) | no `preset`, play together (default) | 25: drip, necro_* (6), whispers, eerie_* (2), vents, screams, typing, computer, baby, clang, groans, machine, moans, morgue, psych, zap, crazy, flies, and stinger (on a cut) | Volume; per set: on-range, spacing; jitter |
| **Sequence** | no `preset`, `play: "in-turn"` (today implicit: `spacingFrom: "end"` with several sets); optional `phases` | annc (with `holdSet`, which holds one set per activation, so its play order doesn't matter), breath (pairs) | Volume; per set (or per pair): on-range, "wait before", set level |
| **Playlist** | `play: "files-in-turn"` | guide_annc | Volume; spacing |
| **Bed** | `preset: "bed"` + `tiers` | 19 with the preset (rooms, drones, mus_drone, mus_leviathan, fire, ...), plus `room` and `bg` (one-set loops: no preset, `holdFile`) | Bed tiers as crossfade triangles: each tier has a peak (`at`) and a level (`volume`); its edges are its neighbours' peaks (the engine fades linearly between them; there is no separate width). In v1 a bed takes no extra intensity points (any point would replace the whole tier curve in `compileLayer`). `room` and `bg` keep their own fields when saved (they are not converted to the preset) and show as a bed with one tier |
| **Stems** | `preset: "stems"` + `stemFiles` | 6 music layers | One level row per stem (preset curve until overridden), ramp-in, piece list (section 8) |
| **Pulse** | `preset: "heartbeat"` | heartbeat | BPM, volume |

**When it plays** is a separate field: director (default), always (`always: true`: bg, breath, heartbeat; with
`rhythm` and epoch crossfade), or on a cut (`trigger: "cut"`: stinger, whose x axis is "size of the high", with
everything below `cut.minPeak` greyed and `minPeak` draggable).
**Play order** (one-shots and sequences only): together / in turn / in pairs / files in turn. Spacing "from sound
start or end" is its own setting and never changes play order (the Studio writes `play` explicitly; engine fix E4
makes the engine agree).
**Behaviours** (cards, added with "add behaviour"): burst, hold file, hold set, whole files, respond less to
intensity (`follow`/`restIntensity`), ramp-in. Modes are never in this menu.

## 4. Response editor: data model

- **Tracks.** Each value is its own track with its own keys over intensity 0–2: volume; per set (or pair, or stem):
  on-range, spacing, volume trim; jitter; BPM (pulse). Moving a key on one track never moves another.
- **Storage.** The JSON keeps today's `intensity` points: keys at the same `at` share a point, and a point only
  lists the values that have a key there (sparse). **Engine change E1** makes this exact: a missing value blends
  between the nearest points that define it (held flat beyond the last one), and a set's on/off carries forward
  until a point changes it. Checked: all 91 current points set `volume` and no layer mixes points with and without
  `on`, so E1 changes no current sound for volume and sets; spacing gaps are checked by a golden render test.
  E1 does change two sounds slightly, accepted: `necro_hunter`'s regen spacing between 0.8 and 1.4 (held 30 s
  becomes a 30→25 s blend) and breath's `asphyx_in` level while intensity falls during a gasp.
- **Baselines.** A track with no keys shows its baseline as a flat line, labelled with its source; where keys
  exist, the baseline applies beyond them only if no key defines that side (E1 holds the nearest key flat). Order
  of precedence (today's engine, kept): a set's value at a point → the point's value → the set's baseline
  (`sets.X.spacing`, `sets.X.volume`) → the layer's baseline (`spacing`, `volume`) → the engine default. Each
  value's source badge names the step that won. Breath's spacing, for example, lives in set baselines
  (`calm_in.spacing: 2`), so its "wait before" rows are flat lines until a key is added.
- **Set level.** A set's level at a point becomes a **trim that multiplies** the layer's volume curve (E16; today
  it replaces the point volume). One value changes: breath `asphyx_in` 0.25 at point volume 0.6 becomes a trim of
  0.417, same sound. The set's baseline volume already multiplies, so set level means one thing everywhere.
- **Sets on** is saved as the full list at every point that changes it (`on`). Set `weight` other than 0/1 has no
  lane (it only switches on/off in the engine) and is hidden.
- **Load/save round trip.** Load: each point's values become keys on their tracks. Save: keys are grouped by `at`
  into points. Nothing is added or pruned, so files stay as written.
- **Presets save their own fields**: bed tiers save as `tiers` (and beds take no extra points in v1); pulse BPM
  saves as `bpm` points; stem levels save as `stemLevels` (E6): a per-layer table of stem level per entry point,
  same shape as today's shared `STEM_BUILD` in `compile.js` (rows at intensity 0 / 0.6 / 1.2 / 1.8, one level
  per stem), defaulting to it.
- **Drawing**: curves use the engine's interpolation (`src/utils/intensity.js`, served to the browser), so spacing
  is drawn as the engine blends it (today as a rate; E2 offers seconds, behind a switch with review renders).
- **Available lanes** are those the point schema supports: volume, jitter, spacing, set on, set volume, set spacing,
  BPM. Pan and pitch per point are "not built yet" (the engine's pan is random per position, not per intensity).
- **Table**: an exact-number table under the chart, bound to the same draft.
- **Probe**: a cursor with a readout: this layer's estimated per-sound level (dB and LUFS, section 9), sets on,
  spacing, sounds per minute (bursts: runs per minute × average run length), and the **mix ladder** (section 9).
- **Time band**: where this layer's intensity actually sits over a real 24–48 h run (using `follow`/`restIntensity`
  and ramp-in); for the stinger, the spread of cut sizes.

## 5. Layer place

- **Header**: name; kind, when it plays and tags as one line with "change…" (kind changes are rare and explained;
  converting between kinds is "not built yet" beyond a fresh start); unsaved dot; undo/redo.
- **Sets strip**: cards (name, colour, file count and length, where it is on, override chips). Errors on the card:
  "matches 0 files", "never on". Actions: add files (Library drawer), move files to another set or layer (same
  folder only, said up front), split (by name pattern or by hand), merge, reorder (order matters for in turn and
  pairs: shown as "takes turns in this order"), delete (points naming it are fixed up, and the resulting gaps are
  checked, e.g. "cut sizes 1.5–1.7 play no stinger"), **add pair** (creates `<name>_in` and `<name>_out` together,
  or reuses another pair's out files, as `asphyx_out` does).
- **Overlaps**: where two pairs or sets are on at once in a sequence, the editor shows "alternate" in that range.
- **Inspector**: follows the selection (layer, set, pair, stem, track key). Core settings shown, "more" folded,
  "expert" behind one switch (incl. raw JSON). Each field: label, unit, one line of help, source badge, inline
  checks. Settings the engine ignores (e.g. `director.minLayers`) are hidden or marked "not used".
- **Plays with**: the layer's tags with their limits and the layers sharing them (always-on layers count, e.g.
  `bg` holds one of `room`'s 2), exclusions (music excludes speech), later affinities; editable in place.
- **Why / when it plays** (draft, next 24 h; E3): share of time (expected vs actual), times chosen, the next time
  it plays ("listen"), and each lost chance with its reason, in the director's own terms: not reached in the
  lane's running order; busy in another lane; a tag at its limit (and which layer held it); excluded by a tag;
  sat out by chance (`pickWeight` below 1). Also on-but-silent spans and why: a set matching 0 files; every set
  off at its intensity; spacing longer than the activation; a whole file wouldn't fit; stopped by a cut; too quiet
  (estimated level far below the mix). A layer that plays on a cut has its own reasons: no cut in the window; cuts
  below `minPeak`; the music wasn't clearly playing (`cut.audible`); no set on at that cut's size.
- **Set file lists** sort by name, length and loudness, play each file, and drag files between sets (stored as the
  set's `include` / `exclude` lists, which breath's sets already use).
- **`pickWeight`** is shown as "places per round" (whole numbers; 1.4 acts as 1) or "chance per round" (below 1),
  with the forecast share of time updating as you edit.

## 6. Listen

- A window (default 3 min) around a mark, a chosen time, the next cut, high or 5-min join, or a layer's next
  activation.
- Lanes per layer with each sound drawn (start, length, level envelope, fades); cuts and highs on the global row;
  marks as pins; **epoch joins** on always-on lanes (rhythm checks); **loop joins** on looping layers, with a
  warning when the file has a faded or silent head/tail (section 10).
- Solo/mute per lane; click a sound for its file, set and pick reason; click a lane name to open the layer.
- **As heard**: replays with the pack the mark was logged on, using that pack's own engine snapshot
  (`out/packs/<name>/engine`, as `scripts/replay.js` does). Its own render path (E18): older pack engines may not
  render short chunks, so As-heard renders the window in one go and plays it when ready.
- Each sound shows its pan position on its lane (e.g. "typing always from one side").
- **Re-planning**: these edits change the line-up, and the Studio says so before you listen ("this change
  re-plans the director: the moment will differ"): tags, `pickWeight`, when-it-plays, director settings, adding,
  renaming or deleting a layer; and, on layers that stop on a cut (`onCut: "stop"`), edits to `onCut`, ramp-in
  (`buildIn`), `follow`, `restIntensity` or fade speed (`transition`), because they decide which cuts fire
  stingers. Other layer settings never change the line-up.
- **Manual mode** (E7): hold or draw the global intensity and switch layers in and out (with their fades); the
  actions are recorded as a timeline that the renderer plays, so it can be re-rendered and A/B'd.

## 7. Transport and rendering

- **One renderer, the engine.** The Studio renders in **short chunks**: 2 s first, then 3 s (the phone's lead-in
  already renders 2 s + 4 s in about 3 s).
- **Latency targets**: solo tests, first audio within ~1 s and edits heard within ~3 s; the mix, first audio within
  ~2 s and edits within ~5 s. These are targets, not measurements: a sound already playing is decoded from its
  file's start and trimmed (`chunkProcessor.js`, `atrim`), so a short chunk deep inside music stems and looping
  beds costs far more than its length suggests. **Measurement task** (first step of stage 2): time 3 s mix chunks
  at mid-file positions inside stems and beds. If too slow, the fallback (E17) is a cache of decoded audio read by
  sample position, so a chunk only decodes what it plays.
- Files newly added to a set are measured (length, loudness) before they can play; the set shows "measuring…".
- **Switching versions** (an edit, or A/B): the next chunk renders from the other version and joins with a 50 ms
  crossfade. Sounds that span the switch are rendered as the new version plans them: unchanged sounds continue
  seamlessly; a sound the new version doesn't play stops with the crossfade.
- **Hearing … along …**: this layer alone along a test shape (sweep; steps with holds; rise; fall; a high; hold at
  the probe; **build-up**: stems or sets added one at a time); in the mix at a real moment; manual.
- **Compare**: Saved, Draft and up to four named **variants**, at the same position and seed; **at a held step**
  plays each version for N seconds back to back at one intensity; **loudness-matched** option (equal measured
  loudness) so level differences don't decide balance.
- **Measured loudness** of what is playing: integrated and short-term LUFS, from the rendered audio.
- **Seed**: shown; "new take" changes it; in the mix a new take also changes the line-up and global curve (said).

## 8. Stems (open design question)

How stems should combine is undecided (PLAN.md, review round 3), so the Studio supports comparing, not one answer:
- Stem level rows per stem (`stemLevels`, E6), the ramp-in, and a **piece list** (pieces by name, with stem count,
  loudness per stem, play a piece, solo a stem).
- Build-up test shape, held-step A/B across variants, loudness-matched.
- Per-piece overrides and the combine models are **planned, not built**: (a) loudness target per intensity,
  (b) entry gain when a stem enters, (c) earlier stems dip under the newest, (d) per-piece trims. Per piece vs per
  family is part of that decision.

## 9. Levels and loudness

- **Estimated per-sound level** (an estimate, labelled): a file's measured loudness, after loudness evening and
  the layer's volume at that intensity. Files under 0.4 s can't be measured on their own (EBU R128): for those
  layers (typing, heartbeat) the level comes from a short solo render's measured loudness instead.
- **Mix ladder** at the probe: the estimated level of every layer kind likely at that intensity, so "music too
  subdued" is judged against the rest.
- **Loudness evening** (`normalize`): one three-way control at project and layer level: "even out per layer"
  (median, stems per piece) / "fixed LUFS [value]" / "as recorded".
- **Measured** loudness of renders in the transport (section 7).

## 10. Library drawer

- Folders, search by name, filters (unused only, hide copies, length range, loudness range), "used by".
- **Listen through**: play the next file on a key, preview from any point (scrub or skip ahead: a melody can sit
  mid-file), flag to a shortlist, then add the
  shortlist to a set or make a new layer from it (finding a sound by ear, e.g. the Twinkle Twinkle melody).
- **Waveform** with measured head/tail silence or fade; on files in looping layers (stems, beds, `holdFile`), a
  warning: "loops with a 2 s dip at the join". Fixing the file is outside the Studio (per-file trims: not built).
- **Copies**: groups from `npm run duplicates`, with a "re-scan" action; copies are left out, never deleted.

## 11. Marks & Packs

- **Marks inbox**: pulled from the phone or imported; each mark stores state (open / fixed in draft / fixed in
  pack X / file problem / won't fix), a note, and the pack it was heard on. Stored in the project (E5).
- Opening a mark opens Listen at the moment with As-heard ready.
- **Packs**: build a pack (named) from the saved project and push it to the phone; a mark fixed in draft records
  the pack its fix shipped in.

## 12. Rules

- **Director**: resting level, highs (how often, how high, rise/fall speeds, `slowChance`), cuts (chance,
  `minPeak`, how audible the music must be, ease), layer fade speeds, lanes and activation lengths. Fields only the
  older activation director reads (`peakIntensity`, `fadeOutDuration`, `slotCrossfade`) and `minLayers` (read
  nowhere) are marked "not used" while `mode` is `"v2"`.
  A preview of the global curve for the next hours with a few numbers: highs per hour, share of time above 1.5,
  cuts and stingers per hour. "Listen to the next cut / high".
- **Tags**: cards with limit, exclusions, member layers and their share of time, colour; later affinities.
  Every limit or exclusion edit shows the forecast share of time per member.
- **Project defaults**: master volume, loudness evening, file order, seed, limiter, and the always-on join length
  (`render.constantEpoch`, 5 min).

## 13. Drafts, saving and checks

- Every edit (file links, sets, tags, rules included) goes into one draft; nothing is written until Save.
- Undo/redo across the draft; Changes drawer with a diff per file and a save note. (The project isn't in git: a
  copy of each saved file is kept so an earlier version can be restored.)
- Checks run on every change, shown at the field and in Changes: schema errors; a point naming an unknown set; a set
  matching 0 files; a set never on; a scatter set with no spacing in start mode (never plays); intensity ranges with
  nothing on (e.g. cut sizes with no stinger); presets overridden by their own fields; `pickWeight` rounding; a
  setting the engine ignores.
- A file changed outside the Studio while drafted: "reload / keep mine".

## 14. Flows

- **New layer from files**: Library → select (or shortlist) → "new layer from these" → name, folder (fixed by the
  files), kind (suggested from lengths and names; all kinds listed), sets proposed from file names, tags (with
  limits and members), defaults written (spacing included, so it plays) → Layer place with a test run ready.
- **Fix a mark**: Marks → Listen at the moment → As-heard → open the layer (probe at its intensity then) → edit →
  back to the mark → compare Draft vs As-heard at the same moment → mark fixed in draft → save → build and push a
  pack → the mark records the pack.
- **Split into variants** (the necro split): select sets or files → "move to a new layer" → copies tags and
  settings, **keeps the family's share** (splits `pickWeight`) and shows the shared tag's limit (how many can play
  together).
- **Tune a response**: select a track → drag keys and edges → test run (steps) → compare → save.
- **Add a breath pair**: add pair → files for in, files for out or reuse → its on-range → wait-before and trims.
- **Compare stem options**: make variants → held-step compare, loudness-matched → keep one.

## 15. Growing (later; each "not built yet" until its engine work lands)

- **Tag affinities** (E8): per tag pair "more / less likely together", including a tag paired with itself. Today
  `mus_hunter` is tagged `music` and `necro_hunter` `necro`, so the Hunter pairing adds a shared tag (e.g. `hunter`
  on both, no limit) with a self-affinity "more likely together". Homes: Rules → Tags, Plays with.
- **Chains** (E9): a play order with a graph (nodes = sets, edges = weight and gap). Semantics to settle before the
  graph is drawn: a chain starts at the activation's start, a looping node repeats until the activation's fade-out
  begins, and an end node is forced then. Until then, pairs can stand in for a simple chain without repeats
  (start → work → end as a three-phase sequence).
- **Near/far groups** (E10): a set group held per activation (a topic) with near/far versions crossfading by
  intensity (annc's `audio_pa_01_01` / `01_01b`).
- **Distance/occlusion** (E11): a lane and a behaviour card (from the distance review renders).
- **Longer music activations** (E15): a per-layer activation length range, in the inspector's "when the director
  plays it" group.
- **How many layers play** (the "vibe" level from PLAN.md: intensity, musicality, saturation): a future Rules item.

## 16. Engine prerequisites

| # | Change | Needed for |
| --- | --- | --- |
| E1 | Sparse points: missing values blend between neighbours; set on/off carries forward | v1 (response editor) |
| E2 | Spacing blended in seconds, behind a switch | later (with review renders) |
| E3 | The director records why a layer lost its turn, and on-but-silent spans | v1 stage 5 |
| E4 | Play order never implied by `spacingFrom`; in-turn with start spacing honours on/pairs/burst | v1 |
| E5 | Marks stored in the project with state and pack | v1 stage 4 |
| E6 | Stem levels per layer (`stemLevels`), default the preset curve | v1 |
| E7 | Manual director: a recorded timeline of user actions | later |
| E8 | Affinity picking in the director | later |
| E9 | Chains | later |
| E10 | Set groups with near/far crossfade | later |
| E11 | Distance/occlusion rendering | later |
| E12 | Music fades out before a stinger (0.25 s) instead of after the cut (dropping the small stingers is a config change, not engine work) | now (PLAN.md), independent of the Studio |
| E13 | Renders accept a draft (layers, tags, rules) and stream short chunks from a position; a render can pin one piece or set (play a piece, solo a stem) | v1 |
| E14 | Schema annotations: label, help, level, show-when, unit for every field | v1 |
| E15 | Per-layer activation length | later |
| E16 | A set's level at a point multiplies the layer volume (a trim) instead of replacing it; migrate breath `asphyx_in` | v1 |
| E17 | Decoded-audio cache read by sample position, if the stage 2 measurement shows short mix chunks are too slow | v1 if needed |
| E18 | As-heard renders through an older pack's engine (whole window, not streamed) | v1 stage 4 |

## 17. First usable version, in order

1. **Layer place**: sets, response editor per kind, inspector, checks (E1, E4, E6, E14, E16).
2. **Transport**: first measure short mix chunks (section 7); then test runs on drafts, compare and variants,
   measured loudness (E13, E17 if needed).
3. **Changes drawer and Library** (listen through, waveform, copies).
4. **Listen, Marks & Packs** with As-heard (E5, E18).
5. **Rules and "why / when it plays"** (E3), share-of-time forecasts.
6. Later: manual mode, chains, affinities, near/far, distance (E7–E11).

## 18. Technology

React + Mantine, built with Vite (replacing the no-build plain-JS client, decided on purpose). TanStack Table for
file lists, TanStack Query for server state, zustand + immer patches for the draft and undo. Custom: the response
editor (SVG + d3-scale), the timeline (canvas), the waveform strip (wavesurfer.js), the transport (Web Audio playing
streamed chunks), later the chain graph (xyflow). Inspector fields are generated from the schema annotations (E14)
by our own mapping (no generic JSON-schema form library). The engine's browser-safe modules (compile, intensity,
director) are served to the client.

---

## Audit 1 (2026-12-03): rework the spec first

A fresh auditor checked draft 1 against 27 cases (24 given, 3 found in PLAN.md and project.json).
The structure holds and most cases have a home, but the Layer editor isn't defined well enough to draw.

**Blocking:**
1. A kind table mapping real JSON (`preset`, `play`, `trigger`, `always`, `phases`, `burst`) to kinds and
   editors (incl. `bg`, `annc`, `breath`, `stinger`). "When it plays" is the only axis for director / always /
   on-event, so "Triggered" goes. "Tier" gets one meaning.
2. The response editor's data model: how per-track keys survive save and reload; presets (`tiers`, `bpm`,
   `STEM_BUILD`) save their own fields, and only overrides become points.
3. Missing engine prerequisites:
   - schema labels, levels and show-when;
   - play order separate from `spacingFrom`;
   - a manual-mode director;
   - music fading before the stinger;
   - affinity picking;
   - near/far set groups.
4. Drop the pan lane (the engine has no per-intensity pan).
5. Fix the latency claims: short Studio chunks (2–5 s) or a lead-in, and what happens to sounds carried over
   when the draft switches.

**Major:**
- **First usable version:** define it, and its build order.
- **Stems comparison:** named variants with three-way or wider A/B at a held step, a stem solo / build-up test,
  a piece list, and the four stem models as planned items.
- **"Why it plays" reasons:** match the stateless director (not reached in the running order, busy in another
  lane, tag limit incl. constant layers, excluded, chance), plus "stopped by a cut" and "too quiet".
- **File problems:** head/tail silence on looping files (the loop-gap case).
- **Levels:** mix-relative level at the probe, and measured LUFS of renders.
- **Split flow:** keep the family's share (`pickWeight`) and state the shared tag's limit.

**Minor:**
- **Validation:** cut sizes with no stinger.
- **Readouts:** runs per minute for bursts; `pickWeight` rounding above 1.
- **Settings to show or hide:** `minLayers` unused; `constantEpoch` belongs in project defaults.
- **Packs:** move them out of Rules; As-heard uses the pack's engine snapshot.
- **Loudness estimate:** label it as an estimate and define it.
- **Schema vs custom code:** say what the schema gives (inspector fields) and what stays custom (charts, graphs).
- **Glossary:** include it in the spec.

**Optional:**
- **Defer:** "keep this line-up" (only line-up edits re-plan the director), "change kind… converts", and drawn
  test shapes.
- **Library:** a "listen through" mode with a shortlist.
- **A/B:** loudness-matched comparison.
- **Forecasts:** share of time next to every `pickWeight`, tag-limit or exclusion edit.

## Audit 2 (2026-12-04): pass with minor spec fixes

Draft 2 answered almost all of audit 1, and every case had a home.

**Fixed in draft 3 before drawing:**
- Set level: now a trim (E16).
- Baselines and the order of precedence are defined.
- Bed tiers have no width, and beds take no extra points in v1.
- `room` and `bg` keep their own fields.
- The re-plan list includes edits to cut-stopping layers.
- Latency is given as targets plus a measurement task, with E17 as the fallback.

**Also fixed:**
- **Kinds and reasons:** stinger is in the kind table; trigger layers get their own "why" reasons.
- **Settings:** `constantEpoch` moved to project defaults; settings used only by the older director are marked
  "not used".
- **Engine table:** E15 (activation length), E18 (As-heard render path), and "pin a piece or set" in E13; the
  small stingers noted as config, not engine work.
- **Levels:** files too short to measure get their level from a solo render.
- **Sets and Library:** sortable file lists stored as include/exclude; Library scrubbing.
- **Listen and affinities:** pan shown on Listen lanes; the self-affinity explained for Hunter.

## Design audit 1 (2026-12-04): pass; fix during implementation

The seven-board design ("AutoAmb Studio redesign" canvas) was audited against draft 3 and the real data. Verdict:
implement from it. No redesign, no spec rework. Its content matches the files and the engine closely (necro_hunter
points and probe, `STEM_BUILD`, bed tiers, mus_hunter and mus_ch03 lengths and loudness, director numbers, tag
members). Data errors found in the mock-ups were corrected: breath heavy ends at 1.85, `space` drift has 4 loops,
the Changes example matches the saved file, and the marks count is consistent.

**Sketch at the start of stage 1** (stage 1 depends on them):
1. **Layer and set inspector** (core / more / expert): behaviour cards; play order and "spacing measured from";
   loudness evening (three-way); `pickWeight` editable, with a live share-of-time forecast.
2. **Set actions and file list**: delete, split, merge, move (same folder), reorder, include/exclude by
   dragging, error chips ("matches 0 files", "never on").
3. **Add-pair dialog and pair inspector**: how a summarised row (wait-before, set-level trim) opens into its
   own lane when selected or keyed. The same pattern handles layers with 8+ sets.

**Fix while building:**
- **Draw on/off ranges with the engine's function.** On/off follows the nearest point at or below, so the bars
  must come from `setWeight`, not be drawn by hand.
- **One unit convention:** dB on charts, linear in tables, with a badge.
- **Stems** fade in from 0 rather than switching on at a step: show 0 or small curves, not "–".
- **Stinger:** dragging `minPeak` edits a director setting, so give it a badge and the re-plan notice. Draw the
  failing gap check.
- **Rules:**
  - add `slowChance`, cuts per hour, `transitionGap` and `transitionSpacing` (under "more");
  - add the transport, and the Library and Changes buttons;
  - draw the Tags tab (modelled on the Plays with cards) and the Project defaults tab (a schema form).
- **Listen:**
  - a window-source picker, solo/mute, epoch and loop-join markers;
  - breath and heartbeat as separate sounds;
  - "back to the mark", "Build pack", and a "rendering…" state for As-heard.
- **Library:** a filter for file problems, length and loudness range inputs, and "re-scan copies".
- **Changes:** decide what Save does with an open conflict (block or ask); discard per file.
- **Transport:** integrated LUFS; held-step and loudness-matched compare for every kind.
- **New layer:** a "name taken" state.
- **Copy:** use "activation" and "fade speed" consistently.
- **Spec clarifications:**
  - Marks & Packs sit in Listen's left column, not a separate place.
  - The full-size Library is the drawer expanded, not a fourth place.
  - The Plays with and Why / when panels must fit the ~330 px side tab, or open wider.

## Engine config audit (2026-12-04): refinements to fold into the implementation

A small audit of the engine's config model (not the UI), looking for options that are clunky, one-off or
overlapping. The engine is in decent shape. Most of the clunkiness comes from two or three names for one idea,
and from presets that compile into hidden or overwriting values. Several fields are dead on all 56 layers (set
`weight`, point `directionality`/`pitch`, `follow`/`restIntensity`, `flies.holdFile: false`, `director.minLayers`),
so reshaping them now costs no migration. Only one proposal is audible: `room` gets the bed's slow fades, which
is the owner's own rule.

**Decision: renames land before the new Studio ships**, so its labels and the JSON match from v1, with one
migration and a "compiles the same" test.

| # | Refinement | Layers / migration | Audible | Effort |
| --- | --- | --- | --- | --- |
| R1 | **Presets as data** (model below): `expandPreset()`; bed `tiers`, stem levels and heartbeat `bpm` expand into sparse points that *merge* with the layer's own (needs E1, E6, E16); test that `compileLayer(expandPreset(j))` equals `compileLayer(j)` for all 26 preset layers | none | no | M |
| R2 | Merge play `parallel` into `together` once E4 stops spacing from implying play order; stems = together + in sync by piece | bed preset only | no | S (with E4) |
| R3 | `holdFile` + `holdSet` → one `hold: "file" \| "set" \| ["set", "file"]`; later it applies to a set group (E10, annc near/far by area) | bg, room, annc, flies (drop its no-op `false`); preset defaults | no | S |
| R4 | Always-on knobs become the general activation model (with E15): an always-on layer is back-to-back activations of `activationLength` (bg 300 s) with a `handover` crossfade (today `epochCrossfade`); `rhythm` → `continuous: true`. The same fields give music longer activations | bg, breath, heartbeat | no | M (part of E15) |
| R5 | Heartbeat: `bpm`/`systole` expand to the two sets' spacing at each point; BPM is a *view* in the Studio; with E4 the start-spacing in-turn path becomes the normal one (on/off, pairs, burst work) | heartbeat | no | S |
| R6 | `pickWeight` gets one rule, "expected share": whole places plus one more by chance for the fraction (1.4 → 1 place + 40 %) | 20 layers, same result for every value in use | no | S |
| R7 | `follow` + `restIntensity` → `intensityRange: [atGlobal0, atGlobal2]` ("this layer spans 0.3–1.4"); ramp-in stays separate | none use them | no | S |
| R8 | One table of which level each field works at. "Sound" fields (volume, spacing, jitter, pitch, later burst count) at layer, set, point and point-set; "behaviour" fields (position, hold, burst gap, fades) at layer or set. Drop point `directionality` and set/point `weight` (`on` covers it) | none use the dropped fields | no | S |
| R9 | An "Enter / leave" group in the Studio (fade speed, ramp-in, whole files, on cut, trigger); trigger layers default to whole files instead of a special case; decide whether speech finishes its line over a stinger (today it does) | stinger (implicit) | no | S |
| R10 | `room` and `bg` on the bed preset (one tier); `room` gets slow fades, `bg` keeps always, normalize and its handover | room, bg | room only (intended) | S |
| R11 | `directionality` → `position` (same 3 values) plus `spread` (pan width) and an optional fixed `pan`; defaults reproduce today (the "typing always from one side" mark) | 30 layers, rename | no (until used) | S–M |
| R12 | Tag pair rules stored once (`never` / `less` / `more` / `always`), with `excludes` compiling to `never` (with E8); consider secondary tags that don't count toward limits | music | no | M (with E8) |
| R13 | Labels only: `normalize` as a 3-way choice (stems evened per piece); `crossfade` = "loop crossfade"; "spacing + up to jitter" (spacing is a minimum: annc averages 47.5 s, not 40); burst gap is "between starts"; delete `minLayers` (or make it a floor) | none | no | S |
| R14 | Design note for E9: `phases` and heartbeat's pair compile to chains, with pairs as a shortcut, so chains don't add a fourth "order" mechanism | breath | no | — |

**Preset model** (presets can be switched freely, and a layer can go fully custom without losing anything):
1. **Defaults only.** A preset gives defaults for general fields that a plain layer can also set. The layer's own
   fields always win, and nothing a preset produces is unreachable without it.
2. **Shorthands expand losslessly.** `tiers`, `stemFiles`, stem levels and `bpm` + `systole` expand into general
   fields, merged into points (E1 sparse points), never replacing them.
3. **Switching** a preset keeps the layer's fields and changes only defaults, with a diff of resolved values first.
   **Make custom** writes `expandPreset(json)` and drops `preset`, and the sound is identical (checked by comparing
   event lists for the same seed).
4. **Custom presets are data.** `project.json` gains `presets: { name: { …defaults } }`, with "save layer as
   preset" (e.g. a "speech" preset for annc, computer and guide_annc). Built-in code presets remain only for the
   shorthands (bed, stems, pulse).
5. Each value set by a preset shows a "from preset" source badge.

**Missing options, noted:**
- More trigger types (`trigger: { on, minLevel }`: start or peak of a high, another layer starting or stopping).
- Per-layer activation length (E15, merged with R4).
- Layer count by intensity, or minimums per kind ("1–2 rooms at all times"; the "vibe" level).
- Stem levels per piece or family, and an entry gain in dB.
- Burst count per point.

**Flows to add to the implementation:**
- "Apply preset" and "Make custom", both showing a resolved-value diff and running an automatic sound-identical check.
- "Ignored here" checks driven by engine rules:
  - `phases` without in-turn;
  - `holdSet` with one set;
  - burst on stems;
  - whole files on an always-on layer;
  - `holdFile: false`;
  - `minLayers`.

## Implementation progress

**2026-12-04, stage 1 (engine):**
- **E1 sparse points:** `valueAt` / `volumeAt` / `weightAt` in `src/utils/intensity.js`.
- **E16 set level as a trim:** breath `asphyx_in` migrated to 0.417.
- **E6 `stemLevels`:** in the schema; defaults to `STEM_BUILD`.
- **R1 presets as data:** `expandPreset()`; own points merge with preset points. All 26 preset layers expand to an
  identical engine config, and the expanded files pass the schema.
- **E4 + R2:** play order is explicit (annc and breath now say `"play": "in-turn"`), and "parallel" became
  "together".
- **Checked against a baseline:** all 56 layers alone along a sweep, and the real mix over two 30-min windows.
  Only the two accepted changes showed (necro_hunter regen spacing blends; one breath gasp +0.8 %).
- **Still open in E4:** in turn with spacing from the start (heartbeat's path) still ignores on/off, pairs and
  burst. No layer needs that yet; add an "ignored here" check until it's unified.

**Stage 1 (UI):**
- The response view draws every kind with the engine's own functions: volume per set (dB), sets on, spacing per
  set (log), key markers, a hover probe, and the points table.
- The sketches for the inspector, set actions and add pair are board 8 on the design canvas.

**Next in stage 1:**
- dragging keys and on-range edges;
- the inspector (core / more / expert, behaviours, play order, loudness evening, pick forecast);
- set actions and the file list;
- the add-pair dialog;
- E14 schema annotations;
- the renames R3, R4, R6, R7, R8, R11 before v1.

**2026-12-04, stage 1 continued:**
- **Renames before v1**, all checked to compile every layer to the identical engine config (31 layers
  migrated; only `flies`' no-op `holdFile: false` went):
  - R3: `hold`: "file" | "set" | both;
  - R7: `intensityRange` replaces `follow` / `restIntensity`;
  - R8: set and point `weight` are gone, as are point `directionality` and `pitch`;
  - R11: `position` (centre / per-appearance / per-sound) replaces `directionality`.
- **R6 pickWeight:** whole turns plus a chance at one more for the fraction. 48 h of director activations are
  identical for every value in use.
- **E14:** every layer setting has `x-label`, `x-help`, `x-level`, `x-section` and, where they apply, `x-when`,
  `x-module` and `x-scale`. A test keeps it that way.
- **Inspector:** generated from those annotations, in sections:
  - core settings shown, "more" folded, "expert" behind a switch;
  - hidden by kind and when it plays;
  - behaviours as cards with "add behaviour";
  - "set here" / "default" badges;
  - edits go into the draft.
- **Response editor:**
  - drag keys (intensity and value);
  - double-click to add a key; Alt+click to remove one;
  - click a set's row to switch it on or off from there.

  Each value moves on its own track (`studio/src/model/points.ts`, tested), and edited layers pass the save checks.
- **Left in stage 1:** set actions and the file list, the add-pair dialog, the stems-levels and bed-tiers editors.
- **Later:** R4 (activation length and handover, with E15), and R11's `spread` / fixed `pan` (engine work).

**2026-12-04, stage 1 done (UI):**
- **Set cards:** selectable, with a live file count (worked out in the browser with the engine's `setPatterns`,
  matching what the engine loads) and a "0 files" error chip. Also "+ Set", and "+ Pair" for layers with pairs.
- **Set inspector:**
  - files with length and loudness, sortable and playable;
  - editable patterns, with include/exclude counts;
  - actions: rename, split selected into a new set, split by name, move selected to another set, merge into,
    move up/down (turn order), delete.

  The actions are pure functions in `studio/src/model/sets.ts`, tested on real layers: drop the small stingers,
  split annc's ship_pa, rename necro_hunter's regen, add a breath pair. Every result passes the save checks.
- **Add-pair dialog:** name, in-breaths, out-breaths (reuse another pair's or pick files), and its on-range.
  The other pairs are untouched.
- **Stem levels editor** (writes `stemLevels`; "use preset" goes back to the shared build) and **bed tiers
  editor** (peak, set, level).
- **Still to do:** moving files to *another layer* (it edits two files, so it comes with the Changes drawer's
  multi-file save in stage 3).
- **Next: stage 2.** First measure short mix chunks (section 7); then the transport plays drafts in short chunks,
  with compare, variants and measured loudness.

### 2026-12-04, stage 2: transport (first pass)

**Measurement (section 7).** 3 s mix chunks render in 0.3–1.9 s, slowest when a sound resumes deep in a long
file (`hum` 345 s in: 1.9 s). Decoding is not the bottleneck: **planning** is. A new soundscape plans each layer
from its activation or epoch start (breath 2 s, drip and hum 1.2 s each; 5.7 s for the mix), and the solo setup
planned a whole hour before the shape began (10–15 s). E17 (decoded-audio cache) is **not needed**. Instead:
- **Plan cache** (`createSoundscape` `options.planCache`): versions share planned sounds for every layer an edit
  didn't touch. Keyed per layer by the layer, its files, config, seed and what the director reads
  (`DIRECTOR_FIELDS`, exported from `stateless.js`; `tests/integration/planCache.test.js` checks the list is
  complete and that cached plans equal fresh ones).
- **`options.notBefore`** for solo shapes (nothing is planned before the shape starts); solo drops rhythm splicing.
- Mix solo/mute filter sounds rather than replanning; the project seed's plan is warmed when the server starts.

Measured after: solo first chunk 0.1–1.6 s, solo edit 1.3 s; mix first chunk ~2 s (project seed), mix edit
2.2–3.7 s, mute 0.6 s. A new mix seed still takes ~9 s for its first chunk (said in the seed popover).

**Built.**
- Server: `POST /api/version` (draft files → compiled version, kept 12), `POST /api/chunk` (WAV, before the
  limiter; solo along keys or mix with solo/mute), `POST /api/events` (scheduled sounds without rendering).
- `studio/src/transport/`:
  - `player.ts`: 3 s chunks on a fixed grid, rendered chunks cached in the browser (seek and replay reuse them),
    seek part-way into a chunk, version switches at the next unstarted chunk with a 50 ms crossfade, errors shown
    (a seek or refresh retries).
  - `loudness.ts`: BS.1770 meter (momentary, short-term, gated integrated); matches FFmpeg ebur128 within 0.2 LU
    (`tests/render/loudness.test.js`).
  - `transport.ts` / `TransportBar.tsx`:
    - layer alone along steps / sweep / rise / fall / a high / hold at; the mix from now / the next high / cut;
    - Saved / Draft / up to 4 variants; held step (turns every 3–12 s on absolute time) and loudness matching
      (the gain each version played with is shown);
    - seed (project by default; "new take");
    - render time, gaps, M/S/I LUFS.
  - The mini shape is clickable (seek, or play from there) and shows the scheduled sounds under it (by set,
    brighter = louder) with a count and the next one, to tell "too quiet" from "nothing scheduled".
- The response view marks the intensity playing now with a labelled flag on the axis (not a time playhead).

**Not yet:**
- build-up (needs "pin a piece or set", E13);
- the scheduled-sounds strip for the mix (that is the Listen place, stage 4);
- the mix ladder and per-sound estimated levels (section 9).

### 2026-12-04, stage 3: Changes, checks, Library, layer actions

**Saving (section 13).**
- `POST /api/save` writes every drafted file in one go: layers, `tags.json`, `project.json`, new and deleted layers.
- Each file is checked against what the page loaded: a file changed on disk since then is a conflict, and nothing
  is written.
- A save is refused only for problems it adds. The project's problems are checked on any draft (`checkProject`,
  split out of `readProject`), and the draft must compile.
- The files a save replaces are kept in `<project>/history/<id>/` (gitignored) with its note. The Changes drawer
  lists them and restores any into the draft.

**Disk sync.**
- The page polls `GET /api/stamp`. Files without drafts follow the disk.
- A drafted file changed outside the Studio offers "reload / keep mine".
- Revert a file, mark saved: all in `state/draft.ts`, tested.

**Checks.**
- Server: schema, cross-checks, compile (errors block a save).
- `model/checks.ts` (warnings and notes):
  - a set matching no files;
  - a set never on;
  - nothing on over a range;
  - no spacing in start mode;
  - preset settings overridden;
  - fractional `pickWeight` explained;
  - settings ignored on always-on and triggered layers.
- No real layer gets a warning (tested). Checks show under the layer header, on set cards, at inspector fields
  and in Changes.

**Changes drawer.** Per file, each changed value (before → after, points matched by `at`), its checks, revert, a
note, Save; edit history; earlier saves.

**Moving files between layers.** Selected files go from a set to another layer's set; only layers sharing a folder
are offered.

**Layer actions.** New layer (blank on a folder, or a copy), rename, duplicate, delete: each a draft edit. Layer
files don't refer to each other, so a rename only moves the file.

**Library (section 10).**
- Folders with file counts and the layers using them.
- Files: search; unused only; hide unused copies; length and loudness ranges; used by; copies. Files never
  measured are measured when their folder opens.
- Keys: ↑/↓, Space, ←/→ 10 s, F to shortlist; listen-through (the next file plays when one ends).
- Waveform: click to play from there; the quieter head/tail is shaded. Files that loop (beds, stems, held files)
  warn "loops with an N s dip at the join" (e.g. `amb_air_filtration_loud`, 2.35 s tail, used by `hum`).
- The shortlist can be added to a set or made into a new layer.
- Copies tab with re-scan (runs `scripts/duplicates.js`).

**Not yet:** the copies scan's progress (only running / done); diffs for `project.json` are generic paths.

### 2026-12-04, stage 4: Listen, Marks & Packs, As heard

**Listen (section 6).**
- **The window:** 1, 3 or 5 min of the real mix (`POST /api/window`), for Saved, Draft or a variant.
  - Opened from a mark (the mark a third of the way in), a typed time, Now, earlier / later, or the next cut,
    high, 5-min join, or a layer's next turn (`POST /api/next`).
- **What it draws:**
  - lanes per layer: every sound (by set, brightness = level, its level line, pan dot) and when the director has
    the layer on;
  - the global intensity with highs, cuts, epoch joins and marks;
  - loop joins on looping layers, red where the files dip ≥ 0.5 s (from the Library's waveforms).
- **Using it:**
  - solo / mute per lane, applied to the mix wherever it plays (filtered from the next chunk);
  - click the global row to play from there;
  - click a sound for its details (play the file, play the mix from it, open the layer);
  - click a lane name to open the layer.
- A banner says when drafted changes re-plan the director (`model/replan.ts`, tested), since then the moment
  differs from what played.

**As heard (E18).** `POST /api/asheard` renders the window with the pack's own engine (`scripts/replay.js` gained
`--start`, `--seconds` and `--out`) as a job, then plays it with the timeline's playhead. If the mark's own pack
isn't on this PC, it uses the last pack built before the mark with the same engine (or the first after it, said).
A 3-min window renders in about 35 s.

**Marks & Packs (section 11, E5).**
- Marks live in `<project>/marks.json`: imported from `out/marks/` (deduplicated), each with state (open / fixed /
  file problem / won't fix), a comment, and the pack it was heard on.
- "Pull from the phone" runs `device.js marks`.
- Packs: list, build from the saved project (marks fixed since then record the pack), push to the phone. Long
  tasks run as jobs (`/api/jobs`) with their log shown.

**Also:**
- the inspector's folder field is a picker;
- Duplicate copies the layer it was asked from (it copied the first layer opened).

**Not yet:** manual mode (E7); "why this file" in sound details (E3, stage 5).

### 2026-12-04, stage 5: Rules, "why / when it plays" (E3), forecasts

**E3 in the director.**
- Picking a lane slot is now one function (`pickSlot`) that can also trace. `choicesInRange(t0, t1)` gives each
  piece's chosen layer and, for every layer passed over, why: `order` (not reached), `busy` (on in a lower lane),
  `tag-limit`, `excluded`, `chance`.
- `tagHolders` says who held a tag. `rawCutsInRange` gives cuts before the audibility filter.
- Activations are identical to before (1,774 over 48 h). `tests/integration/directorWhy.test.js` checks each
  reason against the moment it names.

**Server.**
- `POST /api/forecast`: for any version, the next hours' global curve, highs, fired cuts, stats (highs and cuts
  per hour, time above 1.5, stingers per hour), each layer's share of time, the share "by pickWeight alone", and
  the members of each tag.
- `POST /api/why` for one layer:
  - a director layer: its turns, next turn, lost turns with reasons and holders, counts per reason;
  - a stinger: each high it could have played on and why not (below `minPeak`, no cut by chance, inside a bigger
    high, the music not clearly playing, no set at that size);
  - every kind: on-but-silent spans of a minute or more with a likely reason (no files, every set off, sets on
    match no files, stopped by a cut, no whole file fits, spacing at that intensity or longer than the turn).
    Always-on layers are checked over 30 min.
- The estimated-level "too quiet" reason isn't in yet.

**Studio.**
- **Why / when tab:** share (forecast vs by weight), next turn with Listen, lost-turn reasons and who held the tag,
  each lost turn (click to listen), the stinger's highs, on-but-silent spans. It follows the version playing.
- **Inspector:** `pickWeight` shows its forecast share.
- **Rules:**
  - Director: a schema form, with `minLayers`, `peakIntensity` and `fadeOutDuration` marked "not used" in v2.
    Spec correction: `slotCrossfade` is still the default epoch crossfade in v2, so it is used.
  - The next 6 hours' curve (cuts clickable), stats, "listen to the next cut / high".
  - Tags: limit, exclusions, notes, add / delete, each member's share; e.g. music's limit 1 → 2 moves the music
    layers from 38 % to 60 % together.
  - Project defaults: seed, master volume, loudness evening, file order, limiter, epoch length.
- Forecasts are for one start time per session (10-min grid), so edits compare like for like.

## Next: an agent builds layers through the UI (planned, after stage 5)

Once the design is implemented, test it the way a person would use it:
- An agent gets a layer to make: a new one, or an existing one removed, with a description of it, its folder and
  files. It builds it in the Studio by looking at the UI (screenshots, clicks), not by writing JSON.
- What it can't do, or does clumsily, becomes the next list of improvements.
- Keyframing (the response editor) is expected to need the most work; several rounds should show where.

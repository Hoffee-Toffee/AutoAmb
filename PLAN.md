# AutoAmb plan

## Roadmap: the big gaps (2026-12-07)

The user's view: the big gaps left are the **director** (tag settings, livestreaming, visuals) and **UI and layer
features**. The design-gap audit (`audits/2026-12-07-design-gaps.md`: 44 design intents; 10 work now, 17 partly,
17 not at all) points the same way.

- **Director:** tag pair rules (`together` / `overlap`, companions; set tags): **TAGS-SPEC.md** draft 2, two open
  questions (E, F).
  - From the audit: the director ignores intensity when picking; the number of layers playing can't follow
    intensity; there's no per-layer activation length; one-off events or scenes (e.g. "lights fail, alarm,
    silence"); ducking.
- **Layer and file features:** quiet points for entry and exit, threshold fades, loop help, per-file settings:
  **FILES-SPEC.md**, four open questions.
  - From the audit: long files restart every 5-minute epoch (four `amb` files are longer than 300 s); play order
    and shuffle bags reset each activation; pan is random only (`dist` is never applied); pitch and position per set
    exist in the engine but aren't in the schema.
- **Livestreaming and visuals:** the streamer exists (`npm run stream`, static background). Still to do: the
  unlisted YouTube test, animated or reactive visuals (large: the video is a pre-encoded loop), more than one
  soundscape per stream.

## Phone marks, 2026-12-08 / 09 (pack v10)

Three marks. Pack v10 was pulled from the phone into `out/packs/v10` (it was only on the phone). Render of the
first two: `out/replays/v10_2026-12-08-12-31-33-NZDT.flac`. Neither creature nor whispers were playing at
12:31:33 itself, so both read as notes on the session; the 20 minutes before were checked.

| Time | Mark | What the plan shows | Status |
| --- | --- | --- | --- |
| 12-08 12:31:53 | many necros need tuning to match existing layers | The necro layers added 2026-12-08 had a flat `volume: 1` at every intensity, against 0.2 → 0.45 on slasher, brute, divider, hunter, leaper, swarm. Planned levels at 12:13–12:21: corruption ~1.0–1.3, guardian ~0.9–1.6, leaper ~0.3–0.5. They also had no `necro` tag (so the 1-necro limit didn't hold them: corruption and guardian overlapped for ~3 min) and the default pick weight (1, against 0.2). | **done** (2026-12-09): corruption, exploder, feeder, guardian, pack, ubermorph, wheezer: volume 0.2 at 0 → 0.3 at 0.8 → 0.4 at 1.4 → 0.45 at 2 (read off at each layer's own points), `necro` tag, `pickWeight` 0.2. Not changed: feeder, guardian and wheezer have no `position` (centred), the old ones use per-sound or per-appearance; no `jitter` on the new ones. |
| 12-08 12:31:33 | whispers are far too chaotic | `whispers` at 12:20–12:23: 11–13 whispers a minute, ~5 s each, so ~60 s of whispering per minute: always overlapping. Two sets (`soft` 12 → 7 → 4 s, `close` 20 → 10 → 5 s) run side by side, spacing is start to start, `jitter` 4, and every whisper jumps to a new spot anywhere L–R (`position: per-sound`). | **options, the user's call** (below) |
| 12-09 16:00:50 | the algorithm that spreads points evenly on a sphere: use it for the scheduler's tag rules and probabilities? | See below. | **notes, the user's call** |

**Whispers: options** (any mix):

1. **Gaps, not starts:** `spacingFrom: "end"`, so a set never overlaps itself; spacing becomes silence after each
   whisper (e.g. soft 15 → 8 → 4 s, close 25 → 12 → 6 s).
2. **One set at a time:** `play: in-turn` (or `on` with `soft` at calm and `close` taking over from ~1.2), so two
   streams don't run at once.
3. **Calmer placement:** `position: "alternate"` (sides swap, 0.3–0.9 from the middle) or `per-appearance` with
   `jitter`, instead of a new spot anywhere for every whisper. Distance (e.g. `[0.3, 0.6]` at calm → 0 at 2)
   would also push the calm ones back.
4. **Fewer at the top:** halve the spacing's range (the top end now gives ~25 whispers a minute).

Recommended start: 1 + 3 (alternate), keeping both sets. Then a solo sweep (0 → 2 → 0) render to judge.

**Even spreading ("points on a sphere"):** the methods are the Fibonacci / golden-angle lattice, and more generally
low-discrepancy sequences (golden-ratio, Weyl, Halton) and blue noise (Poisson-disc, best-candidate). They give
draws that look random but cover the range evenly, with no clumps or long droughts. The golden-ratio kind fits the
stateless engine: the n-th value is `frac(seed + n × 0.618…)`, computable from n alone, with no past state.
Where it could help:

- **Rule rolls:** pair rules (`together`), tag intensity and pick weights now roll each stay with an independent
  hash, so the shares only come right over a long time (e.g. hunter 32/53 with its theme). If the n-th stay of a
  layer used the n-th value of a golden-ratio sequence instead, "together 0.8" would hit 4 in 5 almost exactly in
  every stretch, with no runs. The catch is that stays must be numbered statelessly (e.g. by slot index), and a
  rule's shares become very regular, which may sound mechanical; a jittered version keeps some randomness.
- **Positions:** a per-sound pan from a golden-angle step spreads sounds around the listener evenly instead of
  clumping (this would also calm whispers, option 3).
- **Which layers:** the shuffle bag already does this for files; the same idea for layers would let every
  creature appear on a schedule that's even but not a fixed cycle.

Suggested first try, if wanted: golden-ratio rolls for pair rules and pick weights behind a director option
(`rolls: "even"`), measured against today's hash rolls over 24 h of plan (shares per hour, longest gap).

## Phone marks, 2026-12-05 (pack v9)

Two marks. Each was checked against what pack v9 planned, and the breath one also against a render.

| Time (NZDT) | Note (short) | Finding | Outcome |
|---|---|---|---|
| 11:51:10 | room tones need longer fades | Only `bg` (always on) played. At the 11:50:00 join it switched from `amb_sml_elevator_01` to `amb_mainframe_server_room_01` with a **4 s** crossfade (`epochCrossfade: 4`). A longer `epochCrossfade` alone wouldn't help: the outgoing tone isn't kept looping past the join, it just ends when its file does. Also, `room` has no `transition`, so it can come in or leave in 4–15 s; the bed presets are slow (25–60 s). | **done** (user approved): engine keeps the outgoing loop through the join's crossfade (looped always-on layers with their own `epochCrossfade`); `bg` `epochCrossfade` 4 → 20 s; `room` `transition: "slow"` |
| 13:40:56 | a breath cut off ~30 s before | The plan is regular (in/out every ~6.3 s, no join in the window, no sound shortened). The files fade to silence, but they play ~15 dB up (gain ~5.5), so a quick fall at the end is exposed: `hlmt01_05` drops from about −60 to −92 dB in its last 100 ms, and 06–09 fall ~25 dB over their last 0.4 s. The user agrees it's likely the recording. | **done**: `breath` `fadeOut: 0.15` (per sound). Later: per-file settings (a fade or trim for one file, like `hlmt01_05`) |

**Later (user, 2026-12-05):** per-file settings (e.g. a fade-out or trim for one file) may be wanted, for files whose recording ends too sharply. Not built; whole-layer `fadeOut` covers breath for now.

**Side finding:** rendering the same minute in 15 s chunks (as the phone does) and as one 60 s chunk differs by about −34 dB from 13:40:28 on. The plans are identical, so it's in rendering. The likely cause is volume automation steps being anchored to each chunk's start. It's minor and not audible as a cut, but it means a PC replay isn't bit-exact with the phone. The user is fine with it for now.

## Phone marks, 2026-12-03 (pack v5) → packs v6, v7

14 marks, each checked against what pack v5 planned at that moment.

| Time (NZDT) | Note (short) | Finding | Outcome |
| --- | --- | --- | --- |
| 09:40:37 | gap when the music loops | the Ch03 Access Hallway stems fade out ~2 s at the end and in ~1 s at the start (also Chase 05, Hunting Ground, Chase 01 stem 1) | **file**: no engine control; seamless loop edits of the files may come later |
| 09:51:56 | typing could be more natural | runs at an even pace | **done**: key gap 0.07–0.22 s → 0.08–0.34 s |
| 10:07:53 | intense stems first or quiet | stems enter in order; but music isn't normalised and stems of one piece differ by up to ~20 dB | **review**: `out/review/normalize/` (as now / files evened per layer / pieces evened) |
| 11:20:48 | typing always from one side | a new direction each activation (the three heard were all right of centre); pans cluster at ±0.5; `dist` is drawn but never used | **review**: `out/review/distance/` demos (volume, air, reverb, wall) |
| 11:32:43 | annc faded out mid-file | confirmed | **done**: layer `wholeFiles` (no fades; a file that won't fit isn't started); on annc, guide_annc, computer |
| 12:13:33 | Hunter theme | 4 stems in the library, unused | **done**: `mus_hunter`; Brute + Zgair in `mus_mixed`, Leviathan Stage in `mus_leviathan` (to sort by ear). Pairing with necro_hunter waits for tag affinities |
| 12:20:33 | annc far/near should fade by intensity | `audio_pa_01_01` (near) and `01_01b` (far) are random picks in one set | open: tiers, or drop the far copy once distance effects exist |
| 12:22:06 | annc mixes locations | `ship_pa` mixes topics (pa_01, pa_02) | open: split the set by topic |
| 17:14:58 | Twinkle twinkle | the user's own note (find the song in the files) | user |
| 17:16:11 | a breath dropped | not at the join: set turns skipped an exhale when a tier switched off mid-breath (~4/h, at 0.9, 1.3, 1.6) | **done**: layer `phases` (`["in", "out"]`): every inhale gets its own tier's exhale (0 errors in 24 h); asphyx is now `asphyx_in` + `asphyx_out` |
| 17:18:39 | order breaths by intensity, more tiers | — | user: with `phases`, more tiers are just more `<tier>_in` / `<tier>_out` sets |
| 17:20:30 | play over the intensity graph | — | **done**: Studio timeline: seed field + 🎲, length up to 5 min, playhead |
| 17:37:12 | near/far for more layers; necro distance sways music | — | open: after the distance demos |
| 18:06:06 | stingers that halt intense music | — | **done**: cuts + stingers (below) |

**Cuts and stingers** (`director.global.highs.cut`: chance 0.5, minPeak 1.5, ease 20): a high can end in a
cut, decided once per high from the seed, so it never re-triggers. Only audible cuts count (the high is on
top and the level falls by at least 0.3). Layer `onCut`: `ease` (default: falls over `ease` s), `instant`,
`stop` (music: silent within 0.3 s for the rest of its activation). Layer `trigger: "cut"` (the `stinger`
layer: brass from 1.5, medium hits from 1.7, large from 1.85) plays one sound on each cut that stops
something; about one an hour. Shown as ✂ in the Studio timeline. Tests: `cuts.test.js`, `wholeFilesPhases.test.js`.

Packs: `v6` = typing, music layers, wholeFiles, phases; `v7` = v6 + cuts and stingers;
`v8` = v7 + the review round below (built; not yet on the phone: `npm run device -- push v8`).

**Review round (user, 2026-12-03):**
- Cuts: the first was great; the second came "from nowhere" (music only 11 s into building in). Now a cut
  fires stingers only if the music is clearly playing: presence × intensity ≥ `cut.audible` (0.6).
- Normalisation: C (pieces evened) chosen and built in: render `normalize: "layer"` (project default; a layer's
  own number or `false` overrides). Each file is evened to its layer's median; stems get one gain per piece.
  Layer caches now note every matched file and its size, so an edited or added file is measured again.
- Distance: the wall was liked best, then air + reverb + volume. The first wall was at full strength at every
  distance; round two (`out/review/distance/`) grades the wall with distance and also has a wall-only take.
  The creature is now cfs_hunter_05 (the Brute roar was muffled already).
- Studio "Play it out" (layer view): this layer alone along a chosen intensity shape (sweep, steps with holds,
  rise, fall, a high, holds), a seed per take for files, directions and timing, length up to 5 min,
  click the graph to play from a point. Server: `POST /api/audition`.

**Review round 3 (user, 2026-12-03): plan first, nothing changed yet.**

*Stems* (`out/review/stems/`, variants A-D): hard to tell apart by ear; the balance between stems may be
why some don't stand out. The user wants this documented and planned before acting. Known so far:
- Stem volumes are fixed multipliers, so each piece gets its own arc: Hunter, Brute, Zgair (four equally loud
  stems) start loud and rise ~10 dB, +3.5 dB for the last stem; Creepy 01a starts at -50 LUFS and rises 27 dB.
- B-D change the overall loudness per step (matched to a target curve) more than the balance *between*
  stems, which may be what the ear notices: whether a newly entered stem stands out.
- Open questions before any change:
  1. What should "a stem comes in" sound like: a clear step up in loudness, a new part on top (the earlier
     stems dip), or both? How big a step (dB) at each entry?
  2. Should all pieces follow one loudness curve, or keep their own character within limits?
  3. Per piece or per family (Chase, Creepy, Tension, Ch03): one setting, or overrides for odd pieces?
- Next review renders, when wanted: one piece per file with the variants back to back at the *same* step
  (A at 1.2, B at 1.2, ...), so differences are side by side instead of minutes apart; plus a per-stem
  solo pass (each stem alone, then added) to hear what each stem brings.
- Model options to compare on paper first: (a) loudness target per intensity, (b) stem entry gain
  ("+N dB when this stem enters"), (c) "newest leads" ducking of earlier stems, (d) per-piece stem trims.

*Stingers* (`out/review/stingers/`): all **small** (brass stab) stingers are bad; **medium** and **large**
work well. Proposed, not built:
- Drop the `small` set. Then highs from 1.5 to 1.85 get a medium stinger and higher ones a large one
  (or move the cut's `minPeak` up to 1.7 so only bigger highs cut: to decide).
- Smoother join: the music fades down over the last 0.25 s *before* the stinger, and the stinger has no fade-in.
  The cut time is known ahead (stateless), so the music's fade can end exactly as the stinger starts
  (today the music stops over 0.3 s *after* the cut, while the stinger starts on it).
- Later: a per-piece "goes with / avoid" list if particular pairs still clash.

---

# Phone listening notes (2026-12-02)

Source: the 19 marks logged on the Pixel on 2026-12-02 (`npm run device -- marks`,
saved in `out/marks/`). Each mark was checked against what the engine planned at
that moment (same pack, same seed), not only by ear.

## What the marks showed

| Time (NZDT) | Note (short) | What the engine was doing | Cause |
| --- | --- | --- | --- |
| 11:05:41 | heartbeat/breath desync at each 5-min batch | constant layers restart every 300 s epoch; at 11:05:00 a beat came 0.22 s after the last (normally 0.40 s) and was faded in; breathing got a longer pause | **Fixed (V2)**: `rhythm: true` layers splice each epoch onto the last one's next sound (checked over 100 boundaries) |
| 14:40:39 | up to 90 s to start | two runs on the Pixel: serving after 11 s, audio at ~15 s, clock in step, rendering 2.5x real time (v2 pack) | **not reproduced**. (An earlier "stuck on Starting ..." reading was a stale UI dump, not the app.) Worth noting the next slow start: cold app start? first run after a push? |
| 14:43:49 | heartbeat too loud; resting level should be the peak | heartbeat fixed at intensity 1 → volume 0.5, 90 BPM | config. **Fixed**: curve now peaks at 0.5 (0.07 → 0.5), and now moves with V2 |
| 14:44:39 | heartbeat and breath don't change with intensity | constant layers always get intensity 1 (`stateless.js` `intensityAt`) | **Fixed (V2)**: constant layers follow the global intensity |
| 14:47:10 | some changes too abrupt, others too slow | each activation ramps 0→2 linearly over 80 % of its length, then 2→0 over the last 20 %: rises take 2–10 min, falls 29–148 s | **Fixed (V2)**: highs rise/fall fast (10–40 s) or slow (60–200 s), eased; layers fade in/out separately (4–15 s or 25–60 s) |
| 14:56:07 | music should be more common | music played ~23 % of the time | **Fixed**: music layers `pickWeight: 2` → ~35 % (measured over 48 h) |
| 14:57:01 | computer sounds should come in sequences/bursts | `computer`/`machine` are evenly spaced one-shots | **feature**: bursts (a few sounds close together, then a gap) |
| 15:02:27 | groups mix distinct sound types; tags should relate (likely/unlikely/strict) | e.g. `computer` = two voices, `whispers` = 4 sources, `necro` = all creatures | **config + feature**: split layers, share tags; tag affinities |
| 15:05:05 | add UI sounds (e.g. the Bench), Markov-like option | not covered | **feature**: chained sequences |
| 15:09:42 | necro kinds should be their own groups | one `necro` layer, tiers skitter/snarl/roar | **config**: one layer per creature, `necro` tag limits how many |
| 15:46:03 | run-through of covered vs uncovered files | — | **Done**: `npm run coverage` → `out/coverage.md` |
| 15:46:24 | compare to design docs | see "Design docs vs now" below | **Done** (below) |
| 15:52:03 | stems should go least → most intense, but one started with a later stem | that was `mus_drone` (a bed of *separate tracks*, not stems): during its fade-out a fresh "Hive Mind" (horror tier) loop began at full tier volume | **Improved (V2)**: layers now fade out by volume, not by walking back down the tiers; stems build in over 90 s |
| 15:53:43 | overall intensity: music, heartbeat, breath, necros should rise together | layers' intensities are independent; no shared level | **Fixed (V2)** |
| 15:55:49 | graphs of intensity per layer + global; web view that renders (desktop) | — | **feature**: Studio (below) |
| 16:00:41 | manual mode: toggle layers, set intensity by hand | engine already accepts a replacement director (`createSoundscape(..., { director })`) | **feature**: Studio + phone |
| 16:02:29 | fast/slow in/out: looped long files must always be slow (unless they have gaps) | intro/retire speed isn't a layer property | **Fixed (V2)**: layer `transition: 'slow' / 'fast' / 'any'`; beds and music are 'slow' |
| 16:06:21 | get terms straight | see Glossary | **proposal** below |
| 16:30:04 | music much too subdued, ~30 s before | `mus_creepy` activation only 3.4 min: peaked at 16:29:30 then fell 2→0 in 41 s; stems at 0.14–0.28 | **Fixed (V2)**: stems volume 0.28 → 0.4 (music now ~1.4 dB above the rest of the mix at a high, was ~2 dB under); slow fades |

## Director V2 (built 2026-12-02, pack `v2` on the Pixel)

- **Global intensity** (`src/director/globalIntensity.js`): a base level wandering
  0.2–0.9 (a new value every 10 min) with a high about every 5 min (85 % of slots),
  peaking at 1.3–2. Each high's rise is fast (10–30 s) or slow (60–150 s) and its fall
  fast (15–40 s) or slow (90–200 s), in any mix, with a 5–40 s hold. All in
  `director.global` in the config.
- **Every layer follows it**, constant ones included: intensity = rest + follow ×
  (global − rest) (`follow` default 1, `restIntensity` default 0.5). Heartbeat BPM,
  breath tiers, music stems and necro tiers now rise and fall together.
- **Presence**: coming in and going out is a separate volume fade, per the layer's
  `transition`; `buildIn` lets stems enter one by one (music: 90 s).
- **Rhythm**: heartbeat and breath carry their rhythm across the 5-min epochs.
- **Loudness**, 20 min rendered before the limiter: average the same as V1 (−25.0 vs
  −24.7 dB RMS), peaks ≤ −2.5 dBFS (limiter never engaged), and the mix now
  swings 8–10 dB between calm and highs.
- `director.mode: 'v2'` switches it on; without it the director is V1 (kept for
  comparison and the older tests). 11 new tests; the full suite passes (187).

## Done earlier today

- `npm run coverage`: writes `out/coverage.md`. Of 2,148 library files, 1,047 are used,
  917 aren't, and 184 are Windows copy duplicates (`name (2).ogg`). The biggest unused
  groups are in `sfx` (469), `nec` (132) and `amb` (105).
- Director `pickWeight` (per layer, default 1): music layers set to 2.
- Heartbeat volume curve rescaled so its peak is the old resting level.
- Tests: 2 new (pickWeight); the full suite passes.

Not yet on the phone: the phone's `default` pack is what the marks replay
against (`npm run replay` uses `out/packs/default`). New engine versions should
go out as a **new pack name** (e.g. `npm run pack -- --name v2`, then
`npm run device -- push v2`), so old marks still replay exactly.

## Design docs vs now

From `AutoAmbOld/Notes.md` ("DS Ambience Algorithm") and `Notes.md`:

| Design rule | Now |
| --- | --- |
| 1–2 room ambiences at all times | `bg` constant + up to 1 more (room limit 2); minimum not enforced, but `bg` covers it |
| 0–1 music | yes (tag limit 1) |
| 0–3 sound effects | approx.: 3 lanes total, shared with room/music, not per kind |
| Clarke always on | yes, but **doesn't respond to intensity** |
| Sound cooldowns, no repeats in succession | **shuffle bag** (`fileOrder: 'shuffle'`, on by default): every file of a set plays once, in a seeded order, before any repeats |
| Effects of a type share a direction | yes (`directionality: 'shared'`) |
| Vibe level: intensity / musicality / saturation | **missing**; this is the Director V2 global level |
| Layer level owns its transitions | partly: fixed envelope per activation |
| Tags primary/secondary (count toward selection, not elimination) | **missing**: all tags count fully |
| Moving sources (vectors), depth → muffling | **missing**: panning + volume only |
| Three tiers: director → writer → producer | matches director → scheduler → renderer |

## Plan

Recommended order; each phase is usable on its own.

### 1. Director V2 core: built (see above). Still open
- Per-layer response tuning: which layers should lag or ignore the global level
  (`follow` < 1, e.g. room beds); all follow fully for now.
- Music activations are still 3–6 min like every layer; maybe longer for music.
- The global level doesn't yet decide *how many* layers play, or which kinds
  (the "vibe" level: intensity / musicality / saturation).

### 2. Content and terms (config)
**Done 2026-12-02** (pack `v4` on the Pixel):
- Duplicates: `npm run duplicates` compares decoded audio (no two files were byte-identical,
  but 324 groups are the same sound under different names: computerlady, derelict,
  zap's five families, whisperphone `_lt`, metal/church/psych-ward families, ...).
  `npm run exclude-duplicates` left the copies out of each layer (exclude lists; nothing
  deleted). The Studio shows a "copy ×n" chip and the Library can hide duplicates.
- Splits: `eerie` → `eerie_waterphone` (with whisperphone) + `eerie_tones` (airy, cymbal, ghost);
  `machine` → `machine` + `typing` (bursts of keypresses); `moans` → `moans` + `morgue`;
  `necro` → `necro_slasher/divider/brute/hunter/leaper/swarm` (sound types as tiers,
  `pickWeight` 0.2 each so necro keeps about one layer's share). `clang` no longer
  plays waterphone/airy/vent copies that live in `met/`.
- Bursts (`burst: { count, gap }`, per layer or set): typing, computer, slasher attacks,
  leapers, swarm. `holdSet`: `annc` keeps to one area per activation (ship PA, docking,
  soldier, city, city through a wall). `pickWeight` below 1 = chance per round.
- Music: stems pair by piece name (not position), so a piece never borrows another's
  stems; Ch03 is one layer (`mus` merged in). Drone unchanged.
- Not placed yet: `vx_snarl_*` (which creature?), `pack_howl_quad` (01 = 02), tentacle,
  stalker, puker; unused music pieces Brute, Hunter, Zgair, Leviathan.

Still open:
- Adopt the glossary; rename where it helps (e.g. `category` → `folder`).
- Split mixed layers: `computer` (voices), `machine` (beeps/typing),
  `whispers` sources, `necro` → one layer per *variant* (slasher, brute, lurker,
  leaper, hunter, swarm, divider, ...), each with its sound types (skitter, snarl,
  roar) as tiers, all tagged `necro` so the tag limit picks "a few variants this time".
- **Tag affinities**: per tag pair, more/less likely together, or strict (never/always).
- **Bursts**: a layer can play a few sounds close together, then a longer gap (computers).
- **Chains**: Markov-style sequences for UI/device sounds (e.g. the Bench: start → work → end).
- Use the coverage report to pick up good unused files; delete copy duplicates if identical.

### 3. Studio: a desktop web UI (`npm run studio`). Design: [STUDIO.md](STUDIO.md)
All config moves to JSON files (one per layer) with a schema; the Studio's forms
are built from the schema, so the JSON and the UI always cover the same settings.
- **Library**: soundscape → layers → sets → files; play any file in the browser;
  see duration, loudness, which pattern matched it, what's unused.
- **Audition**: render and play one layer, set or tag alone at a chosen intensity, or as a 0→2→0 sweep.
- **Timeline**: global and per-layer intensity graphs for any window (stateless, so
  any time can be shown), each layer's activations and sounds; phone marks overlaid;
  click anywhere to render and play that moment.
- **Manual mode**: toggle layers in/out (they still use their transitions) and set
  intensity by hand, live, instead of the director.
- **Edit layers**: change a layer's sets, volumes and intensity keys and hear the result.
  This needs layer config as data (not JS code with helpers), so it comes with phase 2.

### 4. Phone (MLAP host): parked (2026-12-02)
- Start-up (2026-12-02, pack v5 + MLAP release build): Play → audio in **4.9 s**, in step with NZ time (was ~15 s; 12-27 s by design). Short lead-in chunks (2, 4, 8 s), start on a whole second instead of the next 15 s boundary, audio handed 3 s ahead, and a 0.5 s player start buffer for the AutoAmb player. Tuning lives in the pack (src/device/start.js), so it changes without an app build. Layer count barely matters: 52 layers load in 0.2 s.
- Show global and per-layer intensity; manual mode, like Studio.

### Earlier roadmap items
The unlisted YouTube test and animated visuals (steps 4–5 of the 2026-11-29
roadmap) are still open; the marks suggest Director V2 first, since the stream
would otherwise go out with heartbeat and breath fixed at one level.

## Glossary (proposal)

| Term | Meaning |
| --- | --- |
| **Soundscape** | one complete config + library, e.g. Dead Space; one stream |
| **Folder** (now `category`) | where files sit on disk (`amb`, `sfx`, ...); storage only, no behaviour |
| **Layer** | one sound source the director turns on and off, with one intensity knob (e.g. `drip`, `slasher`) |
| **Set** | a named group of a layer's files; a layer moves between sets with intensity (tiers), or plays them in turn (breath in/out) or together (stems) |
| **Tier** | a set chosen by intensity (calm → heavy, far → near) |
| **Stems** | sets that are parts of one piece, played together in sync |
| **Tag** | a label on layers for director rules: limits, exclusions, affinities. A layer can have several |
| **Activation** | one stretch of a layer being on: transition in, playing, transition out |
| **Intensity** | 0–2. Global: the overall level. Layer: what that layer is doing now |
| **High** | a rise and fall of global intensity |
| **Burst** | a few sounds of a layer close together, then a gap |
| **Chain** | sounds that follow each other by rules (Markov-style) |
| **Constant layer** | always on (heartbeat, breath, `bg`) |
| **Lane, slot, epoch, chunk** | engine internals: director lanes and slots; constant-layer 5-min epochs; 15-s render chunks |

# AutoAmb plan

The open items and the questions waiting on the user. Phone marks are triaged here. Their outcomes, and everything
already built, are in git history.

## Roadmap

- **Hosting:**
  - the Oracle VM is live and in a 24 h soak;
  - next come the systemd service tests, an unlisted live test, auto-deploy from `main`, and the CPU plan
    (HOSTING-SPEC §4).
- **Streaming and visuals:** STREAM-SPEC steps 5–7: Start and Stop from the Studio, YouTube settings through the API in
  the Studio, and the debug panel.
- **Director and layers:** whatever is open in TAGS-SPEC, FILES-SPEC and SPACE-SPEC, plus the items below.
- **Later:** scenes and cross-layer triggers, chains (Markov-style UI or device sequences such as the Bench), day/night
  keyframes, and more than one soundscape per stream.

## Waiting on the user

### Whispers are too chaotic (phone mark 2026-12-08)

`whispers` plays 11–13 whispers a minute, ~5 s each, so they always overlap. It has two sets side by side, spacing from
start to start, `jitter` 4, and a new spot anywhere L–R for each sound.

The options can be combined:

1. **Gaps, not starts:** `spacingFrom: "end"`, e.g. soft 15 → 8 → 4 s and close 25 → 12 → 6 s.
2. **One set at a time:** `play: in-turn`, or `soft` at calm with `close` taking over from ~1.2.
3. **Calmer placement:** `position: "alternate"`, or `per-appearance` with jitter. A distance of `[0.3, 0.6]` at calm
   → 0 at 2 would push the calm ones back.
4. **Fewer at the top:** halve the spacing's range.

Recommended: 1 + 3 (alternate), then a solo sweep render to judge.

### Even rolls (phone mark 2026-12-09; SPACE-SPEC)

Golden-ratio or low-discrepancy rolls (the n-th value is `frac(seed + n × 0.618…)`) would hit a pair rule's
`together` share in every stretch, not just over hours. The catch: stays must be numbered statelessly, and the result
can sound mechanical (jitter helps).

Suggested first try: a director option `rolls: "even"`, measured against today's hash rolls over 24 h of plan (the
share per hour and the longest gap).

### Stems: how should a stem's entry sound? (review round 3, 2026-12-03)

Stem volumes are fixed multipliers, so each piece has its own arc. The four questions below come before any change:

1. When a stem comes in: is it a step up in loudness, a new part on top (the earlier stems dip), or both? How many dB?
2. Should all pieces follow one loudness curve, or keep their own character?
3. Should there be one setting per piece or per family (Chase, Creepy, Tension), with overrides?
4. Which model:
   - (a) a loudness target per intensity;
   - (b) an entry gain per stem;
   - (c) "newest leads" ducking;
   - (d) trims per piece?

Next renders when wanted:

- for each piece, the variants back to back at the same step;
- a per-stem solo pass.

The "2 at a time, build" stem-level preset (Studio) covers part of this today.

### Other open notes

- **annc:** `ship_pa` mixes topics (pa_01, pa_02). Split the set by topic?
- **Music:** some pieces fade at their loop point (Ch03 Access Hallway, Chase 05, Hunting Ground). It needs seamless
  edits of the files, or FILES-SPEC loop points.
- **Unused content** (from `npm run coverage`):
  - `vx_snarl_*` (which creature?), `pack_howl_quad`, tentacle, stalker and puker;
  - the Leviathan music.
- **Glossary.** Adopt it, and rename where it helps (e.g. `category` → `folder`).
- **Replays:** a PC replay is not bit-exact with the phone. Rendering in 15 s chunks against 60 s chunks differs by
  ~−34 dB in volume automation. The user is fine with it.
- **Packs:** new engine versions go out under a new pack name (`npm run pack -- --name vN`, then
  `npm run device -- push vN`), so old marks still replay exactly. The phone has v10.

## Glossary (proposal)

| Term | Meaning |
| --- | --- |
| **Soundscape** | one complete config plus library, e.g. Dead Space; one stream |
| **Folder** (now `category`) | where files sit on disk; storage only, no behaviour |
| **Layer** | one sound source the director turns on and off, with one intensity knob |
| **Set** | a named group of a layer's files: tiers by intensity, in turn (breath in and out), or together (stems) |
| **Tier** | a set chosen by intensity (calm → heavy, far → near) |
| **Stems** | sets that are parts of one piece, played together in sync |
| **Tag** | a label on layers for director rules: limits, pairs and intensity |
| **Activation / stay** | one stretch of a layer being on: transition in, playing, transition out |
| **Intensity** | 0–2. Global: the overall level. Layer: what that layer is doing now |
| **High** | a rise and fall of global intensity, which may end in a cut |
| **Burst** | a few sounds of a layer close together, then a gap |
| **Constant layer** | always on (heartbeat, breath, `bg`) |
| **Lane, slot, epoch, chunk** | engine internals: director lanes and slots; 5-min epochs for constant layers; 15 s render chunks |

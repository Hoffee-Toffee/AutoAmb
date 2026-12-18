# Levels and file problems, Dead Space (2026-12-11)

A first pass at what a Studio audit would show, run as scratch scripts over the project's caches (each
file's loudness and length) and a level envelope of every used file (1,378 files, 50 ms RMS frames, 228 s
to measure). Nothing in the project was changed.

**Levels here are estimates**: a layer's median file loudness after evening (`normalize: "layer"`), times
its volume and each set's volume at that energy, times the master volume (0.6). "Average" also scales by how
much of the time a sound is playing (rate × length). Panning, distance, masking and the limiter aren't in it,
so read differences of 6 dB and more, not 1–2.

## 1. Layers: too loud and too quiet

Estimated level of one sound, in LUFS, at energy 0 / 1 / 2 (selection):

| Layer | Tags | 0 | 1 | 2 | Note |
|---|---|---|---|---|---|
| alien_language | (none) | −16.6 | −16.6 | −16.6 | the loudest regular layer, flat at every energy, no tag |
| necro_hunter | necro, hunter | −23.5 | −19.1 | −16.5 | loudest necro |
| necro_brute | necro | −25.5 | −21.1 | −18.5 | |
| necro_divider | necro | −33.2 | −28.8 | −26.2 | |
| necro_wheezer | necro | −35.0 | −30.7 | −27.9 | |
| necro_swarm | necro | −38.4 | −34.2 | −31.4 | quietest necro: 15 dB under the hunter |
| bench | (none) | −18.0 | −18.0 | −18.0 | loud and flat |
| breath | clarke | −24.2 | −25.8 | −33.0 | gets *quieter* as energy rises |
| bg (always on) | room | −30.4 | −30.4 | −30.4 | |
| machine | machine | −46.5 | −44.2 | −42.4 | ~15 dB under the other beds; its files are too short to measure (below) |
| drip | water | −60.3 | −40.3 | −34.3 | inaudible at calm |

**The main cause: evening is per layer.** `normalize: "layer"` evens each layer's files to *that layer's*
median, so a layer of loud recordings stays loud. The necros' medians run from −5.1 LUFS (hunter) to −20.0
(swarm). Their volume curves were matched on 2026-12-09 (0.2 → 0.45), so the same curve leaves them 15 dB
apart. The fix is a **shared target per kind**: e.g. every necro evened to one LUFS (a number for
`normalize`, set per tag or per layer), so equal volume curves mean equal loudness. Then the curves can be
tuned by ear without the recordings deciding.

## 2. Sounds that stick out of their set

- **Too short to measure (18 files), so never evened:** `machine` (6 of its 10 files, 0.25–0.39 s), `typing`
  (all 6), `heartbeat`. Loudness measurement needs 0.4 s. These play at whatever level they were recorded
  at: a fallback is needed, such as measuring peak or RMS for short files.
- **Gain at the cap (29 files):** most of `breath` (−34 to −43 LUFS, needing more than the +12 dB cap) and
  `clang`'s quiet stairwell hits. They stay quieter than the rest of their set.
- **Still 4+ LU off their set after evening (6):** `clang` bing_stairwell_03 (−11.3), `mus_chase` 04-01
  (−7.1) and 04-02 (−5.0), `mus_creepy` 01a and 01b (−6.8), `clang` bing_stairwell_08 (−4.1).
- **Much peakier than the rest of their set (+6 dB over the set's typical peak):** `bg`
  amb_empty_space_lrg (+6.5), `clang` bing_stairwell_58 (+6.4). Loudness evening can't catch these: they're
  average overall, with a loud moment.

## 3. Joins that dip: music loops (the 2026-12-10 15:53:44 mark)

The `stems` preset (every music layer) holds one piece and loops it with a **0.05 s crossfade**
(`src/project/compile.js`). That suits pieces cut to loop seamlessly, which most are (no fade at either
end). But where a piece has its own fade-out, every loop leaves a dip for as long as it fades:

| Piece | Fade-out + fade-in | Crossfade | Dip at each loop |
|---|---|---|---|
| mus_mixed: Zgair 01 | 18.2 + 0.35 s | 0.05 s | ~18 s |
| mus_chase: Chase 01-01 | 4.4 + 0.75 s | 0.05 s | ~5 s |
| mus_drone: Drone Ominous Moody 01 | 6.7 + 2.45 s | 4 s | ~5 s |
| mus_mixed: Brute 02 | 3.2 s | 0.05 s | ~3 s |
| mus_ch03: Access Hallway 01 and 02 | 1.8 + 0.35 s | 0.05 s | ~2 s |
| alien_language: provider_power_source | 1.8 s | 0.05 s | ~2 s |

**Suggested fix:** the stems preset's crossfade becomes `"auto"` (each file's own fades, which the engine
already measures), with 0.05 s as the least. Seamless pieces keep their tight join and fading ones overlap
their fades. Not yet checked: whether the 15:53:44 mark fell on such a loop or on a handover between pieces
(`npm run replay -- --pack v11 --at "2026-12-10 15:53:44"` would show which). MP3 gapless padding at the join
is worth a listen too.

## 4. Sounds that end cut off

53 files end with a fall of 20+ dB in their last 100 ms from near full level, in layers with no `fadeOut`
(the breath case of 2026-12-05). Most are in `necro_guardian` (9), `necro_swarm` (8), `necro_divider` (7),
`moans` (6), `psych` (6), `flies` (5) and `necro_leaper` (5). Some may be fine (a hard stop in a creature
sound), but each is a candidate for a short `fadeOut` (0.1–0.2 s) on the layer, or a per-file fade later.

## 5. What the Studio could show (proposal)

1. **Levels board:** every layer's estimated level at a chosen energy, grouped by tag, with each layer's
   distance from its group's median, and a slider for energy 0–2. Clicking a layer renders it solo over an
   energy sweep and shows the *measured* short-term loudness next to the estimate.
2. **Set check:** per set, files sorted by level as played, with flags (too short to measure, gain at the
   cap, 4+ LU off, peaky), and "play all", which plays each file for 2 s back to back at its played level, so
   a file that sticks out is heard at once.
3. **Problems list per project:** cut-off ends, joins that dip, files never evened, each with its fix (set
   `fadeOut`, set crossfade `auto`, exclude the file). The library spec's planned "file problems" filter is
   the same list.
4. **Shared loudness targets per tag** (section 1) as the setting that makes levels comparable in the first
   place.

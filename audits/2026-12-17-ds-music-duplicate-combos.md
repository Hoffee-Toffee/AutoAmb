# Dead Space music: the same stem combo in more than one layer (2026-12-17)

**How:** Chromaprint fingerprints of every file in every `mus_*` layer (403 entries, 357 files), compared at every
offset in 5 s windows. A **combo** is one layer, or, in the old layers that hold several pieces (Tension, Chase,
Creepy, Engineering Deck, Mixed), the nth file of each set (`mus_tension#2` = the four "Tension 02" files).
Two combos are **the same music** when 2 or more of their stems are the same audio over 80% of the shorter file.

**Why the 15-12 check missed these:** it only dropped downloads that matched over 80% of *both* files. The old
Tension / Chase / Creepy / Engineering Deck stems are ~2 min. The new ones are ~4 min, and the old one is their
first half, so they counted as "contained" and were kept.

**Also:** where a download was a duplicate, the new layer got the copy already in `mus`. So some new layers mix
lengths (`mus_ds1_seq03` buildup is the 2 min Tension 02-03 between 4 min stems; `mus_ds1_refueling_chamber`
core1 is the 2:26 Hunting Ground file between 4:54 stems). And the Remake reuses DS1/DS2 stems in new
combinations, sometimes in other roles (`mus_dsr_seq03` has DS1 seq06's core 1 as its core 2).

## Groups of the same music (23)

Keep = the suggestion: all four stems from one piece, full length. ✗ = the same music again.

| # | Keep | The same music | Notes |
|---|---|---|---|
| 1 | `mus_ds1_seq18` (1:31) | ✗ `mus_chase#1` (0:44) | |
| 2 | `mus_ds1_seq17` | ✗ `mus_chase#2`, ✗ `mus_ds2_upside_down` (its buildup + layer), ✗ `mus_dsr_seq01` (3 of 4 the same files), `mus_dsr_seq11` (2 of 4) | dsr_seq11 has its own core 2 and buildup: a variant |
| 3 | `mus_ds1_seq19` | ✗ `mus_chase#3`, ✗ `mus_dsr_seq24` (core 1 same file, buildup 97%, core 2 / layer half) | |
| 4 | `mus_ds1_seq06` | ✗ `mus_chase#4`, ✗ `mus_dsr_seq03` (same 3 files, cores swapped; layer half) | |
| 5 | `mus_ds2_seq09` | ✗ `mus_chase#5`, ✗ `mus_dsr_seq13` (core 2 same file, its buildup = seq09's layer, core 1 half) | |
| 6 | `mus_ds2_seq07` | ✗ `mus_creepy#1`, ✗ `mus_creepy#2` (01a and 01b are the same music, buildup / layer swapped), ✗ `mus_ds1_seq04` (3 same files, core 1 83%) | |
| 7 | `mus_ds2_seq04` | ✗ `mus_creepy#3`, ✗ `mus_dsr_seq06` (3 same files) | |
| 8 | `mus_ds2_seq03` | ✗ `mus_creepy#4`, ✗ `mus_dsr_seq17` (core 1, buildup, layer), ✗ `mus_dsr_valor` (seq03's cores + dsr_seq02's buildup / layer, swapped) | keep `mus_dsr_seq02` too: it is its own music |
| 9 | `mus_ds2_seq15` | ✗ `mus_creepy#5` | |
| 10 | `mus_ds2_seq08` | ✗ `mus_creepy#6` | |
| 11 | `mus_ds1_outer_decon_room` (2:50) | ✗ `mus_engineering_deck#7` (1:23) | |
| 12 | `mus_ds1_refueling_chamber` | ✗ `mus_engineering_deck#6` | its core 1 is the 2:26 file: put the full 4:54 one back (in Music/DS stems/ds1) |
| 13 | `mus_ds2_seq10` | ✗ `mus_tension#2`, ✗ `mus_ds1_seq03` (= ds2_seq10 with a 2 min buildup), `mus_dsr_seq10` (2 of 4) | dsr_seq10 has its own core 2 and layer: a variant |
| 14 | `mus_ds1_seq05` | ✗ `mus_tension#3` | |
| 15 | `mus_ds1_seq08` (4:17) | ✗ `mus_ds1_seq07` (2:08), ✗ `mus_engineering_deck#1`, `#2`, `#3` (Access Hallway 01, 02 and Arena Entrance are the same music) | |
| 16 | `mus_ds1_seq09` | ✗ `mus_engineering_deck#4` | |
| 17 | `mus_ds1_zero_gravity` | ✗ `mus_mixed#2` (Zgair), ✗ `mus_ds2_processing_facility_ambient` + `_chase` (the same piece split in two) | |
| 18 | `mus_ds2_seq05` | ✗ `mus_tension#1` (0:55), ✗ `mus_dsr_seq14` (3 same files) | keep `mus_ds2_seq23` too: only a 55 s passage is shared |
| 19 | `mus_ds2_seq06` | ✗ `mus_tension#6` | |
| 20 | `mus_ds2_seq12` | ✗ `mus_tension#5`, ✗ `mus_dsr_seq21` (all 4) | |
| 21 | `mus_ds2_seq14` | ✗ `mus_tension#4` | |
| 22 | `mus_ds2_seq16` | ✗ `mus_dsr_seq23` (all 4) | |
| 23 | `mus_ds2_seq20` | ✗ `mus_plaza_combat` | plaza_combat has the chase buildup / layer labelled as cores |

**If all ✗ go:** `mus_tension` and `mus_chase` go entirely. `mus_creepy` goes. `mus_mixed` keeps only Brute.
`mus_engineering_deck` keeps Decon Room (#5) and Post Tentacle Attack (#8).

## One stem in common (both kept)

- `mus_dsr_seq02` / `mus_dsr_seq04`: core 1 is the same file
- `mus_ds2_seq10` / `mus_dsr_seq10`: core 1 is the same file
- `mus_drone` moody / `mus_ds3_cradle_ops` core 1: 54 s, 95%
- `mus_tension#1` / `mus_titan_heights` core 1: 45 s, 81%

## Half the same (DS3 and others; listen and choose)

The 4 min stems are often two halves, and one half recurs elsewhere:

- `mus_ds3_aft_station_shuttle_bay` / `mus_ds3_seq12`: core 2, buildup and layer each half the same (2:00)
- `mus_ds3_seq12` / `mus_ds3_seq13`: core 2 and layer 71% of seq12's (2:58)
- `mus_ds3_seq12` / `mus_ds3_seq19`: layer 58%; `mus_ds3_seq13` / `mus_ds3_seq19`: layer 48%
- `mus_ds3_aft_station_shuttle_bay` / `mus_ds3_seq13`: core 2 and layer half
- `mus_ds3_cradle_ops` / `mus_ds3_seq12`, `seq13`, `aft_station`: core 2 about half
- `mus_ds3_cradle_ops` / `mus_ds2_seq15`: buildup and layer about half
- `mus_ds1_outer_decon_room` / `mus_ds1_zero_gravity`: core 2, buildup and layer half
- `mus_ds1_refueling_chamber` / `mus_ds1_zero_gravity`: core 2 half
- `mus_ds2_seq05` / `mus_ds2_seq23`: buildup and layer about half
- `mus_dsr_seq04` / `mus_dsr_seq17`: layer a quarter

## Stems that are one loop played twice

252 of the 357 files repeat themselves. Almost every 4 min OST stem (DS1, DS2, DS3 and Remake) is one ~2 min loop
played twice, plus a few seconds of tail (length ÷ loop ≈ 1.98–2.08, the second pass the same audio).
The old ~2 min files (Tension, Chase, Creepy, Engineering Deck) are mostly the single loop. So for groups 1–23 the
short file is the better copy where one exists. Everywhere else, the long file can be trimmed to one loop, with
its tail used as the overlap. Full list with loop lengths: the `selfrep.json` working file of this check.

## Re-recordings (Remake vs older)

A same-recording match has a fingerprint bit error under ~0.15; unrelated music is 0.40–0.50. A Remake stem that is
the same composition re-recorded lines up at the same offset (±1 s) with an error of ~0.15–0.32 over the whole loop.
(Short files and long quiet passages give false hits near 0.30, so those were ignored.) A re-recording at another tempo or in another key
would not be found this way.

| Remake stem | Re-recording of |
|---|---|
| dsr_seq10 core 2, buildup, layer | ds2_seq10 (Tension 02): 0.16–0.20 |
| dsr_seq24 core 2, buildup, layer | ds1_seq19 (Chase 03a): 0.06–0.14 |
| dsr_seq13 core 1 | ds2_seq09 core 1 (Chase 05): 0.11 |
| dsr_seq17 core 2 / layer | ds2_seq03 core 2 / layer (Creepy 03): 0.28 / 0.17 |
| dsr_seq04 buildup / layer | ds2_seq03 buildup / layer (Creepy 03): 0.29 / 0.31 |
| dsr_seq11 buildup | ds1_seq17 buildup (Upside Down, Chase 02): 0.31 |
| dsr_seq11 core 2 | half of ds1_seq06 core 2 (Chase 04): 0.29 |
| dsr_seq01 core 1 | ds1_seq19 core 1 (Chase 03a): 0.28 |
| dsr_seq06 layer | ds2_seq04 buildup (Creepy 02): 0.18 |
| dsr_seq21 buildup | ds2_seq12 buildup (Tension 05): 0.14 |
| dsr_seq23 buildup | ds2_seq16 buildup: 0.15 |

So `dsr_seq10` and `dsr_seq11` are re-recorded copies too (they were "variants" above), and `dsr_seq04` is
dsr_seq02's core 1 with a re-recorded Creepy 03 chase. Remake layers with no match: `dsr_seq02`, `dsr_seq08`,
`dsr_seq16`, `dsr_seq20`, `dsr_seq22`.

## Done 17-12 (approved by the user)

- **Removed:** 23 layers (`mus_tension`, `mus_chase`, `mus_creepy`, `mus_ds1_seq03`, `_seq04`, `_seq07`,
  `mus_ds2_upside_down`, `_processing_facility_ambient` / `_chase`, `mus_plaza_combat`, `mus_dsr_seq01`, `03`, `04`, `06`, `10`,
  `11`, `13`, `14`, `17`, `21`, `23`, `24` and `mus_dsr_valor`). `mus_engineering_deck` keeps Decon Room and Post Tentacle
  Attack. `mus_mixed` keeps Brute.
- **Published:** the 22 layers kept for these groups, so the stream has the same music as before. The notes of each say what it
  replaced.
- **Full length back in:** `mus_ds1_refueling_chamber` core 1 is the full 2:28 Refueling Chamber file (it had the 2:26
  Hunting Ground copy).
- **Backup** of every layer and the project's JSON from before: `C:\Users\Admin\workspace\AutoAmb-backups\2026-12-17-ds-music`.
- **One loop:** every doubled stem in a music layer is trimmed to one loop. Its trim end is set so it ends one loop plus the
  layer's loop crossfade (0.05 s) in. That way the crossfade overlaps the same audio as the next start, and the join is
  seamless. Each stem uses its own measured loop, to the sample: the match at its own loop is 0.9–1.0, and 15 ms either side
  it drops to about 0. Stems of one layer whose loops differ drift apart by that much each time round. Listen to those
  first, the ones over 100 ms most of all. A big difference may mean one stem's loop was measured wrong.

| Layer | Loop | Stems differ by | |
|---|---|---|---|
| `mus_brute_fight` | 117.273 s | 0 ms |  |
| `mus_cassini_towers` | 119.925–119.987 s | 62 ms |  |
| `mus_church` | 120.667 s | 0 ms |  |
| `mus_cryo_morgue` | 124.273–124.385 s | 112 ms |  |
| `mus_ds1_outer_decon_room` | 86.000 s | 0 ms |  |
| `mus_ds1_refueling_chamber` | 148.200 s | 0 ms | left as is: core1 |
| `mus_ds1_seq05` | 119.996–120.003 s | 7 ms |  |
| `mus_ds1_seq06` | 127.732–127.765 s | 33 ms |  |
| `mus_ds1_seq08` | 129.103–130.019 s | 915 ms |  |
| `mus_ds1_seq09` | 135.689–135.701 s | 12 ms |  |
| `mus_ds1_seq17` | 60.933–60.988 s | 55 ms |  |
| `mus_ds1_seq18` | 46.633–46.701 s | 68 ms |  |
| `mus_ds1_seq19` | 59.952–60.000 s | 48 ms |  |
| `mus_ds2_seq03` | 127.656–127.750 s | 94 ms |  |
| `mus_ds2_seq04` | 121.789–121.875 s | 86 ms |  |
| `mus_ds2_seq05` | 57.500–115.000 s | 0 ms |  |
| `mus_ds2_seq06` | 120.000 s | 0 ms |  |
| `mus_ds2_seq07` | 121.983–122.000 s | 17 ms |  |
| `mus_ds2_seq08` | 124.519–124.750 s | 231 ms |  |
| `mus_ds2_seq09` | 123.429 s | 0 ms |  |
| `mus_ds2_seq10` | 121.637 s | 0 ms |  |
| `mus_ds2_seq12` | 121.434–121.500 s | 66 ms |  |
| `mus_ds2_seq14` | 125.741–125.750 s | 9 ms |  |
| `mus_ds2_seq15` | 123.997 s | 0 ms |  |
| `mus_ds2_seq16` | 119.972–119.988 s | 16 ms |  |
| `mus_ds2_seq20` | 126.600 s | 0 ms |  |
| `mus_ds2_seq21` | 122.000 s | 0 ms |  |
| `mus_ds2_seq23` | 118.000 s | 0 ms |  |
| `mus_ds2_seq24` | 40.898 s | 0 ms |  |
| `mus_ds2_tripod_boss` | 63.000 s | 0 ms |  |
| `mus_ds2_ubermorph` | 118.854–118.889 s | 35 ms |  |
| `mus_ds3_aft_station_shuttle_bay` | 117.333–118.108 s | 775 ms |  |
| `mus_ds3_cradle_ops` | 59.943–59.999 s | 56 ms |  |
| `mus_ds3_moon` | 155.471 s | 0 ms |  |
| `mus_ds3_seq03` | 121.122–121.125 s | 3 ms |  |
| `mus_ds3_seq10` | 121.600 s | 0 ms |  |
| `mus_ds3_seq11` | 120.000 s | 0 ms |  |
| `mus_ds3_seq12` | 120.000 s | 0 ms |  |
| `mus_ds3_seq13` | 178.001 s | 0 ms |  |
| `mus_ds3_seq19` | 143.622 s | 0 ms |  |
| `mus_ds3_specimen_roof` | 130.286 s | 0 ms |  |
| `mus_ds3_the_machine` | 121.845–121.847 s | 1 ms |  |
| `mus_ds3_the_nexus` | 124.588 s | 0 ms |  |
| `mus_dsr_seq02` | 126.729–126.742 s | 13 ms |  |
| `mus_dsr_seq08` | 113.948–113.990 s | 42 ms |  |
| `mus_dsr_seq16` | 127.678–127.682 s | 5 ms |  |
| `mus_dsr_seq20` | 121.885–121.935 s | 50 ms |  |
| `mus_dsr_seq22` | 254.415–254.535 s | 120 ms |  |
| `mus_government_sector` | 104.727 s | 0 ms |  |
| `mus_halo_jump` | 148.286 s | 0 ms |  |
| `mus_hospital_escape` | 119.711–119.736 s | 24 ms |  |
| `mus_maintenance_room` | 124.666 s | 0 ms |  |
| `mus_seq02` | 118.610–120.000 s | 1390 ms |  |
| `mus_solar_array` | 127.500 s | 0 ms |  |
| `mus_titan_elementary` | 119.543–119.982 s | 439 ms |  |
| `mus_titan_heights` | 120.364–120.376 s | 12 ms |  |
| `mus_tormentor_run` | 61.875 s | 0 ms |  |

## 18-12: the joins

The first trims started each stem at 0. Most uploads fade in over their first 1–3 s (up to ~20 s), so every
repeat replayed that fade-in, and the join dipped 10 dB to near silence for a moment. The engine itself adds
only the layer's 50 ms linear crossfade at the exact loop point; it adds no distance echo and nothing else.
Each stem now loops from a point past the fade-in, the same point for every stem of a layer (so they stay in
line): `trimStart` = that point, `trimEnd` set so the stem ends one loop + 0.05 s later. Checked with the join's maths
against the uninterrupted audio: the level through the join is within ~0.6 dB, where it had dipped 10–130 dB.
A few stems have a second pass a little quieter than the first (cryo_morgue buildup 0.7 dB, ds2_seq23 core 1
1.7 dB, government_sector core 2 1.0 dB, seq02 core 1 1.5 dB): a small level step at their join.

| Layer | Loop starts at | |
|---|---|---|
| `mus_brute_fight` | 0.50 s (a fade-in under 250 ms) |  |
| `mus_cassini_towers` | 1.00 s |  |
| `mus_church` | 2.00 s |  |
| `mus_cryo_morgue` | 2.75 s | buildup: second pass quieter by 0.7 dB (a small step at the join) |
| `mus_ds1_outer_decon_room` | 3.00 s |  |
| `mus_ds1_refueling_chamber` | 6.25 s |  |
| `mus_ds1_seq05` | 2.00 s |  |
| `mus_ds1_seq06` | 9.00 s |  |
| `mus_ds1_seq08` | 1.00 s |  |
| `mus_ds1_seq09` | 4.25 s |  |
| `mus_ds1_seq17` | 2.25 s |  |
| `mus_ds1_seq18` | 1.00 s |  |
| `mus_ds1_seq19` | 2.50 s |  |
| `mus_ds2_seq03` | 2.75 s |  |
| `mus_ds2_seq04` | 19.75 s |  |
| `mus_ds2_seq05` | 12.25 s |  |
| `mus_ds2_seq06` | 1.50 s |  |
| `mus_ds2_seq07` | 1.75 s |  |
| `mus_ds2_seq08` | 2.50 s |  |
| `mus_ds2_seq09` | 0.50 s |  |
| `mus_ds2_seq10` | 3.25 s |  |
| `mus_ds2_seq12` | 4.00 s |  |
| `mus_ds2_seq14` | 4.00 s |  |
| `mus_ds2_seq15` | 5.25 s |  |
| `mus_ds2_seq16` | 2.00 s |  |
| `mus_ds2_seq20` | 0.50 s (a fade-in under 250 ms) |  |
| `mus_ds2_seq21` | 5.25 s |  |
| `mus_ds2_seq23` | 4.25 s | core1: second pass quieter by 1.7 dB (a small step at the join) |
| `mus_ds2_seq24` | 0.50 s (a fade-in under 250 ms) |  |
| `mus_ds2_tripod_boss` | 0.50 s |  |
| `mus_ds2_ubermorph` | 0.50 s (a fade-in under 250 ms) |  |
| `mus_ds3_aft_station_shuttle_bay` | from the start |  |
| `mus_ds3_cradle_ops` | 2.25 s |  |
| `mus_ds3_moon` | from the start |  |
| `mus_ds3_seq03` | 1.75 s |  |
| `mus_ds3_seq10` | from the start |  |
| `mus_ds3_seq11` | from the start |  |
| `mus_ds3_seq12` | from the start |  |
| `mus_ds3_seq13` | 2.00 s |  |
| `mus_ds3_seq19` | 4.75 s |  |
| `mus_ds3_specimen_roof` | 2.25 s |  |
| `mus_ds3_the_machine` | from the start |  |
| `mus_ds3_the_nexus` | 2.75 s |  |
| `mus_dsr_seq02` | 2.25 s |  |
| `mus_dsr_seq08` | 2.75 s |  |
| `mus_dsr_seq16` | 1.75 s |  |
| `mus_dsr_seq20` | 2.75 s |  |
| `mus_dsr_seq22` | 1.50 s |  |
| `mus_government_sector` | 2.75 s | core2: second pass quieter by 1.0 dB (a small step at the join) |
| `mus_halo_jump` | 5.50 s |  |
| `mus_hospital_escape` | 2.75 s |  |
| `mus_maintenance_room` | 0.50 s |  |
| `mus_seq02` | 5.00 s | core1: second pass quieter by 1.5 dB (a small step at the join) |
| `mus_solar_array` | 4.50 s |  |
| `mus_titan_elementary` | 2.00 s |  |
| `mus_titan_heights` | 3.00 s |  |
| `mus_tormentor_run` | 15.00 s |  |

### The four with a level step (18-12)

The step wasn't between passes. Each of these files has a level change partway into the piece (the uploader's
processing): the passes differ by 1–1.7 dB before it and match after. These layers now loop from where the passes
match, so the join is level (all 16 stems within 0.5 dB): `mus_ds2_seq23` from 105 s, `mus_seq02` from 96 s,
`mus_government_sector` from 58.5 s, `mus_cryo_morgue` from 70 s. If the change is in the first pass (likely),
the loops don't contain it. If it's in the second, each loop has one gentle step: ds2_seq23 core 1 at 1:13 into
the loop (−1.4 dB), government_sector core 2 at 1:42 (−0.8 dB), seq02 core 1 and cryo_morgue buildup ~1 s before
the join. Then a gain fix on that stretch (the Studio's Fix → level change) would even it out.

## Stems out of line, and zero gravity (18-12)

Some uploads of one piece are offset against each other: each upload has its own lead-in. Found by taking a stem
out of the premixed "Ambient" (cores) or "Peak" (chase) upload and finding the other stem in what is left:

- `mus_ds1_seq18`: the buildup's music comes 0.49 s earlier in its file than the chase layer's (both in Peak; the
  upload lengths differ by the same amount). The cores line up with each other (Ambient). Cores against chase: no
  mix has both; the upload lengths put the buildup 0.48 s early and the layer level with the cores. Now: buildup
  starts at 1.01 s, the others at 1.50 s.
- `mus_ds2_seq05`: core 1 is 3.42 s early against core 2 (Ambient), and the chase layer is 0.31 s late against the
  buildup (Peak). Core 1 also loops every 57.5 s like the rest (the 115 s was two loops). Now: core 1 starts at
  12.58 s (past its 12 s fade-in), core 2 and the buildup at 16 s, the layer at 16.31 s, all a 57.5 s loop. Cores
  against chase: not known (no mix has both, and the lengths don't tell), left as the uploads have it.
- `mus_ds1_zero_gravity`: the chase layer was the OST upload (a 253 s loop and part of another); the other three were
  the game's own loop files (Zgair 01, 02, 04). Zgair 03 is the same chase layer, so the layer uses it now: four
  seamless 253 s loops, no trims. Core 1's last ~15 s fade out in both copies (the music, not the file).

All joins within 0.6 dB. The Studio now gives a note, not a warning, for a stem that starts at a different point.

## The seams (18-12, later)

The joins sounded wrong because each upload joins its two passes a little differently, so the stems of one piece
loop 5–120 ms apart (seq18 core 2: 68 ms short; cryo core 1: 112 ms; titan_elementary core 2: 440 ms). Every stem
restarts with the longest, so a shorter one jumped back by that much at each join. The level check missed it.
About 25 live layers had at least one such stem; most were drones where it hid.

- **Engine (commit 39ae22d):** a stem up to 0.5% shorter than the longest now plays that much slower (at most ~9 cents,
  unheard) so all end together. Every flagged join now meets its own start within 0.5 ms.
- **`mus_ds1_refueling_chamber`:** the 17-12 "full length core 1" was wrong: Ch03 Hunting Ground 01–04 are the game's
  own loops of this piece (core 1, core 2, buildup, chase layer), 148.2 s each, in line with each other (all at the
  same point in the Ambient / Peak mixes). The OST core 1 upload is one pass with a fade-in, so it could not loop.
  The layer now uses the four game files, no trims.
- **Game loop files (refueling, zero gravity):** crossfade 0.01. They join end to start, so the usual 0.05 overlap
  would drop 50 ms of music per join; 10 ms removes the small click Hunting Ground 01 and Zgair 02 have there.
- **`mus_ds2_seq09`:** core 1 was 27 ms late against core 2 (Ambient mix); fixed. The chase uploads are 9.8 s longer
  than the core ones and no mix has both, so where the chase pair sits against the cores is for the ear: clips in
  `C:\Users\Admin\Music\AutoAmb listening` (A: as now, B: chase 9.8 s later).
- **`mus_ds2_seq09`, settled:** the removed "Chase 05-01..04" are the game's own loops of this piece (core 1, core 2,
  buildup, chase layer), 123.43 s each, all at the same point in both mixes. Against them the OST core uploads ran
  about 0.2 s behind the chase ones. The layer now uses the four game files, no trims, crossfade 0.01.
  Other live layers with a game-file twin (the removed Tension / Chase / Creepy / Engineering Deck sets, table above)
  could switch the same way.

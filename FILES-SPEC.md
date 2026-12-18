# Quiet points, loops and per-file settings (ideas, draft 1, 2026-12-07)

Ideas for review; parts are built (see "Built (2026-12-08)" after the answers). They come from the user's notes of 2026-12-06 and 2026-12-07:
- start and stop long files at quiet points;
- fades that follow volume thresholds;
- help getting files to loop: built-in fades, fades at both ends;
- settings for one file, e.g. a short fade-out for one breath.

## 1. What exists to build on

- The Studio already measures each file's quiet ends (`/api/waveform`): `head` and `tail` are the seconds more
  than 12 dB under the file's typical level, and `silentHead` / `silentTail` the seconds under −60 dBFS.
- The renderer can start a file part-way in. It does this today for sounds carried across chunks (an `offset`
  trimmed sample-exactly), so "start inside the file" is a small step.
- Plans are stateless: what plays at time T comes from (seed, T). Anything here must keep that: decisions come
  from the file's measured shape and seeded rolls, never from what happened earlier.

## 2. Quiet regions: one analysis, many uses

Measure each file once, cached by its fingerprint. The result is a list of **quiet regions**: stretches where the
level stays under a threshold for at least a minimum time.

- **Threshold:** relative to the file's own typical level (e.g. 12 dB under its median), or an absolute level.
  It's a layer setting, because the same file can be "quiet enough" in a bed and not in a one-shot.
- **Minimum length (e.g. 1 s):** this is what skips the short gaps between words in speech.
- **Loops:** a "loops" tick joins the file's end to its start, so a quiet stretch across the loop seam counts as
  one region.
- **In the Studio:** quiet regions are shaded on the Library's scrub bar and in the set's file list, so you see
  where a file could start or end.

Shipped to the phone in the pack, so the phone needs no analysis.

## 3. Coming in and leaving at quiet points (`mus_pensive`, `crazy`)

New layer settings, used only when the **layer** comes in or leaves (as the user asked), never when a set
switches or a file ends while the layer plays on:

- **`enter: "quiet"`:** the layer's first sound starts inside a quiet region, at a seeded pick among the file's
  regions, and fades in across it. `crazy` then never begins mid-scream.
- **`leave: "quiet"`:** when the director retires the layer at time T, the playing file stops at the nearest
  quiet region inside a window around T, fading out across it. This is how `mus_pensive` would only stop in one of
  its low points.
  - **Window:** e.g. up to 30 s before T and up to 15 s after.
  - **No region in the window:** it fades as now.
  - **Lanes:** going earlier keeps them tidy. Going later briefly overlaps the next layer in the lane, which is
    fine for slow layers.
- **Stateless:** the stop point depends only on the planned file and T, which are both stateless already.

The hard parts, to decide when building:
- **Leaving late:** a layer that leaves after T overlaps whatever the lane picks next. Fine for slow layers, but
  tag limits may briefly be exceeded. Proposal: earlier is preferred, and later only within the crossfade the lane
  already allows.
- **Stems:** the quiet regions of the *mix* of the four stems at their current levels are what count. Measure
  them per piece, at each stem-level point.

## 4. Fades that follow a volume threshold

A layer or set option: a fade-out (or fade-in) **snaps to the file's own level**.
- Instead of a fixed 3 s fade from wherever the cut falls, the engine fades over the stretch where the file is
  already falling, ending where it drops under the threshold.
- This shares the quiet-region analysis. It mainly helps cuts (`onCut: ease`) and retirements land at natural
  moments.

## 5. Help getting files to loop

What makes a loop audible today: a file that fades out at its end and in at its start (built-in fades) dips at
the seam, and the Library already warns "loops with a 1.2 s dip".

Options, simplest first:
1. **Auto loop crossfade:** for a held loop, set the crossfade to the file's own `head + tail`, so the built-in
   fade-out and fade-in overlap and the dip fills in. Per file, from its measurements.
2. **Trim:** drop the silent head and tail (under −60 dBFS) before looping. Per file; no change to the file on
   disk.
3. **Loop points:** a start and end inside the file to loop between (picked in the Studio on the scrub bar, with
   a "listen to the seam" button that plays the 4 s around the join).
4. **Seam check:** the Studio plays the seam and shows a level graph across it, for files the layer loops.

## 6. Settings for one file

Several ideas need a setting for one file, not the layer: a trim, loop points, a fade-out (the sharp breath
`hlmt01_05`), a gain trim, or "never start here". Two places they could live:
- **A.** In the project's `files.json` (now path → fingerprint), as path → `{ id, trim, loop, fadeOut, gain }`.
  These are facts about the file, used by every layer that plays it.
- **B.** In each layer, under its set (`"files": [ "a.ogg", { "path": "b.ogg", "fadeOut": 0.2 } ]`), when the same
  file should behave differently in different layers.

Proposal: **A** for trims, loop points and gain (the file's own facts), and **B** only if a real case needs it.

## 7. Questions for the user

1. **Leaving at a quiet point:** may a layer leave *after* the director's retirement time (a brief overlap with
   the next layer in its lane), or only before?
2. **Per-file settings:** in the project-wide file list (A), in each layer (B), or both?
3. **Loops:** which comes first: auto crossfade from the file's built-in fades (1), trims (2), or picked loop
   points (3)?
4. **Threshold:** set per layer, per set, or per file?

### Answers (user, 2026-12-07 and 2026-12-08)

1. **Leaving at a quiet point:** before, or a little after: earlier is preferred, later only within the overlap
   the lane already allows at a handover, so tag limits stay intact.
2. **Per-file settings:** per set, in each layer (built: `sets.<name>.fileSettings`).
3. **Loops:** auto crossfade from the file's built-in fades first. Trims are built (per-file settings).
4. **Threshold:** not asked; the default is per layer with a per-set override, like the other settings.

### Built (2026-12-08)

- **Quiet regions (§2):** level envelopes (RMS per 50 ms) measured once per file and cached by fingerprint
  (`cache/envelopes/<id>.json`); `quietRegions(envelope, { thresholdDb, minLength, loops })` in `src/utils/quiet.js`
  (default 12 dB under the median, 1 s). A loop-seam region is `[start, end]` with end past the file's length.
  `GET /api/quiet`; shaded on the Library's scrub bar. Not yet in the set's file list, and the threshold isn't a
  layer setting yet (it arrives with `enter` / `leave: "quiet"`).
- **Loop help, option 1 (§5):** `crossfade: "auto"` (layer or set): each file's crossfade is its own head + tail,
  faded over them. Measured fades travel in the layer's audio cache, so packs carry them.
- **Loop listen:** "▶ Loop" and "▶ Loop, auto crossfade" in the Library (`GET /api/listen/file?loop=`, from just before the join; `GET /api/seam` still gives the 4 s around it).
- Options 2–4 of §5 (trims are built as per-file settings), §3 and §4: not built.

### Built (2026-12-08, later)

`enter` / `leave: "quiet"` with `quiet: { below, minLength }`, and `fadeFollows` for leaves (see HANDOFF).
Not built: loop points, the seam graph, and snapping fades at always-on epoch joins or cuts.

## 8. Suggested order

1. Quiet-region analysis (cached by fingerprint, shown on the scrub bar).
2. Loop help: auto crossfade and trims, and the seam listen.
3. `enter` / `leave: "quiet"` for layers.
4. Threshold-following fades.
5. Per-file settings, as the cases arrive.

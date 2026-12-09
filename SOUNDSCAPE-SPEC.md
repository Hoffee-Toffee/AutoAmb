# Soundscape place: Listen, Rules and Streams in one (draft 1, 2026-12-09)

The user's ask (2026-12-09): merge Listen, Streams and Rules into one place with the Layer place's shape (two
sidebars, a main view in the middle). The middle shows either what Listen shows now, or what the stream would
look like right now if the current state were live, lining up exactly with the live stream when they match. It
can go full screen, and a mock YouTube UI can be toggled over the picture to judge what covers what (banner and
bar placement).

Status: built 2026-12-09 (see HANDOFF.md). The user answered section 8: Layer stays separate; the picture may be approximate (with a badge); the forecast can be a middle view; all overlays, default none; streams start on the keyframe grid.

## 1. Places after the merge

- **Layer** (unchanged): one layer's sets, response and inspector.
- **Soundscape** (new; replaces Listen, Rules and Streams): the whole mix, its rules, and its streams.
- The header's place switch becomes Layer | Soundscape. Marks and the Library stay drawers.

## 2. Layout

```
┌ header: project ▾ · Layer | Soundscape · version (Saved / Draft) · LIVE badge ─────────────────────┐
├ left (220) ─────┬ middle ─────────────────────────────────────────────────┬ right (340) ──────────┤
│ Go to           │ [Timeline | Picture]   stream: main ▾   ⛶ full screen   │ inspector for the     │
│  now · mark ·   │                                                         │ selection:            │
│  next cut/high  │  Timeline: Listen as it is today (lanes, global curve,  │  · a sound (details)  │
│  time…          │   highs, cuts, joins, marks), plus zoom out to hours    │  · a layer (summary,  │
│ Director        │   (the Rules forecast)                                  │    open in Layer)     │
│ Tags            │  Picture: the stream's frame at the playhead,           │  · director settings  │
│  music, necro…  │   16:9, with a thin intensity strip and playhead below  │  · a tag's rules      │
│ Streams         │                                                         │  · a stream: visuals, │
│  main · debug   │                                                         │    bar, YouTube copy, │
│ Layers (in view)│                                                         │    Start/Stop, log    │
│  solo / mute    │                                                         │  · Why (for a time)   │
├─────────────────┴─────────────────────────────────────────────────────────┴───────────────────────┤
│ transport (as now): play from the playhead, version, seed, loudness                                │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **One playhead** for both views. Switching Timeline ↔ Picture keeps the time and the audio playing.
- **Left** is a navigator: where to go in time, and what to select. Selecting puts its editor in the right
  sidebar. Selecting a stream also switches the middle to Picture for that stream.
- **Rules** move out of their own place: director settings, tags and project defaults are right-sidebar editors.
  The forecast (next hours) becomes the Timeline zoomed out, and each tag member's share of time is listed in
  that tag's editor.
- **Streams' cards** become the stream editor in the right sidebar (status, Start / Stop when built, Preview
  30 s, visuals, YouTube title and description with Copy, log).
- Both sidebars collapse (as the Layer place's do) to give the middle more room.

## 3. The Picture view

### 3.1 What it shows

- **Main (loop) streams:** the picture at wall time T is frame `(T mod L)` of the cached loop (L = `visuals.loop`,
  120 s for deadspace). The Studio plays that same cached `loop-<hash>.mp4` in a video element, seeked to
  `T mod L` and kept in step with the transport clock (re-seek if it drifts more than a frame). It is the encoded
  file the stream sends, so bar text, fog and motion are the real pixels.
- **Debug (segment) streams:** not built (STREAM-SPEC step 7). The view says so and shows the background.
- Below the picture: a thin strip with the global intensity, highs and cuts, and the playhead, so time context
  stays without the full timeline.

### 3.2 Matching the live stream exactly

- **The offset today:** a stream starts the loop at the keyframe at or before `T mod L` (keyframes every 2 s), so
  a live picture runs 0–2 s behind `T mod L`, by an amount fixed per run.
- **Proposed fix (small):** start every stream on the keyframe grid (wait until `T mod 2 = 0`, at most 2 s,
  before starting). Then live is exactly `T mod L`, with no per-run offset, and the Studio needs nothing from the
  running stream to line up.
- **A "matches live" badge** above the picture:
  - *Live, same:* the draft's visuals hash (the loop cache key) and sound version equal the running stream's
    (from its `status.json`). The picture and audio here are what viewers get at this moment.
  - *Live, differs:* names what differs (visuals / sound) and offers "Show live" (the running version) beside the
    draft.
  - *Not live:* "what a stream started now would show".
- Audio is already the same by construction (one seed, one T). The badge only has to compare versions.

### 3.3 Before the loop is built

The loop takes about 6 min to build here (x264 medium), so an edit to visuals can't show exactly at once.
Options (question 2):

- **A. Approximation (recommended):** the browser draws the picture from `stream.json` with the same maths
  (`phaseAt`, pan / zoom / drift / breathe, bar text timing). It is marked "approximate" until the exact loop for
  this hash is cached, then switches to the real file. Edits to visuals show at once.
- **B. Exact only:** a "Build picture" button. Until built, the last built loop shows with "out of date".

### 3.4 Full screen

- A ⛶ button (and `F`) puts the middle view in full screen (browser Fullscreen API). The picture fills the
  screen at 16:9, letterboxed. Audio keeps playing; `Space` plays / stops; `Esc` exits.
- The Timeline can go full screen too (for long listening sessions).
- Sizes to view at, in or out of full screen: Fit, 100 % (1920×1080 pixels), and the thumbnail sizes in 3.5.

## 4. The mock YouTube UI

A toggle over the Picture ("YouTube overlay ▾") with generic shapes (no logos), drawn as boxes and gradients at
measured sizes. It is a placement aid, not a pixel copy. The sizes live in one small JSON file
(`studio/src/model/ytOverlay.json`) to be corrected by hand when YouTube changes.

- **Desktop, controls shown** (hover or paused): the bottom gradient with the progress bar and control row (red
  LIVE pill, volume, settings, full screen), and the top gradient with the title (the stream's own title from
  `stream.json`) and the channel.
- **Desktop, controls hidden:** nothing over the picture (the normal viewing state).
- **Mobile player:** the centre play / pause cluster and the bottom bar.
- **Thumbnails:** the picture scaled to feed sizes (around 360×202 and 168×94) with the LIVE badge, to check
  that the bar and its text still read when small.
- **Safe area:** an outline of the region none of the mocks cover, with the bottom bar's rectangle drawn on top,
  so an overlap shows at a glance (and as a check: "bar overlaps the controls by N px").

## 5. Server

- `GET /api/streams/<stream>/loop`: the cached loop file for the current visuals (404 if not built), with its
  hash; `POST /api/streams/<stream>/build-loop` runs the build as a job.
- `GET /api/streams/<stream>/live`: the running stream's status (start, visuals hash, sound version), or
  "not live".
- The draft's visuals hash: the same key `loop.js` uses for its cache.

## 6. What changes for current users

- Listen, Rules and Streams links (and the saved place in localStorage) map to Soundscape with the matching
  selection: Listen → Timeline, Rules → Director selected, Streams → main stream selected, Picture.
- Nothing in the engine or the director changes, apart from the start-on-the-grid fix in 3.2 (stream.js only).

## 7. Build order

1. The Soundscape place shell: sidebars, the Timeline (Listen moved in as is), selection → right sidebar.
2. Rules and Streams editors moved into the right sidebar; the old places removed (with the link mapping).
3. Picture view: the cached loop at `T mod L`, synced to the transport; the intensity strip; full screen.
4. Start on the keyframe grid (stream.js) and the "matches live" badge.
5. The YouTube overlay and the safe-area check.
6. The approximation (3.3 A), if chosen.

## 8. Questions for the user

1. **Scope:** merge Listen, Rules and Streams into one Soundscape place and keep Layer separate (recommended),
   or fold Layer in too (left sidebar's layer list opens it in the middle)?
2. **Before a loop is built:** a browser approximation that updates at once, marked "approximate"
   (recommended), or exact only, with a "Build picture" button?
3. **The forecast:** the Timeline zoomed out to hours (recommended), or a third middle view?
4. **Overlay variants:** desktop controls, mobile, thumbnails and the safe area (recommended), or fewer?
5. **Start on the keyframe grid** so live lines up exactly with `T mod L` (recommended): streams then start up to
   2 s later than asked.

# Streaming and visuals (draft 1, 2026-12-09)

A design for the stream's picture, for running several projects, and for going live from the Studio. It builds on
`audits/2026-12-09-streaming-audit.md` (what exists, the gaps, the constraints).

**Built (2026-12-09), with nothing streamed:**
- **Step 1:** `npm run stream-bench`; the dev box's numbers are in 1.3.
- **Step 2:** `stream.json` and its schema, the migration (`npm run migrate-stream`; deadspace moved), the loop
  cache, the start phase (by a rotated remux: `-ss` and `-stream_loop` don't work together with stream copy, see
  1.4), and the dry run (null output, or a file with `--minutes`). Not run: the 3-hour soak; a 60 s drift check
  is in the tests.
- **Step 3:** background layers with pan, zoom, drift and breathe; the three bar text modes with a bundled font
  (DejaVu Sans Bold, `assets/fonts/`); the checks (3); tests for seamless joins and periods; a 2-minute render of
  deadspace (two layers, rotating text).
- **Scaffolding, marked as not built in the code and the UI:** the Streams place (cards, a working Preview 30 s,
  copyable YouTube fields, the visuals read-only; Start / Stop disabled and 501 on the server), the project menu
  (switching not built; New project works), `GET /api/streams` and `/api/projects`, the secrets path helper
  (reads no key), and the debug panel's signature (step 7). HANDOFF.md lists the details.

**The user's goals:** keep it relatively simple; a layered, animated background; a bottom bar with text, perhaps
scrolling; several projects in the Studio, with creating them and going live; YouTube settings such as the title,
with stream keys added later; and maybe extra visuals for debug streams, like the Studio's director view.

**Principles.**
1. **The picture follows the audio's rule:** what's on screen at time T comes from (config, T) alone. A restart
   shows the same thing a running stream would.
2. **Work is done ahead, not live.** The picture is built from layers that are still, periodic or stepped
   (section 1). All of them are known ahead, so they're rendered before they're needed, like the audio chunks.
   Live work, if any, is small and optional.
3. **The design doesn't depend on one machine.** The i5-7200U dev box is not where streams will finally run. A
   cheap mode still runs well on a weak box like it, and each feature says which tier it needs.
4. **Runs without keys.** With no stream key, every stream still starts and writes to a file or a dry run.
5. **Secrets never enter the repo or a project folder.**

## 1. The picture: layers rendered ahead

### 1.1 Three kinds of layer

Every piece on screen is one of three kinds. All three are known ahead, because each is a function of time:

| Kind | Changes | Examples | Rendered |
|---|---|---|---|
| **still** | never | logo, bar, a plain background | once |
| **periodic** | repeats with a period that divides the loop | pan, zoom, drift, breathing, gear, ticker, rotating lines | once, as a seamless loop |
| **stepped** | every `step` seconds (5, 10, 15, 20 …), from (config, T) | debug graph and lanes, "now playing", a clock to the minute | ahead, one piece per step |

**Truly live** content, meaning anything not known from (config, T), is only the streamer's own stats (render
speed, underruns). It isn't needed on screen: the debug view shows those "as of render time", up to a buffer
behind, and the Studio card shows them live.

Steps line up with the 15 s audio chunk grid (a step of 5, 15 or 30 s, or 20 s with its own grid), so video
pieces are rendered in the same render-ahead loop as the audio, from the same T.

### 1.2 Two ways to put it together

- **Loop mode (stills + periodic only).** All of it is pre-encoded into one seamless loop and **stream-copied**,
  as today but longer. Live cost is a remux: ~2–5 % of a core. The loop builds once and is cached (below).
- **Segment mode (adds stepped layers).** The streamer renders **video segments ahead**, in step with the audio
  chunks. Each segment is a short H.264 piece for [T, T + chunk): the periodic loop at its phase, with that
  step's stepped layers (PNG stills) overlaid. The encoder takes the segments in order and copies them; audio
  still arrives as PCM and gets the limiter and AAC as now.
  - **Feeding:** Node writes the segments as MPEG-TS, each starting on a keyframe with continuous timestamps,
    into a named pipe (`\.\pipe\autoamb-video-<id>` on Windows, a FIFO on Linux). FFmpeg reads it as its video
    input. This also replaces `-stream_loop`: loop mode can use the same feeder if the long-run test (step 2)
    shows drift.
  - **Cost:** every second of video is encoded once, but ahead and buffered, so slow moments are absorbed. It
    needs an average encode speed above real time, alongside the audio. A segment whose picture is mostly still
    (a still background with a debug panel that changes every 10 s) encodes very fast, since x264 skips unchanged
    blocks.
  - **Stateless:** segment i comes from (config, T), like chunk i. A restart renders from now.

**Rejected or kept for later:**
- **A live overlay on the loop (drawtext with a reloaded text file).** It forces a decode and a full re-encode of
  every frame in real time. It costs the same as encoding live, with none of the buffering. It's kept only as an
  optional extra for a strong box.
- **A browser source (headless Chrome, captured).** Chrome rendering, capture and encode come to about 1.5+ cores,
  and it adds a second runtime to keep alive for days. Its only pull is reusing the Studio's React charts, and a
  small SVG drawn in Node covers that (2.3).
- **Fully live encoding:** not needed, since nothing on screen is truly live.

### 1.3 Cost tiers

The figures were estimates; step 1 measured the dev box (below). The streaming machine is still to measure.

| What | Weak box (i5-7200U class: 2 cores, iGPU) | Stronger box (4+ modern cores, or a working QSV / NVENC) |
|---|---|---|
| Normal stream, loop mode, 1080p30 animated background + periodic bar text | **yes:** ~0 live CPU; loop build ~6 min (measured), cached | yes |
| Debug stream, segment mode, 720p15, still background + debug panel stepping every 10 s | **yes:** measured 1.5–1.6x with the audio running | yes, with an animated background too |
| Normal stream, segment mode, 1080p30 animated background + stepped text ("now playing", clock) | **no:** measured 0.26x with the audio (0.41x alone); 720p 0.76x; QSV only ~10 % faster | yes: x264 veryfast ahead, or a hardware encoder, with a cheaper picture graph |
| Live overlay of truly live stats | no | optional |

**Measured on the dev box (i5-7200U, 2 cores / 4 threads, HD 620; `npm run stream-bench`, 2026-12-09).** Speed is
seconds of output per second of wall time; above 1x keeps up. Video cases are 15 s segments drawn with the loop
builder's own graph (layers, bar, text, gear) and encoded; "with audio" runs 2 audio workers at the same time.

| Measured | x264 veryfast | h264_qsv |
|---|---|---|
| Audio chunks (deadspace), 1 worker / 2 workers | 2.1x / 2.9x | |
| 720p15, still background + panel: alone / with audio | 2.0x / 1.6x | 2.1x / 1.5x |
| 720p15, animated (deadspace's two layers): alone / with audio | 1.2x / 0.76x | 1.4x / 0.87x |
| 1080p30, animated: alone / with audio | 0.41x / 0.26x | 0.44x / 0.28x |
| Loop build, 120 s at 1080p30 (x264 medium, cached after) | ~6 min (363 s), 40 MB | |

What this says:
- **Loop mode** (the default) is fine on this box: the audio renders at 2.9x with 2 workers and the video is a
  copy. A 2-minute file render of deadspace ran with no underruns.
- **The picture, not the encoder, is the cost.** QSV works here but gains only ~10 %: drawing the frames (per-frame
  rescale for zoom, crops, overlays, alpha) dominates. A faster segment mode needs a cheaper picture (fewer
  per-frame filters, or decoding the cached loop and overlaying only the stepped PNG), not just a hardware encoder.
- **Segment mode with an animated background** doesn't keep up here, even at 720p15 with the audio running
  (0.76–0.87x). The debug stream's **still background + panel** does (1.5–1.6x), and a truly still frame would
  encode faster than this measure, which still draws the bar's animated gear every frame.
- The tier table above holds: row 2 yes (with ~50 % headroom), row 3 no on this box at either size.

The **cheap mode** is loop mode, and it's the default for normal streams. A stream's `mode` setting chooses loop
or segment mode, and the Studio warns when the measured encode speed can't sustain segment mode ("segments
render at 0.8× real time; use loop mode, 720p or a hardware encoder").

### 1.4 Details that apply to both

- **Start phase:** the loop is entered at `T mod L`, so a restarted stream is where a running one would be. In
  loop mode that's `-ss` on the looped input, snapped back to a keyframe (one every 2 s). Step 2 checks that `-ss`
  and `-stream_loop` work together; phase 0 is the acceptable fallback. In segment mode it's exact.
  - *Measured (step 2):* they don't. With stream copy, every pass restarted at the seek point and the muxer
    rewrote non-monotonic timestamps. Built instead: at start, a remux (stream copy, about a second) of the
    loop from the keyframe at or before `T mod L` to the end, then the start up to it; that file is still a
    seamless loop and is repeated as before.
- **Loop cache:** the loop is cached by a hash of its inputs (asset files, the visuals config, bar text, the
  builder's version) in `out/stream/<project>/loop-<hash>.mp4`. A restart with nothing changed starts at once.
  Today the loop is rebuilt on every start.
- **Bitrate:** a slow pan over a detailed image needs more bits than a still, and 2500k at 1080p is already below
  YouTube's advice. Animated loops default to 4500k (YouTube's lower bound for 1080p30), or to 720p at 2500k if the
  upload can't carry that.
- **Long-run risk:** `-stream_loop` with stream copy is tested only for 13 s. Step 2 runs it for 3 hours; if it
  drifts, loop mode switches to the segment feeder.
  - *Done so far:* a 60 s check in the tests (four passes of a rotated 15 s loop: video timestamps step evenly
    and end with the audio). The 3-hour soak is still to run: `npm run stream -- --minutes 180` with no key
    (a real-time dry run to `out/stream/<project>/main/dry-run.mkv`, about 4 GB for deadspace's loop), then
    check its timestamps as the test does.

## 2. What's on screen

### 2.1 Background layers (v1)

A **layer** is an image (jpg/png, with transparency for fog, dust or a vignette), or a short clip that already
loops seamlessly. Layers are drawn bottom to top. Each layer can have any of these motions, and each motion has a
`period` in seconds that must divide the loop length:

| Motion | What it does | How (build time) |
|---|---|---|
| `pan` | the view drifts over the image and back (a slow ellipse); the image is scaled up a little to have room | `crop` with x/y as functions of t |
| `zoom` | slow in-and-out between 1 and `amount` (e.g. 1.05) | `scale` evaluated per frame, then `crop` |
| `drift` | the layer slides across and wraps (for tileable fog or particles) | `overlay` with x/y as functions of t |
| `breathe` | opacity moves between two values | per-layer alpha (`geq` or `blend`); if too slow to build, rendered in Node like the gear |

All motion is a cosine or a wrap over its period, so it's seamless by construction. The builder turns the layer
list into one FFmpeg filter graph, plus the existing JS gear animation. **Later:** clips with their own speed,
particles drawn in Node, and visuals that follow the intensity. Those are stepped layers (the plan is known
ahead), so they fit segment mode on a stronger box.

### 2.2 The bottom bar (v1)

Kept as today: the yellow bar, the shared AutoAmb gear and title on the left (the same on every stream, from
`assets/`, not configurable per project). The right side gets a **text area** with three modes:

- **static:** one line.
- **ticker:** lines joined with a separator, scrolling right to left. The builder picks the speed nearest to
  "slow / medium / fast" at which one full pass divides the loop. Long text needs a long loop, and the Studio
  says so ("this text needs a 180 s loop").
- **rotate:** lines shown one at a time, each for `hold` seconds with a short fade. Lines × hold must divide the
  loop.

**Text sources (v1):** fixed lines, and `{project}` (the project's name). Text is drawn at build time with
`drawtext` and a font shipped in `assets/` (an open-licence font, so no Windows font paths in config).

**Later (stepped text, segment mode):** `{nowPlaying}` (layer names from the plan), `{clock}` (NZ time to the
minute), `{intensity}`. All are known ahead from (seed, T), so they're drawn into each step's PNG with no live
work. They aren't periodic, so they can't live in loop mode, and on a weak box that means a stronger machine, 720p,
or a hardware encoder (1.3).

### 2.3 The debug view (debug streams only)

A stepped layer: a panel over the right two-thirds of a 720p frame, a new picture every `step` seconds (default
10; 5 to 20 all work). The director is known ahead, so every panel is drawn ahead, not live:
- **Global intensity:** the curve for the last 10 min and the next 20 min, with a "now" line, and highs and cuts
  (✂) marked. It's computed by the same forecast code as Rules → Director (`/api/forecast`), so what is shown is
  what plays. The curve changes slowly, so it's computed once per chunk, and each step only moves the "now" line.
- **Active layers:** one row per lane, layer names on bars across the same time span, in their tag colours.
- **Status line:** seed, NZ time, chunk; plus render speed, buffer and underruns "as of render" (a buffer behind).

**How it's made:**
- Node draws an SVG string per step and turns it into a PNG.
- The rasteriser is the FFmpeg build's librsvg (if `ffmpeg -decoders` lists svg) or `@resvg/resvg-js`.
- The segment renderer overlays the PNG on that segment's background and encodes the segment ahead (1.2).

**Weak box:** a still background with the panel (near-still frames, cheap to encode). **Stronger box:** the
project's animated loop behind it. **Later:** the Listen place's per-layer intensity lanes and the "why" text.

## 3. Config: a `stream.json` per project

The stream settings move out of `project.json` into **`<project>/stream.json`**, with its own schema. Its assets go
in **`<project>/stream/`**, and paths are relative to that folder. The reasons:
- `project.json` is engine config: it is compiled and copied into phone packs, which need none of this.
- A project can have several streams (normal and debug).
- The Studio's Streams place saves one file without touching the engine's.

```json
{
  "visuals": {
    "loop": 120,
    "layers": [
      { "file": "corridor.jpg", "pan": { "x": 40, "y": 12, "period": 120 }, "zoom": { "amount": 1.04, "period": 60 } },
      { "file": "fog.png", "drift": { "x": -1, "period": 120 }, "breathe": { "opacity": [0.25, 0.6], "period": 40 } }
    ],
    "bar": {
      "text": { "mode": "rotate", "hold": 20, "lines": ["{project}", "Generated live; it never repeats", "..."] }
    }
  },
  "render": { "bufferChunks": 4, "workers": 2 },
  "streams": {
    "main": {
      "kind": "normal", "mode": "loop",
      "size": [1920, 1080], "fps": 30, "videoBitrate": "4500k", "audioBitrate": "192k",
      "youtube": { "title": "...", "description": "...", "privacy": "unlisted", "category": "Music" }
    },
    "debug": {
      "kind": "debug", "mode": "segments", "step": 10, "background": "still",
      "size": [1280, 720], "fps": 15, "videoBitrate": "2000k", "encoder": "x264",
      "youtube": { "title": "... (debug)", "privacy": "private" }
    }
  }
}
```

- **`mode`:** `loop` (the cheap mode, the default) or `segments` (adds stepped layers, 1.2). `encoder`: `x264`,
  `qsv` or `nvenc`, used for segments. `background: "still"` uses the first layer's first frame instead of the
  animated loop.
- **Stream id** = `<project>/<stream>`, e.g. `deadspace/main`. Keys and status are kept under this id.
- **Fixes to the audit's quirks:**
  - `title` and `gear` go: the bar's logo is shared, so `stream.js` stops reading keys the schema rejects.
  - `background` becomes a layer file relative to the project, so the folder can be zipped and moved again.
  - `output` goes: a stream with no key writes to `out/stream/<project>/<stream>/` (section 5.4).
- **Migration:** a one-off script moves `projects/deadspace/project.json` `stream` into `stream.json` and copies
  `deadspace-background.jpg` into `projects/deadspace/stream/`. The loader accepts the old block, with a warning,
  for one release.
- **Checks:** a period that doesn't divide the loop, a missing file, or text too long for its mode. Each check
  suggests a fix ("period 45 → 40 or 60").

## 4. Several projects

**Where they live:** `projects/<name>/`, as now. A project is any folder there with a `project.json`.

**Server (smallest change):** the Studio server keeps one *current* project, but it can now change.
- `DIR` becomes a variable.
- `GET /api/projects` lists the folders.
- `POST /api/project` switches: it resets `state`, the library index and the caches, and writes `"project"` to
  `autoamb.local.json`. `defaultProjectDir()` already reads that, so the CLI follows the Studio's last choice.
- `--project` at boot still wins.
- Jobs already pass `AUTOAMB_PROJECT` to child processes, so packs and streams keep working unchanged.
- `src/config.js` stays as it is: each CLI run is one project.

**Studio:**
- A project menu in the header (name ▾) lists the projects, with "New project…".
- Switching with unsaved changes asks first: save, discard or cancel.
- Other open tabs notice the change on their next poll and reload.

**New project dialog:**
- **Name:** this sets the folder, e.g. "Alien Isolation" → `projects/alien-isolation`.
- **Library:** chosen from the names in `autoamb.local.json` `libraries`, or "Add a library…" (a name and a path,
  written to that file), or "own audio folder" (`<project>/audio`).
- **Start from:** "Empty" (the engine's defaults, no tags, no layers) or "Copy rules from <project>"
  (`project.json` director/render and `tags.json`, no layers).
- **Creates:** `project.json`, `tags.json`, an empty `layers/`, and a `stream.json` with one `main` stream (no
  layers, so a plain dark background, and the project name in the bar). Then it switches to the new project.

**`autoamb.local.json`** (per machine, already gitignored) holds `libraries`, `project` (the last one opened) and,
later, `autostart` (section 5.3). No secrets go in it: secrets live outside the repo (section 6.3).

## 5. Going live from the Studio

### 5.1 The Streams place

A fourth place, next to Layer, Listen and Rules. It has one card per stream in the current project. Every
project's live stream also shows in the header as a red "LIVE: deadspace/main" badge.

- **Status:** stopped · building visuals · buffering · live · reconnecting (attempt n) · error. Also uptime,
  render speed, buffer ahead (audio chunks and, in segment mode, video segments), underruns, and the destination: "YouTube (key set)" or "file (no key)".
- **Start / Stop.** Stop is graceful: it finishes the current chunk.
- **Preview 30 s:** the same pipeline at full speed into `preview.mp4`, played in the card. It shows the start
  phase that Start would use now. While a stream is live, previews are blocked: a full-speed render would starve
  the live one.
- **Visuals:** a layer list with motion fields, bar text and mode. A still at any loop time (one frame, fast) and
  "Build loop" (cached).
- **YouTube:** title, description, privacy, category (section 6).
- **Log:** the last 200 lines, with the stream key masked.

### 5.2 Where the stream runs

**Options:**
- (a) As a Studio job (`runJob`). Simple, but it dies with the Studio. On Windows, Ctrl+C in the Studio's
  console reaches its children too.
- (b) A **detached** `scripts/stream.js` process, started by the Studio.
- (c) A separate always-on service with its own API.

**Recommendation: (b).** It needs no new service, and the Studio can restart, or be closed, while the stream runs.
- The Studio spawns `node scripts/stream.js --project <dir> --stream main` with `detached: true`.
- The process writes `out/stream/<project>/<stream>/status.json` every 5 s (pid, state, stats) and `stream.log`.
- Stop: the Studio writes a `stop` file there, which `stream.js` checks every second. If the process doesn't
  respond within 30 s, the Studio kills it.
- On boot, the Studio reads the status files: the pid is alive and the file is fresh → live; the file is stale →
  "not responding".
- `stream.js` must set `AUTOAMB_PROJECT` before it loads the config, so it imports `src/config.js` dynamically.

### 5.3 Drops and restarts

- **RTMP drop (the encoder exits):** `stream.js` restarts the stream itself, with time `'now'` and the existing
  `leadIn` short chunks, so audio is back in about 5 s. It waits 2, 5, 10, 30, then 60 s between attempts and
  keeps trying. Time jumps forward, which is the intended stateless behaviour. YouTube holds a broadcast open for
  a short gap; the unlisted test (step 4) measures how long.
- **Later:** restart only the encoder and keep the rendered buffer.
- **Machine restart:** later. `autostart` lists stream ids, and a Windows Task Scheduler entry at log-on runs
  `npm run stream -- --project … --stream …`.

### 5.4 With no key, and one stream at a time

- **No key:** Start runs a **dry run**. The stream is paced in real time to FFmpeg's null output, which tests that
  the stream keeps up for hours without filling the disk. "Record 10 min" writes `test.mkv` instead (mkv survives
  a hard stop; mp4 doesn't).
- **One live stream at a time by default.** A lock file holds the pids, and `autoamb.local.json` `maxLiveStreams`
  (default 1) allows more on a stronger box. At the limit, Start says "deadspace/main is live; stop it first".
  Each stream adds its own audio render load (and, in segment mode, its video). Several soundscapes in one stream
  is a separate, later design.

## 6. YouTube settings

### 6.1 Without the API (v1)

- With only a stream key, RTMP carries the picture and sound. The title, description, privacy and category are
  whatever is set by hand in YouTube Studio for that stream key.
- The Streams card keeps the fields anyway, with a **Copy** button by each, so they live with the project and are
  pasted into YouTube Studio.
- This is all the unlisted test needs.

### 6.2 With the API (later step)

- **Connect YouTube** (once per machine):
  - The user makes a Google Cloud OAuth client of type "Desktop app" and puts its JSON in the secrets folder.
  - The Studio opens Google's consent page with scope `youtube.force-ssl` and offline access (as in
    `regenerateTokens.js`).
  - The redirect is a **loopback** to the Studio itself (`http://127.0.0.1:5177/api/youtube/callback`), which
    replaces the retired copy-the-code flow.
  - Tokens are saved, and saved again whenever they refresh.
- **No `googleapis` dependency:** plain `fetch` to the token endpoint and 4–5 REST calls is about 150 lines.
  `googleapis` is large and is not an AutoAmb dependency. Kept from `regenerateTokens.js`: the scope, offline
  access, and the `liveBroadcasts` / `liveStreams` listing.
- **On Start:**
  - The first time only: create a `liveStream` for the stream id. Its `cdn.ingestionInfo` gives the key, so no
    pasting is needed.
  - Insert a `liveBroadcast` with the title, description and privacy, auto-start on and auto-stop **off** (so a
    reconnect gap doesn't end it), and `selfDeclaredMadeForKids: false`.
  - Bind it to the stream, then set the category with `videos.update`.
- **On Stop:** transition the broadcast to `complete`.
- **"Apply" while live:** updates the title and description.
- **Quota:** about 200 units per Start, against a 10,000 a day default.
- **The 7-day token expiry:** this applies to apps in "testing". Setting the app to "in production" (unverified,
  used only by its owner) avoids it, at the cost of a warning screen at consent.

### 6.3 Where secrets live

- **In a per-user folder outside the repo:** `%USERPROFILE%\.autoamb\`:
  - `keys.json`: stream id → key;
  - `youtube-client.json`;
  - `youtube-token.json`.
- Outside the repo means a zip, a commit or a pack can't pick them up.
- `AUTOAMB_STREAM_URL` still works for the CLI.
- The Studio shows a key as "set (…last 4)" and never sends it back to the browser.
- Every log line passes through a mask that replaces anything after `/live2/` (FFmpeg's own errors can echo the
  URL).
- The old `testLog.txt` files next to the 2024 bots may hold a key: treat them as sensitive and never copy them.

## 7. Questions for the user

**Answers (user, 2026-12-09):** 1, loop first and stepped content later. 2, a separate private debug stream
stepping every 10 s. 5, `stream.json`. 8, YouTube settings by hand first, the API later. Not asked yet, so the
recommended defaults apply: 3 (1080p at 4500k, 720p if the upload can't keep up), 4 (120 s loops), 6 (the
streaming machine isn't known yet; the dev box is the weak tier), 7 (a detached process started by the Studio),
9 (secrets in `%USERPROFILE%\.autoamb\`).

1. **Stepped content on normal streams** ("now playing", a clock to the minute, intensity)? It's known ahead, so it
   fits segment mode, but it needs the stronger tier. *Recommended:* normal streams start in loop mode (periodic
   only). Stepped bar text is added once the streaming machine is known and measured.
2. **Debug streams:** a separate private stream, or local only? *Recommended:* a separate stream id (`debug`) in
   segment mode, private on YouTube, or a dry run to file. Never the public stream with an overlay switched on.
   **Step:** 10 s by default (5–20 allowed).
3. **Resolution for normal streams:** 1080p at 4500k, or 720p at 2500k? *Recommended:* 1080p at 4500k if the upload
   allows about 5 Mbps steady; otherwise 720p.
4. **Loop length:** *Recommended:* 120 s by default, up to 300 s for long ticker text. The build time and file
   size grow with it.
5. **Stream settings in `stream.json`, or kept in `project.json`?** *Recommended:* `stream.json` (phone packs
   don't need it; several streams per project).
6. **The streaming machine:** what will it be (cores, GPU, OS, upload speed)? The dev box is the weak tier, so
   everything is tested there in loop mode. *Recommended:* the design needs no answer now. The answer decides
   whether stepped text on normal streams is on by default, and which hardware encoder to try (QSV is Intel-only,
   NVENC needs NVIDIA).
7. **Where the stream runs:** *Recommended:* a detached process started by the Studio (5.2b), not a separate
   service.
8. **YouTube API:** *Recommended:* by hand in YouTube Studio first (v1), with the API as a later step.
9. **Secrets folder:** `%USERPROFILE%\.autoamb\`, or a gitignored `secrets/` in the repo? *Recommended:* the user
   folder.

## 8. Suggested build order

Each step is usable on its own.

1. **Measure** on the dev box (and later on the streaming machine): `stream-test` render speed with 1 and 2
   workers; encode speed for 15 s segments at 720p15 (still background + panel; animated loop) and at 1080p30
   animated, with x264 veryfast and `h264_qsv`, run alongside the audio. A small `npm run stream-bench` keeps this
   repeatable. *Test:* the numbers fill in the tier table (1.3).
2. **`stream.json`, migration, loop cache, start phase.** Move the config and the background; cache the loop;
   start at `T mod L`. *Test:* a restart within 2 s of the expected phase; a second start doesn't rebuild; the
   3-hour dry run shows no drift and no growing muxer queue; the existing stream tests pass.
3. **Background layers and bar text.** Motions, the three text modes, the bundled font, the checks. *Test:*
   seamless joins (first frame = frame after the last), the period checks, a 2-minute file render of deadspace
   with two layers and rotating text.
4. **Unlisted YouTube test** (CLI, key in the secrets folder). Reconnect with back-off. *Test:* 24 h unlisted;
   pull the network for 30 s, then 3 min, and note whether YouTube keeps the broadcast; check the logs for any
   key.
5. **Several projects in the Studio.** The project menu, switching, New project. *Test:* create one, add a layer,
   switch back, and a pack still builds from the right project. An empty project compiles and opens.
6. **Streams place.** Cards, detached start/stop, status files, preview, the visuals editor, copyable YouTube
   fields, the one-stream lock. *Test:* start from the Studio, close and reopen the Studio (still live), stop;
   a preview is blocked while live.
7. **Segment mode and the debug stream.** Segments rendered ahead with the audio chunks, the named-pipe feeder,
   the SVG panel stepping every 10 s over a still background. *Test:* the panel matches Rules → Director for the
   same seed and time; a restart shows the same panel as a running stream; 1 h on the dev box with no underruns;
   segments stay ahead (shown on the card).
8. **Later, each its own step:** stepped bar text on normal streams (`{nowPlaying}`, `{clock}`), on a stronger box;
   the YouTube API (6.2); keeping the buffer across encoder restarts; autostart; several soundscapes per stream.

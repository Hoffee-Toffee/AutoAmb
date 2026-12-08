# Streaming and visuals audit (2026-12-09)

Read-only audit of what exists for streaming and visuals, measured against the user's goals: simple; a layered,
animated background; a bottom bar with (scrolling) text; several projects in the UI, with creating them and going
live; YouTube settings such as the title; and optional debug visuals like the Studio's director view. This report
describes and does not design.

## 1. What exists

**Pipeline:** `renderChunk` → WAV chunk → `runStream` writer → one FFmpeg on stdin → RTMP/file.

- **Audio chunks.** `src/engine/renderChunk.js:11-26` renders `[start, end)` statelessly. `processChunk` writes
  `temp_chunk_<i>.wav` as 32-bit float (`src/processor/chunkProcessor.js:276, 339`), with one FFmpeg spawn per chunk.
- **Render-ahead.** `src/stream/streamer.js:221-246` keeps up to `workers` renders in flight, up to `bufferChunks`
  ahead. The start-up buffer is filled before the encoder spawns (`:257-265`). Optional extras are `leadIn` short
  chunks (`:183-202`), `encodeAt` (`:268`) and `beforeEncode` (`:269`).
- **Writer.** It strips the WAV header (`wavPcm`, `:48-80`) and writes 0.5 s slices paced to the wall clock,
  `leadSeconds` ahead (`:289, 327-332`). Underruns are counted when a chunk is late (`:318-322`).
- **Encoder.** `encoderArgs` (`:87-120`) takes the audio as `f32le` on `pipe:0`. With a picture it adds `-re
  -stream_loop -1 -i <loop>` and `-c:v copy` (`:99-101`). It applies the master `alimiter` from
  `chunkJoiner.js:77-86` (`:103`), AAC at `audioBitrate`, default 192k (`:107`), and `-f flv` for RTMP (`:116`).
  Other options are an exact `-t` for finite outputs (`:111`) and `pipe:<fmt>` outputs (`:112-115`). If the encoder
  exits, the run throws (`:283, 338-350`). Nothing reconnects.
- **Visuals** (`src/stream/visuals.js`), built once per run:
  - `buildFrame` (`:46-60`) scales and crops the background to 1920×1080 and draws the solid yellow bar with
    `drawbox` (`:53`). It overlays `assets/autoamb-title.png` (`:56`). It draws no text; the header comment
    (`:7`) marks the right of the bar "free for later (version, ticker)".
  - `buildVideoLoop` (`:67-108`) renders the logo in JS: the gear turns 45° every 15 s with overshoot, and four bars
    breathe (`renderLogo` `:163-207`, `gearAngle` `:153`). Frames are made at 4× size and piped in as raw RGBA
    (`:83-104`). The output is a 15 s seamless loop (`LOOP_SECONDS` `:23`). The encode is libx264 medium, `-tune
    stillimage`, CRF 18, `maxrate` = `videoBitrate`, with a keyframe every 2 s and no B-frames (`:71-77`).
  - Without a gear, the loop is a 4 s still (`:78-81`). The background itself never moves.
- **Config.** `project.json` `stream` (`projects/deadspace/project.json:14-22`) holds `output`, `background`,
  `bufferChunks`, `workers`, `fps`, `videoBitrate` and `audioBitrate`. The schema closes this object
  (`project.schema.json:120-155`, `additionalProperties: false`). `scripts/stream.js:49,54` also reads `s.title`
  and `s.gear`, but the schema rejects both, so in practice they are always the defaults. `background` is relative
  to the **repo** (`:131`), not to the project, which goes against load.js's "no machine paths, zip and move"
  promise (`load.js:12-13`). `compile.js:447` copies `stream` into the compiled config.
- **Project selection.** `src/config.js:9-11` → `loadProject(defaultProjectDir())`, where the project comes from
  `AUTOAMB_PROJECT`, then `autoamb.local.json` `"project"`, then `projects/deadspace` (`load.js:42-45`). The library
  comes from `<project>/audio`, then `AUTOAMB_LIBRARY`, then `libraries[name]` (`load.js:48-53`). The Studio takes
  `--project` once at boot (`server.js:40`), and `scripts/stream.js` takes no project flag at all. Only one project
  exists (`projects/deadspace`), and the local file sets no `"project"`.

## 2. How it runs

| Command | Does |
|---|---|
| `npm run stream` | RTMP to `AUTOAMB_STREAM_URL` forever, in real time (`scripts/stream.js:34-37`) |
| `npm run stream -- --out f.mp4 --minutes 10 [--realtime] [--buffer n] [--workers n]` | writes to a file |
| `npm run stream-test -- --parallel 1,2,4` | render speed vs real time (`scripts/stream-test.js`) |

Inputs: the project via `src/config.js`, the library, and `assets/` (background, title, gear). Outputs:
`out/stream/frame.png`, `out/stream/frame_loop.mp4` (rebuilt each start, `stream.js:47-58`), and chunk temp files
in `out/stream/_chunks`. The start time is `'now'` (`:39`). `stream.js` passes no `leadIn` or `encodeAt`, so a
start waits for 4×15 s chunks to render, and SIGINT stops after the current chunk (`:66-70`). The status line
shows NZ clock, chunk, buffer, render speed and underruns (`:84-88`).

The Studio uses `runStream` only for file renders (`server.js:1255, 1309`). `review-pack.js` and `replay.js` use
it the same way. The phone (MLAP) uses the same streamer with `DEVICE_STREAM` (`src/device/start.js:11-24`): audio
only, with the lead-in. That is irrelevant to YouTube, except that the streamer serves both. `STUDIO.md:181` still
lists a `GET /live.flac` that the server no longer has.

**Tests**
- `tests/render/stream.test.js` covers:
  - the encoder arguments (`:40-71`);
  - streamed output equal to the joined render within -80 dB (`:102-119`);
  - lead-in plus an off-grid start (`:121-141`);
  - real-time pacing over 8 s with no underruns (`:143-156`);
  - a 13 s video file with a stream-copied loop at 640×360 (`:158-172`).
- `tests/unit/visuals.test.js` covers the easing, the gear angle, bar periodicity and seamlessness.
- `tests/render/resume.test.js` covers restart equivalence.
- Not tested: RTMP to a real ingest, runs longer than seconds, `-stream_loop` with copy over hours, and encoder
  failure or reconnect. PLAN.md:19-21 and 252-254 say the unlisted YouTube test has not been done.

## 3. Gaps against each goal

**Simple.** This mostly holds today: one script, one FFmpeg, no live video encode. Any of the goals below can
break that, so the choice of approach matters more than the code.

**Layered, animated background.**
- *Missing:* layers, motion and per-project assets. The schema allows one `background` image.
- *Reusable:* the frame-by-frame JS renderer piped as raw RGBA (`visuals.js:83-104`), and the seamless-loop idea of
  choosing an LCM period (`:14`).
- *Hard parts:* the loop must stay pre-encoded to keep `-c:v copy`. A longer loop costs disk and build time, not CPU
  while live. Parallax, drift and particles all need periods that divide the loop length. Anything driven by the
  audio or by live state (reactive visuals) cannot be pre-encoded and forces a live encode (§4).

**Bottom bar with text, perhaps scrolling.**
- *Missing:* all text. The bar is a flat `drawbox` plus a PNG title.
- *Options and their costs:*
  - Static text can be baked into `buildFrame` with `drawtext`. The local build has `drawtext` (libfreetype),
    `ass`/`subtitles` and `zmq`/`sendcmd`. Cheap, but fixed at start-up.
  - Scrolling text that fits a whole number of times in the loop can be pre-rendered too. The ticker's period must
    divide the loop length, so long text means a long loop.
  - Text that changes while live (now playing, intensity, clock) needs a live overlay, which means re-encoding
    video every frame. Alternatives are restarting the loop build or a browser source (OBS-style), which adds a
    whole renderer process.
- *Hard part:* a live clock or "now playing" line is the smallest feature that breaks stream copy.

**Several projects, creating them, going live.**
- *Missing everything:* the Studio has three places and no project or stream concept (`App.tsx:23, 179-197`). The
  server is bound to one `DIR` at boot (`server.js:40`). The CLI reads the project from env or local settings.
- *Reusable:* `readProject`, `loadProject(dir)` and `checkProject` already take any directory (`load.js:67, 127`).
  The Studio's job runner (`runJob`, used for packs at `server.js:1073`) could host a long-running stream process.
  Library resolution is already per library name.
- *Hard parts:*
  - "Create" needs a template: a project needs `project.json`, `tags.json` and `layers/`, and the schema requires
    a library name that maps through `autoamb.local.json`.
  - Global module state: `src/config.js` loads one project at import.
  - Going live from the Studio means the Studio process supervises an FFmpeg for days. A Studio restart would kill
    it unless the stream runs detached.
  - Two streams at once would double the render load (§4).

**YouTube title and settings.**
- *Missing:* everything beyond the RTMP URL in the environment (README:51-58). No title or description fields
  exist. `Notes.md:1-15` is a draft description, kept by hand.
- *Hard part:* an RTMP key only pushes video. The title, description, privacy (the "unlisted" test) and scheduling
  need the YouTube Data API (`liveBroadcasts` / `liveStreams`) with OAuth credentials, a token refresh, and a
  daily quota. Otherwise they are typed into YouTube Studio by hand. Where secrets live (outside the project
  folder, like the key) is undecided.

**Debug visuals (director view).**
- *Exists in the Studio:* the Rules → Director curve (`RulesPlace.tsx:125-173`, fed by `POST /api/forecast`,
  `server.js:1111`). Also the Listen lanes (`ListenPlace.tsx:26-34, 102`, fed by `POST /api/window`, `:1033`),
  `GET /api/timeline` (`:941-967`) and WhyPanel (`/api/why`, `:1118`).
- *Reusable:* because the director is stateless, the server can compute the global curve, activations, highs and
  cuts for any future window. A debug overlay could therefore be **pre-rendered ahead** like the audio chunks, not
  rendered live.
- *Hard part:* these views are SVG in React, so they don't exist as ffmpeg-ready frames. Showing them on stream
  means a live video encode, a browser capture, or a new frame renderer in Node.

## 4. Earlier code to reuse

There are three older versions, all from 2024, none wired into this repo. Secrets were not opened. The only secret
file found by name is `C:\Users\Admin\workspace\Datacord\.env`. The `credentials.json` and `token.json` that
`regenerateTokens.js` expects don't exist at its paths.

**`workspace\react-portfolio\projects\Datacord\bots\autoAmb.js` (575 lines, fluent-ffmpeg)**
- Line 27 picks a role from `YT_STREAM_KEY`. `'render'` (Render.com) pushes to YouTube; `'glitch'` (Glitch)
  generates 120 s mp3 segments with 5 s overlaps (`:55-58`) and signals readiness over HTTP (`fetch(...
  /chunkReady)`, `:485`).
- Generation (`processSound` `:340-385`, `mergeSounds` `:387-414`) uses one ffmpeg per sound with `adelay` and
  `afade`, then pairwise `amix`, all with `Math.random` weights (`:72`). This is fully superseded by the stateless
  engine. **Nothing reusable.**
- Streaming (`startStream` `:432-541`):
  - RTMP URL `rtmp://x.rtmp.youtube.com/live2/${YT_STREAM_KEY}` (`:434`), with a file fallback for tests (`:433`).
  - mp3 segments are chained into a PassThrough (`:471-488`).
  - The ffmpeg encode (`:493-509`) loops `bg.jpg` at 1 fps with `-re`, then live-encodes libx264 ultrafast at
    1280×720, 30 fps, `-b:v 3000k`, `-maxrate 2000k` (contradictory), AAC 96k, `-f flv`, with `-loglevel trace
    -v verbose -report`.
- Compared with `streamer.js`: the current code is better on every point. It stream-copies instead of encoding
  live, takes PCM on stdin instead of re-decoding mp3, limits in the encoder, paces to the wall clock with underrun
  stats, and checks exit codes.
  - Reusable: only the idea of a `testing` → local-file switch, which `streamer.js` already has (`isRtmp`), and the
    `x.rtmp` / `live2` ingest form.
  - Outdated: fluent-ffmpeg (archived upstream in 2025), the `-threads 2` and ultrafast settings, two hosts, and
    `node-fetch` for the background.
  - **Risk:** the `'start'` handler logs the full command line (`:512-513`), and `-report` writes ffmpeg report
    files. Both contain the stream key, written to the console and to `testLog.txt` (`log()` `:550-559`). The
    `testLog.txt` files next to these bots weren't opened, but they may hold a key, so treat them as sensitive.
    The new code already masks the key (`scripts/stream.js:60`); FFmpeg's own error output (`encErr`) could still
    echo the URL.

**`workspace\AutoAmbOld\autoAmb.js` (409 lines, CommonJS) + `server.js` (Fastify)**
- This is the same design before the split. `startStream` (`:351-404`) live-encodes 1920×1080 at 3000k with AAC
  128k. It adds `-vf eq=brightness=0.1:saturation=1.5`, which is the only "visual" processing in any version.
- `server.js` exposes `GET /startStream` and `/wakeup` with no auth.
- Reusable: the idea of HTTP "start stream" control, which the Studio already does better with jobs. Otherwise it
  is outdated.

**`workspace\Datacord\bots\autoAmb\regenerateTokens.js` (114 lines, googleapis; `^105` is in
react-portfolio's Datacord `package.json:24`)**
- It does the following:
  - builds an installed-app OAuth2 client from `credentials.json` (`:12-21`);
  - loads `token.json` (`:24-31`);
  - on first run prints a consent URL for scope `youtube.force-ssl` with `access_type: 'offline'` and reads the code
    from stdin (`:34-57`);
  - lists `liveBroadcasts` and `liveStreams` (`mine: true`, parts `id, snippet`; `:60-101`).
- **Reusable:** the OAuth bootstrap and the `google.youtube({ version: 'v3' })` client. `force-ssl` is the right
  scope for updating a broadcast's snippet (title, description) and for `liveBroadcasts.insert` / `bind` /
  `transition`.
- **Gaps and outdated parts:**
  - It does not refresh tokens itself. googleapis refreshes in memory with the refresh token, but nothing saves the
    new tokens (no `oauth2Client.on('tokens')`).
  - It never calls `update` or `insert`, so setting a title is still to be written.
  - The paths are odd: `__dirname` is set to the parent folder (`:9`), so it reads
    `bots/autoAmb/credentials.json` but writes `bots/token.json`.
  - The copy-the-code flow relies on Google's OOB / redirect behaviour; Google retired OOB in 2022, so a loopback
    redirect is needed.
  - Tokens for an app in "testing" status expire after 7 days.
  - `googleapis` 105 is old and is not a dependency of AutoAmb (`package.json:34-39`).
  - `liveStreams` gives the stream key (`cdn.ingestionInfo`), so this route could also fetch the key instead of
    taking it from the environment.

**`workspace\Datacord\bots\bg.jpg`, `AutoAmbOld\bg.jpg`** (same size, 262,859 bytes): the old static background.
`AutoAmb/assets/deadspace-background.jpg` replaces it.

## 5. Constraints and risks

- **CPU.** This machine is an i5-7200U: 2 cores, 4 threads, HD 620. Audio already uses `workers: 2` FFmpeg filter
  graphs plus the encoder. A live 1080p30 libx264 encode on top is unlikely to keep real time. The build includes
  `h264_qsv`, so QSV on the HD 620 is the realistic hardware path, but it is untested. Also, 2500k at 1080p is
  below YouTube's recommended range. It is fine for a near-still picture, but YouTube Studio will warn about it.
- **Statelessness.** Audio = f(seed, time) (`streamer.js:10-11`). Visuals that depend on time can follow the same
  rule, but a 15 s loop restarts at phase 0 on each launch rather than at a phase derived from time. Pre-rendered
  director visuals would need to be tied to stream time. There is also a known gap: 15 s chunks and 60 s chunks
  differ by about -34 dB in volume automation (PLAN.md:34), so results are "same chunk grid → same audio".
- **Restarts.** There is no reconnect or supervisor. An RTMP drop exits FFmpeg, `runStream` throws, and the process
  ends. A restart re-renders a 60 s start-up buffer and rebuilds the loop. Time is `'now'`, so the stream jumps
  forward, which is the intended behaviour. `leadIn` and `encodeAt` exist but `stream.js` doesn't use them. A
  YouTube broadcast only tolerates gaps for a short time before it ends.
- **Windows and FFmpeg.** The path is hard-coded to `C:/Users/Admin/Downloads/FFmpeg/bin` (`utils/ffmpeg.js:6-10`)
  unless `FFMPEG_PATH` is set. The build is the gyan.dev 7.1.1 full build: rtmps, drawtext, libass, zmq, nvenc,
  qsv and amf. `drawtext` on Windows needs `fontfile=` paths with escaped `C\:`. SIGINT handling under Git Bash or
  npm can be unreliable.
- **What breaks "stream copy of a pre-encoded loop":**
  - any per-frame change not periodic in the loop: a clock, now-playing text, reactive visuals, live debug curves;
  - changing text mid-stream;
  - switching the background or project while live;
  - an overlay filter on the video input (forces a decode and re-encode).

  Also, `-stream_loop` + copy + `-re` has only been tested for 13 s. Timestamp drift or muxer-queue growth over many
  hours is unverified, and a `-shortest` overrun was already seen (`streamer.js:109-110`).

## 6. Open questions

1. Must anything on screen change while live (clock, now playing, intensity), or is "animated but periodic" enough?
   The answer decides whether a live video encode is needed at all.
2. Is a browser source (HTML overlay captured with OBS or headless Chrome) acceptable, or must it stay pure FFmpeg?
3. Which machine streams 24/7: this laptop, or a server/VPS (Linux, no QSV)?
4. Should projects own their stream assets (background layers, bar text) inside the project folder, and should the
   title and gear be project-level or shared?
5. "Several projects": several streams at once, or one at a time with a switch? Could one stream show several
   soundscapes (PLAN.md:20-21)?
6. YouTube: set the title and description via the API (OAuth setup), or type them into YouTube Studio and keep only
   a text field in the project for reference?
7. Debug streams: a separate private stream, a variant of the same stream, or a local-only window?
8. Should the Studio start and stop the live process, or only configure it for a separate long-running service?

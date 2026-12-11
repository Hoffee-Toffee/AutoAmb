# AutoAmb

Procedural ambience engine: layers of sounds directed over time into an
endless soundscape. What plays at any moment depends only on the soundscape's
seed and the time, so a restarted stream picks up exactly where it would be.

## Commands

| Command | What it does |
|---|---|
| `npm run stream` | Stream the project's `main` stream until stopped (Ctrl+C). It is a dry run (real time, output discarded) unless `--live` is given; `--live` sends it to YouTube with the key from `~/.autoamb/keys.json`. `--project` and `--stream` pick another stream. `--capacity` measures lead and buffer. |
| `npm run stream -- --out out/stream/test.mp4 --minutes 10` | Record the stream to a file instead. Add `--realtime` to pace it like a live stream. `--preview 30`: 30 s at full speed into `out/stream/<project>/<stream>/preview.mp4`. |
| `npm run stream-bench` | Measure this machine for streaming: chunk render speed, and 15 s video segments (720p15, 1080p30; x264 and QSV) alone and alongside the audio. |
| `npm run host-bench` | Measure a machine as a stream host (stream-bench, the loop build, 1, 2, 3 … real-time dry runs at once) and write `bench-reports/<label>-<date>.md`. See [LINUX.md](LINUX.md). |
| `npm run host-bundle` | Pack the audio the layers use, the project's caches and the stream's fonts into one tar for a stream host. |
| `npm run host-sync -- --host <user@host>` | Update a stream host's audio, cache and fonts: a new library release, sending only what changed (resumes, 100 KB/s by default). Running streams move to it at the next deploy. See [LINUX.md](LINUX.md) step 3. |
| `npm run youtube-auth` | Sign in to YouTube once per machine (`-- --client <client json>`). This saves a refresh token in `~/.autoamb/`. |
| `npm run youtube-broadcast -- <ensure, status, end or cleanup> --stream <id>` | Set up the stream's long-lived YouTube broadcast (auto-stop off), or end it. An ended broadcast keeps its video; a public one becomes unlisted. |
| `npm run egress` | On a host: outbound data this month and the forecast against the cap (`scripts/egress-watch.js`; a systemd timer runs it every 5 min). |
| `npm run migrate-stream` | Move an old `project.json` `stream` block into `stream.json` (done for deadspace). |
| `npm run review` | Render the listening cases into `out/review/`. `npm run review -- 40` renders one. |
| `npm run stream-test` | Measure render speed against real time and the buffer's startup time. |
| `npm run studio` | The Studio (desktop browser): layers, sets and files, timeline, library. http://localhost:5177 |
| `npm run coverage` | Which library files the layers' file lists use, per folder (`out/coverage.md`; `bin` left out unless `-- --bin`). |
| `npm run duplicates` | Find files with the same audio under different names, across the library except `bin` (`out/duplicates.md`, `cache/duplicates.json`). |
| `npm run exclude-duplicates` | Remove the extra copies of a duplicate from each layer's file lists (dry run; add `-- --write`). Nothing is deleted. |
| `npm test` | Run the test suite (uses real FFmpeg). |

## Projects (the config)

A soundscape is a **project folder** of JSON files, e.g. `projects/deadspace/`:

| File | What |
|---|---|
| `project.json` | name, audio library, seed, render settings, director |
| `stream.json` | the streams and their picture (layers, bar text, YouTube fields); images in `stream/` |
| `tags.json` | tag rules: limits (`"music": { "limit": 1 }`), exclusions |
| `layers/<name>.json` | one layer per file |
| `cache/` | file durations and loudness, made on first load |
| `audio/` | optional: the project's own audio, for a self-contained folder |

Edit the JSON directly (the Studio will edit the same files). Every file is
checked against `src/project/schema/*.json` when loaded, and problems name the
file and field. The schema's descriptions are also the documentation for each
option. Presets (`bed`, `stems`, `heartbeat`) are expanded in
`src/project/compile.js`. The Studio's design is STUDIO-SPEC.md.

The folder holds no machine paths, so it can be zipped and moved. Where the
audio library lives on this machine goes in `autoamb.local.json` at the repo
root (not committed):

```json
{ "libraries": { "Amb Cats": "C:\Users\Admin\Music\Amb Cats" }, "project": "projects/deadspace" }
```

A project's own `audio/` folder, or `AUTOAMB_LIBRARY`, takes precedence.
`AUTOAMB_PROJECT` (or `"project"` above) picks the project; the default is
`projects/deadspace`. The old JS config is kept in `scripts/legacy/`.

## Streaming

Streams run on a host machine: the Oracle VM (ORACLE.md), set up by LINUX.md. Sizing and running costs are in
HOSTING-SPEC.md; the design is in STREAM-SPEC.md. Secrets never go in the repo or a project. Each machine keeps them in
`~/.autoamb/` (chmod 600):

- `keys.json`: stream keys by `<project folder>/<stream>`, e.g. `deadspace/debug`;
- the YouTube client and token files.

How it works (`src/stream/streamer.js`, `src/stream/loop.js`, STREAM-SPEC.md):

- Chunks (`config.chunkDuration`, 15 s) are rendered ahead by
  `render.workers` workers (stream.json), up to `render.bufferChunks` ahead.
  The stream starts once that buffer is full: a bigger buffer means a longer
  wait at startup, but more headroom later.
- One FFmpeg process receives the audio, applies the master limiter, and
  encodes AAC. The picture is a seamless H.264 loop (`visuals.loop`, 120 s by
  default) built once from the stream.json layers (pan, zoom, drift, breathe),
  the AutoAmb bar and its text, cached under `out/stream/<project>/`, entered
  at phase T mod L and repeated with stream copy, so there's no ongoing video
  encoding.
- In real time, a run starts at a future T on the 30 s grid and renders from T − `render.lead`, so
  what plays at wall time T is what was generated for T. A chunk that isn't ready when it's due counts as an
  underrun. The status line and `status.json` report these.

## On the phone (MLAP test screen)

AutoAmb can run on an Android phone inside MLAP (the `autoamb` branch of
`workspace/MLAP`): MLAP → menu → **AutoAmb**. The phone runs AutoAmb's own
engine (Node.js + FFmpeg), so what you hear there is what the PC renders for
the same moment, and anything you mark can be re-rendered here.

1. Build a pack (engine snapshot + config + the audio it uses, at its library paths):
   `npm run pack -- --name default` (add `--project projects/<name>` for
   other soundscapes; each pack is independent and carries its config compiled).
2. Copy it to the phone over USB: `npm run device -- push default`
   (`npm run device -- list` shows what's there).
3. On the phone: pick the pack, **Play**. Tap **Mark** (with an optional
   note) when you hear something worth reviewing.
4. Back on the PC: `npm run device -- marks` lists your marks with a replay
   command for each, e.g.
   `npm run replay -- --pack default --at "2026-12-01 20:42:10"`
   which writes `out/replays/…flac` starting 30 s before the moment. Times
   are NZ time (NZDT/NZST), as the phone shows them, so a time you noted
   yourself works too, e.g. `--at 20:42:10` for today.

The engine travels inside the pack, so updating AutoAmb on the phone is just
building and pushing a new pack; the app only needs rebuilding for changes to
the screen itself.

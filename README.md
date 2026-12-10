# AutoAmb

Procedural ambience engine: layers of sounds directed over time into an
endless soundscape. What plays at any moment depends only on the soundscape's
seed and the time, so a restarted stream picks up exactly where it would be.

## Commands

| Command | What it does |
|---|---|
| `npm run stream` | Stream the project's `main` stream until stopped (Ctrl+C). With `AUTOAMB_STREAM_URL` it goes to YouTube; without, it's a dry run (real time, discarded). `--project`, `--stream` pick another. |
| `npm run stream -- --out out/stream/test.mp4 --minutes 10` | Record the stream to a file instead. Add `--realtime` to pace it like a live stream. `--preview 30`: 30 s at full speed into `out/stream/<project>/<stream>/preview.mp4`. |
| `npm run stream-bench` | Measure this machine for streaming: chunk render speed, and 15 s video segments (720p15, 1080p30; x264 and QSV) alone and alongside the audio. |
| `npm run host-bench` | Measure a machine as a stream host (stream-bench, the loop build, 1, 2, 3 … real-time dry runs at once) and write `bench-reports/<label>-<date>.md` to commit. See [LINUX.md](LINUX.md). |
| `npm run host-bundle` | The audio the layers use and the project's caches, as one tar to copy to a stream host. |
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
option. See STUDIO.md for the format and the presets (`bed`, `stems`,
`heartbeat`).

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

The stream URL contains your stream key, so it lives in the environment, not
in config:

```sh
AUTOAMB_STREAM_URL=rtmp://a.rtmp.youtube.com/live2/<stream key> npm run stream
```

Stream keys never go in the repo or a project: they belong in
`%USERPROFILE%\.autoamb\` (reading them from there isn't built yet; see
STREAM-SPEC.md).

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
- In real time, audio goes to the encoder in half-second slices, about a
  second ahead of the clock. A chunk that isn't ready when it's due counts
  as an underrun, and the stream would stall. The status line reports these.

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

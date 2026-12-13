# Stream hosting: where streams run, syncing, performance (draft 1, 2026-12-10)

Ideas and recommendations from the hosting investigation, written up for later. Nothing here is built
except what "Done" lists. The bench numbers (`bench-reports/`) will firm up the performance sections; the
first reports are from the home Ubuntu box and a 2-core stand-in for the Oracle VM.

**Done (2026-12-10), on `feature/linux-bench`:** `npm run host-bench`, `npm run host-bundle`, LINUX.md,
ORACLE.md, the Linux fixes (FFmpeg from the PATH or `FFMPEG_PATH`, the logo without Lucida Sans, ffprobe
output read on `close`), `stream.js --tag`.

## 1. Where streams can run

| Host | Cost | Limit that decides it | Verdict |
|---|---|---|---|
| Render.com free | $0 | 5 GB a month outbound (a 1080p stream sends ~1.5 TB); 0.1 CPU; spins down without inbound traffic | No: about 2 hours of streaming a month |
| Render paid | $7–25 a month + $0.15/GB | Bandwidth: ~$130–230 a month per stream | No |
| Oracle Always Free (A1) | $0 | 2 Arm cores / 12 GB (cut from 4 / 24 in June 2026); 10 TB outbound a month | Yes: bandwidth caps it at ~6 streams at 1080p (~11 at 720p); the CPU very likely carries that (section 4) |
| Home Ubuntu box | power | Home upload (~4.7 Mbps per 1080p stream) | Yes, as many as the upload carries |
| Cheap VPS (e.g. Hetzner) | ~€4–5 a month | ~20 TB included | Fallback if Oracle goes |

**Bandwidth decides more than CPU.** Per stream a month: 1080p at 4500k + 192k ≈ 1.5 TB; 720p at 2500k ≈ 875 GB;
480p at 500k + 128k ≈ 200 GB. Oracle's 10 TB caps 1080p at about 6 streams whatever the CPU can do.

**Oracle risks:** free Arm capacity is often unavailable (Melbourne has one availability domain: retry, or
Pay As You Go for priority); idle VMs (95th-percentile CPU, network and memory under 20 % for 7 days) may be
reclaimed; Oracle has cut the free tier once without notice. Pay As You Go reportedly avoids reclamation and
still bills nothing within the free limits (community reports, not Oracle's docs): set a budget alert first.

## 2. The Studio stays local; the host only streams

**Recommendation:** the Studio keeps running on the PC; hosts run the streamer and a small control agent.

- The Studio works against the library (1,400+ files: waveforms, auditioning, measuring). On a host, every
  library change would have to be sent first, and auditioning over the internet lags.
- The Studio server has no login, and it starts processes and writes files: it must never face the internet.
  A public IP is not private: scanners reach every address within minutes.
- **Remote access without exposing anything:** an SSH tunnel (`ssh -L 8080:localhost:<port> host`) or Tailscale.
  Services listen on the host's localhost only; SSH (key-only) is the one open port. No auth code to write.

Later, in the Studio: a **Hosts** view showing each host's streams, their state, and which release each runs.
Start, stop and publish go to the host's agent over the tunnel.

## 3. Syncing projects to a host: state, not events

The aim is that a missed or interrupted push can never leave a host quietly stale. So every sync compares the
whole desired state with what the host has, instead of sending a list of changes.

1. **A release manifest.** Publishing from the Studio writes one manifest: the engine's commit, a hash of the
   compiled config, every file (path, SHA-256, size), the visuals' assets. The manifest's own hash is the
   release id. Packs already hold most of this (`scripts/pack.js`: a compiled config, an engine snapshot,
   fingerprints of every file).
2. **Content-addressed storage on the host.** Files are stored by hash. A sync fetches the host's list,
   uploads only the missing blobs, then sends the manifest last.
3. **Checked, then switched.** The host checks every hash, unpacks into `releases/<id>/`, and only then moves
   a `current` pointer to it. A failed or partial sync leaves the running release untouched.
4. **Self-healing.** A missed push doesn't matter: the next sync compares everything and catches up. The host
   reports its release id, so the Studio shows "host on X, you're on Y".
5. **Updates without dropping the stream (later).** The stream is a function of (config, T), so the streamer
   could load a new release at a chunk boundary while the encoder and the RTMP connection stay up.

**Transport:** rsync does 2–3 by itself but isn't on Windows. A small Node sync over the SSH tunnel (fetch the
manifest, upload missing blobs, hash-check on arrival) runs the same everywhere. `host-bundle` is today's
manual version: a full copy each time.

## 4. Performance

**Measured (2026-12-10, `bench-reports/`).** Loop mode, the 1080p main stream, 5-minute real-time dry runs:

| Host | Streams tested at once | Result | CPU per stream (mean) | Memory per stream |
|---|---|---|---|---|
| Home Ubuntu, whole machine (Ryzen 7 7735U, 16 threads) | 1–4 (stopped there) | all kept up, each rendering at 12–18x | ~0.15 cores | ~200 MB |
| Same box pinned to 2 physical cores (Oracle stand-in) | 1–8 | all 8 kept up, no underruns, each rendering at 2–3x | ~0.05–0.09 cores | ~150 MB |
| Dev box (i5-7200U, Windows), quick test | 1–2 | kept up, 1.6x each at 2 | | |

- **On x86 the CPU is not the limit for loop mode.** Two Zen 3+ cores carried 8 streams with room to spare
  (mean CPU 26–35 %; bursts reach 100 % because every stream renders its chunks at the same moment). Oracle's
  Arm cores turned out ~2.5x slower per stream: 4 streams there (below).
- **So the performance work below is not needed for now.** It becomes worth doing for a fifth stream on the
  Oracle VM (the bursts, below), or if streams get much heavier (more layers, segment mode).
- **Bursts:** streams started together render in step. Spreading their chunk grids (a per-stream offset) would
  smooth the peaks; cheap, if it ever matters.
- **Segment mode** (stepped overlays): on 2 cores, 720p15 animated segments keep up with the audio running
  (1.7x), 1080p30 doesn't (0.48x). The whole box does 1080p30 at 1.45x.
- **Loop build:** 193 s on 2 cores, 68 s on the whole box (once per visuals change, then cached).

**The Oracle VM (2026-12-11; sizing for our own load, the report stays off the public repo, CSA §1.3b).**
A1, 2 OCPU (Neoverse-N1), 12 GB:

- **Loop mode carries 4 streams at 1080p**, each still rendering at ~1.7x, about 0.23 cores each, CPU steal
  0.1–0.2 % (the free cores aren't oversold). Five fall off a cliff: no underruns in 5 minutes, but
  rendering at 0.57x, so they'd fall behind. The Arm cores are about 2.5x slower per stream than the
  home box's Zen 3+, and 4 streams is less than the stand-in suggested.
- So on this VM **the CPU, not the 10 TB, is the limit**: 4 streams at ~1.5 TB a month is ~6 TB.
- **The cliff is the bursts above:** every stream renders its chunks on the same grid, so at 5 streams
  (×2 workers) ten renders share 2 cores at once. Staggering the chunk grids, or one render queue shared by
  all streams (rather than 2 workers each), would likely carry 5–6. Worth doing before a fifth stream.
- **Audio:** 7.6x with 1 worker, 9.6x with 2. **Loop build:** 326 s at 1080p30.
- **Segment mode** redrawing the picture: 1080p30 0.45x (0.33x with audio): not here. **Live text over the
  pre-rendered loop** (`scripts/_xdev-livetext.js`, 15 s segments made ahead, every segment and join decoding
  cleanly): 1080p30 2.3x one at a time (1.17x each for two at once), 24 fps 2.8x, 720p 5.1x. Splicing (copying
  the text-free 2.5 s pieces, keyframes every 2.5 s) adds ~14 % with the bar as it is (text on 83 % of the
  time) and 5x with occasional text (17 %): 12.2x.

**CPU: the plan (2026-12-11).** On the Oracle VM the CPU is the limit, so the audio render is what to make
cheaper. Where the time goes, measured: every chunk decodes each sound **from its first sample** and trims
to where the chunk is (on purpose: a resumed sound is then sample-identical to a continuous one, so aligned
stems stay aligned). A sound 4 minutes in costs 4 minutes of decoding and resampling in every chunk it plays
in: 15 s from 4 min into an Ogg bed took 1.27 s, against 0.14 s seeking there directly (9x; dev PC). Beds
and music stems spend most of their time far in. In order:

1. **Profile it:** log per chunk the sounds, the sum of their offsets and the render time (the runs file),
   to confirm the share before building. `AUTOAMB_DUMP_DIR` records each chunk's FFmpeg arguments for replay.
2. **Render each sound once (the big one):** the start-dependent part of a sound (resample, cut, fades,
   distance, pitch) is rendered once for its whole length to PCM (`out/cache/events/<hash>`), and chunks
   read their slice at an exact sample (PCM seeks exactly; Ogg and MP3 don't). Same samples as now, so stems
   and restarts stay exact, but each sound costs its length once instead of once per chunk times its
   offset. Only sounds playing now are kept. Supersedes the old "pre-decode the whole library" idea.
3. **Share chunks between streams of the same soundscape:** main and debug mix the same audio; render
   each chunk once.
4. **One render queue per host,** as many workers as cores, earliest deadline first, for every stream; and
   **staggered chunk grids** (an offset per stream), so renders never pile up (the 5-stream cliff:
   ten renders on two cores). `-threads 1` per render.
5. **Chunk length is free to rebalance:** longer chunks start fewer processes but need a longer lead and
   pick up config changes later. Measure 15 s against 30 s once 2 is in (it changes the trade).
6. Later, if still short: chunks through a pipe instead of a WAV round trip; then a native mixer (Rust:
   Symphonia and plain gain sums) behind the same PCM interface to the encoder.

**Video** is not the cost in loop mode: the loop is built once and copied. Segment mode (stepped overlays)
needs a cheaper picture graph more than a faster encoder (STREAM-SPEC 1.3).

## 5. Reliability

Mostly from supervision, not from the language:

- **systemd** unit per stream with `Restart=always`. The (config, T) design makes restarts clean: a restarted
  stream is where it would have been.
- **RTMP reconnects** and a health check (status.json is already written every 5 s; the agent can watch it).
- **Live migration / restart after maintenance** on Oracle (set when the VM was created).
- **A long soak** (STREAM-SPEC step 2's 3-hour run, then days) on the host before relying on it.
- Later: YouTube's stream health through its API.

## 6. What to run on the Oracle VM, in order

Each step decides whether the next is worth doing. The VM comes from `scripts/oracle/launch-a1.sh` (ORACLE.md).

1. **Bench (ORACLE.md 4):** `host-bench --label oracle-a1`. Answers the Arm per-core question, the loop build
   time, and steal %. If it took 1 OCPU, run it there and again after resizing.
2. **A long rehearsal:** `npm run stream` with no key (a dry run in real time, discarded), in tmux, for 24 h.
   Watch for creeping memory, render speed drifting down, chunk files left in `out/stream/_chunks`, disk
   growth. `runs/<id>.json` holds every chunk's times.
3. **The systemd unit, on a dry run:** install `scripts/oracle/autoamb-stream@.service` with `--live` taken
   out, then check that `systemctl restart` stops cleanly (SIGTERM now stops like Ctrl+C), that a `kill -9`
   is followed by a restart within 15 s, and that a reboot brings it back.
4. **Live, unlisted:** one unlisted YouTube stream for 3 hours (STREAM-SPEC step 2's soak), then days. Watch
   YouTube's stream health page, and how YouTube handles the gap when the unit restarts (does the broadcast
   carry on, or end?).
5. **Real outbound data:** after a day live, Oracle's console (Networking → the VNIC's metrics, or Cost
   Analysis) shows the real bytes per stream. That replaces the ~1.5 TB a month estimate the 10 TB budget
   rests on.
6. **More streams:** add streams one at a time up to the outbound-data budget (~6 at 1080p).

**Watching outbound data (built 2026-12-11).** `scripts/egress-watch.js` (logic in `src/host/egress.js`), run
every 5 minutes by `autoamb-egress.timer`, keeps the calendar month's (UTC) outbound total from the
interface's counter, carried across reboots. It errs high: it counts traffic inside Oracle's network, which
Oracle doesn't bill. It forecasts the month's end as the total plus the faster of the last hour's and the last
day's rate, over a **32-day month**: one day longer than any real month, as room for spikes.

It only measures and notifies so far: a push when the forecast reaches 90 % and 100 % of the 10 TB cap, and when
actual use reaches 90, 95 and 99 %, each once a month. `node scripts/egress-watch.js status` shows the month.

Acting on it, once there are several streams (not built; 0–1 streams for now):

- **Forecast over the limit:** lower quality one stream at a time, from the lowest priority up, until the
  forecast fits; still over with every stream lowered, stop streams the same way, lowest priority first.
- **Actual use at a hard limit (95–99 %):** hold every stream until the month turns over, with a hold flag the
  stream unit checks so `Restart=always` doesn't bring it back.
- **A backstop if the watcher itself dies:** a firewall byte quota (`iptables -m quota`) on outbound traffic
  past ~9.8 TB, leaving SSH open.
- **A cross-check:** Oracle's usage API once a day (it lags by hours), with a push if the two disagree.
  It needs the VM to call Oracle's API (an instance principal and a policy).

Streams will need a **priority** and a **lower-quality setting** in their config for the first rule.

**With the trial credit (until 2027-01-09):** the same steps can run first on a paid shape (e.g. AMD
E5.Flex, usually available), then be deleted before the trial ends. That tests steps 2–5 before the free VM
exists. Step 1's Arm numbers still need an A1.

## 7. The Studio with a remote streamer

What the Studio does with streams today, all on the PC: it starts `scripts/stream.js --live` as a detached
process, shows the live state from `status.json` (alive if written within 15 s), lists the runs from
`runs/*.json`, shows the log, and keeps keys in `~/.autoamb/keys.json`. All of these read local files under
`out/stream/<project>/<stream>/`. None of it changes for streams run on the PC.

For a host, in steps. Each step works without the next.

1. **Now:**
   - The engine and config reach the host by a push to `main`. `autoamb-deploy.timer` pulls the push within 10
     minutes and restarts the streams that need it, rolling back on failure (ORACLE.md, "Deploys").
   - The audio goes by `host-bundle` and `scp`.
   - The key is copied once, to the host's `~/.autoamb/keys.json`.
   - The Studio isn't involved.
2. **Scripts on the PC (next):** `npm run host -- status|sync|restart <host>` over plain SSH (Windows has
   OpenSSH). `status` copies the host's `status.json` and `runs/` into `out/hosts/<host>/…`. `sync` is
   section 3's manifest sync. `restart` runs systemctl. No server on the host, no open ports.
3. **In the Studio (later):** a Hosts view that reads `out/hosts/<host>/…` with the same code that reads local
   runs (the folder becomes a parameter), plus Sync and Restart buttons that call step 2's code. Only after
   that, if polling over SSH is too slow, a small agent on the host listening on localhost, reached through
   an SSH tunnel (section 2).

**What has to change in the Studio:** the stream readers take a base folder instead of assuming
`streamOutDir`. "Go live" needs a choice of where (this PC or a host). The Changes view needs to say which
release each host is on ("host on X, you're on Y").

## 8. Config changes while a stream is running

**Today:** the streamer reads the config once, at start. A change reaches a running stream only through a
restart. Because the output is a function of (config, T), the restarted stream plays what the *new* config
gives at the current T: it "jumps" to where the new version would be by now.

**The gap:** a plain restart sends nothing for the lead, the wait for the grid and startup (about 1 min). A deploy
avoids that with a **handover** (built 2026-12-11, `src/stream/handover.js`, ORACLE.md "Deploys"):

- The new version starts in the stream's other systemd slot and renders ahead while the old one keeps streaming.
- The old one stops exactly at a grid time T, and the new one sends from T. The only gap is YouTube's reconnect.
- On the VM the new process went on air 1 ms after the old one let go, in a dry run.

The one-connection-per-key limit is why the two don't overlap. Later, if even that matters: a long-lived sender that
keeps the connection, fed by a renderer that can restart freely.

Built on top of it (2026-12-11):

- **Crossfade** (`src/stream/crossfade.js`): the old process saves what it plays from (`config-<pid>.json` in the
  run folder). If the new config differs, the new process renders both for the first `render.handoverFade` s
  (default 20) and mixes them linearly. What both render the same passes through unchanged. An identical config
  (a code-only deploy) costs nothing. Engine code changes still cut at T: the old code can't be rendered.
- **Quiet moment** (`pickHandoverTime` in handover.js): T is the first grid time in the next
  `render.handoverWindow` s (default 20 min) where global intensity is at its base (or at most
  `render.handoverQuiet`), no high is building and no music plays. It prefers a time quiet in both plans, then the
  new one, then the earliest. The new process waits until shortly before T to render. `[now]` in a commit skips
  the wait.
- **Library releases** (`npm run host-sync`, `scripts/host-release.js`): new audio goes into a new release
  folder, and a stream keeps the release it started with. A deploy hands it over to the new one.

**How big the jump is depends on what changed.** The engine already separates these
(`DIRECTOR_FIELDS` in `src/director/stateless.js`; the plan cache key in `soundscape.js`):

| Change | What moves | Jump |
|---|---|---|
| A layer's own sound settings (volume, sets, spacing, files) | that layer only: its random draws are seeded by (seed, layer, …) | small: one layer changes mid-sound |
| What the director reads (tags, triggers, weights, `isConstant`, holdSet…), the director config, adding or removing a layer, the seed | which layers play when | whole scene: a different mix from that moment |
| Global audio settings (chunk length, rates) | everything | whole scene |
| Visuals | the loop: a rebuild (~3 min on 2 cores), then a new encoder | picture cut, plus the restart gap |
| Stream settings (size, fps, bitrate), key, engine code | the encoder or the process | the restart gap |

Still to check: whether loudness normalisation (`src/engine/normalize.js`) couples layers, which would make a
one-layer change shift the others' gain.

**Later, in order of cost:**

1. **Switch in one process at a chunk boundary (medium):** the streamer watches the release pointer and
   loads the new config for chunks from T_s on, with the encoder and connection staying up. This covers
   audio changes only. Visuals or encoder settings still need a handover restart.
2. **Let sounds ring out (medium):** instead of the crossfade, take the old config's events that *started
   before* T_s (so they finish naturally) and the new config's events that start at or after it.

## 9. Open questions

1. Oracle: does the VM get created (capacity; `scripts/oracle/launch-a1.sh` retries), and what do the real
   Arm numbers say? Pay As You Go first? (It's likelier to get capacity and isn't reclaimed when idle, and
   one stream is ~3 % CPU, so a free account's VM would look idle.)
2. The home box's upload speed: how many streams can it carry?
3. Publish from the Studio: an explicit "Publish to host" button, or automatic on save?
4. How long to keep old releases on a host (for rollback)? host-sync keeps 3 (`--keep`).
5. One agent per host managing several streams, or one service per stream?

## 10. Full control of the box from the Studio (plan, 2026-12-13)

**The goal:** add, run and remove streams on the box from the Studio. That covers several projects at once, a new
YouTube stream without pasting keys, and visibility and titles. The Trello cards ("Box: …", "Studio: …",
"YouTube: …") follow these steps. Decided (user, 2026-12-13):

- **Content and code are separate.** Git carries the engine only. A project's content (its config and its audio)
  reaches the box as a **content release**, sent from the Studio, never by a push.
- **YouTube calls run on the box, and keys stay there.** The Studio can show a stream's key on request, for the
  user's own use (rarely needed).

**What's missing today:**

- **One project:** the stream service has no project argument, so it plays the box's default (Dead Space).
  deploy.sh finds status and handover files by stream name alone (`out/stream/*/<stream>`), so two projects
  with a `main` stream would clash.
- **One library:** the box holds one library folder (`~/autoamb-library`). A host-sync of the NZ audio would
  make a release with only NZ files, and the next deploy would move Dead Space onto it.
- **A project's own `audio/` folder is in git** (it holds a `.gitignore`), so on the box it exists, empty, and
  `resolveLibrary` picks it over the box's library setting.
- **Keys are pasted by hand:** youtube-broadcast needs a key already in keys.json.
- **The Studio's box card** shows the open project's streams only, with no YouTube state or box health.

### Step 1: several projects on the box (engine, ships via main)

- **Where a project is on the box:** `~/autoamb-content/<project>/current/` (step 2), or, until Dead Space
  moves, `~/AutoAmb/projects/<folder>`.
- **Service names carry the project:**
  - `autoamb-stream@<project>.<stream>` (and `…:b`) runs that project's stream from its content release.
  - A name with no dot keeps today's meaning: the box's default project. Dead Space's units don't change.
  - One parser, `src/stream/slot.js` (`parseSlot("new-zealand.main:b")` → project, stream, slot), is used by
    stream.js, youtube-broadcast.js and box.js.
  - stream.js sets `AUTOAMB_PROJECT` from it before the config loads.
- **deploy.sh:** a `dir_of <slot>` helper gives `out/stream/<folder>/<stream>` (or the default project's
  folder). `status_file` and `handover_of` use it instead of the `*` glob. `--build-only` already passes the slot.
- **Tests:** `parseSlot`; a deploy dry run on the box with a second project's dry-run stream (no key) before any
  live use.

### Step 2: content releases per project (config and audio, no git)

Today's library release (host-sync, section 3) grows to hold the whole project:

- **A release** is `~/autoamb-content/<project>/releases/<id>/` with `project/` (project.json, layers, tags,
  stream.json and its `stream/` assets, files.json, cache) and `audio/` (the files the layers use). `current`
  points at the live one.
  - Files are stored by hash and hard-linked between releases, as now, so a config-only change sends a few KB.
  - The release's project.json gets its library resolved to its own `audio/`, so the box needs no library
    setting per project.
- **Publish to box** (the Studio; `npm run host-sync` from the command line) sends one project's release. The
  next deploy check hands its running streams over to it, with the 20 s crossfade (section 8). A new stream simply
  starts on it.
- **Libraries shared by projects** are sent once: the release links to blobs, not copies.
- **deploy.sh:** the "audio" mode becomes "content". A stream moves when its project's `current` changes.
  `projects/` in git stops counting as a change a stream uses.
- **Dead Space moves too:** its first content release replaces `~/autoamb-library/audio` and the repo's
  `projects/deadspace` on the box. This replaces the card "Box: switch to library releases".
- **Later:** projects leave the code repo altogether (their own folder or repo on the PC). The Studio already
  works on any folder.

### Step 3: YouTube on the box (`scripts/youtube-broadcast.js` grows)

- **`key`:** makes the stream's key if it has none (`liveStreams.insert`, titled `<folder>/<stream>`) and writes it
  to keys.json (mode 600). It prints only "key made (…last 4)". `key --show` prints the key, for the Studio's
  "Show key" (behind a click, never logged or kept by the Studio). `ensure` runs it first, so a new stream's first
  start needs nothing pasted.
- **`apply`:** title, description, privacy and category from stream.json to the current broadcast and its video
  (`liveBroadcasts.update`, `videos.update`). Works while live.
- **`state --json`:** lifecycle (live / waiting / ended), privacy, watch link, stream health (`liveStreams`
  `status.healthStatus`) and viewers (`videos.list` `liveStreamingDetails`).
- **`forget`:** ends the broadcast (keep the video unlisted, or `--delete`), deletes the YouTube stream
  (`liveStreams.delete`) and removes the key.
- **Quota:** about 50 units per key or update and 1 per list, against 10,000 a day. The Studio asks for state at
  most once a minute per stream.

### Step 4: the Studio

- **box.js status:** every `autoamb-stream@*` unit and every `out/stream/*/*/status.json`, mapped to
  (project, stream) with `parseSlot`. The status script also reports the box's default project, load, memory,
  disk and `egress-watch status --json`.
- **The box card:**
  - every stream on the box, grouped by project, each with Start / Stop / Restart / Log and its YouTube state
    (step 3);
  - box health: CPU, memory, disk, this month's upload against 10 TB, and streams against the limit (`box.maxStreams`
    in autoamb.local.json, 14 now).
- **Add to box** (a short guided flow from a project's stream card):
  1. Publish to box (step 2): the project's content release, config and audio.
  2. The box's engine is new enough (it reports its commit; a missing feature says "deploy first").
  3. Make the key (`youtube-broadcast key` over ssh).
  4. Visibility, title and description (default unlisted), applied with `apply`.
  5. Enable and start the service.

  Gated by audits as today. It refuses when the box is at `maxStreams`.
- **Remove from box:** stop and disable both slots, `youtube-broadcast forget`. Optionally it removes the run folder
  and, when no other stream uses it, the library folder.
- **YouTube fields in the Streams place become editable** (today read-only copy fields), with "Apply to YouTube"
  while the stream is on the box.

### Step 5: the two-stream test

An example soundscape from the NZ files (`projects/nz-example`, library "New Zealand"; the user's
`projects/new-zealand` can start from it) goes to the box through Add to box, unlisted, beside Dead Space. It
measures two streams at once (CPU, memory, underruns) and the first-time flow end to end. The results go into the
performance page.

**Order and size:** steps 1 and 2 are small engine changes but touch the live stream's deploy, so each is tried on
the box with a dry-run stream first. Step 3 is about a day. Step 4 is the largest: the card, the flow and the
fields. Step 5 needs all of them. Steps 1–3 also work from the command line, so the test could start before step 4.

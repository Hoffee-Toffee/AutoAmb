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

- **The CPU is not the limit for loop mode.** Two Zen 3+ cores carried 8 streams with room to spare
  (mean CPU 26–35 %; bursts reach 100 % because every stream renders its chunks at the same moment). Oracle's
  Arm cores are slower per core (not measured yet), but even at half the speed they'd carry the ~6 streams
  that the 10 TB allows at 1080p.
- **So the performance work below is not needed for now.** It becomes worth doing only if streams get much
  heavier (more layers, segment mode) or the host gets much smaller.
- **Bursts:** streams started together render in step. Spreading their chunk grids (a per-stream offset) would
  smooth the peaks; cheap, if it ever matters.
- **Segment mode** (stepped overlays): on 2 cores, 720p15 animated segments keep up with the audio running
  (1.7x), 1080p30 doesn't (0.48x). The whole box does 1080p30 at 1.45x.
- **Loop build:** 193 s on 2 cores, 68 s on the whole box (once per visuals change, then cached).

**First measure, then change.** Node mostly coordinates; FFmpeg does the audio work. So a rewrite of the
coordination in another language gains little by itself. Today, per 15 s chunk:

- one FFmpeg process is started (`src/processor/chunkProcessor.js`) with a filter graph of every sound in the
  chunk, which decodes each source Ogg/MP3 again from its seek point;
- the chunk is written as a 32-bit float WAV to disk, then read back by the writer and piped to the encoder.

**Cheap experiments, in order:**

1. **Profile a chunk:** how its time splits between process start-up, building the graph, decoding and
   filtering. `AUTOAMB_DUMP_DIR` already records each chunk's exact FFmpeg arguments for replaying.
2. **Pre-decoded library on the host:** decode every file once to raw PCM or WAV (~11 GB at 48 kHz stereo
   16-bit; fits Oracle's disk). FFmpeg then reads samples instead of decoding Vorbis every chunk.
3. **Chunks through a pipe, not a file:** skip the WAV round trip through the disk.
4. **A longer-lived FFmpeg per stream,** if start-up turns out to be a real share.

**The big lever, if needed: a native mixer.** A long-running process (Rust: Symphonia to decode, then plain gain
ramps and sums) with a cache of decoded audio could render several times faster, and one process could serve
several streams from the same cache. The streamer already sends raw PCM into the encoder's stdin, so a new
renderer swaps in behind that interface with nothing else changing. It's worth it only if the benches show CPU
running out before the bandwidth limit does (on Oracle: ~6 streams at 1080p).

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

## 6. Open questions

1. Oracle: does the VM get created (capacity), and what do the real Arm numbers say?
2. The home box's upload speed: how many streams can it carry?
3. Publish from the Studio: an explicit "Publish to host" button, or automatic on save?
4. How long to keep old releases on a host (for rollback)?
5. One agent per host managing several streams, or one service per stream?

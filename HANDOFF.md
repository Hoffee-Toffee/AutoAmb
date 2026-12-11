# Handoff: where the work stands (2026-12-11)

For the next chat. Read this first, then the user's latest notes in `C:\Users\Admin\Human Review.md`. What was built
and when is in git history and in each spec's status line. This file only holds what you can't see from the code.

## State

- **Branches.**
  - `feature/audits`: Studio and engine work. Not pushed; the user is reviewing the Studio.
  - `feature/linux-bench`: hosting work, pushed. The VM and the work machine track it.
  - Hosting commits are made on `feature/audits`, cherry-picked to `feature/linux-bench`, pushed, then linux-bench is
    merged back into audits.
- **Tests.** The whole suite passes (539), including on the VM.
- **Restarting the Studio.** The user's Studio server reads the schema once at startup, so it must be restarted after a
  schema change.
- **Not switched on yet (the user's call):**
  - `crossfade: "auto"`, `pickRange`, tag `intensity`, and `stay`;
  - the 35 unpublished `mus_ds2_*` stem layers (built, not listened to);
  - distance on any layer other than annc and the creatures.

## Hosting (details in HOSTING-SPEC.md, ORACLE.md, LINUX.md)

- **The Oracle VM.**
  - `autoamb-a1` at 168.138.11.219 (A1.Flex, 2 OCPU / 12 GB, Ubuntu 24.04).
  - SSH as `ubuntu`, key only. On the PC the alias is `autoamb`.
  - Quota policies cap it at exactly this shape. There is a budget alert at $0.01 actual spend.
  - The egress watcher (`autoamb-egress.timer`) sends ntfy alerts against the 10 TB/month allowance.
  - Bench reports stay on the VM (never committed). Fetch them with `scp`.
- **Work machine.** `tristan@192.168.1.73`, alias `work` on the PC. It's Ubuntu with an i7, and it was used for the
  Linux bench.
- **Sudo.** The user runs every `sudo` command themselves (the VM included). Every SSH command is approval-gated.
- **Capacity.** On the VM, CPU is the limit: 4 loop-mode 1080p streams; a fifth collapses all of them. The plan to raise
  this is in HOSTING-SPEC §4, "CPU: the plan".
- **The 24 h soak.**
  - Started 2026-12-11 18:01 NZDT, on the `debug` stream to private broadcast `LA0DqLiO_eg`.
  - It runs in the tmux sessions `soak` and `soakwatch` on the VM. Logs: `~/soak.log`, and `~/soak-watch.log` every 10
    min.
  - At the end, run `node scripts/youtube-broadcast.js end --stream debug`.
- **Secrets.** They live in `~/.autoamb/` (chmod 600) on each machine and are never printed or committed:
  - `keys.json`: stream keys, by `<project folder>/<stream>`;
  - `youtube-client.json` and `youtube-token.json`;
  - `egress.env`: the ntfy topic.
- **Licensed fonts** (Lucida) are never committed. `host-bundle` packs only the fonts that stream.json uses.

## YouTube (decided with the user)

- **Recording.** The channel may not turn recording off: `recordFromStart:false` gives 403
  `disableRecordingNotAllowed`.
  - So `youtube-broadcast ensure` keeps one long-lived broadcast per stream: auto-stop off, auto-start on, bound to the
    reusable key. A drop or restart stays in the same broadcast, and a video is only made when it ends.
  - `end` keeps the video. A public one becomes unlisted; `--delete` deletes it.
  - The 9 older saved sessions stay.
- **Agreed settings:**
  - DVR on, latency normal, no added delay;
  - live chat on with no slow mode, made-for-kids no, embedding on;
  - title, description and privacy come from stream.json.
- **Profiles.** `debug` is 854×480, 30 fps, 500k video and 128k audio. `main` is 1920×1080, 30 fps, 4500k and 192k.
- **The PC can't stream.** Its upload is too slow, and port 1935 is blocked there, so streams from the PC go through the
  RTMPS tunnel (`src/stream/rtmpsTunnel.js`).

## Next

1. **After the soak:**
   - read the logs, then end the broadcast;
   - systemd stream-service tests (`autoamb-stream@`): restart, `kill -9` and reboot;
   - then an unlisted live test.
2. **Auto-deploy.** Pushes to `main` reach the VM within 10 min (`autoamb-deploy.timer`, ORACLE.md "Deploys"); the VM checkout is on `main`.
3. **CPU plan** (HOSTING-SPEC §4). Profile first, then:
   - an event render cache;
   - sharing chunks between streams;
   - a host-wide render queue with staggered chunk grids.
4. **Small fixes:**
   - the stray "Chunk … processed" log line;
   - the ~75 s pause on a restart (from the 60 s lead).
5. **Audits stage 2.** It waits on the user's Studio review.
   - Naming is open: "agitation" is out. The user wants per-layer stages over time: how a layer fades in and out, and
     its stronger states when it takes the spotlight.
6. **Specs with open parts:**
   - TAGS-SPEC: the forecast line "x % → y %";
   - FILES-SPEC: loop points, the seam graph, snapping epoch and cut fades;
   - STREAM-SPEC: steps 5–7;
   - SPACE-SPEC;
   - PLAN.md: whispers, even rolls, the stems questions.
   - Later or out of scope: scenes and cross-layer triggers, and day/night keyframes.

## How the user likes to work

- **Plan before tuning.** For sound and mix questions that aren't settled, write the options and questions first. Act
  on clear verdicts.
- **Ask for decisions** that need the user's input, and give a recommended option.
- **Agents.** Delegating a smaller independent task to one agent is fine. Don't run UI agent audits unless asked.
- **Commits.** Commit only when asked. When asked, use the branch workflow above.
- **Docs** are kept slim: current state and open questions. History belongs in git.

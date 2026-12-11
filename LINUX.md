# Running AutoAmb on Linux (stream host bench)

Getting the streamer running on an Ubuntu machine, measuring it with `npm run host-bench`, and sending the
report back as a commit. The same steps work on the home Ubuntu box and on an Oracle Cloud VM
([ORACLE.md](ORACLE.md) covers the Oracle parts).

What runs here: the streamer only (`scripts/stream.js`) and the benches. The Studio stays on the Windows PC.
Nothing goes live: every run in the bench is a dry run (rendered, encoded, then discarded).

## What you need

- Ubuntu 22.04, 24.04 or 26.04 (x86-64 or Arm64; for a new machine, the newest LTS), a user with `sudo`, about 3 GB free disk.
- From the Windows PC: the audio bundle (step 3), about 1 GB.
- Time: about 15 min of setup, then the bench runs for 30–60 min on its own.

## 1. Tools: git, Node, FFmpeg

```bash
sudo apt update && sudo apt install -y git curl xz-utils tmux

# Node 24 (the dev box runs 24.13)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
node -v
```

If NodeSource's script doesn't support your Ubuntu yet, use nvm instead (no `sudo`):
`curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash`, open a new shell, then
`nvm install 24`.

FFmpeg: use the static 8.1 build on every machine, so every host runs the same version. Ubuntu 22.04's
apt FFmpeg (4.4) lacks the drawtext option the bar text uses (`y_align`, FFmpeg 6.1+); 24.04's (6.1) works
too. 7.1, the dev box's, is no longer published as a static build. It goes in your home folder (no `sudo`):

```bash
ARCH=$(uname -m | sed 's/x86_64/linux64/; s/aarch64/linuxarm64/')
mkdir -p ~/opt && cd /tmp
curl -fLO "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-${ARCH}-gpl-8.1.tar.xz"
tar -xf "ffmpeg-n8.1-latest-${ARCH}-gpl-8.1.tar.xz"
rm -rf ~/opt/ffmpeg && mv "ffmpeg-n8.1-latest-${ARCH}-gpl-8.1" ~/opt/ffmpeg
cd ~
echo 'export FFMPEG_PATH=$HOME/opt/ffmpeg/bin/ffmpeg FFPROBE_PATH=$HOME/opt/ffmpeg/bin/ffprobe' >> ~/.bashrc
source ~/.bashrc
$FFMPEG_PATH -hide_banner -version | head -1        # ffmpeg version n8.1…
$FFMPEG_PATH -hide_banner -filters | grep drawtext  # must print a line
```

If the download name has changed, pick the `n8.1 … gpl` file (not `shared`) for your architecture
(`linux64` or `linuxarm64`) from <https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases>. AutoAmb uses
`FFMPEG_PATH` / `FFPROBE_PATH` when they're set, else `ffmpeg` and `ffprobe` on the PATH.

## 2. The repo

```bash
git clone https://github.com/Hoffee-Toffee/AutoAmb.git ~/AutoAmb
cd ~/AutoAmb
git checkout feature/linux-bench
npm ci
```

To push the report back later (step 6), git on this machine needs to sign in to GitHub. The simplest is a
fine-grained personal access token limited to this repo with "Contents: read and write"
(GitHub → Settings → Developer settings). Paste it when `git push` asks for a password, and run
`git config --global credential.helper store` first so it's asked only once. Set your name for the commit:

```bash
git config --global user.name "Hoffee Toffee"
git config --global user.email "<your GitHub email>"
```

## 3. The audio

The library isn't in git. On the **Windows PC**, in the repo:

```powershell
npm run host-bundle
scp out/host-bundle-deadspace.tar <user>@<host>:~/
```

This makes a pack of only the files the layers use, plus the project's measurement caches, as one tar, so
the host doesn't measure about 1,400 files again. It also carries the fonts `stream.json` uses that can't
ship in the repo (now Calibri Light for the bar and Lucida Sans Demibold Italic for the logo's version text),
copied from this PC; change the font in the Studio and the next bundle carries the new one. No SSH from
Windows? A USB stick works too.

On the **Linux machine**:

```bash
mkdir -p ~/autoamb-library ~/.fonts
tar -xf ~/host-bundle-deadspace.tar -C ~/autoamb-library
cp -r ~/autoamb-library/cache ~/AutoAmb/projects/deadspace/
cp ~/autoamb-library/fonts/* ~/.fonts/ 2>/dev/null
cat > ~/AutoAmb/autoamb.local.json <<EOF
{ "libraries": { "Amb Cats": "$HOME/autoamb-library/audio" } }
EOF
```

`autoamb.local.json` is per machine and gitignored, as on Windows. The fonts go in `~/.fonts`, never in the
repo (their licences don't allow publishing them). Without them the bar falls back to the bundled DejaVu Sans
and the logo keeps its original "(v0.1)"; the cost is the same either way.

**Updates (pack updates): `host-sync`.** Once the host is set up, one command on the PC sends only what changed
(audio, cache, fonts) into a new library release on the host:

```powershell
npm run host-sync -- --host ubuntu@168.138.11.219     # --dry-run: just say what it would send; --limit 200: KB/s
```

- It uploads at up to 100 KB/s by default, so the connection stays usable. If the line drops it retries; if you stop
  it, running it again carries on from the byte the host has.
- The host keeps releases in `~/autoamb-library/releases/`; unchanged files are hard links (no extra disk).
  `~/autoamb-library/current` points at the one in use. It switches only once every file checks out, then copies
  the cache into the project and the fonts to `~/.fonts`. It keeps the last 3 releases, and any a stream still plays.
- A running stream keeps the release it started with. The next deploy check (within 10 minutes) hands it over to
  the new one (ORACLE.md "Deploys").
- The first sync reuses the files unpacked from the bundle above, so it sends only what changed since. Then
  point the library at `current`, once:

  ```bash
  cat > ~/AutoAmb/autoamb.local.json <<EOF
  { "libraries": { "Amb Cats": "$HOME/autoamb-library/current/audio" } }
  EOF
  ```

  After a handover onto it, the old `~/autoamb-library/audio`, `cache` and `fonts` can go.

## 4. Check it runs

```bash
cd ~/AutoAmb
npm run stream -- --preview 30
```

This builds the 1080p loop (several minutes the first time; it's cached in `out/stream/deadspace/`) and writes
30 s to `out/stream/deadspace/main/preview.mp4`. To look at it, copy it back
(`scp <user>@<host>:~/AutoAmb/out/stream/deadspace/main/preview.mp4 .`).

Optional: `npm test 2>&1 | tee test-linux.log`. Some tests may assume Windows. Commit the log with the report
if anything fails, so the failures can be sorted out.

## 5. The bench

Run it inside `tmux` so it keeps going if SSH drops (`tmux attach` to get back to it):

```bash
tmux new -s bench
cd ~/AutoAmb
npm run host-bench -- --label home-ubuntu
```

Use `--label oracle-a1` on the Oracle VM. What it does (details at the top of `scripts/host-bench.js`):

1. Notes the machine: OS, CPU, cores, CPU quota, memory, disk, Node, FFmpeg.
2. Runs `stream-bench`: audio chunks with 1, 2, 4… workers, and 15 s video segments (STREAM-SPEC 1.3).
3. Builds the main stream's 1080p loop and times it. If it's already cached from step 4, it's not timed; delete
   `out/stream/deadspace/loop-*.mp4` first to time it.
4. Runs 1, 2, 3… real-time dry runs of the stream at once, 5 minutes each, and samples CPU and memory. It stops
   after the first count with an underrun, or once the streams' chunks render under 1.25x real time (one
   more stream would fall behind).

Options: `--quick` (2-minute runs, up to 3 streams, about 15 min in all), `--streams n` (the most to try,
default 8), `--minutes n`, `--stream debug` (the 480p stream), `--upload-mbps n`.

**Upload (home box only).** The stream sends about 4.7 Mbps per 1080p stream, so the home connection's upload
matters as much as the CPU. Measure it with `sudo apt install -y speedtest-cli && speedtest-cli --simple`, or
any speed test, and pass the upload: `--upload-mbps 38`. The report then says how many streams it carries.

## 6. Send the report back

The report is `bench-reports/<label>-<date>.md` (to read) and `.json` (everything, logs included).

```bash
cd ~/AutoAmb
git add bench-reports/ test-linux.log 2>/dev/null
git commit -m "Host bench: <label>"
git push
```

Then on the Windows PC, `git pull` on `feature/linux-bench`, and ask Claude to read the report. If pushing is a
hassle, `scp` the two files back into `bench-reports/` on the PC instead.

## When something goes wrong

| Symptom | Fix |
|---|---|
| `FFmpeg doesn't run` | `$FFMPEG_PATH -version` must work in the shell (a new shell reads `~/.bashrc`); else redo step 1. |
| `The library … isn't here` | Check the path in `autoamb.local.json` and that `~/autoamb-library/audio` has folders in it. |
| `Only n of 67 layer caches` | The cache copy in step 3 was missed. It still works, but the first load measures the files (slow). |
| Loop build fails with a drawtext error | The FFmpeg is too old or has no freetype: use the static build (step 1). |
| `ENOSPC` | The disk is full: `out/` holds the loops and packs (`rm -rf out/packs`). |

# Oracle Cloud VM: from first SSH to a bench report

For the Always Free Arm VM (VM.Standard.A1.Flex, 2 OCPUs, 12 GB, Ubuntu). This starts once the instance is
running and you have its public IP and the SSH key you gave it. The shared steps are in [LINUX.md](LINUX.md);
this file says which to run, in order, and what's different on Oracle.

## Getting the VM when the console says "Out of host capacity"

Melbourne has one availability domain and free Arm capacity comes and goes, so the console's Create often
fails. `scripts/oracle/launch-a1.sh` keeps asking for you: one request about every minute, 1 OCPU / 6 GB
(resized later) and 2 OCPU / 12 GB in turn. It slows down by itself if Oracle rate-limits it. It stops as soon as one works, or if a VM named `autoamb-a1` already exists (so two
copies never make two VMs), or on any error that isn't about capacity.

The VM it makes sets itself up on first boot (`scripts/oracle/cloud-init.yaml`): Node 24, FFmpeg 8.1, the
repo on `feature/linux-bench` with `npm ci`. That is LINUX.md steps 1–2. About 10 minutes after boot,
`~/SETUP-DONE` appears (or `~/SETUP-FAILED`; full log in `/var/log/autoamb-setup.log`).

**Once, before running it:**

1. **A key pair for the VM.** On the home box: `ssh-keygen -t ed25519 -f ~/.ssh/oracle -N ""` gives
   `~/.ssh/oracle` (private) and `~/.ssh/oracle.pub`. Copy the private key to the PC too (`$HOME\.ssh\oracle`)
   to connect from there.
2. **The OCI CLI, signed in.**
   - On the home box (best: it's always on):
     `bash -c "$(curl -L https://raw.githubusercontent.com/oracle/oci-cli/master/scripts/install/install.sh)" -- --accept-all-defaults`,
     then `oci setup config`. It asks for your user and tenancy OCIDs (console → Profile → My profile, and
     → Tenancy), the region (`ap-melbourne-1`), and makes an API key. Then upload the `.pub` key it made under
     My profile → API keys → Add API key → Paste a public key.
   - Or OCI **Cloud Shell** (the `>_` button in the console): already signed in, nothing to install. But it
     closes after about 20 minutes without typing, so it's for a quick try, not for leaving overnight.
3. **A way to hear about it (pick one or both):**
   - **Phone push (ntfy):** install the ntfy app, subscribe to a topic name only you would guess (e.g.
     `autoamb-` plus random letters), and pass it as `NTFY_TOPIC`. You get a push when the VM is up, another
     when its setup is done, and one if the launcher stops on an error.
   - **Oracle email:** console → Developer Services → Notifications → Create topic, then add an Email
     subscription and confirm the email it sends; then Observability → Events Service → Create rule: Service
     "Compute", Event type "Instance - Launch End", action Notifications → that topic.

**Run it** (inside tmux, so it survives logging out):

```bash
tmux new -s launch
cd ~/AutoAmb && git pull
NTFY_TOPIC=<your-topic> SSH_KEY=~/.ssh/oracle.pub bash scripts/oracle/launch-a1.sh
```

Detach with `Ctrl+B` then `D`. It prints the public IP when it works.

**If it gets 1 OCPU / 6 GB,** it doesn't stop there: it waits 30 minutes (for the VM's setup), then tries
to resize it to 2 / 12 every 15 minutes until that works, and notifies you. A resize reboots the VM, so a
stream on it drops for a minute or two (the systemd unit brings it back). Whether a resize that *fails*
reboots too isn't documented: `last reboot` on the VM shows it, and if a failed try ever leaves the VM
stopped, the script starts it again and tells you. `UPGRADE=0` stops at 1 / 6. Running the script again
later picks up the upgrade where it left off. Other settings are at the top of the
script (`FALLBACK=0` for 2 / 12 only, `UBUNTU`, `WAIT`).

**Keeping it going through reboots (instead of tmux).** In tmux it ends if the home box restarts. As a
systemd user service (`scripts/oracle/autoamb-launch.service`) it starts again at boot and keeps going until
the VM is 2 OCPU / 12 GB, then stops for good:

```bash
tmux kill-session -t launch              # never two launchers at once
mkdir -p ~/.config/systemd/user
cp scripts/oracle/autoamb-launch.service ~/.config/systemd/user/
echo 'NTFY_TOPIC=<your-topic>' > ~/.config/autoamb-launch.env
systemctl --user daemon-reload && systemctl --user enable --now autoamb-launch
sudo loginctl enable-linger $USER        # once: user services run from boot, without logging in
journalctl --user -u autoamb-launch -f   # watch it (Ctrl+C stops watching, not the launcher)
```

- **Finished:** when the VM reaches 2 / 12 (or 1 / 6 with `UPGRADE=0`) the script writes
  `~/.autoamb-launch-done`. The unit won't start while that file exists, at boot or otherwise. Delete it to
  run the launcher again.
- **Errors that may pass** (network down after a reboot, an unknown API error) exit 1: it starts again 5
  minutes later, with a push each time. Twelve of those within 2 hours and systemd gives up
  (`systemctl --user reset-failed autoamb-launch && systemctl --user start autoamb-launch` to go again).
- **Errors a retry won't fix** (a limit or quota, a missing key, more than one subnet) exit 2: no restart,
  and a push says why.
- **Stop it by hand:** `systemctl --user disable --now autoamb-launch`.
- After a restart it carries on from Oracle's state, not its own: it finds the VM by name, and the 30-minute
  wait before resizing counts from the VM's creation. A restart doesn't send "the VM is up" again.

**Pay As You Go makes this much likelier to work** (reportedly, trial and free accounts come last for Arm
capacity). See Housekeeping before upgrading.

## 0. Connect

From Windows (PowerShell), with the private key the console gave you (or your own):

```powershell
ssh -i $HOME\.ssh\oracle.key ubuntu@<public-ip>
```

The user is `ubuntu` on Oracle's Ubuntu images. If SSH complains about the key's permissions on Windows, keep
the key under `$HOME\.ssh\`. Optional: an entry in `$HOME\.ssh\config` gives it a short name:

```text
Host oracle
  HostName <public-ip>
  User ubuntu
  IdentityFile ~/.ssh/oracle.key
```

After that, `ssh oracle` and `scp file oracle:~/` work.

## 1. Check you got the right machine

```bash
uname -m     # aarch64
nproc        # 2
free -g      # ~11 total
df -h /      # ~45 GB, mostly free
```

If `nproc` says 1 or memory is about 1 GB, it's the AMD micro shape, which is too small. Make an A1.Flex
instance instead.

## 2. Set up (LINUX.md steps 1–3)

If the VM came from `launch-a1.sh`, steps 1 and 2 are done already (check `~/SETUP-DONE`): only the GitHub
token for pushing (end of step 2) and step 3 are left.

- **[LINUX.md step 1](LINUX.md#1-tools-git-node-ffmpeg):** tools. The FFmpeg commands pick the `linuxarm64` build by
  themselves.
- **[Step 2](LINUX.md#2-the-repo):** clone the repo and set up a GitHub token for pushing.
- **[Step 3](LINUX.md#3-the-audio):** on the PC, `npm run host-bundle`, then `scp out/host-bundle-deadspace.tar oracle:~/`.
  The upload is about 1 GB; uploads into Oracle are free (only outbound data counts toward the 10 TB).
  Then unpack it on the VM and write `autoamb.local.json` as LINUX.md shows.

Nothing needs opening in Oracle's firewall (the security list or iptables): the stream and git only make
outbound connections.

## 3. Check it runs (LINUX.md step 4)

```bash
cd ~/AutoAmb && npm run stream -- --preview 30
```

The first loop build on Arm is the first real number: the dev box took about 6 minutes for the 120 s 1080p loop.

## 4. The bench (LINUX.md step 5)

```bash
tmux new -s bench
cd ~/AutoAmb
rm -f out/stream/deadspace/loop-*.mp4     # so the loop build is timed fresh
npm run host-bench -- --label oracle-a1
```

Leave `--upload-mbps` out: Oracle's VM bandwidth (about 1 Gbps per OCPU) isn't the limit here. Detach with
`Ctrl+B` then `D`, log out, and `tmux attach -t bench` later. A full run takes 30–60 minutes.

What to look for in the report, on top of the home box's:

- **Steal %:** CPU time the hypervisor gave to other tenants. Above a few percent, the free VM is oversold
  and the numbers will vary between runs.
- **CPU while streaming:** Oracle may reclaim an Always Free VM whose 95th-percentile CPU stays under 20 % for
  7 days (network and memory under 20 % too). The home box's numbers say one stream uses about 0.06 of a
  core: about 3 % of this VM, well under that. So a free-tier account streaming one or two streams looks
  idle to Oracle. Pay As You Go accounts aren't reclaimed: another reason to upgrade before relying on it.

## 5. Send it back (LINUX.md step 6)

Not through git: the repo is public, and Oracle's terms forbid disclosing benchmarks of its services (see
Housekeeping). `bench-reports/oracle-*` is gitignored (except the home box's `oracle-sim-*` stand-in), so the
report stays on the VM. From the Windows PC:

```powershell
scp oracle:~/AutoAmb/bench-reports/oracle-a1-* bench-reports/
```

It's ignored here too, so it's read locally and never pushed. Numbers drawn from it for HOSTING-SPEC are written
as sizing for our own load ("one stream fits in N % of the VM"), not as a published benchmark of Oracle.

## Deploys: push to main

`autoamb-deploy.timer` checks GitHub for a new `main` every 10 minutes, on the clock (:00, :10 …), and runs
`scripts/oracle/deploy.sh`. Pushing to `main` is the only step; the script's header covers the details.

- **What it does:**
  - updates the checkout and runs `npm ci` if dependencies changed;
  - refreshes the installed units;
  - moves running streams onto the new version one at a time, and only for changes a stream uses (the loop is
    built first).
- **Handover:** each stream has two slots, `autoamb-stream@<s>` and `autoamb-stream@<s>:b`.
  - The deploy starts the idle slot on the new version.
  - It renders ahead while the old one keeps streaming, then takes over at a set time (`src/stream/handover.js`):
    the first quiet moment in the next 20 minutes (global intensity at its base, no high building, no music). The
    push says when. `[now]` in a commit message skips the wait.
  - Viewers lose only YouTube's reconnect, a few seconds. On the VM the new process went on air 1 ms after the old
    one stopped.
  - If the config changed, the new one crossfades from the old config to the new over 20 s after that time
    (`src/stream/crossfade.js`); whatever both render the same is unchanged.
  - The new slot is then enabled for boot. To see which slot is streaming: `systemctl list-units 'autoamb-stream@*'`.
  - A stream still running a version from before handovers gets a plain restart instead (~1 min off air).
- **If something fails** (`npm ci`, the loop build, a new slot that never takes over, or a stream that won't stay up
  for 2 minutes): it rolls back and marks the commit bad. If the new slot fails before taking over, the old stream
  never stopped. Either way it pushes the result to the egress ntfy topic.
- **To deploy right away:** `sudo systemctl start autoamb-deploy`.
- **Content (config and audio) isn't in git** (HOSTING-SPEC §10). `npm run host-sync -- --host ubuntu@<ip> --project
  <dir>` on the PC sends a project's content release: its config, cache and the audio its layers use, into
  `~/autoamb-content/<project>/` (only what changed is sent). The next deploy check hands that project's running
  streams over to it, with no push needed.
  - **Several projects:** `autoamb-stream@<project>.<stream>` (and `…:b`) runs a project's stream from its content
    release. A bare name (`debug`) is the box's default project from the checkout, as before.
  - **A new stream:** publish its project, then `sudo systemctl enable --now autoamb-stream@<project>.<stream>`.
    The unit's first step (`youtube-broadcast ensure`) makes its YouTube key and broadcast.
  - **A project still run from the checkout** (Dead Space until it moves): `host-sync --library` sends its audio
    into a library release instead (LINUX.md step 3). Send audio before pushing a config that needs it: a new slot
    that can't find a listed file doesn't take over (the old one streams on), and the push names the files.
  - **Moving onto a release:** once the default project has a content release, the next deploy hands its
    checkout streams (`debug`, `main:b`) over to the release's slots (`<project>.<stream>`: the same run folder
    and key), and only those start at boot from then on.
  - **Handovers use both of YouTube's ingests:** the new process connects to the other one (primary or backup,
    the same key) at the handover time instead of waiting for the old connection to close, and the next handover
    goes back. On for every stream on the box (`AUTOAMB_HANDOVER_INGEST=alternate` in `autoamb-stream@.service`,
    since 22-12, after a test on the DS debug stream); `same` waits as before. A project can also set
    stream.json `render.handoverIngest`, and `--handover-ingest` wins for one run.
- **From the Studio:** the Streams panel has the box's card (`src/studio/box.js`, the address in `autoamb.local.json`
  as `box.host`). It shows what the box runs against origin/main, its library release, and its last and next deploy.
  Its buttons are Check audio / Send audio (host-sync), Deploy check now, and per stream Start / Stop / Restart / Log
  (`sudo -n systemctl` over ssh). Test streams run there, not on the PC.
- **One-time install** (the checkout on `main`):

  ```bash
  git -C ~/AutoAmb checkout main
  sudo cp ~/AutoAmb/scripts/oracle/autoamb-deploy.{service,timer} /etc/systemd/system/
  sudo systemctl daemon-reload && sudo systemctl enable --now autoamb-deploy.timer
  journalctl -u autoamb-deploy -n 50     # what each deploy did
  ```

- **The box's own files** (units, timers and settings) are listed in `scripts/oracle/box-files.txt` with where each
  goes. The deploy installs any that are new or changed (sudo -n) and turns a new timer on, so after the one-time
  install above a new timer or setting is just a push. Two of them:
  - **Automatic Ubuntu updates** would restart the streams and a running deploy: `needrestart` restarts services that use
    an upgraded library (it did at 19:51 on 2026-12-11). `needrestart-autoamb.conf` leaves them out; they pick up new
    libraries at the next deploy.
  - **Which updates:** Ubuntu installs only security updates by itself. `unattended-upgrades-autoamb.conf` adds the
    regular 24.04 fixes, so they don't pile up. A new release (24.04 to 26.04) stays a planned, manual step.

## Housekeeping

- **Trial:** the first 30 days come with credit (shown in your local currency). Keep A1 at 2 OCPUs / 12 GB in
  total, or the VM is disabled when the trial ends. Paid shapes bought with the credit stop at the trial's end
  unless the account is upgraded.
- **Pay As You Go:** Always Free resources stay free; only what goes past them is billed. The things to watch:
  more than 2 OCPU / 12 GB of A1, block storage past 200 GB in total (boot volumes count), and outbound data
  past 10 TB a month (6 streams at 1080p is about 9 TB). Some people report a temporary card hold when
  upgrading.
- **Quotas, the hard cap:** a budget only emails; a quota policy refuses to create anything past it. Two
  policies in the root compartment, statements in `scripts/oracle/`:
  - `autoamb-allow` (`quota-allow.json`): compute is zeroed except A1 at 2 OCPU / 12 GB, block storage capped
    at 200 GB and 5 backups with no replicas, object storage at 20 GB, and the paid identity domain and vault
    kinds at 0.
  - `autoamb-zero` (`quota-zero.json`): every other paid service zeroed (databases, AI, load balancers,
    Kubernetes, file storage...). Left alone: networking, identity, logging, notifications, vaults' free kind,
    security tools, Cloud Shell, Resource Manager.

  Applied from a machine with the CLI (`T` is the tenancy OCID from `~/.oci/config`):

  ```bash
  oci limits quota create -c "$T" --name autoamb-allow --description "AutoAmb: Always Free A1, storage caps" \
    --statements file://scripts/oracle/quota-allow.json
  oci limits quota create -c "$T" --name autoamb-zero --description "AutoAmb: no paid services" \
    --statements file://scripts/oracle/quota-zero.json
  ```

  Quotas only stop new resources and resizes; nothing existing is touched. A quota refusal looks like a limit
  error, so the launcher stops and pushes a notification rather than retrying. To use something new later,
  remove its `zero` line (Governance → Quota Policies). What a quota can't cap: **outbound data** past
  10 TB a month. Six 1080p streams come to about 9 TB, so the budget alert stays for that.
- **Budget alert:** Billing → Budgets → a $1 budget with an email alert catches anything that isn't free.
- **Terms (Cloud Services Agreement, online, SG, v040119):** two clauses matter here.
  - §1.3(b) forbids performing *or disclosing* "any benchmarking or availability testing of the Services".
    Sizing our own stream's load is fine to do; the `oracle-*` bench reports stay off the public repo (step 5),
    and the numbers aren't posted as an Oracle benchmark.
  - §3.3, §8.1 and §10.1: the stream's content, and the rights to it, are entirely ours. Sending it to YouTube
    is "a distribution by You and not by Oracle", we'd have to defend Oracle against any infringement claim,
    and infringement breaks the acceptable use policy, which §9.3 lets Oracle suspend for.
  - Otherwise: Singapore law and courts; Oracle's liability is capped at what was paid in the last 12 months
    (about nothing on the free tier), so the VM is never the only copy of anything; notices can come by email.
- **Updates:** `sudo apt upgrade` now and then; reboots don't lose anything (the disk persists).
- **Leaving it idle:** after the bench nothing runs, and an idle Always Free VM (under 20 % for 7 days, above)
  may be reclaimed and deleted. Keep anything you need from it in git. Community reports (not Oracle's docs)
  say a Pay As You Go account isn't reclaimed and is still billed nothing within the free limits; that's the
  step to take once it's going to stream for real.

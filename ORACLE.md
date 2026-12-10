# Oracle Cloud VM: from first SSH to a bench report

For the Always Free Arm VM (VM.Standard.A1.Flex, 2 OCPUs, 12 GB, Ubuntu). This starts once the instance is
running and you have its public IP and the SSH key you gave it. The shared steps are in [LINUX.md](LINUX.md);
this file says which to run, in order, and what's different on Oracle.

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
  7 days (network and memory under 20 % too). One live stream should be above that, which the report shows.

## 5. Send it back (LINUX.md step 6)

```bash
git add bench-reports/ && git commit -m "Host bench: oracle-a1" && git push
```

## Housekeeping

- **Trial:** the first 30 days have $300 of credit. Keep A1 at 2 OCPUs / 12 GB in total, or the VM is
  disabled when the trial ends.
- **Budget alert:** Billing → Budgets → a $1 budget with an email alert catches anything that isn't free.
- **Updates:** `sudo apt upgrade` now and then; reboots don't lose anything (the disk persists).
- **Leaving it idle:** after the bench nothing runs, and an idle Always Free VM (under 20 % for 7 days, above)
  may be reclaimed and deleted. Keep anything you need from it in git. Community reports (not Oracle's docs)
  say a Pay As You Go account isn't reclaimed and is still billed nothing within the free limits; that's the
  step to take once it's going to stream for real.

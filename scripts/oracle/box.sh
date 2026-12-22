#!/usr/bin/env bash
# The box over a key that can run nothing else: a look at it, and the Studio's controls. Its authorized_keys line:
#   restrict,command="/home/ubuntu/AutoAmb/scripts/oracle/box.sh" ssh-ed25519 AAAA... autoamb-status
# ssh runs this whatever was asked; the asked-for command is in $SSH_ORIGINAL_COMMAND, only read as words (never run
# by a shell). It never prints keys.json or stream keys. New commands come only through a commit on main (the deploy).
#   look:    status | streams | logs <project.stream> [lines] | heartbeat [lines] | deploy [lines] | egress | upgrades
#            | motd | timers | runs <project/stream> | report | studio-status | help
#   control: stream start|stop|restart <p.s> | remove <p.s> [video] [content] | youtube state|key|ensure|end|forget|apply <p.s> [..] | youtube-token (stdin) | deploy-now
set -u
read -r -a w <<<"${SSH_ORIGINAL_COMMAND:-${*:-help}}"
cmd=${w[0]:-help}
arg=${w[1]:-}
n=${w[2]:-${w[1]:-}}
lines() { [[ $1 =~ ^[0-9]{1,4}$ ]] && echo "$1" || echo "$2"; }
nz() { TZ=Pacific/Auckland date "$@"; }
journal() { journalctl --no-pager -o short-iso "$@"; }
streams() {
  for u in $(systemctl list-units --plain --no-legend 'autoamb-stream@*' | awk '{print $1}'); do
    printf '%-44s %s, since %s, restarts %s, at boot: %s\n' "$u" "$(systemctl show -p ActiveState --value "$u")" \
      "$(nz -d "$(systemctl show -p ActiveEnterTimestamp --value "$u")" '+%d-%m %H:%M')" "$(systemctl show -p NRestarts --value "$u")" \
      "$(systemctl is-enabled "$u" 2>/dev/null || true)"
  done
}
heartbeat_state() {
  node -e '
    const j = JSON.parse(require("fs").readFileSync(process.env.HOME + "/.autoamb/heartbeat.json", "utf8"))
    const t = (s) => s ? new Date(s * 1000).toLocaleString("en-NZ", { timeZone: "Pacific/Auckland" }) : "-"
    console.log("healthy", j.healthy, "| last ping", t(j.lastPing), "| last problem", t(j.lastBad))
    for (const [s, v] of Object.entries(j.last ?? {})) console.log(" ", s, "underruns", v.underruns)
    if (Object.keys(j.problems ?? {}).length) console.log("problems:", JSON.stringify(j.problems))' 2>/dev/null || echo "no heartbeat state"
}
egress() {
  node -e '
    const j = JSON.parse(require("fs").readFileSync(process.env.HOME + "/.autoamb/egress.json", "utf8"))
    const s = j.samples ?? [], z = s.at(-1), a = s.find((x) => x.t > z.t - 864e5)
    const day = a && z.t > a.t ? (z.total - a.total) / 1e9 / ((z.t - a.t) / 864e5) : 0
    const d = new Date(), end = new Date(d.getFullYear(), d.getMonth() + 1, 1), left = (end - d) / 864e5
    console.log(`${j.month}: ${(j.total / 1e9).toFixed(1)} GB so far, ${day.toFixed(1)} GB/day now, ~${(j.total / 1e9 + day * left).toFixed(0)} GB by month end (free: 10240 GB)`)' 2>/dev/null || echo "no egress state"
}
# ── For the control commands ──
# The box's default project (its streams may run under the bare stream name).
default_project() {
  (cd "$HOME/AutoAmb" && node --input-type=module -e 'import path from "path"; const { defaultProjectDir } = await import(path.resolve("src/project/load.js")); console.log(path.basename(defaultProjectDir()))' 2>/dev/null)
}
# slot_of <project.stream>: sets project, stream, default and slot (the unit name the box uses for it).
slot_of() {
  [[ ${1:-} =~ ^([a-z0-9_-]+)\.([a-z0-9_-]+)$ ]] || return 1
  project=${BASH_REMATCH[1]} stream=${BASH_REMATCH[2]} default=$(default_project) slot=$1
  has() { systemctl list-units --all --plain --no-legend "autoamb-stream@$1.service" "autoamb-stream@$1:b.service" 2>/dev/null | grep -q . ||
    ls /etc/systemd/system/multi-user.target.wants/ 2>/dev/null | grep -qE "^autoamb-stream@$1(:b)?\.service$"; }
  if ! has "$slot" && [ "$project" = "$default" ] && has "$stream"; then slot=$stream; fi
  return 0
}
# What the Studio's box card shows, as key=value lines (src/studio/box.js parseStatus).
studio_status() {
  cd "$HOME/AutoAmb" 2>/dev/null || { echo "norepo=1"; return 0; }
  echo "commit=$(git log -1 --format='%H|%h|%cI|%s')"
  echo "branch=$(git rev-parse --abbrev-ref HEAD)"
  echo "library=$(readlink ~/autoamb-library/current 2>/dev/null)"
  echo "bad=$(head -c 200 ~/.autoamb/deploy-bad 2>/dev/null | tr '\n' ' ')"
  echo "projects=$([ -f src/stream/slot.js ] && echo 1)"
  echo "default=$(default_project)"
  ts() { [ -n "$1" ] && date -d "$1" +%s 2>/dev/null; }
  echo "deploy=$(systemctl show autoamb-deploy -p ActiveState --value)|$(systemctl show autoamb-deploy -p Result --value)|$(ts "$(systemctl show autoamb-deploy -p ExecMainExitTimestamp --value)")"
  echo "next=$(ts "$(systemctl show autoamb-deploy.timer -p NextElapseUSecRealtime --value)")"
  # The memory a unit's processes hold (RSS): the cgroup's own figure counts the decode cache's file pages too.
  rss() { local p; p=$(tr '\n' , < "/sys/fs/cgroup$(systemctl show -p ControlGroup --value "$1")/cgroup.procs" 2>/dev/null); [ -n "$p" ] && ps -o rss= -p "${p%,}" | awk '{s += $1} END {print s * 1024}'; }
  local u f d
  for u in $(systemctl list-units 'autoamb-stream@*' --all --plain --no-legend 2>/dev/null | awk '{print $1}'); do
    echo "unit=$u|$(systemctl show -p ActiveState --value "$u")|$(systemctl show -p SubState --value "$u")|$(systemctl is-enabled "$u" 2>/dev/null)|$(rss "$u")|$(systemctl show -p CPUUsageNSec --value "$u")|$(ts "$(systemctl show -p ActiveEnterTimestamp --value "$u")")"
  done
  # enabled for boot: the instances' links (list-unit-files shows only the template)
  ls /etc/systemd/system/multi-user.target.wants/ 2>/dev/null | grep -E '^autoamb-stream@.+\.service$' | sed 's/^/enabled=/'
  for f in out/stream/*/*/status.json; do [ -f "$f" ] && echo "status=$f|$(tr -d '\n' < "$f")"; done
  for d in ~/autoamb-content/*/; do [ -e "$d/current" ] && echo "content=$(basename "$d")|$(basename "$(readlink -f "$d/current")")"; done
  echo "cores=$(nproc)"
  echo "load=$(cut -d' ' -f1-3 /proc/loadavg)"
  echo "mem=$(awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{print t "|" a}' /proc/meminfo)"
  echo "disk=$(df -Pk ~ | awk 'NR==2{print $2 "|" $4}')"
  # This month's upload from the egress watcher's state (read only: running it would take a sample).
  echo "egress=$(node -e 'const s = require(process.env.HOME + "/.autoamb/egress.json"); const x = s.samples || []; const a = x[Math.max(0, x.length - 13)], b = x[x.length - 1]; console.log(JSON.stringify({ month: s.month, sent: s.total, rate: a && b && b.t > a.t ? (b.total - a.total) / ((b.t - a.t) / 1000) : null }))' 2>/dev/null)"
  echo "now=$(date +%s)"
}
case $cmd in
  status)
    echo "== $(hostname), $(nz '+%a %d-%m %H:%M NZ'), up $(uptime -p | sed 's/^up //'), load $(cut -d' ' -f1-3 /proc/loadavg)"
    streams
    free -h | awk 'NR==2{print "memory: " $3 " used of " $2 ", " $7 " available"}'
    df -h / | awk 'NR==2{print "disk: " $3 " used of " $2 " (" $5 ")"}'
    df -h /dev/shm | awk 'NR==2{print "memory files (/dev/shm, the decode cache): " $3 " used of " $2 " (" $5 ")"}'
    egress
    heartbeat_state
    [ -f /run/reboot-required ] && echo "reboot pending for: $(tr '\n' ' ' </run/reboot-required.pkgs 2>/dev/null)"
    ;;
  streams) streams ;;
  logs)
    [[ $arg =~ ^[a-z0-9-]+\.[a-z0-9-]+$ ]] || { echo "logs <project.stream> [lines], e.g. logs deadspace.debug 50"; exit 2; }
    journal -u "autoamb-stream@$arg*" -n "$(lines "${w[2]:-}" 40)" ;;
  heartbeat) heartbeat_state; journal -u autoamb-heartbeat -n "$(lines "$n" 15)" | grep -v -E 'Started|Finished|Deactivated|Consumed' ;;
  deploy) journal -u autoamb-deploy -n "$(lines "$n" 30)" | grep -v -E 'Started|Finished|Deactivated|Consumed' ;;
  egress) egress ;;
  upgrades)
    systemctl list-timers --no-legend apt-daily-upgrade.timer autoamb-reboot.timer
    tail -n 5 /var/log/unattended-upgrades/unattended-upgrades.log 2>/dev/null
    [ -f /run/reboot-required ] && echo "reboot pending for: $(tr '\n' ' ' </run/reboot-required.pkgs 2>/dev/null)" || echo "no reboot pending" ;;
  motd)
    # What a login shows (system information, updates waiting, a new release), worked out now, less the adverts.
    landscape-sysinfo 2>/dev/null | sed '/^\s*$/d'
    sed '/^\s*$/d; /https\?:\/\//d; /^Learn more/d' /var/lib/update-notifier/updates-available 2>/dev/null
    sed '/^\s*$/d' /var/lib/ubuntu-release-upgrader/release-upgrade-available 2>/dev/null
    [ -f /run/reboot-required ] && echo "*** System restart required ***" ;;
  report) cat "$HOME/.autoamb/report-last.txt" 2>/dev/null || echo "no report yet" ;;
  timers) systemctl list-timers --no-legend 'autoamb-*' apt-daily.timer apt-daily-upgrade.timer ;;
  runs)
    [[ $arg =~ ^[a-z0-9-]+/[a-z0-9-]+$ ]] || { echo "runs <project/stream>, e.g. runs deadspace/debug"; exit 2; }
    cd "$HOME/AutoAmb/out/stream/$arg/runs" 2>/dev/null || { echo "no runs for $arg"; exit 2; }
    node -e '
      const fs = require("fs"), all = []
      for (const f of fs.readdirSync(".").filter((f) => f.endsWith(".json")).sort().slice(-3)) all.push(...JSON.parse(fs.readFileSync(f)).chunks)
      const ts = all.map((c) => c.took).sort((a, b) => a - b), q = (p) => ts[Math.floor((ts.length - 1) * p)]
      const m = all.filter((c) => c.due != null).map((c) => c.due - c.r1).sort((a, b) => a - b)
      console.log(`${all.length} chunks: render p50 ${q(0.5)} s, p99 ${q(0.99)} s, max ${ts.at(-1)} s; least margin ${m[0]?.toFixed(1)} s`)' ;;
  # ── Control: what the Studio's box card does (and Claude's tests of it), one named command each ──
  # A stream is <project>.<stream>; its two slots are autoamb-stream@<slot> and @<slot>:b. Units of the
  # default project may still carry the bare stream name: whichever form the box has is used.
  studio-status) studio_status ;;
  stream)
    # stream start|stop|restart <project.stream>
    target=${w[2]:-}
    [[ $arg =~ ^(start|stop|restart)$ ]] && slot_of "$target" || { echo "stream start|stop|restart <project.stream>"; exit 2; }
    a=autoamb-stream@$slot.service b=autoamb-stream@$slot:b.service
    running=; for x in $a $b; do systemctl is-active -q "$x" && running=$x; done
    case $arg in
      start)
        [ -n "$running" ] && { echo "already running: $running"; exit 3; }
        u=$a; systemctl is-enabled -q "$b" 2>/dev/null && u=$b
        systemctl is-enabled -q "$a" 2>/dev/null || systemctl is-enabled -q "$b" 2>/dev/null || sudo -n systemctl enable -q "$u"
        sudo -n systemctl reset-failed "$u" 2>/dev/null
        sudo -n systemctl start --no-block "$u" && echo "started $u" ;;
      stop) sudo -n systemctl stop --no-block "$a" "$b" && echo "stopping $slot" ;;
      restart)
        [ -z "$running" ] && { echo "not running"; exit 3; }
        sudo -n systemctl restart --no-block "$running" && echo "restarting $running" ;;
    esac ;;
  remove)
    # remove <project.stream> [video] [content]: stop and disable both slots, take it off YouTube (the
    # broadcast ended; its video kept unlisted, or deleted with "video"), remove its run folder; with
    # "content", also the project's content release if no other stream of it is left.
    slot_of "$arg" || { echo "remove <project.stream> [video] [content]"; exit 2; }
    opts=" ${w[*]:2} "
    a=autoamb-stream@$slot.service b=autoamb-stream@$slot:b.service
    sudo -n systemctl disable -q --now "$a" "$b" 2>/dev/null; sudo -n systemctl reset-failed "$a" "$b" 2>/dev/null
    echo "stopped and disabled $slot"
    cd "$HOME/AutoAmb" || exit 1
    if [[ $opts == *" video "* ]]; then node scripts/youtube-broadcast.js forget --stream "$slot" --delete 2>&1 | tail -5
    else node scripts/youtube-broadcast.js forget --stream "$slot" 2>&1 | tail -5; fi
    rm -rf "out/stream/$project/$stream" && echo "removed out/stream/$project/$stream"
    if [[ $opts == *" content "* ]]; then
      left=$(ls /etc/systemd/system/multi-user.target.wants/ 2>/dev/null | grep -E '^autoamb-stream@.+\.service$' | sed -E 's/^autoamb-stream@//; s/(:b)?\.service$//' |
        while read -r s; do [[ $s == *.* ]] && echo "${s%%.*}" || echo "$default"; done | grep -cx "$project")
      if [ "$left" = 0 ] && [ -d "$HOME/autoamb-content/$project" ]; then rm -rf "$HOME/autoamb-content/$project" && echo "removed $project's content"
      else echo "kept $project's content (other streams use it)"; fi
    fi ;;
  youtube)
    # youtube state|key|ensure|end|forget|apply <project.stream> [...]
    #   apply takes one more word: base64 of JSON {title, description, privacy, category} (so spaces and
    #   new lines survive ssh). forget takes "video" to delete the video too. There is no way to show a key.
    target=${w[2]:-}
    [[ $arg =~ ^(state|key|ensure|end|forget|apply)$ ]] && slot_of "$target" || { echo "youtube state|key|ensure|end|forget|apply <project.stream> [base64 json | video]"; exit 2; }
    cd "$HOME/AutoAmb" || exit 1
    extra=${w[3]:-}
    case $arg in
      apply)
        [[ $extra =~ ^[A-Za-z0-9+/=]+$ ]] || { echo "apply needs base64 JSON"; exit 2; }
        node -e '
          const f = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8")), args = ["scripts/youtube-broadcast.js", "apply", "--stream", process.argv[1]]
          for (const k of ["title", "description", "privacy", "category"]) if (typeof f[k] === "string" && f[k] !== "") args.push("--" + k, f[k])
          const r = require("child_process").spawnSync("node", args, { stdio: "inherit" }); process.exit(r.status ?? 1)' "$slot" "$extra" ;;
      forget) if [ "$extra" = video ]; then node scripts/youtube-broadcast.js forget --stream "$slot" --delete; else node scripts/youtube-broadcast.js forget --stream "$slot"; fi ;;
      *) node scripts/youtube-broadcast.js "$arg" --stream "$slot" ;;
    esac ;;
  youtube-token)
    # The Studio's YouTube sign-in, on stdin ({ refresh_token, scope, obtained }, at most 4 KB): saved as
    # ~/.autoamb/youtube-token.json (mode 600, the old one kept as .old), then checked by asking YouTube for
    # the channel. Prints only the channel's name, never the token. A sign-in that doesn't work is not kept.
    cd "$HOME/AutoAmb" || exit 1
    node --input-type=module -e '
      import fs from "node:fs"
      const dir = process.env.HOME + "/.autoamb", file = dir + "/youtube-token.json", tmp = file + ".new"
      const text = fs.readFileSync(0, "utf8")
      if (text.length > 4096) { console.log("too big for a sign-in"); process.exit(2) }
      let j
      try { j = JSON.parse(text) } catch { console.log("not a sign-in (not JSON)"); process.exit(2) }
      if (typeof j.refresh_token !== "string" || !j.refresh_token) { console.log("not a sign-in (no refresh token)"); process.exit(2) }
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ refresh_token: j.refresh_token, scope: j.scope ?? null, obtained: j.obtained ?? new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 })
      const { youtube } = await import(process.cwd() + "/src/stream/youtubeApi.js")
      try {
        const c = (await youtube({ tokenFile: tmp }).call("GET", "channels", { part: "snippet", mine: true })).items?.[0]
        if (fs.existsSync(file)) fs.copyFileSync(file, file + ".old")
        fs.renameSync(tmp, file)
        console.log(c ? "signed in as " + c.snippet.title : "signed in (no channel on this account)")
      } catch (e) {
        fs.rmSync(tmp, { force: true })
        console.log("YouTube refused this sign-in, kept the old one: " + String(e.message).split(";")[0])
        process.exit(1)
      }' ;;
  deploy-now) sudo -n systemctl start --no-block autoamb-deploy && echo "deploy check started" ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' ;;
esac

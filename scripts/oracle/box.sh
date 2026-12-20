#!/usr/bin/env bash
# Read-only look at the box, for a key that can run nothing else. Its line in ~/.ssh/authorized_keys:
#   restrict,command="/home/ubuntu/AutoAmb/scripts/oracle/box.sh" ssh-ed25519 AAAA... autoamb-status
# ssh then runs this whatever command was asked for; the asked-for command is in $SSH_ORIGINAL_COMMAND
# and is only read as words here (never run by a shell). It never prints keys.json or stream keys.
# New commands come only through a commit on main (the deploy), so each one is reviewed.
#   box.sh status | streams | logs <project.stream> [lines] | heartbeat [lines] | deploy [lines]
#          | egress | upgrades | motd | timers | runs <project/stream> | report | help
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
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' ;;
esac

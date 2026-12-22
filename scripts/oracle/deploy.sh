#!/usr/bin/env bash
# Deploy: bring this host's checkout up to origin/main and move the running streams onto it when needed, or onto
# a new library release (npm run host-sync).
# autoamb-deploy.timer runs it every 10 minutes (:00, :10 …), through autoamb-deploy.service. Pushing to main (or
# running host-sync) is the only step: there is nothing to run by hand.
#
# What one run does:
#   1. Fetches main. If nothing is new (or the new commit already failed here), it only checks content: a stream
#      whose release isn't the one `current` points at now is handed over (step 5). That is a project's content
#      release (~/autoamb-content/<project>/current: config and audio, npm run host-sync), or for a project still in
#      the checkout its library release (status.json `library`).
#   2. Moves the checkout to it (a hard reset, so a force-push works too). Tracked files edited on the
#      host stop it: it says so once and touches nothing.
#   3. Runs `npm ci` when package.json or package-lock.json changed.
#   4. Installs the box's own files (scripts/oracle/box-files.txt: units, timers, settings) that are new or
#      changed, then daemon-reload; a new timer is turned on. This uses sudo -n; without it, it says so and
#      carries on. It also runs at the start of every run, so a file the last deploy couldn't install is retried.
#   5. Moves the running streams onto the new version, but only if something a stream uses changed
#      (docs, tests, the Studio and the site don't count), or its release did. Each stream first builds its loop at
#      low priority while the old one keeps playing. Then, one stream at a time:
#      - Handover (src/stream/handover.js): each stream has two slots, autoamb-stream@<s> and
#        autoamb-stream@<s>:b. The idle slot starts on the new version and takes over at a set time: a quiet moment
#        in the next 20 minutes (stream.json render.handoverWindow), said in the push. The old one streams until
#        then. Off air: only YouTube's reconnect, a few seconds. If the new one fails before it takes over (say,
#        audio the config lists isn't in the release), the old one never stops. Then the new slot is enabled for
#        boot and the old one disabled.
#        A commit with "[now]" in its message skips the wait for a quiet moment (or by hand:
#        touch ~/.autoamb/handover-now, then sudo systemctl start autoamb-deploy).
#      - A plain restart (off air for the lead and the wait for the grid, ~1 min) when the running
#        process is a version from before handovers.
#      Each must then stay up for 2 minutes.
#      A stream of the default project still run from the checkout (a bare slot: "debug", "main:b") once that
#      project has a content release is handed over to its release's slot (<project>.<stream>: the same run folder
#      and key), which then starts at boot in place of both old slots.
#   6. If any step fails, it goes back to the old commit, restarts what it had touched, marks the new
#      commit bad (~/.autoamb/deploy-bad, so it isn't retried every 10 minutes) and sends a push. The next
#      push to main tries again. A release that fails is marked bad the same way (deploy-bad-release).
#
# Units: autoamb-stream@<slot>. "debug" is a stream of the host's default project; "new-zealand.main" one of project
# new-zealand (src/stream/slot.js). Its files are under out/stream/<project>/<stream>/.
#
# Pushes (ntfy) use NTFY_TOPIC from ~/.autoamb/egress.env, the same topic as the egress alerts.
# Log: journalctl -u autoamb-deploy -n 50
set -uo pipefail

REPO=${AUTOAMB_REPO:-$HOME/AutoAmb}
BRANCH=${AUTOAMB_DEPLOY_BRANCH:-main}
STATE=$HOME/.autoamb
UP_SECONDS=${AUTOAMB_DEPLOY_UP_SECONDS:-120}
mkdir -p "$STATE"

exec 9>"$STATE/deploy.lock"
flock -n 9 || exit 0 # a deploy is still running
cd "$REPO" || exit 1

say() { echo "deploy: $*"; }
notify() {
  say "$1"
  [ -n "${NTFY_TOPIC:-}" ] || return 0
  curl -fsS -m 15 -H "Title: AutoAmb deploy ($(hostname))" -d "$1" "https://ntfy.sh/$NTFY_TOPIC" >/dev/null || true
}
# Say a problem once per commit, not every 10 minutes.
notify_once() {
  local key=$1 msg=$2
  [ "$(cat "$STATE/deploy-said" 2>/dev/null)" = "$key" ] && { say "$msg"; return; }
  echo "$key" >"$STATE/deploy-said"
  notify "$msg"
}

# Once a day, the logs: run logs zipped after a day and deleted after a week (scripts/host-tidy.js); journald's
# own (a file per day, a week kept) from scripts/oracle/journald-autoamb.conf (one of the box's files, below).
if [ "$(cat "$STATE/tidied" 2>/dev/null)" != "$(date +%F)" ]; then
  date +%F >"$STATE/tidied"
  node scripts/host-tidy.js || say "tidy failed"
fi

# The box's own files (scripts/oracle/box-files.txt): each installed where it goes when it's new or has changed, so a
# new timer or setting needs no hand step. A new unit marked "enable" is turned on; "restart:<unit>" restarts one.
install_box_files() {
  local list=scripts/oracle/box-files.txt src dest then fresh reload=0 u
  local started=()
  [ -f "$list" ] || return 0
  while read -r src dest then; do
    [[ -z ${src:-} || $src == \#* ]] && continue
    src=scripts/oracle/$src
    [ -f "$src" ] && [ -n "${dest:-}" ] || continue
    cmp -s "$src" "$dest" && continue
    fresh=0
    [ -e "$dest" ] || fresh=1
    if ! sudo -n install -D -m 644 "$src" "$dest"; then
      notify_once "file-$(git rev-parse --short HEAD)-$dest" "Couldn't install $dest (no sudo); install it by hand."
      continue
    fi
    say "installed $dest"
    [[ $dest == /etc/systemd/* ]] && reload=1
    case ${then:-} in
      enable) [ $fresh = 1 ] && started+=("$(basename "$dest")") ;;
      restart:*) sudo -n systemctl restart "${then#restart:}" || say "couldn't restart ${then#restart:}" ;;
    esac
  done <"$list"
  [ $reload = 1 ] && sudo -n systemctl daemon-reload
  for u in "${started[@]}"; do
    if sudo -n systemctl enable --now "$u"; then notify "New on the box: $u, turned on."; else say "couldn't turn on $u"; fi
  done
  return 0
}
install_box_files

# Linger keeps the user's systemd manager up between logins. Without it, logind empties everything the user has
# in /dev/shm (the decode cache) as their last login ends, under the streams' renders (21-12: both failed).
me=$(id -un)
if [ "$(loginctl show-user "$me" -p Linger --value 2>/dev/null)" = no ]; then
  if sudo -n loginctl enable-linger "$me" 2>/dev/null; then say "linger turned on for $me"
  else notify_once linger "Linger is off for $me: a logout empties the decode cache under the streams. Run: sudo loginctl enable-linger $me"; fi
fi

slot_of() { local s=${1#autoamb-stream@}; echo "${s%.service}"; } # autoamb-stream@debug:b.service -> debug:b
stream_of() { local s; s=$(slot_of "$1"); echo "${s%:b}"; }       # -> debug (or new-zealand.main)
# The run folder of a stream (as stream_of gives it): out/stream/<project>/<stream>.
DEFAULT_PROJECT=$(node --input-type=module -e 'import path from "path"; const { defaultProjectDir } = await import(path.resolve("src/project/load.js")); console.log(path.basename(defaultProjectDir()))' 2>/dev/null)
run_dir() {
  if [[ $1 == *.* ]]; then echo "out/stream/${1%%.*}/${1#*.}"; else echo "out/stream/${DEFAULT_PROJECT:-*}/$1"; fi
}
other() {
  local s; s=$(slot_of "$1")
  if [[ $s == *:b ]]; then echo "autoamb-stream@${s%:b}.service"; else echo "autoamb-stream@$s:b.service"; fi
}
# Whether stream $1 (a unit) is meant to run: one of its slots starts at boot. A stream being taken off
# (youtube-broadcast forget, or stopped by hand) has both disabled first, and is left alone.
wanted() { systemctl is-enabled -q "$1" 2>/dev/null || systemctl is-enabled -q "$(other "$1")" 2>/dev/null; }
# The status.json written by the process running unit $1 (its pid = the unit's main pid).
status_file() {
  local pid f; pid=$(systemctl show -p MainPID --value "$1")
  for f in $(run_dir "$(stream_of "$1")")/status.json; do
    [ -f "$f" ] && node -e 'process.exit(require(process.argv[1]).pid === +process.argv[2] ? 0 : 1)' "$REPO/$f" "$pid" && { echo "$f"; return 0; }
  done
  return 1
}
# Whether the process running unit $1 can hand over (its status.json says so).
can_hand_over() {
  local f; f=$(status_file "$1") || return 1
  node -e 'process.exit(require(process.argv[1]).handover === true ? 0 : 1)' "$REPO/$f"
}
# The release unit $1 would read if it started now, when that isn't the one it reads: for a content release
# (status.json `content`), the project's `current` now against the release it runs (`project`); else the library
# as autoamb.local.json gives it now (e.g. ~/autoamb-library/current/audio) against `library`, resolved.
# Nothing if they're the same, or for a version that doesn't say.
newer_library() {
  local f; f=$(status_file "$1") || return 1
  node --input-type=module -e '
    import fs from "fs"; import path from "path"; import { pathToFileURL } from "url"
    const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); let n = null, had = s.library
    try {
      if (s.content) {
        n = fs.realpathSync(path.join(s.content, "current"))
        had = fs.realpathSync(s.project)
      } else {
        const { resolveLibrary } = await import(pathToFileURL(path.resolve("src/project/load.js")))
        const p = s.project ? resolveLibrary(s.project, JSON.parse(fs.readFileSync(path.join(s.project, "project.json"), "utf8")).library) : s.libraryPath
        n = p && s.library ? fs.realpathSync(p) : null
      }
    } catch {}
    if (!n || n === had) process.exit(1); console.log(n)' "$REPO/$f"
}
# A stream of the default project run from the checkout (bare slot) once that project has a content release: the
# unit of its release's slot, which it moves onto. Nothing (1) for any other stream.
onto_release() {
  local s; s=$(stream_of "$1")
  [[ $s == *.* ]] && return 1
  [ -n "${DEFAULT_PROJECT:-}" ] && [ -e "${AUTOAMB_CONTENT:-$HOME/autoamb-content}/$DEFAULT_PROJECT/current" ] || return 1
  echo "autoamb-stream@$DEFAULT_PROJECT.$s.service"
}
moves=()
is_move() { [[ " ${moves[*]} " == *" $1 "* ]]; }
# A release's name: releases/<name> for a content release, releases/<name>/audio for a library release.
release_name_of() { [[ $(basename "$1") == audio ]] && basename "$(dirname "$1")" || basename "$1"; }

git fetch -q origin "$BRANCH" || { say "fetch failed (network?), will try again"; exit 0; }
old=$(git rev-parse HEAD)
new=$(git rev-parse FETCH_HEAD)
short() { git log -1 --format='%h %s' "$1" | cut -c1-80; }
running=""
for u in $(systemctl list-units --type=service --state=running --no-legend --plain 'autoamb-stream@*' | awk '{print $1}'); do
  if wanted "$u"; then running="$running $u"; else say "leaving $(slot_of "$u") alone: neither slot starts at boot (being stopped?)"; fi
done
running=${running# }

# Streams on an older library release than `current` (an audio update: npm run host-sync).
stale=()
release=""
for u in $running; do
  if n=$(newer_library "$u"); then stale+=("$u"); release=$n; fi
done
# Run from the checkout though the project has a release now: moved onto it (as a release change).
for u in $running; do
  onto_release "$u" >/dev/null || continue
  moves+=("$u")
  [[ " ${stale[*]} " == *" $u "* ]] || stale+=("$u")
  [ -n "$release" ] || release=$(realpath "${AUTOAMB_CONTENT:-$HOME/autoamb-content}/$DEFAULT_PROJECT/current")
done
release_name=$(release_name_of "$release" 2>/dev/null)

mode=code
if [ "$old" = "$new" ] || [ "$(cat "$STATE/deploy-bad" 2>/dev/null)" = "$new" ]; then
  [ ${#stale[@]} -gt 0 ] || {
    [ "$old" != "$new" ] && say "$(short "$new") failed here before; waiting for a new push"
    exit 0
  }
  if [ "$(cat "$STATE/deploy-bad-release" 2>/dev/null)" = "$release" ]; then
    say "release $release_name failed here before; waiting for a new one"
    exit 0
  fi
  mode=audio
  new=$old
  say "release $release_name: moving ${stale[*]}"
else
  branch=$(git symbolic-ref --short -q HEAD || echo detached)
  if [ "$branch" != "$BRANCH" ]; then
    notify_once "branch-$new" "Not deploying: this checkout is on $branch, not $BRANCH (git checkout $BRANCH)."
    exit 0
  fi
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    notify_once "dirty-$new" "Not deploying $(short "$new"): tracked files were edited on the host (git status)."
    exit 0
  fi
fi

changed=$(git diff --name-only "$old" "$new")
# "[now]" in a commit message: hand over at once, not at the next quiet moment (stream.js reads the file).
trap 'rm -f "$STATE/handover-now"' EXIT
git log --format=%B "$old..$new" | grep -qF '[now]' && touch "$STATE/handover-now"
[ $mode = code ] && say "$(short "$old") -> $(short "$new")"
git reset -q --hard "$new"

# Anything not listed here may affect a running stream, so an unknown file means a restart.
needs_restart() {
  grep -vE '\.md$|^(tests|studio|audits|bench-reports|site)/|^\.github/|^src/host/metrics\.js$|^\.gitignore$|^screenshot\.png$|^scripts/(_|legacy/|youtube-|egress-|host-|make-|site-|heartbeat\.js$|report\.js$)|^scripts/oracle/web/|^scripts/oracle/(deploy\.sh|launch-a1\.sh|cloud-init\.yaml|quota-[^/]*\.json|journald-[^/]*\.conf|needrestart-[^/]*\.conf|unattended-upgrades-[^/]*\.conf|apt-upgrade-time\.conf|box\.sh|autoamb-(deploy|egress|launch|heartbeat|reboot|report)\.(service|timer))$' <<<"$changed" | grep -q .
}
deps_changed() { grep -qE '^package(-lock)?\.json$' <<<"$changed"; }

touched=()
rollback() {
  local why=$1
  say "rolling back: $why"
  if [ $mode = audio ]; then
    for u in "${touched[@]}"; do sudo -n systemctl restart "$u" || true; done
    echo "$release" >"$STATE/deploy-bad-release"
    notify "Release $release_name not taken up: $why."
    exit 1
  fi
  git reset -q --hard "$old"
  deps_changed && npm ci --no-audit --no-fund >/dev/null 2>&1
  for u in "${touched[@]}"; do sudo -n systemctl restart "$u" || true; done
  echo "$new" >"$STATE/deploy-bad"
  notify "Deploy of $(short "$new") failed: $why. Rolled back to $(short "$old")."
  exit 1
}

if deps_changed; then
  say "dependencies changed: npm ci"
  nice -n 10 npm ci --no-audit --no-fund || rollback "npm ci failed"
fi

# The box's files as this commit has them (units, timers, settings).
install_box_files

# Which streams move: all of them for a change they use, else those on an older library release.
if [ $mode = code ] && [ -n "$running" ] && needs_restart; then targets=$running; else targets="${stale[*]}"; fi
if [ -z "$targets" ]; then
  notify "Deployed $(short "$new"). No stream restarted ($([ -z "$running" ] && echo 'none running' || echo 'nothing they use changed'))."
  exit 0
fi
why=$([ $mode = audio ] && echo "release $release_name" || echo "$(short "$new" | cut -c1-40)")

# The new loop first, while the old stream keeps playing (no change: the cached loop is found at once). A content
# release can change the picture too.
for u in $targets; do
  s=$(slot_of "$u")
  is_move "$u" && s=$(slot_of "$(onto_release "$u")")
  say "building the loop for $s"
  nice -n 19 node scripts/stream.js --stream "$s" --build-only || rollback "the loop for $s didn't build"
done

# Until the new process has planned its handover time (handover.json `at`), then until a little after it.
PLAN_SECONDS=${AUTOAMB_HANDOVER_PLAN_SECONDS:-300}
AFTER_SECONDS=${AUTOAMB_HANDOVER_AFTER_SECONDS:-180}
# handover.json of stream $1 if written since epoch $2: "<state> <at> <reason>".
handover_of() {
  local f
  for f in $(run_dir "$1")/handover.json; do
    [ -f "$f" ] && node -e 'const h = require(process.argv[1]); if (h.updated >= +process.argv[2]) console.log(h.state, h.at ?? "-", h.reason ?? "")' "$REPO/$f" "$2"
  done
}
reason=""
# The idle slot $2 takes over from $1. 0: done. 1: it never took over ($1 streams on). 2: $1 stopped
# but $2 isn't running.
hand_over() {
  local u=$1 v=$2 s; s=$(stream_of "$1")
  local deadline=$((SECONDS + PLAN_SECONDS)) since st h at="" told="" stopping=""
  reason=""
  since=$(date +%s)
  sudo -n systemctl reset-failed "$v" 2>/dev/null
  sudo -n systemctl start "$v" || return 1
  while systemctl is-active -q "$u"; do
    st=$(systemctl show -p ActiveState --value "$v")
    h=$(handover_of "$s" "$since")
    if [ -n "$h" ]; then
      read -r hstate hat hreason <<<"$h"
      [ "$hstate" = failed ] && reason=$hreason
      if [ "$hat" != - ] && [ "$hat" != "$at" ]; then
        at=$hat
        deadline=$((SECONDS + ${at%.*} - $(date +%s) + AFTER_SECONDS))
        if [ -z "$told" ]; then
          told=1
          notify "Handing $s over to $(slot_of "$v") ($why) at $(TZ=Pacific/Auckland date -d "@${at%.*}" '+%H:%M %Z'), in $(( (${at%.*} - $(date +%s) + 59) / 60 )) min."
        fi
      fi
      # The new one is on air (done) but the old process hasn't exited 30 s on (say, something holds it
      # open, like an attached debugger): it streams nothing now, so it is stopped, not waited for.
      if [ "$hstate" = done ] && [ "$hat" != - ] && [ "$(date +%s)" -gt $((${hat%.*} + 30)) ] && [ -z "$stopping" ]; then
        stopping=1
        say "$s handed over but its process is still running: stopping it"
        sudo -n systemctl stop --no-block "$u"
      fi
    fi
    # failed or inactive: it gave up for good; activating: a too-late try being retried (to the deadline)
    if [ "$st" = failed ] || [ "$st" = inactive ] || [ $SECONDS -gt $deadline ]; then return 1; fi
    sleep 2
  done
  systemctl is-active -q "$v" || return 2
  return 0
}

moved=()
for u in $targets; do
  s=$(slot_of "$u")
  # Stopped or turned off while the loops were built: left as it is.
  if ! systemctl is-active -q "$u" || ! wanted "$u"; then say "leaving $s alone: it was stopped or turned off"; continue; fi
  u0=$u
  if can_hand_over "$u"; then
    v=$(other "$u")
    is_move "$u" && v=$(onto_release "$u")
    say "handing $s over to $(slot_of "$v")$(is_move "$u" && echo ' (onto its content release)')"
    hand_over "$u" "$v"
    case $? in
      1) sudo -n systemctl stop "$v"
         rollback "$(slot_of "$v") didn't take over from $s ($s kept streaming; ${reason:-journalctl -u $v})" ;;
      2) touched+=("$u" "$v")
         rollback "$s handed over, but $(slot_of "$v") isn't running" ;;
    esac
    # Turned off while it was handed over (both slots disabled): the new slot is stopped too.
    if ! wanted "$u"; then
      sudo -n systemctl stop "$v"
      say "$s was turned off during the handover: $(slot_of "$v") stopped too"
      continue
    fi
    { sudo -n systemctl enable -q "$v" && sudo -n systemctl disable -q "$u"; } ||
      notify_once "enable-$new-$v" "Couldn't swap which slot starts at boot ($u -> $v); do it by hand."
    # moved onto its release: neither checkout slot starts at boot now
    is_move "$u0" && { sudo -n systemctl disable -q "$(other "$u0")" 2>/dev/null || true; }
    u=$v
  elif is_move "$u"; then
    v=$(onto_release "$u")
    say "moving $s onto its content release by a restart (its version can't hand over)"
    { sudo -n systemctl stop "$u" && sudo -n systemctl start "$v"; } || { touched+=("$u"); rollback "couldn't move $s onto $(slot_of "$v") (sudo?)"; }
    sudo -n systemctl enable -q "$v"; sudo -n systemctl disable -q "$u" "$(other "$u")" 2>/dev/null || true
    u=$v
  else
    say "restarting $u (its version can't hand over)"
    sudo -n systemctl restart "$u" || { touched+=("$u"); rollback "couldn't restart $u (sudo?)"; }
  fi
  touched+=("$u")
  moved+=("$(slot_of "$u")")
  before=$(systemctl show -p NRestarts --value "$u")
  sleep "$UP_SECONDS"
  [ "$(systemctl is-active "$u")" = active ] || rollback "$u is not running after the update"
  [ "$(systemctl show -p NRestarts --value "$u")" = "$before" ] || rollback "$u crashed and restarted after the update"
done

if [ $mode = audio ]; then
  rm -f "$STATE/deploy-bad-release"
  notify "Release $release_name is live: ${moved[*]}."
else
  rm -f "$STATE/deploy-bad"
  notify "Deployed $(short "$new"). Now streaming on it: ${moved[*]}."
fi

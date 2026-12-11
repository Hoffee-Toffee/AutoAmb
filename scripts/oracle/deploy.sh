#!/usr/bin/env bash
# Deploy: bring this host's checkout up to origin/main and restart the running streams when needed.
# autoamb-deploy.timer runs it every 10 minutes (:00, :10 …), through autoamb-deploy.service. Pushing to main is the
# only step: there is nothing to run by hand.
#
# What one run does:
#   1. Fetches main. If nothing is new, or the new commit already failed here, it stops.
#   2. Moves the checkout to it (a hard reset, so a force-push works too). Tracked files edited on the
#      host stop it: it says so once and touches nothing.
#   3. Runs `npm ci` when package.json or package-lock.json changed.
#   4. Copies the systemd units in scripts/oracle/ that are already installed in /etc/systemd/system,
#      then daemon-reload. This uses sudo -n; without it, it says so and carries on.
#   5. Moves the running streams onto the new version, but only if something a stream uses changed
#      (docs, tests and the Studio don't count). Each stream first builds its loop at low priority while
#      the old one keeps playing. Then, one stream at a time:
#      - Handover (src/stream/handover.js): each stream has two slots, autoamb-stream@<s> and
#        autoamb-stream@<s>:b. The idle slot starts on the new version and takes over at a set time;
#        the old one streams until then. Off air: only YouTube's reconnect, a few seconds. If the new
#        one fails before it takes over, the old one never stops. Then the new slot is enabled for
#        boot and the old one disabled.
#      - A plain restart (off air for the lead and the wait for the grid, ~1 min) when the running
#        process is a version from before handovers.
#      Each must then stay up for 2 minutes.
#   6. If any step fails, it goes back to the old commit, restarts what it had touched, marks the new
#      commit bad (~/.autoamb/deploy-bad, so it isn't retried every 10 minutes) and sends a push. The next
#      push to main tries again.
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

git fetch -q origin "$BRANCH" || { say "fetch failed (network?), will try again"; exit 0; }
old=$(git rev-parse HEAD)
new=$(git rev-parse FETCH_HEAD)
[ "$old" = "$new" ] && exit 0
short() { git log -1 --format='%h %s' "$1" | cut -c1-80; }

if [ "$(cat "$STATE/deploy-bad" 2>/dev/null)" = "$new" ]; then
  say "$(short "$new") failed here before; waiting for a new push"
  exit 0
fi
branch=$(git symbolic-ref --short -q HEAD || echo detached)
if [ "$branch" != "$BRANCH" ]; then
  notify_once "branch-$new" "Not deploying: this checkout is on $branch, not $BRANCH (git checkout $BRANCH)."
  exit 0
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  notify_once "dirty-$new" "Not deploying $(short "$new"): tracked files were edited on the host (git status)."
  exit 0
fi

changed=$(git diff --name-only "$old" "$new")
say "$(short "$old") -> $(short "$new")"
git reset -q --hard "$new"

# Anything not listed here may affect a running stream, so an unknown file means a restart.
needs_restart() {
  grep -vE '\.md$|^(tests|studio|audits|bench-reports)/|^\.github/|^\.gitignore$|^scripts/(_|legacy/|youtube-|egress-|host-|make-)|^scripts/oracle/(deploy\.sh|launch-a1\.sh|cloud-init\.yaml|quota-[^/]*\.json|autoamb-(deploy|egress|launch)\.(service|timer))$' <<<"$changed" | grep -q .
}
deps_changed() { grep -qE '^package(-lock)?\.json$' <<<"$changed"; }

touched=()
rollback() {
  local why=$1
  say "rolling back: $why"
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

reload=0
for f in $(grep -E '^scripts/oracle/[^/]+\.(service|timer)$' <<<"$changed"); do
  dest=/etc/systemd/system/$(basename "$f")
  [ -f "$f" ] && [ -f "$dest" ] || continue
  if sudo -n install -m 644 "$f" "$dest"; then reload=1; say "unit updated: $dest"
  else notify_once "unit-$new-$f" "Couldn't update $dest (no sudo); install it by hand."; fi
done
[ $reload = 1 ] && sudo -n systemctl daemon-reload

running=$(systemctl list-units --type=service --state=running --no-legend --plain 'autoamb-stream@*' | awk '{print $1}')
if [ -z "$running" ] || ! needs_restart; then
  notify "Deployed $(short "$new"). No stream restarted ($([ -z "$running" ] && echo 'none running' || echo 'nothing they use changed'))."
  exit 0
fi

# The new loop first, while the old stream keeps playing (no change: the cached loop is found at once).
for u in $running; do
  s=${u#autoamb-stream@}; s=${s%.service}
  say "building the loop for $s"
  nice -n 19 node scripts/stream.js --stream "$s" --build-only || rollback "the loop for $s didn't build"
done

HANDOVER_SECONDS=${AUTOAMB_HANDOVER_SECONDS:-300}
slot_of() { local s=${1#autoamb-stream@}; echo "${s%.service}"; } # autoamb-stream@debug:b.service -> debug:b
other() {
  local s; s=$(slot_of "$1")
  if [[ $s == *:b ]]; then echo "autoamb-stream@${s%:b}.service"; else echo "autoamb-stream@$s:b.service"; fi
}
# Whether the process running unit $1 can hand over: its status.json (pid = the unit's main pid) says so.
can_hand_over() {
  local pid s f; pid=$(systemctl show -p MainPID --value "$1"); s=$(slot_of "$1"); s=${s%:b}
  for f in out/stream/*/"$s"/status.json; do
    [ -f "$f" ] && node -e 'const s=require(process.argv[1]); process.exit(s.pid===+process.argv[2] && s.handover===true ? 0 : 1)' "$REPO/$f" "$pid" && return 0
  done
  return 1
}
# The idle slot $2 takes over from $1. 0: done. 1: it never took over ($1 streams on). 2: $1 stopped
# but $2 isn't running.
hand_over() {
  local u=$1 v=$2 deadline=$((SECONDS + HANDOVER_SECONDS)) st
  sudo -n systemctl reset-failed "$v" 2>/dev/null
  sudo -n systemctl start "$v" || return 1
  while systemctl is-active -q "$u"; do
    st=$(systemctl show -p ActiveState --value "$v")
    # failed or inactive: it gave up for good; activating: a too-late try being retried (to the deadline)
    if [ "$st" = failed ] || [ "$st" = inactive ] || [ $SECONDS -gt $deadline ]; then return 1; fi
    sleep 2
  done
  systemctl is-active -q "$v" || return 2
  return 0
}

moved=()
for u in $running; do
  s=$(slot_of "$u")
  if can_hand_over "$u"; then
    v=$(other "$u")
    say "handing $s over to $(slot_of "$v")"
    hand_over "$u" "$v"
    case $? in
      1) sudo -n systemctl stop "$v"
         rollback "$(slot_of "$v") didn't take over from $s ($s kept streaming; journalctl -u $v)" ;;
      2) touched+=("$u" "$v")
         rollback "$s handed over, but $(slot_of "$v") isn't running" ;;
    esac
    { sudo -n systemctl enable -q "$v" && sudo -n systemctl disable -q "$u"; } ||
      notify_once "enable-$new-$v" "Couldn't swap which slot starts at boot ($u -> $v); do it by hand."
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

rm -f "$STATE/deploy-bad"
notify "Deployed $(short "$new"). Now streaming on it: ${moved[*]}."

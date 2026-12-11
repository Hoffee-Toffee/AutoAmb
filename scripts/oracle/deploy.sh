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
#   5. Restarts the running autoamb-stream@ units, but only if something a stream uses changed (docs,
#      tests and the Studio don't count). Each stream first builds its loop at low priority while the
#      old one keeps playing, so a stream is down only for its usual ~75 s restart. Restarts go one at a
#      time, and each must stay up for 2 minutes.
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

for u in $running; do
  say "restarting $u"
  touched+=("$u")
  sudo -n systemctl restart "$u" || rollback "couldn't restart $u (sudo?)"
  before=$(systemctl show -p NRestarts --value "$u")
  sleep "$UP_SECONDS"
  [ "$(systemctl is-active "$u")" = active ] || rollback "$u is not running after the restart"
  [ "$(systemctl show -p NRestarts --value "$u")" = "$before" ] || rollback "$u crashed and restarted after the update"
done

rm -f "$STATE/deploy-bad"
notify "Deployed $(short "$new"). Restarted: $(echo $running | sed 's/autoamb-stream@//g; s/\.service//g')."

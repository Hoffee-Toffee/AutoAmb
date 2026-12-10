#!/usr/bin/env bash
# Keep trying to create the Always Free Arm VM until Oracle has capacity, then stop.
#
#   bash scripts/oracle/launch-a1.sh            (in tmux, on the home Ubuntu box or in OCI Cloud Shell)
#
# Each round sends one request: 1 OCPU / 6 GB and 2 OCPU / 12 GB in turn (unless FALLBACK=0: 2 / 12 only).
# 1 / 6 fits more often and can be resized to 2 / 12 later. Between rounds it waits WAIT seconds (plus a
# little random); a rate limit adds 30 s to WAIT each time, up to 5 min.
#
# It stops by itself:
#   - when a launch succeeds (prints the public IP, and pushes a notification if NTFY_TOPIC is set);
#   - when a VM named NAME already exists (so running it twice never makes two VMs);
#   - on any error that isn't "out of capacity" or "too many requests" (it prints it).
#
# Upgrade (UPGRADE=1, the default): if the VM it got (or found) has fewer than 2 OCPU, it goes on trying
# to resize it to 2 / 12, every UPGRADE_WAIT seconds, starting UPGRADE_AFTER seconds after launch (so the
# first-boot setup finishes first). A resize REBOOTS the VM: a running stream drops for a minute or two
# and its systemd unit brings it back. Oracle doesn't document whether a resize that fails for capacity
# reboots too (check with `last reboot` on the VM); if the VM is ever left stopped
# the script starts it again and tells you. It stops once the VM is 2 / 12. UPGRADE=0: stop at 1 / 6.
# Run the script again later to resume upgrading an existing 1 / 6 VM.
#
# Needs: the OCI CLI, signed in (Cloud Shell already is; elsewhere `oci setup config`), and an SSH public key.
#
# Settings (environment variables, all optional):
#   NAME=autoamb-a1                VM name (also how it finds an existing one)
#   SSH_KEY=~/.ssh/oracle.pub      public key to put on the VM (user: ubuntu)
#   UBUNTU=24.04                   Canonical Ubuntu version of the image
#   WAIT=60                        seconds between rounds (one request each; Oracle rate-limits faster)
#   FALLBACK=1                     alternate 1 OCPU / 6 GB with 2 / 12 (0: only 2 / 12)
#   NTFY_TOPIC=                    ntfy.sh topic: a push to your phone when it works, and again when
#                                  the VM has finished setting itself up (cloud-init.yaml)
#   COMPARTMENT_ID, SUBNET_ID      found by themselves if left out (the tenancy, its one subnet)
#   SETUP=1                        give the VM cloud-init.yaml (installs Node, FFmpeg, the repo); 0: bare
#   UPGRADE=1                      keep trying to resize a 1-OCPU VM to 2 / 12 (0: don't)
#   UPGRADE_WAIT=900               seconds between resize tries (each success or failure may reboot)
#   UPGRADE_AFTER=1800             don't resize a VM younger than this (its setup is still running)
set -uo pipefail

NAME=${NAME:-autoamb-a1}
SSH_KEY=${SSH_KEY:-$HOME/.ssh/oracle.pub}
UBUNTU=${UBUNTU:-24.04}
WAIT=${WAIT:-60}
FALLBACK=${FALLBACK:-1}
NTFY_TOPIC=${NTFY_TOPIC:-}
SETUP=${SETUP:-1}
UPGRADE=${UPGRADE:-1}
UPGRADE_WAIT=${UPGRADE_WAIT:-900}
UPGRADE_AFTER=${UPGRADE_AFTER:-1800}
SHAPE=VM.Standard.A1.Flex
HERE=$(cd "$(dirname "$0")" && pwd)

say() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }
die() { say "STOPPED: $*"; notify "AutoAmb: the VM launcher stopped" "$*"; exit 1; }
notify() {
  [ -n "$NTFY_TOPIC" ] || return 0
  curl -fsS -m 15 -H "Title: $1" -d "$2" "https://ntfy.sh/$NTFY_TOPIC" >/dev/null 2>&1 || say "(notification failed)"
}

command -v oci >/dev/null || die "the OCI CLI isn't installed (see ORACLE.md)"
[ -f "$SSH_KEY" ] || die "no SSH public key at $SSH_KEY (set SSH_KEY=...)"

# ── where ──
if [ -z "${COMPARTMENT_ID:-}" ]; then
  COMPARTMENT_ID=${OCI_TENANCY:-$(sed -n 's/^tenancy *= *//p' "$HOME/.oci/config" 2>/dev/null | head -1)}
fi
[ -n "$COMPARTMENT_ID" ] || die "no compartment: set COMPARTMENT_ID (the tenancy OCID)"
C=(--compartment-id "$COMPARTMENT_ID")

AD=$(oci iam availability-domain list "${C[@]}" --query 'data[0].name' --raw-output) || die "can't list availability domains (is the CLI signed in?)"
if [ -z "${SUBNET_ID:-}" ]; then
  # The subnet the console's network wizard (or the stack) made. More than one: say which with SUBNET_ID.
  subnets=$(oci network subnet list "${C[@]}" --lifecycle-state AVAILABLE --query 'length(data)' --raw-output)
  [ "${subnets:-0}" -le 1 ] || die "$subnets subnets found: set SUBNET_ID to the one to use"
  SUBNET_ID=$(oci network subnet list "${C[@]}" --lifecycle-state AVAILABLE --query 'data[0].id' --raw-output)
fi
[ -n "$SUBNET_ID" ] && [ "$SUBNET_ID" != "null" ] || die "no subnet found: make the VCN first (or set SUBNET_ID)"
IMAGE_ID=$(oci compute image list "${C[@]}" --operating-system "Canonical Ubuntu" --operating-system-version "$UBUNTU" \
  --shape "$SHAPE" --sort-by TIMECREATED --sort-order DESC \
  --query 'data[?!contains("display-name", `Minimal`)] | [0].id' --raw-output)
[ -n "$IMAGE_ID" ] && [ "$IMAGE_ID" != "null" ] || die "no Ubuntu $UBUNTU Arm image found (try UBUNTU=22.04)"

USER_DATA=()
if [ "$SETUP" = 1 ]; then
  UD=$(mktemp)
  sed "s|__NTFY_TOPIC__|$NTFY_TOPIC|g" "$HERE/cloud-init.yaml" > "$UD"
  USER_DATA=(--user-data-file "$UD")
fi

say "Region AD: $AD"
say "Subnet:    $SUBNET_ID"
say "Image:     Ubuntu $UBUNTU ($IMAGE_ID)"
say "Trying $SHAPE as '$NAME' every ~${WAIT}s. Ctrl+C to give up."

existing() {
  oci compute instance list "${C[@]}" --display-name "$NAME" \
    --query 'data[?"lifecycle-state"!=`TERMINATED` && "lifecycle-state"!=`TERMINATING`] | [0].id' --raw-output 2>/dev/null
}

field() { # instance id, JMESPath under data
  oci compute instance get --instance-id "$1" --query "data.$2" --raw-output 2>/dev/null
}
ocpus_of() { local n; n=$(field "$1" '"shape-config".ocpus' | cut -d. -f1); echo "${n:-0}"; }

done_with() { # instance id
  local ip ocpus mem
  ip=$(oci compute instance list-vnics --instance-id "$1" --query 'data[0]."public-ip"' --raw-output 2>/dev/null)
  ocpus=$(ocpus_of "$1")
  mem=$(field "$1" '"shape-config"."memory-in-gbs"')
  say "SUCCESS: '$NAME' is running ($ocpus OCPU / $mem GB). Public IP: $ip"
  say "Next: ORACLE.md section 0 (ssh -i <key> ubuntu@$ip). Setup runs by itself for ~10 min after boot."
  notify "AutoAmb: Oracle VM is up" "'$NAME' is running ($ocpus OCPU / $mem GB). IP $ip. Setup continues ~10 min."
  if [ "${ocpus:-0}" -lt 2 ] && [ "$UPGRADE" = 1 ]; then
    upgrade "$1"
  fi
  exit 0
}

# ── 1 / 6 → 2 / 12 ──
upgrade() { # instance id
  local id=$1 created age state out code tries=0
  created=$(date -d "$(field "$id" '"time-created"')" +%s 2>/dev/null || date +%s)
  age=$(( $(date +%s) - created ))
  if [ $age -lt "$UPGRADE_AFTER" ]; then
    say "Upgrade: waiting $(( (UPGRADE_AFTER - age) / 60 )) min for the VM's first-boot setup before resizing."
    sleep $(( UPGRADE_AFTER - age ))
  fi
  say "Upgrade: trying to resize '$NAME' to 2 OCPU / 12 GB every ~$((UPGRADE_WAIT / 60)) min (each try may reboot it)."
  while true; do
    tries=$((tries + 1))
    if [ "$(ocpus_of "$id")" -ge 2 ]; then
      say "Upgrade: '$NAME' is 2 OCPU / 12 GB."
      notify "AutoAmb: Oracle VM upgraded" "'$NAME' is now 2 OCPU / 12 GB (try $tries)."
      exit 0
    fi
    out=$(oci compute instance update --instance-id "$id" --shape-config '{"ocpus": 2, "memoryInGBs": 12}' \
      --force --wait-for-state RUNNING --max-wait-seconds 1200 2>&1)
    code=$?
    state=$(field "$id" '"lifecycle-state"')
    if [ $code -eq 0 ] && [ "$(ocpus_of "$id")" -ge 2 ]; then
      continue # reported at the top of the loop
    fi
    if grep -qi 'capacity' <<<"$out"; then
      say "  try $tries: out of capacity (VM state: $state)"
    elif grep -q '"status": 429\|TooManyRequests' <<<"$out"; then
      say "  try $tries: rate-limited"
    elif grep -qi 'LimitExceeded\|QuotaExceeded' <<<"$out"; then
      die "resize refused by a limit: $(tail -c 400 <<<"$out")"
    else
      say "  try $tries: failed: $(tail -c 300 <<<"$out" | tr '\n' ' ')"
    fi
    # Never leave it down: a failed resize must not strand the VM stopped.
    if [ "$state" = STOPPED ]; then
      say "  the VM is STOPPED after the failed resize: starting it again"
      notify "AutoAmb: Oracle VM was left stopped" "A failed resize left '$NAME' stopped; starting it again."
      oci compute instance action --instance-id "$id" --action START --wait-for-state RUNNING --max-wait-seconds 900 >/dev/null 2>&1 \
        || die "couldn't start '$NAME' again after a failed resize: start it in the console"
    fi
    sleep $((UPGRADE_WAIT + RANDOM % 60))
  done
}

try() { # ocpus memory
  local out
  out=$(oci compute instance launch "${C[@]}" --availability-domain "$AD" --shape "$SHAPE" \
    --shape-config "{\"ocpus\": $1, \"memoryInGBs\": $2}" \
    --subnet-id "$SUBNET_ID" --image-id "$IMAGE_ID" --assign-public-ip true \
    --display-name "$NAME" --ssh-authorized-keys-file "$SSH_KEY" --boot-volume-size-in-gbs 50 \
    "${USER_DATA[@]}" \
    --wait-for-state RUNNING --wait-for-state TERMINATED --max-wait-seconds 900 --no-retry 2>&1)
  local code=$?
  # --no-retry: one request per try. The CLI's own retries took ~100 s a try and, with two sizes back to
  # back, ran into Oracle's rate limit; the loop's pacing (WAIT) does the retrying instead.
  if [ $code -eq 0 ]; then
    local id
    id=$(existing)
    [ -n "$id" ] && [ "$id" != "null" ] && done_with "$id"
    say "  $1/$2: launched but ended TERMINATED (capacity went at the last moment)"
    return 1
  fi
  if grep -qi 'out of host capacity\|OutOfCapacity\|out of capacity' <<<"$out"; then
    say "  $1 OCPU / $2 GB: out of capacity"
    return 1
  fi
  if grep -q '"status": 429\|TooManyRequests' <<<"$out"; then
    # Back off, and slow every later round a little, up to 5 min.
    WAIT=$(( WAIT + 30 > 300 ? 300 : WAIT + 30 ))
    say "  $1 OCPU / $2 GB: rate-limited ($(grep -o '"message": "[^"]*' <<<"$out" | head -1 | cut -c13-)); waiting 5 min, then every ~${WAIT}s"
    sleep 300
    return 1
  fi
  if grep -qi 'LimitExceeded\|QuotaExceeded' <<<"$out"; then
    die "limit exceeded: is another A1 VM using the free 2 OCPU / 12 GB? $(tail -c 400 <<<"$out")"
  fi
  die "launch failed (not a capacity error): $(tail -c 600 <<<"$out")"
}

round=0
while true; do
  round=$((round + 1))
  id=$(existing)
  if [ -n "$id" ] && [ "$id" != "null" ]; then
    say "A VM named '$NAME' already exists."
    done_with "$id"
  fi
  # One request a round. With FALLBACK, the sizes alternate, 1 / 6 first (it fits more often).
  if [ "$FALLBACK" = 1 ] && [ $((round % 2)) = 1 ]; then
    say "Round $round: 1 OCPU / 6 GB"
    try 1 6
  else
    say "Round $round: 2 OCPU / 12 GB"
    try 2 12
  fi
  sleep $((WAIT + RANDOM % 20))
done

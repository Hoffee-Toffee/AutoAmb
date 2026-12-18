#!/bin/bash
# Deploy one website: /srv/web/<site> is a git checkout (with submodules). Runs as root from
# web-deploy@<site>.service; git and the build run as the web user. A failed build keeps the running
# version (the build goes to dist only when it succeeds).
set -euo pipefail
site=$1
dir=/srv/web/$site
as_web() { runuser -u web -- "$@"; }
cd "$dir"
branch=$(as_web git rev-parse --abbrev-ref HEAD)
as_web git fetch -q origin "$branch" || { echo "fetch failed, will try again"; exit 0; }
old=$(as_web git rev-parse HEAD)
new=$(as_web git rev-parse FETCH_HEAD)
if [ "$old" = "$new" ] && [ -f dist/server.js ] && [ "${2:-}" != --force ]; then exit 0; fi
echo "deploying $site: ${old:0:7} -> ${new:0:7}"
as_web git reset -q --hard "$new"
as_web git submodule sync -q --recursive
as_web git submodule update -q --init --recursive
# Built into a copy, so a failed build leaves the running site alone.
rm -rf "$dir.build" && as_web cp -a "$dir" "$dir.build"
if ! (cd "$dir.build" && as_web env HOME=/srv/web npm run build); then
  echo "build failed: $site keeps running ${old:0:7}"; rm -rf "$dir.build"; exit 1
fi
rm -rf "$dir/dist" "$dir/node_modules"
mv "$dir.build/dist" "$dir/dist"; mv "$dir.build/node_modules" "$dir/node_modules"
for p in "$dir.build"/projects/*/; do
  [ -d "$p/node_modules" ] && { rm -rf "$dir/projects/$(basename "$p")/node_modules"; mv "$p/node_modules" "$dir/projects/$(basename "$p")/"; }
done
rm -rf "$dir.build"
systemctl restart "web-site@$site.service"
echo "$site is on ${new:0:7}"

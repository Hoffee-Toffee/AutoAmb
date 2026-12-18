#!/bin/bash
# Put a website on this box (run with sudo, once per site; safe to run again):
#   sudo bash scripts/oracle/web/setup.sh <site> <domain> <git url> <port> [branch]
#   e.g. sudo bash scripts/oracle/web/setup.sh portfolio example.com https://github.com/Hoffee-Toffee/react-portfolio.git 3100
# It: makes the "web" user, installs Caddy (HTTPS), opens ports 80 and 443 in this box's firewall
# (iptables; Oracle's security list must open them too: README.md), checks the site out to
# /srv/web/<site>, builds it, and starts web-site@<site> plus its 10-minute deploy timer.
# The site's settings go in /srv/web/<site>.env first (KEY=value; this moves a file you name with
# ENV_FROM=<path>). Caddy only gets a certificate once the domain's DNS points here.
set -euo pipefail
site=$1 domain=$2 repo=$3 port=$4 branch=${5:-main}
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
[[ $site =~ ^[a-z0-9-]+$ ]] || { echo "site: lowercase letters, digits, dashes"; exit 1; }

id web >/dev/null 2>&1 || useradd --system --home-dir /srv/web --create-home --shell /usr/sbin/nologin web
install -d -o web -g web -m 755 /srv/web

# Caddy, from its own apt repository (arm64 builds).
if ! command -v caddy >/dev/null; then
  apt-get install -y -q debian-keyring debian-archive-keyring apt-transport-https curl gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -y -q caddy
fi
install -m 644 "$here/Caddyfile" /etc/caddy/Caddyfile
install -d -m 755 /etc/caddy/sites
cat > "/etc/caddy/sites/$site.caddy" <<CADDY
$domain, www.$domain {
	@www host www.$domain
	redir @www https://$domain{uri} permanent
	encode zstd gzip
	reverse_proxy 127.0.0.1:$port
}
CADDY

# Ports 80 and 443, before Oracle's image's catch-all REJECT; kept across reboots.
for p in 80 443; do
  iptables -C INPUT -p tcp -m state --state NEW -m tcp --dport $p -j ACCEPT 2>/dev/null ||
    iptables -I INPUT "$(iptables -L INPUT --line-numbers | awk '/REJECT/{print $1; exit}')" -p tcp -m state --state NEW -m tcp --dport $p -j ACCEPT
done
command -v netfilter-persistent >/dev/null || apt-get install -y -q iptables-persistent
netfilter-persistent save

# The site: checkout, settings, port.
if [ -n "${ENV_FROM:-}" ]; then install -o web -g web -m 600 "$ENV_FROM" "/srv/web/$site.env"; fi
[ -f "/srv/web/$site.env" ] || { echo "put the site's settings in /srv/web/$site.env first (or ENV_FROM=<file>)"; exit 1; }
chown web:web "/srv/web/$site.env" && chmod 600 "/srv/web/$site.env"
echo "PORT=$port" > "/srv/web/$site.port"
[ -d "/srv/web/$site/.git" ] || runuser -u web -- git clone -q --branch "$branch" "$repo" "/srv/web/$site"
install -m 755 "$here/deploy-site.sh" /srv/web/deploy-site.sh
for u in web-site@.service web-deploy@.service web-deploy@.timer; do install -m 644 "$here/$u" "/etc/systemd/system/$u"; done
systemctl daemon-reload
/srv/web/deploy-site.sh "$site" --force
systemctl enable -q --now "web-site@$site.service" "web-deploy@$site.timer"
systemctl reload caddy || systemctl restart caddy
sleep 3
curl -s -o /dev/null -w "local check: HTTP %{http_code}\n" "http://127.0.0.1:$port/" || true
echo "Done: $site on port $port. Once $domain's DNS points here (and Oracle's security list opens 80/443), Caddy gets its certificate."

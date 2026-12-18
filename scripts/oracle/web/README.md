# Websites on the stream host

Small Node sites (the portfolio, later SeriesMingle) run here beside the streams, each as
`web-site@<site>` (user `web`, `/srv/web/<site>`, port 31xx on 127.0.0.1) behind Caddy, which
serves HTTPS for every site. Each has a deploy timer, `web-deploy@<site>.timer`: every 10 minutes it
pulls the site's repo and, when it changed, builds it at the lowest priority and restarts it.
A failed build keeps the running version.

They can't hurt the streams: each is capped at 600 MB, yields CPU and disk to them, and can't read
`/home` (where the streams' keys are).

## A new site

1. **DNS**: an `A` record for the domain (and `www`) to the box's public IP.
2. **Oracle security list** (once for the box): Networking → Virtual cloud networks → the VCN →
   the subnet → its security list → Add ingress rules: source `0.0.0.0/0`, TCP, destination port
   `80`; the same for `443`.
3. **Settings**: the site's `KEY=value` settings in a file on the box (mode 600).
4. **Setup** (sudo, on the box, from `~/AutoAmb`):
   `sudo ENV_FROM=<settings file> bash scripts/oracle/web/setup.sh <site> <domain> <git url> <port>`

Caddy asks Let's Encrypt for the certificate once DNS points here and 80/443 are open.

## Checks

- `systemctl status web-site@<site>` · `journalctl -u web-site@<site> -n 50`
- `journalctl -u web-deploy@<site> -n 30` (deploys) · `journalctl -u caddy -n 30` (certificates)
- Redeploy now: `sudo systemctl start web-deploy@<site>`

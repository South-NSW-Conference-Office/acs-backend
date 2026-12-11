#!/usr/bin/env bash
# One-off / re-runnable setup of ACS on the Google backend VM. Run as root from
# the folder holding these files:  sudo bash install.sh
# Needs /opt/acs-backend/.env.backend (root, 600), made by hand: see README.md.
# Never writes .env.backend, .env or authorized_keys.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dir=/opt/acs-backend
install -d -m 755 "$dir"
[ -s "$dir/.env.backend" ] || { echo "missing $dir/.env.backend (see README.md, 'Settings file')" >&2; exit 1; }
chmod 600 "$dir/.env.backend"
[ -s /etc/mongo-tls/ca.pem ] || { echo "missing /etc/mongo-tls/ca.pem (copied from the DB VM for the portal)" >&2; exit 1; }
install -m 644 -o root -g root "$here/docker-compose.yml" "$dir/docker-compose.yml"
install -m 755 -o root -g root "$here/acs-release" /usr/local/sbin/acs-release
install -m 755 -o root -g root "$here/acs-deploy-gate" /usr/local/sbin/acs-deploy-gate
# CI's release account. Its key is forced to acs-deploy-gate, which needs a
# real login shell to run.
id acs-deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/sh acs-deploy
install -d -m 700 -o acs-deploy -g acs-deploy /home/acs-deploy/.ssh
# acs-deploy may run acs-release as root, and nothing else.
rule="$(mktemp)"
echo 'acs-deploy ALL=(root) NOPASSWD: /usr/local/sbin/acs-release' > "$rule"
visudo -cf "$rule"
install -m 440 -o root -g root "$rule" /etc/sudoers.d/acs-deploy
rm -f "$rule"
echo "done. Next steps, by hand:"
echo "  1. /home/acs-deploy/.ssh/authorized_keys (acs-deploy, 600), one line:"
echo '     restrict,command="/usr/local/sbin/acs-deploy-gate" <CI public key>'
echo "  2. Pin the running version: sudo /usr/local/sbin/acs-release <sha>"

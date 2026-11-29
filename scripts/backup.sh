#!/bin/bash
# Consistent snapshot of the private database, job ledger and filesystem covers.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
[[ $EUID == 0 && $# == 0 ]] || { echo 'Usage: sudo bash scripts/backup.sh' >&2; exit 2; }
data=/var/lib/encyclopedia
root=/var/backups/encyclopedia
[[ -f /opt/encyclopedia/.encyclopedia-install && -f "$data/library.sqlite" && -d "$root" ]] || { echo 'A deployed Encyclopedia library is required.' >&2; exit 1; }
install -d -m 0700 /run/encyclopedia-deploy
exec 9>/run/encyclopedia-deploy/lock
flock -n 9 || { echo 'Another deployment or backup is active.' >&2; exit 1; }
out=$(mktemp -d "$root/library-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
active=()
for unit in encyclopedia-worker.service encyclopedia.service; do
    if systemctl is-active --quiet "$unit"; then active+=("$unit"); fi
done
resume() {
    local code=$?
    trap - EXIT HUP INT TERM
    if (( ${#active[@]} )); then systemctl start "${active[@]}"; fi
    exit "$code"
}
trap resume EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
if (( ${#active[@]} )); then systemctl stop "${active[@]}"; fi
tar -C "$data" -cpf "$out/library.tar" .
readlink -f /opt/encyclopedia/current >"$out/release.txt"
(cd "$out" && sha256sum library.tar >SHA256SUMS)
echo "Private backup: $out"

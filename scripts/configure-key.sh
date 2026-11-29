#!/bin/bash
# Run in the owner's interactive terminal. The key never leaves shell memory as an argument.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
[[ $EUID == 0 && $# == 0 ]] || { echo 'Usage: sudo bash scripts/configure-key.sh' >&2; exit 2; }
config=/etc/encyclopedia
[[ ! -L "$config" && ( ! -e "$config" || ( -d "$config" && -O "$config" ) ) ]] || { echo 'Unsafe configuration directory' >&2; exit 1; }
install -d -m 0700 -o root -g root "$config"
if [[ -e "$config/worker.env" ]]; then
    read -r -p 'Replace the existing Encyclopedia API credential? Type replace: ' confirm </dev/tty
    [[ $confirm == replace ]] || exit 1
fi
read -r -s -p 'OpenAI project key (hidden): ' key </dev/tty
printf '\n' >/dev/tty
[[ "$key" =~ ^sk-[A-Za-z0-9_-]{12,}$ ]] || { echo 'Expected a single OpenAI sk- project key.' >&2; exit 1; }
tmp=$(mktemp "$config/.worker.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
printf 'OPENAI_API_KEY=%s\n' "$key" >"$tmp"
unset key
chmod 0600 "$tmp"
mv -fT "$tmp" "$config/worker.env"
echo 'Saved /etc/encyclopedia/worker.env (root, 0600).'
if systemctl is-active --quiet encyclopedia-worker.service; then
    echo 'To load the replacement after current work finishes: sudo systemctl restart encyclopedia-worker.service'
fi

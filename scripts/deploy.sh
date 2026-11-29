#!/bin/bash
# Debian/Ubuntu host installer for this single vhost. Run from an owner's terminal.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022
domain=encyclopedia.vincentmossman.com
port=4783
app=/opt/encyclopedia
data=/var/lib/encyclopedia
conf=/etc/encyclopedia
backups=/var/backups/encyclopedia
acme=/var/www/encyclopedia-acme
unit_dir=/etc/systemd/system
vhost=/etc/nginx/sites-available/$domain
enabled=/etc/nginx/sites-enabled/$domain
hook=/etc/letsencrypt/renewal-hooks/deploy/encyclopedia
marker='# Managed by Encyclopedia deploy.sh'
units=(encyclopedia.service encyclopedia-worker.service)
die() { echo "Encyclopedia deployment: $*" >&2; exit 1; }
usage() { die "Use --domain $domain or --rollback SNAPSHOT_ID."; }
[[ $EUID == 0 ]] || die 'Run this script manually with sudo.'
[[ $# == 2 ]] || usage
mode=$1
arg=$2
case $mode in
    --domain) [[ $arg == "$domain" ]] || usage ;;
    --rollback) [[ $arg =~ ^[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]+$ ]] || usage ;;
    *) usage ;;
esac
for tool in nginx systemctl certbot ss flock curl rsync runuser node useradd getent tar realpath python3 openssl timeout; do
    command -v "$tool" >/dev/null || die "Install missing prerequisite $tool."
done
install -d -m 0700 /run/encyclopedia-deploy
exec 9>/run/encyclopedia-deploy/lock
flock -n 9 || die 'Another Encyclopedia deployment is active.'
paths=("$vhost" "$enabled" "$unit_dir/${units[0]}" "$unit_dir/${units[1]}" "$app/current" "$hook" "$conf/application.env")
check_managed() {
    local file
    for file in "$vhost" "$unit_dir/${units[0]}" "$unit_dir/${units[1]}" "$hook"; do
        if [[ -e $file || -L $file ]]; then
            [[ ! -L $file && -f $file ]] && grep -Fxq "$marker" "$file" || die "Unrecognized managed destination $file."
        fi
    done
    if [[ -e $enabled || -L $enabled ]]; then
        [[ -L $enabled && $(readlink "$enabled") == "$vhost" ]] || die "Unexpected link $enabled."
    fi
    if [[ -e "$app/current" || -L "$app/current" ]]; then
        [[ -L "$app/current" && $(realpath "$app/current") == "$app/releases/"* ]] || die 'Unexpected current release path.'
    fi
}
check_managed
worker_started=0
restore() {
    local snapshot=$1 path unit hold_worker=0
    if [[ -f "$snapshot/data.tar" && ( $mode == --rollback || $worker_started == 1 ) ]]; then hold_worker=1; fi
    for unit in "${units[@]}"; do
        systemctl stop "$unit" 2>/dev/null || :
        systemctl disable "$unit" 2>/dev/null || :
    done
    # Preserve any library created or updated since the snapshot, including after first install.
    if [[ -d $data && -f "$snapshot/data.tar" ]]; then
        tar -C "$data" -cpf "$snapshot/before-restore-$(date -u +%s%N).tar" .
        local displaced
        displaced=$(mktemp -d "$(dirname "$data")/encyclopedia-displaced.XXXXXXXX")
        mv -T "$data" "$displaced"
        install -d -m 0700 -o encyclopedia -g encyclopedia "$data"
        tar -C "$data" -xpf "$snapshot/data.tar"
        echo "Superseded private data retained at $displaced"
    fi
    for path in "${paths[@]}"; do
        rm -f -- "$path"
        if [[ -e "$snapshot/files$path" || -L "$snapshot/files$path" ]]; then
            cp -a --no-dereference "$snapshot/files$path" "$path"
        fi
    done
    systemctl daemon-reload
    for unit in "${units[@]}"; do
        if [[ $unit == encyclopedia-worker.service && $hold_worker == 1 ]]; then
            echo "Worker held disabled after data rollback. Reconcile provider activity before enabling it."
            continue
        fi
        if [[ -f "$snapshot/enabled-$unit" ]]; then systemctl enable "$unit"; fi
        if [[ -f "$snapshot/active-$unit" ]]; then systemctl start "$unit"; fi
    done
    nginx -t && systemctl reload nginx
    echo "Restored Encyclopedia snapshot ${snapshot##*/}."
}
if [[ $mode == --rollback ]]; then
    snap=$backups/$arg
    [[ -d $snap && -O $snap && -f "$snap/ready" ]] || die 'Unknown or incomplete snapshot.'
    restore "$snap"
    exit 0
fi

getent ahosts "$domain" >/dev/null || die "DNS lookup failed for $domain."
systemctl is-active --quiet nginx || die 'Nginx must be running.'
nginx -t
# Check server names in every loaded file, including conf.d and inline nginx.conf blocks.
if ! nginx -T 2>/dev/null | awk -v host="$domain" -v managed="$enabled" '
    /^# configuration file / { file=$4; sub(/:$/, "", file) }
    { sub(/#.*/, ""); gsub(/;/, " ; "); for(i=1;i<=NF;i++) {
        if ($i=="server_name") collecting=1
        else if ($i==";") collecting=0
        else if (collecting && $i==host && file!=managed) {print "Domain already configured in " file > "/dev/stderr"; conflict=1}
    }} END {exit conflict}'; then die 'Resolve conflicting active server_name before installation.'; fi
listeners=$(ss -H -ltnp "sport = :$port")
if [[ -n $listeners ]]; then
    pid=$(systemctl show encyclopedia.service -p MainPID --value 2>/dev/null || true)
    [[ $pid =~ ^[1-9][0-9]*$ && $listeners != *$'\n'* && $listeners == *"127.0.0.1:$port "* && $listeners == *"pid=$pid,"* ]] || die "Port $port is already in use by another listener."
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(+(a<22||(a===22&&b<18)));' || die '/usr/bin/node 22.18 or newer is required.'
[[ -d /etc/nginx/sites-available && -d /etc/nginx/sites-enabled ]] || die 'Expected Debian Nginx sites-available/sites-enabled layout.'
repo=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
for file in scripts/check-health.sh package.json package-lock.json dist/index.html server/http.ts server/worker.ts server/owner.ts node_modules/openai/package.json; do
    [[ -f "$repo/$file" ]] || die "Missing $file. Run npm ci and npm run build in the checkout as its owner."
done
[[ ! -L $conf && -d $conf && -O $conf && $(stat -c '%a' "$conf") == 700 ]] || die 'Run scripts/configure-key.sh first.'
[[ ! -L $conf/worker.env && -f $conf/worker.env && -O $conf/worker.env && $(stat -c '%a' "$conf/worker.env") == 600 ]] || die 'Run scripts/configure-key.sh to establish a root-owned 0600 worker credential.'
if ! grep -Eq '^OPENAI_API_KEY=sk-[A-Za-z0-9_-]{12,}$' "$conf/worker.env"; then die 'Invalid worker credential file.'; fi
if [[ -e "$conf/application.env" || -L "$conf/application.env" ]]; then
    [[ ! -L "$conf/application.env" && -O "$conf/application.env" && -f "$conf/application.env" ]] || die 'Unsafe application.env.'
    if grep -Eq '^[[:space:]]*OPENAI_API_KEY=' "$conf/application.env"; then die 'Keep the key exclusively in worker.env.'; fi
fi
for path in "$app" "$data" "$acme" "$backups"; do
    if [[ -e $path || -L $path ]]; then
        [[ ! -L $path && -d $path && -f "$app/.encyclopedia-install" ]] || die "Unexpected pre-existing path $path."
    fi
done
if getent passwd encyclopedia >/dev/null; then
    [[ -f "$app/.encyclopedia-install" && $(id -u encyclopedia) != 0 ]] || die 'Unexpected existing encyclopedia account.'
else
    getent group encyclopedia >/dev/null && die 'Unexpected existing encyclopedia group.'
    useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin encyclopedia
fi
install -d -m 0755 "$app" "$app/releases" "$acme" "$acme/.well-known" "$acme/.well-known/acme-challenge"
touch "$app/.encyclopedia-install"
install -d -m 0700 "$backups"
snap=$(mktemp -d "$backups/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
release="$app/releases/${snap##*/}"
install -d -m 0755 "$release"
# No package hooks, build commands or app code run as root. Only runtime trees are copied.
rsync -rl --safe-links --chmod=D755,F644 "$repo/server" "$repo/node_modules" "$repo/dist" "$repo/package.json" "$release/"
for path in "${paths[@]}"; do
    if [[ -e $path || -L $path ]]; then
        mkdir -p "$snap/files$(dirname "$path")"
        cp -a --no-dereference "$path" "$snap/files$path"
    fi
done
for unit in "${units[@]}"; do
    if systemctl is-enabled --quiet "$unit" 2>/dev/null; then touch "$snap/enabled-$unit"; fi
    if systemctl is-active --quiet "$unit"; then touch "$snap/active-$unit"; fi
done
# Arm rollback before any existing application processes stop.
rollback_on_failure() {
    local status=$?
    trap - EXIT HUP INT TERM
    [[ $status == 0 ]] && return
    echo "Installation failed. Restoring prior Encyclopedia configuration from $snap." >&2
    set +e
    (set -e; restore "$snap")
    local recovery=$?
    set -e
    if (( recovery != 0 )); then echo "Inspect the snapshot and run --rollback ${snap##*/} after correcting the error." >&2; fi
    exit "$status"
}
trap rollback_on_failure EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
for unit in "${units[@]}"; do
    if [[ -f "$snap/active-$unit" ]]; then systemctl stop "$unit"; fi
done
if [[ -d $data ]]; then
    tar -C "$data" -cpf "$snap/.data-partial" .
    mv "$snap/.data-partial" "$snap/data.tar"
fi
touch "$snap/ready"
install -d -o encyclopedia -g encyclopedia -m 0700 "$data"
ln -s "$release" "$app/.next-${snap##*/}"
mv -fT "$app/.next-${snap##*/}" "$app/current"
if [[ ! -f "$conf/application.env" ]]; then
    install -m 0600 /dev/null "$conf/application.env"
    cat > "$conf/application.env" <<'CONFIG'
DAILY_LIMIT_USD=25
MONTHLY_LIMIT_USD=100
ARTICLE_LIMIT_USD=10
MAX_ATTEMPTS=3
CONCURRENCY=2
CONFIG
fi
for unit in "${units[@]}"; do
    file=http.ts
    extra=''
    command='/usr/bin/node --experimental-strip-types'
    if [[ $unit == encyclopedia-worker.service ]]; then
        file=worker.ts
        extra="EnvironmentFile=$conf/worker.env"
        command="/usr/bin/flock --nonblock --no-fork $data/.worker.lock /usr/bin/node --experimental-strip-types"
    fi
    cat >"$unit_dir/$unit" <<UNIT
$marker
[Unit]
Description=Encyclopedia ${unit%.service}
After=network.target

[Service]
Type=simple
User=encyclopedia
Group=encyclopedia
WorkingDirectory=$app/current
EnvironmentFile=$conf/application.env
$extra
Environment=NODE_ENV=production
Environment=DATA_DIR=$data
Environment=PORT=$port
Environment=ORIGIN=https://$domain
ExecStart=$command $app/current/server/$file
Restart=on-failure
RestartSec=5s
UMask=0077
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$data
PrivateTmp=yes
PrivateDevices=yes
NoNewPrivileges=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
CapabilityBoundingSet=
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
[Install]
WantedBy=multi-user.target
UNIT
done
systemctl daemon-reload
# Owner password input is handled by the unprivileged application CLI, never by Nginx or the network.
(cd "$app/current" && runuser -u encyclopedia -- env -i PATH=/usr/bin:/bin DATA_DIR="$data" /usr/bin/node --experimental-strip-types server/owner.ts)
systemctl enable --now encyclopedia.service
bash "$repo/scripts/check-health.sh" "Local API" 30 --noproxy '*' "http://127.0.0.1:$port/api/health" || die 'Local API health check failed. Inspect journalctl -u encyclopedia.'
write_http() {
    cat <<HTTP
$marker
server {
    listen 80;
    listen [::]:80;
    server_name $domain;
    access_log off;
    location ^~ /.well-known/acme-challenge/ { root $acme; limit_except GET HEAD { deny all; } try_files \$uri =404; }
    location / { return 301 https://$domain\$request_uri; }
}
HTTP
}
write_https() {
    cat <<HTTPS
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $domain;
    ssl_certificate /etc/letsencrypt/live/$domain/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$domain/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 32k;
    access_log off;
    location / {
        proxy_pass http://127.0.0.1:$port;
        proxy_http_version 1.1;
        proxy_set_header Host $domain;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header Connection "";
    }
}
HTTPS
}
install_config() {
    local staged
    staged=$(mktemp "$(dirname "$vhost")/.encyclopedia-XXXXXXXX")
    cat > "$staged"
    chmod 0644 "$staged"
    mv -fT "$staged" "$vhost"
    if [[ ! -L $enabled ]]; then ln -s "$vhost" "$enabled"; fi
    nginx -t
    systemctl reload nginx
}
certdir="/etc/letsencrypt/live/$domain"
if [[ ! -s "$certdir/fullchain.pem" || ! -s "$certdir/privkey.pem" ]]; then
    write_http | install_config
elif [[ ! -L $enabled ]]; then
    # A previous attempt may have issued the certificate before rolling back.
    { write_http; write_https; } | install_config
fi
certbot certonly --non-interactive --webroot -w "$acme" --cert-name "$domain" -d "$domain" --keep-until-expiring || die 'Certbot failed. Check the existing ACME account, DNS/proxy and public port 80 challenge routing.'
{ write_http; write_https; } | install_config
install -d -m 0755 "$(dirname "$hook")"
cat >"$hook" <<HOOK
#!/bin/sh
$marker
if [ "\$RENEWED_LINEAGE" = "$certdir" ]; then /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx; fi
HOOK
chmod 0755 "$hook"
bash "$repo/scripts/check-health.sh" "Origin HTTPS" 60 --noproxy '*' --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" || {
    echo 'Certificate selected by the loopback listener for this SNI hostname:' >&2
    timeout 5 openssl s_client -connect 127.0.0.1:443 -servername "$domain" </dev/null 2>/dev/null | openssl x509 -noout -subject -ext subjectAltName >&2 || true
    die 'Origin HTTPS health check failed. Compare the served names above with the configured server_name and certificate.'
}
bash "$repo/scripts/check-health.sh" "Public HTTPS" 60 "https://$domain/api/health" || die 'Public HTTPS health check failed. Check DNS, proxy TLS mode and access rules.'
worker_started=1
systemctl enable --now encyclopedia-worker.service
systemctl is-active --quiet encyclopedia-worker || die 'Worker failed to start.'
trap - EXIT HUP INT TERM
echo "Healthy: https://$domain | Port $port | Rollback: sudo bash $repo/scripts/deploy.sh --rollback ${snap##*/}"

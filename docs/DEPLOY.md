# Self-hosting Encyclopedia

## Host layout

Encyclopedia uses the Debian Nginx `sites-available` and `sites-enabled` convention, a dedicated non-login system account, individual application and worker units, and Certbot HTTP-01 webroot validation. The application listens on `127.0.0.1:4783`. Both units use the same private SQLite database and covers directory. A separate worker environment file keeps the API credential out of the HTTP service's environment. The worker unit holds an exclusive process lock across Node restarts.

| Path | Purpose |
| --- | --- |
| `/opt/encyclopedia/releases/` | Root-owned copies of the built application, backend source and locked dependencies |
| `/opt/encyclopedia/current` | Atomic link to the selected release |
| `/var/lib/encyclopedia/` | Owner-only private library, sessions, research, artwork and queue |
| `/etc/encyclopedia/application.env` | Shared model, rate and budget settings, root-owned mode 0600 |
| `/etc/encyclopedia/worker.env` | OpenAI key loaded by systemd for the worker only, root-owned mode 0600 |
| `/etc/nginx/sites-available/encyclopedia.vincentmossman.com` | Managed virtual host |
| `/var/www/encyclopedia-acme/` | Public HTTP-01 challenge webroot |
| `/var/backups/encyclopedia/` | Private deployment snapshots and owner-triggered library backups |

The web process and worker share a Unix account to access the private database. Treat either process as trusted with the library. Source checkout, testing, dependency installation and builds run as the repository owner. The installer copies a prebuilt release and starts all application code as the dedicated service account.

## First installation

Use a terminal on the Contabo host. Install Node 22.18 or newer at `/usr/bin/node`, npm, Python 3, rsync, util-linux, systemd, Nginx, curl and Certbot. The script expects a running Debian-style Nginx installation and an existing Certbot account with its terms accepted. DNS must point or proxy to this host. Port 80 must allow public ACME challenges. For a proxied domain, configure the proxy to reach the origin using validated HTTPS and to bypass caching of private pages and API responses.

Build and test from the checkout as its owner.

```sh
cd /home/maestro/encyclopedia
npm ci
npm run build
npm test
```

Create the restricted worker credential. The helper accepts the OpenAI project key through a hidden terminal prompt. Run this yourself on the server. A subsequent invocation asks for confirmation before replacing the key.

```sh
sudo bash /home/maestro/encyclopedia/scripts/configure-key.sh
```

Read the deployment script and run it with the explicit domain argument.

```sh
sudo bash /home/maestro/encyclopedia/scripts/deploy.sh --domain encyclopedia.vincentmossman.com
```

The first installation asks you to choose a library owner password in the terminal. Save it in your password manager. Subsequent runs preserve the owner. The installer checks the destination, port, active Nginx server names and existing configuration, preserves the prior release and configuration, and checks local API health. It uses Certbot in webroot-only mode, validates Nginx before each graceful reload, and verifies both the origin certificate and the public HTTPS health response. After a graceful reload, the installer opens fresh TLS connections for up to 60 seconds at the origin and another 60 seconds at the public endpoint. Every attempt validates the hostname and certificate chain. If issuance succeeded on a previous run, the installer can reuse the certificate and existing owner account. Its final output contains the exact rollback command. The new worker starts after both HTTPS checks succeed. A systemd restart of these two units does not require an Nginx reload.

Check the two units, certificate and public health after installation.

```sh
systemctl status encyclopedia.service encyclopedia-worker.service
sudo certbot certificates --cert-name encyclopedia.vincentmossman.com
curl --fail https://encyclopedia.vincentmossman.com/api/health
```

Use `sudo certbot renew --dry-run --cert-name encyclopedia.vincentmossman.com` to exercise renewal with the staging CA. Keep the host's existing Certbot renewal timer active. The dedicated renewal hook validates Nginx and reloads it only for this certificate lineage.

To run the optional real provider smoke test after provisioning, use the explicit budget procedure in [API integration](API.md).

## Settings and updates

Edit model, reasoning, price and concurrency settings with `sudoedit /etc/encyclopedia/application.env`. Each volume has a cumulative $3 estimated allowance. The owner can authorize additional $3 increments on a paused job. Earlier daily, monthly, per-article and attempt-count environment settings are ignored by the library after upgrade. The isolated smoke test retains its explicit diagnostic cap. The environment reference lists the accepted variable names. Production paths, origin and port are defined by the installer and must match the Nginx upstream and health checks. Keep those three settings out of custom environment overrides. Keep the key in the dedicated worker file. See [API integration](API.md) and the [example environment](../.env.example).

Load general changes with `sudo systemctl restart encyclopedia.service encyclopedia-worker.service`. For key rotation, run the credential helper again, wait until current generation jobs finish and restart only `encyclopedia-worker.service`. The existing key can then be revoked in the OpenAI project.

For an upgrade, finish active jobs where practical. Check out the intended reviewed Git commit, install the locked dependencies, build and test, then run the same deployment command. Each invocation creates a private snapshot before starting the new release. Unchanged configuration can be deployed repeatedly. Snapshots and prior releases accumulate intentionally. Review their sizes and retention yourself.

## Recovery

Deployment errors after the snapshot trigger a rollback of this site's Nginx definition, unit files, prior release link, prior shared configuration and previously active services. The script reports the snapshot directory. Inspect the failure first using the two application units in the journal and the Nginx error log. Credentials, ACME registration, certificates and unrelated sites are outside the rollback scope.

To roll back a later deployment manually, substitute the exact snapshot ID the successful installer printed. If the snapshot contains a previous database, the script restores it with its covers. That returns the library to the deployment timestamp. It keeps newer data privately in a displaced directory and in a pre-restore archive. Review those copies before disposing of anything. A manual rollback that restores older data leaves the worker disabled. Compare the restored queue and usage records with provider activity before using `sudo systemctl enable --now encyclopedia-worker.service`.

```sh
sudo bash /home/maestro/encyclopedia/scripts/deploy.sh --rollback SNAPSHOT_ID
```

See [private backups and restoration](BACKUP.md) for independent library recovery and offline verification.

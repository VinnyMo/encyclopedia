# Private backups and restoration

The library database contains the owner password hash, active sessions, questions, sources, editorial work, usage reservations and persistent jobs. A complete data backup includes the entire state directory, including SQLite WAL files and every generated cover and the cached article figures. Treat every copy as private. Git contains the software only.

Create a consistent snapshot during a quiet generation window.

```sh
sudo bash /home/maestro/encyclopedia/scripts/backup.sh
```

The helper acquires the deployment lock, briefly stops whichever Encyclopedia units are running, archives their shared data and then restores their original running state. Record the printed backup path. It contains `library.tar`, a SHA-256 manifest and the release directory used at backup time. Keep the application commit, dependency lockfile and required Node version with your backup records. Use an encrypted destination for an off-host copy. Store the worker key in a separate secret manager or generate a new one when recovering.

## Check a backup without changing the application

Use a private directory and the `sqlite3` CLI. Execute the following in a root shell, replacing the sample backup path. Protect extracted copies just like the live library.

```bash
set -e
umask 077
backup=/var/backups/encyclopedia/library-REPLACE_WITH_PRINTED_ID
(cd "$backup" && sha256sum -c SHA256SUMS)
restore=$(mktemp -d /var/lib/encyclopedia-restore.XXXXXXXX)
tar --no-same-owner -C "$restore" -xpf "$backup/library.tar"
test "$(sqlite3 "$restore/library.sqlite" 'PRAGMA integrity_check')" = ok
test -z "$(sqlite3 "$restore/library.sqlite" 'PRAGMA foreign_key_check')"
test -d "$restore/covers"
printf 'Verified candidate: %s\n' "$restore"
```

Only restore an archive from a trusted backup process. Keep the validated candidate and original backup until you verify login, article reading and covers.

## Activate a verified restoration

This operation replaces the active library at a deliberate maintenance window. Use a compatible application release. Stop both units and retain the current data before switching to the verified directory. On a new machine, complete the normal deployment first so the service user, directory layout, certificate and configuration exist. Execute the following in the same root shell used above.

```bash
exec 9>/run/encyclopedia-deploy/lock
flock -n 9
systemctl stop encyclopedia-worker.service encyclopedia.service
prior=$(mktemp -d /var/lib/encyclopedia-before-restore.XXXXXXXX)
mv -T /var/lib/encyclopedia "$prior"
chown -R encyclopedia:encyclopedia "$restore"
chmod 0700 "$restore"
mv -T "$restore" /var/lib/encyclopedia
systemctl start encyclopedia.service
curl --fail https://encyclopedia.vincentmossman.com/api/health
```

Sign in and check a representative article, its source links and its cover. Review any jobs that were in flight when the backup was taken. A stale backup can predate a paid request that already reached the provider. Reconcile provider activity and cancel obsolete queued work in the UI before starting the worker. The restored usage ledger represents the backup timestamp. Compare it with provider billing before allowing additional spend.

```bash
systemctl start encyclopedia-worker.service
systemctl is-active encyclopedia.service encyclopedia-worker.service
flock -u 9
```

If verification fails, stop the two units, move the restored tree to another private directory, move the exact retained `$prior` directory back to `/var/lib/encyclopedia`, and restart the units that were running before the restore.

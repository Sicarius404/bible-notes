# PocketBase backup and offline restore

These helpers require a Unix-like host and Python 3.9 or later. The backend image pins PocketBase 0.43.3. See the [upgrade and rollback runbook](pocketbase-upgrade-0.43.md) before replacing an older server. Production Compose requires a unique `PB_ADMIN_PASSWORD` in Coolify; it will not start with a password from the repository. If an older default may have been used, rotate the credential using your normal secret-management process. Do not put passwords in a command line or commit them.

## Back up

With PocketBase running, provide `POCKETBASE_URL` and explicit `POCKETBASE_ADMIN_EMAIL` and `POCKETBASE_ADMIN_PASSWORD` in the job's protected environment (`PB_ADMIN_EMAIL` and `PB_ADMIN_PASSWORD` are also recognized). The URL defaults to `http://127.0.0.1:8090`. Use HTTPS off loopback. The backup job connects directly and does not forward administrator credentials through an environment proxy.

```bash
./scripts/backup.sh --output-dir /path/to/protected/backups
```

PocketBase makes a native snapshot through its [backup API](https://pocketbase.io/docs/api-backups/). The script obtains a file token, downloads the named archive, checks ZIP integrity, SQLite database integrity and the PocketBase catalog, and publishes it only after validation. It does not start/stop PocketBase, copy a live database, or prune archives. Plan separate retention for local copies and PocketBase server-side copies; API creation retains a copy on the server. Restrict access to backup files and keep a verified copy off-host. Optional remotely stored uploaded files are not included unless separately backed up. A successful ZIP check is not a restore rehearsal.

## Rehearse or recover

Start with a **disposable stopped PocketBase instance and synthetic data**. Stop the exact target service and prevent its supervisor from restarting it during maintenance. Use the actual host directory backing `/pb_data`, not a mount root in a running container. Check the absolute destination before approving the prompt. The tool does not guess which process to kill or stop a service for you; `--offline` is your explicit confirmation that the target is stopped.

```bash
./scripts/restore.sh /path/to/verified.zip --data-dir /path/to/stopped/pb_data --offline
```

The helper accepts native PocketBase archives and legacy archives with one `pb_data/` wrapper. It rejects invalid archives, unsafe members and invalid databases, then stages the checked files beside the target. Only after you type `RESTORE` does it rename the original directory to a separately named sibling and promote the staging directory. A failed promotion restores the original path if possible. Existing paths keep their Unix ownership and access modes; new paths use the existing database owner and access policy. Run with enough permissions to restore those owners. Custom ACLs, extended attributes and SELinux labels are not copied; reapply them before starting if your host requires them. Leave enough free space for the extracted archive and keep the original directory until you've restarted PocketBase and verified records, uploads and permissions. On a crash or failed health check, stop services again and recover from the printed prior directory; no automatic deletion is performed.

## Regression tests

Run `python3 -B -m unittest discover -s scripts/tests`. The tests use synthetic SQLite databases and mocked HTTP responses only.

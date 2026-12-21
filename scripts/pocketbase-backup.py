"""PocketBase v0.37.x backup and offline restore. Standard library only."""

import argparse
import contextlib
import datetime as dt
import fcntl
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import signal
import sqlite3
import stat
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile


REPO_ROOT = Path(__file__).resolve().parents[1]
EXCLUDED_ROOTS = {"backups", ".pb_temp_to_delete", ".autocert_cache", "lost+found"}
SQLITE_ENTRIES = {
    name + suffix
    for name in ("data.db", "auxiliary.db")
    for suffix in ("", "-wal", "-shm", "-journal")
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Do not forward credentials or a file token to another origin."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def backup_url():
    url = os.environ.get("POCKETBASE_URL", "http://127.0.0.1:8090").rstrip("/")
    parts = urllib.parse.urlsplit(url)
    if (not parts.hostname or parts.username is not None or parts.password is not None
            or parts.query or parts.fragment):
        raise ValueError("POCKETBASE_URL must be the PocketBase base URL, without credentials.")
    if parts.scheme != "https" and not (
        parts.scheme == "http" and parts.hostname in {"127.0.0.1", "::1", "localhost"}
    ):
        raise ValueError("Use HTTPS for PocketBase, or HTTP on loopback only.")
    return url


def request(opener, url, *, method="GET", body=None, token=None, timeout=30):
    headers = {}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    if token:
        headers["Authorization"] = token
    return opener.open(urllib.request.Request(url, data=data, headers=headers, method=method),
                       timeout=timeout)


def token_from(response):
    # Never expose the auth response (which contains a credential) in error output.
    try:
        token = json.load(response).get("token")
    except (AttributeError, ValueError):
        token = None
    if not isinstance(token, str) or not token or any(c.isspace() for c in token):
        raise ValueError("PocketBase returned no usable token.")
    return token


def archive_entries(archive):
    """Validate ZIP members and return their paths relative to pb_data."""
    paths = []
    seen = set()
    for entry in archive.infolist():
        raw = entry.orig_filename
        name = raw[:-1] if raw.endswith("/") else raw
        components = name.split("/")
        if (not name or any(p in {"", ".", ".."} for p in components)
                or "\\" in raw or "\x00" in raw or ":" in raw):
            raise ValueError("Archive contains an unsafe path.")
        kind = stat.S_IFMT(entry.external_attr >> 16)
        if kind not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG):
            raise ValueError("Archive contains a link or non-regular file.")
        path = PurePosixPath(name)
        if path in seen:
            raise ValueError("Archive contains a duplicate path.")
        seen.add(path)
        paths.append((entry, path))

    # Native API archives are flat at the root. Legacy script archives wrap pb_data.
    wrapped = PurePosixPath("data.db") not in seen
    result = []
    files = set()
    for entry, path in paths:
        if wrapped:
            if path.parts[0] != "pb_data":
                raise ValueError("Archive has no PocketBase data.db at the expected location.")
            if len(path.parts) == 1 and entry.is_dir():
                continue
            path = PurePosixPath(*path.parts[1:])
        if not entry.is_dir():
            files.add(path)
        result.append((entry, path))
    if PurePosixPath("data.db") not in files:
        raise ValueError("Archive has no PocketBase data.db.")
    if any(parent in files for _, path in result for parent in path.parents):
        raise ValueError("A file is also used as an archive directory.")
    return result


def validate_download(path):
    # Validate the full ZIP, then extract the databases and their sidecars for the
    # same checks used by restore. A SQLite signature alone does not prove recovery.
    with tempfile.TemporaryDirectory(prefix=".database-check-", dir=path.parent) as scratch:
        stage = Path(scratch)
        extract_backup(path, stage, database_only=True)
        validate_data_dir(stage)


def create_backup(output):
    email = os.environ.get("POCKETBASE_ADMIN_EMAIL") or os.environ.get("PB_ADMIN_EMAIL")
    password = os.environ.get("POCKETBASE_ADMIN_PASSWORD") or os.environ.get("PB_ADMIN_PASSWORD")
    if not email or not password:
        raise ValueError("Set explicit PocketBase superuser email and password variables.")
    url = backup_url()
    # Do not let HTTP_PROXY relay a loopback request containing credentials.
    opener = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
    with request(opener, url + "/api/collections/_superusers/auth-with-password",
                 method="POST", body={"identity": email, "password": password}) as response:
        auth = token_from(response)

    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d_%H%M%S")
    name = f"bible-notes-{stamp}-{uuid.uuid4().hex}.zip"
    with request(opener, url + "/api/backups", method="POST", body={"name": name},
                 token=auth, timeout=600) as response:
        if response.status != 204:
            raise ValueError("PocketBase did not confirm backup creation (expected HTTP 204).")

    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix=".download-", dir=output) as scratch:
        temporary = Path(scratch) / name
        # A newly stored file can briefly be unavailable with an S3 backups backend.
        for attempt in range(4):
            with request(opener, url + "/api/files/token", method="POST", token=auth) as response:
                file_token = token_from(response)
            download_url = url + "/api/backups/" + name + "?" + urllib.parse.urlencode(
                {"token": file_token}
            )
            try:
                with request(opener, download_url, timeout=600) as response, temporary.open("wb") as out:
                    if response.status != 200:
                        raise ValueError("PocketBase did not return a complete backup (expected HTTP 200).")
                    shutil.copyfileobj(response, out)
                    out.flush()
                    os.fsync(out.fileno())
                break
            except urllib.error.HTTPError as error:
                if error.code != 404 or attempt == 3:
                    raise
                error.close()
                time.sleep(2 ** attempt)

        validate_download(temporary)
        destination = output / name
        # Publish only a validated archive; never overwrite a previous backup.
        os.link(temporary, destination)
    print(f"Backup verified and saved: {destination}")


def validate_database(database, require_pocketbase=False):
    with contextlib.closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        connection.execute("PRAGMA trusted_schema = OFF")
        if connection.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError(f"SQLite integrity check failed for {database.name}.")
        if require_pocketbase and connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='_collections'"
        ).fetchone() is None:
            raise ValueError("data.db is not a PocketBase application database.")


def extract_backup(source, stage, database_only=False):
    with zipfile.ZipFile(source) as archive:
        entries = archive_entries(archive)
        if database_only and archive.testzip() is not None:
            raise ValueError("Archive is corrupt.")
        for entry, path in entries:
            if path.parts[0] in EXCLUDED_ROOTS:
                continue
            if database_only and (len(path.parts) != 1 or path.name not in SQLITE_ENTRIES):
                continue
            target = stage.joinpath(*path.parts)
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as in_file, target.open("xb") as out:
                    shutil.copyfileobj(in_file, out)
                    out.flush()
                    os.fsync(out.fileno())

def validate_data_dir(data):
    validate_database(data / "data.db", require_pocketbase=True)
    if (data / "auxiliary.db").is_file():
        validate_database(data / "auxiliary.db")


def restore_permissions(stage, data, root_info, db_info):
    # A bind directory may be root:group while the DB belongs to the application's
    # service user. Keep existing modes/owners and use DB permissions for new entries.
    db_mode = db_info.st_mode & 0o666 if db_info else 0
    default_file = db_mode or 0o600
    default_dir = default_file | ((default_file & 0o444) >> 2) | ((default_file & 0o222) >> 1)
    existing = {(): root_info}

    def existing_info(parts):
        if parts not in existing:
            parent = existing_info(parts[:-1])
            try:
                existing[parts] = (
                    data.joinpath(*parts).lstat()
                    if parent is not None and stat.S_ISDIR(parent.st_mode) else None
                )
            except FileNotFoundError:
                existing[parts] = None
        return existing[parts]

    for path in sorted([*stage.rglob("*"), stage], key=lambda p: len(p.parts), reverse=True):
        directory = path.is_dir()
        prior = existing_info(path.relative_to(stage).parts)
        same_type = prior and (stat.S_ISDIR(prior.st_mode) if directory else stat.S_ISREG(prior.st_mode))
        owner = prior if same_type else (db_info or root_info)
        if same_type:
            mode = prior.st_mode & (0o3777 if directory else 0o666)
        else:
            mode = default_dir if directory else default_file
        current = path.stat()
        if (current.st_uid, current.st_gid) != (owner.st_uid, owner.st_gid):
            os.chown(path, owner.st_uid, owner.st_gid)
        path.chmod(mode)


def restore_backup(source, target, offline):
    if not offline:
        raise ValueError("Stop PocketBase and disable automatic restarts first; then pass --offline.")
    if not source.is_file():
        raise ValueError("Backup archive not found.")
    if target.is_symlink() or not target.is_dir():
        raise ValueError("Choose an existing PocketBase data directory, not a symlink.")
    data = target.resolve(strict=True)
    if data == data.parent or os.path.ismount(data):
        raise ValueError("Choose the named host-side data directory, not a filesystem mount root.")
    # Confirm that the operator chose data, not an arbitrary nonempty directory.
    if any(data.iterdir()) and ((data / "data.db").is_symlink() or not (data / "data.db").is_file()):
        raise ValueError("A nonempty restore destination must contain a regular PocketBase data.db.")

    with (data.parent / ("." + data.name + ".restore.lock")).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(prefix=".pb-restore-", dir=data.parent) as scratch:
            stage = Path(scratch) / "data"
            stage.mkdir()
            extract_backup(source, stage)
            validate_data_dir(stage)
            root_info = data.stat()
            database = data / "data.db"
            db_info = database.lstat() if database.is_file() else None
            restore_permissions(stage, data, root_info, db_info)

            print(f"Validated {source.resolve()}. Replace stopped PocketBase data at {data}?")
            if input("Type RESTORE to proceed: ") != "RESTORE":
                print("Restore cancelled. Existing data unchanged.")
                return

            rollback = data.with_name(f"{data.name}.before-restore-{uuid.uuid4().hex}")
            print(f"Keeping prior data at: {rollback}", flush=True)
            try:
                data.rename(rollback)
                stage.rename(data)
            except BaseException:
                if rollback.exists() and not data.exists():
                    try:
                        rollback.rename(data)
                    except OSError:
                        print(f"Automatic rollback failed; original data remains at {rollback}.",
                              file=sys.stderr)
                raise

    print(f"Restore staged at {data}. Start PocketBase and verify before retiring {rollback}.")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("backup", help="Create and download an authenticated backup.")
    backup.add_argument("--output-dir", type=Path, default=REPO_ROOT / "backups")
    restore = commands.add_parser("restore", help="Replace data only while PocketBase is stopped.")
    restore.add_argument("archive", type=Path)
    restore.add_argument("--data-dir", type=Path, required=True)
    restore.add_argument("--offline", action="store_true",
                         help="Confirm the PocketBase process is stopped and will not auto-restart.")
    args = parser.parse_args()
    # Give SIGTERM the same rollback behavior as a terminal interrupt.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        if args.command == "backup":
            create_backup(args.output_dir)
        else:
            restore_backup(args.archive, args.data_dir, args.offline)
    except urllib.error.HTTPError as error:
        # Do not print response bodies, URLs, or token query arguments.
        print(f"PocketBase request failed (HTTP {error.code}).", file=sys.stderr)
        return 1
    except urllib.error.URLError:
        print("Could not connect securely to PocketBase.", file=sys.stderr)
        return 1
    except (OSError, ValueError, EOFError, RuntimeError, zipfile.BadZipFile, sqlite3.Error) as error:
        print(f"Backup/restore failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

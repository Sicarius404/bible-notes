"""Synthetic backup/restore regression tests; no server or real credentials."""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import tempfile
import unittest
from unittest import mock
import urllib.error
import urllib.request
import zipfile


spec = importlib.util.spec_from_file_location(
    "pocketbase_backup", Path(__file__).resolve().parents[1] / "pocketbase-backup.py"
)
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)


class Response(io.BytesIO):
    def __init__(self, payload=b"", status=200):
        super().__init__(payload)
        self.status = status


class BackupRestoreTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.target = self.root / "pb_data"
        self.target.mkdir()
        self.create_db(self.target / "data.db", "existing")
        self.restore_db = self.root / "new.db"
        self.create_db(self.restore_db, "restored")
        self.output = self.root / "backups"

    def create_db(self, path, marker):
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.execute("CREATE TABLE _collections (name TEXT)")
            db.execute("INSERT INTO _collections VALUES (?)", (marker,))
            db.commit()

    def marker(self, path):
        with contextlib.closing(sqlite3.connect(path / "data.db")) as db:
            return db.execute("SELECT name FROM _collections").fetchone()[0]

    def archive(self, prefix="", bad=False):
        path = self.root / "fixture.zip"
        with zipfile.ZipFile(path, "w") as archive:
            if bad:
                archive.writestr(prefix + "data.db", b"not a database")
            else:
                archive.write(self.restore_db, prefix + "data.db")
            archive.writestr(prefix + "storage/photo.txt", "synthetic photo")
        return path

    def test_authenticated_create_then_separate_file_token_download(self):
        payload = self.archive().read_bytes()
        env = {"POCKETBASE_URL": "https://example.invalid",
               "POCKETBASE_ADMIN_EMAIL": "fixture@example.invalid",
               "POCKETBASE_ADMIN_PASSWORD": 'fake secret "with" a quote'}
        auth = Response(json.dumps({"token": "auth-fixture"}).encode())
        file = Response(json.dumps({"token": "file-fixture"}).encode())
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            ops, "request", side_effect=[auth, Response(status=204), file, Response(payload)]
        ) as requests:
            ops.create_backup(self.output)
        calls = requests.call_args_list
        method_urls = [(c.kwargs.get("method", "GET"), c.args[1]) for c in calls]
        name = calls[1].kwargs["body"]["name"]
        self.assertEqual(method_urls, [
            ("POST", "https://example.invalid/api/collections/_superusers/auth-with-password"),
            ("POST", "https://example.invalid/api/backups"),
            ("POST", "https://example.invalid/api/files/token"),
            ("GET", f"https://example.invalid/api/backups/{name}?token=file-fixture"),
        ])
        self.assertEqual(calls[0].kwargs["body"]["password"], env["POCKETBASE_ADMIN_PASSWORD"])
        self.assertEqual(calls[1].kwargs["token"], "auth-fixture")
        self.assertEqual(calls[2].kwargs["token"], "auth-fixture")
        self.assertNotIn("token", calls[3].kwargs)
        self.assertEqual(list(self.output.iterdir()), [self.output / name])
        self.assertEqual((self.output / name).read_bytes(), payload)

    def test_http_error_never_publishes_an_archive(self):
        env = {"POCKETBASE_ADMIN_EMAIL": "fixture@example.invalid",
               "POCKETBASE_ADMIN_PASSWORD": "fake secret"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            ops, "request", side_effect=urllib.error.HTTPError(None, 401, "Denied", {}, None)
        ) as requests:
            with self.assertRaises(urllib.error.HTTPError):
                ops.create_backup(self.output)
        self.assertEqual(requests.call_count, 1)
        self.assertFalse(self.output.exists())

    def test_corrupt_download_never_publishes_an_archive(self):
        env = {"POCKETBASE_ADMIN_EMAIL": "fixture@example.invalid",
               "POCKETBASE_ADMIN_PASSWORD": "fake secret"}
        token = b'{"token":"fixture"}'
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            ops, "request", side_effect=[Response(token), Response(status=204),
                                        Response(token), Response(b"not even a zip")]
        ):
            with self.assertRaises(zipfile.BadZipFile):
                ops.create_backup(self.output)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_sqlite_signature_does_not_pass_as_a_valid_backup(self):
        path = self.root / "valid-header.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("data.db", b"SQLite format 3\x00" + b"truncated")
        with self.assertRaises(sqlite3.DatabaseError):
            ops.validate_download(path)

    def test_unrelated_sqlite_is_not_a_pocketbase_backup(self):
        other = self.root / "other.db"
        with contextlib.closing(sqlite3.connect(other)) as db:
            db.execute("CREATE TABLE unrelated (text TEXT)")
        path = self.root / "unrelated.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.write(other, "data.db")
        with self.assertRaisesRegex(ValueError, "not a PocketBase"):
            ops.validate_download(path)

    def test_restore_preserves_database_permissions_and_new_files_use_them(self):
        self.target.chmod(0o770)
        (self.target / "data.db").chmod(0o660)
        with mock.patch("builtins.input", return_value="RESTORE"):
            ops.restore_backup(self.archive(), self.target, True)
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o770)
        self.assertEqual(stat.S_IMODE((self.target / "data.db").stat().st_mode), 0o660)
        self.assertEqual(stat.S_IMODE((self.target / "storage").stat().st_mode), 0o770)
        self.assertEqual(stat.S_IMODE((self.target / "storage/photo.txt").stat().st_mode), 0o660)

    def test_environment_proxy_is_not_used_for_superuser_auth(self):
        env = {"POCKETBASE_ADMIN_EMAIL": "fixture@example.invalid",
               "POCKETBASE_ADMIN_PASSWORD": "fake secret",
               "HTTP_PROXY": "http://example.invalid:3128"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            ops, "request", side_effect=urllib.error.HTTPError(None, 401, "Denied", {}, None)
        ) as requests:
            with self.assertRaises(urllib.error.HTTPError):
                ops.create_backup(self.output)
        opener = requests.call_args.args[0]
        self.assertFalse(any(isinstance(handler, urllib.request.ProxyHandler)
                             and handler.proxies for handler in opener.handlers))

    def test_remote_plain_http_is_rejected(self):
        with mock.patch.dict(os.environ, {"POCKETBASE_URL": "http://example.invalid"}, clear=True):
            with self.assertRaisesRegex(ValueError, "HTTPS"):
                ops.backup_url()

    def test_restore_requires_stopped_confirmation(self):
        with self.assertRaisesRegex(ValueError, "Stop PocketBase"):
            ops.restore_backup(self.archive(), self.target, False)
        self.assertEqual(self.marker(self.target), "existing")

    def test_corrupt_restore_keeps_existing_data(self):
        with mock.patch("builtins.input", side_effect=AssertionError("Do not prompt")):
            with self.assertRaises(sqlite3.DatabaseError):
                ops.restore_backup(self.archive(bad=True), self.target, True)
        self.assertEqual(self.marker(self.target), "existing")
        self.assertFalse(list(self.root.glob("pb_data.before-restore-*")))

    def test_cancel_keeps_existing_data(self):
        with mock.patch("builtins.input", return_value="no"):
            ops.restore_backup(self.archive(), self.target, True)
        self.assertEqual(self.marker(self.target), "existing")

    def test_native_and_legacy_restore_retain_previous_data(self):
        for prefix in ("", "pb_data/"):
            with self.subTest(prefix=prefix):
                with mock.patch("builtins.input", return_value="RESTORE"):
                    ops.restore_backup(self.archive(prefix), self.target, True)
                self.assertEqual(self.marker(self.target), "restored")
                self.assertEqual((self.target / "storage/photo.txt").read_text(), "synthetic photo")
                previous, = self.root.glob("pb_data.before-restore-*")
                self.assertEqual(self.marker(previous), "existing")
                shutil.rmtree(self.target)
                previous.rename(self.target)

    def test_failed_promotion_rolls_back_original(self):
        rename = Path.rename

        def fail_staged_rename(path, target):
            if path.name == "data" and path.parent.name.startswith(".pb-restore-"):
                raise OSError("simulated promotion failure")
            return rename(path, target)

        with mock.patch("builtins.input", return_value="RESTORE"), mock.patch.object(
            Path, "rename", fail_staged_rename
        ):
            with self.assertRaisesRegex(OSError, "promotion"):
                ops.restore_backup(self.archive(), self.target, True)
        self.assertEqual(self.marker(self.target), "existing")
        self.assertFalse(list(self.root.glob("pb_data.before-restore-*")))


if __name__ == "__main__":
    unittest.main()

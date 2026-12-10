"""Exercise administrator authorization, WAL snapshots, and archive publication."""
import hashlib
import json
import os
import sqlite3
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from api import data_backup as backup_api
from services import data_backup, project_backup_files


@pytest.fixture
def source(tmp_path, monkeypatch):
    path = tmp_path / "live.db"
    monkeypatch.setattr(data_backup, "DB_PATH", str(path))
    monkeypatch.delenv("BUSINESS_ANALYSIS_BACKUP_DIRS", raising=False)
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE records (value TEXT)")
        connection.commit()
        connection.execute("INSERT INTO records VALUES ('committed in WAL')")
        connection.commit()
        assert path.with_suffix(".db-wal").is_file()
        yield path
    finally:
        connection.close()


def test_zip_contains_usable_sqlite_snapshot_and_manifest(source, tmp_path, monkeypatch):
    extra = tmp_path / "separate"
    extra.mkdir(mode=0o700)
    monkeypatch.setenv("BUSINESS_ANALYSIS_BACKUP_DIRS", str(extra))
    target = data_backup.resolve_destination(str(extra), "年末留档")
    result = data_backup.create_archive(target)

    files = list(target.iterdir())
    assert len(files) == 1
    assert files[0].name == result["filename"]
    if os.name == "posix":
        assert files[0].stat().st_mode & 0o777 == 0o600
    with ZipFile(files[0]) as archive:
        assert archive.namelist() == ["business_data.db", "manifest.json"]
        assert archive.testzip() is None
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["integrityCheck"] == manifest["quickCheck"] == "ok"
        assert manifest["sha256"] == result["databaseSha256"]
        assert manifest["sha256"] == hashlib.sha256(archive.read("business_data.db")).hexdigest()
        restored = archive.extract("business_data.db", tmp_path / "restored")
    with sqlite3.connect(restored) as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert connection.execute("SELECT value FROM records").fetchone() == ("committed in WAL",)


def test_directory_boundary_and_no_partial_archive(source, tmp_path, monkeypatch):
    root = data_backup.backup_roots()[0]
    with pytest.raises(ValueError):
        data_backup.resolve_destination(str(tmp_path), "")
    for folder in ("/tmp", "..", "demo/subfolder", "demo\\subfolder"):
        with pytest.raises(ValueError):
            data_backup.resolve_destination(str(root), folder)

    target = data_backup.resolve_destination(str(root), "private")
    link = root / "link"
    try:
        link.symlink_to(tmp_path, target_is_directory=True)
    except OSError:
        pass  # Creating a symlink on Windows can require elevated permissions.
    else:
        with pytest.raises(ValueError):
            data_backup.resolve_destination(str(root), "link")

    def broken_archive(*args, **kwargs):
        raise OSError("test write failure")

    monkeypatch.setattr(data_backup, "ZipFile", broken_archive)
    with pytest.raises(OSError):
        data_backup.create_archive(target)
    assert list(target.iterdir()) == []
    assert not list(root.glob(".snapshot-*"))


def test_backup_routes_enforce_admin_and_report_job(auth_db, approved_user, tmp_path, monkeypatch):
    from main import app

    client = TestClient(app)
    route = "/api/data-backup"
    monkeypatch.setattr(data_backup, "DB_PATH", str(tmp_path / "auth_test.db"))
    monkeypatch.setattr(backup_api, "_job", None)
    monkeypatch.delenv("BUSINESS_ANALYSIS_BACKUP_DIRS", raising=False)
    root = str(data_backup.backup_roots()[0])
    body = {"root": root, "folder": "acceptance"}

    assert client.get(route).status_code == 401
    assert client.post(route, json=body).status_code == 401
    normal = approved_user(client, "backup-normal", "Normal-test-password-2026!")
    headers = {"Authorization": "Bearer " + normal["token"]}
    assert client.get(route, headers=headers).status_code == 403
    assert client.post(route, headers=headers, json=body).status_code == 403

    admin = client.post("/api/auth/login", json={
        "username": "admin", "password": "Test-only-admin-2026!",
    }).json()["data"]
    headers = {"Authorization": "Bearer " + admin["token"]}
    assert client.get(route, headers=headers).json() == {"directories": [root], "job": None}
    assert client.post(route, headers=headers, json={**body, "folder": ".."}).status_code == 400
    monkeypatch.setattr(backup_api, "_job", {"status": "running"})
    assert client.post(route, headers=headers, json=body).status_code == 409
    monkeypatch.setattr(backup_api, "_job", None)
    started = client.post(route, headers=headers, json=body)
    assert started.status_code == 202
    assert started.json()["status"] == "running"
    job = client.get(route, headers=headers).json()["job"]
    assert job["status"] == "success"
    assert job["filename"].endswith(".zip")
    with sqlite3.connect(tmp_path / "auth_test.db") as connection:
        assert connection.execute(
            "SELECT status FROM operation_logs WHERE action='data_backup'"
        ).fetchone() == ("success",)


def test_admin_downloads_complete_project_archive(auth_db, approved_user, tmp_path, monkeypatch):
    from io import BytesIO
    from main import app

    client = TestClient(app)
    route = "/api/data-backup"
    database = tmp_path / "auth_test.db"
    project = tmp_path / "app"
    market = tmp_path / "market"
    product = tmp_path / "product"
    monkeypatch.setattr(data_backup, "DB_PATH", str(database))
    monkeypatch.setattr(backup_api, "_job", None)
    monkeypatch.setattr(project_backup_files, "PROJECT_ROOT", project)
    monkeypatch.delenv("BUSINESS_ANALYSIS_BACKUP_DIRS", raising=False)
    monkeypatch.setenv("MARKET_ANALYSIS_DATA_DIR", str(market))
    monkeypatch.setenv("PRODUCT_CENTER_DATA_DIR", str(product))
    monkeypatch.setenv("AI_READONLY_TOKEN", "test-ai-readonly")

    digest = "a" * 64
    documents = {
        "source/excel/JD/经代.xlsx": project / "excel" / "JD" / "经代.xlsx",
        "source/data/reference/网点.csv": project / "data" / "reference" / "网点.csv",
        "market_analysis/reports/old-report.json": market / "reports" / "old-report.json",
        "product_center_data/files/" + digest + ".pdf": product / "files" / (digest + ".pdf"),
        "product_center_data/packages/" + digest + ".zip": product / "packages" / (digest + ".zip"),
    }
    for name, path in documents.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name, encoding="utf-8")
    (project / ".env").write_text("excluded by design", encoding="utf-8")
    (project / "excel" / "~$临时.xlsx").touch()
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE internal_records (value TEXT)")
        connection.execute("INSERT INTO internal_records VALUES ('included despite API allowlist')")
        connection.execute(
            "INSERT INTO product_center_batches "
            "(id, manifest_hash, source_date, converter_version, report_json, gaps_json, diff_json) "
            "VALUES (?, ?, '2026-12-10', 'test', '{}', '{}', '{}')", ("demo", digest),
        )
        connection.execute(
            "INSERT INTO product_center_sources VALUES ('demo', 'source', ?, ?, '{}')",
            (digest, f"files/{digest}.pdf"),
        )

    normal = approved_user(client, "full-backup-normal", "Normal-test-password-2026!")
    normal_headers = {"Authorization": "Bearer " + normal["token"]}
    admin = client.post("/api/auth/login", json={
        "username": "admin", "password": "Test-only-admin-2026!",
    }).json()["data"]
    headers = {"Authorization": "Bearer " + admin["token"]}

    body = {"scope": "project", "folder": "项目归档"}
    assert client.post(route, headers=normal_headers, json=body).status_code == 403
    assert client.post(route, headers=headers, json=body).status_code == 202
    job = client.get(route, headers=headers).json()["job"]
    assert job["status"] == "success"
    assert job["scope"] == "project"
    url = job["downloadUrl"]
    assert client.get(url).status_code == 401
    assert client.get(url, headers=normal_headers).status_code == 403
    assert client.get(url, headers={"Authorization": "Bearer test-ai-readonly"}).status_code == 401
    assert client.get(f"{route}/download/auth_test.db", headers=headers).status_code == 404

    monkeypatch.setattr(backup_api, "_job", None)
    partial = client.get(url, headers={**headers, "Range": "bytes=0-3"})
    assert partial.status_code == 206
    assert partial.content == b"PK\x03\x04"
    response = client.get(url, headers=headers)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["x-accel-buffering"] == "no"
    with ZipFile(BytesIO(response.content)) as archive:
        assert set(archive.namelist()) == {"business_data.db", "manifest.json", *documents}
        assert archive.testzip() is None
        manifest = json.loads(archive.read("manifest.json"))
        assert set(manifest["businessFiles"]) == set(documents)
        assert manifest["sha256"] == hashlib.sha256(archive.read("business_data.db")).hexdigest()
        for name in documents:
            assert archive.read(name).decode() == name
        restored = archive.extract("business_data.db", tmp_path / "restored")
    with sqlite3.connect(restored) as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert connection.execute("SELECT value FROM internal_records").fetchone() == (
            "included despite API allowlist",
        )
    with sqlite3.connect(database) as connection:
        assert connection.execute(
            "SELECT username FROM operation_logs WHERE action='data_backup_download'"
        ).fetchall() == [("admin",), ("admin",)]


def test_missing_product_original_aborts_full_archive(auth_db, tmp_path, monkeypatch):
    database = tmp_path / "auth_test.db"
    monkeypatch.setattr(data_backup, "DB_PATH", str(database))
    monkeypatch.setattr(project_backup_files, "PROJECT_ROOT", tmp_path / "unused")
    monkeypatch.setenv("PRODUCT_CENTER_DATA_DIR", str(tmp_path / "missing"))
    monkeypatch.delenv("BUSINESS_ANALYSIS_BACKUP_DIRS", raising=False)
    with sqlite3.connect(database) as connection:
        connection.execute(
            "INSERT INTO product_center_batches "
            "(id, manifest_hash, source_date, converter_version, report_json, gaps_json, diff_json) "
            "VALUES ('demo', ?, '2026-12-10', 'test', '{}', '{}', '{}')", ("a" * 64,),
        )
    target = data_backup.resolve_destination(str(data_backup.backup_roots()[0]), "project")
    with pytest.raises(ValueError, match="原件缺失"):
        data_backup.create_archive(target, include_project_files=True)
    assert list(target.iterdir()) == []

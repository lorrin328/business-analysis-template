"""Create and locate verified archives of the live business database and files."""
from __future__ import annotations

import json
import os
import re
import shutil
import stat
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from backup_database import backup_database
from config.version import get_app_version
from db.connection import DB_PATH
from services.project_backup_files import project_files

_BEIJING = timezone(timedelta(hours=8))
_FOLDER = re.compile(r"[\w-]{1,64}")
_ARCHIVE = re.compile(r"business-data-\d{8}-\d{6}-[0-9a-f]{12}\.zip", re.ASCII)
_SPACE_MARGIN = 64 * 1024 * 1024


def backup_roots() -> list[Path]:
    default = Path(DB_PATH).resolve().parent / "data-backups"
    configured = os.getenv("BUSINESS_ANALYSIS_BACKUP_DIRS", "").split(os.pathsep)
    roots = [Path(path.strip()) for path in configured if path.strip()]
    return list(dict.fromkeys([default, *(path for path in roots if path.is_absolute())]))


def _private_directory(path: Path, *, create: bool = False) -> Path:
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    if path.resolve() != path or not path.is_dir() or not os.access(path, os.W_OK | os.X_OK):
        raise ValueError("备份目录不可用，请检查目录是否存在及服务写入权限。")
    if os.name == "posix" and path.stat().st_mode & 0o022:
        raise ValueError("备份目录须禁止其他系统账号写入。")
    return path


def resolve_destination(root: str, folder: str) -> Path:
    roots = backup_roots()
    selected = Path(root)
    if selected not in roots:
        raise ValueError("请选择已配置的服务器备份目录。")
    if folder and not _FOLDER.fullmatch(folder):
        raise ValueError("子目录名称最多 64 字，仅可使用文字、数字、下划线或短横线。")
    primary = _private_directory(selected, create=selected == roots[0])
    return _private_directory(primary / folder, create=True) if folder else primary


def locate_archive(filename: str) -> Path | None:
    if not _ARCHIVE.fullmatch(filename):
        return None
    for root in backup_roots():
        try:
            _private_directory(root)
        except (ValueError, OSError):
            continue
        directories = [root, *(path for path in root.iterdir()
                               if _FOLDER.fullmatch(path.name) and path.is_dir())]
        for directory in directories:
            try:
                _private_directory(directory)
                archive = directory / filename
                if stat.S_ISREG(archive.lstat().st_mode) and archive.resolve() == archive:
                    return archive
            except (ValueError, OSError):
                continue
    return None


def _write_project_file(archive: ZipFile, entry: str, path: Path) -> None:
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or path.resolve() != path:
        raise ValueError("业务源文件位置已变化，请重新生成归档。")
    archive.write(path, entry)
    after = path.lstat()
    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
        after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns
    ):
        raise ValueError("业务源文件在归档期间发生变化，请重试。")


def create_archive(destination: Path, *, include_project_files: bool = False) -> dict:
    source = Path(DB_PATH).resolve()
    workspace = _private_directory(backup_roots()[0], create=True)
    destination = _private_directory(destination)
    source_size = source.stat().st_size
    # Keep the raw snapshot on the data filesystem. Only the ZIP is written
    # to the selected destination, which can be a separately mounted disk.
    reserve = source_size + _SPACE_MARGIN
    same_filesystem = workspace.stat().st_dev == destination.stat().st_dev
    if shutil.disk_usage(workspace).free < reserve * (2 if same_filesystem else 1):
        raise ValueError("数据库所在磁盘可用空间不足。")
    if not same_filesystem and shutil.disk_usage(destination).free < reserve:
        raise ValueError("目标磁盘可用空间不足。")

    started = datetime.now(_BEIJING)
    filename = f"business-data-{started:%Y%m%d-%H%M%S}-{uuid4().hex[:12]}.zip"
    target = destination / filename
    with TemporaryDirectory(prefix=".snapshot-", dir=workspace) as snapshot_dir:
        snapshot = Path(snapshot_dir) / "business_data.db"
        manifest = backup_database(source, snapshot)
        manifest.pop("source")
        manifest.pop("destination")
        manifest.update(
            formatVersion=1,
            appVersion=get_app_version(),
            snapshotStartedAt=started.isoformat(timespec="seconds"),
            database=snapshot.name,
        )
        files = list(project_files(snapshot, source.parent)) if include_project_files else []
        scope = "project" if include_project_files else "database"
        if include_project_files:
            expanded_size = manifest["sizeBytes"] + sum(path.stat().st_size for _, path in files)
            if shutil.disk_usage(destination).free < expanded_size + _SPACE_MARGIN:
                raise ValueError("目标磁盘可用空间不足，无法生成项目数据归档。")
            manifest.update(scope=scope, businessFiles=[entry for entry, _ in files])
        with TemporaryDirectory(prefix=".archive-", dir=destination) as archive_dir:
            archive = Path(archive_dir) / filename
            with ZipFile(archive, "x", compression=ZIP_DEFLATED, compresslevel=3) as output:
                archive.chmod(0o600)
                output.write(snapshot, snapshot.name)
                for entry, path in files:
                    _write_project_file(output, entry, path)
                output.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            with ZipFile(archive) as saved:
                if saved.testzip() is not None:
                    raise RuntimeError("Backup ZIP verification failed")
            with archive.open("rb+") as saved:
                os.fsync(saved.fileno())
            size = archive.stat().st_size
            os.replace(archive, target)
    return {
        "filename": filename,
        "path": str(target),
        "sizeBytes": size,
        "databaseSha256": manifest["sha256"],
        "scope": scope,
        "finishedAt": datetime.now(_BEIJING).isoformat(timespec="seconds"),
    }

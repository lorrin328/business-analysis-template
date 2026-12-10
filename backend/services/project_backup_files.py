"""Identify the persistent business files that belong with a SQLite snapshot."""
from __future__ import annotations

import os
import re
import sqlite3
import stat
from contextlib import closing
from pathlib import Path

from market_analysis.config import data_dir as market_data_dir
from product_center.service import MEDIA

PROJECT_ROOT = Path(__file__).resolve().parents[2]
_SPREADSHEETS = {".xlsx", ".xls", ".xlsm"}
_PRODUCT_ENTRY = re.compile(r"(?:files|packages)/[0-9a-f]{64}\.[a-z]+")


def _matches(path: Path, mode) -> bool:
    try:
        return mode(path.lstat().st_mode) and path.resolve() == path
    except FileNotFoundError:
        return False


def _files(directory: Path, suffixes: set[str], *, recursive: bool = False):
    if not _matches(directory, stat.S_ISDIR):
        return
    for path in sorted(directory.iterdir()):
        if path.name.startswith((".", "~$")):
            continue
        if path.suffix.lower() in suffixes and _matches(path, stat.S_ISREG):
            yield path
        elif recursive:
            yield from _files(path, suffixes, recursive=True)


def _product_files(snapshot: Path, database_directory: Path):
    root = Path(os.getenv("PRODUCT_CENTER_DATA_DIR") or database_directory / "product_center_data").absolute()
    with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True)) as connection:
        tables = {name for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        entries = set()
        if "product_center_sources" in tables:
            entries.update(entry for (entry,) in connection.execute("SELECT DISTINCT entry FROM product_center_sources"))
        if "product_center_batches" in tables:
            entries.update(f"packages/{digest}.zip" for (digest,) in connection.execute(
                "SELECT DISTINCT manifest_hash FROM product_center_batches"
            ))
    for entry in sorted(entries):
        if not _PRODUCT_ENTRY.fullmatch(entry):
            raise ValueError("产品中心原件索引无效。")
        path = root / entry
        allowed = {".zip"} if path.parent.name == "packages" else MEDIA
        if path.suffix not in allowed or not _matches(path, stat.S_ISREG):
            raise ValueError("产品中心原件缺失或位置无效，无法生成完整归档。")
        yield f"product_center_data/{entry}", path


def project_files(snapshot: Path, database_directory: Path):
    for path in _files(PROJECT_ROOT, _SPREADSHEETS):
        yield f"source/{path.name}", path
    for path in _files(PROJECT_ROOT / "excel", _SPREADSHEETS | {".csv"}, recursive=True):
        yield f"source/{path.relative_to(PROJECT_ROOT).as_posix()}", path
    for path in _files(PROJECT_ROOT / "data" / "reference", _SPREADSHEETS | {".csv"}):
        yield f"source/{path.relative_to(PROJECT_ROOT).as_posix()}", path
    targets = PROJECT_ROOT / "targets_import.json"
    if _matches(targets, stat.S_ISREG):
        yield f"source/{targets.name}", targets
    yield from _product_files(snapshot, database_directory)

    # The retired service used this system directory. Local and container
    # installations can have legacy reports or set MARKET_ANALYSIS_DATA_DIR.
    market_root = market_data_dir()
    installed = Path("/var/lib/business-analysis-market")
    if os.name == "posix" and not os.getenv("MARKET_ANALYSIS_DATA_DIR") and installed.exists():
        market_root = installed
    latest = market_root / "latest.json"
    if _matches(latest, stat.S_ISREG):
        yield "market_analysis/latest.json", latest
    for path in _files(market_root / "reports", {".json"}):
        yield f"market_analysis/reports/{path.name}", path

"""Administrator endpoints for on-demand backups."""
from __future__ import annotations

import logging
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import require_admin
from services.audit_log import log_operation
from services.data_backup import backup_roots, create_archive, resolve_destination

router = APIRouter(prefix="/api/data-backup", tags=["data-backup"])
logger = logging.getLogger(__name__)
_job_lock = Lock()
_job: dict | None = None


class BackupRequest(BaseModel):
    root: str = Field(min_length=1, max_length=1024)
    folder: str = Field(default="", max_length=64)


@router.get("")
def backup_status(_user=Depends(require_admin)):
    with _job_lock:
        return {"directories": [str(root) for root in backup_roots()], "job": _job}


def _run_backup(destination: Path, user: dict) -> None:
    global _job
    try:
        result = {"status": "success", **create_archive(destination)}
    except ValueError as exc:
        result = {"status": "failed", "message": str(exc)}
    except Exception:
        logger.exception("Data backup failed")
        result = {"status": "failed", "message": "备份失败，请检查磁盘和服务日志后重试。"}

    try:
        log_operation(
            "data_backup", user=user, status=result["status"],
            detail={"filename": result["filename"], "sizeBytes": result["sizeBytes"]}
            if result["status"] == "success" else {"message": result["message"]},
        )
    except Exception:
        logger.exception("Could not record data backup audit entry")
    finally:
        with _job_lock:
            _job = result


@router.post("", status_code=202)
def start_backup(request: BackupRequest, tasks: BackgroundTasks, user=Depends(require_admin)):
    global _job
    with _job_lock:
        if _job and _job["status"] == "running":
            raise HTTPException(409, "已有备份正在执行。")
        try:
            destination = resolve_destination(request.root, request.folder.strip())
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(400, "无法创建备份目录，请检查磁盘和服务写入权限。") from exc

        _job = {"status": "running", "path": str(destination)}
        tasks.add_task(_run_backup, destination, user)
        return _job

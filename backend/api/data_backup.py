"""Administrator endpoints for on-demand backups."""
from __future__ import annotations

import logging
from pathlib import Path
from threading import Lock
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from auth import require_admin
from services.audit_log import log_operation
from services.data_backup import backup_roots, create_archive, locate_archive, resolve_destination

router = APIRouter(prefix="/api/data-backup", tags=["data-backup"])
logger = logging.getLogger(__name__)
_job_lock = Lock()
_job: dict | None = None


class BackupRequest(BaseModel):
    root: str | None = Field(default=None, min_length=1, max_length=1024)
    folder: str = Field(default="", max_length=64)
    scope: Literal["database", "project"] = "database"


@router.get("")
def backup_status(_user=Depends(require_admin)):
    with _job_lock:
        return {"directories": [str(root) for root in backup_roots()], "job": _job}


@router.get(
    "/download/{filename}",
    response_class=FileResponse,
    responses={200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}}},
)
def download_backup(filename: str, user=Depends(require_admin)):
    archive = locate_archive(filename)
    if archive is None:
        raise HTTPException(404, "备份文件不存在。")
    log_operation("data_backup_download", user=user, detail={"filename": filename})
    return FileResponse(
        archive, media_type="application/zip", filename=filename,
        headers={"X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff"},
    )


def _run_backup(destination: Path, scope: str, user: dict) -> None:
    global _job
    try:
        result = {
            "status": "success",
            **create_archive(destination, include_project_files=scope == "project"),
        }
        result["downloadUrl"] = f"/api/data-backup/download/{result['filename']}"
    except ValueError as exc:
        result = {"status": "failed", "message": str(exc)}
    except Exception:
        logger.exception("Data backup failed")
        result = {"status": "failed", "message": "备份失败，请检查磁盘和服务日志后重试。"}

    try:
        log_operation(
            "data_backup", user=user, status=result["status"],
            detail={"filename": result["filename"], "sizeBytes": result["sizeBytes"], "scope": scope}
            if result["status"] == "success" else {"message": result["message"], "scope": scope},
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
            root = request.root or str(backup_roots()[0])
            destination = resolve_destination(root, request.folder.strip())
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(400, "无法创建备份目录，请检查磁盘和服务写入权限。") from exc

        _job = {"status": "running", "path": str(destination), "scope": request.scope}
        tasks.add_task(_run_backup, destination, request.scope, user)
        return _job

from __future__ import annotations

import asyncio
import json
import shutil
import uuid
from typing import AsyncIterator, Literal
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field

from app.config import SCREENSHOTS_DIR, TMP_DIR
from app.db.database import (
    create_task,
    delete_task,
    get_all_settings,
    get_task,
    list_tasks,
)
from app.services.exporter import export_markdown_text, export_zip_bundle
from app.services.pipeline import (
    enqueue_task,
    get_live_draft,
    subscribe_task_stream,
    unsubscribe_task_stream,
)
from app.services.prompt_templates import get_style_catalog

router = APIRouter(prefix="/api", tags=["tasks"])


class CreateTaskRequest(BaseModel):
    raw_input: str = Field(..., min_length=1, max_length=2000)
    style: str = "detailed"
    custom_prompt: str = ""
    video_quality: Literal["480p", "720p", "1080p"] | None = None
    enable_screenshots: bool = False
    enable_timestamps: bool = False


@router.get("/styles")
async def list_styles() -> dict[str, object]:
    return {"styles": get_style_catalog()}


@router.get("/tasks")
async def get_tasks_list(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, object]:
    return {"tasks": list_tasks(limit=limit)}


@router.post("/tasks")
async def submit_task(req: CreateTaskRequest) -> dict[str, object]:
    settings = get_all_settings()
    task_id = uuid.uuid4().hex[:12]
    quality = req.video_quality or str(settings.get("default_video_quality") or "480p")

    task = create_task(
        {
            "id": task_id,
            "raw_input": req.raw_input.strip(),
            "style": req.style,
            "custom_prompt": req.custom_prompt.strip(),
            "video_quality": quality,
            "enable_screenshots": req.enable_screenshots,
            "enable_timestamps": req.enable_timestamps,
            "status": "pending",
            "progress": 5,
            "stage_message": "任务已创建，正在排队处理...",
        }
    )
    enqueue_task(task_id)
    return {"task": task}


@router.get("/tasks/{task_id}")
async def get_task_detail(task_id: str) -> dict[str, object]:
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    if task.get("status") not in ("completed", "failed"):
        live = get_live_draft(task_id)
        if live:
            task["markdown"] = live
    return {"task": task}


@router.get("/tasks/{task_id}/stream")
async def stream_task_progress(task_id: str) -> StreamingResponse:
    """SSE stream pushing real-time stage progress and streaming summary markdown tokens."""
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")

    async def event_generator() -> AsyncIterator[str]:
        queue = subscribe_task_stream(task_id)
        try:
            current = get_task(task_id)
            if not current:
                return
            if current.get("status") not in ("completed", "failed"):
                live = get_live_draft(task_id)
                if live:
                    current["markdown"] = live
            snap = json.dumps({"type": "snapshot", "task": current}, ensure_ascii=False)
            yield f"data: {snap}\n\n"

            if current.get("status") in ("completed", "failed"):
                return

            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    latest = get_task(task_id)
                    if not latest or latest.get("status") in ("completed", "failed"):
                        if latest:
                            done_msg = json.dumps({"type": "done", "task": latest}, ensure_ascii=False)
                            yield f"data: {done_msg}\n\n"
                        break
                    yield ": keep-alive\n\n"
                    continue

                payload = json.dumps(event, ensure_ascii=False)
                yield f"data: {payload}\n\n"
                if event.get("type") == "done":
                    break
        finally:
            unsubscribe_task_stream(task_id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.delete("/tasks/{task_id}")
async def remove_task(task_id: str) -> dict[str, object]:
    deleted = delete_task(task_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    shutil.rmtree(SCREENSHOTS_DIR / task_id, ignore_errors=True)
    shutil.rmtree(TMP_DIR / task_id, ignore_errors=True)
    return {"ok": True}


def _content_disposition(filename: str) -> str:
    ascii_fallback = "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\' else "_" for ch in filename)
    if not ascii_fallback.strip("_."):
        ascii_fallback = "video-summary" + (".zip" if filename.endswith(".zip") else ".md")
    encoded = quote(filename, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}'


@router.get("/tasks/{task_id}/export")
async def export_task(
    task_id: str,
    format: Literal["md", "md_embed", "zip"] = Query(default="md"),
) -> Response:
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    if not task.get("markdown"):
        raise HTTPException(status_code=400, detail="当前任务尚未生成可导出的笔记内容")

    if format == "zip":
        filename, payload = await asyncio.to_thread(export_zip_bundle, task)
        return Response(
            content=payload,
            media_type="application/zip",
            headers={"Content-Disposition": _content_disposition(filename)},
        )

    embed = format == "md_embed"
    filename, md_text = await asyncio.to_thread(export_markdown_text, task, embed)
    return Response(
        content=md_text.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": _content_disposition(filename)},
    )

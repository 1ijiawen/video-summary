from __future__ import annotations

import json
from typing import AsyncIterator

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.db.database import (
    add_chat_message,
    clear_chat_messages,
    get_all_settings,
    get_task,
    list_chat_messages,
)
from app.services.llm_service import stream_video_chat
from app.utils.security import redact_sensitive

router = APIRouter(prefix="/api", tags=["chat"])


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)


@router.get("/tasks/{task_id}/chat")
async def get_chat_history(task_id: str) -> dict[str, object]:
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    return {"messages": list_chat_messages(task_id)}


@router.delete("/tasks/{task_id}/chat")
async def reset_chat_history(task_id: str) -> dict[str, object]:
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    clear_chat_messages(task_id)
    return {"ok": True}


@router.post("/tasks/{task_id}/chat")
async def post_chat_message(task_id: str, req: ChatRequest) -> StreamingResponse:
    task = get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="未找到对应任务")
    if task.get("status") != "completed":
        raise HTTPException(status_code=400, detail="请等待视频总结完成后再进行 AI 追问")

    question = req.message.strip()
    history = list_chat_messages(task_id)
    add_chat_message(task_id, "user", question)
    settings = get_all_settings()

    async def event_stream() -> AsyncIterator[str]:
        collected: list[str] = []
        try:
            async for piece in stream_video_chat(task, history, question, settings):
                collected.append(piece)
                payload = json.dumps({"type": "delta", "content": piece}, ensure_ascii=False)
                yield f"data: {payload}\n\n"

            full_reply = "".join(collected).strip() or "（模型未返回有效文本内容）"
            saved_msg = add_chat_message(task_id, "assistant", full_reply)
            done_payload = json.dumps({"type": "done", "message": saved_msg}, ensure_ascii=False)
            yield f"data: {done_payload}\n\n"
        except Exception as exc:
            safe_err = redact_sensitive(str(exc), [str(settings.get("llm_api_key") or "")])
            err_payload = json.dumps({"type": "error", "message": safe_err}, ensure_ascii=False)
            yield f"data: {err_payload}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )

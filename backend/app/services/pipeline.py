from __future__ import annotations

import asyncio
import logging
import re
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.config import SCREENSHOTS_DIR, TMP_DIR
from app.db.database import get_all_settings, get_task, update_task, utc_now_iso
from app.services.downloader import fetch_video_and_media
from app.services.ffmpeg_helper import extract_keyframe
from app.services.llm_service import generate_video_summary
from app.services.prompt_templates import SUMMARY_STYLES, detect_best_style, format_seconds_mmss
from app.services.transcriber import transcribe_audio
from app.services.url_parser import ParsedVideoURL, VideoParseError, build_timestamp_url, parse_video_input
from app.utils.security import redact_sensitive

logger = logging.getLogger(__name__)

# Matches Screenshot-[MM:SS], *Screenshot-[MM:SS]*, **Screenshot-[HH:MM:SS]**, `- *Screenshot-[...]*`, etc.
SCREENSHOT_PLACEHOLDER_RE = re.compile(
    r"[ \t]*(?:[-*]\s+)?(?:\*{1,2}|`)?\s*Screenshot\s*[-–—:]?\s*[\[【]\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\]】]\s*(?:\*{1,2}|`)?[ \t]*",
    re.IGNORECASE,
)

# Matches standalone inline timestamps [MM:SS] or [HH:MM:SS] not already part of a Markdown link
INLINE_TIMESTAMP_RE = re.compile(
    r"(?<!\!)(?<!\]\()\[(\d{1,2}:\d{2}(?::\d{2})?)\](?!\()"
)

# Track running tasks to prevent duplicate concurrent runs for same ID
_RUNNING_TASKS: dict[str, asyncio.Task[None]] = {}


@dataclass
class TaskStreamState:
    draft_markdown: str = ""
    subscribers: set[asyncio.Queue[dict[str, Any]]] = field(default_factory=set)
    last_db_flush: float = 0.0


_TASK_STREAMS: dict[str, TaskStreamState] = {}


def _get_or_create_stream(task_id: str) -> TaskStreamState:
    state = _TASK_STREAMS.get(task_id)
    if state is None:
        state = TaskStreamState()
        _TASK_STREAMS[task_id] = state
    return state


def get_live_draft(task_id: str) -> str | None:
    state = _TASK_STREAMS.get(task_id)
    if state and state.draft_markdown:
        return state.draft_markdown
    return None


def subscribe_task_stream(task_id: str) -> asyncio.Queue[dict[str, Any]]:
    state = _get_or_create_stream(task_id)
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    state.subscribers.add(queue)
    return queue


def unsubscribe_task_stream(task_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
    state = _TASK_STREAMS.get(task_id)
    if not state:
        return
    state.subscribers.discard(queue)
    if not state.subscribers and task_id not in _RUNNING_TASKS:
        _TASK_STREAMS.pop(task_id, None)


def _publish_event(task_id: str, event: dict[str, Any]) -> None:
    state = _TASK_STREAMS.get(task_id)
    if not state:
        return
    for q in list(state.subscribers):
        try:
            q.put_nowait(event)
        except Exception:
            pass


def _update_and_publish(task_id: str, updates: dict[str, Any], event_type: str = "status") -> dict[str, Any] | None:
    updated = update_task(task_id, updates)
    if updated is not None:
        _publish_event(task_id, {"type": event_type, "task": updated})
    return updated


def _make_stream_callbacks(task_id: str, model_name: str, timing_state: dict[str, Any]) -> tuple[Any, Any, Any]:
    state = _get_or_create_stream(task_id)
    state.draft_markdown = ""
    state.last_db_flush = time.perf_counter()
    started_streaming = False

    def on_delta(piece: str) -> None:
        nonlocal started_streaming
        if not piece:
            return
        state.draft_markdown += piece
        if not started_streaming:
            started_streaming = True
            _update_and_publish(
                task_id,
                {
                    "progress": 80,
                    "stage_message": f"正在流式生成笔记（{model_name}）...",
                    "timing": timing_state,
                },
            )
        _publish_event(task_id, {"type": "markdown_delta", "content": piece})
        now = time.perf_counter()
        if now - state.last_db_flush >= 1.5:
            state.last_db_flush = now
            update_task(task_id, {"markdown": state.draft_markdown})

    def on_thinking() -> None:
        _update_and_publish(
            task_id,
            {
                "stage_message": f"模型（{model_name}）正在深度思考中，完成后将逐字流式输出...",
                "timing": timing_state,
            },
        )

    def on_chunk_progress(idx: int, total: int) -> None:
        _update_and_publish(
            task_id,
            {
                "stage_message": f"长视频较长，正在分段提炼（第 {idx}/{total} 段）...",
                "timing": timing_state,
            },
        )

    return on_delta, on_thinking, on_chunk_progress


def parse_timestamp_to_seconds(ts_str: str) -> int | None:
    """Parse MM:SS or HH:MM:SS timestamp into integer seconds."""
    cleaned = (ts_str or "").strip()
    parts = cleaned.split(":")
    try:
        if len(parts) == 2:
            minutes = int(parts[0])
            seconds = int(parts[1])
            if minutes < 0 or seconds < 0 or seconds >= 60:
                return None
            return minutes * 60 + seconds
        if len(parts) == 3:
            hours = int(parts[0])
            minutes = int(parts[1])
            seconds = int(parts[2])
            if hours < 0 or minutes < 0 or minutes >= 60 or seconds < 0 or seconds >= 60:
                return None
            return hours * 3600 + minutes * 60 + seconds
    except ValueError:
        return None
    return None


def validate_timestamp_in_duration(seconds: int | None, duration: float) -> int | None:
    """
    Validate timestamp is within [0, max(0, int(duration) - 1)].
    Small end-of-video overshoots (<= 5s) are clamped to duration - 1;
    wildly out-of-range timestamps return None.
    """
    if seconds is None or seconds < 0:
        return None
    if duration <= 0:
        return seconds
    max_valid = max(0, int(duration) - 1)
    if seconds <= max_valid:
        return seconds
    if seconds <= int(duration) + 5:
        return max_valid
    return None


def process_screenshots_and_timestamps(
    markdown: str,
    task_id: str,
    platform: str,
    canonical_url: str,
    page_num: int,
    duration: float,
    video_path: Path | None,
    enable_screenshots: bool,
    enable_timestamps: bool,
    max_screenshots: int = 6,
    screenshots_root: Path | None = None,
    existing_screenshots: list[dict[str, Any]] | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """
    1. Resolve *Screenshot-[MM:SS] / *Screenshot-[HH:MM:SS] placeholders:
       - Validate timestamp in [0, duration - 1].
       - When video_path is available, extract JPEG keyframe via FFmpeg.
       - When video_path is absent (e.g. style regeneration), reuse matching existing saved screenshots on disk.
       - On failure or disabled screenshots, cleanly remove/replace placeholder so Markdown never breaks.
    2. Convert valid [MM:SS] / [HH:MM:SS] timestamps to clickable source jump links
       (preserving Bilibili ?p=N&t=xxx).
    """
    root = screenshots_root or SCREENSHOTS_DIR
    task_shot_dir = root / task_id
    extracted_records: list[dict[str, Any]] = []
    seen_seconds: list[int] = []

    reusable_shots: list[dict[str, Any]] = []
    if existing_screenshots:
        for item in existing_screenshots:
            fname = str(item.get("filename") or "")
            ts_val = item.get("timestamp")
            if fname and ts_val is not None and (task_shot_dir / fname).exists():
                reusable_shots.append(
                    {
                        "timestamp": int(ts_val),
                        "label": str(item.get("label") or format_seconds_mmss(int(ts_val))),
                        "filename": fname,
                        "url": str(item.get("url") or f"/static/screenshots/{task_id}/{fname}"),
                    }
                )
    used_reusable_files: set[str] = set()

    def _replace_screenshot(match: re.Match[str]) -> str:
        raw_ts = match.group(1)
        parsed_sec = parse_timestamp_to_seconds(raw_ts)
        valid_sec = validate_timestamp_in_duration(parsed_sec, duration)

        if not enable_screenshots or valid_sec is None:
            return ""
        if len(extracted_records) >= max_screenshots:
            return ""

        # Mode A: Video file exists -> extract fresh keyframe via FFmpeg
        if video_path is not None and video_path.exists():
            if any(abs(valid_sec - s) <= 2 for s in seen_seconds):
                return ""
            filename = f"frame_{valid_sec}.jpg"
            output_path = task_shot_dir / filename
            ok = extract_keyframe(video_path, valid_sec, output_path, max_width=1280)
            if not ok:
                return ""
            label = format_seconds_mmss(valid_sec)
            url_path = f"/static/screenshots/{task_id}/{filename}"
            seen_seconds.append(valid_sec)
            extracted_records.append(
                {
                    "timestamp": valid_sec,
                    "label": label,
                    "filename": filename,
                    "url": url_path,
                }
            )
            return f"\n\n![关键帧 {label}]({url_path})\n\n"

        # Mode B: Regenerating without raw video -> reuse closest saved screenshot within 15s
        if reusable_shots:
            candidates = [
                s
                for s in reusable_shots
                if s["filename"] not in used_reusable_files and abs(s["timestamp"] - valid_sec) <= 15
            ]
            if candidates:
                best = min(candidates, key=lambda s: abs(s["timestamp"] - valid_sec))
                used_reusable_files.add(best["filename"])
                seen_seconds.append(best["timestamp"])
                extracted_records.append(best)
                return f"\n\n![关键帧 {best['label']}]({best['url']})\n\n"

        return ""

    processed = SCREENSHOT_PLACEHOLDER_RE.sub(_replace_screenshot, markdown)

    if enable_timestamps:
        def _replace_inline_ts(match: re.Match[str]) -> str:
            raw_ts = match.group(1)
            parsed_sec = parse_timestamp_to_seconds(raw_ts)
            valid_sec = validate_timestamp_in_duration(parsed_sec, duration)
            if valid_sec is None:
                return match.group(0)
            label = format_seconds_mmss(valid_sec)
            jump_url = build_timestamp_url(platform, canonical_url, page_num, valid_sec)
            return f"[{label}]({jump_url})"

        processed = INLINE_TIMESTAMP_RE.sub(_replace_inline_ts, processed)

    # Collapse excessive blank lines caused by stripped placeholders
    processed = re.sub(r"\n{3,}", "\n\n", processed).strip()
    return processed, extracted_records


def _cleanup_dir_safe(path: Path) -> None:
    try:
        if path.exists():
            shutil.rmtree(path, ignore_errors=True)
    except Exception as exc:
        logger.warning("Failed to cleanup temp dir %s: %s", path, exc)


async def run_summary_pipeline(task_id: str) -> None:
    task = get_task(task_id)
    if not task:
        return

    settings = get_all_settings()
    work_dir = TMP_DIR / task_id
    proxy_url = str(settings.get("proxy_url") or "")
    secrets = [
        str(settings.get("llm_api_key") or ""),
        str(settings.get("asr_api_key") or ""),
        str(settings.get("bilibili_cookie") or ""),
        str(settings.get("douyin_cookie") or ""),
        proxy_url,
    ]

    pipeline_t0 = time.perf_counter()
    timing_state: dict[str, Any] = {
        "started_at": utc_now_iso(),
        "stages": [],
    }

    def _record_stage(key: str, label: str, start_perf: float) -> None:
        elapsed = round(max(0.0, time.perf_counter() - start_perf), 2)
        timing_state["stages"].append({"key": key, "label": label, "duration_sec": elapsed})

    try:
        _get_or_create_stream(task_id).draft_markdown = ""
        # 1. Parse URL (including Douyin 302 redirect & classification)
        stage_t0 = time.perf_counter()
        _update_and_publish(
            task_id,
            {
                "status": "parsing",
                "progress": 10,
                "stage_message": "正在解析视频链接与平台信息...",
                "timing": timing_state,
            },
        )
        parsed: ParsedVideoURL = await parse_video_input(task["raw_input"], proxy_url=proxy_url)
        _record_stage("parsing", "解析链接", stage_t0)

        stage_t0 = time.perf_counter()
        _update_and_publish(
            task_id,
            {
                "url": parsed.canonical_url,
                "platform": parsed.platform,
                "video_id": parsed.video_id,
                "page_num": parsed.page_num,
                "status": "downloading",
                "progress": 25,
                "stage_message": "正在获取视频信息、字幕或媒体流...",
                "timing": timing_state,
            },
        )

        # 2. Fetch metadata, subtitles, and media
        platform_cookie = (
            str(settings.get("bilibili_cookie") or "")
            if parsed.platform == "bilibili"
            else str(settings.get("douyin_cookie") or "")
        )
        media = await fetch_video_and_media(
            parsed=parsed,
            work_dir=work_dir,
            need_video=bool(task.get("enable_screenshots", True)),
            video_quality=str(task.get("video_quality") or settings.get("default_video_quality") or "480p"),
            cookie=platform_cookie,
            proxy_url=proxy_url,
        )
        _record_stage(
            "downloading",
            "获取字幕与媒体" if media.subtitle_segments else "下载媒体与提取音频",
            stage_t0,
        )

        _update_and_publish(
            task_id,
            {
                "title": media.title,
                "author": media.author,
                "cover_url": media.cover_url,
                "duration": media.duration,
                "progress": 45,
                "timing": timing_state,
            },
        )

        # 3. Transcript (subtitle-first or cloud ASR)
        if media.subtitle_segments:
            transcript_source = "subtitle"
            segments = media.subtitle_segments
            _update_and_publish(
                task_id,
                {
                    "status": "transcribing",
                    "progress": 60,
                    "stage_message": f"已提取平台字幕（共 {len(segments)} 条），准备 AI 总结...",
                    "transcript_source": transcript_source,
                    "transcript": [s.to_dict() for s in segments],
                    "timing": timing_state,
                },
            )
        else:
            if media.audio_path is None:
                raise VideoParseError("DOWNLOAD_ERROR", "未获取到字幕且音频提取失败。")
            stage_t0 = time.perf_counter()
            _update_and_publish(
                task_id,
                {
                    "status": "transcribing",
                    "progress": 52,
                    "stage_message": "视频无现成字幕，正在进行云端语音转写...",
                    "timing": timing_state,
                },
            )
            transcript_source, segments = await transcribe_audio(
                audio_path=media.audio_path,
                work_dir=work_dir,
                duration=media.duration,
                settings=settings,
            )
            if not segments:
                raise RuntimeError("语音转写结果为空，视频可能无有效人声内容。")
            _record_stage("transcribing", "云端语音转写", stage_t0)
            _update_and_publish(
                task_id,
                {
                    "progress": 68,
                    "stage_message": f"语音转写完成（共 {len(segments)} 段），准备 AI 总结...",
                    "transcript_source": transcript_source,
                    "transcript": [s.to_dict() for s in segments],
                    "timing": timing_state,
                },
            )

        # 4. AI summarization (streaming)
        stage_t0 = time.perf_counter()
        model_name = str(settings.get("llm_model") or "AI")
        requested_style = str(task.get("style") or "auto")
        if requested_style == "auto":
            opening_text = " ".join(s.text for s in segments[:12])
            resolved_style, match_reason = detect_best_style(
                title=media.title,
                platform=parsed.platform,
                duration=media.duration,
                transcript_sample=opening_text,
            )
            style_label = SUMMARY_STYLES.get(resolved_style, {}).get("name", resolved_style)
            stage_msg = f"已自动匹配「{style_label}」（{match_reason}），正在调用 {model_name} 生成笔记..."
        else:
            resolved_style = requested_style
            stage_msg = f"正在调用 {model_name} 生成结构化笔记..."

        _update_and_publish(
            task_id,
            {
                "status": "summarizing",
                "progress": 75,
                "style": resolved_style,
                "stage_message": stage_msg,
                "llm_provider": str(settings.get("llm_provider") or ""),
                "llm_model": model_name,
                "markdown": "",
                "timing": timing_state,
            },
        )
        on_delta, on_thinking, on_chunk_progress = _make_stream_callbacks(
            task_id, model_name, timing_state
        )
        raw_markdown = await generate_video_summary(
            title=media.title,
            author=media.author,
            platform=parsed.platform,
            duration=media.duration,
            segments=segments,
            style=resolved_style,
            custom_prompt=str(task.get("custom_prompt") or ""),
            enable_timestamps=bool(task.get("enable_timestamps", True)),
            enable_screenshots=bool(task.get("enable_screenshots", True)),
            settings=settings,
            on_delta=on_delta,
            on_thinking=on_thinking,
            on_chunk_progress=on_chunk_progress,
        )
        _record_stage("summarizing", "AI 总结生成", stage_t0)

        # 5. Extract keyframes & process timestamps
        stage_t0 = time.perf_counter()
        _update_and_publish(
            task_id,
            {
                "status": "screenshotting",
                "progress": 90,
                "stage_message": "笔记正文已生成，正在校验时间轴并抽取关键帧截图...",
                "timing": timing_state,
            },
        )
        final_markdown, screenshots = await asyncio.to_thread(
            process_screenshots_and_timestamps,
            raw_markdown,
            task_id,
            parsed.platform,
            parsed.canonical_url,
            parsed.page_num,
            media.duration,
            media.video_path,
            bool(task.get("enable_screenshots", True)),
            bool(task.get("enable_timestamps", True)),
            int(settings.get("max_screenshots") or 6),
        )
        _record_stage(
            "screenshotting",
            "关键帧截图与排版" if task.get("enable_screenshots", True) else "时间轴排版",
            stage_t0,
        )
        timing_state["total_sec"] = round(max(0.0, time.perf_counter() - pipeline_t0), 2)

        _update_and_publish(
            task_id,
            {
                "status": "completed",
                "progress": 100,
                "stage_message": "视频总结已完成",
                "markdown": final_markdown,
                "screenshots": screenshots,
                "timing": timing_state,
                "error_code": "",
                "error_message": "",
            },
            event_type="done",
        )
    except VideoParseError as exc:
        timing_state["total_sec"] = round(max(0.0, time.perf_counter() - pipeline_t0), 2)
        safe_msg = redact_sensitive(exc.message, extra_secrets=secrets)
        logger.warning("Task %s parse/download error [%s]: %s", task_id, exc.code, safe_msg)
        _update_and_publish(
            task_id,
            {
                "status": "failed",
                "stage_message": "处理失败",
                "timing": timing_state,
                "error_code": exc.code,
                "error_message": safe_msg,
            },
            event_type="done",
        )
    except Exception as exc:
        timing_state["total_sec"] = round(max(0.0, time.perf_counter() - pipeline_t0), 2)
        safe_msg = redact_sensitive(str(exc), extra_secrets=secrets)
        logger.exception("Task %s failed: %s", task_id, safe_msg)
        _update_and_publish(
            task_id,
            {
                "status": "failed",
                "stage_message": "处理失败",
                "timing": timing_state,
                "error_code": "PIPELINE_ERROR",
                "error_message": safe_msg,
            },
            event_type="done",
        )
    finally:
        # Automatically remove downloaded raw video and temporary audio chunks
        await asyncio.to_thread(_cleanup_dir_safe, work_dir)
        _RUNNING_TASKS.pop(task_id, None)
        state = _TASK_STREAMS.get(task_id)
        if state and not state.subscribers:
            _TASK_STREAMS.pop(task_id, None)


def enqueue_task(task_id: str) -> None:
    if task_id in _RUNNING_TASKS and not _RUNNING_TASKS[task_id].done():
        return
    bg = asyncio.create_task(run_summary_pipeline(task_id))
    _RUNNING_TASKS[task_id] = bg

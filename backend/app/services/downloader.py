from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import yt_dlp

from app.services.ffmpeg_helper import extract_audio_mp3, get_ffmpeg_executable, get_media_duration
from app.services.url_parser import DESKTOP_USER_AGENT, ParsedVideoURL, VideoParseError
from app.utils.security import redact_sensitive

logger = logging.getLogger(__name__)

QUALITY_HEIGHT_MAP = {
    "480p": 480,
    "720p": 720,
    "1080p": 1080,
}


@dataclass
class TranscriptSegment:
    start: float
    end: float
    text: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "start": round(float(self.start), 2),
            "end": round(float(self.end), 2),
            "text": self.text.strip(),
        }


@dataclass
class DownloadedMedia:
    title: str
    author: str
    cover_url: str
    duration: float
    video_path: Path | None = None
    audio_path: Path | None = None
    subtitle_segments: list[TranscriptSegment] = field(default_factory=list)


def _classify_download_error(platform: str, raw_error: str, secrets: list[str]) -> VideoParseError:
    safe_detail = redact_sensitive(raw_error, extra_secrets=secrets)
    lower = raw_error.lower()

    if platform == "douyin" and any(
        k in lower for k in ["image", "photo", "note", "no video formats", "slides"]
    ):
        return VideoParseError(
            "UNSUPPORTED_IMAGE_NOTE",
            "该抖音链接疑似图文笔记或无视频流，当前仅支持视频内容总结。",
            detail=safe_detail,
        )

    if any(
        k in lower
        for k in [
            "fresh cookies",
            "cookie",
            "login",
            "sign in",
            "412",
            "captcha",
            "verify",
            "risk",
            "风控",
            "请登录",
            "need login",
        ]
    ):
        plat_name = "抖音" if platform == "douyin" else "B站"
        return VideoParseError(
            "COOKIE_REQUIRED",
            f"{plat_name}触发访问限制或需要登录状态，请在「设置 → 平台 Cookie」中配置或更新有效的 {plat_name} Cookie 后重试。",
            detail=safe_detail,
        )

    if any(k in lower for k in ["unsupported url", "not a valid url", "unable to recognize"]):
        return VideoParseError(
            "INVALID_URL",
            "无法识别该链接为有效视频地址，请检查链接是否完整。",
            detail=safe_detail,
        )

    return VideoParseError(
        "DOWNLOAD_ERROR",
        f"视频解析或下载失败：{safe_detail[:240]}",
        detail=safe_detail,
    )


def _build_ydl_opts(
    platform: str,
    cookie: str,
    proxy_url: str,
    extra_opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    headers: dict[str, str] = {
        "User-Agent": DESKTOP_USER_AGENT,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }
    if platform == "bilibili":
        headers["Referer"] = "https://www.bilibili.com/"
    elif platform == "douyin":
        headers["Referer"] = "https://www.douyin.com/"

    if cookie and cookie.strip():
        headers["Cookie"] = cookie.strip()

    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "http_headers": headers,
        "ffmpeg_location": get_ffmpeg_executable(),
        "socket_timeout": 20,
        "retries": 2,
    }
    if proxy_url and proxy_url.strip():
        opts["proxy"] = proxy_url.strip()
    if extra_opts:
        opts.update(extra_opts)
    return opts


def _parse_srt_or_vtt_time(ts_str: str) -> float:
    cleaned = ts_str.strip().replace(",", ".")
    parts = cleaned.split(":")
    try:
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
        return float(parts[0])
    except ValueError:
        return 0.0


def parse_subtitle_content(content: str, ext: str = "") -> list[TranscriptSegment]:
    """Parse JSON (Bilibili/yt-dlp), SRT, or VTT subtitle text into TranscriptSegments."""
    text = (content or "").strip()
    if not text:
        return []

    # 1. JSON format (Bilibili BCC / json3)
    if ext.lower() in {"json", "bcc"} or text.startswith("{"):
        try:
            data = json.loads(text)
            body = data.get("body")
            if isinstance(body, list):
                segments = []
                for item in body:
                    seg_text = str(item.get("content", "")).strip()
                    if seg_text:
                        segments.append(
                            TranscriptSegment(
                                start=float(item.get("from", 0.0)),
                                end=float(item.get("to", item.get("from", 0.0))),
                                text=seg_text,
                            )
                        )
                return segments
        except Exception:
            pass

    # 2. SRT / VTT format
    segments: list[TranscriptSegment] = []
    time_line_re = re.compile(
        r"(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})"
    )
    blocks = re.split(r"\r?\n\s*\r?\n", text)
    for block in blocks:
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        time_idx = -1
        start = 0.0
        end = 0.0
        for i, line in enumerate(lines):
            m = time_line_re.search(line)
            if m:
                start = _parse_srt_or_vtt_time(m.group(1))
                end = _parse_srt_or_vtt_time(m.group(2))
                time_idx = i
                break
        if time_idx == -1:
            continue
        body_lines = lines[time_idx + 1 :]
        clean_text = re.sub(r"<[^>]+>", "", " ".join(body_lines)).strip()
        if clean_text:
            segments.append(TranscriptSegment(start=start, end=end, text=clean_text))
    return segments


async def _fetch_bilibili_api_subtitles(
    video_id: str,
    page_num: int,
    cookie: str,
    proxy_url: str,
) -> list[TranscriptSegment]:
    """Try Bilibili official player API to fetch CC / AI subtitles quickly."""
    if not video_id.startswith("BV"):
        return []
    headers = {
        "User-Agent": DESKTOP_USER_AGENT,
        "Referer": "https://www.bilibili.com/",
    }
    if cookie and cookie.strip():
        headers["Cookie"] = cookie.strip()

    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(12.0),
        "headers": headers,
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            view_resp = await client.get(
                "https://api.bilibili.com/x/web-interface/view",
                params={"bvid": video_id},
            )
            view_data = view_resp.json()
            if view_data.get("code") != 0:
                return []
            pages = view_data.get("data", {}).get("pages") or []
            cid = view_data.get("data", {}).get("cid")
            if pages and 1 <= page_num <= len(pages):
                cid = pages[page_num - 1].get("cid", cid)
            if not cid:
                return []

            player_resp = await client.get(
                "https://api.bilibili.com/x/player/wbi/v2",
                params={"bvid": video_id, "cid": cid},
            )
            player_data = player_resp.json()
            subtitles = (
                player_data.get("data", {})
                .get("subtitle", {})
                .get("subtitles")
                or []
            )
            if not subtitles:
                return []

            # Prefer Chinese subtitles (manual or ai-zh)
            def _sub_rank(item: dict[str, Any]) -> int:
                lan = str(item.get("lan", "")).lower()
                if lan in {"zh-cn", "zh-hans"}:
                    return 0
                if "ai-zh" in lan:
                    return 1
                if lan.startswith("zh"):
                    return 2
                if lan.startswith("en"):
                    return 3
                return 4

            subtitles.sort(key=_sub_rank)
            sub_url = str(subtitles[0].get("subtitle_url") or "")
            if not sub_url:
                return []
            if sub_url.startswith("//"):
                sub_url = "https:" + sub_url

            sub_resp = await client.get(sub_url)
            if sub_resp.status_code == 200:
                return parse_subtitle_content(sub_resp.text, ext="json")
    except Exception as exc:
        logger.info("Bilibili API subtitle fetch skipped/unavailable: %s", redact_sensitive(str(exc), [cookie]))
    return []


async def _fetch_subtitles_from_info(
    info: dict[str, Any],
    cookie: str,
    proxy_url: str,
) -> list[TranscriptSegment]:
    """Download best available subtitle track exposed in yt-dlp info dict."""
    candidates: list[tuple[int, str, str]] = []
    for source_key, base_priority in (("subtitles", 0), ("automatic_captions", 10)):
        tracks = info.get(source_key) or {}
        if not isinstance(tracks, dict):
            continue
        for lang, items in tracks.items():
            lang_low = str(lang).lower()
            if lang_low in {"zh-cn", "zh-hans", "zh"}:
                lang_rank = 0
            elif "zh" in lang_low:
                lang_rank = 1
            elif lang_low.startswith("en"):
                lang_rank = 2
            else:
                continue
            for item in items or []:
                url = item.get("url")
                ext = str(item.get("ext", "")).lower()
                if url and ext in {"json", "bcc", "srt", "vtt"}:
                    candidates.append((base_priority + lang_rank, ext, url))

    if not candidates:
        return []
    candidates.sort(key=lambda x: x[0])
    _, ext, sub_url = candidates[0]

    headers = {"User-Agent": DESKTOP_USER_AGENT}
    if cookie and cookie.strip():
        headers["Cookie"] = cookie.strip()
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(12.0),
        "headers": headers,
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.get(sub_url)
            if resp.status_code == 200:
                return parse_subtitle_content(resp.text, ext=ext)
    except Exception as exc:
        logger.info("yt-dlp subtitle URL fetch failed: %s", redact_sensitive(str(exc), [cookie]))
    return []


def _extract_info_sync(url: str, opts: dict[str, Any], download: bool) -> dict[str, Any]:
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=download)
        if not isinstance(info, dict):
            raise RuntimeError("yt-dlp 返回的媒体信息格式无效")
        return info


def _find_downloaded_file(work_dir: Path, prefix: str, exts: tuple[str, ...]) -> Path | None:
    for ext in exts:
        candidate = work_dir / f"{prefix}.{ext}"
        if candidate.exists() and candidate.stat().st_size > 0:
            return candidate
    for p in sorted(work_dir.glob(f"{prefix}.*")):
        if p.suffix.lower().lstrip(".") not in {"part", "ytdl", "json"} and p.stat().st_size > 0:
            return p
    return None


async def fetch_video_and_media(
    parsed: ParsedVideoURL,
    work_dir: Path,
    need_video: bool,
    video_quality: str = "480p",
    cookie: str = "",
    proxy_url: str = "",
) -> DownloadedMedia:
    """
    Fetch metadata, try subtitle-first extraction, and download video/audio as needed.
    Explicitly passes ffmpeg_location to yt-dlp and avoids ffprobe.
    """
    work_dir.mkdir(parents=True, exist_ok=True)
    secrets = [cookie, proxy_url]

    # Step 1: Probe metadata without downloading
    probe_opts = _build_ydl_opts(parsed.platform, cookie, proxy_url)
    try:
        info = await asyncio.to_thread(_extract_info_sync, parsed.canonical_url, probe_opts, False)
    except Exception as exc:
        raise _classify_download_error(parsed.platform, str(exc), secrets) from exc

    title = str(info.get("title") or f"{parsed.platform}_{parsed.video_id}").strip()
    author = str(info.get("uploader") or info.get("channel") or info.get("creator") or "").strip()
    cover_url = str(info.get("thumbnail") or "").strip()
    duration = float(info.get("duration") or 0.0)

    # Check if Douyin resolved to image-only entry
    if parsed.platform == "douyin":
        formats = info.get("formats") or []
        has_video = any(f.get("vcodec") not in (None, "none") for f in formats)
        if not has_video and not info.get("url"):
            raise VideoParseError(
                "UNSUPPORTED_IMAGE_NOTE",
                "该抖音链接不含视频流（可能为图文笔记），当前仅支持视频内容总结。",
            )

    # Step 2: Subtitle-first (primarily Bilibili)
    subtitle_segments: list[TranscriptSegment] = []
    if parsed.platform == "bilibili":
        subtitle_segments = await _fetch_bilibili_api_subtitles(
            parsed.video_id, parsed.page_num, cookie, proxy_url
        )
    if not subtitle_segments:
        subtitle_segments = await _fetch_subtitles_from_info(info, cookie, proxy_url)

    need_audio = len(subtitle_segments) == 0
    video_path: Path | None = None
    audio_path: Path | None = None

    # Step 3: Download video (if screenshots enabled) or audio-only (if no subtitles)
    if need_video:
        max_h = QUALITY_HEIGHT_MAP.get(video_quality, 480)
        fmt = (
            f"bestvideo[height<={max_h}][ext=mp4]+bestaudio[ext=m4a]/"
            f"bestvideo[height<={max_h}]+bestaudio/"
            f"best[height<={max_h}][ext=mp4]/"
            f"best[height<={max_h}]/best"
        )
        dl_opts = _build_ydl_opts(
            parsed.platform,
            cookie,
            proxy_url,
            extra_opts={
                "format": fmt,
                "merge_output_format": "mp4",
                "outtmpl": str(work_dir / "source_video.%(ext)s"),
            },
        )
        try:
            await asyncio.to_thread(_extract_info_sync, parsed.canonical_url, dl_opts, True)
        except Exception as exc:
            raise _classify_download_error(parsed.platform, str(exc), secrets) from exc

        video_path = _find_downloaded_file(work_dir, "source_video", ("mp4", "mkv", "webm", "flv"))
        if video_path is None:
            raise VideoParseError("DOWNLOAD_ERROR", "视频下载完成但未找到有效视频文件。")

        if duration <= 0:
            duration = await asyncio.to_thread(get_media_duration, video_path)

        if need_audio:
            audio_path = await asyncio.to_thread(
                extract_audio_mp3, video_path, work_dir / "audio.mp3"
            )
    elif need_audio:
        dl_opts = _build_ydl_opts(
            parsed.platform,
            cookie,
            proxy_url,
            extra_opts={
                "format": "bestaudio/best",
                "outtmpl": str(work_dir / "source_audio.%(ext)s"),
            },
        )
        try:
            await asyncio.to_thread(_extract_info_sync, parsed.canonical_url, dl_opts, True)
        except Exception as exc:
            raise _classify_download_error(parsed.platform, str(exc), secrets) from exc

        raw_audio = _find_downloaded_file(
            work_dir, "source_audio", ("m4a", "mp3", "webm", "ogg", "mp4", "aac")
        )
        if raw_audio is None:
            raise VideoParseError("DOWNLOAD_ERROR", "音频下载完成但未找到有效音频文件。")

        if duration <= 0:
            duration = await asyncio.to_thread(get_media_duration, raw_audio)

        audio_path = await asyncio.to_thread(
            extract_audio_mp3, raw_audio, work_dir / "audio.mp3"
        )

    if duration <= 0 and subtitle_segments:
        duration = max(seg.end for seg in subtitle_segments)

    return DownloadedMedia(
        title=title,
        author=author,
        cover_url=cover_url,
        duration=duration,
        video_path=video_path,
        audio_path=audio_path,
        subtitle_segments=subtitle_segments,
    )

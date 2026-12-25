from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlparse

import httpx

logger = logging.getLogger(__name__)

URL_REGEX = re.compile(r"https?://[^\s<>'\"，。！？、）】\]]+", re.IGNORECASE)
BILI_BV_REGEX = re.compile(r"\b(BV[0-9A-Za-z]{10})\b")
BILI_AV_REGEX = re.compile(r"\bav(\d+)\b", re.IGNORECASE)
DOUYIN_VIDEO_ID_REGEX = re.compile(r"/(?:video|share/video)/(\d+)")
DOUYIN_NOTE_REGEX = re.compile(r"/(?:note|share/note|slides)/(\d+)", re.IGNORECASE)

DESKTOP_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/132.0.0.0 Safari/537.36"
)

MOBILE_USER_AGENT = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) "
    "Version/17.5 Mobile/15E148 Safari/604.1"
)


class VideoParseError(Exception):
    """Structured video parsing/download error with user-facing classification."""

    def __init__(self, code: str, message: str, detail: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail


@dataclass
class ParsedVideoURL:
    platform: str  # "bilibili" | "douyin"
    original_url: str
    canonical_url: str
    video_id: str
    page_num: int = 1


def extract_url_from_text(raw_input: str) -> str:
    """Extract the first HTTP(S) URL from raw input or Douyin/Bilibili share copy."""
    text = (raw_input or "").strip()
    if not text:
        raise VideoParseError("INVALID_URL", "请输入有效的 B站或抖音视频链接。")

    # Allow bare BV id like "BV1xx411c7mD"
    bare_bv = BILI_BV_REGEX.fullmatch(text)
    if bare_bv:
        return f"https://www.bilibili.com/video/{bare_bv.group(1)}"

    match = URL_REGEX.search(text)
    if not match:
        raise VideoParseError(
            "INVALID_URL",
            "未在输入内容中识别到有效链接，请粘贴完整的 B站或抖音视频链接（支持直接粘贴抖音分享口令）。",
        )
    url = match.group(0).rstrip(".,;:!?/\"'")
    # Preserve trailing slash if needed? rstrip('/') could strip root, only strip punctuation
    url = match.group(0).rstrip(".,;:!?\"'”’）)")
    return url


def _is_short_link(host: str) -> bool:
    host = host.lower()
    return host in {
        "b23.tv",
        "bili2233.cn",
        "v.douyin.com",
    } or host.endswith(".v.douyin.com")


async def resolve_redirect_url(
    url: str,
    proxy_url: str = "",
    timeout_seconds: float = 10.0,
) -> str:
    """Resolve short links (e.g. v.douyin.com / b23.tv) via HTTP 302 redirect with realistic UA."""
    host = urlparse(url).netloc.lower()
    ua = MOBILE_USER_AGENT if "douyin" in host else DESKTOP_USER_AGENT
    headers = {
        "User-Agent": ua,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }
    client_kwargs: dict[str, object] = {
        "follow_redirects": True,
        "timeout": httpx.Timeout(timeout_seconds),
        "headers": headers,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:  # type: ignore[arg-type]
            # Use GET with stream so we follow 302 without downloading large HTML payloads
            async with client.stream("GET", url) as resp:
                return str(resp.url)
    except httpx.TimeoutException as exc:
        raise VideoParseError(
            "DOWNLOAD_ERROR",
            "短链重定向解析超时，请检查网络连接或代理配置后重试。",
            detail=str(exc),
        ) from exc
    except httpx.HTTPError as exc:
        raise VideoParseError(
            "DOWNLOAD_ERROR",
            "短链重定向解析失败，请检查链接是否有效或网络是否可达。",
            detail=str(exc),
        ) from exc


def parse_resolved_url(resolved_url: str, original_url: str | None = None) -> ParsedVideoURL:
    """Parse an already-resolved Bilibili or Douyin URL into normalized metadata."""
    orig = original_url or resolved_url
    parsed = urlparse(resolved_url)
    host = parsed.netloc.lower()
    path = parsed.path or ""
    query = parse_qs(parsed.query)

    # --- Bilibili ---
    if "bilibili.com" in host or "b23.tv" in host:
        bv_match = BILI_BV_REGEX.search(resolved_url)
        av_match = BILI_AV_REGEX.search(resolved_url)
        page_num = 1
        if "p" in query and query["p"]:
            try:
                page_num = max(1, int(query["p"][0]))
            except ValueError:
                page_num = 1

        if bv_match:
            video_id = bv_match.group(1)
            canonical = f"https://www.bilibili.com/video/{video_id}"
            if page_num > 1:
                canonical = f"{canonical}?p={page_num}"
            return ParsedVideoURL(
                platform="bilibili",
                original_url=orig,
                canonical_url=canonical,
                video_id=video_id,
                page_num=page_num,
            )
        if av_match:
            video_id = f"av{av_match.group(1)}"
            canonical = f"https://www.bilibili.com/video/{video_id}"
            if page_num > 1:
                canonical = f"{canonical}?p={page_num}"
            return ParsedVideoURL(
                platform="bilibili",
                original_url=orig,
                canonical_url=canonical,
                video_id=video_id,
                page_num=page_num,
            )
        raise VideoParseError(
            "INVALID_URL",
            "未能从该 B站链接中识别出有效的视频 BV/av 号，请确认链接指向具体视频页。",
        )

    # --- Douyin ---
    if "douyin.com" in host or "iesdouyin.com" in host:
        if DOUYIN_NOTE_REGEX.search(path) or "/note/" in resolved_url.lower():
            raise VideoParseError(
                "UNSUPPORTED_IMAGE_NOTE",
                "该抖音链接为图文笔记（非视频），当前仅支持抖音视频内容总结。",
            )

        video_id = ""
        vid_match = DOUYIN_VIDEO_ID_REGEX.search(path)
        if vid_match:
            video_id = vid_match.group(1)
        elif "modal_id" in query and query["modal_id"]:
            video_id = query["modal_id"][0]
        elif "aweme_id" in query and query["aweme_id"]:
            video_id = query["aweme_id"][0]

        if not video_id or not video_id.isdigit():
            raise VideoParseError(
                "INVALID_URL",
                "未能从该抖音链接中识别出视频 ID，请确认粘贴的是单个视频的分享链接。",
            )

        canonical = f"https://www.douyin.com/video/{video_id}"
        return ParsedVideoURL(
            platform="douyin",
            original_url=orig,
            canonical_url=canonical,
            video_id=video_id,
            page_num=1,
        )

    raise VideoParseError(
        "INVALID_URL",
        "暂仅支持 Bilibili（B站）和 抖音 视频链接，请检查输入链接是否正确。",
    )


async def parse_video_input(raw_input: str, proxy_url: str = "") -> ParsedVideoURL:
    """Full async URL extraction, 302 short-link resolution, and platform classification."""
    extracted = extract_url_from_text(raw_input)
    host = urlparse(extracted).netloc.lower()
    resolved = extracted
    if _is_short_link(host):
        logger.info("Resolving short URL for host: %s", host)
        resolved = await resolve_redirect_url(extracted, proxy_url=proxy_url)
    return parse_resolved_url(resolved, original_url=extracted)


def build_timestamp_url(platform: str, canonical_url: str, page_num: int, seconds: int) -> str:
    """Build clickable source jump URL for a given timestamp."""
    sec = max(0, int(seconds))
    if platform == "bilibili":
        base = canonical_url.split("?")[0]
        if page_num and page_num > 1:
            return f"{base}?p={page_num}&t={sec}"
        return f"{base}?t={sec}"
    # Douyin web does not reliably support ?t= parameter; link to the video directly
    return canonical_url.split("?")[0]

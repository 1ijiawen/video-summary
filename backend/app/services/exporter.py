from __future__ import annotations

import base64
import io
import re
import zipfile
from pathlib import Path
from typing import Any

from app.config import SCREENSHOTS_DIR
from app.services.prompt_templates import format_seconds_mmss

_ILLEGAL_WIN_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_WHITESPACE_RE = re.compile(r"\s+")
_WIN_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}
_STATIC_IMG_RE = re.compile(r"(/static/screenshots/([A-Za-z0-9_-]+)/([A-Za-z0-9_.-]+))")


def sanitize_windows_filename(
    title: str,
    fallback: str = "video-summary",
    max_len: int = 80,
) -> str:
    """
    Sanitize title for Windows filesystems:
    - Strip newlines and control characters
    - Remove Windows illegal characters (< > : " / \\ | ? *)
    - Strip leading/trailing spaces and trailing dots (.)
    - Guard against Windows reserved device names (CON, NUL, COM1, ...)
    - Truncate safely to max_len characters
    """
    cleaned = (title or "").replace("\r", " ").replace("\n", " ").replace("\t", " ")
    cleaned = _ILLEGAL_WIN_CHARS_RE.sub("_", cleaned)
    cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
    cleaned = cleaned.strip(" .")

    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")

    if not cleaned:
        cleaned = fallback

    stem_upper = cleaned.split(".")[0].upper()
    if stem_upper in _WIN_RESERVED_NAMES:
        cleaned = f"_{cleaned}"

    return cleaned


def _build_note_header(task: dict[str, Any]) -> str:
    title = task.get("title") or "视频总结笔记"
    plat = "哔哩哔哩 (Bilibili)" if task.get("platform") == "bilibili" else "抖音 (Douyin)"
    author = task.get("author") or "未知"
    duration = format_seconds_mmss(float(task.get("duration") or 0))
    url = task.get("url") or ""
    lines = [
        f"# {title}",
        "",
        f"> **平台**：{plat} | **作者**：{author} | **时长**：{duration}",
    ]
    if url:
        lines.append(f"> **原视频链接**：[{url}]({url})")
    lines.extend(["", "---", ""])
    return "\n".join(lines)


def _strip_duplicate_h1(markdown: str, title: str) -> str:
    lines = markdown.lstrip().splitlines()
    if lines and lines[0].startswith("# "):
        first_heading = lines[0][2:].strip()
        if first_heading == title.strip():
            return "\n".join(lines[1:]).lstrip()
    return markdown


def export_markdown_text(
    task: dict[str, Any],
    embed_images: bool = False,
    screenshots_root: Path | None = None,
) -> tuple[str, str]:
    """Build exportable Markdown document (plain or with Base64 embedded screenshots)."""
    root = screenshots_root or SCREENSHOTS_DIR
    title = str(task.get("title") or task.get("video_id") or "video-summary")
    safe_base = sanitize_windows_filename(title)
    filename = f"{safe_base}.md"

    body = _strip_duplicate_h1(str(task.get("markdown") or ""), title)
    if embed_images:
        def _embed_img(match: re.Match[str]) -> str:
            t_id = match.group(2)
            fname = match.group(3)
            img_path = root / t_id / fname
            if not img_path.exists():
                return match.group(1)
            encoded = base64.b64encode(img_path.read_bytes()).decode("ascii")
            return f"data:image/jpeg;base64,{encoded}"

        body = _STATIC_IMG_RE.sub(_embed_img, body)

    full_doc = _build_note_header(task) + body.strip() + "\n"
    return filename, full_doc


def export_zip_bundle(
    task: dict[str, Any],
    screenshots_root: Path | None = None,
) -> tuple[str, bytes]:
    """Build ZIP archive containing sanitized `<title>.md` and `./images/*.jpg`."""
    root = screenshots_root or SCREENSHOTS_DIR
    title = str(task.get("title") or task.get("video_id") or "video-summary")
    safe_base = sanitize_windows_filename(title)
    zip_filename = f"{safe_base}.zip"
    md_filename = f"{safe_base}.md"

    body = _strip_duplicate_h1(str(task.get("markdown") or ""), title)
    images_to_pack: dict[str, Path] = {}

    def _rewrite_for_zip(match: re.Match[str]) -> str:
        t_id = match.group(2)
        fname = match.group(3)
        img_path = root / t_id / fname
        if img_path.exists():
            images_to_pack[fname] = img_path
            return f"./images/{fname}"
        return match.group(1)

    body_for_zip = _STATIC_IMG_RE.sub(_rewrite_for_zip, body)
    full_md = _build_note_header(task) + body_for_zip.strip() + "\n"

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(md_filename, full_md.encode("utf-8"))
        for fname, img_path in images_to_pack.items():
            zf.write(img_path, arcname=f"images/{fname}")

    return zip_filename, buf.getvalue()

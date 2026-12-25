from __future__ import annotations

import logging
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_SILENCE_END_RE = re.compile(r"silence_end:\s*(\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?)")


@dataclass
class AudioChunk:
    index: int
    path: Path
    start: float
    end: float


def get_ffmpeg_executable() -> str:
    """Locate ffmpeg from system PATH first, then fall back to imageio-ffmpeg."""
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception as exc:
        logger.warning("imageio-ffmpeg lookup failed: %s", exc)
    raise RuntimeError("未找到可用的 ffmpeg，请确认依赖 imageio-ffmpeg 已安装或将 ffmpeg 加入 PATH。")


def _run_ffmpeg(args: list[str], timeout: int = 300) -> subprocess.CompletedProcess[str]:
    ffmpeg_exe = get_ffmpeg_executable()
    cmd = [ffmpeg_exe, *args]
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def get_media_duration(file_path: Path) -> float:
    """Determine media duration using `ffmpeg -i` (does not require ffprobe)."""
    if not file_path.exists():
        return 0.0
    proc = _run_ffmpeg(["-hide_banner", "-i", str(file_path)], timeout=30)
    output = (proc.stderr or "") + "\n" + (proc.stdout or "")
    match = _DURATION_RE.search(output)
    if not match:
        return 0.0
    hours = int(match.group(1))
    minutes = int(match.group(2))
    seconds = float(match.group(3))
    return hours * 3600.0 + minutes * 60.0 + seconds


def extract_audio_mp3(input_path: Path, output_path: Path) -> Path:
    """Extract lightweight mono 16kHz MP3 audio suitable for cloud ASR."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    proc = _run_ffmpeg(
        [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(input_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            str(output_path),
        ],
        timeout=600,
    )
    if proc.returncode != 0 or not output_path.exists():
        raise RuntimeError(f"FFmpeg 音频提取失败: {(proc.stderr or '').strip()[:300]}")
    return output_path


def detect_silence_points(
    audio_path: Path,
    noise_db: str = "-35dB",
    min_silence_sec: float = 0.4,
) -> list[float]:
    """Detect silence midpoint timestamps using FFmpeg silencedetect filter."""
    proc = _run_ffmpeg(
        [
            "-hide_banner",
            "-i",
            str(audio_path),
            "-af",
            f"silencedetect=noise={noise_db}:d={min_silence_sec}",
            "-f",
            "null",
            "-",
        ],
        timeout=300,
    )
    stderr = proc.stderr or ""
    points: list[float] = []
    for match in _SILENCE_END_RE.finditer(stderr):
        end_t = float(match.group(1))
        dur = float(match.group(2))
        mid = max(0.0, end_t - dur / 2.0)
        points.append(mid)
    return sorted(points)


def plan_chunk_boundaries(
    total_duration: float,
    silence_points: list[float],
    target_chunk_sec: float = 45.0,
    overlap_sec: float = 1.0,
) -> list[tuple[float, float]]:
    """
    Plan audio chunk (start, end) ranges.
    Uses nearby silence points when available; otherwise cuts at target_chunk_sec
    and retains ~1s overlap on the next chunk to avoid mid-sentence truncation.
    """
    if total_duration <= 0:
        return []
    if total_duration <= target_chunk_sec + 5.0:
        return [(0.0, total_duration)]

    boundaries: list[tuple[float, float]] = []
    cursor = 0.0
    min_step = max(10.0, target_chunk_sec * 0.6)

    while cursor < total_duration - 0.5:
        ideal_end = cursor + target_chunk_sec
        if ideal_end >= total_duration - 5.0:
            boundaries.append((cursor, total_duration))
            break

        # Search for a silence point near the target end window
        win_start = cursor + min_step
        win_end = min(total_duration - 1.0, ideal_end + 5.0)
        candidates = [p for p in silence_points if win_start <= p <= win_end]
        if candidates:
            # Pick silence closest to ideal_end
            cut_point = min(candidates, key=lambda p: abs(p - ideal_end))
            boundaries.append((cursor, cut_point))
            cursor = cut_point
        else:
            cut_point = min(total_duration, ideal_end)
            boundaries.append((cursor, cut_point))
            next_cursor = max(cursor + 1.0, cut_point - overlap_sec)
            cursor = next_cursor

    return boundaries


def split_audio_smart(
    audio_path: Path,
    output_dir: Path,
    target_chunk_sec: float = 45.0,
    overlap_sec: float = 1.0,
    total_duration: float = 0.0,
) -> list[AudioChunk]:
    """Split audio into ~45s chunks using silencedetect or 1s overlap fallback."""
    duration = total_duration if total_duration > 0 else get_media_duration(audio_path)
    if duration <= 0:
        return [AudioChunk(index=0, path=audio_path, start=0.0, end=0.0)]

    if duration <= target_chunk_sec + 5.0:
        return [AudioChunk(index=0, path=audio_path, start=0.0, end=duration)]

    silence_points = detect_silence_points(audio_path)
    ranges = plan_chunk_boundaries(
        total_duration=duration,
        silence_points=silence_points,
        target_chunk_sec=target_chunk_sec,
        overlap_sec=overlap_sec,
    )

    output_dir.mkdir(parents=True, exist_ok=True)
    chunks: list[AudioChunk] = []
    for idx, (start, end) in enumerate(ranges):
        seg_dur = max(0.5, end - start)
        chunk_path = output_dir / f"chunk_{idx:04d}.mp3"
        proc = _run_ffmpeg(
            [
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                f"{start:.3f}",
                "-i",
                str(audio_path),
                "-t",
                f"{seg_dur:.3f}",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-b:a",
                "48k",
                str(chunk_path),
            ],
            timeout=120,
        )
        if proc.returncode == 0 and chunk_path.exists() and chunk_path.stat().st_size > 0:
            chunks.append(AudioChunk(index=idx, path=chunk_path, start=start, end=end))
        else:
            logger.warning("Audio chunk %d extraction failed: %s", idx, (proc.stderr or "")[:200])

    return chunks


def extract_keyframe(
    video_path: Path,
    timestamp_sec: float,
    output_jpg: Path,
    max_width: int = 1280,
) -> bool:
    """
    Extract a single keyframe JPEG using fast input seeking (-ss before -i),
    capped at max_width (~1280px) and JPEG quality ~75-80 (-q:v 4).
    """
    if not video_path.exists():
        return False

    output_jpg.parent.mkdir(parents=True, exist_ok=True)
    ts = max(0.0, float(timestamp_sec))
    vf = f"scale='min({max_width},iw)':-2"
    proc = _run_ffmpeg(
        [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{ts:.3f}",
            "-i",
            str(video_path),
            "-vf",
            vf,
            "-frames:v",
            "1",
            "-q:v",
            "4",
            str(output_jpg),
        ],
        timeout=30,
    )
    if proc.returncode != 0:
        logger.warning("Keyframe extraction failed at %.2fs: %s", ts, (proc.stderr or "")[:200])
        return False
    return output_jpg.exists() and output_jpg.stat().st_size > 0

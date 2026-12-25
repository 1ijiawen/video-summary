from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

import httpx

from app.config import DEFAULT_ASR_PROVIDERS
from app.services.downloader import TranscriptSegment
from app.services.ffmpeg_helper import AudioChunk, split_audio_smart
from app.services.url_parser import DESKTOP_USER_AGENT
from app.utils.security import redact_sensitive

logger = logging.getLogger(__name__)

_MAX_SINGLE_UPLOAD_BYTES = 18 * 1024 * 1024  # 18 MB safe limit under 25 MB OpenAI/Groq cap
_BCUT_API_BASE = "https://member.bilibili.com/x/bcut/rubick-interface"


async def _transcribe_openai_chunk(
    audio_path: Path,
    base_url: str,
    api_key: str,
    model: str,
    supports_verbose_json: bool,
    proxy_url: str,
    time_offset: float = 0.0,
    chunk_end: float = 0.0,
) -> list[TranscriptSegment]:
    endpoint = base_url.rstrip("/") + "/audio/transcriptions"
    headers = {"Authorization": f"Bearer {api_key}"}

    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(180.0),
        "headers": headers,
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    data: dict[str, str] = {"model": model}
    if supports_verbose_json:
        data["response_format"] = "verbose_json"

    try:
        audio_bytes = await asyncio.to_thread(audio_path.read_bytes)
        files = {"file": (audio_path.name, audio_bytes, "audio/mpeg")}
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.post(endpoint, data=data, files=files)
            if resp.status_code >= 400 and supports_verbose_json:
                # Retry without verbose_json for providers that reject response_format
                data.pop("response_format", None)
                resp = await client.post(endpoint, data=data, files=files)
            if resp.status_code >= 400:
                safe_body = redact_sensitive(resp.text[:300], [api_key])
                raise RuntimeError(f"云端转写请求失败 (HTTP {resp.status_code}): {safe_body}")

            payload = resp.json()
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"云端转写请求异常: {redact_sensitive(str(exc), [api_key])}") from exc

    raw_segments = payload.get("segments")
    if isinstance(raw_segments, list) and raw_segments:
        result: list[TranscriptSegment] = []
        for seg in raw_segments:
            txt = str(seg.get("text", "")).strip()
            if not txt:
                continue
            s = float(seg.get("start", 0.0)) + time_offset
            e = float(seg.get("end", seg.get("start", 0.0))) + time_offset
            result.append(TranscriptSegment(start=s, end=e, text=txt))
        return result

    plain_text = str(payload.get("text", "")).strip()
    if not plain_text:
        return []
    end_ts = chunk_end if chunk_end > time_offset else time_offset + 45.0
    return [TranscriptSegment(start=time_offset, end=end_ts, text=plain_text)]


async def _transcribe_via_openai_compatible(
    audio_path: Path,
    work_dir: Path,
    duration: float,
    provider: str,
    base_url: str,
    api_key: str,
    model: str,
    concurrency: int,
    proxy_url: str,
) -> list[TranscriptSegment]:
    if not api_key or not api_key.strip():
        raise RuntimeError(
            "该视频无可用字幕，需要云端语音转写，但尚未配置 ASR API Key。请在「设置 → 语音转写」中填写并拉取可用转写模型。"
        )
    if not base_url or not base_url.strip():
        raise RuntimeError("请先在「设置 → 语音转写」中填写有效的 ASR Base URL。")
    if not model or not model.strip():
        raise RuntimeError("尚未填写转写模型，请在「设置 → 语音转写」中点击「拉取当前可用模型」并选择后保存。")

    preset = DEFAULT_ASR_PROVIDERS.get(provider, {})
    supports_verbose = bool(preset.get("supports_verbose_json", True))
    file_size = audio_path.stat().st_size if audio_path.exists() else 0

    # If provider supports verbose_json and file is small enough, transcribe in one shot
    if supports_verbose and file_size <= _MAX_SINGLE_UPLOAD_BYTES and duration <= 1200:
        return await _transcribe_openai_chunk(
            audio_path=audio_path,
            base_url=base_url,
            api_key=api_key,
            model=model,
            supports_verbose_json=True,
            proxy_url=proxy_url,
            time_offset=0.0,
            chunk_end=duration,
        )

    # Otherwise slice into ~45s smart chunks (silencedetect or 1s overlap) with bounded concurrency (3~5)
    safe_concurrency = max(1, min(5, int(concurrency or 4)))
    chunks: list[AudioChunk] = await asyncio.to_thread(
        split_audio_smart,
        audio_path,
        work_dir / "asr_chunks",
        45.0,
        1.0,
        duration,
    )
    if not chunks:
        raise RuntimeError("音频切片失败，无法进行语音转写。")

    sem = asyncio.Semaphore(safe_concurrency)

    async def _worker(chunk: AudioChunk) -> tuple[int, list[TranscriptSegment]]:
        async with sem:
            segs = await _transcribe_openai_chunk(
                audio_path=chunk.path,
                base_url=base_url,
                api_key=api_key,
                model=model,
                supports_verbose_json=supports_verbose,
                proxy_url=proxy_url,
                time_offset=chunk.start,
                chunk_end=chunk.end,
            )
            return chunk.index, segs

    results = await asyncio.gather(*(_worker(c) for c in chunks))
    results.sort(key=lambda item: item[0])
    merged: list[TranscriptSegment] = []
    for _, segs in results:
        merged.extend(segs)
    return merged


async def _transcribe_via_bcut(audio_path: Path, proxy_url: str) -> list[TranscriptSegment]:
    """
    Experimental keyless ASR via Bcut (必剪).
    Disabled by default and only invoked when explicitly enabled by the user.
    """
    audio_bytes = await asyncio.to_thread(audio_path.read_bytes)
    size = len(audio_bytes)
    headers = {
        "User-Agent": DESKTOP_USER_AGENT,
        "Content-Type": "application/json",
    }
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(60.0),
        "headers": headers,
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            # 1. Request upload credentials
            req_resp = await client.post(
                f"{_BCUT_API_BASE}/resource/create",
                json={
                    "type": 2,
                    "name": audio_path.name,
                    "size": size,
                    "resource_file_type": audio_path.suffix.lstrip(".") or "mp3",
                    "model_id": "8",
                },
            )
            req_data = req_resp.json()
            if req_data.get("code") != 0:
                raise RuntimeError(f"必剪申请上传失败: {req_data.get('message', '未知错误')}")

            data = req_data["data"]
            in_boss_key = data["in_boss_key"]
            resource_id = data["resource_id"]
            upload_id = data["upload_id"]
            upload_urls = data["upload_urls"]
            per_size = int(data["per_size"])

            # 2. Upload parts
            etags: list[str] = []
            for idx, up_url in enumerate(upload_urls):
                chunk = audio_bytes[idx * per_size : (idx + 1) * per_size]
                put_resp = await client.put(
                    up_url,
                    content=chunk,
                    headers={"User-Agent": DESKTOP_USER_AGENT},
                )
                put_resp.raise_for_status()
                etags.append(put_resp.headers.get("ETag", "").strip('"'))

            # 3. Commit upload
            commit_resp = await client.post(
                f"{_BCUT_API_BASE}/resource/create/complete",
                json={
                    "in_boss_key": in_boss_key,
                    "resource_id": resource_id,
                    "etags": ",".join(etags),
                    "upload_id": upload_id,
                    "model_id": "8",
                },
            )
            commit_data = commit_resp.json()
            if commit_data.get("code") != 0:
                raise RuntimeError(f"必剪提交上传失败: {commit_data.get('message', '未知错误')}")
            download_url = commit_data["data"]["download_url"]

            # 4. Create ASR task
            task_resp = await client.post(
                f"{_BCUT_API_BASE}/task",
                json={"resource": download_url, "model_id": "8"},
            )
            task_data = task_resp.json()
            if task_data.get("code") != 0:
                raise RuntimeError(f"必剪创建转写任务失败: {task_data.get('message', '未知错误')}")
            task_id = task_data["data"]["task_id"]

            # 5. Poll for completion
            for _ in range(90):
                await asyncio.sleep(2.0)
                poll_resp = await client.get(
                    f"{_BCUT_API_BASE}/task/result",
                    params={"model_id": "8", "task_id": task_id},
                )
                poll_data = poll_resp.json()
                if poll_data.get("code") != 0:
                    continue
                state = poll_data.get("data", {}).get("state")
                if state == 4:
                    import json

                    result_raw = json.loads(poll_data["data"]["result"])
                    utterances = result_raw.get("utterances") or []
                    return [
                        TranscriptSegment(
                            start=float(u.get("start_time", 0)) / 1000.0,
                            end=float(u.get("end_time", 0)) / 1000.0,
                            text=str(u.get("transcript", "")).strip(),
                        )
                        for u in utterances
                        if str(u.get("transcript", "")).strip()
                    ]
                if state == 3:
                    raise RuntimeError("必剪云端转写返回失败状态")
            raise RuntimeError("必剪云端转写轮询超时")
    except Exception as exc:
        raise RuntimeError(
            f"实验性必剪（Bcut）转写失败（非官方接口可能已波动或限流，建议改用硅基流动等正规 ASR）：{exc}"
        ) from exc


async def transcribe_audio(
    audio_path: Path,
    work_dir: Path,
    duration: float,
    settings: dict[str, Any],
) -> tuple[str, list[TranscriptSegment]]:
    """Dispatch audio transcription according to configured ASR provider."""
    provider = str(settings.get("asr_provider") or "siliconflow")
    proxy_url = str(settings.get("proxy_url") or "")

    if provider == "bcut":
        if not settings.get("bcut_experimental_enabled", False):
            raise RuntimeError(
                "必剪（Bcut）为默认关闭的实验性选项。请先在「设置 → 语音转写」中阅读风险提示并手动开启，或切换为硅基流动 / 自定义兼容 ASR。"
            )
        segments = await _transcribe_via_bcut(audio_path, proxy_url=proxy_url)
        return "asr_bcut", segments

    api_key = str(settings.get("asr_api_key") or "")
    base_url = str(settings.get("asr_base_url") or "")
    model = str(settings.get("asr_model") or "")
    concurrency = int(settings.get("asr_concurrency") or 4)

    segments = await _transcribe_via_openai_compatible(
        audio_path=audio_path,
        work_dir=work_dir,
        duration=duration,
        provider=provider,
        base_url=base_url,
        api_key=api_key,
        model=model,
        concurrency=concurrency,
        proxy_url=proxy_url,
    )
    return f"asr_{provider}", segments


_ASR_POSITIVE_KEYWORDS = (
    "sensevoice",
    "telespeech",
    "asr",
    "whisper",
    "paraformer",
    "transcrib",
    "stt",
    "speech-to-text",
)
_ASR_EXCLUDE_KEYWORDS = (
    "tts",
    "cosyvoice",
    "fish-speech",
    "indextts",
    "moss-ttsd",
    "text-to-speech",
    "embed",
    "rerank",
)


def filter_and_rank_asr_models(raw_items: list[Any], strict_keyword: bool = True) -> tuple[list[str], str]:
    """Filter for speech-to-text (ASR) models and rank recommended model first."""
    ids: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        mid = str(item.get("id") if isinstance(item, dict) else item or "").strip()
        if mid and mid not in seen:
            seen.add(mid)
            ids.append(mid)

    filtered: list[str] = []
    for mid in ids:
        low = mid.lower()
        if any(ex in low for ex in _ASR_EXCLUDE_KEYWORDS):
            continue
        if not strict_keyword or any(kw in low for kw in _ASR_POSITIVE_KEYWORDS):
            filtered.append(mid)

    if not filtered and not strict_keyword:
        filtered = ids

    def _asr_rank(mid: str) -> tuple[int, str]:
        low = mid.lower()
        if "sensevoice" in low:
            return (4, mid)
        if "telespeech" in low:
            return (3, mid)
        if "whisper" in low and "turbo" in low:
            return (3, mid)
        if "asr" in low or "whisper" in low or "paraformer" in low:
            return (2, mid)
        return (1, mid)

    filtered.sort(key=_asr_rank, reverse=True)
    recommended = filtered[0] if filtered else ""
    return filtered, recommended


async def fetch_available_asr_models(
    base_url: str,
    api_key: str,
    provider: str = "",
    proxy_url: str = "",
) -> dict[str, Any]:
    """Fetch available speech-to-text (ASR) models from SiliconFlow or OpenAI-compatible /models."""
    if not api_key or not api_key.strip():
        raise RuntimeError("请先输入或保存 ASR API Key 后再拉取可用转写模型。")
    if not base_url or not base_url.strip():
        raise RuntimeError("ASR Base URL 不能为空。")

    base = base_url.rstrip("/")
    is_siliconflow = provider == "siliconflow" or "siliconflow" in base.lower()
    headers = {"Authorization": f"Bearer {api_key.strip()}"}
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(20.0),
        "headers": headers,
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        client_kwargs["proxy"] = proxy_url.strip()

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            # SiliconFlow supports exact query filters: ?type=audio&sub_type=speech-to-text
            if is_siliconflow:
                candidates_urls = [
                    (f"{base}/models?type=audio&sub_type=speech-to-text", False),
                    (f"{base}/models?type=audio", True),
                    (f"{base}/models", True),
                ]
            else:
                candidates_urls = [(f"{base}/models", True)]

            last_err = ""
            for url, strict_kw in candidates_urls:
                resp = await client.get(url)
                if resp.status_code in (404, 405):
                    last_err = "该接口暂不支持通过 /models 拉取列表，请手动填写转写模型名称。"
                    continue
                if resp.status_code >= 400:
                    safe_err = redact_sensitive(resp.text[:300], [api_key])
                    raise RuntimeError(f"拉取转写模型失败 (HTTP {resp.status_code}): {safe_err}")
                data = resp.json()
                raw_items = data.get("data") if isinstance(data, dict) else data
                if not isinstance(raw_items, list):
                    continue
                models, recommended = filter_and_rank_asr_models(raw_items, strict_keyword=strict_kw)
                if models:
                    return {"models": models, "recommended": recommended}

            if last_err:
                raise RuntimeError(last_err)
            return {"models": [], "recommended": ""}
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"拉取转写模型异常: {redact_sensitive(str(exc), [api_key])}") from exc

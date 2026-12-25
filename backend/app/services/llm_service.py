from __future__ import annotations

import inspect
import json
import logging
import re
from typing import Any, AsyncIterator, Awaitable, Callable

import httpx

from app.services.downloader import TranscriptSegment
from app.services.prompt_templates import (
    build_chunk_summary_prompts,
    build_summary_prompts,
    format_seconds_mmss,
)
from app.utils.security import redact_sensitive

logger = logging.getLogger(__name__)

_COMPLETE_THINK_RE = re.compile(r"<think\b[^>]*>.*?</think\s*>", re.IGNORECASE | re.DOTALL)
_UNCLOSED_THINK_RE = re.compile(r"<think\b[^>]*>.*\Z", re.IGNORECASE | re.DOTALL)
_WRAP_FENCE_START_RE = re.compile(r"^\s*```(?:markdown|md)?\s*\r?\n", re.IGNORECASE)
_WRAP_FENCE_END_RE = re.compile(r"\r?\n```\s*$")

_OPEN_TAG = "<think>"
_CLOSE_TAG = "</think>"


def strip_think_tags(text: str) -> str:
    """Remove complete or unclosed <think>...</think> blocks from non-streaming LLM output."""
    if not text:
        return ""
    cleaned = _COMPLETE_THINK_RE.sub("", text)
    cleaned = _UNCLOSED_THINK_RE.sub("", cleaned)
    cleaned = cleaned.strip()
    # Unwrap accidental outer ```markdown ... ``` fence
    if _WRAP_FENCE_START_RE.match(cleaned) and _WRAP_FENCE_END_RE.search(cleaned):
        cleaned = _WRAP_FENCE_START_RE.sub("", cleaned, count=1)
        cleaned = _WRAP_FENCE_END_RE.sub("", cleaned, count=1).strip()
    return cleaned


def _longest_tag_prefix_suffix(buffer_lower: str, tag: str) -> int:
    """Return length of the longest suffix of buffer_lower that is a strict prefix of tag."""
    max_len = min(len(buffer_lower), len(tag) - 1)
    for length in range(max_len, 0, -1):
        if buffer_lower.endswith(tag[:length]):
            return length
    return 0


class ThinkTagStreamFilter:
    """
    Stateful streaming filter that removes <think>...</think> blocks even when
    opening/closing tags are split across arbitrary SSE chunks (e.g. '<thi' + 'nk>').
    """

    def __init__(self) -> None:
        self._in_think = False
        self._buffer = ""
        self._has_emitted_content = False

    def feed(self, chunk: str) -> str:
        if not chunk:
            return ""
        self._buffer += chunk
        output_parts: list[str] = []

        while self._buffer:
            lower = self._buffer.lower()
            if not self._in_think:
                idx = lower.find(_OPEN_TAG)
                if idx != -1:
                    before = self._buffer[:idx]
                    if before:
                        output_parts.append(before)
                    self._buffer = self._buffer[idx + len(_OPEN_TAG) :]
                    self._in_think = True
                    continue

                # Hold back any trailing partial prefix of '<think>'
                hold = _longest_tag_prefix_suffix(lower, _OPEN_TAG)
                if hold > 0:
                    safe = self._buffer[:-hold]
                    if safe:
                        output_parts.append(safe)
                    self._buffer = self._buffer[-hold:]
                else:
                    output_parts.append(self._buffer)
                    self._buffer = ""
                break
            else:
                idx = lower.find(_CLOSE_TAG)
                if idx != -1:
                    # Discard everything inside <think>...</think>
                    self._buffer = self._buffer[idx + len(_CLOSE_TAG) :]
                    self._in_think = False
                    continue

                # Keep only a possible partial prefix of '</think>'
                hold = _longest_tag_prefix_suffix(lower, _CLOSE_TAG)
                self._buffer = self._buffer[-hold:] if hold > 0 else ""
                break

        emitted = "".join(output_parts)
        if not self._has_emitted_content:
            emitted = emitted.lstrip("\r\n")
            if emitted:
                self._has_emitted_content = True
        return emitted

    def finish(self) -> str:
        if self._in_think:
            # Unclosed <think> block: drop buffered reasoning cleanly
            self._buffer = ""
            return ""
        remaining = self._buffer
        self._buffer = ""
        if not self._has_emitted_content:
            remaining = remaining.lstrip("\r\n")
            if remaining:
                self._has_emitted_content = True
        return remaining


def format_transcript_for_llm(segments: list[TranscriptSegment | dict[str, Any]]) -> str:
    lines: list[str] = []
    for seg in segments:
        if isinstance(seg, TranscriptSegment):
            start = seg.start
            text = seg.text.strip()
        else:
            start = float(seg.get("start", 0.0))
            text = str(seg.get("text", "")).strip()
        if not text:
            continue
        lines.append(f"[{format_seconds_mmss(start)}] {text}")
    return "\n".join(lines)


def _split_text_into_chunks(text: str, max_chars: int = 16000) -> list[str]:
    if len(text) <= max_chars:
        return [text]
    chunks: list[str] = []
    current_lines: list[str] = []
    current_len = 0
    for line in text.splitlines():
        line_len = len(line) + 1
        if current_len + line_len > max_chars and current_lines:
            chunks.append("\n".join(current_lines))
            current_lines = [line]
            current_len = line_len
        else:
            current_lines.append(line)
            current_len += line_len
    if current_lines:
        chunks.append("\n".join(current_lines))
    return chunks


def _build_http_client_kwargs(api_key: str, proxy_url: str, timeout: float = 300.0) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(timeout),
        "headers": {
            "Authorization": f"Bearer {api_key.strip()}",
            "Content-Type": "application/json",
        },
        "follow_redirects": True,
    }
    if proxy_url and proxy_url.strip():
        kwargs["proxy"] = proxy_url.strip()
    return kwargs


async def _single_chat_request(
    client: httpx.AsyncClient,
    endpoint: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float | None,
    max_tokens: int | None,
) -> tuple[str, str]:
    payload: dict[str, Any] = {
        "model": model.strip(),
        "messages": messages,
        "stream": False,
    }
    if max_tokens is not None and max_tokens > 0:
        payload["max_tokens"] = max_tokens
    # Reasoning models (e.g. deepseek-reasoner) may reject or ignore temperature
    if temperature is not None and "reasoner" not in model.lower() and "thinking" not in model.lower():
        payload["temperature"] = temperature

    resp = await client.post(endpoint, json=payload)
    if resp.status_code == 400:
        # Gracefully fall back if provider rejects temperature or high max_tokens
        retried = False
        err_low = resp.text.lower()
        if "temperature" in payload and "temperature" in err_low:
            payload.pop("temperature", None)
            retried = True
        if "max_tokens" in payload and ("max_tokens" in err_low or "token" in err_low):
            payload.pop("max_tokens", None)
            retried = True
        if not retried and "temperature" in payload:
            payload.pop("temperature", None)
            retried = True
        if retried:
            resp = await client.post(endpoint, json=payload)

    if resp.status_code >= 400:
        if "modelnotopen" in resp.text.lower() or "has not activated" in resp.text.lower():
            raise RuntimeError(
                f"模型「{model.strip()}」尚未在你的火山方舟账号中开通服务。请先前往火山方舟控制台「开通管理」开通该模型，或点击「拉取当前可用模型」改选你已开通的模型。"
            )
        safe_err = redact_sensitive(resp.text[:350], [api_key])
        raise RuntimeError(f"LLM 请求失败 (HTTP {resp.status_code}): {safe_err}")

    data = resp.json()
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("LLM 返回内容为空，请检查模型配置或账户额度。")

    choice = choices[0]
    message = choice.get("message") or {}
    finish_reason = str(choice.get("finish_reason") or "")
    # Explicitly read only `content` and ignore `reasoning_content`
    raw_content = message.get("content") or ""
    return strip_think_tags(str(raw_content)), finish_reason


async def _chat_completion(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    proxy_url: str = "",
    temperature: float | None = 0.3,
    max_tokens: int | None = 8192,
    allow_continue: bool = True,
    max_continuations: int = 2,
) -> str:
    if not api_key or not api_key.strip():
        raise RuntimeError("尚未配置大语言模型 API Key，请先在右上角「设置」中完成配置。")
    if not base_url or not base_url.strip():
        raise RuntimeError("大语言模型 Base URL 不能为空，请在「设置」中检查。")
    if not model or not model.strip():
        raise RuntimeError("请先在「设置」中填写模型名称或火山方舟接入点 ID（如 ep-...）。")

    endpoint = base_url.rstrip("/") + "/chat/completions"

    try:
        async with httpx.AsyncClient(**_build_http_client_kwargs(api_key, proxy_url)) as client:
            content, finish_reason = await _single_chat_request(
                client=client,
                endpoint=endpoint,
                api_key=api_key,
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
            )

            accumulated = content
            continuations = 0
            while (
                allow_continue
                and finish_reason == "length"
                and accumulated.strip()
                and continuations < max_continuations
            ):
                continuations += 1
                logger.info(
                    "LLM output truncated with finish_reason=length; requesting continuation %d/%d",
                    continuations,
                    max_continuations,
                )
                cont_messages = [
                    *messages,
                    {"role": "assistant", "content": accumulated},
                    {
                        "role": "user",
                        "content": (
                            "上一段输出因长度限制被截断了。请紧接上文最后一个字或标点继续输出剩余内容，"
                            "保持原有 Markdown 格式、标题层级和列表序号衔接，不要重复已输出的部分，也不要添加任何开场白。"
                        ),
                    },
                ]
                next_part, finish_reason = await _single_chat_request(
                    client=client,
                    endpoint=endpoint,
                    api_key=api_key,
                    model=model,
                    messages=cont_messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
                if not next_part.strip():
                    break
                needs_block_break = bool(
                    re.match(r"^(?:#{1,6}\s|[-*]\s|>\s|\||\d+\.\s)", next_part.lstrip())
                )
                if needs_block_break and not accumulated.endswith("\n"):
                    accumulated = accumulated + "\n\n" + next_part.lstrip()
                else:
                    accumulated = accumulated + next_part

            return accumulated
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"LLM 调用异常: {redact_sensitive(str(exc), [api_key])}") from exc


async def _maybe_await(cb: Callable[..., Any] | None, *args: Any) -> None:
    if cb is None:
        return
    res = cb(*args)
    if inspect.isawaitable(res):
        await res


async def _single_chat_stream_request(
    client: httpx.AsyncClient,
    endpoint: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float | None,
    max_tokens: int | None,
    on_delta: Callable[[str], Awaitable[None] | None] | None = None,
    on_thinking: Callable[[], Awaitable[None] | None] | None = None,
) -> tuple[str, str]:
    """Stream a single OpenAI-compatible chat completion, filtering reasoning_content and <think> tags."""
    payload: dict[str, Any] = {
        "model": model.strip(),
        "messages": messages,
        "stream": True,
    }
    if max_tokens is not None and max_tokens > 0:
        payload["max_tokens"] = max_tokens
    if temperature is not None and "reasoner" not in model.lower() and "thinking" not in model.lower():
        payload["temperature"] = temperature

    async def _attempt(body_payload: dict[str, Any]) -> tuple[int, str, str, str]:
        think_filter = ThinkTagStreamFilter()
        collected: list[str] = []
        finish_reason = ""
        notified_thinking = False

        async with client.stream("POST", endpoint, json=body_payload) as resp:
            if resp.status_code >= 400:
                err_bytes = await resp.aread()
                return resp.status_code, err_bytes.decode("utf-8", errors="replace"), "", ""

            async for line in resp.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk_json = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                choices = chunk_json.get("choices") or []
                if not choices:
                    continue
                choice = choices[0]
                if choice.get("finish_reason"):
                    finish_reason = str(choice.get("finish_reason"))
                delta = choice.get("delta") or {}

                # Track reasoning_content only to notify UI that model is thinking; never emit it
                if delta.get("reasoning_content") and not notified_thinking and not collected:
                    notified_thinking = True
                    await _maybe_await(on_thinking)

                content_piece = delta.get("content")
                if not content_piece:
                    continue
                cleaned = think_filter.feed(str(content_piece))
                if cleaned:
                    collected.append(cleaned)
                    await _maybe_await(on_delta, cleaned)

            tail = think_filter.finish()
            if tail:
                collected.append(tail)
                await _maybe_await(on_delta, tail)

        return 200, "", "".join(collected), finish_reason

    status_code, err_text, text, finish_reason = await _attempt(payload)
    if status_code == 400:
        retried = False
        err_low = err_text.lower()
        if "temperature" in payload and "temperature" in err_low:
            payload.pop("temperature", None)
            retried = True
        if "max_tokens" in payload and ("max_tokens" in err_low or "token" in err_low):
            payload.pop("max_tokens", None)
            retried = True
        if not retried and "temperature" in payload:
            payload.pop("temperature", None)
            retried = True
        if retried:
            status_code, err_text, text, finish_reason = await _attempt(payload)

    if status_code >= 400:
        if "modelnotopen" in err_text.lower() or "has not activated" in err_text.lower():
            raise RuntimeError(
                f"模型「{model.strip()}」尚未在你的火山方舟账号中开通服务。请先前往火山方舟控制台「开通管理」开通该模型，或点击「拉取当前可用模型」改选你已开通的模型。"
            )
        safe_err = redact_sensitive(err_text[:350], [api_key])
        raise RuntimeError(f"LLM 请求失败 (HTTP {status_code}): {safe_err}")

    return strip_think_tags(text), finish_reason


async def _chat_completion_stream(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    proxy_url: str = "",
    temperature: float | None = 0.3,
    max_tokens: int | None = 8192,
    allow_continue: bool = True,
    max_continuations: int = 2,
    on_delta: Callable[[str], Awaitable[None] | None] | None = None,
    on_thinking: Callable[[], Awaitable[None] | None] | None = None,
) -> str:
    if not api_key or not api_key.strip():
        raise RuntimeError("尚未配置大语言模型 API Key，请先在右上角「设置」中完成配置。")
    if not base_url or not base_url.strip():
        raise RuntimeError("大语言模型 Base URL 不能为空，请在「设置」中检查。")
    if not model or not model.strip():
        raise RuntimeError("请先在「设置」中填写模型名称或火山方舟接入点 ID（如 ep-...）。")

    endpoint = base_url.rstrip("/") + "/chat/completions"

    try:
        async with httpx.AsyncClient(**_build_http_client_kwargs(api_key, proxy_url)) as client:
            content, finish_reason = await _single_chat_stream_request(
                client=client,
                endpoint=endpoint,
                api_key=api_key,
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
                on_delta=on_delta,
                on_thinking=on_thinking,
            )

            accumulated = content
            continuations = 0
            while (
                allow_continue
                and finish_reason == "length"
                and accumulated.strip()
                and continuations < max_continuations
            ):
                continuations += 1
                logger.info(
                    "Streaming LLM output truncated with finish_reason=length; requesting continuation %d/%d",
                    continuations,
                    max_continuations,
                )
                cont_messages = [
                    *messages,
                    {"role": "assistant", "content": accumulated},
                    {
                        "role": "user",
                        "content": (
                            "上一段输出因长度限制被截断了。请紧接上文最后一个字或标点继续输出剩余内容，"
                            "保持原有 Markdown 格式、标题层级和列表序号衔接，不要重复已输出的部分，也不要添加任何开场白。"
                        ),
                    },
                ]
                first_piece_checked = False
                inserted_break = False

                async def _cont_delta(piece: str) -> None:
                    nonlocal first_piece_checked, inserted_break
                    if not first_piece_checked and piece.strip():
                        first_piece_checked = True
                        needs_block_break = bool(
                            re.match(r"^(?:#{1,6}\s|[-*]\s|>\s|\||\d+\.\s)", piece.lstrip())
                        )
                        if needs_block_break and not accumulated.endswith("\n"):
                            inserted_break = True
                            await _maybe_await(on_delta, "\n\n" + piece.lstrip())
                            return
                    await _maybe_await(on_delta, piece)

                next_part, finish_reason = await _single_chat_stream_request(
                    client=client,
                    endpoint=endpoint,
                    api_key=api_key,
                    model=model,
                    messages=cont_messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    on_delta=_cont_delta,
                    on_thinking=None,
                )
                if not next_part.strip():
                    break
                if inserted_break:
                    accumulated = accumulated + "\n\n" + next_part.lstrip()
                else:
                    needs_block_break = bool(
                        re.match(r"^(?:#{1,6}\s|[-*]\s|>\s|\||\d+\.\s)", next_part.lstrip())
                    )
                    if needs_block_break and not accumulated.endswith("\n"):
                        accumulated = accumulated + "\n\n" + next_part.lstrip()
                    else:
                        accumulated = accumulated + next_part

            return accumulated
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"LLM 调用异常: {redact_sensitive(str(exc), [api_key])}") from exc


async def generate_video_summary(
    title: str,
    author: str,
    platform: str,
    duration: float,
    segments: list[TranscriptSegment],
    style: str,
    custom_prompt: str,
    enable_timestamps: bool,
    enable_screenshots: bool,
    settings: dict[str, Any],
    available_screenshot_labels: list[str] | None = None,
    on_delta: Callable[[str], Awaitable[None] | None] | None = None,
    on_thinking: Callable[[], Awaitable[None] | None] | None = None,
    on_chunk_progress: Callable[[int, int], Awaitable[None] | None] | None = None,
) -> str:
    base_url = str(settings.get("llm_base_url") or "")
    api_key = str(settings.get("llm_api_key") or "")
    model = str(settings.get("llm_model") or "")
    proxy_url = str(settings.get("proxy_url") or "")
    max_screenshots = int(settings.get("max_screenshots") or 6)

    transcript_text = format_transcript_for_llm(segments)
    if not transcript_text.strip():
        raise RuntimeError("转写文本为空，无法生成视频总结。")

    # Chunk long transcripts before final synthesis
    chunks = _split_text_into_chunks(transcript_text, max_chars=16000)
    if len(chunks) > 1:
        logger.info("Transcript length %d split into %d chunks for hierarchical summary", len(transcript_text), len(chunks))
        partial_notes: list[str] = []
        for idx, chunk_text in enumerate(chunks, start=1):
            await _maybe_await(on_chunk_progress, idx, len(chunks))
            sys_p, usr_p = build_chunk_summary_prompts(title, idx, len(chunks), chunk_text)
            part = await _chat_completion(
                base_url=base_url,
                api_key=api_key,
                model=model,
                messages=[
                    {"role": "system", "content": sys_p},
                    {"role": "user", "content": usr_p},
                ],
                proxy_url=proxy_url,
            )
            partial_notes.append(f"### 分段 {idx} 提炼\n{part}")
        synthesis_input = "\n\n".join(partial_notes)
    else:
        synthesis_input = transcript_text

    sys_prompt, user_prompt = build_summary_prompts(
        title=title,
        author=author,
        platform=platform,
        duration=duration,
        transcript_text=synthesis_input,
        style=style,
        custom_prompt=custom_prompt,
        enable_timestamps=enable_timestamps,
        enable_screenshots=enable_screenshots,
        max_screenshots=max_screenshots,
        available_screenshot_labels=available_screenshot_labels,
    )

    if on_delta is not None or on_thinking is not None:
        return await _chat_completion_stream(
            base_url=base_url,
            api_key=api_key,
            model=model,
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_prompt},
            ],
            proxy_url=proxy_url,
            on_delta=on_delta,
            on_thinking=on_thinking,
        )

    return await _chat_completion(
        base_url=base_url,
        api_key=api_key,
        model=model,
        messages=[
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ],
        proxy_url=proxy_url,
    )


async def stream_video_chat(
    task: dict[str, Any],
    history: list[dict[str, Any]],
    user_question: str,
    settings: dict[str, Any],
) -> AsyncIterator[str]:
    """Stream answers about a summarized video while filtering reasoning_content and <think> tags."""
    base_url = str(settings.get("llm_base_url") or "")
    api_key = str(settings.get("llm_api_key") or "")
    model = str(settings.get("llm_model") or "")
    proxy_url = str(settings.get("proxy_url") or "")

    if not api_key or not api_key.strip():
        raise RuntimeError("尚未配置大语言模型 API Key，请先在「设置」中填写。")

    transcript_text = format_transcript_for_llm(task.get("transcript") or [])
    if len(transcript_text) > 24000:
        # Keep head + tail if transcript is extremely long so context remains bounded
        transcript_text = (
            transcript_text[:18000]
            + "\n\n...[中间部分因长度限制已省略]...\n\n"
            + transcript_text[-5000:]
        )

    note_md = str(task.get("markdown") or "")
    if len(note_md) > 8000:
        note_md = note_md[:8000] + "\n...[已截断]"

    system_content = (
        "你是一位围绕当前视频内容解答疑问的 AI 助手。\n"
        "请优先依据下方提供的视频字幕/转写原文和总结笔记准确回答用户问题；"
        "如果涉及具体内容，请尽量注明对应的视频时间点（如 [03:15]）；"
        "如果视频中未提及相关内容，请诚实说明，不要臆造。\n"
        "直接输出清晰回答，不要输出思考过程标签。\n\n"
        f"【视频标题】{task.get('title') or '未知'}\n"
        f"【作者】{task.get('author') or '未知'}\n"
        f"【平台】{task.get('platform') or '未知'}\n\n"
        f"【已生成的视频笔记】\n{note_md}\n\n"
        f"【带时间戳的视频转写原文】\n{transcript_text}"
    )

    messages: list[dict[str, str]] = [{"role": "system", "content": system_content}]
    for msg in history[-12:]:
        role = msg.get("role")
        if role in {"user", "assistant"}:
            messages.append({"role": role, "content": str(msg.get("content") or "")})
    messages.append({"role": "user", "content": user_question})

    endpoint = base_url.rstrip("/") + "/chat/completions"
    payload: dict[str, Any] = {
        "model": model.strip(),
        "messages": messages,
        "stream": True,
    }
    if "reasoner" not in model.lower() and "thinking" not in model.lower():
        payload["temperature"] = 0.4

    think_filter = ThinkTagStreamFilter()

    async with httpx.AsyncClient(**_build_http_client_kwargs(api_key, proxy_url, timeout=180.0)) as client:
        async with client.stream("POST", endpoint, json=payload) as resp:
            if resp.status_code >= 400:
                body = await resp.aread()
                safe_err = redact_sensitive(body.decode("utf-8", errors="replace")[:350], [api_key])
                raise RuntimeError(f"AI 追问请求失败 (HTTP {resp.status_code}): {safe_err}")

            async for line in resp.aiter_lines():
                if not line:
                    continue
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk_json = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                choices = chunk_json.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                # Explicitly ignore delta.get("reasoning_content")
                content_piece = delta.get("content")
                if not content_piece:
                    continue
                cleaned_piece = think_filter.feed(str(content_piece))
                if cleaned_piece:
                    yield cleaned_piece

    tail = think_filter.finish()
    if tail:
        yield tail


async def test_llm_connection(
    base_url: str,
    api_key: str,
    model: str,
    proxy_url: str = "",
) -> dict[str, Any]:
    reply = await _chat_completion(
        base_url=base_url,
        api_key=api_key,
        model=model,
        messages=[{"role": "user", "content": "请回复 OK"}],
        proxy_url=proxy_url,
        temperature=0.0,
        max_tokens=32,
        allow_continue=False,
    )
    return {"ok": True, "reply": reply[:80]}


_NON_CHAT_MODEL_KEYWORDS = (
    "embed",
    "rerank",
    "seedream",
    "seedance",
    "seededit",
    "tts",
    "asr",
    "whisper",
    "speech",
    "audio",
    "dall-e",
    "flux",
    "moderation",
    "realtime",
    "transcrib",
    "image-gen",
    "video-gen",
    "ocr",
)
_MODEL_DATE_RE = re.compile(r"(?<!\d)(2\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?!\d)")
_MODEL_VER_RE = re.compile(r"(?:^|[-_v])(\d+)[.-](\d+)(?:$|[-_])")


def filter_and_rank_chat_models(
    raw_items: list[Any],
    provider: str = "",
) -> tuple[list[str], str, int]:
    """
    Filter out non-chat models (embedding, image/video gen, TTS/ASR, inactive entries, etc.)
    and rank remaining chat models with provider affinity so the most suitable recent model is recommended first.
    Returns (sorted_chat_models, recommended_model, filtered_out_count).
    """
    entries: list[tuple[str, int, dict[str, Any]]] = []
    seen: set[str] = set()
    for item in raw_items:
        if isinstance(item, dict):
            mid = str(item.get("id") or "").strip()
            created = int(item.get("created") or 0) if str(item.get("created") or "").isdigit() else 0
            meta = item
        else:
            mid = str(item or "").strip()
            created = 0
            meta = {}
        if mid and mid not in seen:
            seen.add(mid)
            entries.append((mid, created, meta))

    chat_entries: list[tuple[str, int]] = []
    filtered_out = 0
    for mid, created, meta in entries:
        low = mid.lower()
        status_val = str(meta.get("status") or "").lower()
        domain_val = str(meta.get("domain") or "").lower()
        task_types = meta.get("task_type")

        is_inactive = status_val in {"inactive", "disabled", "retired", "shutdown", "offline"}
        is_non_chat_domain = bool(
            domain_val and any(k in domain_val for k in ("image", "video", "embed", "audio", "speech", "tts", "asr"))
        )
        is_non_chat_task = isinstance(task_types, list) and len(task_types) > 0 and not any(
            any(tk in str(t).lower() for tk in ("text", "chat", "completion", "llm")) for t in task_types
        )

        if (
            is_inactive
            or is_non_chat_domain
            or is_non_chat_task
            or any(kw in low for kw in _NON_CHAT_MODEL_KEYWORDS)
        ):
            filtered_out += 1
            continue
        chat_entries.append((mid, created))

    # Fallback if everything was filtered
    if not chat_entries and entries:
        chat_entries = [(mid, created) for mid, created, _ in entries]
        filtered_out = 0

    prov = (provider or "").lower()

    def _rank_key(entry: tuple[str, int]) -> tuple[int, int, int, tuple[int, int], int, int, str]:
        mid, created = entry
        low = mid.lower()

        # Provider affinity: prefer native provider models (e.g. doubao/ep- on Volcengine Ark)
        if prov == "volcengine":
            affinity = 2 if (low.startswith("ep-") or "doubao" in low) else 0
        elif prov == "deepseek":
            affinity = 2 if "deepseek" in low else 0
        else:
            affinity = 0

        # Demote niche/specialized/deprecated models relative to general chat models
        if any(k in low for k in ("deprecated", "character", "roleplay", "code", "vision-exp")):
            niche_penalty = -1
        else:
            niche_penalty = 0

        # Prefer fast, high-value mainstream summarization models (flash / turbo / evolving / lite / chat)
        if any(k in low for k in ("flash", "turbo", "evolving")):
            tier = 3
        elif any(k in low for k in ("chat", "lite", "mini")):
            tier = 2
        elif "pro" in low or low.startswith("ep-"):
            tier = 1
        else:
            tier = 0

        ver_m = _MODEL_VER_RE.search(low)
        version = (int(ver_m.group(1)), int(ver_m.group(2))) if ver_m else (0, 0)

        date_m = _MODEL_DATE_RE.search(low)
        date_num = int(date_m.group(1)) if date_m else (999999 if "evolving" in low else 0)

        return (affinity, niche_penalty, tier, version, date_num, created, mid)

    chat_entries.sort(key=_rank_key, reverse=True)
    sorted_ids = [mid for mid, _ in chat_entries]
    recommended = sorted_ids[0] if sorted_ids else ""
    return sorted_ids, recommended, filtered_out


async def fetch_available_models(
    base_url: str,
    api_key: str,
    proxy_url: str = "",
    provider: str = "",
) -> dict[str, Any]:
    """Fetch available chat model IDs from OpenAI-compatible GET /models and pick a recommended model."""
    if not api_key or not api_key.strip():
        raise RuntimeError("请先输入或保存 API Key 后再拉取可用模型。")
    if not base_url or not base_url.strip():
        raise RuntimeError("Base URL 不能为空。")

    endpoint = base_url.rstrip("/") + "/models"
    try:
        async with httpx.AsyncClient(**_build_http_client_kwargs(api_key, proxy_url, timeout=20.0)) as client:
            resp = await client.get(endpoint)
            if resp.status_code in (404, 405):
                raise RuntimeError(
                    "该接口暂不支持通过 /models 自动拉取（例如部分火山方舟接入点需在控制台查看），请直接手动输入 Model ID 或接入点 ID。"
                )
            if resp.status_code >= 400:
                safe_err = redact_sensitive(resp.text[:300], [api_key])
                raise RuntimeError(f"拉取模型列表失败 (HTTP {resp.status_code}): {safe_err}")
            data = resp.json()
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"拉取模型列表异常: {redact_sensitive(str(exc), [api_key])}") from exc

    raw_items = data.get("data") if isinstance(data, dict) else data
    if not isinstance(raw_items, list):
        raise RuntimeError("接口返回格式异常，未包含模型列表。")

    models, recommended, filtered_out_count = filter_and_rank_chat_models(raw_items, provider=provider)
    return {
        "models": models,
        "recommended": recommended,
        "filtered_out_count": filtered_out_count,
    }

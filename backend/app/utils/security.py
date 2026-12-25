from __future__ import annotations

import logging
import re
from typing import Iterable

_SENSITIVE_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    # Bearer tokens
    (re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9._\-+/=]{6,}"), r"\1***REDACTED***"),
    # Common API key prefixes (OpenAI / DeepSeek / Groq / Volcengine / SiliconFlow)
    (re.compile(r"\b(sk-|gsk_|ark-)[A-Za-z0-9._\-]{6,}\b"), r"\1***REDACTED***"),
    # Cookie headers
    (re.compile(r"(?i)(cookie\s*:\s*)([^\r\n]+)"), r"\1***REDACTED***"),
    (re.compile(r"(?i)(set-cookie\s*:\s*)([^\r\n]+)"), r"\1***REDACTED***"),
    # Specific Bilibili / Douyin sensitive cookie pairs
    (
        re.compile(
            r"(?i)\b(SESSDATA|bili_jct|DedeUserID|DedeUserID__ckMd5|sessionid|sessionid_ss|sid_tt|ttwid|odin_tt|passport_csrf_token)=([^;\s\"'&]+)"
        ),
        r"\1=***REDACTED***",
    ),
    # Generic api_key / token / secret / authorization key=value or JSON fields
    (
        re.compile(
            r'(?i)("?(?:api[_-]?key|access[_-]?token|secret|authorization|x-api-key|cookie)"?\s*[:=]\s*"?)([^"\s,;}{]{6,})'
        ),
        r"\1***REDACTED***",
    ),
]


def redact_sensitive(text: str, extra_secrets: Iterable[str] = ()) -> str:
    """Redact API keys, cookies, and explicit secret values from logs or error messages."""
    if not text:
        return ""
    result = str(text)
    for secret in extra_secrets:
        if secret and len(secret.strip()) >= 6:
            result = result.replace(secret.strip(), "***REDACTED***")
    for pattern, replacement in _SENSITIVE_PATTERNS:
        result = pattern.sub(replacement, result)
    return result


def mask_secret_preview(value: str) -> str:
    """Return a safe masked preview for UI display."""
    cleaned = (value or "").strip()
    if not cleaned:
        return ""
    if len(cleaned) <= 8:
        return "*" * len(cleaned)
    return f"{cleaned[:4]}...{cleaned[-4:]}"


class RedactingFilter(logging.Filter):
    """Logging filter that strips API keys and cookies before logs are emitted."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
            redacted = redact_sensitive(rendered)
            record.msg = redacted
            record.args = ()
        except Exception:
            pass
        return True


def configure_logging() -> None:
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        )
    redacting_filter = RedactingFilter()
    for handler in root.handlers:
        if not any(isinstance(f, RedactingFilter) for f in handler.filters):
            handler.addFilter(redacting_filter)

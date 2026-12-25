from __future__ import annotations

from pathlib import Path
from typing import Any

HOST = "127.0.0.1"
PORT = 8483

BACKEND_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BACKEND_DIR / "data"
DB_PATH = DATA_DIR / "video_summary.db"
SCREENSHOTS_DIR = DATA_DIR / "screenshots"
TMP_DIR = DATA_DIR / "tmp"

ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]

DEFAULT_LLM_PROVIDERS: dict[str, dict[str, Any]] = {
    "deepseek": {
        "name": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "",
        "models": [],
    },
    "volcengine": {
        "name": "豆包火山方舟 (Volcengine Ark)",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "default_model": "",
        "models": [],
    },
}

DEFAULT_ASR_PROVIDERS: dict[str, dict[str, Any]] = {
    "siliconflow": {
        "name": "硅基流动 (SiliconFlow)",
        "base_url": "https://api.siliconflow.cn/v1",
        "default_model": "",
        "supports_verbose_json": False,
    },
    "custom": {
        "name": "自定义 OpenAI 兼容 ASR",
        "base_url": "",
        "default_model": "",
        "supports_verbose_json": True,
    },
    "bcut": {
        "name": "必剪云端转写（实验性免 Key）",
        "base_url": "",
        "default_model": "bcut",
        "supports_verbose_json": True,
        "experimental": True,
    },
}

DEFAULT_SETTINGS: dict[str, Any] = {
    "llm_provider": "deepseek",
    "llm_api_key": "",
    "llm_base_url": DEFAULT_LLM_PROVIDERS["deepseek"]["base_url"],
    "llm_model": DEFAULT_LLM_PROVIDERS["deepseek"]["default_model"],
    "llm_provider_configs": {
        key: {
            "api_key": "",
            "base_url": val["base_url"],
            "model": val["default_model"],
        }
        for key, val in DEFAULT_LLM_PROVIDERS.items()
    },
    "asr_provider": "siliconflow",
    "asr_api_key": "",
    "asr_base_url": DEFAULT_ASR_PROVIDERS["siliconflow"]["base_url"],
    "asr_model": DEFAULT_ASR_PROVIDERS["siliconflow"]["default_model"],
    "asr_concurrency": 4,
    "bcut_experimental_enabled": False,
    "bilibili_cookie": "",
    "douyin_cookie": "",
    "proxy_url": "",
    "default_video_quality": "480p",
    "default_summary_style": "auto",
    "max_screenshots": 6,
}


def ensure_data_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)

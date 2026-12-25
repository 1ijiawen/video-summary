from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel

from app.config import (
    DEFAULT_ASR_PROVIDERS,
    DEFAULT_LLM_PROVIDERS,
    SCREENSHOTS_DIR,
    TMP_DIR,
)
from app.db.database import get_all_settings, save_settings
from app.services.llm_service import fetch_available_models, test_llm_connection
from app.services.transcriber import fetch_available_asr_models
from app.utils.security import mask_secret_preview, redact_sensitive

router = APIRouter(prefix="/api", tags=["settings"])


class UpdateSettingsRequest(BaseModel):
    llm_provider: str | None = None
    llm_api_key: str | None = None
    clear_llm_api_key: bool = False
    llm_base_url: str | None = None
    llm_model: str | None = None

    asr_provider: str | None = None
    asr_api_key: str | None = None
    clear_asr_api_key: bool = False
    asr_base_url: str | None = None
    asr_model: str | None = None
    asr_concurrency: int | None = None
    bcut_experimental_enabled: bool | None = None

    bilibili_cookie: str | None = None
    clear_bilibili_cookie: bool = False
    douyin_cookie: str | None = None
    clear_douyin_cookie: bool = False

    proxy_url: str | None = None
    default_video_quality: Literal["480p", "720p", "1080p"] | None = None
    default_summary_style: str | None = None
    max_screenshots: int | None = None


class TestLLMRequest(BaseModel):
    provider: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    proxy_url: str | None = None


class FetchModelsRequest(BaseModel):
    provider: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    proxy_url: str | None = None


class ClearCacheRequest(BaseModel):
    scope: Literal["tmp", "all"] = "tmp"


_RETIRED_DEEPSEEK_MODELS = {"deepseek-chat", "deepseek-reasoner"}


def _sanitize_settings_for_client(raw: dict[str, Any]) -> dict[str, Any]:
    provider_configs_safe: dict[str, Any] = {}
    raw_cfgs = raw.get("llm_provider_configs") or {}
    for key, preset in DEFAULT_LLM_PROVIDERS.items():
        cfg = raw_cfgs.get(key) or {}
        api_k = str(cfg.get("api_key") or "")
        model_val = str(cfg.get("model") or "")
        if key == "deepseek" and model_val in _RETIRED_DEEPSEEK_MODELS:
            model_val = ""
        provider_configs_safe[key] = {
            "base_url": cfg.get("base_url") or preset.get("base_url", ""),
            "model": model_val,
            "has_api_key": bool(api_k),
            "api_key_masked": mask_secret_preview(api_k),
        }

    active_provider = str(raw.get("llm_provider") or "deepseek")
    if active_provider not in DEFAULT_LLM_PROVIDERS:
        active_provider = "deepseek"

    active_model = str(raw.get("llm_model") or "")
    if active_provider == "deepseek" and active_model in _RETIRED_DEEPSEEK_MODELS:
        active_model = ""

    llm_key = str(raw.get("llm_api_key") or "")
    asr_key = str(raw.get("asr_api_key") or "")
    bili_cookie = str(raw.get("bilibili_cookie") or "")
    dy_cookie = str(raw.get("douyin_cookie") or "")

    active_asr_provider = str(raw.get("asr_provider") or "siliconflow")
    if active_asr_provider not in DEFAULT_ASR_PROVIDERS:
        active_asr_provider = "siliconflow"

    return {
        "llm_provider": active_provider,
        "llm_base_url": raw.get("llm_base_url", ""),
        "llm_model": active_model,
        "has_llm_api_key": bool(llm_key),
        "llm_api_key_masked": mask_secret_preview(llm_key),
        "llm_provider_configs": provider_configs_safe,
        "asr_provider": active_asr_provider,
        "asr_base_url": raw.get("asr_base_url", ""),
        "asr_model": raw.get("asr_model", ""),
        "has_asr_api_key": bool(asr_key),
        "asr_api_key_masked": mask_secret_preview(asr_key),
        "asr_concurrency": int(raw.get("asr_concurrency", 4)),
        "bcut_experimental_enabled": bool(raw.get("bcut_experimental_enabled", False)),
        "has_bilibili_cookie": bool(bili_cookie),
        "bilibili_cookie_masked": mask_secret_preview(bili_cookie),
        "has_douyin_cookie": bool(dy_cookie),
        "douyin_cookie_masked": mask_secret_preview(dy_cookie),
        "proxy_url": raw.get("proxy_url", ""),
        "default_video_quality": raw.get("default_video_quality", "480p"),
        "default_summary_style": raw.get("default_summary_style", "detailed"),
        "max_screenshots": int(raw.get("max_screenshots", 6)),
        "presets": {
            "llm_providers": DEFAULT_LLM_PROVIDERS,
            "asr_providers": DEFAULT_ASR_PROVIDERS,
        },
    }


@router.get("/settings")
async def read_settings() -> dict[str, Any]:
    return {"settings": _sanitize_settings_for_client(get_all_settings())}


@router.put("/settings")
async def update_settings_endpoint(req: UpdateSettingsRequest) -> dict[str, Any]:
    current = get_all_settings()
    updates: dict[str, Any] = {}

    active_provider = req.llm_provider or str(current.get("llm_provider") or "deepseek")
    if active_provider not in DEFAULT_LLM_PROVIDERS:
        active_provider = "deepseek"
    provider_configs = {
        k: v for k, v in (current.get("llm_provider_configs") or {}).items() if k in DEFAULT_LLM_PROVIDERS
    }
    existing_p_cfg = dict(provider_configs.get(active_provider) or {})

    if req.llm_provider is not None:
        updates["llm_provider"] = active_provider

    # Resolve LLM API key for the active provider
    if req.clear_llm_api_key:
        new_llm_key = ""
    elif req.llm_api_key is not None and req.llm_api_key.strip():
        new_llm_key = req.llm_api_key.strip()
    elif req.llm_provider is not None and req.llm_provider != current.get("llm_provider"):
        new_llm_key = str(existing_p_cfg.get("api_key") or "")
    else:
        new_llm_key = str(current.get("llm_api_key") or "")

    new_llm_base = (
        req.llm_base_url.strip()
        if req.llm_base_url is not None
        else str(existing_p_cfg.get("base_url") or current.get("llm_base_url") or "")
    )
    new_llm_model = (
        req.llm_model.strip()
        if req.llm_model is not None
        else str(existing_p_cfg.get("model") or current.get("llm_model") or "")
    )

    updates["llm_api_key"] = new_llm_key
    updates["llm_base_url"] = new_llm_base
    updates["llm_model"] = new_llm_model
    provider_configs[active_provider] = {
        "api_key": new_llm_key,
        "base_url": new_llm_base,
        "model": new_llm_model,
    }
    updates["llm_provider_configs"] = provider_configs

    # ASR settings
    bcut_enabled = (
        req.bcut_experimental_enabled
        if req.bcut_experimental_enabled is not None
        else bool(current.get("bcut_experimental_enabled", False))
    )
    updates["bcut_experimental_enabled"] = bcut_enabled

    asr_provider = req.asr_provider if req.asr_provider is not None else str(current.get("asr_provider") or "siliconflow")
    if asr_provider not in DEFAULT_ASR_PROVIDERS or (asr_provider == "bcut" and not bcut_enabled):
        asr_provider = "siliconflow"
    updates["asr_provider"] = asr_provider

    if req.clear_asr_api_key:
        updates["asr_api_key"] = ""
    elif req.asr_api_key is not None and req.asr_api_key.strip():
        updates["asr_api_key"] = req.asr_api_key.strip()

    if req.asr_base_url is not None:
        updates["asr_base_url"] = req.asr_base_url.strip()
    if req.asr_model is not None:
        updates["asr_model"] = req.asr_model.strip()
    if req.asr_concurrency is not None:
        updates["asr_concurrency"] = max(1, min(5, int(req.asr_concurrency)))

    # Cookies
    if req.clear_bilibili_cookie:
        updates["bilibili_cookie"] = ""
    elif req.bilibili_cookie is not None and req.bilibili_cookie.strip():
        updates["bilibili_cookie"] = req.bilibili_cookie.strip()

    if req.clear_douyin_cookie:
        updates["douyin_cookie"] = ""
    elif req.douyin_cookie is not None and req.douyin_cookie.strip():
        updates["douyin_cookie"] = req.douyin_cookie.strip()

    # Misc
    if req.proxy_url is not None:
        updates["proxy_url"] = req.proxy_url.strip()
    if req.default_video_quality is not None:
        updates["default_video_quality"] = req.default_video_quality
    if req.default_summary_style is not None:
        updates["default_summary_style"] = req.default_summary_style
    if req.max_screenshots is not None:
        updates["max_screenshots"] = max(1, min(15, int(req.max_screenshots)))

    saved = save_settings(updates)
    return {"settings": _sanitize_settings_for_client(saved)}


def _resolve_provider_api_key(current: dict[str, Any], provider: str | None, override_key: str | None) -> str:
    if override_key and override_key.strip():
        return override_key.strip()
    if provider:
        cfg = (current.get("llm_provider_configs") or {}).get(provider) or {}
        if cfg.get("api_key"):
            return str(cfg["api_key"])
        if current.get("llm_provider") == provider:
            return str(current.get("llm_api_key") or "")
        return ""
    return str(current.get("llm_api_key") or "")


@router.post("/settings/test-llm")
async def test_llm_endpoint(req: TestLLMRequest) -> dict[str, Any]:
    current = get_all_settings()
    base_url = (req.base_url or "").strip() or str(current.get("llm_base_url") or "")
    api_key = _resolve_provider_api_key(current, req.provider, req.api_key)
    model = (req.model or "").strip() or str(current.get("llm_model") or "")
    proxy_url = req.proxy_url.strip() if req.proxy_url is not None else str(current.get("proxy_url") or "")

    try:
        result = await test_llm_connection(
            base_url=base_url,
            api_key=api_key,
            model=model,
            proxy_url=proxy_url,
        )
        return result
    except Exception as exc:
        safe_msg = redact_sensitive(str(exc), [api_key, proxy_url])
        return {"ok": False, "error": safe_msg}


@router.post("/settings/fetch-models")
async def fetch_models_endpoint(req: FetchModelsRequest) -> dict[str, Any]:
    current = get_all_settings()
    base_url = (req.base_url or "").strip() or str(current.get("llm_base_url") or "")
    api_key = _resolve_provider_api_key(current, req.provider, req.api_key)
    proxy_url = req.proxy_url.strip() if req.proxy_url is not None else str(current.get("proxy_url") or "")

    try:
        result = await fetch_available_models(
            base_url=base_url,
            api_key=api_key,
            proxy_url=proxy_url,
            provider=req.provider or str(current.get("llm_provider") or ""),
        )
        return {
            "ok": True,
            "models": result["models"],
            "recommended": result["recommended"],
            "filtered_out_count": result["filtered_out_count"],
        }
    except Exception as exc:
        safe_msg = redact_sensitive(str(exc), [api_key, proxy_url])
        return {"ok": False, "models": [], "recommended": "", "filtered_out_count": 0, "error": safe_msg}


@router.post("/settings/fetch-asr-models")
async def fetch_asr_models_endpoint(req: FetchModelsRequest) -> dict[str, Any]:
    current = get_all_settings()
    provider = req.provider or str(current.get("asr_provider") or "siliconflow")
    base_url = (req.base_url or "").strip() or str(current.get("asr_base_url") or "")
    if req.api_key and req.api_key.strip():
        api_key = req.api_key.strip()
    elif current.get("asr_provider") == provider:
        api_key = str(current.get("asr_api_key") or "")
    else:
        api_key = ""
    proxy_url = req.proxy_url.strip() if req.proxy_url is not None else str(current.get("proxy_url") or "")

    try:
        result = await fetch_available_asr_models(
            base_url=base_url,
            api_key=api_key,
            provider=provider,
            proxy_url=proxy_url,
        )
        return {
            "ok": True,
            "models": result["models"],
            "recommended": result["recommended"],
        }
    except Exception as exc:
        safe_msg = redact_sensitive(str(exc), [api_key, proxy_url])
        return {"ok": False, "models": [], "recommended": "", "error": safe_msg}


def _dir_stats(directory: Path) -> dict[str, int]:
    if not directory.exists():
        return {"bytes": 0, "files": 0}
    total_bytes = 0
    file_count = 0
    for item in directory.rglob("*"):
        if item.is_file():
            file_count += 1
            try:
                total_bytes += item.stat().st_size
            except OSError:
                pass
    return {"bytes": total_bytes, "files": file_count}


@router.get("/settings/cache")
async def get_cache_stats() -> dict[str, Any]:
    tmp_stats = _dir_stats(TMP_DIR)
    shot_stats = _dir_stats(SCREENSHOTS_DIR)
    return {
        "tmp": tmp_stats,
        "screenshots": shot_stats,
        "total_bytes": tmp_stats["bytes"] + shot_stats["bytes"],
    }


@router.post("/settings/cache/clear")
async def clear_cache_endpoint(req: ClearCacheRequest) -> dict[str, Any]:
    def _clear_children(directory: Path) -> None:
        if not directory.exists():
            return
        for child in directory.iterdir():
            try:
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
            except OSError:
                pass

    _clear_children(TMP_DIR)
    if req.scope == "all":
        _clear_children(SCREENSHOTS_DIR)

    return {
        "ok": True,
        "stats": await get_cache_stats(),
    }

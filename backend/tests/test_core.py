from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db.database import db_session, init_db
from app.main import app
from app.services.exporter import export_markdown_text, export_zip_bundle, sanitize_windows_filename
from app.services.ffmpeg_helper import plan_chunk_boundaries
from app.services.llm_service import ThinkTagStreamFilter, strip_think_tags
from app.services.pipeline import (
    parse_timestamp_to_seconds,
    process_screenshots_and_timestamps,
    validate_timestamp_in_duration,
)
from app.services.url_parser import (
    VideoParseError,
    build_timestamp_url,
    extract_url_from_text,
    parse_resolved_url,
)
from app.utils.security import redact_sensitive


def test_extract_url_from_douyin_share_text_and_bare_bv() -> None:
    share_copy = "4.82 复制打开抖音，看看【某某的作品】精彩分享 https://v.douyin.com/iRNBho6u/ 复制此链接"
    assert extract_url_from_text(share_copy) == "https://v.douyin.com/iRNBho6u/"
    assert extract_url_from_text("BV1xx411c7mD") == "https://www.bilibili.com/video/BV1xx411c7mD"

    with pytest.raises(VideoParseError) as exc_info:
        extract_url_from_text("这是一段不含任何链接的文字")
    assert exc_info.value.code == "INVALID_URL"


def test_parse_bilibili_multipage_and_jump_url() -> None:
    parsed = parse_resolved_url("https://www.bilibili.com/video/BV1ab411c7mD/?p=3&spm_id_from=333")
    assert parsed.platform == "bilibili"
    assert parsed.video_id == "BV1ab411c7mD"
    assert parsed.page_num == 3
    assert parsed.canonical_url == "https://www.bilibili.com/video/BV1ab411c7mD?p=3"
    assert (
        build_timestamp_url(parsed.platform, parsed.canonical_url, parsed.page_num, 195)
        == "https://www.bilibili.com/video/BV1ab411c7mD?p=3&t=195"
    )
    assert (
        build_timestamp_url("bilibili", "https://www.bilibili.com/video/BV1ab411c7mD", 1, 65)
        == "https://www.bilibili.com/video/BV1ab411c7mD?t=65"
    )


def test_parse_douyin_video_and_reject_image_note() -> None:
    parsed = parse_resolved_url("https://www.douyin.com/video/7321987654321098765?previous_page=web")
    assert parsed.platform == "douyin"
    assert parsed.video_id == "7321987654321098765"
    assert parsed.canonical_url == "https://www.douyin.com/video/7321987654321098765"

    with pytest.raises(VideoParseError) as exc_info:
        parse_resolved_url("https://www.douyin.com/note/7321987654321098765")
    assert exc_info.value.code == "UNSUPPORTED_IMAGE_NOTE"


def test_security_redaction() -> None:
    raw = (
        "Authorization: Bearer sk-1234567890abcdef failed; "
        "Cookie: SESSDATA=abc123456789; bili_jct=xyz987654; sessionid=secret999999"
    )
    safe = redact_sensitive(raw, extra_secrets=["my-custom-secret-token"])
    assert "sk-1234567890abcdef" not in safe
    assert "abc123456789" not in safe
    assert "xyz987654" not in safe
    assert "secret999999" not in safe
    assert "***REDACTED***" in safe


def test_think_tag_stream_filter_across_chunks() -> None:
    # Split <think> and </think> across awkward chunk boundaries
    chunks = [
        "<thi",
        "nk>这里是内部推理过程",
        "继续思考</thi",
        "nk>\n\n# 最终总结\n\n当 a < b 时，",
        "结果成立。<THI",
        "NK>第二次思考</THINK>",
        "补充说明。",
    ]
    flt = ThinkTagStreamFilter()
    emitted = "".join(flt.feed(c) for c in chunks) + flt.finish()
    assert emitted == "# 最终总结\n\n当 a < b 时，结果成立。补充说明。"

    # Unclosed <think> should not leak reasoning on finish()
    flt2 = ThinkTagStreamFilter()
    out2 = flt2.feed("正常内容<th") + flt2.feed("ink>未闭合思考") + flt2.finish()
    assert out2 == "正常内容"

    assert strip_think_tags("<think>abc</think>\n\n```markdown\n# 标题\n正文\n```") == "# 标题\n正文"


def test_timestamp_parsing_validation_and_failed_screenshot_cleanup(tmp_path: Path) -> None:
    assert parse_timestamp_to_seconds("03:15") == 195
    assert parse_timestamp_to_seconds("1:05:20") == 3920
    assert parse_timestamp_to_seconds("00:65") is None

    assert validate_timestamp_in_duration(195, 200.0) == 195
    assert validate_timestamp_in_duration(200, 200.0) == 199  # clamped to duration - 1
    assert validate_timestamp_in_duration(500, 200.0) is None  # out of range

    md = (
        "## 第一章 [01:30]\n"
        "*Screenshot-[01:30]\n\n"
        "## 超长视频点 [01:02:05]\n"
        "*Screenshot-[99:59]\n"
        "越界时间 [99:59]"
    )
    # No video_path -> screenshot extraction cannot happen, placeholders must be cleaned cleanly
    processed, shots = process_screenshots_and_timestamps(
        markdown=md,
        task_id="t1",
        platform="bilibili",
        canonical_url="https://www.bilibili.com/video/BV1ab411c7mD?p=2",
        page_num=2,
        duration=4000.0,
        video_path=None,
        enable_screenshots=True,
        enable_timestamps=True,
        screenshots_root=tmp_path,
    )
    assert shots == []
    assert "Screenshot" not in processed
    assert "[01:30](https://www.bilibili.com/video/BV1ab411c7mD?p=2&t=90)" in processed
    assert "[01:02:05](https://www.bilibili.com/video/BV1ab411c7mD?p=2&t=3725)" in processed
    assert "[99:59](" not in processed


def test_audio_chunk_boundary_planning_silence_and_overlap() -> None:
    # With silence near 42s, should cut cleanly at 42s with no overlap needed
    b_silence = plan_chunk_boundaries(total_duration=95.0, silence_points=[42.0, 88.0], target_chunk_sec=45.0, overlap_sec=1.0)
    assert b_silence[0] == (0.0, 42.0)
    assert b_silence[1][0] == 42.0

    # Without silence points, should cut at 45s and preserve 1s overlap (next starts at 44s)
    b_overlap = plan_chunk_boundaries(total_duration=100.0, silence_points=[], target_chunk_sec=45.0, overlap_sec=1.0)
    assert b_overlap[0] == (0.0, 45.0)
    assert b_overlap[1][0] == 44.0


def test_windows_filename_sanitization_and_exports(tmp_path: Path) -> None:
    dirty = '  视频: 测试/换行\n非法*?<>|"标题...  '
    safe = sanitize_windows_filename(dirty)
    for ch in '<>:"/\\|?*\r\n':
        assert ch not in safe
    assert not safe.endswith(".")
    assert not safe.endswith(" ")

    assert sanitize_windows_filename("CON") == "_CON"
    assert len(sanitize_windows_filename("很长的标题" * 40, max_len=60)) <= 60

    # Prepare fake screenshot file for embed & zip tests
    shot_dir = tmp_path / "task42"
    shot_dir.mkdir(parents=True)
    (shot_dir / "frame_12.jpg").write_bytes(b"\xff\xd8\xff\xe0FAKEJPEG")

    task = {
        "id": "task42",
        "title": "测试: 笔记导出...",
        "platform": "bilibili",
        "author": "测试UP",
        "duration": 120,
        "url": "https://www.bilibili.com/video/BV1ab411c7mD",
        "markdown": "## 要点\n\n![关键帧 00:12](/static/screenshots/task42/frame_12.jpg)\n",
    }

    md_name, md_embed = export_markdown_text(task, embed_images=True, screenshots_root=tmp_path)
    assert md_name.endswith(".md")
    assert ":" not in md_name
    assert "data:image/jpeg;base64," in md_embed

    zip_name, zip_bytes = export_zip_bundle(task, screenshots_root=tmp_path)
    assert zip_name.endswith(".zip")
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = zf.namelist()
        assert "images/frame_12.jpg" in names
        md_entries = [n for n in names if n.endswith(".md")]
        assert len(md_entries) == 1
        md_in_zip = zf.read(md_entries[0]).decode("utf-8")
        assert "./images/frame_12.jpg" in md_in_zip


def test_sqlite_wal_and_api_cors(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.db import database

    test_db = tmp_path / "wal_test.db"
    monkeypatch.setattr(database, "DB_PATH", test_db)
    init_db(test_db)
    with db_session(test_db) as conn:
        mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        timeout = conn.execute("PRAGMA busy_timeout;").fetchone()[0]
    assert str(mode).lower() == "wal"
    assert int(timeout) == 5000

    with TestClient(app) as client:
        for origin in ("http://localhost:5173", "http://127.0.0.1:5173"):
            resp = client.get("/api/health", headers={"Origin": origin})
            assert resp.status_code == 200
            assert resp.headers.get("access-control-allow-origin") == origin
            data = resp.json()
            assert data["status"] == "ok"
            assert data["host"] == "127.0.0.1"
            assert data["ffmpeg_ready"] is True
            assert data["sqlite_journal_mode"].lower() == "wal"

        settings_resp = client.get("/api/settings")
        assert settings_resp.status_code == 200
        s = settings_resp.json()["settings"]
        assert s["bcut_experimental_enabled"] is False
        assert "deepseek" in s["presets"]["llm_providers"]
        assert "volcengine" in s["presets"]["llm_providers"]


def test_llm_auto_continue_on_length_truncation(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    from app.services import llm_service

    calls: list[list[dict[str, str]]] = []
    responses = [
        ("3. **极端词、", "length"),
        ("绝对词慎选**\n\n完结。", "stop"),
    ]

    async def fake_single_request(client, endpoint, api_key, model, messages, temperature, max_tokens):
        calls.append(messages)
        return responses[len(calls) - 1]

    monkeypatch.setattr(llm_service, "_single_chat_request", fake_single_request)

    result = asyncio.run(
        llm_service._chat_completion(
            base_url="https://example.com/v1",
            api_key="sk-test-123456",
            model="doubao-seed-evolving",
            messages=[{"role": "user", "content": "总结视频"}],
            max_tokens=8192,
            allow_continue=True,
        )
    )
    assert len(calls) == 2
    assert result == "3. **极端词、绝对词慎选**\n\n完结。"


def test_task_timing_persistence_and_migration(tmp_path: Path) -> None:
    import sqlite3
    from app.db.database import create_task, get_task, list_tasks, update_task

    # Simulate an older DB missing the timing_json column
    legacy_db = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(legacy_db))
    conn.execute(
        """
        CREATE TABLE tasks (
            id TEXT PRIMARY KEY,
            raw_input TEXT NOT NULL,
            url TEXT NOT NULL,
            platform TEXT NOT NULL,
            video_id TEXT DEFAULT '',
            page_num INTEGER DEFAULT 1,
            title TEXT DEFAULT '',
            author TEXT DEFAULT '',
            cover_url TEXT DEFAULT '',
            duration REAL DEFAULT 0,
            style TEXT NOT NULL DEFAULT 'detailed',
            custom_prompt TEXT DEFAULT '',
            video_quality TEXT NOT NULL DEFAULT '480p',
            enable_screenshots INTEGER NOT NULL DEFAULT 1,
            enable_timestamps INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'pending',
            progress INTEGER NOT NULL DEFAULT 0,
            stage_message TEXT DEFAULT '',
            error_code TEXT DEFAULT '',
            error_message TEXT DEFAULT '',
            transcript_source TEXT DEFAULT '',
            transcript_json TEXT DEFAULT '[]',
            markdown TEXT DEFAULT '',
            screenshots_json TEXT DEFAULT '[]',
            llm_provider TEXT DEFAULT '',
            llm_model TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()

    # init_db should migrate cleanly by adding timing_json
    init_db(legacy_db)

    created = create_task(
        {
            "id": "timing_t1",
            "raw_input": "https://www.bilibili.com/video/BV1ab411c7mD",
            "platform": "bilibili",
            "timing": {
                "total_sec": 12.5,
                "stages": [
                    {"key": "parsing", "label": "解析链接", "duration_sec": 0.5},
                    {"key": "summarizing", "label": "AI 总结生成", "duration_sec": 12.0},
                ],
            },
        },
        db_path=legacy_db,
    )
    assert created["timing"]["total_sec"] == 12.5
    assert len(created["timing"]["stages"]) == 2

    update_task("timing_t1", {"timing": {"total_sec": 15.2, "stages": []}}, db_path=legacy_db)
    fetched = get_task("timing_t1", db_path=legacy_db)
    assert fetched is not None and fetched["timing"]["total_sec"] == 15.2

    items = list_tasks(db_path=legacy_db)
    assert items[0]["timing"]["total_sec"] == 15.2


def test_regenerate_reuses_existing_screenshots(tmp_path: Path) -> None:
    shot_dir = tmp_path / "regen1"
    shot_dir.mkdir(parents=True)
    (shot_dir / "frame_14.jpg").write_bytes(b"\xff\xd8\xff\xe0FAKE")
    (shot_dir / "frame_49.jpg").write_bytes(b"\xff\xd8\xff\xe0FAKE")

    existing = [
        {"timestamp": 14, "label": "00:14", "filename": "frame_14.jpg", "url": "/static/screenshots/regen1/frame_14.jpg"},
        {"timestamp": 49, "label": "00:49", "filename": "frame_49.jpg", "url": "/static/screenshots/regen1/frame_49.jpg"},
    ]
    md = (
        "## 第一部分 [00:14]\n"
        "*Screenshot-[00:14]*\n\n"
        "## 第二部分 [00:50]\n"
        "- **Screenshot-[00:50]**\n\n"
        "`*Screenshot-[01:10]`"
    )
    processed, reused = process_screenshots_and_timestamps(
        markdown=md,
        task_id="regen1",
        platform="bilibili",
        canonical_url="https://www.bilibili.com/video/BV1ab411c7mD",
        page_num=1,
        duration=79.0,
        video_path=None,
        enable_screenshots=True,
        enable_timestamps=True,
        screenshots_root=tmp_path,
        existing_screenshots=existing,
    )
    assert len(reused) == 2
    assert "![关键帧 00:14](/static/screenshots/regen1/frame_14.jpg)" in processed
    assert "![关键帧 00:49](/static/screenshots/regen1/frame_49.jpg)" in processed
    assert "Screenshot" not in processed
    assert "\n*\n" not in processed
    assert not processed.endswith("*")


def test_llm_streaming_auto_continue_and_callbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    from app.services import llm_service

    emitted: list[str] = []
    calls = 0

    async def fake_stream_req(
        client, endpoint, api_key, model, messages, temperature, max_tokens, on_delta=None, on_thinking=None
    ):
        nonlocal calls
        calls += 1
        if calls == 1:
            if on_delta:
                await llm_service._maybe_await(on_delta, "## 第一章\n\n要点一、")
            return "## 第一章\n\n要点一、", "length"
        if on_delta:
            await llm_service._maybe_await(on_delta, "要点二。")
        return "要点二。", "stop"

    monkeypatch.setattr(llm_service, "_single_chat_stream_request", fake_stream_req)

    full = asyncio.run(
        llm_service._chat_completion_stream(
            base_url="https://example.com/v1",
            api_key="sk-test-123456",
            model="doubao-seed-evolving",
            messages=[{"role": "user", "content": "总结"}],
            on_delta=lambda piece: emitted.append(piece),
        )
    )
    assert calls == 2
    assert "".join(emitted) == "## 第一章\n\n要点一、要点二。"
    assert full == "## 第一章\n\n要点一、要点二。"


def test_fetch_models_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.db import database
    from app.routers import settings as settings_router

    test_db = tmp_path / "fetch_models.db"
    monkeypatch.setattr(database, "DB_PATH", test_db)
    init_db(test_db)
    database.save_settings(
        {
            "llm_provider": "volcengine",
            "llm_api_key": "ark-only-volcengine-key",
            "llm_provider_configs": {
                "volcengine": {"api_key": "ark-only-volcengine-key", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "model": "doubao-seed-evolving"},
                "deepseek": {"api_key": "", "base_url": "https://api.deepseek.com/v1", "model": "deepseek-flash"},
            },
        },
        db_path=test_db,
    )

    with TestClient(app) as client:
        # Switching to DeepSeek without a DeepSeek key must NOT leak Volcengine's key
        cross_resp = client.post(
            "/api/settings/fetch-models",
            json={"provider": "deepseek", "base_url": "https://api.deepseek.com/v1"},
        )
        assert cross_resp.status_code == 200
        cross_data = cross_resp.json()
        assert cross_data["ok"] is False
        assert "API Key" in cross_data["error"]

    async def fake_fetch(base_url: str, api_key: str, proxy_url: str = "", provider: str = "") -> dict[str, object]:
        assert api_key == "sk-live-test-key"
        return {"models": ["deepseek-flash", "deepseek-v4-pro"], "recommended": "deepseek-flash", "filtered_out_count": 0}

    monkeypatch.setattr(settings_router, "fetch_available_models", fake_fetch)

    with TestClient(app) as client:
        resp = client.post(
            "/api/settings/fetch-models",
            json={
                "provider": "deepseek",
                "base_url": "https://api.deepseek.com/v1",
                "api_key": "sk-live-test-key",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is True
        assert data["models"] == ["deepseek-flash", "deepseek-v4-pro"]
        assert data["recommended"] == "deepseek-flash"


def test_filter_and_rank_chat_models() -> None:
    from app.services.llm_service import filter_and_rank_chat_models

    # DeepSeek: flash should be preferred over heavier v4-pro for summarization
    ds_models, ds_pick, ds_filtered = filter_and_rank_chat_models(
        [{"id": "deepseek-v4-pro"}, {"id": "deepseek-flash"}],
        provider="deepseek",
    )
    assert ds_filtered == 0
    assert ds_pick == "deepseek-flash"
    assert ds_models == ["deepseek-flash", "deepseek-v4-pro"]

    # Volcengine Ark: filter non-chat & prefer native doubao over 3rd-party glm-5-3-flash
    ark_models, ark_pick, ark_filtered = filter_and_rank_chat_models(
        [
            {"id": "doubao-seedream-5-0-260701", "domain": "ImageGeneration"},
            {"id": "doubao-seedance-2-5-260701", "domain": "VideoGeneration"},
            {"id": "doubao-embedding-large-250515"},
            {"id": "glm-5-3-flash-260828", "domain": "LLM", "status": "active"},
            {"id": "doubao-seed-1-8-251228", "domain": "LLM", "status": "active"},
            {"id": "doubao-seed-2-1-pro-260628", "domain": "LLM", "status": "active"},
            {"id": "doubao-seed-2-1-turbo-260628", "domain": "LLM", "status": "active"},
        ],
        provider="volcengine",
    )
    assert ark_filtered == 3
    assert "doubao-seedream-5-0-260701" not in ark_models
    assert ark_pick == "doubao-seed-2-1-turbo-260628"
    assert ark_models.index("doubao-seed-2-1-turbo-260628") < ark_models.index("glm-5-3-flash-260828")


def test_fetch_asr_models_and_filtering(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.routers import settings as settings_router
    from app.services.transcriber import filter_and_rank_asr_models

    models, rec = filter_and_rank_asr_models(
        [
            {"id": "FunAudioLLM/CosyVoice2-0.5B"},
            {"id": "fishaudio/fish-speech-1.5"},
            {"id": "BAAI/bge-m3"},
            {"id": "TeleAI/TeleSpeechASR"},
            {"id": "FunAudioLLM/SenseVoiceSmall"},
        ],
        strict_keyword=True,
    )
    assert models == ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"]
    assert rec == "FunAudioLLM/SenseVoiceSmall"

    async def fake_asr_fetch(base_url: str, api_key: str, provider: str = "", proxy_url: str = "") -> dict[str, object]:
        assert api_key == "sk-sf-asr-key"
        return {"models": ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"], "recommended": "FunAudioLLM/SenseVoiceSmall"}

    monkeypatch.setattr(settings_router, "fetch_available_asr_models", fake_asr_fetch)

    with TestClient(app) as client:
        resp = client.post(
            "/api/settings/fetch-asr-models",
            json={
                "provider": "siliconflow",
                "base_url": "https://api.siliconflow.cn/v1",
                "api_key": "sk-sf-asr-key",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["ok"] is True
        assert data["recommended"] == "FunAudioLLM/SenseVoiceSmall"
        assert "TeleAI/TeleSpeechASR" in data["models"]


def test_auto_style_detection() -> None:
    from app.services.prompt_templates import detect_best_style

    assert detect_best_style("【零到全栈】1.3-课前准备", "bilibili", 268)[0] == "study"
    assert detect_best_style("【考前一晚速通四六级】蒙题技巧、抢分秘诀", "bilibili", 1618)[0] == "study"
    assert detect_best_style("某架构师两小时系统设计直播回放", "bilibili", 3600)[0] == "outline"
    assert detect_best_style("职场沟通的三个避坑技巧", "douyin", 150)[0] == "social"
    assert detect_best_style('2027年春晚"网络烂梗"提前看', "bilibili", 79)[0] == "concise"
    assert detect_best_style('警惕！高市早苗的"潘多拉魔盒"打开了', "bilibili", 400)[0] == "detailed"

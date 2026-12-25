from __future__ import annotations

from contextlib import asynccontextmanager
from typing import AsyncIterator

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import ALLOWED_ORIGINS, HOST, PORT, SCREENSHOTS_DIR, ensure_data_dirs
from app.db.database import db_session, init_db
from app.routers import chat, settings, tasks
from app.services.ffmpeg_helper import get_ffmpeg_executable
from app.utils.security import configure_logging


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    configure_logging()
    ensure_data_dirs()
    init_db()
    yield


def create_app() -> FastAPI:
    ensure_data_dirs()
    app = FastAPI(
        title="Video Summary API",
        version="1.0.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.mount("/static/screenshots", StaticFiles(directory=str(SCREENSHOTS_DIR)), name="screenshots")

    app.include_router(tasks.router)
    app.include_router(chat.router)
    app.include_router(settings.router)

    @app.get("/api/health")
    async def health() -> dict[str, object]:
        ffmpeg_ok = True
        try:
            get_ffmpeg_executable()
        except Exception:
            ffmpeg_ok = False
        journal_mode = ""
        with db_session() as conn:
            row = conn.execute("PRAGMA journal_mode;").fetchone()
            if row:
                journal_mode = str(row[0])
        return {
            "status": "ok",
            "host": HOST,
            "ffmpeg_ready": ffmpeg_ok,
            "sqlite_journal_mode": journal_mode,
        }

    return app


app = create_app()

if __name__ == "__main__":
    uvicorn.run(
        "app.main:app",
        host=HOST,
        port=PORT,
        reload=False,
    )

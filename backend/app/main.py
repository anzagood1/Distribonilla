from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware

from app.api.endpoints import auth, inventory, inventory_exits, users
from app.core import readiness
from app.core.config import settings
from app.core.errors import UnexpectedErrors
from app.core.supabase import close_auth_connections


def cors_origins(configured: str) -> list[str]:
    # Render sets that variable. There, a web on someone's computer would write to the real database.
    origins = (
        []
        if settings.RENDER_GIT_COMMIT
        else ["http://localhost:5173", "http://127.0.0.1:5173"]
    )
    for value in configured.split(","):
        origin = value.strip().rstrip("/")
        if not origin:
            continue
        parsed = urlsplit(origin)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or "*" in parsed.netloc
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("CORS_ORIGINS must contain explicit HTTP(S) origins")
        if origin not in origins:
            origins.append(origin)
    return origins


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    close_auth_connections()


app = FastAPI(title="API Distribuidora", lifespan=lifespan)


@app.get("/health", include_in_schema=False)
def health() -> dict[str, str | None]:
    return {"status": "ok", "commit": settings.RENDER_GIT_COMMIT}


@app.get("/ready", include_in_schema=False)
def ready(response: Response) -> dict[str, str]:
    """For monitoring. Render uses /health: restarting does not repair the database."""
    if readiness.database.is_ready():
        return {"status": "ok"}
    response.status_code = 503
    return {"status": "unavailable"}


# The last one added is the outermost: CORS must also cover the unexpected errors.
app.add_middleware(UnexpectedErrors)
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins(settings.CORS_ORIGINS),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
)

# Prefijo /api/v1 es una buena práctica de arquitectura
app.include_router(inventory.router, prefix="/api/v1/inventory", tags=["Inventory"])
app.include_router(
    inventory_exits.router, prefix="/api/v1/inventory", tags=["Inventory"]
)
app.include_router(users.router, prefix="/api/v1/users", tags=["Users"])
app.include_router(auth.router, prefix="/api/auth", tags=["Authentication"])

import logging
import traceback
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.services.inventory_writes import error_class

logger = logging.getLogger(__name__)
APP = Path(__file__).parents[1]


class UnexpectedErrors:
    """Answers a generic 500 from inside the CORS middleware, so the web can read it.

    The log has where the error happened, but never its message: PostgreSQL adds the row.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def track(message: Message) -> None:
            nonlocal started
            started = True
            await send(message)

        try:
            await self.app(scope, receive, track)
        except Exception as error:  # noqa: BLE001 (this is the last handler)
            frames = [
                f"{Path(frame.filename).relative_to(APP).as_posix()}:{frame.lineno}"
                for frame in traceback.extract_tb(error.__traceback__)
                if Path(frame.filename).is_relative_to(APP)
            ]
            logger.error(
                "Unexpected error: %s %s %s at %s",
                scope["method"],
                scope["path"] if "route" in scope else "unknown route",
                error_class(error),
                " > ".join(frames[-3:]),
            )
            if started:
                raise RuntimeError("The response was interrupted") from None
            response = JSONResponse({"detail": "Error interno del servidor"}, 500)
            await response(scope, receive, send)

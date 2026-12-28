import logging
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.pool import NullPool

from app.core.config import settings

logger = logging.getLogger(__name__)
CHECK = text("SELECT 1")
TIME_LIMIT = 3
REUSE_SECONDS = 5


class DatabaseCheck:
    """Asks the database on its own connection, so a busy pool cannot delay the answer."""

    def __init__(self, url: str) -> None:
        self.engine = create_engine(
            make_url(url).set(drivername="postgresql+psycopg2"),
            poolclass=NullPool,
            hide_parameters=True,
            connect_args={
                "connect_timeout": TIME_LIMIT,
                # Frees the thread when the network drops without closing the connection.
                "keepalives_idle": TIME_LIMIT,
                "keepalives_interval": 1,
                "keepalives_count": 3,
            },
        )
        self.checked_at = float("-inf")
        self.ready = False
        self._lock = threading.Lock()
        self._worker = ThreadPoolExecutor(1, thread_name_prefix="ready")
        self._pending: Future[bool] | None = None

    def is_ready(self) -> bool:
        # The lock makes simultaneous requests share one question.
        with self._lock:
            if time.monotonic() - self.checked_at >= REUSE_SECONDS:
                self.ready = self._ask()
                self.checked_at = time.monotonic()
            return self.ready

    def _ask(self) -> bool:
        if self._pending is None or self._pending.done():
            self._pending = self._worker.submit(self._query)
        try:
            return self._pending.result(TIME_LIMIT)
        except Exception as error:  # noqa: BLE001 (any failure means "not ready")
            logger.warning("Database not ready: %s", type(error).__name__)
            return False

    def _query(self) -> bool:
        with self.engine.connect() as connection:
            connection.execute(
                text(f"SET LOCAL statement_timeout = {TIME_LIMIT * 1000}")
            )
            connection.execute(CHECK)
        return True


database = DatabaseCheck(settings.DATABASE_URL)

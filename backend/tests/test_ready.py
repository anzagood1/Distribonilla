"""/ready asks the database, within a short time and without details."""

import os
import socket
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, text

from app.core import readiness
from app.main import app

TEST_URL = os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL")
postgres = pytest.mark.skipif(
    not TEST_URL, reason="Disposable PostgreSQL is not configured"
)


@pytest.fixture
def ready(monkeypatch):
    def use(url):
        checker = readiness.DatabaseCheck(url)
        monkeypatch.setattr(readiness, "database", checker)
        return checker

    return use


def get():
    with TestClient(app) as client:
        response = client.get("/ready")
    return response.status_code, response.json()


@postgres
def test_ready_when_the_database_answers(ready):
    ready(TEST_URL)
    assert get() == (200, {"status": "ok"})


def test_not_ready_and_no_details_when_the_database_is_down(ready):
    ready("postgresql://someone:hidden@127.0.0.1:1/isolated")
    assert get() == (503, {"status": "unavailable"})


def test_a_database_that_never_answers_has_a_time_limit(ready):
    with socket.create_server(("127.0.0.1", 0)) as silent:
        ready(f"postgresql://someone@127.0.0.1:{silent.getsockname()[1]}/isolated")
        start = time.monotonic()
        assert get() == (503, {"status": "unavailable"})
        assert time.monotonic() - start < readiness.TIME_LIMIT + 2


@postgres
def test_a_slow_query_has_a_time_limit(ready, monkeypatch):
    monkeypatch.setattr(readiness, "CHECK", text("SELECT pg_sleep(20)"))
    ready(TEST_URL)
    start = time.monotonic()
    assert get()[0] == 503
    assert time.monotonic() - start < readiness.TIME_LIMIT + 2


def test_the_result_is_reused_for_a_few_seconds(ready, monkeypatch):
    checker = ready("postgresql://127.0.0.1:1/isolated")
    asked = []
    monkeypatch.setattr(checker, "_ask", lambda: asked.append(1) or len(asked) > 1)

    with ThreadPoolExecutor(10) as pool:
        assert set(pool.map(lambda _: checker.is_ready(), range(10))) == {False}
    assert asked == [1]

    checker.checked_at -= readiness.REUSE_SECONDS
    assert checker.is_ready() is True
    assert asked == [1, 1]


@postgres
def test_no_connection_stays_open(ready):
    checker = ready(TEST_URL)
    opened, closed = [], []
    event.listen(checker.engine, "connect", lambda *_: opened.append(1))
    event.listen(checker.engine, "close", lambda *_: closed.append(1))
    assert checker.is_ready() is True
    assert opened == closed == [1]

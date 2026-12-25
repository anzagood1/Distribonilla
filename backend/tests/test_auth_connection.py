"""One shared connection to Supabase Auth, without sharing anything between users."""

import json
import os
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient

from app.api.dependencies import get_current_user
from app.core import supabase
from app.core.config import settings
from app.main import app

LOGIN = {"email": "ana@example.com", "password": "synthetic"}


def auth_user(number):
    return {
        "id": str(UUID(int=number)),
        "aud": "authenticated",
        "app_metadata": {},
        "user_metadata": {},
        "created_at": "2026-01-01T00:00:00Z",
    }


class FakeAuth(BaseHTTPRequestHandler):
    """The bearer token is the user number, and every answer sets a cookie for that user."""

    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        with self.server.lock:
            self.server.connections.append(self.connection)

    def answer(self, status, body, cookie=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if cookie:
            self.send_header("Set-Cookie", f"session={cookie}; Path=/")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        with self.server.lock:
            self.server.requests.append(dict(self.headers))
            drop, self.server.drop_next = self.server.drop_next, 0
            self.server.drop_next = max(drop - 1, 0)
        if drop:
            self.close_connection = True
            return
        token = self.headers["Authorization"].removeprefix("Bearer ")
        self.answer(200, auth_user(int(token)), cookie=token)

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.answer(*self.server.login, cookie="login")


@pytest.fixture
def fake_auth(monkeypatch):
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeAuth)
    server.daemon_threads = True
    server.lock = threading.Lock()
    server.connections, server.requests, server.drop_next = [], [], 0
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(
        settings, "VITE_SUPABASE_URL", f"http://127.0.0.1:{server.server_port}"
    )
    yield server
    supabase.close_auth_connections()
    server.shutdown()
    server.server_close()


def read_user(number):
    """The real authentication dependency. The database returns the id it was asked for."""

    class Query:
        def filter(self, by_id, _active):
            self.auth_user_id = by_id.right.value
            return self

        def first(self):
            return SimpleNamespace(auth_user_id=self.auth_user_id)

    token = HTTPAuthorizationCredentials(scheme="Bearer", credentials=str(number))
    db = SimpleNamespace(query=lambda _model: Query())
    return get_current_user(token, db).auth_user_id.int


def test_twenty_threads_never_mix_users_headers_or_cookies(fake_auth):
    users = [n % 20 + 1 for n in range(400)]
    with ThreadPoolExecutor(20) as pool:
        assert list(pool.map(read_user, users)) == users
    assert len(fake_auth.requests) == 400
    assert [r["Cookie"] for r in fake_auth.requests if "Cookie" in r] == []
    assert len(fake_auth.connections) <= 20


def test_the_connection_is_reused(fake_auth):
    assert [read_user(n) for n in (1, 2, 3)] == [1, 2, 3]
    assert len(fake_auth.connections) == 1


def test_a_connection_closed_while_idle_is_replaced(fake_auth):
    assert read_user(1) == 1
    fake_auth.connections[0].shutdown(socket.SHUT_RDWR)
    assert read_user(2) == 2
    assert len(fake_auth.connections) == 2


def test_a_connection_closed_as_it_is_reused_is_retried_once(fake_auth):
    assert read_user(1) == 1
    fake_auth.drop_next = 1
    assert read_user(2) == 2

    fake_auth.drop_next = 2
    with pytest.raises(HTTPException) as caught:
        read_user(3)
    assert caught.value.status_code == 503
    assert len(fake_auth.requests) == 5


def test_auth_down_is_a_503(monkeypatch):
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]
    monkeypatch.setattr(settings, "VITE_SUPABASE_URL", f"http://127.0.0.1:{port}")
    with pytest.raises(HTTPException) as caught:
        read_user(1)
    assert caught.value.status_code == 503
    with TestClient(app) as client:
        assert client.post("/api/auth/login", json=LOGIN).status_code == 503


def test_a_silent_auth_server_has_a_time_limit(monkeypatch):
    assert None not in supabase.AUTH_TIMEOUT.as_dict().values()
    monkeypatch.setattr(supabase, "AUTH_TIMEOUT", httpx.Timeout(0.2))
    with socket.create_server(("127.0.0.1", 0)) as silent:
        port = silent.getsockname()[1]
        monkeypatch.setattr(settings, "VITE_SUPABASE_URL", f"http://127.0.0.1:{port}")
        start = time.monotonic()
        with pytest.raises(HTTPException) as caught:
            read_user(1)
        assert time.monotonic() - start < 3
    assert caught.value.status_code == 503


def test_the_tls_context_is_created_once_and_connections_close_at_shutdown():
    script = """
import ssl
created = []
original = ssl.create_default_context
ssl.create_default_context = lambda *a, **k: created.append(1) or original(*a, **k)
from fastapi.testclient import TestClient
from app.core import supabase
from app.main import app
closed = []
supabase.auth_transport.close = lambda: closed.append(1)
with TestClient(app) as client:
    for _ in range(3):
        headers = {"Authorization": "Bearer synthetic"}
        assert client.get("/api/v1/inventory/items/", headers=headers).status_code == 503
    assert closed == []
assert (created, closed) == ([1], [1]), (created, closed)
"""
    env = {
        **os.environ,
        "DATABASE_URL": "postgresql://127.0.0.1:1/isolated",
        "VITE_SUPABASE_URL": "http://127.0.0.1:1",
        "VITE_SUPABASE_PUBLISHABLE_KEY": "isolated-test-placeholder",
    }
    subprocess.run([sys.executable, "-c", script], env=env, check=True)


SESSION = {
    "access_token": "access-synthetic",
    "refresh_token": "refresh-synthetic",
    "token_type": "bearer",
    "expires_in": 3600,
    "user": auth_user(1),
}


def test_login_returns_the_tokens_and_leaves_nothing_running(fake_auth):
    fake_auth.login = (200, SESSION)
    with TestClient(app) as client:
        response = client.post("/api/auth/login", json=LOGIN)
    assert response.status_code == 200
    assert response.json() == {k: v for k, v in SESSION.items() if k != "user"}
    # A timer would renew the token of a session that belongs to the browser.
    assert [t for t in threading.enumerate() if isinstance(t, threading.Timer)] == []


@pytest.mark.parametrize(
    ("answer", "status", "detail"),
    [
        ((400, {"error_code": "invalid_credentials"}), 401, "Credenciales inválidas"),
        ((429, {"error_code": "over_request_rate_limit"}), 429, "Demasiados intentos"),
        ((429, b"<html>limit</html>"), 429, "Demasiados intentos"),
        ((400, {"error_code": "email_not_confirmed"}), 503, "no disponible"),
        ((500, {"error_code": "unexpected_failure"}), 503, "no disponible"),
        ((503, b"<html>down</html>"), 503, "no disponible"),
    ],
    ids=["wrong", "limit", "limit-html", "other", "error", "down"],
)
def test_login_failures(fake_auth, answer, status, detail):
    fake_auth.login = answer
    with TestClient(app) as client:
        response = client.post("/api/auth/login", json=LOGIN)
    assert response.status_code == status
    assert detail in response.json()["detail"]
    assert set(response.json()) == {"detail"}

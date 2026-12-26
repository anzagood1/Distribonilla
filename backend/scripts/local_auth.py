"""Invented sign-in for the local database: the part of Supabase Auth that the web and
the API use. It only knows the invented people and forgets everything when it stops."""

import base64
import json
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from scripts.local_database import HOST, PEOPLE, Person

HOUR = 3600


def _encode(data: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()


def _user(person: Person) -> dict:
    return {
        "id": str(person.id),
        "aud": "authenticated",
        "role": "authenticated",
        "email": person.email,
        "app_metadata": {},
        "user_metadata": {},
        "created_at": "2026-01-01T00:00:00Z",
    }


class LocalAuth(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, password: str, web: str):
        super().__init__((HOST, 0), Handler)
        self.password, self.web = password, web
        self.people = {person.email: person for person in PEOPLE}
        # Access token -> person, and refresh token -> person.
        self.sessions: dict[str, Person] = {}
        self.renewals: dict[str, Person] = {}

    @property
    def address(self) -> str:
        return f"http://127.0.0.1:{self.server_port}"

    def open_session(self, body: dict) -> dict | None:
        person = self.renewals.get(body.get("refresh_token"))
        if person is None and body.get("password") == self.password:
            person = self.people.get(str(body.get("email")).lower())
        if person is None:
            return None
        expires = int(time.time()) + HOUR
        # The web reads the date of the token. The random part is what makes it valid.
        token = ".".join(
            (
                _encode({"alg": "HS256", "typ": "JWT"}),
                _encode({"sub": str(person.id), "exp": expires}),
                secrets.token_urlsafe(32),
            )
        )
        refresh = secrets.token_urlsafe(32)
        self.sessions[token] = self.renewals[refresh] = person
        return {
            "access_token": token,
            "refresh_token": refresh,
            "token_type": "bearer",
            "expires_in": HOUR,
            "expires_at": expires,
            "user": _user(person),
        }

    def close_sessions(self, token: str) -> None:
        """As the web asks for it: every session of that person."""
        person = self.sessions.get(token)
        for known in (self.sessions, self.renewals):
            for key in [key for key, owner in known.items() if owner == person]:
                del known[key]


class Handler(BaseHTTPRequestHandler):
    server: LocalAuth

    def reply(self, status: int, body: dict | None = None) -> None:
        content = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Access-Control-Allow-Origin", self.server.web)
        self.send_header(
            "Access-Control-Allow-Headers",
            "authorization, apikey, content-type, x-client-info, x-supabase-api-version",
        )
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def token(self) -> str:
        return self.headers.get("Authorization", "").removeprefix("Bearer ")

    def do_OPTIONS(self) -> None:
        self.reply(204)

    def do_GET(self) -> None:
        if urlsplit(self.path).path != "/auth/v1/user":
            return self.reply(404, {"msg": "not found"})
        person = self.server.sessions.get(self.token())
        if person is None:
            return self.reply(401, {"error_code": "bad_jwt", "msg": "invalid token"})
        self.reply(200, _user(person))

    def do_POST(self) -> None:
        size = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(size) or b"{}")
        path = urlsplit(self.path).path
        if path == "/auth/v1/logout":
            self.server.close_sessions(self.token())
            return self.reply(204)
        if path != "/auth/v1/token":
            return self.reply(404, {"msg": "not found"})
        session = self.server.open_session(body)
        if session is None:
            invalid = "Invalid login credentials"
            return self.reply(
                400, {"error_code": "invalid_credentials", "msg": invalid}
            )
        self.reply(200, session)

    def log_message(self, *_args) -> None:
        """Quiet: the console is for the API and the web."""

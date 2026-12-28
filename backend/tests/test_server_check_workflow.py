"""Runs the script of server-check.yml against a local stand-in for the server."""

import os
import re
import subprocess
import sys
import textwrap
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
UP = (200, b'{"status": "ok"}')
ASLEEP = (502, b"")
WAKING_PAGE = (200, b"<html>Service waking up</html>")
NO_DATABASE = (503, b'{"status": "unavailable"}')


@pytest.fixture
def check():
    """Runs the check. Each path gives its answers in order and repeats the last one."""
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            calls.append(self.path)
            pending = answers[self.path]
            status, body = pending.pop(0) if len(pending) > 1 else pending[0]
            self.send_response(status)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    answers = {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    workflow = (ROOT / ".github/workflows/server-check.yml").read_text(encoding="utf-8")
    script = textwrap.dedent(workflow.split("run: |\n")[1])

    def run(health, ready):
        answers.update({"/health": health, "/ready": ready})
        env = {
            **os.environ,
            "HEALTH_URL": f"http://127.0.0.1:{server.server_port}/health",
            "WAIT_SECONDS": "1",
            "POLL_SECONDS": "0.05",
        }
        started = time.monotonic()
        result = subprocess.run(
            [sys.executable, "-c", script],
            env=env,
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert time.monotonic() - started < 10
        assert not result.stderr
        return result.returncode, result.stdout, calls

    yield run
    server.shutdown()
    server.server_close()


def test_it_passes_when_the_server_and_its_database_answer(check):
    code, log, calls = check([UP], [UP])
    assert (code, calls) == (0, ["/health", "/ready"]), log


def test_it_waits_while_the_server_wakes_up(check):
    code, log, _ = check([ASLEEP, WAKING_PAGE, UP], [NO_DATABASE, UP])
    assert code == 0, log


@pytest.mark.parametrize("answer", [ASLEEP, WAKING_PAGE, NO_DATABASE])
@pytest.mark.parametrize("path", ["/health", "/ready"])
def test_it_fails_and_names_what_does_not_answer(check, path, answer):
    other = {"/health": "ready", "/ready": "health"}[path]
    code, log, _ = check(**{path[1:]: [answer], other: [UP]})
    assert code == 1
    assert re.search(rf"::error::.*{path} ", log)


def test_it_runs_daily_by_hand_and_without_secrets():
    workflow = (ROOT / ".github/workflows/server-check.yml").read_text(encoding="utf-8")
    assert re.search(r"cron: '\d+ \d+ \* \* \*'", workflow)
    assert "workflow_dispatch:" in workflow
    assert "permissions: {}" in workflow
    assert "secrets." not in workflow
    assert "WAIT_SECONDS: '180'" in workflow

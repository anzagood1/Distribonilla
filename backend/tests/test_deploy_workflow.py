"""Runs the scripts of deploy-api.yml against local stand-ins for GitHub and Render."""

import io
import json
import os
import re
import textwrap
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / ".github/workflows/deploy-api.yml").read_text(encoding="utf-8")
STEPS = {
    "decide": "Decide whether to deploy",
    "hook": "Call the Deploy Hook",
    "wait": "Wait until Render runs this commit",
}
CI, SONAR = "Continuous Integration", "SonarCloud Analysis"
OLD, NEW, NEWER = "a" * 40, "b" * 40, "c" * 40
KEY = "private-hook-key"


def script(step):
    block = WORKFLOW.split(f"- name: {STEPS[step]}\n")[1].split("run: |\n")[1]
    # The script ends at the first line with less indentation.
    lines = re.match(r"(?:(?: {10}.*)?\n)+", block + "\n").group()
    return textwrap.dedent(lines)


def check(name, conclusion="success", status="completed", run_id=1):
    return {"id": run_id, "name": name, "status": status, "conclusion": conclusion}


class World:
    """GitHub and Render as the workflow sees them."""

    def __init__(self):
        self.head = NEW
        self.checks = [check(CI), check(SONAR)]
        self.live = OLD
        self.files = [{"filename": "backend/app/main.py"}]
        self.compare_status = "ahead"
        self.hook_status = 200
        self.updates = True
        self.hook_calls = []
        self.health_calls = 0
        self.deploy_runs = []
        self.job_lock = threading.Lock()

    def respond(self, method, url):
        path = url.path.removeprefix("/api/repos/owner/repo")
        if path == "/hook":
            self.hook_calls.append((method, parse_qs(url.query)))
            if self.hook_status == 200 and self.updates:
                self.live = parse_qs(url.query)["ref"][0]
            return self.hook_status, {"deploy": {"id": "private-deploy-id"}}
        if path == "/health":
            self.health_calls += 1
            if self.live == "down":
                return 502, {}
            return 200, {"status": "ok", "commit": self.live}
        if path == "/actions/runs":
            query = parse_qs(url.query)
            assert (query["head_sha"], query["event"]) == ([NEW], ["push"])
            return 200, {"workflow_runs": self.checks}
        if path == "/commits/main":
            return 200, {"sha": self.head}
        if path == "/actions/workflows/deploy-api.yml/runs":
            return 200, {"workflow_runs": self.deploy_runs}
        if match := re.fullmatch(r"/actions/runs/(\d+)/jobs", path):
            [run] = [r for r in self.deploy_runs if r["id"] == int(match[1])]
            return 200, {"jobs": [{"steps": run["steps"]}]}
        if path == f"/compare/{self.live}...{NEW}" and self.files is not None:
            return 200, {"status": self.compare_status, "files": self.files}
        return 404, {}


@pytest.fixture
def world():
    world = World()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status, body = world.respond(self.command, urlsplit(self.path))
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(body).encode())

        do_POST = do_GET

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    world.url = f"http://127.0.0.1:{server.server_port}"
    world.secret = f"{world.url}/hook?key={KEY}"
    yield world
    server.shutdown()
    server.server_close()


def run_job(world, tmp_path, run_id=100):
    """One job like the runner does it: in its turn, step by step."""
    output = tmp_path / f"output-{run_id}"
    env = {
        "GITHUB_API_URL": f"{world.url}/api",
        "GITHUB_REPOSITORY": "owner/repo",
        "GITHUB_RUN_ID": str(run_id),
        "GITHUB_OUTPUT": str(output),
        "GH_TOKEN": "isolated-test-placeholder",
        "SHA": NEW,
        "HEALTH_URL": f"{world.url}/health",
        "POLL_SECONDS": "0.05",
        "WAIT_SECONDS": "0.5",
    }
    log, code, steps = "", 0, []
    with world.job_lock:
        for step, name in STEPS.items():
            if step != "decide" and (code or not output.exists()):
                steps.append({"name": name, "conclusion": "skipped"})
                continue
            secret = {"DEPLOY_HOOK_URL": world.secret} if step == "hook" else {}
            printed = io.StringIO()
            with patch.dict(os.environ, env | secret), redirect_stdout(printed):
                try:
                    exec(script(step), {"__name__": "__main__"})  # noqa: S102
                    code = 0
                except SystemExit as end:
                    code = end.code or 0
            log += printed.getvalue()
            steps.append({"name": name, "conclusion": "failure" if code else "success"})
        world.deploy_runs.append(
            {
                "id": run_id,
                "display_title": f"Deploy API {NEW}",
                "html_url": f"https://github.test/runs/{run_id}",
                "steps": steps,
            }
        )
    assert KEY not in log and "private-deploy-id" not in log
    return code, log


def test_deploys_the_exact_commit_when_both_checks_passed(world, tmp_path):
    code, log = run_job(world, tmp_path)
    assert code == 0, log
    assert world.hook_calls == [("POST", {"key": [KEY], "ref": [NEW]})]
    assert f"Render is running {NEW}" in log


@pytest.mark.parametrize("name", [CI, SONAR])
@pytest.mark.parametrize(
    "state",
    [
        {"conclusion": "failure"},
        {"conclusion": "cancelled"},
        {"conclusion": None, "status": "in_progress"},
        None,
    ],
    ids=["failed", "cancelled", "pending", "not-started"],
)
def test_does_not_deploy_without_both_checks(world, tmp_path, name, state):
    world.checks = [c for c in world.checks if c["name"] != name]
    if state:
        world.checks.append(check(name, **state))
    code, log = run_job(world, tmp_path)
    assert (code, world.hook_calls) == (0, []), log
    finished = state and "status" not in state
    assert f"{name} {'ended with' if finished else 'has not finished'}" in log


def test_the_last_attempt_of_a_check_counts(world, tmp_path):
    world.checks = [check(CI, run_id=2), check(CI, "failure"), check(SONAR)]
    assert run_job(world, tmp_path)[0] == 0
    assert len(world.hook_calls) == 1


def test_an_old_commit_is_not_deployed(world, tmp_path):
    world.head = NEWER
    code, log = run_job(world, tmp_path)
    assert (code, world.hook_calls) == (0, []), log
    assert "no longer the latest" in log


@pytest.mark.parametrize(
    ("files", "deploys"),
    [
        ([{"filename": "frontend/src/App.tsx"}, {"filename": "docs/a.md"}], False),
        ([{"filename": "backend-notes.md"}], False),
        ([{"filename": "frontend/a.ts"}, {"filename": "render.yaml"}], True),
        ([{"filename": "docs/a.md", "previous_filename": "backend/a.md"}], True),
        # GitHub lists at most 300 files, so the rest are unknown.
        ([{"filename": f"frontend/{i}.ts"} for i in range(300)], True),
        # GitHub does not know the commit that is live.
        (None, True),
    ],
    ids=["frontend", "similar-name", "render", "moved", "too-many", "unknown-commit"],
)
def test_deploys_only_server_changes(world, tmp_path, files, deploys):
    world.files = files
    code, log = run_job(world, tmp_path)
    assert (code, len(world.hook_calls)) == (0, int(deploys)), log


def test_deploys_when_main_does_not_contain_the_live_commit(world, tmp_path):
    world.files, world.compare_status = [], "diverged"
    assert run_job(world, tmp_path)[0] == 0
    assert len(world.hook_calls) == 1


@pytest.mark.parametrize("live", ["down", None, "not-a-commit"])
def test_deploys_when_the_live_version_is_unknown(world, tmp_path, live):
    world.live = live
    code, log = run_job(world, tmp_path)
    assert (code, len(world.hook_calls)) == (0, 1), log


def test_does_not_repeat_the_live_commit(world, tmp_path):
    world.live = NEW
    code, log = run_job(world, tmp_path)
    assert (code, world.hook_calls) == (0, []), log


def test_missing_secret_explains_how_to_create_it(world, tmp_path):
    world.secret = ""
    code, log = run_job(world, tmp_path)
    assert (code, world.hook_calls) == (1, [])
    assert "::error::" in log and "RENDER_DEPLOY_HOOK_URL" in log
    assert "Secrets and variables" in log


@pytest.mark.parametrize("secret", [f"not a url {KEY}", f"http://127.0.0.1:1/{KEY}"])
def test_an_unusable_url_is_not_shown(world, tmp_path, secret):
    world.secret = secret
    code, log = run_job(world, tmp_path)
    assert code == 1 and "::error::" in log


@pytest.mark.parametrize("status", [401, 404, 500])
def test_a_render_error_fails(world, tmp_path, status):
    world.hook_status = status
    code, log = run_job(world, tmp_path)
    assert code == 1
    assert f"HTTP {status}" in log
    assert len(world.hook_calls) == 1


def test_fails_when_render_never_updates(world, tmp_path):
    world.updates = False
    code, log = run_job(world, tmp_path)
    assert code == 1
    assert "::error::" in log and NEW in log
    assert world.health_calls > 2


def test_two_runs_at_once_deploy_once(world, tmp_path):
    with ThreadPoolExecutor() as pool:
        runs = [pool.submit(run_job, world, tmp_path, i) for i in (100, 101)]
        assert [r.result()[0] for r in runs] == [0, 0]
    assert len(world.hook_calls) == 1


def test_a_second_event_does_not_repeat_an_unconfirmed_deploy(world, tmp_path):
    world.updates = False
    assert run_job(world, tmp_path, 100)[0] == 1
    code, log = run_job(world, tmp_path, 101)
    assert (code, len(world.hook_calls)) == (0, 1), log
    # Re-running the failed job by hand does try again.
    world.updates = True
    world.deploy_runs = [r for r in world.deploy_runs if r["id"] == 100]
    assert run_job(world, tmp_path, 100)[0] == 0
    assert len(world.hook_calls) == 2


def test_the_workflow_is_limited_to_pushes_to_main_and_read_access():
    for expected in (
        f"workflows: ['{CI}', '{SONAR}']",
        "branches: [main]",
        "github.event.workflow_run.event == 'push'",
        "github.event.workflow_run.head_repository.full_name == github.repository",
        "permissions:\n  actions: read\n  contents: read\n",
        "group: deploy-api\n",
        "queue: max\n",
        "WAIT_SECONDS: '900'",
    ):
        assert expected in WORKFLOW
    # No third-party action and no checkout: nothing from the commit is executed.
    assert "uses:" not in WORKFLOW
    # The workflows it waits for keep these names.
    for file, name in (("ci.yml", CI), ("sonarqube.yml", SONAR)):
        text = (ROOT / ".github/workflows" / file).read_text(encoding="utf-8")
        assert text.startswith(f"name: {name}\n")


def test_render_does_not_deploy_by_itself_too():
    render = (ROOT / "render.yaml").read_text(encoding="utf-8")
    # Quotes matter: a bare off is the boolean false in YAML.
    assert "autoDeployTrigger: 'off'\n" in render

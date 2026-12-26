"""One command starts the project on this computer and leaves nothing behind."""

import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import OperationalError
from test_local_database import empty_url  # noqa: F401

from scripts import local_auth, local_database, local_run

ADMIN, EMPLOYEE = local_database.PEOPLE
ORIGIN = "http://127.0.0.1:5173"
SECRET = "de-prueba"


@pytest.fixture(autouse=True)
def _signals():
    """The command changes them, and pytest needs its own Ctrl+C."""
    names = ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP")
    before = {
        n: signal.getsignal(getattr(signal, n)) for n in names if hasattr(signal, n)
    }
    yield
    for name, handler in before.items():
        signal.signal(getattr(signal, name), handler)


def free_port():
    with socket.create_server(("127.0.0.1", 0)) as server:
        return server.getsockname()[1]


def ask(address, method, path, body=None, token=None):
    connection = http.client.HTTPConnection(address, timeout=5)
    headers = {"Content-Type": "application/json", "Origin": ORIGIN}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        connection.request(method, path, json.dumps(body or {}), headers)
        response = connection.getresponse()
        content = response.read()
        return response, json.loads(content) if content else None
    finally:
        connection.close()


def until(check, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return
        time.sleep(0.05)
    pytest.fail("It took too long")


def is_open(port):
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex(("127.0.0.1", port)) == 0


# --- The invented sign-in ---


@pytest.fixture
def auth():
    with local_auth.LocalAuth(SECRET, ORIGIN) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield server.address.removeprefix("http://")
        server.shutdown()


def sign_in(auth, email=ADMIN.email, password=SECRET):
    body = {"email": email, "password": password}
    return ask(auth, "POST", "/auth/v1/token?grant_type=password", body)


def test_each_person_signs_in_with_the_generated_password(auth):
    assert auth.startswith("127.0.0.1:")
    for person in local_database.PEOPLE:
        response, session = sign_in(auth, person.email.upper())
        assert response.status == 200
        assert response.getheader("Access-Control-Allow-Origin") == ORIGIN
        response, user = ask(
            auth, "GET", "/auth/v1/user", token=session["access_token"]
        )
        assert (response.status, user["id"]) == (200, str(person.id))


@pytest.mark.parametrize(
    ("email", "password"),
    [(ADMIN.email, "otra"), (ADMIN.email, None), ("nadie@example.com", SECRET)],
)
def test_nobody_else_signs_in(auth, email, password):
    response, body = sign_in(auth, email, password)
    assert (response.status, body["error_code"]) == (400, "invalid_credentials")


def test_a_session_can_be_renewed_and_closed(auth):
    _, session = sign_in(auth)
    refresh = {"refresh_token": session["refresh_token"]}
    renew = "/auth/v1/token?grant_type=refresh_token"
    response, renewed = ask(auth, "POST", renew, refresh)
    assert response.status == 200
    token = renewed["access_token"]
    assert ask(auth, "POST", "/auth/v1/logout", token=token)[0].status == 204
    assert ask(auth, "GET", "/auth/v1/user", token=token)[0].status == 401
    assert ask(auth, "POST", renew, refresh)[0].status == 400


def test_an_invented_token_and_another_address_are_rejected(auth):
    assert ask(auth, "GET", "/auth/v1/user", token="a.b.c")[0].status == 401
    assert ask(auth, "GET", "/auth/v1/user")[0].status == 401
    assert ask(auth, "GET", "/otra")[0].status == 404
    assert ask(auth, "POST", "/otra")[0].status == 404
    response, _ = ask(auth, "OPTIONS", "/auth/v1/token")
    assert response.status == 204
    assert "apikey" in response.getheader("Access-Control-Allow-Headers")


# --- What it checks before starting ---


@pytest.fixture
def computer(monkeypatch, tmp_path):
    """A computer with everything installed. Each test takes something away."""
    (tmp_path / "node_modules" / "vite").mkdir(parents=True)
    monkeypatch.setattr(local_run, "FRONTEND", tmp_path)
    state = SimpleNamespace(
        installed={"docker", "node"}, endpoint="npipe:////./pipe/docker", on=True
    )
    monkeypatch.setattr(
        local_run.shutil,
        "which",
        lambda name: name if name in state.installed else None,
    )

    def call(*command):
        if "context" in command:
            return SimpleNamespace(returncode=0, stdout=state.endpoint + "\n")
        return SimpleNamespace(returncode=0 if state.on else 1, stdout="")

    monkeypatch.setattr(local_run, "call", call)
    return state


def test_with_everything_installed_it_goes_on(computer):
    assert local_run.find_tools() == ("docker", "node")
    computer.endpoint = "unix:///var/run/docker.sock"
    assert local_run.find_tools() == ("docker", "node")


def test_it_explains_what_is_missing(computer):
    computer.on = False
    with pytest.raises(local_run.Problem, match="Docker está apagado"):
        local_run.find_tools()
    computer.endpoint = "tcp://192.0.2.1:2375"
    with pytest.raises(local_run.Problem, match="otra computadora"):
        local_run.find_tools()
    shutil.rmtree(local_run.FRONTEND / "node_modules")
    with pytest.raises(local_run.Problem, match="npm ci"):
        local_run.find_tools()
    computer.installed = {"docker"}
    with pytest.raises(local_run.Problem, match=r"Falta Node\.js"):
        local_run.find_tools()
    computer.installed = {"node"}
    with pytest.raises(local_run.Problem, match="Falta Docker"):
        local_run.find_tools()


def test_it_explains_a_missing_python_package(monkeypatch, capsys):
    for name in ("local_auth", "local_database"):
        monkeypatch.delitem(sys.modules, "scripts." + name)
        monkeypatch.delattr(sys.modules["scripts"], name)
    monkeypatch.setitem(sys.modules, "sqlalchemy", None)
    assert local_run.main() == 1
    output = capsys.readouterr().out
    assert "sqlalchemy" in output and "requirements.txt" in output


def test_it_explains_a_busy_port(monkeypatch, computer, capsys):
    with socket.create_server(("127.0.0.1", 0)) as other:
        port = other.getsockname()[1]
        monkeypatch.setattr(local_run, "API_PORT", port)
        assert local_run.main() == 1
    output = capsys.readouterr().out
    assert f"puerto {port}" in output and "Traceback" not in output
    local_run.require_free(port)


# --- Only this computer, and never an .env ---


def test_its_variables_win_and_only_accept_this_computer(monkeypatch):
    for name in ("DATABASE_URL", "VITE_SUPABASE_URL", "VITE_OTRA", "PGHOSTADDR"):
        monkeypatch.setenv(name, "https://real.example.com")
    local = "postgresql+psycopg2://postgres:c@127.0.0.1:5/local"
    variables = local_run.environment(local, "http://127.0.0.1:6")
    assert variables["DATABASE_URL"] == local
    assert variables["VITE_SUPABASE_URL"] == "http://127.0.0.1:6"
    assert "real.example.com" not in str(variables)
    for database, auth in (
        (
            "postgresql+psycopg2://postgres:c@db.example.com:5/local",
            "http://127.0.0.1:6",
        ),
        (local, "https://real.example.com"),
    ):
        with pytest.raises(ValueError, match=r"127\.0\.0\.1"):
            local_run.environment(database, auth)


def test_the_api_does_not_read_an_env_file(tmp_path):
    """The .env of the team points to the real database: here, a false one."""
    backend = tmp_path / "backend"
    shutil.copytree(local_run.BACKEND / "app", backend / "app")
    false = (
        "DATABASE_URL=postgresql://real.example.com/postgres\n"
        "VITE_SUPABASE_URL=https://real.example.com\n"
        "VITE_SUPABASE_PUBLISHABLE_KEY=real\n"
        "RENDER_GIT_COMMIT=leido-del-env\n"
    )
    for folder in (tmp_path, backend):
        (folder / ".env").write_text(false, encoding="utf-8")
    show = "from app.core.config import settings; print(settings.model_dump_json())"

    def settings(cwd, variables):
        done = subprocess.run(
            [sys.executable, "-c", show],
            cwd=cwd,
            env={**variables, "PYTHONPATH": str(backend)},
            capture_output=True,
            text=True,
            check=True,
        )
        return json.loads(done.stdout)

    local = local_run.environment(
        "postgresql+psycopg2://postgres:c@127.0.0.1:5/local", "http://127.0.0.1:6"
    )
    # The false file works: from the folder of the API it is read.
    assert settings(backend, local)["RENDER_GIT_COMMIT"] == "leido-del-env"
    with ExitStack() as stack:
        found = settings(local_run.empty_folder(stack), local)
    assert found["RENDER_GIT_COMMIT"] is None
    assert found["DATABASE_URL"] == local["DATABASE_URL"]
    assert found["VITE_SUPABASE_URL"] == "http://127.0.0.1:6"


def test_the_web_does_not_read_an_env_file():
    command = local_run.web_command("node")
    assert command[0] == "node"
    assert "envDir: false" in command[-1] and "strictPort: true" in command[-1]
    assert "host: '127.0.0.1'" in command[-1]


# --- The database in Docker ---


class Docker:
    """Notes what is asked to Docker and answers as it does."""

    def __init__(self, monkeypatch):
        self.calls, self.started, self.containers = [], [], set()
        self.has_image, self.pulls, self.alive, self.stuck = True, 0, True, False
        monkeypatch.setattr(local_run, "call", self.call)
        monkeypatch.setattr(local_run, "start", self.start)
        monkeypatch.setattr(local_run, "stop", lambda process: None)
        monkeypatch.setattr(local_run.subprocess, "run", self.pull)
        monkeypatch.setattr(local_run.time, "sleep", lambda seconds: None)
        monkeypatch.setattr(local_database, "load", self.load)
        self.loads = []

    def call(self, *command):
        self.calls.append(command)
        action, output, code = command[1], "", 0
        if action == "image":
            code = 0 if self.has_image else 1
        elif action == "port":
            output = "127.0.0.1:50123\n" if len(self.calls) > 3 else ""
        elif action == "rm" and not self.stuck:
            self.containers.discard(command[-1])
        elif action == "ps":
            output = "\n".join(self.containers)
        return SimpleNamespace(returncode=code, stdout=output)

    def pull(self, command, **_options):
        self.pulls += 1
        return SimpleNamespace(returncode=0 if self.has_image is None else 1)

    def start(self, command, **options):
        self.started.append((command, options))
        self.containers.add(command[command.index("--name") + 1])
        options["output"].write("no hay espacio\n")
        return SimpleNamespace(poll=lambda: None if self.alive else 1)

    def load(self, address):
        self.loads.append(address)
        if len(self.loads) < 3:
            raise OperationalError("connect", None, Exception("starting"))


@pytest.fixture
def docker(monkeypatch):
    return Docker(monkeypatch)


def test_the_database_only_listens_here_and_its_container_is_removed(docker):
    with ExitStack() as stack:
        address = local_run.start_database(stack, "docker")
        [(command, options)] = docker.started
        assert "127.0.0.1::5432" in command and "--rm" in command
        password = options["env"]["POSTGRES_PASSWORD"]
        assert password and password not in " ".join(command)
        assert address == (
            f"postgresql+psycopg2://postgres:{password}@127.0.0.1:50123/distribonilla_local"
        )
        # The first attempts find PostgreSQL still starting.
        assert docker.loads == [address] * 3
        [name] = docker.containers
    assert docker.containers == set() and docker.pulls == 0
    # Only its own container, by name.
    assert {call[-1] for call in docker.calls if call[1] == "rm"} == {name}


def test_it_downloads_postgresql_the_first_time(docker, capsys):
    docker.has_image = None
    with ExitStack() as stack:
        local_run.start_database(stack, "docker")
    assert docker.pulls == 1 and "primera vez" in capsys.readouterr().out
    docker.has_image = False
    with ExitStack() as stack, pytest.raises(local_run.Problem, match="descargar"):
        local_run.start_database(stack, "docker")


def test_it_shows_why_the_database_did_not_start(docker):
    docker.alive = False
    with pytest.raises(local_run.Problem, match="no hay espacio"), ExitStack() as stack:
        local_run.start_database(stack, "docker")
    assert docker.containers == set()


def test_it_says_how_to_remove_a_container_that_stays(docker):
    docker.stuck = True
    docker.containers = {"distribonilla-local-1"}
    with pytest.raises(local_run.Problem, match="docker rm -f distribonilla-local-1"):
        local_run.remove_container("docker", "distribonilla-local-1")


def test_waiting_ends_even_if_nothing_answers():
    process = SimpleNamespace(poll=lambda: None)
    with pytest.raises(local_run.Problem, match="La web no respondió"):
        local_run.wait_for(lambda: False, process, "La web", seconds=0.1)


# --- Everything together, with real processes ---

WEB = """
import os, sys, threading
from http.server import HTTPServer, SimpleHTTPRequestHandler
threading.Thread(target=lambda: (sys.stdin.read(), os._exit(0)), daemon=True).start()
HTTPServer(("127.0.0.1", {port}), SimpleHTTPRequestHandler).serve_forever()
"""


@pytest.fixture
def project(monkeypatch, tmp_path, empty_url):  # noqa: F811
    """The real API and sign-in. PostgreSQL is the one of the tests, not a container."""
    shutil.copytree(local_run.BACKEND / "app", tmp_path / "app")
    shutil.copytree(local_run.BACKEND / "scripts", tmp_path / "scripts")
    monkeypatch.setattr(local_run, "BACKEND", tmp_path)
    monkeypatch.setattr(local_run, "FRONTEND", tmp_path)
    monkeypatch.setattr(local_run, "API_PORT", free_port())
    monkeypatch.setattr(local_run, "WEB_PORT", free_port())
    monkeypatch.setattr(local_run, "find_tools", lambda: ("docker", "node"))
    web = [sys.executable, "-c", WEB.format(port=local_run.WEB_PORT)]
    monkeypatch.setattr(local_run, "web_command", lambda node: web)

    def database(stack, docker):
        local_database.load(empty_url)
        return empty_url

    monkeypatch.setattr(local_run, "start_database", database)
    return tmp_path


def test_it_starts_reloads_and_leaves_nothing_running(project, monkeypatch, capsys):
    monkeypatch.setattr(local_run.secrets, "token_hex", lambda size: SECRET)
    api = f"127.0.0.1:{local_run.API_PORT}"
    seen, failures = {}, []

    def person():
        try:
            until(lambda: "Ctrl+C" in seen.setdefault("text", "") + read())
            body = {"email": ADMIN.email, "password": SECRET}
            _, session = ask(api, "POST", "/api/auth/login", body)
            token = session["access_token"]
            _, seen["me"] = ask(api, "GET", "/api/v1/users/me", token=token)
            _, seen["ready"] = ask(api, "GET", "/ready")
            main = project / "app" / "main.py"
            code = main.read_text(encoding="utf-8")
            # A mistake stops the API, not the rest. Correcting it starts it again.
            main.write_text("esto no es Python", encoding="utf-8")
            until(lambda: not is_open(local_run.API_PORT))
            until(lambda: "La API se detuvo" in seen["text"] + read())
            changed = code.replace(
                '"status": "ok", "commit"', '"status": "otro", "commit"'
            )
            main.write_text(changed, encoding="utf-8")
            until(lambda: is_open(local_run.API_PORT))
            _, seen["health"] = ask(api, "GET", "/health")
        except BaseException as error:  # noqa: BLE001
            failures.append(error)
        finally:
            signal.raise_signal(signal.SIGINT)

    def read():
        seen["text"] += capsys.readouterr().out
        return seen["text"]

    threading.Thread(target=person, daemon=True).start()
    code = local_run.main()
    assert failures == []
    text = seen["text"] + capsys.readouterr().out
    assert code == 0, text
    assert seen["me"] == {"nombre": ADMIN.name, "rol": ADMIN.role}
    assert (seen["ready"], seen["health"]["status"]) == ({"status": "ok"}, "otro")
    for shown in (ADMIN.email, EMPLOYEE.email, SECRET, str(local_run.WEB_PORT)):
        assert shown in text
    assert "Todo apagado y borrado" in text
    assert not is_open(local_run.API_PORT) and not is_open(local_run.WEB_PORT)


def test_interrupting_halfway_also_stops_what_had_started(project, monkeypatch):
    folders = []
    original = local_run.empty_folder

    def folder(stack):
        folders.append(Path(original(stack)))
        return folders[-1]

    def web_that_is_interrupted(node):
        assert is_open(local_run.API_PORT)
        raise KeyboardInterrupt

    monkeypatch.setattr(local_run, "empty_folder", folder)
    monkeypatch.setattr(local_run, "web_command", web_that_is_interrupted)
    assert local_run.main() == 0
    assert not is_open(local_run.API_PORT)
    assert folders and not any(path.exists() for path in folders)


def test_it_closes_everything_if_the_web_stops(project, monkeypatch, capsys):
    web = [sys.executable, "-c", "raise SystemExit(3)"]
    monkeypatch.setattr(local_run, "web_command", lambda node: web)
    assert local_run.main() == 1
    assert "La web no arrancó" in capsys.readouterr().out
    assert not is_open(local_run.API_PORT)


def test_a_program_that_dies_later_ends_the_run():
    api = SimpleNamespace(process=SimpleNamespace(poll=lambda: None))
    dead = SimpleNamespace(poll=lambda: 1)
    with pytest.raises(local_run.Problem, match="La base se detuvo"):
        local_run.keep_running(api, {"La base": dead})


def test_a_program_that_ignores_the_order_is_killed():
    deaf = local_run.start(
        [sys.executable, "-c", "import time; time.sleep(60)"], env=dict(os.environ)
    )
    local_run.stop(deaf, seconds=0.2)
    assert deaf.poll() is not None


def test_the_api_does_not_outlive_a_launcher_that_is_killed():
    """As when the window is closed: nobody has time to clean up."""
    port = free_port()
    launcher = f"""
import time
from scripts import local_run
local_run.API_PORT = {port}
variables = local_run.environment(
    "postgresql+psycopg2://postgres:c@127.0.0.1:5/local", "http://127.0.0.1:6"
)
api = local_run.Api(variables, ".")
api.start()
time.sleep(60)
"""
    process = subprocess.Popen([sys.executable, "-c", launcher], cwd=local_run.BACKEND)
    try:
        until(lambda: is_open(port))
    finally:
        process.kill()
        process.wait()
    until(lambda: not is_open(port))

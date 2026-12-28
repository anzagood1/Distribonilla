"""Start the whole project on this computer, without the real database.

From `backend`, with its virtual environment: python -m scripts.local_run

PostgreSQL runs in Docker with invented data, next to an invented sign-in, the API and
the web. Ctrl+C stops everything and deletes what it created. It never reads an .env.
"""

import http.client
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path

HOST = "127.0.0.1"
API_PORT, WEB_PORT = 8000, 5173
IMAGE = "postgres:17-alpine"
BACKEND = Path(__file__).resolve().parents[1]
FRONTEND = BACKEND.parent / "frontend"

# The container lives as long as its input is open: if this program dies, so does it.
POSTGRES = "docker-entrypoint.sh postgres & cat > /dev/null"
API = "import sys; from scripts.local_run import serve_api; serve_api(int(sys.argv[1]))"
WEB = """
import {{ createServer }} from 'vite';
const server = await createServer({{
  envDir: false, server: {{ host: '127.0.0.1', port: {port}, strictPort: true }},
}});
await server.listen();
process.stdin.on('end', () => process.exit()).resume();
"""


class Problem(Exception):
    """Something the person can fix. Its text is all they need to read."""


def say(message: str) -> None:
    print(message, flush=True)


# --- Before starting ---


def call(*command: str) -> subprocess.CompletedProcess:
    return subprocess.run(command, check=False, capture_output=True, encoding="utf-8")


def find_tools() -> tuple[str, str]:
    docker, node = shutil.which("docker"), shutil.which("node")
    if not docker:
        raise Problem("Falta Docker. Instala Docker Desktop, ábrelo y repite.")
    if not node:
        raise Problem("Falta Node.js. Instala la versión 24 y abre otra terminal.")
    if not (FRONTEND / "node_modules" / "vite").is_dir():
        raise Problem("Falta instalar la web. En la carpeta frontend ejecuta: npm ci")
    endpoint = call(
        docker, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"
    ).stdout.strip()
    if endpoint and not endpoint.startswith(("npipe:////./", "unix://")):
        raise Problem("Docker apunta a otra computadora. Usa el Docker de esta.")
    if call(docker, "version", "--format", "{{.Server.Version}}").returncode:
        raise Problem("Docker está apagado. Abre Docker Desktop, espera y repite.")
    return docker, node


def require_free(port: int) -> None:
    busy = Problem(
        f"El puerto {port} está ocupado. Cierra el programa que lo usa (quizá otra "
        "terminal con este proyecto) y repite."
    )
    # Windows lets two programs share a port, so asking for it is not enough.
    with socket.socket() as probe:
        probe.settimeout(1)
        if probe.connect_ex((HOST, port)) == 0:
            raise busy
    try:
        with socket.create_server((HOST, port)):
            pass
    except OSError:
        raise busy from None


def environment(database: str, auth: str) -> dict[str, str]:
    """The variables of the API and the web. They win over any .env."""
    from scripts.local_database import require_local

    api = f"http://127.0.0.1:{API_PORT}"
    for address in (database, auth, api):
        require_local(address)
    # PostgreSQL would obey PGHOSTADDR even with another address in the URL.
    inherited = {
        name: value
        for name, value in os.environ.items()
        if not name.upper().startswith(("PG", "VITE_"))
    }
    return {
        **inherited,
        "DATABASE_URL": database,
        "CORS_ORIGINS": f"http://127.0.0.1:{WEB_PORT}",
        "VITE_API_URL": api,
        "VITE_SUPABASE_URL": auth,
        "VITE_SUPABASE_PUBLISHABLE_KEY": "local",
        "PYTHONPATH": str(BACKEND),
    }


def empty_folder(stack: ExitStack) -> Path:
    """The API looks for an .env here and one level up: neither exists."""
    temporary = tempfile.TemporaryDirectory(
        prefix="distribonilla-local-", ignore_cleanup_errors=True
    )
    folder = Path(stack.enter_context(temporary)) / "api"
    folder.mkdir()
    return folder


# --- Programs ---


def start(command: list[str], *, env: dict, cwd=None, output=None) -> subprocess.Popen:
    """Out of reach of Ctrl+C: only this program decides when the others end.

    Each one ends when its input closes, which also happens if this program is killed.
    """
    return subprocess.Popen(
        command,
        env=env,
        cwd=cwd,
        stdin=subprocess.PIPE,
        stdout=output,
        stderr=output,
        start_new_session=True,
        creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
    )


def stop(process: subprocess.Popen, seconds: float = 10) -> None:
    process.stdin.close()
    try:
        process.wait(seconds)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def wait_for(check: Callable[[], bool], process, name: str, seconds: float = 90):
    end = time.monotonic() + seconds
    while not check():
        if process.poll() is not None:
            raise Problem(f"{name} no arrancó. El motivo está arriba.")
        if time.monotonic() > end:
            raise Problem(f"{name} no respondió a tiempo. Repite el comando.")
        time.sleep(0.2)


def answers(port: int, path: str) -> bool:
    connection = http.client.HTTPConnection(HOST, port, timeout=5)
    try:
        connection.request("GET", path)
        return connection.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


# --- Database ---


def remove_container(docker: str, name: str) -> None:
    for _ in range(20):
        call(docker, "rm", "-f", name)
        left = call(docker, "ps", "-aq", "--filter", f"name=^{name}$")
        if left.returncode == 0 and not left.stdout.strip():
            return
        time.sleep(0.5)
    raise Problem(f"Quedó un contenedor. Bórralo con: docker rm -f {name}")


def start_database(stack: ExitStack, docker: str) -> str:
    from sqlalchemy.exc import OperationalError

    from scripts import local_database

    if call(docker, "image", "inspect", IMAGE).returncode:
        say("Descargando PostgreSQL (solo la primera vez)...")
        if subprocess.run([docker, "pull", IMAGE], check=False).returncode:
            raise Problem("No se pudo descargar PostgreSQL. Revisa tu internet.")

    password = secrets.token_hex(16)
    name = "distribonilla-local-" + secrets.token_hex(4)
    log = stack.enter_context(tempfile.TemporaryFile("w+", encoding="utf-8"))  # noqa: SIM115
    stack.callback(remove_container, docker, name)
    # fmt: off
    process = start(
        [
            docker, "run", "--rm", "--interactive", "--name", name,
            "--publish", f"{HOST}::5432", "--tmpfs", "/var/lib/postgresql/data",
            "--env", "POSTGRES_PASSWORD", "--env", "POSTGRES_DB=distribonilla_local",
            IMAGE, "sh", "-c", POSTGRES,
        ],
        env={**os.environ, "POSTGRES_PASSWORD": password},
        output=log,
    )
    # fmt: on
    stack.callback(stop, process)
    address = ""

    def loaded() -> bool:
        nonlocal address
        published = call(docker, "port", name, "5432/tcp").stdout.strip()
        if not published:
            return False
        address = (
            f"postgresql+psycopg2://postgres:{password}@{published}/distribonilla_local"
        )
        try:
            local_database.load(address)
        except OperationalError:
            return False  # Still starting.
        return True

    try:
        wait_for(loaded, process, "La base")
    except Problem as problem:
        log.seek(0)
        raise Problem(f"{log.read()[-1500:]}\n{problem}") from None
    return address


# --- API ---


def leave_with_launcher() -> None:
    # Without Python's own buffer, which complains if the API ends by itself meanwhile.
    while os.read(sys.stdin.fileno(), 1):
        pass
    os._exit(0)


def serve_api(port: int) -> None:
    import uvicorn

    threading.Thread(target=leave_with_launcher, daemon=True).start()
    uvicorn.run("app.main:app", host=HOST, port=port)


class Api:
    """Restarted here: on Windows, `uvicorn --reload` sends Ctrl+C to the whole console."""

    def __init__(self, env: dict, folder):
        self.env, self.folder, self.process = env, folder, None

    def start(self) -> None:
        command = [sys.executable, "-c", API, str(API_PORT)]
        self.process = start(command, env=self.env, cwd=self.folder)

    def stop(self) -> None:
        if self.process:
            stop(self.process)


def saved_at(path: Path) -> int:
    try:
        return path.stat().st_mtime_ns
    except FileNotFoundError:  # Some editors replace the file.
        return 0


def keep_running(api: Api, others: dict[str, subprocess.Popen]) -> None:
    """Until Ctrl+C. Saving a file of the API starts it again."""

    def files() -> dict[Path, int]:
        return {path: saved_at(path) for path in (BACKEND / "app").rglob("*.py")}

    seen, warned = files(), False
    while True:
        for name, process in others.items():
            if process.poll() is not None:
                raise Problem(f"{name} se detuvo.")
        now = files()
        if now != seen:
            say("Cambió el servidor: la API se reinicia.")
            seen, warned = now, False
            api.stop()
            api.start()
        elif not warned and api.process.poll() is not None:
            warned = True
            say("La API se detuvo. Corrige el error y guarda: se inicia sola.")
        time.sleep(0.5)


# --- Web ---


def web_command(node: str) -> list[str]:
    return [node, "--input-type=module", "--eval", WEB.format(port=WEB_PORT)]


# --- All together ---


def run(stack: ExitStack) -> None:
    try:
        from scripts.local_auth import LocalAuth
        from scripts.local_database import PEOPLE
    except ModuleNotFoundError as error:
        raise Problem(
            f"Falta el paquete de Python {error.name}. En la carpeta backend ejecuta: "
            "python -m pip install -r requirements.txt (con el Python de .venv)"
        ) from None

    docker, node = find_tools()
    for port in (API_PORT, WEB_PORT):
        require_free(port)

    say("Preparando la base, la API y la web...")
    folder = empty_folder(stack)
    database = start_database(stack, docker)
    password = secrets.token_hex(6)
    web_address = f"http://127.0.0.1:{WEB_PORT}"
    auth = stack.enter_context(LocalAuth(password, web_address))
    threading.Thread(target=auth.serve_forever, daemon=True).start()
    stack.callback(auth.shutdown)
    env = environment(database, auth.address)

    api = Api(env, folder)
    stack.callback(api.stop)
    api.start()
    wait_for(lambda: answers(API_PORT, "/ready"), api.process, "La API")
    web = start(web_command(node), env=env, cwd=FRONTEND)
    stack.callback(stop, web)
    wait_for(lambda: answers(WEB_PORT, "/"), web, "La web")

    say(f"\nListo. Abre {web_address}\n")
    for person in PEOPLE:
        say(f"  {person.role + ':':<15}{person.email}")
    say(f"  {'Contraseña:':<15}{password}   (la misma para los dos)\n")
    say("Son datos inventados. Para apagar y borrar todo: Ctrl+C\n")
    try:
        keep_running(api, {"La web": web})
    finally:
        say("Apagando...")


def main() -> int:
    for name in ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), signal.default_int_handler)
    try:
        with ExitStack() as stack:
            try:
                run(stack)
            finally:
                # A second Ctrl+C must not leave the cleaning halfway.
                signal.signal(signal.SIGINT, signal.SIG_IGN)
    except KeyboardInterrupt:
        say("Todo apagado y borrado.")
        return 0
    except Problem as problem:
        say(f"\n{problem}")
        return 1


if __name__ == "__main__":
    sys.exit(main())

"""Limits, receipts and failure reports of the inventory API."""

import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from supabase_auth.errors import AuthApiError, AuthRetryableError, AuthUnknownError
from test_inventory_exits import make_db
from test_inventory_exits_postgres import pg_api, state  # noqa: F401
from test_inventory_read_auth import BEARER, READS, auth_provider  # noqa: F401

from app.api.dependencies import get_current_user, get_db
from app.api.endpoints import inventory_exits
from app.main import app
from app.models.inventory import IdempotencyKey, MovimientoInventario, Usuario
from app.models.item import Item

INT_MAX = 2_147_483_647
REASONS = {"entries": "Compra", "exits": "merma"}
BOTH = pytest.mark.parametrize("route", list(REASONS))
POSTGRES = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)


def post(route, quantity=2, key=None):
    with TestClient(app) as client:
        return client.post(
            f"/api/v1/inventory/{route}",
            json={
                "producto_id": 1,
                "cantidad": quantity,
                "motivo": REASONS[route],
            },
            headers={} if key is None else {"Idempotency-Key": key},
        )


@pytest.fixture
def serve():
    """Serve one product without a database; returns what each request adds."""

    def start(existing=None, **product):
        values = {"id": 1, "activo": True, "stock_actual": 5, **product}
        db, added, _ = make_db(Item(**values), existing)
        app.dependency_overrides[get_db] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: Usuario(id=7, activo=True)
        return db, added

    yield start
    app.dependency_overrides.clear()


@BOTH
@pytest.mark.parametrize("quantity", [INT_MAX + 1, 3_000_000_000, 10**30])
def test_quantity_the_database_cannot_store_is_422(serve, route, quantity):
    _, added = serve()
    assert post(route, quantity).status_code == 422
    assert not added


@pytest.mark.parametrize(("stock", "status"), [(0, 201), (1, 422), (INT_MAX, 422)])
def test_entry_that_overflows_the_stock_is_422(serve, stock, status):
    _, added = serve(stock_actual=stock)
    assert post("entries", INT_MAX).status_code == status
    assert bool(added) == (status == 201)


@BOTH
@pytest.mark.parametrize("key", ["", " ", "\t ", "\x1f"])
def test_blank_key_is_422(serve, route, key):
    _, added = serve()
    assert post(route, key=key).status_code == 422
    assert not added


@BOTH
def test_key_is_still_trimmed(serve, route):
    _, added = serve()
    assert post(route, key=" k 1 ").status_code == 201
    assert [row.key for row in added if isinstance(row, IdempotencyKey)] == ["k 1"]


@pytest.mark.parametrize(
    ("route", "field"),
    [("entries", "motivo"), ("entries", "notas"), ("exits", "notas")],
)
def test_null_character_in_a_movement_is_422(serve, route, field):
    """PostgreSQL cannot store it: without this check the answer is a 500."""
    _, added = serve()
    body = {"producto_id": 1, "cantidad": 2, "motivo": REASONS[route]}
    with TestClient(app) as client:
        response = client.post(
            f"/api/v1/inventory/{route}", json={**body, field: "Antes\x00después"}
        )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", field]
    assert not added


@pytest.mark.parametrize("params", [{}, {"from_date": "9999-12-31"}])
def test_last_representable_day_is_a_valid_filter(client, db_session, params):
    app.dependency_overrides[get_current_user] = lambda: Usuario(id=1, activo=True)
    db_session.add(Item(id=1, codigo="A", nombre="A", precio_unitario=1))
    db_session.commit()
    response = client.get(
        "/api/v1/inventory/items/1/movements",
        params={"to_date": "9999-12-31", **params},
    )
    assert (response.status_code, response.json()) == (200, [])


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (httpx.ConnectError("private host"), 503),
        (httpx.ReadTimeout("private host"), 503),
        (AuthRetryableError("private host", 503), 503),
        (AuthRetryableError("private host", 0), 503),
        (AuthUnknownError("private host", ValueError("private")), 503),
        (AuthApiError("private host", 500, "unexpected_failure"), 503),
        (AuthApiError("private host", 429, "over_request_rate_limit"), 503),
        (AuthApiError("private token", 401, "bad_jwt"), 401),
        (AuthApiError("private token", 403, "bad_jwt"), 401),
        (AuthApiError("private token", 404, "user_not_found"), 401),
    ],
)
@pytest.mark.parametrize("path", READS)
def test_auth_outage_is_not_an_invalid_token(
    client, request, caplog, path, error, status
):
    request.getfixturevalue("auth_provider").side_effect = error
    response = client.get(path, headers=BEARER)
    assert response.status_code == status
    assert ("WWW-Authenticate" in response.headers) == (status == 401)
    assert "private" not in response.text + caplog.text
    assert (type(error).__name__ in caplog.text) == (status == 503)


def violation():
    class NotNullViolation(Exception):
        pass

    return IntegrityError(
        "INSERT private", {"motivo": "private"}, NotNullViolation("private")
    )


@BOTH
@pytest.mark.parametrize(
    ("error", "name"),
    [
        (violation(), "IntegrityError (NotNullViolation)"),
        (SQLAlchemyError("private"), "SQLAlchemyError"),
        (RuntimeError("private"), "RuntimeError"),
    ],
    ids=["integrity", "database", "unexpected"],
)
def test_failed_movement_logs_only_the_error_class(serve, caplog, route, error, name):
    db, _ = serve()
    db.flush.side_effect = error
    response = post(route, key="secret-key")
    assert response.status_code == 500
    records = [r for r in caplog.records if r.name.startswith("app.")]
    assert [r.levelno for r in records] == [logging.ERROR]
    assert records[0].getMessage().endswith(": " + name)
    assert records[0].exc_info is None
    assert "private" not in caplog.text and "secret-key" not in caplog.text


def test_failed_receipt_lookup_logs_the_error_class(serve, caplog):
    db, _ = serve()
    db.query(IdempotencyKey).first.side_effect = SQLAlchemyError("private")
    assert post("entries", key="secret-key").status_code == 500
    assert "SQLAlchemyError" in caplog.text
    assert "private" not in caplog.text and "secret-key" not in caplog.text


def test_database_errors_hide_statement_parameters():
    from app.db.session import engine

    assert engine.hide_parameters


def test_entry_replay_survives_product_deactivation(serve):
    _, added = serve()
    first = post("entries", key="k")
    receipt = next(row for row in added if isinstance(row, IdempotencyKey))
    _, added = serve(receipt, activo=False)
    replay = post("entries", key="k")
    assert replay.status_code == first.status_code == 201
    assert replay.json() == first.json()
    assert post("entries", 3, key="k").status_code == 409
    assert not added
    serve(activo=False)
    assert post("entries", key="new").status_code == 404


@pytest.mark.parametrize(
    ("elapsed", "replayed"),
    [(timedelta(hours=24, seconds=-1), True), (timedelta(hours=24), False)],
)
def test_exit_receipt_lasts_24_hours(serve, monkeypatch, elapsed, replayed):
    class Clock(datetime):
        current = datetime(2026, 12, 24, 4, 59).astimezone()

        @classmethod
        def now(cls, tz=None):
            return cls.current.astimezone(tz)

    monkeypatch.setattr(inventory_exits, "datetime", Clock)
    _, added = serve()
    assert post("exits", key="k").status_code == 201
    receipt = next(row for row in added if isinstance(row, IdempotencyKey))
    Clock.current += elapsed
    _, added = serve(receipt)
    assert post("exits", key="k").status_code == 201
    assert any(isinstance(row, MovimientoInventario) for row in added) != replayed


@POSTGRES
def test_limits_in_postgresql(request: pytest.FixtureRequest):
    _, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.get(Item, 1).stock_actual = INT_MAX - 4
    for route, quantity in (
        ("entries", 5),
        ("entries", INT_MAX + 1),
        ("exits", 10**12),
    ):
        assert post(route, quantity, key="k").status_code == 422
    assert state(factory) == (INT_MAX - 4, [], 0)
    assert post("entries", 4, key="k").status_code == 201
    assert state(factory)[0] == INT_MAX
    with TestClient(app) as client:
        rows = client.get(
            "/api/v1/inventory/items/1/movements", params={"to_date": "9999-12-31"}
        )
    assert [row["cantidad"] for row in rows.json()] == [4]


@POSTGRES
def test_entry_replay_survives_deactivation_in_postgresql(
    request: pytest.FixtureRequest,
):
    _, factory = request.getfixturevalue("pg_api")
    first = post("entries", key="k")
    with factory.begin() as session:
        session.get(Item, 1).activo = False
    replay = post("entries", key="k")
    assert (replay.status_code, replay.json()) == (201, first.json())
    assert post("entries", key="new").status_code == 404
    assert state(factory) == (7, [("entrada", 2, 5, 7, 1)], 1)


@POSTGRES
def test_simultaneous_entries_are_serialized(request: pytest.FixtureRequest):
    engine, factory = request.getfixturevalue("pg_api")
    both_inserting = threading.Barrier(2)

    def meet(_conn, _cursor, statement, _params, _context, _many):
        # With the product lock only one request gets here, so the wait must expire.
        if statement.startswith("INSERT INTO movimientos_inventario"):
            try:
                both_inserting.wait(timeout=2)
            except threading.BrokenBarrierError:
                pass

    event.listen(engine, "before_cursor_execute", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(post, "entries", n, f"k{n}") for n in (3, 4)]
            statuses = [f.result(timeout=20).status_code for f in futures]
    finally:
        event.remove(engine, "before_cursor_execute", meet)
    assert statuses == [201, 201]
    stock, moves, receipts = state(factory)
    assert (stock, receipts) == (12, 2)
    (_, first, *balance), (_, second, *final) = sorted(moves, key=lambda m: m[2])
    assert balance == [5, 5 + first, 1]
    assert final == [5 + first, 12, 1] and {first, second} == {3, 4}

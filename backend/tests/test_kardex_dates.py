"""Kardex days are Ecuador's days, whatever the server or database time zone."""

import os
from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_inventory_exits_postgres import pg_api  # noqa: F401

from app.api.dependencies import get_current_user
from app.main import app
from app.models.inventory import MovimientoInventario, Usuario
from app.models.item import Item
from app.services.local_dates import local_date, utc_bounds

# Local time in Guayaquil -> the instant stored in the database.
MOMENTS = {
    "20 23:59": datetime(2026, 11, 21, 4, 59, 59, 999999, UTC),
    "21 00:00": datetime(2026, 11, 21, 5, 0, tzinfo=UTC),
    "21 18:59": datetime(2026, 11, 21, 23, 59, tzinfo=UTC),
    "21 19:00": datetime(2026, 11, 22, 0, 0, tzinfo=UTC),
    "21 21:17": datetime(2026, 11, 22, 2, 17, tzinfo=UTC),
    "21 21:39": datetime(2026, 11, 22, 2, 39, tzinfo=UTC),
    "21 23:59": datetime(2026, 11, 22, 4, 59, tzinfo=UTC),
    "22 00:00": datetime(2026, 11, 22, 5, 0, tzinfo=UTC),
}
ALL = list(MOMENTS)
DAY = date(2026, 11, 21)
RANGES = pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"from_date": DAY, "to_date": DAY}, ALL[1:7]),
        ({"from_date": DAY}, ALL[1:]),
        ({"to_date": DAY}, ALL[:7]),
        ({}, ALL),
    ],
    ids=["one-day", "only-from", "only-to", "no-filter"],
)


def add_moments(session):
    session.add_all(
        MovimientoInventario(
            id=i,
            producto_id=1,
            tipo="entrada",
            cantidad=1,
            motivo=label,
            fecha=moment,
            usuario_id=1,
            stock_anterior=0,
            stock_resultante=1,
        )
        for i, (label, moment) in enumerate(MOMENTS.items(), 1)
    )


def read(client, params):
    response = client.get("/api/v1/inventory/items/1/movements", params=params)
    assert response.status_code == 200
    return [row["motivo"] for row in response.json()]


@RANGES
def test_filter_uses_guayaquil_days(client, db_session, monkeypatch, params, expected):
    monkeypatch.setitem(
        app.dependency_overrides, get_current_user, lambda: Usuario(id=1, activo=True)
    )
    db_session.add(Usuario(id=1, auth_user_id=uuid4(), activo=True))
    db_session.add(Item(id=1, codigo="A", nombre="A", precio_unitario=1))
    db_session.flush()
    add_moments(db_session)
    db_session.commit()
    assert read(client, params) == expected


@pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)
@RANGES
def test_filter_uses_guayaquil_days_in_postgresql(
    request: pytest.FixtureRequest, params, expected
):
    _, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        add_moments(session)
    with TestClient(app) as client:
        assert read(client, params) == expected


def test_bounds_are_utc_and_end_is_exclusive():
    start, end = MOMENTS["21 00:00"], MOMENTS["22 00:00"]
    assert utc_bounds(DAY, DAY) == (start, end)
    assert utc_bounds(DAY, None) == (start, None)
    assert utc_bounds(None, DAY) == (None, end)
    assert utc_bounds(None, None) == (None, None)


def test_local_date_matches_the_filter():
    days = [local_date(moment).day for moment in MOMENTS.values()]
    assert days == [20, 21, 21, 21, 21, 21, 21, 22]

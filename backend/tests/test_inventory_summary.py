"""GRUPO5-23: figures of the home page."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from test_inventory_exits_postgres import TEST_URL, pg_api  # noqa: F401
from test_inventory_read_auth import BEARER, auth_provider  # noqa: F401

from app.api.dependencies import get_current_user
from app.main import app
from app.models.inventory import MovimientoInventario, Usuario
from app.models.item import Item
from app.services import inventory_summary

SUMMARY = "/api/v1/inventory/summary"
ITEMS = "/api/v1/inventory/items/"
# 26 December, 00:30 in Ecuador.
NOW = datetime(2026, 12, 26, 5, 30, tzinfo=UTC)


@pytest.fixture(params=["sqlite", "postgresql"])
def api(request, monkeypatch):
    """The API and a function that stores rows, in both databases."""
    monkeypatch.setattr(inventory_summary, "utc_now", lambda: NOW)
    if request.param == "sqlite":
        client = request.getfixturevalue("client")
        db = request.getfixturevalue("db_session")
        app.dependency_overrides[get_current_user] = lambda: Usuario(id=1, activo=True)

        def store(*rows):
            db.add_all(rows)
            db.commit()

        store(Usuario(id=1, auth_user_id=uuid.uuid4(), nombre="Rosa", activo=True))
        yield client, store
        return
    if not TEST_URL:
        pytest.skip("Disposable PostgreSQL is not configured")
    _engine, factory = request.getfixturevalue("pg_api")

    def store(*rows):
        with factory.begin() as session:
            # Without the trigger, so that each test decides the stock.
            session.connection().exec_driver_sql(
                "ALTER TABLE movimientos_inventario DISABLE TRIGGER trg_movimiento_stock"
            )
            session.add_all(rows)

    with factory.begin() as session:
        session.delete(session.get(Item, 1))
        session.get(Usuario, 1).nombre = "Rosa"
    with TestClient(app) as client:
        yield client, store


def product(id, stock, minimum=5, **values):
    values = {"codigo": f"P{id}", "nombre": f"Producto {id}", **values}
    return Item(
        id=id, precio_unitario=1, stock_actual=stock, stock_minimo=minimum, **values
    )


def movement(product_id, kind, quantity, moment):
    return MovimientoInventario(
        producto_id=product_id,
        tipo=kind,
        cantidad=quantity,
        motivo="Compra" if kind == "entrada" else "merma",
        fecha=moment,
        usuario_id=1,
        stock_anterior=0,
        stock_resultante=0,
    )


def test_an_empty_inventory_answers_zeros(api):
    client, _ = api
    body = client.get(SUMMARY).json()
    assert {key: body[key] for key in body if key != "dias"} == {
        "activos": 0,
        "stock_bajo": 0,
        "agotados": 0,
        "inactivos": 0,
        "por_reponer": [],
        "movimientos_recientes": [],
    }
    assert body["dias"] == [
        {"fecha": f"2026-12-{day}", "entradas": 0, "salidas": 0}
        for day in range(20, 27)
    ]


def test_figures_match_the_filters_of_the_products_page(api):
    client, store = api
    store(
        product(1, 6),
        product(2, 5),
        product(3, 1),
        product(4, 0),
        # Out of stock also without a minimum.
        product(5, 0, 0),
        product(6, 1, 0),
        # An inactive product only counts as inactive.
        product(7, 0, activo=False),
        product(8, 2, activo=False),
    )
    body = client.get(SUMMARY).json()
    counts = ("activos", "stock_bajo", "agotados", "inactivos")
    assert [body[name] for name in counts] == [6, 2, 2, 2]

    # The same rules as productFilters, in frontend/src/utils/products.ts.
    listed = client.get(ITEMS).json()
    active = [item for item in listed if item["activo"]]
    low = [item for item in active if item["stock_bajo"] and item["stock_actual"]]
    out = [item for item in active if item["stock_actual"] == 0]
    assert [body[name] for name in counts] == [
        len(active),
        len(low),
        len(out),
        len(listed) - len(active),
    ]
    # Out of stock first, also without a minimum. Then low stock, the furthest from its minimum first.
    assert [item["id"] for item in body["por_reponer"]] == [4, 5, 3, 2]


def test_at_most_five_products_to_restock(api):
    client, store = api
    store(*(product(id, 0, id) for id in range(1, 8)))
    body = client.get(SUMMARY).json()
    assert body["agotados"] == 7
    assert [item["id"] for item in body["por_reponer"]] == [7, 6, 5, 4, 3]


def test_out_of_stock_goes_first_even_when_more_is_missing_of_others(api):
    client, store = api
    store(
        # They miss more units than any product without stock.
        *(product(id, 85, 100 + id) for id in range(1, 6)),
        product(6, 0, 3, nombre="Zapato"),
        product(7, 0, 0),
        product(8, 0, 3, nombre="Gorra"),
        product(9, 0, 3, nombre="Gorra"),
    )
    body = client.get(SUMMARY).json()
    # The same shortage goes by name, and the same name by id.
    assert [item["id"] for item in body["por_reponer"]] == [8, 9, 6, 7, 5]


def test_the_five_newest_movements_say_product_and_person(api):
    client, store = api
    store(product(1, 9, nombre="Camisa", talla="M"), product(2, 9, activo=False))
    store(
        *(
            movement(1, "entrada", quantity, NOW - timedelta(days=quantity))
            for quantity in range(1, 7)
        ),
        movement(2, "salida", 40, NOW - timedelta(days=1)),
    )
    recent = client.get(SUMMARY).json()["movimientos_recientes"]
    # With the same date, the last one that was saved goes first.
    assert [(row["tipo"], row["cantidad"]) for row in recent] == [
        ("salida", 40),
        ("entrada", 1),
        ("entrada", 2),
        ("entrada", 3),
        ("entrada", 4),
    ]
    assert datetime.fromisoformat(recent[1].pop("fecha")).replace(
        tzinfo=UTC
    ) == NOW - timedelta(days=1)
    recent[1].pop("id")
    assert recent[1] == {
        "tipo": "entrada",
        "cantidad": 1,
        "motivo": "Compra",
        "producto_id": 1,
        "producto_nombre": "Camisa",
        "producto_talla": "M",
        "usuario_nombre": "Rosa",
    }


def test_units_per_day_use_the_days_of_ecuador(api):
    client, store = api
    store(product(1, 9))
    midnight = datetime(2026, 12, 26, 5, tzinfo=UTC)
    second = timedelta(seconds=1)
    store(
        movement(1, "entrada", 3, midnight),
        movement(1, "entrada", 4, NOW),
        movement(1, "salida", 2, NOW),
        # 25 December at 23:59:59 in Ecuador, already 26 in UTC.
        movement(1, "salida", 10, midnight - second),
        # The first instant of the seven days, and the one before.
        movement(1, "entrada", 20, midnight - timedelta(days=6)),
        movement(1, "entrada", 500, midnight - timedelta(days=6) - second),
        # A clock that runs ahead does not add to today.
        movement(1, "entrada", 700, midnight + timedelta(days=1)),
    )
    days = client.get(SUMMARY).json()["dias"]
    assert [day["fecha"] for day in days] == [
        str(date(2026, 12, 20) + timedelta(days=n)) for n in range(7)
    ]
    assert [(day["entradas"], day["salidas"]) for day in days] == [
        (20, 0),
        (0, 0),
        (0, 0),
        (0, 0),
        (0, 0),
        (0, 10),
        (7, 2),
    ]


def test_today_is_the_day_of_ecuador_when_utc_is_already_tomorrow(api, monkeypatch):
    client, store = api
    evening = datetime(2026, 12, 26, 2, tzinfo=UTC)
    monkeypatch.setattr(inventory_summary, "utc_now", lambda: evening)
    store(product(1, 9))
    store(movement(1, "entrada", 3, evening))
    days = client.get(SUMMARY).json()["dias"]
    assert days[0]["fecha"] == "2026-12-19"
    assert days[-1] == {"fecha": "2026-12-25", "entradas": 3, "salidas": 0}


@pytest.mark.skipif(not TEST_URL, reason="Disposable PostgreSQL is not configured")
def test_the_work_does_not_grow_with_the_catalog(pg_api):  # noqa: F811
    """It reads a few rows, not every product: the same queries and rows for 1 or 300."""
    engine, factory = pg_api
    rows = []

    def count(_conn, cursor, *_):
        rows.append(cursor.rowcount)

    def measure():
        rows.clear()
        with TestClient(app) as client:
            assert client.get(SUMMARY).status_code == 200
        return len(rows), sum(rows)

    with factory.begin() as session:
        session.add_all(product(id, 0) for id in range(2, 12))
    event.listen(engine, "after_cursor_execute", count)
    try:
        few = measure()
        with factory.begin() as session:
            session.add_all(product(id, 0) for id in range(12, 312))
        assert measure() == few
        assert few[0] <= 5
    finally:
        event.remove(engine, "after_cursor_execute", count)


@pytest.mark.parametrize(
    ("known", "active", "expected"),
    [(False, True, 403), (True, False, 403), (True, True, 200)],
)
def test_same_permission_as_the_other_reads(
    client,
    db_session,
    auth_provider,  # noqa: F811
    known,
    active,
    expected,
):
    from test_inventory_read_auth import USER_ID

    if known:
        db_session.add(Usuario(id=7, auth_user_id=USER_ID, activo=active))
        db_session.commit()
    assert client.get(SUMMARY).status_code == 401
    response = client.get(SUMMARY, headers=BEARER)
    assert response.status_code == expected
    if expected != 200:
        assert set(response.json()) == {"detail"}

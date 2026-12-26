"""One product, and its latest movements with the name of who made them."""

import os
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from test_inventory_exits_postgres import pg_api  # noqa: F401
from test_inventory_read_auth import (  # noqa: F401
    BEARER,
    ITEMS,
    KARDEX,
    LOW_STOCK,
    auth_provider,
    inventory,
)

from app.api.dependencies import get_current_user
from app.main import app
from app.models.inventory import MovimientoInventario, Usuario

ITEM = f"{ITEMS}101"
PUBLIC = {
    "id",
    "producto_id",
    "tipo",
    "cantidad",
    "motivo",
    "notas",
    "fecha",
    "usuario_id",
    "stock_anterior",
    "stock_resultante",
}
POSTGRES = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)


@pytest.fixture
def signed_in(client, inventory, admin_role, monkeypatch):  # noqa: F811
    actor = Usuario(id=7, activo=True, rol_id=1)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: actor)
    return client


def test_one_product_is_the_same_as_in_the_list(signed_in):
    response = signed_in.get(ITEM)
    assert response.status_code == 200
    assert response.json() == signed_in.get(ITEMS).json()[0]


def test_an_inactive_product_can_be_read(signed_in):
    signed_in.put(ITEM, json={"activo": False})
    assert signed_in.get(ITEM).json()["activo"] is False


@pytest.mark.parametrize("item_id", [999, 0, -1])
def test_unknown_product_is_404(signed_in, item_id):
    response = signed_in.get(f"{ITEMS}{item_id}")
    assert response.status_code == 404
    assert response.json() == {"detail": "Ítem no encontrado"}


def test_low_stock_is_still_a_list(signed_in):
    assert [item["id"] for item in signed_in.get(LOW_STOCK).json()] == [101]


def test_one_product_needs_an_active_user(
    client,
    inventory,  # noqa: F811
    auth_provider,  # noqa: F811
    db_session,
):
    assert client.get(ITEM).status_code == 401
    assert client.get(ITEM, headers=BEARER).status_code == 200
    db_session.get(Usuario, 7).activo = False
    db_session.commit()
    assert client.get(ITEM, headers=BEARER).status_code == 403
    # Without permission it does not say whether the product exists.
    assert client.get(f"{ITEMS}999", headers=BEARER).status_code == 403


def test_movements_add_only_the_name(signed_in, db_session):
    user = db_session.get(Usuario, 7)
    user.nombre, user.correo = "Ana", "ana@example.com"
    db_session.commit()
    rows = signed_in.get(KARDEX).json()
    assert [row["usuario_nombre"] for row in rows] == ["Ana", "Ana"]
    assert {frozenset(row) for row in rows} == {frozenset(PUBLIC | {"usuario_nombre"})}
    assert "ana@example.com" not in signed_in.get(KARDEX).text


def test_a_user_without_a_name_is_null(signed_in):
    assert signed_in.get(KARDEX).json()[0]["usuario_nombre"] is None


@pytest.mark.parametrize("route", ["entries", "exits"])
def test_registering_a_movement_does_not_add_the_name(route):
    schema = app.openapi()["paths"][f"/api/v1/inventory/{route}"]["post"]["responses"]
    name = schema["201"]["content"]["application/json"]["schema"]["$ref"]
    fields = app.openapi()["components"]["schemas"][name.rsplit("/", 1)[1]]
    assert set(fields["properties"]) == PUBLIC


def ids(client, **params):
    response = client.get("/api/v1/inventory/items/1/movements", params=params)
    assert response.status_code == 200, response.text
    return [row["id"] for row in response.json()]


@POSTGRES
def test_order_and_limit(request):
    """Ids 1 to 4 share a date and are stored in another order. Id 5 is older."""
    engine, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.add(Usuario(id=2, auth_user_id=uuid4(), activo=True, nombre="Luis"))
        session.flush()
        for i in (3, 1, 4, 2, 5):
            session.add(
                MovimientoInventario(
                    id=i,
                    producto_id=1,
                    tipo="entrada",
                    cantidad=1,
                    motivo="Compra",
                    fecha=datetime(2026, 11, 20 if i == 5 else 21, 12, tzinfo=UTC),
                    usuario_id=2 if i == 4 else 1,
                    stock_anterior=0,
                    stock_resultante=1,
                )
            )
            session.flush()
    with TestClient(app) as client:
        assert ids(client) == [5, 1, 2, 3, 4]
        assert ids(client, order="asc") == [5, 1, 2, 3, 4]
        assert ids(client, order="desc") == [4, 3, 2, 1, 5]
        assert ids(client, order="desc", limit=2) == [4, 3]
        assert ids(client, limit=2) == [5, 1]
        assert ids(client, order="desc", limit=500, to_date="2026-11-20") == [5]
        queries = []
        event.listen(
            engine, "before_cursor_execute", lambda *args: queries.append(args[2])
        )
        rows = client.get("/api/v1/inventory/items/1/movements?order=desc").json()
        assert [row["usuario_nombre"] for row in rows] == ["Luis", *[None] * 4]
        assert len([sql for sql in queries if "FROM usuarios" in sql]) == 2
        # Larger than any id PostgreSQL can store.
        assert client.get(f"{ITEMS}{10**30}").status_code == 404


@pytest.mark.parametrize("params", [{"limit": 0}, {"limit": 501}, {"order": "new"}])
def test_invalid_order_or_limit_is_422(signed_in, params):
    response = signed_in.get(KARDEX, params=params)
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["query", *params]


def test_all_movements_are_returned_without_a_limit(signed_in, db_session):
    db_session.add_all(
        MovimientoInventario(
            id=i,
            producto_id=101,
            tipo="entrada",
            cantidad=1,
            motivo="Compra",
            fecha=datetime(2026, 11, 23, tzinfo=UTC),
            usuario_id=7,
            stock_anterior=0,
            stock_resultante=1,
        )
        for i in range(3, 603)
    )
    db_session.commit()
    assert len(signed_in.get(KARDEX).json()) == 602

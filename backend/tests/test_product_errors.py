"""Bad product data is a 4xx that names the field, and a failure never shows the row."""

import logging
import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from test_inventory_exits_postgres import pg_api  # noqa: F401

from app.api.dependencies import get_current_user, get_db
from app.main import app
from app.models.inventory import Rol, Usuario
from app.models.item import Categoria, Item

ITEMS = "/api/v1/inventory/items/"
NEW = {"codigo": "NUEVO", "nombre": "Camisa", "precio_unitario": 10}
ORIGIN = "http://localhost:5173"
TOO_BIG = 2_147_483_648
POSTGRES = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)


@pytest.fixture
def api(request):
    """The API on PostgreSQL, with product 1 (code PRUEBA) already stored."""
    _, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.execute(text("ALTER TABLE productos ALTER id RESTART WITH 1000"))
        session.add(Rol(id=1, nombre="Administrador"))
    app.dependency_overrides[get_current_user] = lambda: Usuario(
        id=1, activo=True, rol_id=1
    )
    with TestClient(app, headers={"Origin": ORIGIN}) as client:
        client.factory = factory
        yield client


def products(factory):
    with factory() as session:
        return [
            (item.codigo, item.nombre, item.precio_unitario, item.activo)
            for item in session.query(Item).order_by(Item.id)
        ]


def assert_rejected(response, field, location="body"):
    assert response.status_code == 422, response.text
    assert [error["loc"] for error in response.json()["detail"]] == [[location, field]]
    assert response.headers["access-control-allow-origin"] == ORIGIN


@POSTGRES
def test_repeated_code_is_409(api):
    before = products(api.factory)
    created = api.post(ITEMS, json={**NEW, "codigo": "PRUEBA"})
    assert created.status_code == 409
    assert created.json() == {"detail": "Ya existe un producto con ese código"}
    assert created.headers["access-control-allow-origin"] == ORIGIN
    assert products(api.factory) == before

    other = api.post(ITEMS, json=NEW).json()
    edited = api.put(f"{ITEMS}{other['id']}", json={"codigo": "PRUEBA", "nombre": "X"})
    assert edited.status_code == 409
    assert products(api.factory)[1][:2] == ("NUEVO", "Camisa")
    # Keeping its own code is not a repetition.
    same = api.put(f"{ITEMS}{other['id']}", json={"codigo": "NUEVO"})
    assert same.status_code == 200


@POSTGRES
def test_unknown_category_is_422(api):
    with api.factory.begin() as session:
        session.add(Categoria(id=3, nombre="Uniformes"))
    assert_rejected(api.post(ITEMS, json={**NEW, "categoria_id": 99}), "categoria_id")
    assert_rejected(api.put(ITEMS + "1", json={"categoria_id": 99}), "categoria_id")
    assert len(products(api.factory)) == 1
    assert api.put(ITEMS + "1", json={"categoria_id": 3}).status_code == 200
    created = api.post(ITEMS, json={**NEW, "categoria_id": 3})
    assert (created.status_code, created.json()["categoria_id"]) == (201, 3)
    assert api.get(ITEMS + "1").json()["categoria_id"] == 3
    removed = api.put(ITEMS + "1", json={"categoria_id": None})
    assert (removed.status_code, removed.json()["categoria_id"]) == (200, None)


@POSTGRES
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("stock_actual", TOO_BIG),
        ("stock_minimo", TOO_BIG),
        ("categoria_id", TOO_BIG),
        ("categoria_id", 10**30),
        ("codigo", "A\x00B"),
        ("nombre", "A\x00B"),
        ("descripcion", "A\x00B"),
        ("talla", "A\x00B"),
        ("descripcion", "x" * 2001),
    ],
)
def test_values_the_database_cannot_store_are_422(api, field, value):
    assert_rejected(api.post(ITEMS, json={**NEW, field: value}), field)
    if field != "stock_actual":  # It cannot be edited.
        assert_rejected(api.put(ITEMS + "1", json={field: value}), field)
    assert len(products(api.factory)) == 1


@POSTGRES
@pytest.mark.parametrize(
    "field",
    ["codigo", "nombre", "precio_unitario", "stock_minimo", "aplica_iva", "activo"],
)
def test_null_in_a_required_field_is_422(api, field):
    before = products(api.factory)
    assert_rejected(api.put(ITEMS + "1", json={field: None}), field)
    assert products(api.factory) == before


@POSTGRES
def test_the_limits_themselves_are_valid(api):
    largest = {"stock_minimo": TOO_BIG - 1, "descripcion": "x" * 2000}
    assert api.post(ITEMS, json={**NEW, **largest}).status_code == 201
    empty = {"descripcion": None, "categoria_id": None, "talla": None}
    assert api.put(ITEMS + "1", json=empty).status_code == 200


@POSTGRES
def test_a_longer_stored_description_can_still_be_read(api):
    with api.factory.begin() as session:
        session.get(Item, 1).descripcion = "x" * 5000
    [item] = api.get(ITEMS).json()
    assert len(item["descripcion"]) == 5000
    assert api.put(ITEMS + "1", json={"talla": "M"}).status_code == 200


@POSTGRES
@pytest.mark.parametrize("path", ["", "low-stock/"])
def test_page_limits(api, path):
    url = ITEMS + path
    for field, value in [
        ("skip", -1),
        ("skip", 10**30),
        ("limit", 0),
        ("limit", -1),
        ("limit", 501),
    ]:
        assert_rejected(api.get(url, params={field: value}), field, "query")
    for params in ({"limit": 1}, {"limit": 500}, {"skip": TOO_BIG - 1}):
        assert api.get(url, params=params).status_code == 200


@POSTGRES
def test_a_page_has_100_products_by_default(api):
    with api.factory.begin() as session:
        session.add_all(
            Item(id=i, codigo=f"P-{i}", nombre="Camisa", precio_unitario=1)
            for i in range(2, 103)
        )
    assert len(api.get(ITEMS).json()) == 100
    assert len(api.get(ITEMS, params={"skip": 100}).json()) == 2


@POSTGRES
def test_unexpected_database_error_hides_the_row(api, caplog, capfd):
    with api.factory.begin() as session:
        session.execute(
            text("ALTER TABLE productos ADD CHECK (nombre <> 'Dato privado')")
        )
    with caplog.at_level(logging.DEBUG):
        response = api.post(ITEMS, json={**NEW, "nombre": "Dato privado"})
    assert_unexpected(response)
    [record] = [r for r in caplog.records if r.name == "app.core.errors"]
    assert record.levelname == "ERROR"
    assert "POST /api/v1/inventory/items/" in record.message
    assert "IntegrityError (CheckViolation)" in record.message
    assert "crud/crud_item.py:" in record.message
    written = caplog.text + "".join(capfd.readouterr())
    assert "Dato privado" not in written
    assert "Failing row" not in written
    assert len(products(api.factory)) == 1


@POSTGRES
def test_only_the_code_is_reported_as_repeated(api):
    with api.factory.begin() as session:
        session.execute(text("ALTER TABLE productos ALTER id RESTART WITH 1"))
    assert_unexpected(api.post(ITEMS, json=NEW))


def assert_unexpected(response):
    assert response.status_code == 500
    assert response.json() == {"detail": "Error interno del servidor"}
    assert response.headers["access-control-allow-origin"] == ORIGIN


def test_any_unexpected_error_is_json_with_cors(caplog):
    def broken():
        raise RuntimeError("private detail")

    app.dependency_overrides[get_db] = broken
    app.dependency_overrides[get_current_user] = lambda: Usuario(id=1, activo=True)
    try:
        with TestClient(app) as client:
            response = client.get(
                ITEMS + "low-stock/?limit=7", headers={"Origin": ORIGIN}
            )
    finally:
        app.dependency_overrides.clear()
    assert_unexpected(response)
    assert "RuntimeError" in caplog.text
    assert "private detail" not in caplog.text


def test_an_error_after_the_response_started_is_not_hidden(caplog):
    from app.core.errors import UnexpectedErrors

    async def broken(_scope, _receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise ValueError("private detail")

    with pytest.raises(RuntimeError) as caught:
        TestClient(UnexpectedErrors(broken)).get("/")
    assert "private detail" not in str(caught.value)
    assert caught.value.__cause__ is None and caught.value.__suppress_context__
    assert "private detail" not in caplog.text

"""HU07 and HU08: only an administrator edits a product, and never over the changes of another person."""

import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from test_inventory_exits_postgres import TEST_URL, pg_api  # noqa: F401
from test_inventory_read_auth import BEARER, USER_ID, auth_provider  # noqa: F401
from test_sale_stock import SQLITE_TRIGGER

from app.api.dependencies import get_current_user
from app.main import app
from app.models.inventory import MovimientoInventario, Rol, Usuario
from app.models.item import Categoria, Item

ITEMS = "/api/v1/inventory/items/"
ITEM = ITEMS + "1"
ME = "/api/v1/users/me"
ONLY_ADMIN = {"detail": "Solo un administrador puede hacer este cambio"}
SEEN = {
    "nombre": "Camisa",
    "talla": "M",
    "descripcion": None,
    "precio_unitario": 9.99,
    "stock_minimo": 2,
    "aplica_iva": True,
    "activo": True,
}


@pytest.fixture
def store(db_session, auth_provider):  # noqa: F811
    """Product 1 and the roles. The person has the role that each test says."""
    # Not 1: the name decides, never the number.
    db_session.add_all(
        [Rol(id=4, nombre="Administrador"), Rol(id=2, nombre="Empleado")]
    )
    db_session.add(Item(id=1, codigo="C-1", stock_actual=8, **SEEN))
    db_session.add(
        Usuario(id=7, auth_user_id=USER_ID, nombre="Rosa", activo=True, rol_id=4)
    )
    db_session.execute(text(SQLITE_TRIGGER))
    db_session.commit()
    return db_session


@pytest.fixture
def api(client, store):
    client.headers.update(BEARER)
    return client


def give_role(db, rol_id):
    db.get(Usuario, 7).rol_id = rol_id
    db.commit()


def test_an_administrator_changes_only_what_was_sent(api):
    before = api.get(ITEM).json()
    response = api.put(ITEM, json={"precio_unitario": 12.5, "esperado": SEEN})
    assert response.status_code == 200
    after = api.get(ITEM).json()
    assert response.json() == after
    changed = {key for key in after if after[key] != before[key]}
    assert changed - {"actualizado_en"} == {"precio_unitario"}
    assert after["precio_unitario"] == 12.5


# Without a role, with another one, and with one that does not exist.
@pytest.mark.parametrize("rol_id", [None, 2, 99])
@pytest.mark.parametrize(
    ("path", "body"),
    [
        (ITEM, {"nombre": "Otro"}),
        (ITEM, {"activo": False}),
        # The permission goes first: it does not say what exists or what is valid.
        (ITEMS + "999", {"nombre": "Otro"}),
        (ITEM, {"precio_unitario": -1}),
    ],
)
def test_anybody_else_gets_403_and_changes_nothing(api, store, rol_id, path, body):
    before = api.get(ITEM).json()
    give_role(store, rol_id)
    response = api.put(path, json=body)
    assert (response.status_code, response.json()) == (403, ONLY_ADMIN)
    assert api.get(ITEM).json() == before


def test_an_inactive_administrator_gets_403(api, store):
    store.get(Usuario, 7).activo = False
    store.commit()
    assert api.put(ITEM, json={"nombre": "Otro"}).status_code == 403
    store.expire_all()
    assert store.get(Item, 1).nombre == "Camisa"


def test_an_employee_still_creates_reads_and_moves(api, store):
    give_role(store, 2)
    new = {"codigo": "C-2", "nombre": "Gorra", "precio_unitario": 5}
    assert api.post(ITEMS, json=new).status_code == 201
    move = {"producto_id": 1, "cantidad": 1}
    entry = api.post("/api/v1/inventory/entries", json={**move, "motivo": "Compra"})
    leave = api.post("/api/v1/inventory/exits", json={**move, "motivo": "merma"})
    assert (entry.status_code, leave.status_code) == (201, 201)
    for path in (ITEMS, ITEM, ITEM + "/movements", "/api/v1/inventory/summary"):
        assert api.get(path).status_code == 200


@pytest.mark.parametrize(
    ("rol_id", "role"), [(4, "Administrador"), (2, "Empleado"), (None, None)]
)
def test_me_says_the_name_and_the_role(api, store, rol_id, role):
    give_role(store, rol_id)
    response = api.get(ME)
    assert response.status_code == 200
    # Nothing else: neither the email nor the identifiers.
    assert response.json() == {"nombre": "Rosa", "rol": role}


def test_me_needs_an_active_user(client, store):
    assert client.get(ME).status_code == 401
    store.get(Usuario, 7).activo = False
    store.commit()
    assert client.get(ME, headers=BEARER).status_code == 403


def test_what_another_person_changed_is_shown_and_not_overwritten(api):
    api.put(ITEM, json={"stock_minimo": 5, "talla": None})
    late = api.put(ITEM, json={"nombre": "Camisa azul", "esperado": SEEN})
    assert late.status_code == 409
    current = api.get(ITEM).json()
    assert late.json() == {
        "detail": "Otra persona cambió este producto",
        "actual": current,
    }
    assert (current["nombre"], current["stock_minimo"]) == ("Camisa", 5)
    # Having seen the new values, it is saved.
    seen = {**SEEN, "stock_minimo": 5, "talla": None}
    again = api.put(ITEM, json={"nombre": "Camisa azul", "esperado": seen})
    assert again.status_code == 200


@pytest.mark.parametrize("field", SEEN)
def test_every_field_that_was_on_screen_counts(api, field):
    other = {
        "nombre": "Otra",
        "talla": "L",
        "descripcion": "Nueva",
        "precio_unitario": 10,
        "stock_minimo": 3,
        "aplica_iva": False,
        "activo": False,
    }
    api.put(ITEM, json={field: other[field]})
    mine = "nombre" if field != "nombre" else "talla"
    body = {mine: "XL", "esperado": SEEN}
    assert api.put(ITEM, json=body).status_code == 409


def test_sending_the_same_change_again_is_not_a_conflict(api):
    # The answer to the first one was lost.
    body = {"precio_unitario": 12.5, "nombre": "Camisa azul", "esperado": SEEN}
    assert api.put(ITEM, json=body).status_code == 200
    assert api.put(ITEM, json=body).status_code == 200


def test_deactivating_with_other_units_than_the_ones_seen_is_a_conflict(api, store):
    body = {"activo": False, "esperado": {"activo": True, "stock_actual": 8}}
    entry = {"producto_id": 1, "cantidad": 2, "motivo": "Compra"}
    assert api.post("/api/v1/inventory/entries", json=entry).status_code == 201
    late = api.put(ITEM, json=body)
    assert (late.status_code, late.json()["actual"]["stock_actual"]) == (409, 10)

    body["esperado"]["stock_actual"] = 10
    assert api.put(ITEM, json=body).json()["activo"] is False
    # Its history stays, and it can come back.
    assert store.query(MovimientoInventario).count() == 1
    assert api.put(ITEM, json={"activo": True}).json()["activo"] is True
    assert api.get(ITEM).json()["stock_actual"] == 10


def test_a_movement_does_not_prevent_editing_the_data(api):
    entry = {"producto_id": 1, "cantidad": 2, "motivo": "Compra"}
    api.post("/api/v1/inventory/entries", json=entry)
    assert api.put(ITEM, json={"talla": "L", "esperado": SEEN}).status_code == 200


def test_the_category_that_was_on_screen_counts(api, store):
    store.add_all([Categoria(id=3, nombre="Escolar"), Categoria(id=4, nombre="Médica")])
    store.commit()
    seen = {**SEEN, "categoria_id": None}
    mine = {"categoria_id": 3, "esperado": seen}
    assert api.put(ITEM, json=mine).json()["categoria_id"] == 3
    # The answer was lost: it is the same change.
    assert api.put(ITEM, json=mine).status_code == 200

    late = api.put(ITEM, json={"categoria_id": 4, "esperado": seen})
    assert (late.status_code, late.json()["actual"]["categoria_id"]) == (409, 3)
    late = api.put(ITEM, json={"nombre": "Otra", "esperado": seen})
    assert late.status_code == 409
    assert api.get(ITEM).json()["nombre"] == "Camisa"

    seen["categoria_id"] = 3
    without = api.put(ITEM, json={"categoria_id": None, "esperado": seen})
    assert (without.status_code, without.json()["categoria_id"]) == (200, None)


def test_a_page_that_does_not_know_the_category_still_edits(api, store):
    store.add(Categoria(id=3, nombre="Escolar"))
    store.get(Item, 1).categoria_id = 3
    store.commit()
    response = api.put(ITEM, json={"talla": "L", "esperado": SEEN})
    assert response.status_code == 200
    assert response.json()["categoria_id"] == 3


@pytest.mark.parametrize("expected", [{"codigo": "X"}, {"precio_unitario": "x"}, []])
def test_invalid_expected_values_are_422(api, expected):
    response = api.put(ITEM, json={"nombre": "Otro", "esperado": expected})
    assert response.status_code == 422
    assert api.get(ITEM).json()["nombre"] == "Camisa"


@pytest.mark.skipif(not TEST_URL, reason="Disposable PostgreSQL is not configured")
def test_two_people_saving_at_once_do_not_overwrite_each_other(pg_api):  # noqa: F811
    _, factory = pg_api
    with factory.begin() as session:
        session.add(Rol(id=1, nombre="Administrador"))
    app.dependency_overrides[get_current_user] = lambda: Usuario(
        id=1, activo=True, rol_id=1
    )
    seen = {"nombre": "Producto de prueba", "stock_minimo": 0}
    waiting = text(
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )

    def save(change):
        with TestClient(app) as client:
            return client.put(ITEM, json={**change, "esperado": seen}).status_code

    with ThreadPoolExecutor(2) as pool, factory() as holder, factory() as monitor:
        # Both requests wait for the same row, so that neither one sees the other finished.
        holder.query(Item).filter(Item.id == 1).with_for_update().one()
        results = [
            pool.submit(save, change)
            for change in ({"nombre": "Uno " + uuid.uuid4().hex}, {"stock_minimo": 9})
        ]
        deadline = time.monotonic() + 15
        while monitor.scalar(waiting) < 2 and time.monotonic() < deadline:
            monitor.rollback()
            time.sleep(0.05)
        blocked = monitor.scalar(waiting)
        holder.rollback()
        assert sorted(result.result(20) for result in results) == [200, 409]
    assert blocked == 2

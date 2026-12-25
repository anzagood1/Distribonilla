"""A product with stock starts at zero and gets an entry, all or nothing."""

import os
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select, text, update
from sqlalchemy.exc import DBAPIError, OperationalError
from test_inventory_exits_postgres import pg_api  # noqa: F401

from app.api.dependencies import get_current_user
from app.main import app
from app.models.inventory import IdempotencyKey, MovimientoInventario, Usuario
from app.models.item import Item

pytestmark = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)
ITEMS = "/api/v1/inventory/items/"
NEW = {"nombre": "Camisa", "precio_unitario": 12.5, "talla": "m", "stock_actual": 7}

# Names, timing and security as in the metadata of the real database. Its function
# bodies are not in the repository, so these ones do what their names say.
REAL_TRIGGERS = """
CREATE SEQUENCE seq_codigo_producto;
ALTER TABLE productos ALTER id RESTART WITH 1000;
ALTER TABLE productos ALTER codigo
    SET DEFAULT 'PRD-' || lpad(nextval('seq_codigo_producto')::text, 5, '0');
ALTER FUNCTION aplicar_movimiento_stock() SECURITY DEFINER SET search_path = public;
CREATE FUNCTION bloquear_modificacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Los movimientos no se modifican';
END $$;
CREATE TRIGGER trg_movimientos_inmutables BEFORE UPDATE OR DELETE
    ON movimientos_inventario FOR EACH ROW EXECUTE FUNCTION bloquear_modificacion();
CREATE FUNCTION set_actualizado_en() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.actualizado_en = clock_timestamp();
    RETURN NEW;
END $$;
CREATE TRIGGER trg_productos_actualizado BEFORE UPDATE
    ON productos FOR EACH ROW EXECUTE FUNCTION set_actualizado_en();
"""


class Shop:
    def __init__(self, engine, factory):
        self.engine, self.factory = engine, factory

    def create(self, key=None, **fields):
        headers = {} if key is None else {"Idempotency-Key": key}
        with TestClient(app) as client:
            return client.post(ITEMS, json={**NEW, **fields}, headers=headers)

    def move(self, route, product_id, quantity, reason, key=None):
        body = {"producto_id": product_id, "cantidad": quantity, "motivo": reason}
        headers = {} if key is None else {"Idempotency-Key": key}
        with TestClient(app) as client:
            return client.post(f"/api/v1/inventory/{route}", json=body, headers=headers)

    def rows(self, model):
        with self.factory() as session:
            return session.scalars(select(model).order_by(model.id)).all()

    def counts(self):
        """New products, movements and receipts. Product 1 existed before."""
        models = (Item, MovimientoInventario, IdempotencyKey)
        products, movements, receipts = (len(self.rows(m)) for m in models)
        return products - 1, movements, receipts

    def unbalanced(self):
        with self.engine.connect() as connection:
            query = """
                SELECT p.id FROM productos p
                LEFT JOIN movimientos_inventario m ON m.producto_id = p.id
                WHERE p.id <> 1 GROUP BY p.id, p.stock_actual
                HAVING p.stock_actual <> coalesce(sum(
                    CASE m.tipo WHEN 'entrada' THEN m.cantidad ELSE -m.cantidad END), 0)
            """
            return connection.scalars(text(query)).all()


@pytest.fixture
def shop(request):
    engine, factory = request.getfixturevalue("pg_api")
    with engine.begin() as connection:
        connection.execute(text(REAL_TRIGGERS))
    with factory.begin() as session:
        session.add(Usuario(id=2, auth_user_id=uuid4(), activo=True))
    before = [vars(p) for p in Shop(engine, factory).rows(Item)]
    yield Shop(engine, factory)
    # No test may change the product that already existed.
    [old, *_] = Shop(engine, factory).rows(Item)
    hidden = "_sa_instance_state"
    assert {k: v for k, v in vars(old).items() if k != hidden} == {
        k: v for k, v in before[0].items() if k != hidden
    }


@pytest.mark.parametrize("key", [None, "alta-1"])
def test_opening_stock_is_an_entry_of_the_user(shop, key):
    response = shop.create(key)
    assert response.status_code == 201
    body = response.json()
    assert (body["codigo"], body["talla"], body["stock_actual"]) == (
        "PRD-00001",
        "M",
        7,
    )

    [movement] = shop.rows(MovimientoInventario)
    assert (movement.producto_id, movement.usuario_id) == (body["id"], 1)
    assert (movement.tipo, movement.motivo) == ("entrada", "Stock inicial")
    assert (movement.cantidad, movement.stock_anterior, movement.stock_resultante) == (
        7,
        0,
        7,
    )
    assert movement.venta_id is None
    assert shop.counts() == (1, 1, 1 if key else 0)
    assert shop.unbalanced() == []
    with TestClient(app) as client:
        assert client.get(ITEMS).json()[1] == body


@pytest.mark.parametrize("key", [None, "alta-0"])
def test_without_stock_there_is_no_movement(shop, key):
    response = shop.create(key, stock_actual=0)
    assert (response.status_code, response.json()["stock_actual"]) == (201, 0)
    assert shop.counts() == (1, 0, 1 if key else 0)


def test_the_largest_stock_is_valid(shop):
    assert shop.create(stock_actual=2_147_483_647).status_code == 201
    assert shop.unbalanced() == []


def test_the_same_key_returns_the_same_product(shop):
    first = shop.create("alta", codigo="CAM-1")
    # Written another way, it is still the same content.
    replay = shop.create(" alta ", codigo="CAM-1", talla=" M ", precio_unitario="12.50")
    assert (first.status_code, replay.status_code) == (201, 201)
    assert first.json() == replay.json()
    assert shop.counts() == (1, 1, 1)


def test_without_a_key_every_request_creates(shop):
    assert shop.create().json()["id"] != shop.create().json()["id"]
    assert shop.counts() == (2, 2, 0)


@pytest.mark.parametrize("key", ["", " ", "\x1f", "k" * 256])
def test_an_invalid_key_is_422(shop, key):
    assert shop.create(key).status_code == 422
    assert shop.counts() == (0, 0, 0)


def test_the_key_belongs_to_its_content_user_and_operation(shop, monkeypatch):
    product_id = shop.create("alta").json()["id"]
    assert shop.create("alta", stock_actual=8).status_code == 409
    assert shop.move("entries", product_id, 7, "Compra", "alta").status_code == 409

    assert shop.move("entries", product_id, 1, "Compra", "entrada").status_code == 201
    assert shop.create("entrada").status_code == 409

    other = Usuario(id=2, activo=True)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: other)
    assert shop.create("alta").status_code == 409
    assert shop.counts() == (1, 2, 2)
    assert shop.unbalanced() == []


def twenty(call):
    with ThreadPoolExecutor(20) as pool:
        return list(pool.map(call, range(20)))


@pytest.mark.parametrize("fields", [{}, {"codigo": "CAM-1"}, {"stock_actual": 0}])
def test_twenty_simultaneous_requests_with_one_key(shop, fields):
    responses = twenty(lambda _: shop.create("alta", **fields))
    assert [r.status_code for r in responses] == [201] * 20
    assert len({r.text for r in responses}) == 1
    assert shop.counts() == (1, 0 if "stock_actual" in fields else 1, 1)
    assert shop.unbalanced() == []


def test_twenty_simultaneous_requests_with_one_code(shop):
    responses = twenty(lambda n: shop.create(f"alta-{n}", codigo="CAM-1"))
    assert Counter(r.status_code for r in responses) == {201: 1, 409: 19}
    assert shop.counts() == (1, 1, 1)
    assert shop.unbalanced() == []


def expire(shop):
    with shop.factory.begin() as session:
        past = datetime.now(UTC) - timedelta(seconds=1)
        session.execute(update(IdempotencyKey).values(expires_at=past))


def test_an_expired_key_can_be_used_again(shop):
    old = shop.create("alta").json()["id"]
    expire(shop)
    responses = twenty(lambda _: shop.create("alta", nombre="Falda"))
    assert [r.status_code for r in responses] == [201] * 20
    [new] = {r.json()["id"] for r in responses}
    assert new != old
    assert shop.counts() == (2, 2, 1)


STEPS = ["productos", "movimientos_inventario", "idempotency_keys"]


@pytest.mark.parametrize("step", [*STEPS, "COMMIT"])
def test_a_failure_in_any_step_leaves_nothing(shop, step):
    reached = []

    def fail(*args):
        if step == "COMMIT" or f"INSERT INTO {step}" in args[2]:
            reached.append(step)
            raise OperationalError("private", {}, Exception("private"))

    name = "commit" if step == "COMMIT" else "after_cursor_execute"
    event.listen(shop.engine, name, fail)
    response = shop.create("alta")
    event.remove(shop.engine, name, fail)

    assert reached == [step]
    assert response.status_code == 500
    assert response.json() == {"detail": "Error interno del servidor"}
    assert shop.counts() == (0, 0, 0)
    assert shop.create("alta").status_code == 201
    assert shop.counts() == (1, 1, 1)


def test_without_the_stock_trigger_nothing_is_created(shop):
    with shop.engine.begin() as connection:
        connection.execute(
            text(
                "ALTER TABLE movimientos_inventario DISABLE TRIGGER trg_movimiento_stock"
            )
        )
    assert shop.create("alta").status_code == 500
    assert shop.counts() == (0, 0, 0)


@pytest.mark.parametrize("fields", [{"categoria_id": 99}, {"codigo": "PRUEBA"}])
def test_a_rejected_product_leaves_nothing_and_frees_the_key(shop, fields):
    assert shop.create("alta", **fields).status_code in (409, 422)
    assert shop.counts() == (0, 0, 0)
    assert shop.create("alta").status_code == 201


def test_an_entry_that_takes_the_key_first_wins(shop):
    """Entries do not wait for the creation lock, so the unique key decides."""
    product_id = shop.create().json()["id"]
    entries = []

    def enter_first(_conn, _cursor, statement, *_):
        if "INSERT INTO productos" in statement and not entries:
            entries.append(shop.move("entries", product_id, 2, "Compra", "alta"))

    event.listen(shop.engine, "after_cursor_execute", enter_first)
    response = shop.create("alta")
    assert entries[0].status_code == 201
    assert response.status_code == 409
    assert shop.counts() == (1, 2, 1)
    assert shop.unbalanced() == []


def test_stock_matches_the_history_after_mixed_use(shop):
    ids = [r.json()["id"] for r in twenty(lambda n: shop.create(stock_actual=n))]
    twenty(lambda n: shop.move("entries", ids[n], 5, "Compra"))
    exits = twenty(lambda n: shop.move("exits", ids[n % 4], 4, "merma"))
    assert Counter(r.status_code for r in exits)[409] > 0
    assert shop.unbalanced() == []


@pytest.mark.parametrize("change", ["UPDATE {} SET cantidad = 1", "DELETE FROM {}"])
def test_the_opening_movement_cannot_be_changed(shop, change):
    shop.create()
    with pytest.raises(DBAPIError), shop.engine.begin() as connection:
        connection.execute(text(change.format("movimientos_inventario")))
    assert shop.unbalanced() == []

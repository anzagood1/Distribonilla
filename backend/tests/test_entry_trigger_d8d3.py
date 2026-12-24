import os
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from fastapi.testclient import TestClient
from sqlalchemy import event, select, text
from test_inventory_exits_postgres import pg_api, state  # noqa: F401

from app.main import app
from app.models.inventory import MovimientoInventario
from app.models.item import Item

pytestmark = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)


def post_entry(key="d8d3", product_id=1):
    with TestClient(app) as client:
        return client.post(
            "/api/v1/inventory/entries",
            json={"producto_id": product_id, "cantidad": 4, "motivo": "Compra"},
            headers={"Idempotency-Key": key},
        )


def test_single_stock_update_and_idempotency(request: pytest.FixtureRequest):
    engine, factory = request.getfixturevalue("pg_api")
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE productos SET actualizado_en = '2000-01-01' WHERE id = 1")
        )
        conn.execute(
            text("CREATE TABLE stock_audit (old_stock integer, new_stock integer)")
        )
        conn.execute(
            text(
                """
            CREATE FUNCTION audit_stock_update() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO stock_audit VALUES (OLD.stock_actual, NEW.stock_actual);
                RETURN NEW;
            END; $$
        """
            )
        )
        conn.execute(
            text(
                """
            CREATE TRIGGER audit_stock_update BEFORE UPDATE ON productos
            FOR EACH ROW EXECUTE FUNCTION audit_stock_update()
        """
            )
        )
    first, replay = post_entry(), post_entry()
    with engine.connect() as conn:
        updates = conn.execute(
            text("SELECT old_stock, new_stock FROM stock_audit")
        ).all()
        updated_at = conn.execute(
            text("SELECT actualizado_en FROM productos WHERE id = 1")
        ).scalar_one()
    result = state(factory)
    print("ENTRY", first.status_code, replay.status_code, result, "UPDATES", updates)
    assert first.status_code == replay.status_code == 201
    assert result == (9, [("entrada", 4, 5, 9, 1)], 1)
    assert [pair for pair in updates if pair[0] != pair[1]] == [(5, 9)]
    assert updates[-1] == (9, 9)
    assert updated_at.year > 2000


def test_entry_fails_and_rolls_back_with_incompatible_trigger(
    request: pytest.FixtureRequest,
):
    engine, factory = request.getfixturevalue("pg_api")
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE movimientos_inventario DISABLE TRIGGER trg_movimiento_stock"
            )
        )
    response = post_entry("missing-trigger")
    result = state(factory)
    print("MISSING_TRIGGER", response.status_code, result)
    assert response.status_code == 500
    assert result == (5, [], 0)


def test_unrelated_integrity_error_is_not_reported_as_a_used_key(
    request: pytest.FixtureRequest,
):
    engine, factory = request.getfixturevalue("pg_api")
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE movimientos_inventario ADD CONSTRAINT solo_pruebas "
                "CHECK (cantidad < 4)"
            )
        )
    assert post_entry("unrelated").status_code == 500
    assert state(factory) == (5, [], 0)


def test_concurrent_entries_sharing_a_key_keep_one_effect(
    request: pytest.FixtureRequest,
):
    engine, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.add(
            Item(id=2, codigo="OTRO", nombre="Otro", precio_unitario=1, stock_actual=5)
        )
    barrier = threading.Barrier(2)

    def sync_key_inserts(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("INSERT INTO IDEMPOTENCY_KEYS"):
            barrier.wait(timeout=15)

    event.listen(engine, "before_cursor_execute", sync_key_inserts)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(post_entry, "shared", i) for i in (1, 2)]
            statuses = sorted(f.result(timeout=20).status_code for f in futures)
    finally:
        event.remove(engine, "before_cursor_execute", sync_key_inserts)
    assert statuses == [201, 409]
    with factory() as session:
        assert sorted(session.scalars(select(Item.stock_actual))) == [5, 9]
        assert len(session.scalars(select(MovimientoInventario)).all()) == 1

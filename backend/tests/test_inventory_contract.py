"""T10: simulate driver diagnostics, not PostgreSQL behavior."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from test_inventory_entries import make_idempotent_db, request_hash

from app.api.endpoints import inventory
from app.models.inventory import IdempotencyKey, MovimientoInventario, Usuario
from app.models.item import Item
from app.schemas.inventory import InventoryEntryCreate

INSTALLED = "idempotency_keys_created_at_key"
LAB = "idempotency_keys_key_key"


def collision(
    monkeypatch,
    *,
    state="23505",
    schema="public",
    table="idempotency_keys",
    constraint=INSTALLED,
    mismatch=None,
):
    user = Usuario(id=7, activo=True)
    entry = InventoryEntryCreate(producto_id=1, cantidad=2, motivo="Compra")
    winner = IdempotencyKey(
        key="k",
        route=inventory.ENTRY_ROUTE,
        user_id=7,
        request_hash=request_hash(entry),
        expires_at=datetime.now(UTC) + timedelta(hours=1),
        response_body={"id": 91},
    )
    if mismatch == "missing":
        winner = None
    elif mismatch == "expired":
        winner.expires_at -= timedelta(days=1)
    elif mismatch:
        setattr(winner, mismatch, 8 if mismatch == "user_id" else "/other")
    db = make_idempotent_db(Item(id=1, activo=True, stock_actual=5), None)
    db.query(IdempotencyKey).first.side_effect = [None, winner]
    db.refresh.side_effect = lambda obj, **kw: setattr(obj, "stock_actual", 7)
    cause = Exception("private duplicate key 23505")
    cause.pgcode = state
    cause.diag = SimpleNamespace(
        schema_name=schema, table_name=table, constraint_name=constraint
    )
    db.commit.side_effect = IntegrityError("private SQL", {}, cause)
    index = Mock()
    index.get_indexes.return_value = [
        {"name": constraint, "unique": True, "column_names": ["key"]}
    ]

    def inspect(connection):
        db.rollback.assert_called_once()
        return index

    monkeypatch.setattr("sqlalchemy.inspect", inspect)
    return db, entry, user, index


@pytest.mark.parametrize(
    "fault",
    [
        {"state": "23514"},
        {"state": "23502"},
        {"state": "23503"},
        {"state": "P0001"},
        {"state": None},
        {"constraint": None},
        {"schema": None},
        {"schema": "other"},
        {"table": "movimientos_inventario"},
        {"key": None},
        {"key": "  "},
        {"index": "other"},
        {"index": "partial"},
        {"index": "catalog_error"},
        {"index": "unknown"},
        {"mismatch": "missing"},
        {"mismatch": "expired"},
    ],
)
def test_unverified_collision_fails_closed(monkeypatch, fault):
    params = fault.copy()
    key = params.pop("key", "k")
    kind = params.pop("index", None)
    db, entry, actor, index = collision(monkeypatch, **params)
    record = index.get_indexes.return_value[0]
    if kind == "other":
        record["column_names"] = ["movement_id"]
    if kind == "partial":
        record["dialect_options"] = {"postgresql_where": "active"}
    if kind == "unknown":
        record["name"] = "different_index"
    if kind == "catalog_error":
        index.get_indexes.side_effect = SQLAlchemyError("private")
    with pytest.raises(HTTPException) as err:
        inventory.register_inventory_entry(entry, db, actor, key)
    assert (
        err.value.status_code == 500
        and err.value.detail == inventory.ENTRY_ERROR_DETAIL
    )
    assert db.rollback.called
    db.delete.assert_not_called()
    db.commit.assert_called_once()
    if not kind and not params.get("mismatch"):
        index.get_indexes.assert_not_called()


@pytest.mark.parametrize("constraint", [LAB, INSTALLED, "renamed_full_key_index"])
@pytest.mark.parametrize("mismatch", [None, "user_id", "request_hash", "route"])
def test_verified_race_reads_winner_once(monkeypatch, constraint, mismatch):
    db, entry, actor, index = collision(
        monkeypatch, constraint=constraint, mismatch=mismatch
    )
    if mismatch:
        with pytest.raises(HTTPException) as err:
            inventory.register_inventory_entry(entry, db, actor, "k")
        assert err.value.status_code == 409 and "private" not in err.value.detail
    else:
        assert inventory.register_inventory_entry(entry, db, actor, "k") == {"id": 91}
    index.get_indexes.assert_called_once_with("idempotency_keys", schema="public")
    db.rollback.assert_called_once()
    db.commit.assert_called_once()
    db.flush.assert_called_once()
    assert (
        sum(isinstance(c.args[0], MovimientoInventario) for c in db.add.call_args_list)
        == 1
    )


def test_exit_rejects_foreign_receipt_schema(monkeypatch):
    from app.api.endpoints import inventory_exits
    from app.schemas.inventory_exits import InventoryExitCreate

    db, _, actor, index = collision(monkeypatch, schema="other")
    db.query(IdempotencyKey).first.side_effect = [
        None,
        None,
        IdempotencyKey(
            expires_at=datetime.now(UTC) + timedelta(hours=1),
            user_id=8,
        ),
    ]
    db.flush.side_effect = db.commit.side_effect
    with pytest.raises(HTTPException) as err:
        inventory_exits.register_inventory_exit(
            InventoryExitCreate(producto_id=1, cantidad=1, motivo="merma"),
            db,
            actor,
            "k",
        )
    assert err.value.status_code == 500
    index.get_indexes.assert_not_called()
    db.rollback.assert_called_once()


@pytest.mark.parametrize(
    "pair,stored,stock,ok",
    [
        ((None, None), (10, 12), 12, True),
        ((None, None), (None, None), 12, False),
        ((None, None), (9, 12), 12, False),
        ((None, None), (10, 13), 13, False),
        ((None, None), (10, 12), 11, False),
        ((None, 12), (10, 12), 12, False),
        ((10, None), (10, 12), 12, False),
        ((10, 12), None, 12, True),
        ((11, 12), None, 12, False),
    ],
)
def test_balances_checked_before_receipt(pair, stored, stock, ok):
    db = Mock()
    product = Item(id=1, stock_actual=10)
    row = MovimientoInventario(
        id=91,
        producto_id=1,
        cantidad=2,
        tipo="entrada",
        motivo="Compra",
        stock_anterior=pair[0],
        stock_resultante=pair[1],
        usuario_id=7,
        fecha=datetime.now(UTC),
    )

    def refresh(obj, attribute_names):
        if obj is product:
            obj.stock_actual = stock
        else:
            assert obj is row and attribute_names == [
                "stock_anterior",
                "stock_resultante",
            ]
            row.stock_anterior, row.stock_resultante = stored

    db.refresh.side_effect = refresh
    if not ok:
        with pytest.raises(HTTPException) as err:
            inventory._persist_inventory_entry(db, product, row, "k", "h")
        assert err.value.status_code == 500
        db.rollback.assert_called_once()
        db.commit.assert_not_called()
        assert not any(
            isinstance(c.args[0], IdempotencyKey) for c in db.add.call_args_list
        )
        return
    inventory._persist_inventory_entry(db, product, row, "k", "h")
    assert (row.stock_anterior, row.stock_resultante, product.stock_actual) == (
        10,
        12,
        12,
    )
    receipt = db.add.call_args_list[-1].args[0]
    assert receipt.movement_id == 91
    assert receipt.response_body["stock_anterior"] == 10
    assert receipt.response_body["stock_resultante"] == 12
    assert db.refresh.call_count == (2 if stored else 1)
    assert db.add.call_args_list == [call(row), call(receipt)]
    db.flush.assert_called_once()
    db.commit.assert_called_once()


def test_writer_failure_cannot_claim_receipt_not_yet_attempted(monkeypatch):
    db, entry, actor, index = collision(monkeypatch, mismatch="user_id")
    db.flush.side_effect = db.commit.side_effect
    with pytest.raises(HTTPException) as err:
        inventory.register_inventory_entry(entry, db, actor, "k")
    assert err.value.status_code == 500
    db.rollback.assert_called_once()
    db.commit.assert_not_called()
    index.get_indexes.assert_not_called()


def test_failed_expired_receipt_cleanup_is_rolled_back():
    expired = IdempotencyKey(expires_at=datetime.now(UTC) - timedelta(hours=1))
    db = make_idempotent_db(Item(id=1, activo=True, stock_actual=5), expired)
    db.flush.side_effect = IntegrityError("private", {}, Exception("private"))
    entry = InventoryEntryCreate(producto_id=1, cantidad=2, motivo="Compra")
    with pytest.raises(HTTPException) as err:
        inventory.register_inventory_entry(entry, db, Usuario(id=7, activo=True), "k")
    assert err.value.status_code == 500 and "private" not in err.value.detail
    db.rollback.assert_called_once()
    db.add.assert_not_called()
    db.commit.assert_not_called()

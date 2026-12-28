"""Shared transaction helpers. The caller owns commit and rollback."""

import hashlib
from typing import Annotated

import sqlalchemy
from fastapi import Header
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.inventory import IdempotencyKey, MovimientoInventario
from app.models.item import Item

# Rejects a key that is blank once trimmed: str.strip() also removes \x1c-\x1f.
IdempotencyKeyHeader = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        min_length=1,
        max_length=255,
        pattern=r"[^\s\x1c-\x1f]",
    ),
]


def error_class(error: Exception) -> str:
    """Class names only: messages and parameters can carry private data."""
    cause = getattr(error, "orig", None)
    name = type(error).__name__
    return f"{name} ({type(cause).__name__})" if cause else name


def lock_key(db: Session, key: str) -> None:
    """Requests with one key wait for each other until the transaction ends."""
    # The prefix stays, so versions running at the same time use the same number.
    digest = hashlib.sha256(f"create_with_opening:{key}".encode()).digest()
    db.execute(
        sqlalchemy.text("SELECT pg_advisory_xact_lock(:lock_id)"),
        {"lock_id": int.from_bytes(digest[:8], "big", signed=True)},
    )


def is_receipt_collision(db: Session, error: IntegrityError, key: str | None) -> bool:
    """After rollback, verify the diagnostic against this database's actual index."""
    diag = getattr(error.orig, "diag", None)
    name = getattr(diag, "constraint_name", None)
    table = IdempotencyKey.__tablename__
    if not (
        key
        and key.strip()
        and getattr(error.orig, "pgcode", None) == "23505"
        and getattr(diag, "schema_name", None) == "public"
        and getattr(diag, "table_name", None) == table
        and name
    ):
        return False

    indexes = sqlalchemy.inspect(db.connection()).get_indexes(table, schema="public")
    return any(
        index.get("name") == name
        and index.get("unique") is True
        and index.get("column_names") == ["key"]
        and index.get("dialect_options", {}).get("postgresql_where") is None
        for index in indexes
    )


def flush_movement(db: Session, product: Item, movement: MovimientoInventario) -> None:
    """Caller holds the product lock or owns the new row. Only the trigger writes stock."""
    before = product.stock_actual
    pair = movement.stock_anterior, movement.stock_resultante
    if (pair[0] is None) != (pair[1] is None):
        raise SQLAlchemyError("Incomplete movement balances")
    if movement.producto_id != product.id or movement.tipo not in ("entrada", "salida"):
        raise SQLAlchemyError("Unexpected movement target")
    delta = movement.cantidad if movement.tipo == "entrada" else -movement.cantidad
    expected = before + delta
    if movement.cantidad <= 0 or expected < 0:
        raise SQLAlchemyError("Invalid stock adjustment")

    db.add(movement)
    db.flush()
    if pair == (None, None):
        # Target only: INSERT RETURNING id does not hydrate trigger-computed balances.
        db.refresh(movement, attribute_names=["stock_anterior", "stock_resultante"])
    db.refresh(product, attribute_names=["stock_actual"])
    if (
        movement.stock_anterior != before
        or movement.stock_resultante != expected
        or product.stock_actual != movement.stock_resultante
    ):
        raise SQLAlchemyError("Inventory stock trigger returned an unexpected value")

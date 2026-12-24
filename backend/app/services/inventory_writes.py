"""Shared transaction helpers. The caller owns commit and rollback."""
import sqlalchemy
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.inventory import IdempotencyKey, MovimientoInventario
from app.models.item import Item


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

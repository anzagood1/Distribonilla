import hashlib
import json
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.inventory import IdempotencyKey, MovimientoInventario, Usuario
from app.models.item import Categoria, Item
from app.schemas.item import ItemCreate, ItemResponse, ItemUpdate
from app.services.inventory_writes import flush_movement, is_receipt_collision

CREATE_ROUTE = "/api/v1/inventory/items/"
OPENING_REASON = "Stock inicial"
KEY_CONFLICT = "La clave de idempotencia ya fue utilizada con otro contenido"


def _raise_product_error(db: Session, error: IntegrityError) -> None:
    """After rollback, explain what the client can fix. The caller raises any other error."""
    diag = getattr(error.orig, "diag", None)
    if getattr(diag, "table_name", None) != Item.__tablename__:
        return
    if error.orig.pgcode == "23505":
        indexes = inspect(db.connection()).get_indexes(Item.__tablename__)
        if any(
            index["name"] == diag.constraint_name
            and index["column_names"] == ["codigo"]
            for index in indexes
        ):
            raise HTTPException(
                status_code=409, detail="Ya existe un producto con ese código"
            ) from None
    # The category is the only reference a product has.
    elif error.orig.pgcode == "23503":
        raise RequestValidationError(
            [
                {
                    "type": "value_error",
                    "loc": ("body", "categoria_id"),
                    "msg": "La categoría no existe",
                }
            ]
        ) from None


def get_item(db: Session, item_id: int):
    return db.query(Item).filter(Item.id == item_id).first()


def get_items(db: Session, skip: int = 0, limit: int = 100):
    return db.query(Item).order_by(Item.id).offset(skip).limit(limit).all()


def get_categories(db: Session):
    return db.query(Categoria).order_by(Categoria.nombre).all()


def get_low_stock_items(db: Session, skip: int = 0, limit: int = 100):
    """GRUPO5-12: productos activos con stock_actual <= stock_minimo, primero los agotados."""
    return (
        db.query(Item)
        .filter(Item.activo.is_(True), Item.stock_actual <= Item.stock_minimo)
        .order_by(
            Item.stock_actual > 0,
            Item.stock_actual - Item.stock_minimo,
            Item.nombre,
            Item.id,
        )
        .offset(skip)
        .limit(limit)
        .all()
    )


def _lock_creation_key(db: Session, key: str) -> None:
    """Requests with one key wait for each other until the transaction ends."""
    digest = hashlib.sha256(f"create_with_opening:{key}".encode()).digest()
    db.execute(
        text("SELECT pg_advisory_xact_lock(:lock_id)"),
        {"lock_id": int.from_bytes(digest[:8], "big", signed=True)},
    )


def _stored_creation(
    db: Session, key: str, request_hash: str, user_id: int
) -> dict | None:
    receipt = db.query(IdempotencyKey).filter(IdempotencyKey.key == key).first()
    if receipt is None:
        return None
    if receipt.expires_at <= datetime.now(UTC):
        # As for entries and exits, an expired key can be used again.
        db.delete(receipt)
        db.flush()
        return None
    if (
        receipt.route != CREATE_ROUTE
        or receipt.user_id != user_id
        or receipt.request_hash != request_hash
    ):
        raise HTTPException(status_code=409, detail=KEY_CONFLICT)
    return receipt.response_body


def create_with_opening(
    db: Session, item: ItemCreate, *, actor: Usuario, key: str | None = None
) -> dict:
    """Creates the product at zero and enters its stock, in one transaction."""
    key = key.strip() if key else None
    actor_id = actor.id
    payload = json.dumps(
        item.model_dump(mode="json"),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    request_hash = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    try:
        if key:
            # Before reading the receipt, so the read sees the one of a finished winner.
            _lock_creation_key(db, key)
            stored = _stored_creation(db, key, request_hash, actor_id)
            if stored is not None:
                db.rollback()
                return stored

        now = datetime.now(UTC)
        product = Item(**{**item.model_dump(), "stock_actual": 0})
        db.add(product)
        db.flush()
        opening = None
        if item.stock_actual:
            opening = MovimientoInventario(
                producto_id=product.id,
                tipo="entrada",
                cantidad=item.stock_actual,
                motivo=OPENING_REASON,
                fecha=now,
                usuario_id=actor_id,
                stock_anterior=0,
                stock_resultante=item.stock_actual,
            )
            flush_movement(db, product, opening)
        db.refresh(product)
        body = ItemResponse.model_validate(product).model_dump(mode="json")
        if key:
            db.add(
                IdempotencyKey(
                    key=key,
                    request_hash=request_hash,
                    route=CREATE_ROUTE,
                    response_status=201,
                    response_body=body,
                    movement_id=opening.id if opening else None,
                    user_id=actor_id,
                    created_at=now,
                    expires_at=now + timedelta(hours=24),
                )
            )
        db.commit()
        return body
    except IntegrityError as error:
        db.rollback()
        _raise_product_error(db, error)
        # Entries and exits do not use the lock: one of them took the key meanwhile.
        if is_receipt_collision(db, error, key):
            raise HTTPException(status_code=409, detail=KEY_CONFLICT) from None
        raise
    except Exception:
        db.rollback()
        raise


def lock_item(db: Session, item_id: int):
    """Nobody else changes the product until the transaction ends."""
    return db.query(Item).filter(Item.id == item_id).with_for_update().first()


def changed_by_another(db_item: Item, item_update: ItemUpdate) -> bool:
    """Whether the product is no longer what the person saw, nor what is being sent."""
    if item_update.esperado is None:
        return False
    sent = item_update.model_dump(exclude_unset=True, exclude={"esperado"})
    seen = item_update.esperado.model_dump(exclude_unset=True)
    # If it already has the new value, an earlier attempt was saved and its answer was lost.
    return any(
        getattr(db_item, field) not in (value, sent.get(field, value))
        for field, value in seen.items()
    )


def update_item(db: Session, db_item: Item, item_update: ItemUpdate):
    # Solo actualiza lo que el usuario envió
    update_data = item_update.model_dump(exclude_unset=True, exclude={"esperado"})

    for key, value in update_data.items():
        setattr(db_item, key, value)

    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        _raise_product_error(db, error)
        raise
    db.refresh(db_item)
    return db_item

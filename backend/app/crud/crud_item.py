from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.item import Item
from app.schemas.item import ItemCreate, ItemUpdate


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


def _commit_product(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        _raise_product_error(db, error)
        raise


def get_item(db: Session, item_id: int):
    return db.query(Item).filter(Item.id == item_id).first()


def get_items(db: Session, skip: int = 0, limit: int = 100):
    return db.query(Item).order_by(Item.id).offset(skip).limit(limit).all()


def get_low_stock_items(db: Session, skip: int = 0, limit: int = 100):
    """GRUPO5-12: productos activos con stock_actual <= stock_minimo."""
    return (
        db.query(Item)
        .filter(Item.activo.is_(True), Item.stock_actual <= Item.stock_minimo)
        .order_by(Item.stock_actual - Item.stock_minimo, Item.nombre, Item.id)
        .offset(skip)
        .limit(limit)
        .all()
    )


def create_item(db: Session, item: ItemCreate):
    db_item = Item(**item.model_dump())
    db.add(db_item)
    _commit_product(db)
    db.refresh(db_item)
    return db_item


def update_item(db: Session, db_item: Item, item_update: ItemUpdate):
    update_data = item_update.model_dump(
        exclude_unset=True
    )  # Solo actualiza lo que el usuario envió

    for key, value in update_data.items():
        setattr(db_item, key, value)

    _commit_product(db)
    db.refresh(db_item)
    return db_item

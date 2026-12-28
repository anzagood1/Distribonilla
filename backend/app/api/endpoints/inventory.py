import hashlib
import json
import logging
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.dependencies import (
    CURRENT_USER_DEPENDENCY,
    get_current_user,
    get_db,
    require_admin,
)
from app.crud import crud_item
from app.models.inventory import IdempotencyKey, MovimientoInventario, Usuario
from app.models.item import Item
from app.schemas.inventory import (
    MAX_STOCK,
    InventoryEntryCreate,
    InventoryEntryResponse,
    InventoryMovementResponse,
)
from app.schemas.inventory_summary import InventorySummary
from app.schemas.item import CategoriaResponse, ItemCreate, ItemResponse, ItemUpdate
from app.services.inventory_summary import summarize
from app.services.inventory_writes import (
    IdempotencyKeyHeader,
    error_class,
    flush_movement,
    is_receipt_collision,
)
from app.services.local_dates import utc_bounds

router = APIRouter()
logger = logging.getLogger(__name__)
ENTRY_ROUTE = "/api/v1/inventory/entries"
ENTRY_ERROR_DETAIL = "No fue posible registrar la entrada de mercancía"


def _resolve_existing_entry(
    db: Session,
    key: str,
    request_hash: str,
    user_id: int,
    *,
    after_collision: bool = False,
) -> dict | None:
    try:
        existing = db.query(IdempotencyKey).filter(IdempotencyKey.key == key).first()
    except SQLAlchemyError as exc:
        db.rollback()
        logger.error(
            "No fue posible consultar la clave de idempotencia: %s", error_class(exc)
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="No fue posible validar la clave de idempotencia",
        )

    if existing is None:
        return None

    expires_at = existing.expires_at
    if expires_at is not None and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)

    now = datetime.now(UTC)
    if expires_at is None:
        raise HTTPException(status_code=500, detail=ENTRY_ERROR_DETAIL)
    if expires_at <= now:
        if after_collision:
            return None
        try:
            db.delete(existing)
            db.flush()
        except SQLAlchemyError as exc:
            db.rollback()
            logger.error("%s: %s", ENTRY_ERROR_DETAIL, error_class(exc))
            raise HTTPException(status_code=500, detail=ENTRY_ERROR_DETAIL) from None
        return None

    if (
        existing.request_hash != request_hash
        or existing.route != ENTRY_ROUTE
        or existing.user_id != user_id
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="La clave de idempotencia ya fue utilizada con otro contenido",
        )

    return existing.response_body


def _persist_inventory_entry(
    db: Session,
    producto: Item,
    movimiento: MovimientoInventario,
    key: str | None,
    request_hash: str,
) -> dict | None:
    writing_receipt = False
    actor_id = movimiento.usuario_id
    try:
        flush_movement(db, producto, movimiento)
        producto.actualizado_en = datetime.now(UTC)

        if key:
            response_body = {
                "id": movimiento.id,
                "producto_id": movimiento.producto_id,
                "tipo": movimiento.tipo,
                "cantidad": movimiento.cantidad,
                "motivo": movimiento.motivo,
                "notas": movimiento.notas,
                "fecha": movimiento.fecha.isoformat(),
                "usuario_id": movimiento.usuario_id,
                "stock_anterior": movimiento.stock_anterior,
                "stock_resultante": movimiento.stock_resultante,
            }
            db.add(
                IdempotencyKey(
                    key=key,
                    request_hash=request_hash,
                    route=ENTRY_ROUTE,
                    response_status=status.HTTP_201_CREATED,
                    response_body=response_body,
                    movement_id=movimiento.id,
                    user_id=movimiento.usuario_id,
                    created_at=datetime.now(UTC),
                    expires_at=datetime.now(UTC) + timedelta(hours=24),
                )
            )
            writing_receipt = True

        db.commit()
    except IntegrityError as exc:
        db.rollback()
        try:
            if writing_receipt and key and is_receipt_collision(db, exc, key):
                winner = _resolve_existing_entry(
                    db, key, request_hash, actor_id, after_collision=True
                )
                if winner is not None:
                    return winner
        except SQLAlchemyError:
            db.rollback()
        logger.error("%s: %s", ENTRY_ERROR_DETAIL, error_class(exc))
        raise HTTPException(status_code=500, detail=ENTRY_ERROR_DETAIL) from None
    except Exception as exc:  # noqa: BLE001 (logged, and the client gets a 500)
        db.rollback()
        logger.error("%s: %s", ENTRY_ERROR_DETAIL, error_class(exc))
        raise HTTPException(status_code=500, detail=ENTRY_ERROR_DETAIL) from None


@router.get(
    "/summary",
    response_model=InventorySummary,
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_summary(db: Annotated[Session, Depends(get_db)]):
    """
    Cifras de la página de inicio: cuántos productos hay en cada estado, cuáles
    reponer, los últimos movimientos y las unidades por día en la última semana.
    """
    return summarize(db)


@router.get(
    "/categories",
    response_model=list[CategoriaResponse],
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_categories(db: Annotated[Session, Depends(get_db)]):
    """
    Lista las categorías por nombre. Solo se leen: las define la clienta.
    """
    return crud_item.get_categories(db)


@router.post(
    "/items/", response_model=ItemResponse, status_code=status.HTTP_201_CREATED
)
def create_item(
    item: ItemCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """
    Registra un nuevo producto en el catálogo. Si trae stock, lo registra como una
    entrada "Stock inicial". Con Idempotency-Key, repetir la solicitud no lo duplica.
    """
    return crud_item.create_with_opening(
        db, item, actor=current_user, key=idempotency_key
    )


@router.get(
    "/items/",
    response_model=list[ItemResponse],
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_items(
    skip: int = Query(0, ge=0, le=MAX_STOCK),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """
    Lista los productos del catálogo con paginación.
    """
    items = crud_item.get_items(db, skip=skip, limit=limit)
    return items


@router.get(
    "/items/low-stock/",
    response_model=list[ItemResponse],
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_low_stock_items(
    skip: int = Query(0, ge=0, le=MAX_STOCK),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """
    Lista los productos activos con stock bajo (stock_actual <= stock_minimo),
    primero los más críticos.
    """
    return crud_item.get_low_stock_items(db, skip=skip, limit=limit)


# After low-stock: the first route that matches wins.
@router.get(
    "/items/{item_id}",
    response_model=ItemResponse,
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_item(item_id: int, db: Annotated[Session, Depends(get_db)]):
    """
    Devuelve un producto, esté activo o no.
    """
    item = crud_item.get_item(db, item_id=item_id)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ítem no encontrado"
        )
    return item


@router.get(
    "/items/{item_id}/movements",
    response_model=list[InventoryMovementResponse],
    dependencies=[CURRENT_USER_DEPENDENCY],
)
def read_item_movements(
    item_id: int,
    db: Session = Depends(get_db),
    from_date: date | None = None,
    to_date: date | None = None,
    order: Literal["asc", "desc"] = "asc",
    limit: Annotated[int | None, Query(ge=1, le=500)] = None,
):
    """
    Lista los movimientos de un producto, del más antiguo al más reciente. Para ver
    los últimos, combina `order=desc` con `limit`.
    """
    item = db.query(Item).filter(Item.id == item_id).first()
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Ítem no encontrado",
        )

    if from_date and to_date and from_date > to_date:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="La fecha inicial no puede ser posterior a la fecha final",
        )

    query = db.query(MovimientoInventario).filter(
        MovimientoInventario.producto_id == item_id
    )
    start, end = utc_bounds(from_date, to_date)
    if start:
        query = query.filter(MovimientoInventario.fecha >= start)
    if end:
        query = query.filter(MovimientoInventario.fecha < end)

    columns = (MovimientoInventario.fecha, MovimientoInventario.id)
    if order == "desc":
        columns = tuple(column.desc() for column in columns)
    query = query.order_by(*columns)
    if limit is not None:
        query = query.limit(limit)
    return query.all()


@router.put(
    "/items/{item_id}",
    response_model=ItemResponse,
    dependencies=[Depends(require_admin)],
)
def update_item(
    item_id: int, item_update: ItemUpdate, db: Annotated[Session, Depends(get_db)]
):
    """
    Edita la información de un producto existente. Solo para administradores.

    Con `esperado`, responde 409 y el producto actual si ya no es el que se veía.
    """
    db_item = crud_item.lock_item(db, item_id=item_id)
    if db_item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ítem no encontrado"
        )

    if crud_item.changed_by_another(db_item, item_update):
        current = ItemResponse.model_validate(db_item)
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": "Otra persona cambió este producto",
                "actual": current.model_dump(mode="json"),
            },
        )

    return crud_item.update_item(db=db, db_item=db_item, item_update=item_update)


@router.post(
    "/entries",
    response_model=InventoryEntryResponse,
    status_code=status.HTTP_201_CREATED,
)
def register_inventory_entry(
    entry: InventoryEntryCreate,
    db: Session = Depends(get_db),
    current_user: Usuario = Depends(get_current_user),
    idempotency_key: IdempotencyKeyHeader = None,
):
    key = idempotency_key.strip() if idempotency_key else None
    request_hash = hashlib.sha256(
        json.dumps(
            entry.model_dump(mode="json"),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode("utf-8")
    ).hexdigest()

    producto = (
        db.query(Item).filter(Item.id == entry.producto_id).with_for_update().first()
    )

    # A receipt outlives the product: replay it before checking the product.
    if key:
        existing_response = _resolve_existing_entry(
            db=db,
            key=key,
            request_hash=request_hash,
            user_id=current_user.id,
        )
        if existing_response is not None:
            return existing_response

    if producto is None or not producto.activo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Producto inexistente o inactivo",
        )

    stock_anterior = producto.stock_actual
    stock_resultante = stock_anterior + entry.cantidad
    if stock_resultante > MAX_STOCK:
        raise HTTPException(
            status_code=422,
            detail="La cantidad supera el stock máximo permitido",
        )

    movimiento = MovimientoInventario(
        producto_id=producto.id,
        tipo="entrada",
        cantidad=entry.cantidad,
        motivo=entry.motivo,
        notas=entry.notas,
        fecha=datetime.now(UTC),
        usuario_id=current_user.id,
        venta_id=None,
        stock_anterior=stock_anterior,
        stock_resultante=stock_resultante,
    )

    replay = _persist_inventory_entry(
        db=db,
        producto=producto,
        movimiento=movimiento,
        key=key,
        request_hash=request_hash,
    )

    return replay if replay is not None else movimiento

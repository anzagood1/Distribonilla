"""GRUPO5-23: figures of the home page. The database counts; no list is loaded to count it."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.crud.crud_item import get_low_stock_items
from app.models.inventory import MovimientoInventario, Usuario
from app.models.item import Item
from app.services.local_dates import local_date, utc_bounds

DAYS = 7
ROWS = 5


def utc_now() -> datetime:
    return datetime.now(UTC)


def _count_products(db: Session) -> dict[str, int]:
    """The same groups as the filters of the products page: an active product is in one at most."""
    out = Item.stock_actual == 0
    low = ~out & (Item.stock_actual <= Item.stock_minimo)
    groups = {
        "activos": Item.activo,
        "stock_bajo": Item.activo & low,
        "agotados": Item.activo & out,
        "inactivos": ~Item.activo,
    }
    row = db.query(*(func.count(case((rule, 1))) for rule in groups.values())).one()
    return dict(zip(groups, row, strict=True))


def _recent_movements(db: Session) -> list:
    # Choose the rows before joining: otherwise PostgreSQL joins the whole history.
    newest = (
        select(MovimientoInventario)
        .order_by(MovimientoInventario.fecha.desc(), MovimientoInventario.id.desc())
        .limit(ROWS)
        .subquery()
    )
    return (
        db.query(
            newest,
            Item.nombre.label("producto_nombre"),
            Item.talla.label("producto_talla"),
            Usuario.nombre.label("usuario_nombre"),
        )
        .join(Item, Item.id == newest.c.producto_id)
        .join(Usuario, Usuario.id == newest.c.usuario_id)
        .order_by(newest.c.fecha.desc(), newest.c.id.desc())
        .all()
    )


def _units_per_day(db: Session) -> list[dict]:
    """Whole days of Ecuador, the oldest first, also the ones without movements."""
    today = local_date(utc_now())
    days = [today - timedelta(days=back) for back in reversed(range(DAYS))]
    start, end = utc_bounds(days[0], today)
    day = case(
        *(
            (MovimientoInventario.fecha < utc_bounds(None, day)[1], index)
            for index, day in enumerate(days)
        )
    )
    units = {
        (index, tipo): total
        for index, tipo, total in db.query(
            day, MovimientoInventario.tipo, func.sum(MovimientoInventario.cantidad)
        )
        .filter(MovimientoInventario.fecha >= start, MovimientoInventario.fecha < end)
        .group_by(day, MovimientoInventario.tipo)
    }
    return [
        {
            "fecha": day,
            "entradas": units.get((index, "entrada"), 0),
            "salidas": units.get((index, "salida"), 0),
        }
        for index, day in enumerate(days)
    ]


def summarize(db: Session) -> dict:
    return {
        **_count_products(db),
        "por_reponer": get_low_stock_items(db, limit=ROWS),
        "movimientos_recientes": _recent_movements(db),
        "dias": _units_per_day(db),
    }

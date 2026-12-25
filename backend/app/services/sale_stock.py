"""GRUPO5-17: stock of a sale. The caller owns commit and rollback."""

from collections.abc import Sequence

from sqlalchemy.orm import Session

from app.models.inventory import MovimientoInventario
from app.models.item import Item
from app.models.sale import Venta
from app.schemas.sale import SaleItemCreate
from app.services.inventory_writes import flush_movement


class InsufficientStockError(Exception):
    def __init__(self, product_ids: list[int]):
        super().__init__(f"Insufficient stock for products {product_ids}")
        self.product_ids = product_ids


def lock_products(
    db: Session, product_ids: Sequence[int]
) -> tuple[dict[int, Item], list[int]]:
    """Lock the products of a sale. Also returns the missing or inactive ids.

    Call it before inserting the sale lines: their foreign key also locks products.
    """
    products = {
        product.id: product
        for product in db.query(Item)
        .filter(Item.id.in_(product_ids))
        # Every sale locks in the same order, so two sales cannot block each other.
        .order_by(Item.id)
        .populate_existing()
        .with_for_update()
    }
    unavailable = [
        id
        for id in sorted(product_ids)
        if id not in products or not products[id].activo
    ]
    return products, unavailable


def discount_stock(
    db: Session,
    sale: Venta,
    products: dict[int, Item],
    items: Sequence[SaleItemCreate],
) -> None:
    """Add one exit per line. `products` comes from lock_products in this transaction."""
    if sale.id is None:
        raise ValueError("The sale needs a flush before its movements")
    short = [
        item.producto_id
        for item in items
        if products[item.producto_id].stock_actual < item.cantidad
    ]
    if short:
        raise InsufficientStockError(short)

    for item in items:
        product = products[item.producto_id]
        before = product.stock_actual
        flush_movement(
            db,
            product,
            MovimientoInventario(
                producto_id=product.id,
                tipo="salida",
                cantidad=item.cantidad,
                motivo="Venta",
                fecha=sale.fecha,
                usuario_id=sale.usuario_id,
                venta_id=sale.id,
                stock_anterior=before,
                stock_resultante=before - item.cantidad,
            ),
        )

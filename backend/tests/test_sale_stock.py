"""GRUPO5-17: a sale locks its products and discounts the stock of every line."""

import os
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import SQLAlchemyError
from test_inventory_exits_postgres import pg_api, send  # noqa: F401
from test_sale_models import add_sale, db  # noqa: F401

from app.models.inventory import MovimientoInventario
from app.models.item import Item
from app.models.sale import Venta
from app.schemas.sale import SaleItemCreate
from app.services.sale_stock import (
    InsufficientStockError,
    discount_stock,
    lock_products,
)

POSTGRES = pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)
SQLITE_TRIGGER = """
CREATE TRIGGER trg_movimiento_stock AFTER INSERT ON movimientos_inventario
BEGIN
    UPDATE productos SET stock_actual = stock_actual
        + CASE NEW.tipo WHEN 'entrada' THEN NEW.cantidad ELSE -NEW.cantidad END
    WHERE id = NEW.producto_id;
END
"""


def product(id, stock, **values):
    return Item(
        id=id,
        codigo=f"P-{id}",
        nombre=f"Producto {id}",
        precio_unitario=1,
        stock_actual=stock,
        **values,
    )


@pytest.fixture
def shop(db):  # noqa: F811
    """Products 1 (stock 5), 2 (stock 3) and 3 (inactive)."""
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text(SQLITE_TRIGGER))
    db.add_all([product(2, 3), product(3, 9, activo=False)])
    db.commit()
    return db


def lines(*pairs):
    return [SaleItemCreate(producto_id=p, cantidad=c) for p, c in pairs]


def sell(session, *pairs):
    """What the endpoint will do, without the commit."""
    items = lines(*pairs)
    products, unavailable = lock_products(session, [i.producto_id for i in items])
    assert not unavailable
    sale = add_sale(session)
    discount_stock(session, sale, products, items)
    return sale


def stocks(session):
    query = select(Item.id, Item.stock_actual).where(Item.activo).order_by(Item.id)
    return dict(session.execute(query).all())


def count(session, model):
    return session.scalar(select(func.count()).select_from(model))


def test_every_line_gets_its_exit_balance_and_sale(shop):
    sale = sell(shop, (2, 3), (1, 4))
    shop.commit()

    assert stocks(shop) == {1: 1, 2: 0}
    moves = shop.scalars(
        select(MovimientoInventario).order_by(MovimientoInventario.producto_id)
    ).all()
    assert [
        (m.producto_id, m.tipo, m.cantidad, m.stock_anterior, m.stock_resultante)
        for m in moves
    ] == [(1, "salida", 4, 5, 1), (2, "salida", 3, 3, 0)]
    for move in moves:
        assert (move.motivo, move.venta_id, move.usuario_id) == ("Venta", sale.id, 1)
        assert move.fecha == sale.fecha


def test_missing_and_inactive_products_are_reported(shop):
    products, unavailable = lock_products(shop, [99, 1, 3])
    assert unavailable == [3, 99]
    assert products[1].stock_actual == 5


def test_shortage_reports_every_product_and_writes_nothing(shop):
    products, _ = lock_products(shop, [1, 2])
    sale = add_sale(shop)
    with pytest.raises(InsufficientStockError) as error:
        discount_stock(shop, sale, products, lines((1, 6), (2, 4)))
    assert error.value.product_ids == [1, 2]
    assert count(shop, MovimientoInventario) == 0


def test_a_sale_without_id_is_refused(shop):
    products, _ = lock_products(shop, [1])
    with pytest.raises(ValueError, match="flush"):
        discount_stock(shop, Venta(usuario_id=1), products, lines((1, 1)))
    assert count(shop, MovimientoInventario) == 0


@pytest.mark.parametrize("failure", ["stock", "database"])
def test_failure_in_the_last_line_leaves_nothing(shop, failure):
    engine = shop.get_bind()
    inserts = []

    def fail_second_insert(_conn, _cursor, statement, *_):
        if statement.startswith("INSERT INTO movimientos_inventario"):
            inserts.append(1)
            if len(inserts) == 2:
                raise SQLAlchemyError("forced test failure")

    if failure == "database":
        event.listen(engine, "before_cursor_execute", fail_second_insert)
    try:
        with pytest.raises((InsufficientStockError, SQLAlchemyError)):
            sell(shop, (1, 1), (2, 4 if failure == "stock" else 1))
    finally:
        if failure == "database":
            event.remove(engine, "before_cursor_execute", fail_second_insert)
    shop.rollback()

    assert len(inserts) == (2 if failure == "database" else 0)
    assert count(shop, Venta) == count(shop, MovimientoInventario) == 0
    assert stocks(shop) == {1: 5, 2: 3}


def wait_until_blocked(engine, future):
    """Until the other transaction waits for a lock or, without locks, finishes."""
    query = text(
        "SELECT count(*) FROM pg_stat_activity "
        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    deadline = time.monotonic() + 15
    with engine.connect() as connection:
        connection = connection.execution_options(isolation_level="AUTOCOMMIT")
        while not future.done() and not connection.scalar(query):
            assert time.monotonic() < deadline, "The other transaction never started"
            time.sleep(0.02)


def sell_and_commit(factory, *pairs, seen=()):
    with factory() as session:
        # Keep a reference: the session forgets objects that nobody uses.
        _already_read = [session.get(Item, product_id) for product_id in seen]
        try:
            sell(session, *pairs)
            session.commit()
            return "sold"
        except InsufficientStockError as error:
            return error.product_ids


@POSTGRES
def test_only_one_of_two_sales_gets_the_last_unit(request):
    engine, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.get(Item, 1).stock_actual = 1
    with ThreadPoolExecutor() as pool, factory() as first:
        products, _ = lock_products(first, [1])
        # The second sale already read the old stock when it asks for the lock.
        second = pool.submit(sell_and_commit, factory, (1, 1), seen=[1])
        wait_until_blocked(engine, second)
        discount_stock(first, add_sale(first), products, lines((1, 1)))
        first.commit()
        assert second.result(timeout=15) == [1]
    with factory() as session:
        assert stocks(session) == {1: 0}
        assert count(session, Venta) == count(session, MovimientoInventario) == 1


@POSTGRES
def test_sales_with_opposite_line_order_do_not_deadlock(request):
    engine, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.add(product(2, 5))

    def pause_after_lock(_conn, _cursor, statement, *_):
        if "FOR UPDATE" in statement:
            time.sleep(0.5)

    event.listen(engine, "after_cursor_execute", pause_after_lock)
    try:
        with ThreadPoolExecutor() as pool:
            sales = [
                pool.submit(sell_and_commit, factory, *pairs)
                for pairs in ([(1, 1), (2, 1)], [(2, 1), (1, 1)])
            ]
            assert [s.result(timeout=20) for s in sales] == ["sold", "sold"]
    finally:
        event.remove(engine, "after_cursor_execute", pause_after_lock)
    with factory() as session:
        assert stocks(session) == {1: 3, 2: 3}


@POSTGRES
def test_products_are_locked_by_id_whatever_the_storage_order(request):
    engine, factory = request.getfixturevalue("pg_api")
    with factory.begin() as session:
        session.add(product(2, 5))
    with factory.begin() as session:
        # An update moves the row, so product 1 is now stored after product 2.
        session.get(Item, 1).talla = "M"

    def sell_without_indexes():
        with factory() as session:
            session.execute(text("SET LOCAL enable_indexscan = off"))
            session.execute(text("SET LOCAL enable_bitmapscan = off"))
            sell(session, (2, 1), (1, 1))
            session.commit()

    with ThreadPoolExecutor() as pool, factory() as first:
        lock_products(first, [1])
        second = pool.submit(sell_without_indexes)
        wait_until_blocked(engine, second)
        # Deadlock here if the sale already holds product 2 while it waits for 1.
        lock_products(first, [2])
        first.commit()
        second.result(timeout=15)
    with factory() as session:
        assert stocks(session) == {1: 4, 2: 4}


@POSTGRES
def test_a_sale_and_a_manual_exit_do_not_lose_stock(request):
    engine, factory = request.getfixturevalue("pg_api")
    with ThreadPoolExecutor() as pool, factory() as sale:
        products, _ = lock_products(sale, [1])
        manual = pool.submit(send, 3)
        wait_until_blocked(engine, manual)
        discount_stock(sale, add_sale(sale), products, lines((1, 2)))
        sale.commit()
        assert manual.result(timeout=15).status_code == 201
    with factory() as session:
        assert stocks(session) == {1: 0}
        moves = session.scalars(
            select(MovimientoInventario).order_by(MovimientoInventario.id)
        ).all()
        assert [(m.stock_anterior, m.stock_resultante) for m in moves] == [
            (5, 3),
            (3, 0),
        ]

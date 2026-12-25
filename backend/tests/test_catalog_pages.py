"""The catalog must page without repeating or losing products."""

import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, update
from test_inventory_exits_postgres import pg_api  # noqa: F401

from app.crud import crud_item
from app.main import app
from app.models.item import Item

ITEMS_URL = "/api/v1/inventory/items/"


@pytest.mark.parametrize("read", [crud_item.get_items, crud_item.get_low_stock_items])
def test_pages_are_ordered_by_a_unique_column(db_session, read):
    statements = []
    engine = db_session.get_bind()
    event.listen(
        engine, "before_cursor_execute", lambda *args: statements.append(args[2])
    )

    read(db_session)

    [statement] = statements
    order = statement.partition("ORDER BY")[2].partition("LIMIT")[0]
    assert order.strip().endswith("productos.id")


@pytest.mark.skipif(
    not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
    reason="Disposable PostgreSQL is not configured",
)
@pytest.mark.parametrize("path", ["", "low-stock/"])
def test_every_product_appears_once_across_pages(request, path):
    _, factory = request.getfixturevalue("pg_api")
    ids = range(2, 203)
    with factory.begin() as session:
        session.add_all(
            Item(id=i, codigo=f"P-{i}", nombre="Camiseta", precio_unitario=1)
            for i in ids
        )
    with factory.begin() as session:
        # PostgreSQL moves updated rows, so an unordered read changes.
        session.execute(update(Item).where(Item.id % 3 == 0).values(talla="M"))

    seen = []
    with TestClient(app) as client:
        for skip in (0, 100, 200):
            page = client.get(ITEMS_URL + path, params={"skip": skip}).json()
            seen += [item["id"] for item in page]

    assert seen == ([*ids] if path else [1, *ids])

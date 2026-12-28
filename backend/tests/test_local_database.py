"""The local database has the structure of the real one, with its own triggers."""

import os
import re
import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

from app.api.dependencies import get_current_user, get_db
from app.db.base import Base
from app.main import app
from app.models.inventory import MovimientoInventario, Rol, Usuario
from app.models.item import Categoria, Item
from app.models.sale import Cliente, Configuracion, Venta
from app.services.local_dates import local_date
from scripts import local_database

API = "/api/v1/inventory/"

# What the models say and the real database does not. Declared here, not corrected:
# (column, model, database). Any other difference, or one that is gone, fails.
DECLARED = {
    ("roles.id", "INTEGER NOT NULL", "SMALLINT NOT NULL"),
    ("usuarios.nombre", "TEXT", "TEXT NOT NULL"),
    ("usuarios.correo", "TEXT", "TEXT NOT NULL"),
    ("usuarios.rol_id", "INTEGER", "SMALLINT NOT NULL"),
    *(
        (column, "NUMERIC NOT NULL", "NUMERIC(12, 2) NOT NULL")
        for column in (
            "productos.precio_unitario",
            "ventas.subtotal",
            "ventas.descuento",
            "ventas.iva",
            "ventas.total",
            "detalle_venta.precio_unitario",
            "detalle_venta.subtotal",
            "comprobantes.subtotal",
            "comprobantes.iva",
            "comprobantes.total",
        )
    ),
}


@pytest.fixture
def empty_url():
    """One database per test, next to the disposable one of the tests."""
    configured = os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL")
    if not configured:
        pytest.skip("Disposable PostgreSQL is not configured")
    url = make_url(configured)
    assert url.host == "127.0.0.1" and url.database.startswith("grupo511_test_")
    name = "grupo511_test_" + uuid.uuid4().hex
    server = create_engine(url, isolation_level="AUTOCOMMIT")
    with server.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    yield url.set(database=name).render_as_string(hide_password=False)
    with server.connect() as db:
        db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
    server.dispose()


@pytest.fixture
def engine(empty_url):
    local_database.load(empty_url)
    engine = create_engine(empty_url)
    yield engine
    engine.dispose()


@pytest.fixture
def factory(engine):
    return sessionmaker(engine, autoflush=False)


@pytest.fixture
def api(factory):
    """The real API as the invented administrator."""

    def database():
        with factory() as session:
            yield session

    with factory() as session:
        admin = session.scalar(
            select(Usuario)
            .join(Rol, Rol.id == Usuario.rol_id)
            .where(Rol.nombre == "Administrador")
        )
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_user] = lambda: admin
    with TestClient(app) as client:
        yield client
    app.dependency_overrides.clear()


def describe(kind, nullable):
    name = kind.compile(dialect=postgresql.dialect())
    values = getattr(kind, "enums", None)
    return f"{name}{tuple(values) if values else ''}{'' if nullable else ' NOT NULL'}"


def test_the_models_match_the_real_structure(engine):
    real = inspect(engine)
    tables = set(real.get_table_names())
    found = set()
    for table in Base.metadata.sorted_tables:
        assert table.name in tables, f"La base no tiene la tabla {table.name}"
        columns = {column["name"]: column for column in real.get_columns(table.name)}
        for column in table.columns:
            name = f"{table.name}.{column.name}"
            assert column.name in columns, f"La base no tiene la columna {name}"
            there = columns[column.name]
            ours = describe(column.type, column.nullable)
            theirs = describe(there["type"], there["nullable"])
            if ours != theirs:
                found.add((name, ours, theirs))
    assert found == DECLARED


def test_the_structure_has_no_data_owners_or_permissions():
    structure = local_database.STRUCTURE.read_text(encoding="utf-8")
    forbidden = r"(?m)^(INSERT|COPY|GRANT|REVOKE|ALTER DEFAULT)\b|OWNER TO|setval\("
    assert re.findall(forbidden, structure) == []


def test_the_invented_data_is_complete_and_adds_up(factory):
    with factory() as db:
        people = dict(
            db.execute(
                select(Usuario.correo, Rol.nombre).join(Rol, Rol.id == Usuario.rol_id)
            ).all()
        )
        assert people == {person.email: person.role for person in local_database.PEOPLE}
        assert sorted(people.values()) == ["Administrador", "Empleado"]
        assert set(db.scalars(select(Categoria.nombre))) == {
            "Escolar",
            "Médica",
            "Industrial",
        }
        assert db.scalar(select(func.count()).select_from(Cliente)) >= 3
        assert db.scalar(select(func.count()).select_from(Venta)) == 0
        tax = db.get(Configuracion, "iva_porcentaje")
        assert tax and tax.valor == "15" and "prueba" in tax.descripcion

        products = db.scalars(select(Item).order_by(Item.id)).all()
        assert 25 <= len(products) <= 35
        assert len({product.codigo for product in products}) == len(products)
        # Something to see in every part of the pages.
        assert any(product.stock_actual == 0 for product in products)
        assert any(0 < p.stock_actual <= p.stock_minimo for p in products)
        assert any(not product.activo for product in products)
        assert any(product.talla is None for product in products)
        assert {product.categoria_id is None for product in products} == {True, False}

        for product in products:
            stock = 0
            moves = db.scalars(
                select(MovimientoInventario)
                .filter_by(producto_id=product.id)
                .order_by(MovimientoInventario.fecha, MovimientoInventario.id)
            ).all()
            assert moves
            for move in moves:
                assert move.stock_anterior == stock
                stock += move.cantidad if move.tipo == "entrada" else -move.cantidad
                assert move.stock_resultante == stock
                assert move.fecha <= datetime.now(UTC)
            assert product.stock_actual == stock


def test_creating_moving_editing_and_the_summary_work_with_the_real_triggers(api):
    before = api.get(API + "summary").json()
    category = api.get(API + "categories").json()[0]["id"]
    total = len(api.get(API + "items/").json())

    created = api.post(
        API + "items/",
        json={
            "nombre": "Bata de prueba",
            "precio_unitario": 18.5,
            "stock_actual": 7,
            "stock_minimo": 5,
            "categoria_id": category,
        },
        headers={"Idempotency-Key": "crear"},
    )
    assert created.status_code == 201, created.text
    product = created.json()
    # The code comes from the sequence and the stock from the trigger.
    assert product["codigo"] == f"PRD-{total + 1:05}"
    assert (product["stock_actual"], product["categoria_id"]) == (7, category)

    def move(route, quantity, reason):
        body = {"producto_id": product["id"], "cantidad": quantity, "motivo": reason}
        return api.post(
            API + route, json=body, headers={"Idempotency-Key": f"{route}-{quantity}"}
        )

    entry = move("entries", 5, "Compra")
    assert (entry.status_code, entry.json()["stock_resultante"]) == (201, 12)
    leave = move("exits", 8, "ajuste")
    assert (leave.status_code, leave.json()["stock_resultante"]) == (201, 4)
    # The same request again does not move the stock twice.
    assert move("exits", 8, "ajuste").json()["id"] == leave.json()["id"]
    assert move("exits", 5, "ajuste").status_code == 409

    path = f"{API}items/{product['id']}"
    edited = api.put(
        path, json={"nombre": "Bata", "esperado": {"nombre": "Bata de prueba"}}
    )
    assert edited.status_code == 200, edited.text
    assert (edited.json()["nombre"], edited.json()["stock_actual"]) == ("Bata", 4)
    history = api.get(path + "/movements").json()
    assert [(m["tipo"], m["cantidad"], m["stock_resultante"]) for m in history] == [
        ("entrada", 7, 7),
        ("entrada", 5, 12),
        ("salida", 8, 4),
    ]

    after = api.get(API + "summary").json()
    assert after["activos"] == before["activos"] + 1
    assert after["stock_bajo"] == before["stock_bajo"] + 1
    recent = after["movimientos_recientes"][0]
    assert (recent["producto_nombre"], recent["tipo"]) == ("Bata", "salida")
    assert after["dias"][-1]["fecha"] == str(local_date(datetime.now(UTC)))
    assert after["dias"][-1]["entradas"] >= 12
    assert after["dias"][-1]["salidas"] >= 8


def test_the_real_triggers_protect_the_history_and_the_stock(engine):
    def run(statement):
        with engine.begin() as db:
            return db.execute(text(statement)).scalar()

    for statement in (
        "UPDATE movimientos_inventario SET cantidad = 1 RETURNING id",
        "DELETE FROM movimientos_inventario RETURNING id",
    ):
        with pytest.raises(DBAPIError, match="solo inserción"):
            run(statement)
    with pytest.raises(DBAPIError, match="Stock insuficiente"):
        run(
            "INSERT INTO movimientos_inventario (producto_id, tipo, cantidad, motivo,"
            " usuario_id, stock_anterior, stock_resultante)"
            " SELECT min(p.id), 'salida', 999999, 'ajuste', min(u.id), 0, 0"
            " FROM productos p, usuarios u RETURNING id"
        )
    assert run(
        "UPDATE productos SET nombre = nombre, actualizado_en = '2000-01-01'"
        " WHERE codigo = 'PRD-00001' RETURNING actualizado_en = now()"
    )


@pytest.mark.parametrize(
    "address",
    [
        "postgresql+psycopg2://u:c@db.example.com:5432/postgres",
        "postgresql+psycopg2://u:c@localhost:5432/postgres",
        "postgresql+psycopg2://u:c@127.0.0.1.example.com:5432/postgres",
        "postgresql+psycopg2://u:c@127.0.0.1:5432/postgres?host=db.example.com",
        "postgresql+psycopg2://u:c@127.0.0.1:5432/postgres?hostaddr=192.0.2.1",
        "postgresql+psycopg2:///postgres",
    ],
)
def test_it_refuses_any_address_that_is_not_this_computer(monkeypatch, address):
    monkeypatch.setattr(
        local_database, "create_engine", lambda *a, **k: pytest.fail("Connected")
    )
    with pytest.raises(ValueError, match=r"127\.0\.0\.1") as error:
        local_database.load(address)
    assert "u:c" not in str(error.value)


def test_it_leaves_a_database_with_tables_as_it_was(engine, factory, empty_url):
    with factory() as db:
        before = db.scalar(select(func.count()).select_from(MovimientoInventario))
    with pytest.raises(DBAPIError):
        local_database.load(empty_url)
    with factory() as db:
        assert before == db.scalar(
            select(func.count()).select_from(MovimientoInventario)
        )

"""The sales tables already exist in Supabase: the models only mirror them."""

import os
import subprocess
import sys
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from test_inventory_exits_postgres import pg_api  # noqa: F401

from app.models.inventory import MovimientoInventario, Usuario
from app.models.item import Item
from app.models.sale import Cliente, Comprobante, Configuracion, DetalleVenta, Venta

SALE_TABLES = {"clientes", "ventas", "detalle_venta", "comprobantes", "configuracion"}


@pytest.fixture(
    params=[
        "sqlite",
        pytest.param(
            "postgresql",
            marks=pytest.mark.skipif(
                not os.environ.get("DISTRIBONILLA_TEST_DATABASE_URL"),
                reason="Disposable PostgreSQL is not configured",
            ),
        ),
    ]
)
def db(request):
    if request.param == "postgresql":
        _, factory = request.getfixturevalue("pg_api")
        with factory() as session:
            yield session
        return
    session = request.getfixturevalue("db_session")
    session.add(Usuario(id=1, auth_user_id=uuid4(), activo=True))
    session.add(Item(id=1, codigo="A", nombre="A", precio_unitario=1, stock_actual=5))
    session.commit()
    yield session


def add_sale(db, **values):
    client = Cliente(identificacion=uuid4().hex, nombres="Ana")
    db.add(client)
    db.flush()
    sale = Venta(**{"cliente_id": client.id, "usuario_id": 1, **values})
    db.add(sale)
    db.flush()
    return sale


def test_defaults_come_from_the_database(db):
    sale = add_sale(db)
    client = db.get(Cliente, sale.cliente_id)
    assert client.tipo_identificacion == "cedula"
    assert client.creado_en is not None
    assert (sale.forma_pago, sale.estado) == ("efectivo", "completada")
    assert sale.fecha is not None
    assert [sale.subtotal, sale.descuento, sale.iva, sale.total] == [Decimal(0)] * 4


def test_receipt_numbers_are_generated_and_unique(db):
    receipts = []
    for _ in range(3):
        receipt = Comprobante(venta_id=add_sale(db).id, subtotal=1, iva=0, total=1)
        db.add(receipt)
        db.flush()
        receipts.append(receipt.numero)
    assert len(set(receipts)) == 3
    assert all(len(n) == 11 and n[:2] == "C-" and n[2:].isdigit() for n in receipts)
    if db.get_bind().dialect.name == "postgresql":
        assert receipts == ["C-000000001", "C-000000002", "C-000000003"]


def test_a_sale_has_one_receipt(db):
    sale = add_sale(db)
    for _ in range(2):
        db.add(Comprobante(venta_id=sale.id, subtotal=1, iva=0, total=1))
    with pytest.raises(IntegrityError):
        db.flush()


@pytest.mark.parametrize("column", ["subtotal", "descuento", "iva", "total"])
def test_negative_sale_amounts_are_rejected(db, column):
    with pytest.raises(IntegrityError):
        add_sale(db, **{column: Decimal("-0.01")})


@pytest.mark.parametrize("column", ["cantidad", "precio_unitario", "subtotal"])
def test_line_values_must_be_positive(db, column):
    line = {"cantidad": 1, "precio_unitario": 1, "subtotal": 1, column: 0}
    db.add(DetalleVenta(venta_id=add_sale(db).id, producto_id=1, **line))
    with pytest.raises(IntegrityError):
        db.flush()


@pytest.mark.parametrize("missing", ["cliente_id", "usuario_id"])
def test_a_sale_needs_its_client_and_user(db, missing):
    with pytest.raises(IntegrityError):
        add_sale(db, **{missing: None})


def test_client_identification_is_unique(db):
    db.add_all(Cliente(identificacion="0912345678", nombres=n) for n in ("Ana", "Eva"))
    with pytest.raises(IntegrityError):
        db.flush()


def test_a_movement_can_only_point_to_an_existing_sale(db):
    db.add(
        MovimientoInventario(
            producto_id=1,
            tipo="salida",
            cantidad=1,
            motivo="Venta",
            fecha=add_sale(db).fecha,
            usuario_id=1,
            venta_id=999,
            stock_anterior=5,
            stock_resultante=4,
        )
    )
    with pytest.raises(IntegrityError):
        db.flush()


def test_settings_are_read_by_key(db):
    db.add(Configuracion(clave="iva", valor="15"))
    db.flush()
    query = select(Configuracion.valor).where(Configuracion.clave == "iva")
    assert db.scalar(query) == "15"


@pytest.mark.parametrize("module", ["inventory", "item", "sale"])
def test_importing_any_model_registers_all_of_them(module):
    script = (
        f"import app.models.{module}; from app.db.base import Base; "
        "Base.metadata.sorted_tables; print(*Base.metadata.tables)"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=True
    )
    assert SALE_TABLES | {"productos", "usuarios"} <= set(result.stdout.split())

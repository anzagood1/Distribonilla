"""Contract of the sales API."""

import json
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.schemas.sale import SaleCreate, SaleResponse


def sale(**changes):
    return {
        "cliente_id": 1,
        "forma_pago": "efectivo",
        "items": [{"producto_id": 1, "cantidad": 2}],
        "total_esperado": 23.45,
        **changes,
    }


def test_valid_sale_keeps_exact_money():
    request = SaleCreate.model_validate_json(json.dumps(sale()))
    assert request.total_esperado == Decimal("23.45")
    assert request.items[0].cantidad == 2


def test_null_client_means_final_consumer():
    assert SaleCreate(**sale(cliente_id=None)).cliente_id is None


@pytest.mark.parametrize("payment", ["efectivo", "transferencia", "tarjeta"])
def test_accepted_payments(payment):
    assert SaleCreate(**sale(forma_pago=payment)).forma_pago == payment


def test_a_hundred_products_are_accepted():
    items = [{"producto_id": i, "cantidad": 1} for i in range(1, 101)]
    assert len(SaleCreate(**sale(items=items)).items) == 100


@pytest.mark.parametrize(
    "changes",
    [
        {"forma_pago": "credito"},
        {"forma_pago": "cheque"},
        {"cliente_id": 0},
        {"cliente_id": "1"},
        {"cliente_id": 2**63},
        {"items": []},
        {"items": [{"producto_id": i, "cantidad": 1} for i in range(1, 102)]},
        {"items": [{"producto_id": 1, "cantidad": 1}] * 2},
        {"items": [{"producto_id": 0, "cantidad": 1}]},
        {"items": [{"producto_id": 2**63, "cantidad": 1}]},
        {"items": [{"producto_id": 1, "cantidad": 0}]},
        {"items": [{"producto_id": 1, "cantidad": 1.5}]},
        {"items": [{"producto_id": 1, "cantidad": 2_147_483_648}]},
        {"items": [{"producto_id": 1, "cantidad": 1, "precio_unitario": 1}]},
        {"total_esperado": 0},
        {"total_esperado": 1.234},
        {"total_esperado": "NaN"},
        {"descuento": 5},
    ],
)
def test_invalid_sales_are_rejected(changes):
    with pytest.raises(ValidationError):
        SaleCreate(**sale(**changes))


@pytest.mark.parametrize(
    "field", ["cliente_id", "forma_pago", "items", "total_esperado"]
)
def test_missing_fields_are_rejected(field):
    data = sale()
    del data[field]
    with pytest.raises(ValidationError):
        SaleCreate(**data)


def test_response_tells_sizes_apart_and_shows_money_as_numbers():
    response = SaleResponse(
        id=1,
        numero="C-000000001",
        fecha=datetime(2026, 12, 24, tzinfo=UTC),
        cliente={"nombre": "Consumidor final", "identificacion": "9999999999999"},
        forma_pago="efectivo",
        items=[
            {
                "producto_id": id,
                "codigo": f"PRD-0000{id}",
                "nombre": "Camiseta",
                "talla": size,
                "cantidad": 2,
                "precio_unitario": Decimal("10.10"),
                "aplica_iva": True,
                "subtotal": Decimal("20.20"),
            }
            for id, size in ((1, "S"), (2, "M"), (3, None))
        ],
        subtotal=Decimal("60.60"),
        iva_porcentaje=Decimal(15),
        iva=Decimal("9.09"),
        total=Decimal("69.69"),
    )
    assert response.total == Decimal("69.69")
    body = json.loads(response.model_dump_json())
    assert list(body) == [
        "id",
        "numero",
        "fecha",
        "cliente",
        "forma_pago",
        "items",
        "subtotal",
        "iva_porcentaje",
        "iva",
        "total",
    ]
    money = [body[k] for k in ("subtotal", "iva_porcentaje", "iva", "total")]
    assert money == [60.6, 15, 9.09, 69.69]
    assert list(body["items"][0]) == [
        "producto_id",
        "codigo",
        "nombre",
        "talla",
        "cantidad",
        "precio_unitario",
        "aplica_iva",
        "subtotal",
    ]
    assert [(item["codigo"], item["talla"]) for item in body["items"]] == [
        ("PRD-00001", "S"),
        ("PRD-00002", "M"),
        ("PRD-00003", None),
    ]
    assert body["items"][0]["precio_unitario"] == 10.1
    assert body["items"][0]["subtotal"] == 20.2

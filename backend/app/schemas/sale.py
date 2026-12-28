from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StrictInt,
    field_validator,
)

from app.schemas.inventory import Cantidad
from app.schemas.item import Precio

Id = Annotated[StrictInt, Field(gt=0, le=2**63 - 1)]
# Decimal in Python, number in JSON. Unlike Precio, it accepts zero.
Monto = Annotated[Decimal, PlainSerializer(float, return_type=float, when_used="json")]


class SaleItemCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    producto_id: Id
    cantidad: Cantidad


class SaleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cliente_id: Id | None = Field(..., description="null = Consumidor final")
    forma_pago: Literal["efectivo", "transferencia", "tarjeta"]
    items: list[SaleItemCreate] = Field(..., min_length=1, max_length=100)
    total_esperado: Precio

    @field_validator("items")
    @classmethod
    def productos_sin_repetir(cls, value: list[SaleItemCreate]) -> list[SaleItemCreate]:
        if len({item.producto_id for item in value}) != len(value):
            raise ValueError("Hay productos repetidos en la venta")
        return value


class SaleClientResponse(BaseModel):
    nombre: str
    identificacion: str


class SaleItemResponse(BaseModel):
    producto_id: int
    codigo: str
    nombre: str
    talla: str | None
    cantidad: int
    precio_unitario: Monto
    aplica_iva: bool
    subtotal: Monto


class SaleResponse(BaseModel):
    id: int
    numero: str
    fecha: datetime
    cliente: SaleClientResponse
    forma_pago: str
    items: list[SaleItemResponse]
    subtotal: Monto
    iva_porcentaje: Monto
    iva: Monto
    total: Monto

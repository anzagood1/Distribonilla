from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

# Quantities and stock are PostgreSQL `integer` columns.
MAX_STOCK = 2_147_483_647
Cantidad = Annotated[StrictInt, Field(gt=0, le=MAX_STOCK)]


def sin_nul(value: str | None) -> str | None:
    """PostgreSQL no puede guardar el carácter nulo."""
    if value is not None and "\x00" in value:
        raise ValueError("El campo contiene un carácter no permitido")
    return value


class InventoryEntryCreate(BaseModel):
    producto_id: StrictInt = Field(..., gt=0)
    cantidad: Cantidad
    motivo: str = Field(..., min_length=1, max_length=500)
    notas: str | None = Field(default=None, max_length=2000)

    _sin_nul = field_validator("motivo", "notas")(sin_nul)

    @field_validator("motivo")
    @classmethod
    def motivo_no_vacio(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("El motivo no puede estar vacío")
        return value

    @field_validator("notas")
    @classmethod
    def notas_validas(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class InventoryEntryResponse(BaseModel):
    id: int
    producto_id: int
    tipo: str
    cantidad: int
    motivo: str
    notas: str | None
    fecha: datetime
    usuario_id: int
    stock_anterior: int
    stock_resultante: int

    model_config = ConfigDict(from_attributes=True)


class InventoryMovementResponse(InventoryEntryResponse):
    usuario_nombre: str | None

from typing import Literal

from pydantic import BaseModel, Field, StrictInt, field_validator

from app.schemas.inventory import Cantidad, sin_nul


class InventoryExitCreate(BaseModel):
    producto_id: StrictInt = Field(..., gt=0)
    cantidad: Cantidad
    motivo: Literal["merma", "daño", "ajuste"]
    notas: str | None = Field(default=None, max_length=2000)

    _sin_nul = field_validator("notas")(sin_nul)

    @field_validator("notas")
    @classmethod
    def normalize_notes(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None

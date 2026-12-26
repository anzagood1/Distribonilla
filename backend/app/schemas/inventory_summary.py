from datetime import date, datetime

from pydantic import BaseModel, ConfigDict

from app.schemas.item import ItemResponse


class RecentMovement(BaseModel):
    id: int
    tipo: str
    cantidad: int
    motivo: str
    fecha: datetime
    producto_id: int
    producto_nombre: str
    producto_talla: str | None
    usuario_nombre: str | None

    model_config = ConfigDict(from_attributes=True)


class DayUnits(BaseModel):
    """Units, not number of movements."""

    fecha: date
    entradas: int
    salidas: int


class InventorySummary(BaseModel):
    activos: int
    stock_bajo: int
    agotados: int
    inactivos: int
    por_reponer: list[ItemResponse]
    movimientos_recientes: list[RecentMovement]
    dias: list[DayUnits]

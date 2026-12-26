from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user, get_db, role_name
from app.models.inventory import Usuario

router = APIRouter()


class Me(BaseModel):
    nombre: str | None
    rol: str | None


@router.get("/me", response_model=Me)
def read_me(
    user: Annotated[Usuario, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
):
    """
    Dice quién inició sesión y su rol. Sirve para mostrar opciones: el permiso lo
    decide cada ruta.
    """
    return {"nombre": user.nombre, "rol": role_name(db, user)}

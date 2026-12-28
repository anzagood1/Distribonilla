"""Local database to try the project: the real structure with invented data."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import NamedTuple
from uuid import NAMESPACE_DNS, UUID, uuid5

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.models.inventory import MovimientoInventario, Rol, Usuario
from app.models.item import Categoria, Item
from app.models.sale import Cliente, Configuracion

HOST = "127.0.0.1"
STRUCTURE = Path(__file__).with_name("local_structure.sql")


class Person(NamedTuple):
    name: str
    email: str
    role: str

    @property
    def id(self) -> UUID:
        return uuid5(NAMESPACE_DNS, self.email)


PEOPLE = (
    Person("Rosa Inventada", "administrador@example.com", "Administrador"),
    Person("Luis Inventado", "empleado@example.com", "Empleado"),
)
CATEGORIES = ("Escolar", "Médica", "Industrial")
# Name, category, price and sizes. Each size is one product.
PRODUCTS = (
    ("Polo escolar blanco", "Escolar", "12.00", ("10", "12", "14", "16")),
    ("Falda escolar plisada", "Escolar", "15.75", ("8", "10", "12")),
    ("Pantalón escolar azul", "Escolar", "17.50", ("10", "12", "14")),
    ("Bata médica blanca", "Médica", "24.90", ("S", "M", "L")),
    ("Conjunto quirúrgico celeste", "Médica", "29.99", ("S", "M", "L", "XL")),
    ("Overol con cinta reflectiva", "Industrial", "38.00", ("38", "40", "42")),
    ("Chaleco reflectivo", "Industrial", "9.25", ("M", "L", "XL")),
    ("Chaqueta industrial", "Industrial", "41.90", ("M", "L")),
    ("Camiseta negra", None, "8.00", ("S", "M", "L", "XL")),
    ("Mandil blanco", None, "9.50", (None,)),
)
MINIMUM = 5
# Type, number, first and last names.
CLIENTS = (
    ("consumidor_final", "9999999999999", "Consumidor final", None),
    ("cedula", "0000000001", "Ana", "Inventada"),
    ("ruc", "0000000002001", "Colegio Inventado", None),
    ("pasaporte", "INVENTADO-3", "Juan", "Inventado"),
)


def require_local(address: str) -> None:
    """Options are not allowed either: `?host=` would win over the visible address."""
    url = make_url(address)
    if url.host != HOST or url.query:
        raise ValueError(f"Solo se permite una dirección en {HOST}, sin opciones")


def _movements(index: int, now: datetime):
    """Opening, purchase and exit of a product. Some end low and some without stock."""
    opening = 12 + index * 7 % 30
    left = 0 if index % 10 == 3 else 2 if index % 6 == 1 else opening
    bought = now - timedelta(days=index % 6 + 1)
    sold = bought + timedelta(days=1, minutes=-30 - index)
    return (
        ("entrada", opening, "Stock inicial", now - timedelta(days=20)),
        ("entrada", 6, "Compra a proveedor", bought),
        ("salida", opening + 6 - left, ("ajuste", "merma", "daño")[index % 3], sold),
    )


def _seed(db: Session) -> None:
    db.execute(
        text("INSERT INTO auth.users (id) VALUES (:id)"),
        [{"id": person.id} for person in PEOPLE],
    )
    roles = {person.role: Rol(nombre=person.role) for person in PEOPLE}
    categories = {name: Categoria(nombre=name) for name in CATEGORIES}
    db.add_all([*roles.values(), *categories.values()])
    db.flush()
    users = [
        Usuario(
            auth_user_id=person.id,
            nombre=person.name,
            correo=person.email,
            rol_id=roles[person.role].id,
        )
        for person in PEOPLE
    ]
    products = [
        Item(
            nombre=name,
            categoria_id=categories[category].id if category else None,
            precio_unitario=price,
            talla=size,
            stock_minimo=MINIMUM,
        )
        for name, category, price, sizes in PRODUCTS
        for size in sizes
    ]
    db.add_all(
        Cliente(
            tipo_identificacion=kind,
            identificacion=number,
            nombres=names,
            apellidos=surnames,
        )
        for kind, number, names, surnames in CLIENTS
    )
    db.add(
        Configuracion(
            clave="iva_porcentaje",
            valor="15",
            descripcion="Porcentaje de IVA. Es un valor de prueba.",
        )
    )
    # One by one: the codes follow this order.
    for row in (*users, *products):
        db.add(row)
        db.flush()

    now = datetime.now(UTC)
    for index, product in enumerate(products):
        stock = 0
        for number, (kind, quantity, reason, date) in enumerate(_movements(index, now)):
            before = stock
            stock += quantity if kind == "entrada" else -quantity
            # The trigger changes the stock of the product.
            db.add(
                MovimientoInventario(
                    producto_id=product.id,
                    tipo=kind,
                    cantidad=quantity,
                    motivo=reason,
                    fecha=date,
                    usuario_id=users[number % 2].id,
                    stock_anterior=before,
                    stock_resultante=stock,
                )
            )
            db.flush()
    db.refresh(products[-1])
    products[-1].activo = False


def load(address: str) -> None:
    """Fill an empty database, all or nothing."""
    require_local(address)
    engine = create_engine(address)
    try:
        with engine.begin() as connection:
            connection.execute(text(STRUCTURE.read_text(encoding="utf-8")))
            with Session(connection) as db:
                _seed(db)
                db.flush()
    finally:
        engine.dispose()

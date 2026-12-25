"""Sales tables. They already exist in Supabase; no migration creates them."""

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    Enum,
    ForeignKey,
    Identity,
    Integer,
    Numeric,
    Sequence,
    Text,
    func,
)
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.expression import ColumnElement

from app.db.base import Base

Sequence("seq_comprobante", metadata=Base.metadata)


class NumeroComprobante(ColumnElement):
    """Database default of comprobantes.numero: 'C-' and nine digits."""

    inherit_cache = True


@compiles(NumeroComprobante, "postgresql")
def _numero_postgresql(_element, _compiler, **_kwargs):
    return "('C-' || lpad(nextval('seq_comprobante')::text, 9, '0'))"


# shortcut: SQLite has no sequences, so tests get random numbers, not consecutive ones.
@compiles(NumeroComprobante, "sqlite")
def _numero_sqlite(_element, _compiler, **_kwargs):
    return "(printf('C-%09d', abs(random() % 1000000000)))"


def _id():
    return Column(
        BigInteger().with_variant(Integer, "sqlite"), Identity(), primary_key=True
    )


def _fecha():
    return Column(DateTime(timezone=True), nullable=False, server_default=func.now())


def _monto():
    return Column(Numeric, nullable=False, default=0, server_default="0")


def _opcion(name, *values):
    return Column(
        Enum(*values, name=name, create_constraint=False),
        nullable=False,
        default=values[0],
        server_default=values[0],
    )


class Cliente(Base):
    __tablename__ = "clientes"

    id = _id()
    tipo_identificacion = _opcion(
        "tipo_identificacion", "cedula", "ruc", "pasaporte", "consumidor_final"
    )
    identificacion = Column(Text, nullable=False, unique=True)
    nombres = Column(Text, nullable=False)
    apellidos = Column(Text)
    correo = Column(Text)
    telefono = Column(Text)
    direccion = Column(Text)
    creado_en = _fecha()


class Venta(Base):
    __tablename__ = "ventas"
    __table_args__ = (
        CheckConstraint("subtotal >= 0", name="ventas_subtotal_check"),
        CheckConstraint("descuento >= 0", name="ventas_descuento_check"),
        CheckConstraint("iva >= 0", name="ventas_iva_check"),
        CheckConstraint("total >= 0", name="ventas_total_check"),
    )

    id = _id()
    cliente_id = Column(BigInteger, ForeignKey("clientes.id"), nullable=False)
    usuario_id = Column(BigInteger, ForeignKey("usuarios.id"), nullable=False)
    fecha = _fecha()
    forma_pago = _opcion(
        "forma_pago", "efectivo", "transferencia", "tarjeta", "credito"
    )
    estado = _opcion("estado_venta", "completada", "anulada")
    subtotal = _monto()
    descuento = _monto()
    iva = _monto()
    total = _monto()


class DetalleVenta(Base):
    __tablename__ = "detalle_venta"
    __table_args__ = (
        CheckConstraint("cantidad > 0", name="detalle_venta_cantidad_check"),
        CheckConstraint(
            "precio_unitario > 0", name="detalle_venta_precio_unitario_check"
        ),
        CheckConstraint("subtotal > 0", name="detalle_venta_subtotal_check"),
    )

    id = _id()
    venta_id = Column(BigInteger, ForeignKey("ventas.id"), nullable=False)
    producto_id = Column(BigInteger, ForeignKey("productos.id"), nullable=False)
    cantidad = Column(Integer, nullable=False)
    precio_unitario = Column(Numeric, nullable=False)
    subtotal = Column(Numeric, nullable=False)


class Comprobante(Base):
    __tablename__ = "comprobantes"

    id = _id()
    numero = Column(
        Text, nullable=False, unique=True, server_default=NumeroComprobante()
    )
    venta_id = Column(BigInteger, ForeignKey("ventas.id"), nullable=False, unique=True)
    fecha = _fecha()
    subtotal = Column(Numeric, nullable=False)
    iva = Column(Numeric, nullable=False)
    total = Column(Numeric, nullable=False)


class Configuracion(Base):
    __tablename__ = "configuracion"

    clave = Column(Text, primary_key=True)
    valor = Column(Text, nullable=False)
    descripcion = Column(Text)

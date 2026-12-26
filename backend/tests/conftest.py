import os
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("VITE_SUPABASE_URL", "https://test.supabase.co")
os.environ.setdefault("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key")
os.environ.setdefault("DATABASE_URL", "postgresql://test:test@localhost/test")


@pytest.fixture
def db_session():
    from app.db.base import Base

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _enable_constraints(dbapi_connection, _):
        dbapi_connection.execute("PRAGMA ignore_check_constraints = OFF")
        dbapi_connection.execute("PRAGMA foreign_keys = ON")

    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, autocommit=False, autoflush=False)()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(engine)


@pytest.fixture
def client(db_session):
    from app.api.dependencies import get_db
    from app.main import app

    app.dependency_overrides[get_db] = lambda: db_session
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def opening_entry(db_session):
    """A product created with stock needs its user and the trigger that adds the stock."""
    from test_sale_stock import SQLITE_TRIGGER

    from app.models.inventory import Usuario

    db_session.execute(text(SQLITE_TRIGGER))
    db_session.add(Usuario(id=7, auth_user_id=uuid4(), activo=True))
    db_session.commit()


@pytest.fixture
def admin_role(db_session):
    """Role 1 is Administrador. Only an administrator can edit a product."""
    from app.models.inventory import Rol

    db_session.add(Rol(id=1, nombre="Administrador"))
    db_session.commit()

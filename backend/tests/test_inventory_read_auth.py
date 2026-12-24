from datetime import date, datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from supabase_auth.errors import AuthError

from app.main import app
from app.models.inventory import MovimientoInventario, Usuario
from app.models.item import Item

ITEMS = "/api/v1/inventory/items/"
LOW_STOCK = f"{ITEMS}low-stock/"
KARDEX = f"{ITEMS}101/movements"
READS = (ITEMS, LOW_STOCK, KARDEX)
USER_ID = UUID("acbd0001-4ef2-427b-843c-2d9fab122e75")
BEARER = {"Authorization": "Bearer fixture-session"}


@pytest.mark.parametrize("path", (ITEMS, LOW_STOCK, f"{ITEMS}{{item_id}}/movements"))
def test_inventory_get_declares_bearer_security(path):
    operation = app.openapi()["paths"][path]["get"]
    assert {"HTTPBearer": []} in operation.get("security", [])


@pytest.fixture
def auth_provider(monkeypatch):
    provider = Mock()
    provider.auth.get_user.return_value = SimpleNamespace(
        user=SimpleNamespace(id=str(USER_ID))
    )
    monkeypatch.setattr("app.api.dependencies.create_supabase_client", lambda: provider)
    return provider.auth.get_user


@pytest.fixture
def inventory(db_session):
    db_session.add_all(
        [
            Usuario(id=7, auth_user_id=USER_ID, activo=True),
            Item(
                id=101,
                codigo="LOW",
                nombre="Low",
                precio_unitario=1,
                stock_actual=2,
                stock_minimo=3,
            ),
            Item(
                id=102,
                codigo="NORMAL",
                nombre="Normal",
                precio_unitario=1,
                stock_actual=9,
                stock_minimo=3,
            ),
        ]
    )
    db_session.flush()
    db_session.add_all(
        [
            MovimientoInventario(
                id=i,
                producto_id=101,
                tipo="entrada",
                cantidad=1,
                motivo="Fixture",
                notas="Internal fixture note",
                fecha=datetime(2026, 11, day, 12, tzinfo=timezone.utc),
                usuario_id=7,
                stock_anterior=i - 1,
                stock_resultante=i,
            )
            for i, day in ((1, 21), (2, 22))
        ]
    )
    db_session.commit()


@pytest.mark.parametrize("path", READS)
@pytest.mark.parametrize(
    ("identity", "expected"),
    [
        ("missing", 401),
        ("invalid", 401),
        ("expired", 401),
        ("unknown", 403),
        ("inactive", 403),
    ],
)
def test_protected_read_denies_without_inventory_data(
    client, db_session, auth_provider, path, identity, expected
):
    headers = {} if identity == "missing" else BEARER
    if identity in {"invalid", "expired"}:
        auth_provider.side_effect = AuthError(f"Fixture {identity} token", code=None)
    if identity == "inactive":
        db_session.add(Usuario(id=7, auth_user_id=USER_ID, activo=False))
        db_session.commit()

    response = client.get(path, headers=headers)

    assert response.status_code == expected
    assert set(response.json()) == {"detail"}
    assert isinstance(response.json()["detail"], str)
    if expected == 401:
        assert response.headers["WWW-Authenticate"] == "Bearer"
    if identity == "missing":
        auth_provider.assert_not_called()
    else:
        auth_provider.assert_called_once_with("fixture-session")


def test_active_user_reads_catalog_and_only_low_stock_items(
    client, inventory, auth_provider
):
    catalog = client.get(ITEMS, params={"limit": 1, "skip": 1}, headers=BEARER)
    alerts = client.get(LOW_STOCK, params={"limit": 1, "skip": 0}, headers=BEARER)
    assert catalog.status_code == alerts.status_code == 200
    assert [item["codigo"] for item in catalog.json()] == ["NORMAL"]
    assert [(item["codigo"], item["stock_bajo"]) for item in alerts.json()] == [
        ("LOW", True)
    ]


def test_active_user_reads_kardex_date_range_and_keeps_not_found(
    client, inventory, auth_provider
):
    day = date(2026, 11, 22).isoformat()
    params = {"from_date": day, "to_date": day}
    response = client.get(KARDEX, params=params, headers=BEARER)
    assert response.status_code == 200
    assert [(row["id"], row["notas"]) for row in response.json()] == [
        (2, "Internal fixture note")
    ]
    assert (
        client.get(
            KARDEX, params={**params, "from_date": "2026-11-23"}, headers=BEARER
        ).status_code
        == 422
    )
    assert client.get(f"{ITEMS}999/movements", headers=BEARER).status_code == 404


@pytest.mark.parametrize("path", READS)
@pytest.mark.parametrize(
    ("origin", "expected"),
    [("http://localhost:5173", 200), ("https://not-allowed.invalid", 400)],
)
def test_inventory_preflight_does_not_call_auth(
    client, auth_provider, path, origin, expected
):
    response = client.options(
        path,
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert response.status_code == expected
    if expected == 200:
        assert response.headers["Access-Control-Allow-Origin"] == origin
        assert (
            "authorization" in response.headers["Access-Control-Allow-Headers"].lower()
        )
    else:
        assert "Access-Control-Allow-Origin" not in response.headers
    auth_provider.assert_not_called()

import httpx
from supabase import Client, ClientOptions, create_client

from app.core.config import settings

AUTH_TIMEOUT = httpx.Timeout(5.0)


class AuthTransport(httpx.HTTPTransport):
    """Retries once when Auth closes an idle connection just as it is reused."""

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        try:
            return super().handle_request(request)
        except (httpx.RemoteProtocolError, httpx.ReadError, httpx.WriteError):
            # Safe to repeat: this API only reads the user or signs in.
            return super().handle_request(request)


# Loading the TLS certificates is the slow part, so it happens once per process.
# HTTP/2 fails when several threads share a connection.
auth_transport = AuthTransport(
    http2=False,
    trust_env=False,
    # Equal limits: httpcore counts busy connections as idle and would close them all.
    limits=httpx.Limits(
        max_connections=40, max_keepalive_connections=40, keepalive_expiry=60
    ),
)


def close_auth_connections() -> None:
    """Only at shutdown: it breaks the requests in progress."""
    auth_transport.close()


def create_supabase_client() -> Client:
    """A new client per request: cookies and sessions belong to one user.

    Do not close it. That would close the transport shared with other requests.
    """
    return create_client(
        settings.VITE_SUPABASE_URL,
        settings.VITE_SUPABASE_PUBLISHABLE_KEY,
        ClientOptions(
            # The browser owns the session. Renewing it here would revoke its token.
            auto_refresh_token=False,
            persist_session=False,
            httpx_client=httpx.Client(
                transport=auth_transport,
                trust_env=False,
                timeout=AUTH_TIMEOUT,
                follow_redirects=True,
            ),
        ),
    )


import ipaddress
import os
import ssl
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from flask_cors import CORS
from sqlalchemy import URL, text
from sqlalchemy.engine.url import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.pool import NullPool
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from app.extensions import db, migrate, jwt

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

_DEFAULT_DEV_CORS_ORIGINS: tuple[str, ...] = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
)
_LOCAL_DB_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
_SUPPORTED_ENV_DB_DRIVERS: frozenset[str] = frozenset({"mysql+pymysql", "postgresql+pg8000"})
_SUPPORTED_TEST_DB_DRIVERS: frozenset[str] = frozenset({"sqlite", "sqlite+pysqlite"})
_SECURE_PG_SSLMODES: frozenset[str] = frozenset({"require", "verify-ca", "verify-full"})
_VALID_PG_SSLMODES: frozenset[str] = frozenset(
    {"disable", "allow", "prefer", "require", "verify-ca", "verify-full"}
)
_VALID_DB_POOLER_MODES: frozenset[str] = frozenset({"auto", "session", "transaction", "direct"})
_WEAK_SECRET_KEY_VALUES: frozenset[str] = frozenset(
    {
        "replace-with-strong-random-secret-key",
        "changeme",
        "change-me",
        "secret",
        "secret-key",
        "dev-secret",
        "development",
        "default",
        "placeholder",
        "test-secret",
        "your-secret-key",
    }
)


def _validate_production_secret_key(secret_key: object) -> None:
    """Reject missing, placeholder, or low-entropy SECRET_KEY values in production."""
    message = (
        "Invalid SECRET_KEY configuration for production: SECRET_KEY must be a "
        "non-placeholder random string of at least 32 characters "
        "(generate one with `python -c \"import secrets; print(secrets.token_urlsafe(48))\"`)."
    )
    if not isinstance(secret_key, str):
        raise RuntimeError(message)
    cleaned = secret_key.strip()
    if len(cleaned) < 32:
        raise RuntimeError(message)
    lowered = cleaned.lower()
    if (
        lowered in _WEAK_SECRET_KEY_VALUES
        or "replace-with" in lowered
        or "changeme" in lowered
        or "change-me" in lowered
    ):
        raise RuntimeError(message)
    if len(set(cleaned)) < 8:
        raise RuntimeError(message)


def _parse_cors_allowed_origins(raw_origins: object, *, is_production: bool) -> list[str]:
    """Parse explicit CORS origin allowlist, never permitting wildcard '*'."""
    entries: list[str] = []
    if isinstance(raw_origins, str):
        entries = [part.strip() for part in raw_origins.split(",")]
    elif isinstance(raw_origins, (list, tuple, set)):
        entries = [str(part).strip() for part in raw_origins if part is not None]

    cleaned: list[str] = []
    for item in entries:
        if not item or item == "*":
            continue
        if item not in cleaned:
            cleaned.append(item)

    if cleaned:
        return cleaned
    if is_production:
        return []
    return list(_DEFAULT_DEV_CORS_ORIGINS)


_HTTP_ERROR_MAP: dict[int, tuple[str, str]] = {
    400: ("bad_request", "Invalid request."),
    401: ("unauthorized", "Authentication is required."),
    403: ("forbidden", "You do not have permission to perform this action."),
    404: ("not_found", "The requested resource was not found."),
    405: ("method_not_allowed", "HTTP method is not allowed for this endpoint."),
    409: ("conflict", "Request conflicts with the current resource state."),
    413: ("payload_too_large", "Request payload exceeds the maximum allowed size."),
    415: ("unsupported_media_type", "Unsupported media type."),
    422: ("unprocessable_entity", "The request could not be processed."),
    429: ("rate_limit_exceeded", "Too many requests. Please wait a moment and try again."),
}


def _parse_bool_env(raw_val: str | None, *, default: bool = False) -> bool:
    if raw_val is None:
        return default
    cleaned = str(raw_val).strip().lower()
    if not cleaned:
        return default
    if cleaned in ("1", "true", "yes", "on"):
        return True
    if cleaned in ("0", "false", "no", "off"):
        return False
    return default


def _parse_positive_int_env(raw_val: str | None, *, default: int) -> int:
    if raw_val is None:
        return default
    cleaned = str(raw_val).strip()
    if not cleaned:
        return default
    try:
        parsed = int(cleaned)
    except ValueError:
        return default
    return parsed if parsed > 0 else default


def _parse_optional_non_negative_int(raw_val: str | None) -> int | None:
    if raw_val is None:
        return None
    cleaned = str(raw_val).strip()
    if not cleaned:
        return None
    try:
        parsed = int(cleaned)
    except ValueError:
        return None
    return parsed if parsed >= 0 else None


def _parse_non_negative_int_setting(
    raw_val: object,
    *,
    setting_name: str,
    default: int = 0,
) -> int:
    """Parse a trusted-proxy hop count setting strictly, rejecting negative or invalid values."""
    if raw_val is None:
        return default
    if isinstance(raw_val, bool):
        raise RuntimeError(f"Invalid {setting_name}: boolean value is not permitted.")
    if isinstance(raw_val, int):
        parsed = raw_val
    elif isinstance(raw_val, str):
        cleaned = raw_val.strip()
        if not cleaned:
            return default
        try:
            parsed = int(cleaned)
        except ValueError as exc:
            raise RuntimeError(f"Invalid {setting_name}: must be a non-negative integer.") from exc
    else:
        raise RuntimeError(f"Invalid {setting_name}: must be a non-negative integer.")
    if parsed < 0:
        raise RuntimeError(f"Invalid {setting_name}: must be >= 0.")
    return parsed


def _normalize_ip_address(raw_value: object) -> str | None:
    if not isinstance(raw_value, str):
        return None
    cleaned = raw_value.strip()
    if not cleaned:
        return None
    try:
        return str(ipaddress.ip_address(cleaned))
    except ValueError:
        return None


class _ValidatedProxyFix:
    """Apply Werkzeug ProxyFix with explicit hop counts and valid-IP verification."""

    def __init__(
        self,
        wsgi_app,
        *,
        x_for: int = 0,
        x_proto: int = 0,
        x_host: int = 0,
        x_port: int = 0,
        x_prefix: int = 0,
    ) -> None:
        def _validated_downstream(environ, start_response):
            orig = environ.get("werkzeug.proxy_fix.orig") or {}
            if x_for > 0:
                orig_remote = orig.get("REMOTE_ADDR")
                candidate = environ.get("REMOTE_ADDR")
                if candidate != orig_remote:
                    normalized = _normalize_ip_address(candidate)
                    if normalized is not None:
                        environ["REMOTE_ADDR"] = normalized
                    elif orig_remote is not None:
                        environ["REMOTE_ADDR"] = orig_remote
                    else:
                        environ.pop("REMOTE_ADDR", None)
            if x_proto > 0:
                scheme = str(environ.get("wsgi.url_scheme", "")).strip().lower()
                if scheme not in ("http", "https"):
                    orig_scheme = orig.get("wsgi.url_scheme")
                    environ["wsgi.url_scheme"] = orig_scheme or "http"
            return wsgi_app(environ, start_response)

        self._wrapped = ProxyFix(
            _validated_downstream,
            x_for=x_for,
            x_proto=x_proto,
            x_host=x_host,
            x_port=x_port,
            x_prefix=x_prefix,
        )

    def __call__(self, environ, start_response):
        return self._wrapped(environ, start_response)


def _configure_trusted_proxies(app: Flask) -> None:
    """Enable ProxyFix only when explicit non-zero trusted proxy hop counts are configured."""
    base_hops = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_COUNT"),
        setting_name="TRUSTED_PROXY_COUNT",
        default=0,
    )
    x_for = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_X_FOR"),
        setting_name="TRUSTED_PROXY_X_FOR",
        default=base_hops,
    )
    x_proto = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_X_PROTO"),
        setting_name="TRUSTED_PROXY_X_PROTO",
        default=base_hops,
    )
    x_host = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_X_HOST"),
        setting_name="TRUSTED_PROXY_X_HOST",
        default=0,
    )
    x_port = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_X_PORT"),
        setting_name="TRUSTED_PROXY_X_PORT",
        default=0,
    )
    x_prefix = _parse_non_negative_int_setting(
        app.config.get("TRUSTED_PROXY_X_PREFIX"),
        setting_name="TRUSTED_PROXY_X_PREFIX",
        default=0,
    )
    app.config["TRUSTED_PROXY_COUNT"] = base_hops
    app.config["TRUSTED_PROXY_X_FOR"] = x_for
    app.config["TRUSTED_PROXY_X_PROTO"] = x_proto
    app.config["TRUSTED_PROXY_X_HOST"] = x_host
    app.config["TRUSTED_PROXY_X_PORT"] = x_port
    app.config["TRUSTED_PROXY_X_PREFIX"] = x_prefix

    if any(hops > 0 for hops in (x_for, x_proto, x_host, x_port, x_prefix)):
        app.wsgi_app = _ValidatedProxyFix(
            app.wsgi_app,
            x_for=x_for,
            x_proto=x_proto,
            x_host=x_host,
            x_port=x_port,
            x_prefix=x_prefix,
        )


def _normalize_database_url(raw_url: str, *, allow_sqlite: bool = False) -> URL:
    """Parse and validate a database URL, normalizing legacy postgres:// schemes without leaking secrets."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise RuntimeError("Database URL cannot be empty.")

    cleaned = raw_url.strip()
    scheme, sep, rest = cleaned.partition("://")
    if not sep or not scheme:
        raise RuntimeError("Invalid DATABASE_URL format.")

    lowered_scheme = scheme.lower()
    if lowered_scheme in ("postgres", "postgresql", "postgresql+psycopg"):
        rewritten = f"postgresql+pg8000://{rest}"
    else:
        rewritten = cleaned

    try:
        parsed = make_url(rewritten)
    except Exception:
        # Suppress SQLAlchemy's underlying ArgumentError so raw credentials cannot leak.
        raise RuntimeError("Invalid DATABASE_URL format.") from None

    driver = (parsed.drivername or "").strip().lower()
    allowed = set(_SUPPORTED_ENV_DB_DRIVERS)
    if allow_sqlite:
        allowed.update(_SUPPORTED_TEST_DB_DRIVERS)

    if driver not in allowed:
        raise RuntimeError(
            f"Unsupported database dialect {parsed.drivername!r}. "
            "Supported dialects: 'mysql+pymysql' and 'postgresql+pg8000'."
        )

    if driver not in _SUPPORTED_TEST_DB_DRIVERS:
        host = (parsed.host or "").strip()
        if not host or ("[" in host and "]" not in host) or not (parsed.database or "").strip():
            raise RuntimeError("Invalid DATABASE_URL configuration: host and database name are required.")

    return parsed


def _apply_postgresql_ssl(parsed_url: URL) -> URL:
    """Enforce SSL for remote PostgreSQL URLs while respecting explicit stronger verification modes."""
    if (parsed_url.drivername or "").strip().lower() != "postgresql+pg8000":
        return parsed_url

    host = (parsed_url.host or "").strip().lower()
    is_local = host in _LOCAL_DB_HOSTS
    query = dict(parsed_url.query)

    raw_url_ssl = query.get("sslmode")
    if isinstance(raw_url_ssl, (list, tuple)):
        raw_url_ssl = raw_url_ssl[0] if raw_url_ssl else None
    raw_env_ssl = os.getenv("DB_SSLMODE")

    sslmode: str | None = None
    if isinstance(raw_url_ssl, str) and raw_url_ssl.strip():
        sslmode = raw_url_ssl.strip().lower()
    elif isinstance(raw_env_ssl, str) and raw_env_ssl.strip():
        sslmode = raw_env_ssl.strip().lower()
    elif not is_local:
        sslmode = "require"

    if sslmode is not None:
        if sslmode not in _VALID_PG_SSLMODES:
            raise RuntimeError(f"Invalid PostgreSQL sslmode {sslmode!r}.")
        if not is_local and sslmode not in _SECURE_PG_SSLMODES:
            raise RuntimeError(
                "Remote PostgreSQL connections require SSL ('require', 'verify-ca', or 'verify-full')."
            )
        query["sslmode"] = sslmode

    sslrootcert = (os.getenv("DB_SSLROOTCERT") or "").strip()
    if sslrootcert and "sslrootcert" not in query:
        query["sslrootcert"] = sslrootcert

    return parsed_url.set(query=query)


def _build_pg8000_ssl_context(
    sslmode: str | None,
    sslrootcert: str | None = None,
) -> ssl.SSLContext | None:
    """Map PostgreSQL sslmode/sslrootcert settings to a pure-Python ssl.SSLContext for pg8000."""
    if not sslmode or sslmode in ("disable", "allow"):
        return None

    cafile = sslrootcert.strip() if isinstance(sslrootcert, str) and sslrootcert.strip() else None
    if sslmode == "verify-full":
        ctx = ssl.create_default_context(cafile=cafile)
        ctx.check_hostname = True
        ctx.verify_mode = ssl.CERT_REQUIRED
        return ctx

    if sslmode == "verify-ca" or (sslmode == "require" and cafile is not None):
        ctx = ssl.create_default_context(cafile=cafile)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_REQUIRED
        return ctx

    # Matches libpq sslmode=require / prefer without explicit CA bundle: enforce TLS 1.2+ transport encryption.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _strip_pg8000_ssl_query_params(parsed_url: URL) -> URL:
    """Remove libpq-only SSL query keys because PGDialect_pg8000 forwards url.query directly to pg8000.connect."""
    if (parsed_url.drivername or "").strip().lower() != "postgresql+pg8000":
        return parsed_url
    query = dict(parsed_url.query)
    if "sslmode" not in query and "sslrootcert" not in query:
        return parsed_url
    query.pop("sslmode", None)
    query.pop("sslrootcert", None)
    return parsed_url.set(query=query)


def _build_database_engine_options(
    parsed_url: URL,
    user_options: dict | None = None,
) -> dict:
    """Build conservative SQLAlchemy pooling and Supavisor-compatible connect_args options."""
    driver = (parsed_url.drivername or "").strip().lower()
    if driver in _SUPPORTED_TEST_DB_DRIVERS:
        return dict(user_options) if user_options else {}

    pool_pre_ping = _parse_bool_env(os.getenv("DB_POOL_PRE_PING"), default=True)
    use_nullpool = _parse_bool_env(os.getenv("DB_POOL_USE_NULLPOOL"), default=False)
    pool_size = _parse_positive_int_env(os.getenv("DB_POOL_SIZE"), default=5)
    max_overflow = _parse_non_negative_int_setting(
        os.getenv("DB_MAX_OVERFLOW"),
        setting_name="DB_MAX_OVERFLOW",
        default=5,
    )
    pool_recycle = _parse_positive_int_env(os.getenv("DB_POOL_RECYCLE"), default=300)
    pool_timeout = _parse_positive_int_env(os.getenv("DB_POOL_TIMEOUT"), default=30)
    connect_timeout = _parse_positive_int_env(os.getenv("DB_CONNECT_TIMEOUT"), default=10)

    options: dict = {"pool_pre_ping": pool_pre_ping}
    if use_nullpool:
        options["poolclass"] = NullPool
    else:
        options["pool_size"] = pool_size
        options["max_overflow"] = max_overflow
        options["pool_recycle"] = pool_recycle
        options["pool_timeout"] = pool_timeout

    if driver == "postgresql+pg8000":
        pooler_mode = (os.getenv("DB_POOLER_MODE") or "auto").strip().lower() or "auto"
        if pooler_mode not in _VALID_DB_POOLER_MODES:
            raise RuntimeError(
                f"Invalid DB_POOLER_MODE {pooler_mode!r}. "
                "Expected 'auto', 'session', 'transaction', or 'direct'."
            )
        # pg8000 executes queries via simple/unnamed extended protocol (no server-side prepared statement cache),
        # which stays compatible with Supavisor session (5432) and transaction (6543) poolers alike.
        connect_args: dict = {"timeout": connect_timeout}
        raw_sslmode = parsed_url.query.get("sslmode")
        if isinstance(raw_sslmode, (list, tuple)):
            raw_sslmode = raw_sslmode[0] if raw_sslmode else None
        raw_sslrootcert = parsed_url.query.get("sslrootcert")
        if isinstance(raw_sslrootcert, (list, tuple)):
            raw_sslrootcert = raw_sslrootcert[0] if raw_sslrootcert else None
        ssl_context = _build_pg8000_ssl_context(raw_sslmode, raw_sslrootcert)
        if ssl_context is not None:
            connect_args["ssl_context"] = ssl_context
    else:
        connect_args = {"connect_timeout": connect_timeout}

    if user_options:
        user_copy = dict(user_options)
        user_connect_args = user_copy.pop("connect_args", None)
        options.update(user_copy)
        if isinstance(user_connect_args, dict):
            connect_args.update(user_connect_args)
        if options.get("poolclass") is NullPool:
            for pool_key in ("pool_size", "max_overflow", "pool_recycle", "pool_timeout"):
                options.pop(pool_key, None)

    options["connect_args"] = connect_args
    return options


def _resolve_database_settings(
    test_config: dict | None = None,
) -> tuple[str, dict]:
    """Resolve database URI and SQLAlchemy engine options from test_config, DATABASE_URL, or DB_* MySQL fallback."""
    user_engine_options = (
        test_config.get("SQLALCHEMY_ENGINE_OPTIONS")
        if isinstance(test_config, dict)
        else None
    )

    if isinstance(test_config, dict) and "SQLALCHEMY_DATABASE_URI" in test_config:
        raw_uri = test_config["SQLALCHEMY_DATABASE_URI"]
        parsed_url = _normalize_database_url(str(raw_uri), allow_sqlite=True)
        driver = (parsed_url.drivername or "").strip().lower()
        if driver in _SUPPORTED_TEST_DB_DRIVERS:
            return str(raw_uri), _build_database_engine_options(parsed_url, user_engine_options)
        resolved_url = _apply_postgresql_ssl(parsed_url)
        engine_options = _build_database_engine_options(resolved_url, user_engine_options)
        final_url = _strip_pg8000_ssl_query_params(resolved_url)
        return (
            final_url.render_as_string(hide_password=False),
            engine_options,
        )

    raw_database_url = (os.getenv("DATABASE_URL") or "").strip()
    required_vars = ["SECRET_KEY"] if raw_database_url else ["DB_NAME", "DB_USER", "DB_PASSWORD", "SECRET_KEY"]
    missing = [key for key in required_vars if not os.getenv(key)]
    if missing and test_config is None:
        raise RuntimeError(
            "Missing environment variables: " + ", ".join(missing)
        )

    if raw_database_url:
        parsed_url = _normalize_database_url(raw_database_url, allow_sqlite=False)
        resolved_url = _apply_postgresql_ssl(parsed_url)
    else:
        raw_port = (os.getenv("DB_PORT") or "3306").strip()
        try:
            db_port = int(raw_port)
        except ValueError:
            raise RuntimeError("Invalid DB_PORT configuration: must be an integer.") from None
        if db_port < 1 or db_port > 65535:
            raise RuntimeError("Invalid DB_PORT configuration: must be between 1 and 65535.")

        resolved_url = URL.create(
            drivername="mysql+pymysql",
            username=os.getenv("DB_USER"),
            password=os.getenv("DB_PASSWORD"),
            host=(os.getenv("DB_HOST") or "127.0.0.1").strip() or "127.0.0.1",
            port=db_port,
            database=os.getenv("DB_NAME"),
        )

    engine_options = _build_database_engine_options(resolved_url, user_engine_options)
    final_url = _strip_pg8000_ssl_query_params(resolved_url)
    return (
        final_url.render_as_string(hide_password=False),
        engine_options,
    )


def create_app(test_config: dict | None = None):
    app = Flask(__name__)

    database_url, database_engine_options = _resolve_database_settings(test_config)

    app.config["SECRET_KEY"] = os.getenv("SECRET_KEY")
    app.config["SQLALCHEMY_DATABASE_URI"] = database_url
    app.config["SQLALCHEMY_ENGINE_OPTIONS"] = database_engine_options
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    app.config["JWT_SECRET_KEY"] = os.getenv("SECRET_KEY")
    app.config["JWT_ACCESS_TOKEN_EXPIRES"] = timedelta(minutes=15)
    app.config["JWT_REFRESH_TOKEN_EXPIRES"] = timedelta(days=7)
    app.config["GUEST_BOOKING_TOKEN_POST_CHECKOUT_SECONDS"] = int(
        os.getenv("GUEST_BOOKING_TOKEN_POST_CHECKOUT_SECONDS", str(7 * 24 * 60 * 60))
    )
    app.config["GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS"] = int(
        os.getenv("GUEST_BOOKING_TOKEN_MAX_LIFETIME_SECONDS", str(90 * 24 * 60 * 60))
    )
    app.config["PUBLIC_BOOKING_RATE_LIMIT_ENABLED"] = (
        os.getenv("PUBLIC_BOOKING_RATE_LIMIT_ENABLED", "true").strip().lower()
        not in ("0", "false", "no")
    )
    app.config["PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS"] = int(
        os.getenv("PUBLIC_BOOKING_RATE_LIMIT_WINDOW_SECONDS", "300")
    )
    app.config["PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS"] = int(
        os.getenv("PUBLIC_BOOKING_RATE_LIMIT_IP_MAX_REQUESTS", "20")
    )
    app.config["PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS"] = int(
        os.getenv("PUBLIC_BOOKING_RATE_LIMIT_CONTACT_MAX_REQUESTS", "5")
    )
    app.config["PUBLIC_PAYMENT_RATE_LIMIT_ENABLED"] = (
        os.getenv("PUBLIC_PAYMENT_RATE_LIMIT_ENABLED", "true").strip().lower()
        not in ("0", "false", "no")
    )
    app.config["PUBLIC_PAYMENT_RATE_LIMIT_WINDOW_SECONDS"] = int(
        os.getenv("PUBLIC_PAYMENT_RATE_LIMIT_WINDOW_SECONDS", "60")
    )
    app.config["PUBLIC_PAYMENT_RATE_LIMIT_IP_MAX_REQUESTS"] = int(
        os.getenv("PUBLIC_PAYMENT_RATE_LIMIT_IP_MAX_REQUESTS", "30")
    )
    app.config["PUBLIC_PAYMENT_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = int(
        os.getenv("PUBLIC_PAYMENT_RATE_LIMIT_BOOKING_MAX_REQUESTS", "20")
    )
    app.config["UNPAID_BOOKING_GRACE_MINUTES"] = int(
        os.getenv("UNPAID_BOOKING_GRACE_MINUTES", "30")
    )
    app.config["ONLINE_PAYMENTS_ENABLED"] = _parse_bool_env(
        os.getenv("ONLINE_PAYMENTS_ENABLED"), default=False
    )
    app.config["RAZORPAY_PROVIDER"] = (
        os.getenv("RAZORPAY_PROVIDER", "razorpay").strip().lower() or "razorpay"
    )
    app.config["RAZORPAY_ENVIRONMENT"] = (
        os.getenv("RAZORPAY_ENVIRONMENT", "test").strip().lower() or "test"
    )
    app.config["RAZORPAY_LIVE_MODE_APPROVED"] = (
        os.getenv("RAZORPAY_LIVE_MODE_APPROVED", "false").strip().lower() in ("1", "true", "yes")
    )
    app.config["RAZORPAY_USE_UNIQUE_RECEIPT"] = (
        os.getenv("RAZORPAY_USE_UNIQUE_RECEIPT", "false").strip().lower() in ("1", "true", "yes")
    )
    app.config["RAZORPAY_KEY_ID"] = os.getenv("RAZORPAY_KEY_ID", "").strip()
    app.config["RAZORPAY_KEY_SECRET"] = os.getenv("RAZORPAY_KEY_SECRET", "").strip()
    app.config["RAZORPAY_WEBHOOK_SECRET"] = os.getenv("RAZORPAY_WEBHOOK_SECRET", "").strip()
    app.config["RAZORPAY_API_BASE_URL"] = os.getenv(
        "RAZORPAY_API_BASE_URL", "https://api.razorpay.com/v1"
    ).strip()
    app.config["RAZORPAY_HTTP_TIMEOUT_SECONDS"] = float(
        os.getenv("RAZORPAY_HTTP_TIMEOUT_SECONDS", "10")
    )
    app.config["ONLINE_PAYMENT_MAX_RETRY_COUNT"] = _parse_optional_non_negative_int(
        os.getenv("ONLINE_PAYMENT_MAX_RETRY_COUNT")
    )
    raw_retry_deadline = os.getenv("ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES")
    if raw_retry_deadline is None or not str(raw_retry_deadline).strip():
        app.config["ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"] = 30
    else:
        app.config["ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES"] = _parse_optional_non_negative_int(
            raw_retry_deadline
        )
    app.config["EXPENSE_RECEIPT_UPLOAD_DIR"] = os.getenv(
        "EXPENSE_RECEIPT_UPLOAD_DIR",
        str(Path(app.instance_path) / "uploads" / "expense_receipts"),
    )
    app.config["EXPENSE_RECEIPT_MAX_BYTES"] = int(
        os.getenv("EXPENSE_RECEIPT_MAX_BYTES", str(5 * 1024 * 1024))
    )
    app.config["MEDIA_UPLOAD_DIR"] = os.getenv(
        "MEDIA_UPLOAD_DIR",
        str(Path(app.instance_path) / "uploads" / "hotel_media"),
    )
    app.config["MEDIA_MAX_BYTES"] = int(
        os.getenv("MEDIA_MAX_BYTES", str(5 * 1024 * 1024))
    )
    app.config["CLOUDINARY_CLOUD_NAME"] = os.getenv("CLOUDINARY_CLOUD_NAME", "").strip()
    app.config["CLOUDINARY_API_KEY"] = os.getenv("CLOUDINARY_API_KEY", "").strip()
    app.config["CLOUDINARY_API_SECRET"] = os.getenv("CLOUDINARY_API_SECRET", "").strip()
    app.config["SMTP_HOST"] = os.getenv("SMTP_HOST", "")
    app.config["SMTP_PORT"] = int(os.getenv("SMTP_PORT", "587"))
    app.config["SMTP_FROM_EMAIL"] = os.getenv("SMTP_FROM_EMAIL", "")
    app.config["SMTP_USERNAME"] = os.getenv("SMTP_USERNAME", "")
    app.config["SMTP_PASSWORD"] = os.getenv("SMTP_PASSWORD", "")
    app.config["SMTP_USE_SSL"] = (
        os.getenv("SMTP_USE_SSL", "false").strip().lower() in ("1", "true", "yes")
    )
    app.config["SMTP_USE_TLS"] = (
        os.getenv("SMTP_USE_TLS", "true").strip().lower() not in ("0", "false", "no")
    )

    app_env = (
        os.getenv("APP_ENV") or os.getenv("FLASK_ENV") or "development"
    ).strip().lower() or "development"
    is_production = app_env == "production"
    explicit_debug = (
        _parse_bool_env(os.getenv("FLASK_DEBUG"), default=False)
        or _parse_bool_env(os.getenv("APP_DEBUG"), default=False)
    )
    app.config["APP_ENV"] = app_env
    app.config["DEBUG"] = False if is_production else explicit_debug

    app.config["AUTH_PUBLIC_REGISTRATION_ENABLED"] = _parse_bool_env(
        os.getenv("AUTH_PUBLIC_REGISTRATION_ENABLED"), default=True
    )
    app.config["AUTH_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("AUTH_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["AUTH_LOGIN_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("AUTH_LOGIN_WINDOW_SECONDS"), default=300
    )
    app.config["AUTH_LOGIN_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("AUTH_LOGIN_IP_MAX_REQUESTS"), default=20
    )
    app.config["AUTH_LOGIN_ACCOUNT_MAX_ATTEMPTS"] = _parse_positive_int_env(
        os.getenv("AUTH_LOGIN_ACCOUNT_MAX_ATTEMPTS"), default=5
    )
    app.config["AUTH_REGISTER_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("AUTH_REGISTER_WINDOW_SECONDS"), default=300
    )
    app.config["AUTH_REGISTER_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("AUTH_REGISTER_IP_MAX_REQUESTS"), default=10
    )
    app.config["AUTH_REGISTER_CONTACT_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("AUTH_REGISTER_CONTACT_MAX_REQUESTS"), default=5
    )
    app.config["AUTH_REFRESH_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("AUTH_REFRESH_WINDOW_SECONDS"), default=300
    )
    app.config["AUTH_REFRESH_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("AUTH_REFRESH_IP_MAX_REQUESTS"), default=30
    )
    app.config["AUTH_REFRESH_USER_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("AUTH_REFRESH_USER_MAX_REQUESTS"), default=20
    )
    app.config["OWNER_SETTINGS_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("OWNER_SETTINGS_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["OWNER_SETTINGS_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("OWNER_SETTINGS_WINDOW_SECONDS"), default=300
    )
    app.config["OWNER_SETTINGS_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("OWNER_SETTINGS_IP_MAX_REQUESTS"), default=30
    )
    app.config["OWNER_SETTINGS_USER_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("OWNER_SETTINGS_USER_MAX_REQUESTS"), default=20
    )
    app.config["OWNER_SETTINGS_CREDENTIAL_MAX_ATTEMPTS"] = _parse_positive_int_env(
        os.getenv("OWNER_SETTINGS_CREDENTIAL_MAX_ATTEMPTS"), default=5
    )
    app.config["OWNER_SETTINGS_EMAIL_SEND_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("OWNER_SETTINGS_EMAIL_SEND_MAX_REQUESTS"), default=5
    )
    app.config["RATE_LIMIT_MAX_BUCKETS"] = (
        int(os.getenv("RATE_LIMIT_MAX_BUCKETS"))
        if os.getenv("RATE_LIMIT_MAX_BUCKETS", "").strip()
        else 20000
    )
    app.config["RATE_LIMIT_SWEEP_INTERVAL_OPS"] = (
        int(os.getenv("RATE_LIMIT_SWEEP_INTERVAL_OPS"))
        if os.getenv("RATE_LIMIT_SWEEP_INTERVAL_OPS", "").strip()
        else 128
    )
    app.config["RATE_LIMIT_MAX_EVENTS_PER_BUCKET"] = (
        int(os.getenv("RATE_LIMIT_MAX_EVENTS_PER_BUCKET"))
        if os.getenv("RATE_LIMIT_MAX_EVENTS_PER_BUCKET", "").strip()
        else 1000
    )
    app.config["TRUSTED_PROXY_COUNT"] = os.getenv("TRUSTED_PROXY_COUNT", "0")
    app.config["TRUSTED_PROXY_X_FOR"] = os.getenv("TRUSTED_PROXY_X_FOR")
    app.config["TRUSTED_PROXY_X_PROTO"] = os.getenv("TRUSTED_PROXY_X_PROTO")
    app.config["TRUSTED_PROXY_X_HOST"] = os.getenv("TRUSTED_PROXY_X_HOST", "0")
    app.config["TRUSTED_PROXY_X_PORT"] = os.getenv("TRUSTED_PROXY_X_PORT", "0")
    app.config["TRUSTED_PROXY_X_PREFIX"] = os.getenv("TRUSTED_PROXY_X_PREFIX", "0")
    app.config["PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_SECONDS"), default=60
    )
    app.config["PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_DISCOVERY_RATE_LIMIT_IP_MAX_REQUESTS"), default=120
    )
    app.config["PUBLIC_AVAILABILITY_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_AVAILABILITY_RATE_LIMIT_IP_MAX_REQUESTS"), default=60
    )
    app.config["PUBLIC_GUEST_READ_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("PUBLIC_GUEST_READ_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["PUBLIC_GUEST_READ_RATE_LIMIT_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_READ_RATE_LIMIT_WINDOW_SECONDS"), default=60
    )
    app.config["PUBLIC_GUEST_READ_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_READ_RATE_LIMIT_IP_MAX_REQUESTS"), default=60
    )
    app.config["PUBLIC_GUEST_READ_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_READ_RATE_LIMIT_BOOKING_MAX_REQUESTS"), default=40
    )
    app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("PUBLIC_GUEST_CANCEL_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_CANCEL_RATE_LIMIT_WINDOW_SECONDS"), default=300
    )
    app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_CANCEL_RATE_LIMIT_IP_MAX_REQUESTS"), default=20
    )
    app.config["PUBLIC_GUEST_CANCEL_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_CANCEL_RATE_LIMIT_BOOKING_MAX_REQUESTS"), default=10
    )
    app.config["PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_WINDOW_SECONDS"), default=300
    )
    app.config["PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_IP_MAX_REQUESTS"), default=20
    )
    app.config["PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_BOOKING_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("PUBLIC_GUEST_FEEDBACK_RATE_LIMIT_BOOKING_MAX_REQUESTS"), default=5
    )
    app.config["OPERATIONS_RATE_LIMIT_ENABLED"] = _parse_bool_env(
        os.getenv("OPERATIONS_RATE_LIMIT_ENABLED"), default=True
    )
    app.config["OPERATIONS_RATE_LIMIT_WINDOW_SECONDS"] = _parse_positive_int_env(
        os.getenv("OPERATIONS_RATE_LIMIT_WINDOW_SECONDS"), default=60
    )
    app.config["OPERATIONS_RATE_LIMIT_IP_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("OPERATIONS_RATE_LIMIT_IP_MAX_REQUESTS"), default=120
    )
    app.config["OPERATIONS_RATE_LIMIT_USER_MAX_REQUESTS"] = _parse_positive_int_env(
        os.getenv("OPERATIONS_RATE_LIMIT_USER_MAX_REQUESTS"), default=120
    )
    app.config["MAX_CONTENT_LENGTH"] = _parse_positive_int_env(
        os.getenv("MAX_CONTENT_LENGTH"),
        default=10 * 1024 * 1024,
    )
    app.config["CORS_ALLOWED_ORIGINS"] = os.getenv("CORS_ALLOWED_ORIGINS", "")
    app.config["HSTS_MAX_AGE_SECONDS"] = _parse_positive_int_env(
        os.getenv("HSTS_MAX_AGE_SECONDS"),
        default=31536000,
    )

    if test_config:
        app.config.update(test_config)
        app.config["SQLALCHEMY_DATABASE_URI"] = database_url
        app.config["SQLALCHEMY_ENGINE_OPTIONS"] = database_engine_options

    _configure_trusted_proxies(app)

    effective_is_prod = str(app.config.get("APP_ENV", "")).strip().lower() == "production"
    if effective_is_prod:
        app.config["DEBUG"] = False
        _validate_production_secret_key(app.config.get("SECRET_KEY"))
    app.debug = bool(app.config.get("DEBUG", False))
    if not app.config.get("JWT_SECRET_KEY") and app.config.get("SECRET_KEY"):
        app.config["JWT_SECRET_KEY"] = app.config["SECRET_KEY"]

    cors_origins = _parse_cors_allowed_origins(
        app.config.get("CORS_ALLOWED_ORIGINS"),
        is_production=effective_is_prod,
    )
    app.config["CORS_ALLOWED_ORIGINS"] = cors_origins

    db.init_app(app)
    from app import models  # noqa: F401
    migrate.init_app(app, db)
    jwt.init_app(app)
    CORS(
        app,
        origins=cors_origins,
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Guest-Token"],
    )

    from app.auth import register_jwt_callbacks
    from app.cli import register_cli_commands
    from app.routes import (
        auth_bp,
        bookings_bp,
        branches_bp,
        customers_bp,
        expenses_bp,
        feedback_bp,
        finance_bp,
        media_bp,
        notifications_bp,
        owner_settings_bp,
        payments_bp,
        pricing_bp,
        public_bp,
        reports_bp,
        room_categories_bp,
        rooms_bp,
        team_bp,
        webhooks_bp,
    )

    register_jwt_callbacks(jwt)
    app.register_blueprint(auth_bp)
    app.register_blueprint(bookings_bp)
    app.register_blueprint(branches_bp)
    app.register_blueprint(customers_bp)
    app.register_blueprint(expenses_bp)
    app.register_blueprint(feedback_bp)
    app.register_blueprint(finance_bp)
    app.register_blueprint(media_bp)
    app.register_blueprint(notifications_bp)
    app.register_blueprint(owner_settings_bp)
    app.register_blueprint(payments_bp)
    app.register_blueprint(pricing_bp)
    app.register_blueprint(public_bp)
    app.register_blueprint(reports_bp)
    app.register_blueprint(room_categories_bp)
    app.register_blueprint(rooms_bp)
    app.register_blueprint(team_bp)
    app.register_blueprint(webhooks_bp)
    register_cli_commands(app)

    @app.route("/", methods=["GET"])
    def home():
        return jsonify({
            "message": "Welcome to HotelHGrand API!",
            "status": "running",
            "project": "HotelHGrand"
        })

    @app.route("/api/health", methods=["GET"])
    def health():
        return jsonify({
            "status": "healthy",
            "service": "HotelHGrand Backend"
        }), 200

    @app.route("/api/db-health", methods=["GET"])
    def database_health():
        try:
            db.session.execute(text("SELECT 1")).scalar_one()

            return jsonify({
                "status": "connected"
            }), 200

        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Database connection failed")
            return jsonify({
                "status": "error",
                "message": "Database connection failed"
            }), 503

    @app.after_request
    def apply_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=()",
        )
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        )
        if (
            str(app.config.get("APP_ENV", "")).strip().lower() == "production"
            and request.is_secure
        ):
            hsts_max_age = _parse_positive_int_env(
                str(app.config.get("HSTS_MAX_AGE_SECONDS", "")),
                default=31536000,
            )
            response.headers.setdefault(
                "Strict-Transport-Security",
                f"max-age={hsts_max_age}; includeSubDomains",
            )
        return response

    @app.errorhandler(HTTPException)
    def handle_http_exception(exc: HTTPException):
        status_code = exc.code or 500
        if status_code >= 500:
            error_code = "internal_server_error"
            message = "An unexpected internal server error occurred."
        else:
            error_code, message = _HTTP_ERROR_MAP.get(
                status_code,
                ("http_error", "Request could not be completed."),
            )
        return jsonify({"error": error_code, "message": message}), status_code

    @app.errorhandler(Exception)
    def handle_unexpected_exception(_exc: Exception):
        app.logger.exception("Unhandled exception during request")
        try:
            db.session.rollback()
        except Exception:
            pass
        return (
            jsonify(
                {
                    "error": "internal_server_error",
                    "message": "An unexpected internal server error occurred.",
                }
            ),
            500,
        )

    return app

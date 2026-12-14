import ipaddress
import math
import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

from flask import current_app, request
from sqlalchemy import func

from app.auth.decorators import _error_response
from app.auth.validators import (
    build_legacy_exact_phone_candidates,
    extract_phone_search_e164_candidates,
)
from app.extensions import db
from app.models import Branch
from app.services.rate_limiter import InMemorySlidingWindowLimiter, RateLimiterError

INT32_MIN = -2_147_483_648
INT32_MAX = 2_147_483_647
MAX_CURRENCY_AMOUNT = Decimal("99999999.99")
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATETIME_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}")


def json_error(error_code: str, message: str, status_code: int):
    """Build a consistent JSON error response."""
    return _error_response(error_code, message, status_code)


def get_json_body() -> tuple[dict | None, tuple | None]:
    """Parse and validate that the request body is a JSON object."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return None, json_error(
            "invalid_request",
            "Request body must be a valid JSON object.",
            400,
        )
    return payload, None


def parse_int(
    value,
    field_name: str,
    *,
    required: bool = True,
    minimum: int | None = INT32_MIN,
    maximum: int | None = INT32_MAX,
) -> tuple[int | None, tuple | None]:
    """Parse an integer within signed 32-bit bounds, rejecting booleans and non-integers."""
    if value is None or value == "":
        if required:
            return None, json_error("validation_error", f"{field_name} is required.", 400)
        return None, None

    if isinstance(value, bool):
        return None, json_error("validation_error", f"{field_name} must be an integer.", 400)

    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None, json_error("validation_error", f"{field_name} must be an integer.", 400)

    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return None, json_error("validation_error", f"{field_name} must be an integer.", 400)

    if minimum is not None and parsed < minimum:
        return None, json_error(
            "validation_error",
            f"{field_name} must be at least {minimum}.",
            400,
        )
    if maximum is not None and parsed > maximum:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {maximum}.",
            400,
        )
    return parsed, None


def parse_non_negative_decimal(value, field_name: str) -> tuple[Decimal | None, tuple | None]:
    """Parse a Numeric(10, 2) non-negative currency value without silent rounding."""
    if value is None or value == "" or isinstance(value, bool):
        return None, json_error(
            "validation_error",
            f"{field_name} is required and must be a non-negative number.",
            400,
        )

    if isinstance(value, float) and not math.isfinite(value):
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid number.",
            400,
        )

    try:
        dec = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid number.",
            400,
        )

    if not dec.is_finite() or dec < Decimal("0"):
        return None, json_error(
            "validation_error",
            f"{field_name} must be greater than or equal to 0.",
            400,
        )

    exponent = dec.as_tuple().exponent
    if isinstance(exponent, int) and exponent < -2:
        return None, json_error(
            "validation_error",
            f"{field_name} must have at most 2 decimal places.",
            400,
        )

    if dec > MAX_CURRENCY_AMOUNT:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {MAX_CURRENCY_AMOUNT}.",
            400,
        )

    return dec.quantize(Decimal("0.01")), None


def parse_positive_decimal(value, field_name: str) -> tuple[Decimal | None, tuple | None]:
    """Parse a strictly positive Numeric(10, 2) currency value without silent rounding."""
    dec, err = parse_non_negative_decimal(value, field_name)
    if err is not None:
        return None, err
    if dec <= Decimal("0.00"):
        return None, json_error(
            "validation_error",
            f"{field_name} must be greater than 0.",
            400,
        )
    return dec, None


def parse_optional_non_negative_decimal(
    value, field_name: str
) -> tuple[Decimal | None, tuple | None]:
    """Parse a nullable Numeric(10, 2) currency value, returning None when unset."""
    if value is None or value == "":
        return None, None
    return parse_non_negative_decimal(value, field_name)


def to_optional_money_float(value) -> float | None:
    """Convert an optional Numeric(10, 2) scalar to float, preserving None."""
    if value is None:
        return None
    return float(Decimal(str(value)).quantize(Decimal("0.01")))


def parse_optional_bool_query(raw_value, field_name: str) -> tuple[bool | None, tuple | None]:
    """Parse an optional boolean query parameter, returning None when omitted or empty."""
    if raw_value is None or raw_value == "":
        return None, None
    return parse_bool(raw_value, field_name, allow_null=False)


def parse_bool(
    value,
    field_name: str,
    *,
    allow_null: bool = False,
) -> tuple[bool | None, tuple | None]:
    """Parse a boolean from JSON bool or query string ('true'/'false')."""
    if value is None:
        if allow_null:
            return None, None
        return None, json_error("validation_error", f"{field_name} must be a boolean.", 400)
    if isinstance(value, bool):
        return value, None
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "1"):
            return True, None
        if lowered in ("false", "0"):
            return False, None
    return None, json_error("validation_error", f"{field_name} must be a boolean.", 400)


def resolve_authorized_branch(
    raw_branch_id,
    user,
    *,
    required_for_owner: bool = True,
    allow_inactive_for_owner: bool = False,
):
    """Resolve and authorize a target branch for owner or branch_manager."""
    if user.role == "branch_manager":
        if raw_branch_id is not None and raw_branch_id != "":
            parsed_id, err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
            if err is not None:
                return None, err
            if parsed_id != user.branch_id:
                return None, json_error(
                    "forbidden",
                    "You do not have access to this branch.",
                    403,
                )
        target_branch_id = user.branch_id
    elif user.role == "owner":
        if (raw_branch_id is None or raw_branch_id == "") and not required_for_owner:
            return None, None
        target_branch_id, err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
        if err is not None:
            return None, err
    else:
        return None, json_error(
            "forbidden",
            "You do not have permission to perform this action.",
            403,
        )

    branch = db.session.get(Branch, target_branch_id)
    if branch is None:
        return None, json_error("branch_not_found", "Target branch was not found.", 404)
    if not branch.is_active and not (allow_inactive_for_owner and user.role == "owner"):
        return None, json_error("branch_inactive", "Target branch is inactive.", 400)
    return branch, None


def escape_like_pattern(value: str) -> str:
    """Escape SQL LIKE wildcard characters ('\\', '%', '_') for literal substring search."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def parse_pagination_params(
    *,
    default_limit: int = 20,
    max_limit: int = 100,
) -> tuple[int | None, int | None, tuple | None]:
    """Parse and validate optional 'page' and 'limit' query parameters."""
    page, page_err = parse_int(
        request.args.get("page"),
        "page",
        required=False,
        minimum=1,
    )
    if page_err is not None:
        return None, None, page_err
    page = page if page is not None else 1

    limit, limit_err = parse_int(
        request.args.get("limit"),
        "limit",
        required=False,
        minimum=1,
        maximum=max_limit,
    )
    if limit_err is not None:
        return None, None, limit_err
    limit = limit if limit is not None else default_limit
    return page, limit, None


def paginate_select(stmt, page: int, limit: int) -> tuple[list, dict]:
    """Execute a paginated SQLAlchemy select statement and return (items, pagination_meta)."""
    count_stmt = db.select(func.count()).select_from(stmt.order_by(None).subquery())
    total = int(db.session.execute(count_stmt).scalar_one() or 0)
    total_pages = math.ceil(total / limit) if total > 0 else 0

    paged_stmt = stmt.offset((page - 1) * limit).limit(limit)
    items = db.session.execute(paged_stmt).scalars().all()
    pagination = {
        "page": page,
        "limit": limit,
        "total": total,
        "total_pages": total_pages,
        "has_next": page < total_pages,
        "has_prev": page > 1 and total > 0,
    }
    return items, pagination


def parse_date_bound(
    raw_value: str | None,
    field_name: str,
    *,
    is_end: bool,
) -> tuple[datetime | None, bool, tuple | None]:
    """Parse YYYY-MM-DD or timezone-aware ISO-8601 datetime into UTC boundary.

    Returns (utc_datetime, is_exclusive_upper, error_response).
    """
    if raw_value is None or raw_value == "":
        return None, False, None

    text_val = raw_value.strip()
    if _DATE_ONLY_RE.fullmatch(text_val):
        try:
            parsed_date = date.fromisoformat(text_val)
        except ValueError:
            return None, False, json_error(
                "validation_error",
                f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
                400,
            )
        base_dt = datetime(
            parsed_date.year,
            parsed_date.month,
            parsed_date.day,
            0,
            0,
            0,
            tzinfo=timezone.utc,
        )
        if is_end:
            return base_dt + timedelta(days=1), True, None
        return base_dt, False, None

    if not _DATETIME_PREFIX_RE.match(text_val):
        return None, False, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
            400,
        )

    try:
        parsed_dt = datetime.fromisoformat(text_val)
    except ValueError:
        return None, False, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date or ISO-8601 datetime.",
            400,
        )

    if parsed_dt.tzinfo is None or parsed_dt.utcoffset() is None:
        return None, False, json_error(
            "validation_error",
            f"{field_name} datetime must include a timezone offset (e.g. 'Z' or '+05:30').",
            400,
        )

    return parsed_dt.astimezone(timezone.utc), False, None


def parse_date_range(
    raw_start: str | None,
    raw_end: str | None,
    start_field: str,
    end_field: str,
) -> tuple[datetime | None, datetime | None, bool, tuple | None]:
    """Parse and validate a date/datetime filter range."""
    start_dt, _, start_err = parse_date_bound(raw_start, start_field, is_end=False)
    if start_err is not None:
        return None, None, False, start_err

    end_dt, end_exclusive, end_err = parse_date_bound(raw_end, end_field, is_end=True)
    if end_err is not None:
        return None, None, False, end_err

    if start_dt is not None and end_dt is not None:
        if (end_exclusive and start_dt >= end_dt) or (not end_exclusive and start_dt > end_dt):
            return None, None, False, json_error(
                "validation_error",
                f"{start_field} must not be after {end_field}.",
                400,
            )

    return start_dt, end_dt, end_exclusive, None


def build_user_phone_search_clauses(user_model, search_term: str, like_pattern: str) -> list:
    """Build safe SQL filter clauses matching user phone across raw and E.164 formats."""
    clauses = [
        user_model.phone.ilike(like_pattern, escape="\\"),
        user_model.phone_e164.ilike(like_pattern, escape="\\"),
    ]
    e164_candidates = extract_phone_search_e164_candidates(search_term)
    if e164_candidates:
        clauses.append(user_model.phone_e164.in_(e164_candidates))
        legacy_variants: list[str] = []
        for candidate in e164_candidates:
            for item in build_legacy_exact_phone_candidates(candidate):
                if item not in legacy_variants:
                    legacy_variants.append(item)
        if legacy_variants:
            clauses.append(user_model.phone.in_(legacy_variants))
    return clauses


def get_client_ip() -> str:
    """Return the resolved client IP (after any configured ProxyFix) without trusting unconfigured headers."""
    raw_addr = (request.remote_addr or "").strip()
    if not raw_addr:
        return "unknown"
    try:
        return str(ipaddress.ip_address(raw_addr))
    except ValueError:
        return raw_addr


def parse_rate_limit_int(config_key: str, default: int) -> int:
    """Read a positive integer rate-limit configuration value, failing closed on invalid settings."""
    if config_key not in current_app.config:
        return default
    raw_val = current_app.config.get(config_key)
    if isinstance(raw_val, bool) or raw_val is None:
        raise RateLimiterError(f"Invalid rate-limit config {config_key!r}.")
    if isinstance(raw_val, str):
        cleaned = raw_val.strip()
        if not cleaned:
            raise RateLimiterError(f"Empty rate-limit config {config_key!r}.")
        try:
            parsed = int(cleaned)
        except ValueError as exc:
            raise RateLimiterError(f"Non-integer rate-limit config {config_key!r}.") from exc
    elif isinstance(raw_val, int):
        parsed = raw_val
    else:
        raise RateLimiterError(f"Invalid type for rate-limit config {config_key!r}.")
    if parsed < 1:
        raise RateLimiterError(f"Rate-limit config {config_key!r} must be >= 1.")
    return parsed


def get_app_rate_limiter(extension_key: str) -> InMemorySlidingWindowLimiter:
    """Fetch or create a bounded per-Flask-app InMemorySlidingWindowLimiter under extensions."""
    max_buckets = parse_rate_limit_int("RATE_LIMIT_MAX_BUCKETS", 20000)
    sweep_interval_ops = parse_rate_limit_int("RATE_LIMIT_SWEEP_INTERVAL_OPS", 128)
    max_events_per_bucket = parse_rate_limit_int("RATE_LIMIT_MAX_EVENTS_PER_BUCKET", 1000)

    limiter = current_app.extensions.get(extension_key)
    if limiter is None:
        limiter = InMemorySlidingWindowLimiter(
            max_buckets=max_buckets,
            sweep_interval_ops=sweep_interval_ops,
            max_events_per_bucket=max_events_per_bucket,
        )
        current_app.extensions[extension_key] = limiter
    return limiter


def build_rate_limit_error(retry_after: int, message: str):
    """Build a consistent 429 JSON error response with a Retry-After header."""
    resp, _ = json_error("rate_limit_exceeded", message, 429)
    resp.headers["Retry-After"] = str(max(1, int(retry_after)))
    return resp, 429


def build_rate_limiter_unavailable_error(retry_after: int = 60):
    """Build a fail-closed 503 JSON error response when rate-limiter evaluation fails."""
    resp, _ = json_error(
        "rate_limiter_unavailable",
        "Request rate verification is temporarily unavailable. Please try again shortly.",
        503,
    )
    resp.headers["Retry-After"] = str(max(1, int(retry_after)))
    return resp, 503


def enforce_rate_limit_buckets(
    extension_key: str,
    buckets: list[tuple[str, int, int]],
    *,
    message: str,
):
    """Atomically check and record rate-limit buckets; fail closed on limit or evaluation error."""
    if not buckets:
        return None
    try:
        limiter = get_app_rate_limiter(extension_key)
        allowed, retry_after = limiter.check_and_record(buckets)
    except Exception:
        current_app.logger.exception(
            "Rate limiter enforcement failed for extension=%s; failing closed.",
            extension_key,
        )
        return build_rate_limiter_unavailable_error()
    if not allowed:
        return build_rate_limit_error(retry_after, message)
    return None


def check_rate_limit_buckets(
    extension_key: str,
    buckets: list[tuple[str, int, int]],
    *,
    message: str,
):
    """Peek at rate-limit buckets without incrementing; fail closed on limit or evaluation error."""
    if not buckets:
        return None
    try:
        limiter = get_app_rate_limiter(extension_key)
        allowed, retry_after = limiter.is_allowed(buckets)
    except Exception:
        current_app.logger.exception(
            "Rate limiter check failed for extension=%s; failing closed.",
            extension_key,
        )
        return build_rate_limiter_unavailable_error()
    if not allowed:
        return build_rate_limit_error(retry_after, message)
    return None


def record_rate_limit_buckets(
    extension_key: str,
    buckets: list[tuple[str, int, int]],
) -> None:
    """Record a hit across the given buckets (e.g. failed authentication attempt)."""
    if not buckets:
        return
    get_app_rate_limiter(extension_key).record(buckets)


def clear_rate_limit_buckets(extension_key: str, bucket_keys: list[str]) -> None:
    """Clear specific buckets from the named app rate limiter."""
    if not bucket_keys:
        return
    get_app_rate_limiter(extension_key).clear(bucket_keys)


def enforce_operations_read_rate_limit(scope: str, *, user_id: int | None = None):
    """Throttle high-cost operational/reconciliation read endpoints without impacting normal branch use."""
    if not current_app.config.get("OPERATIONS_RATE_LIMIT_ENABLED", True):
        return None
    try:
        window_seconds = parse_rate_limit_int("OPERATIONS_RATE_LIMIT_WINDOW_SECONDS", 60)
        ip_limit = parse_rate_limit_int("OPERATIONS_RATE_LIMIT_IP_MAX_REQUESTS", 120)
        user_limit = parse_rate_limit_int("OPERATIONS_RATE_LIMIT_USER_MAX_REQUESTS", 120)
    except Exception:
        current_app.logger.exception(
            "Invalid operations rate-limit configuration for scope=%s; failing closed.",
            scope,
        )
        return build_rate_limiter_unavailable_error()

    buckets: list[tuple[str, int, int]] = [
        (f"ops_{scope}_ip:{get_client_ip()}", ip_limit, window_seconds),
    ]
    if user_id is not None:
        buckets.append((f"ops_{scope}_user:{user_id}", user_limit, window_seconds))

    return enforce_rate_limit_buckets(
        "operations_rate_limiter",
        buckets,
        message="Too many operational requests. Please wait a moment and try again.",
    )

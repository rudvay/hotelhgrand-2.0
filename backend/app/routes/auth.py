import secrets
import string
from datetime import datetime, timezone

from flask import Blueprint, current_app, jsonify, request
from flask_jwt_extended import (
    create_access_token,
    create_refresh_token,
    decode_token,
    get_jwt,
    get_jwt_identity,
    jwt_required,
    verify_jwt_in_request,
)
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.auth.decorators import authenticated_required, get_current_user, owner_required
from app.auth.validators import (
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import Branch, TokenBlocklist, User
from app.models.base import utcnow
from app.routes.helpers import (
    build_user_phone_search_clauses,
    check_rate_limit_buckets,
    clear_rate_limit_buckets,
    enforce_rate_limit_buckets,
    escape_like_pattern,
    get_client_ip,
    parse_bool,
    parse_int,
    parse_optional_bool_query,
    record_rate_limit_buckets,
)
from app.services.booking_service import find_users_matching_canonical_phone

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")
STAFF_PORTAL_ROLES = ("owner", "branch_manager")
_AUTH_RATE_LIMIT_EXTENSION = "auth_rate_limiter"
_AUTH_RATE_LIMIT_MESSAGE = "Too many authentication attempts. Please wait a moment and try again."


def _auth_rate_limits_enabled() -> bool:
    return bool(current_app.config.get("AUTH_RATE_LIMIT_ENABLED", True))


def _json_error(error_code: str, message: str, status_code: int):
    return jsonify({"error": error_code, "message": message}), status_code


def _get_json_body() -> tuple[dict | None, tuple | None]:
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return None, _json_error(
            "invalid_request",
            "Request body must be a valid JSON object.",
            400,
        )
    return payload, None


def _build_token_claims(user: User) -> dict:
    return {
        "role": user.role,
        "branch_id": user.branch_id,
        "tv": getattr(user, "token_version", 1) or 1,
    }


def _blocklist_token(jti: str, token_type: str, user_id: int, expires_at: datetime) -> bool:
    """Persist a token JTI to token_blocklist; returns False if already blocklisted."""
    existing = db.session.execute(
        db.select(TokenBlocklist.id).where(TokenBlocklist.jti == jti)
    ).scalar_one_or_none()
    if existing is not None:
        return False

    entry = TokenBlocklist(
        jti=jti,
        token_type=token_type,
        user_id=user_id,
        expires_at=expires_at,
    )
    db.session.add(entry)
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return False
    return True


@auth_bp.route("/register", methods=["POST"])
def register_customer():
    """Public customer registration endpoint. Always assigns role='customer'."""
    if not current_app.config.get("AUTH_PUBLIC_REGISTRATION_ENABLED", True):
        return _json_error(
            "registration_disabled",
            "Public customer registration is disabled.",
            403,
        )

    if _auth_rate_limits_enabled():
        reg_window = int(current_app.config.get("AUTH_REGISTER_WINDOW_SECONDS", 300))
        reg_ip_max = int(current_app.config.get("AUTH_REGISTER_IP_MAX_REQUESTS", 10))
        ip_err = enforce_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            [(f"auth_reg_ip:{get_client_ip()}", reg_ip_max, reg_window)],
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if ip_err is not None:
            return ip_err

    payload, err = _get_json_body()
    if err is not None:
        return err

    if "role" in payload and payload.get("role") != "customer":
        return _json_error(
            "forbidden_role",
            "Public registration only supports customer accounts.",
            403,
        )
    if payload.get("branch_id") is not None:
        return _json_error(
            "forbidden_branch",
            "Customer accounts cannot be assigned to a branch.",
            403,
        )

    full_name, name_err = validate_full_name(payload.get("full_name"))
    if name_err:
        return _json_error("validation_error", name_err, 400)

    email, email_err = validate_email(payload.get("email"))
    if email_err:
        return _json_error("validation_error", email_err, 400)

    phone, phone_err = validate_phone(
        payload.get("phone"),
        phone_country=payload.get("phone_country"),
        required=True,
    )
    if phone_err:
        return _json_error("validation_error", phone_err, 400)

    password = payload.get("password")
    password_err = validate_password(password)
    if password_err:
        return _json_error("validation_error", password_err, 400)

    if _auth_rate_limits_enabled():
        reg_window = int(current_app.config.get("AUTH_REGISTER_WINDOW_SECONDS", 300))
        reg_contact_max = int(current_app.config.get("AUTH_REGISTER_CONTACT_MAX_REQUESTS", 5))
        contact_err = enforce_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            [
                (f"auth_reg_email:{email}", reg_contact_max, reg_window),
                (f"auth_reg_phone:{phone}", reg_contact_max, reg_window),
            ],
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if contact_err is not None:
            return contact_err

    existing_email = db.session.execute(
        db.select(User.id).where(User.email == email)
    ).scalar_one_or_none()
    if existing_email is not None:
        return _json_error(
            "duplicate_email",
            "An account with this email already exists.",
            409,
        )

    if find_users_matching_canonical_phone(phone):
        return _json_error(
            "duplicate_phone",
            "An account with this phone number already exists.",
            409,
        )

    user = User(
        full_name=full_name,
        email=email,
        phone=phone,
        phone_e164=phone,
        role="customer",
        branch_id=None,
        is_active=True,
    )
    user.set_password(password)

    try:
        db.session.add(user)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return _json_error(
            "conflict",
            "An account with the provided email or phone already exists.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Customer registered successfully.",
                "user": user.to_dict(),
            }
        ),
        201,
    )


@auth_bp.route("/login", methods=["POST"])
def login():
    """Authenticate an active user and return JWT access and refresh tokens."""
    rate_limits_enabled = _auth_rate_limits_enabled()
    login_window = int(current_app.config.get("AUTH_LOGIN_WINDOW_SECONDS", 300))
    login_ip_max = int(current_app.config.get("AUTH_LOGIN_IP_MAX_REQUESTS", 20))
    login_account_max = int(current_app.config.get("AUTH_LOGIN_ACCOUNT_MAX_ATTEMPTS", 5))

    if rate_limits_enabled:
        ip_err = enforce_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            [(f"auth_login_ip:{get_client_ip()}", login_ip_max, login_window)],
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if ip_err is not None:
            return ip_err

    payload, err = _get_json_body()
    if err is not None:
        return err

    expected_role = None
    if "expected_role" in payload and payload.get("expected_role") is not None:
        raw_expected_role = payload.get("expected_role")
        if not isinstance(raw_expected_role, str):
            return _json_error(
                "validation_error",
                "expected_role must be 'owner' or 'branch_manager'.",
                400,
            )
        expected_role = raw_expected_role.strip()
        if expected_role not in STAFF_PORTAL_ROLES:
            return _json_error(
                "validation_error",
                "expected_role must be 'owner' or 'branch_manager'.",
                400,
            )

    email, email_err = validate_email(payload.get("email"))
    if email_err:
        return _json_error("validation_error", email_err, 400)

    password = payload.get("password")
    if not isinstance(password, str) or not password:
        return _json_error("validation_error", "Password is required.", 400)

    acct_bucket_key = f"auth_login_acct:{email}"
    acct_buckets = [(acct_bucket_key, login_account_max, login_window)]
    if rate_limits_enabled:
        acct_err = check_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            acct_buckets,
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if acct_err is not None:
            return acct_err

    user = db.session.execute(
        db.select(User).where(User.email == email)
    ).scalar_one_or_none()

    if user is None or not user.password_hash or not user.check_password(password):
        if rate_limits_enabled:
            record_rate_limit_buckets(_AUTH_RATE_LIMIT_EXTENSION, acct_buckets)
        return _json_error(
            "invalid_credentials",
            "Invalid email or password.",
            401,
        )

    if not user.is_active:
        if rate_limits_enabled:
            record_rate_limit_buckets(_AUTH_RATE_LIMIT_EXTENSION, acct_buckets)
        return _json_error(
            "account_inactive",
            "User account is inactive.",
            403,
        )

    if expected_role is not None and user.role != expected_role:
        if rate_limits_enabled:
            record_rate_limit_buckets(_AUTH_RATE_LIMIT_EXTENSION, acct_buckets)
        return _json_error(
            "forbidden_role",
            "You do not have permission to sign in through this portal.",
            403,
        )

    if user.role == "branch_manager" and user.branch_id is None:
        if rate_limits_enabled:
            record_rate_limit_buckets(_AUTH_RATE_LIMIT_EXTENSION, acct_buckets)
        return _json_error(
            "forbidden",
            "Branch manager account is not assigned to a branch.",
            403,
        )

    if rate_limits_enabled:
        clear_rate_limit_buckets(_AUTH_RATE_LIMIT_EXTENSION, [acct_bucket_key])

    user.last_login_at = utcnow()
    db.session.commit()

    claims = _build_token_claims(user)
    identity = str(user.id)
    access_token = create_access_token(identity=identity, additional_claims=claims)
    refresh_token = create_refresh_token(identity=identity, additional_claims=claims)

    return (
        jsonify(
            {
                "access_token": access_token,
                "refresh_token": refresh_token,
                "token_type": "Bearer",
                "user": user.to_dict(),
            }
        ),
        200,
    )


@auth_bp.route("/refresh", methods=["POST"])
def refresh():
    """Rotate a valid refresh token and issue new access and refresh tokens."""
    rate_limits_enabled = _auth_rate_limits_enabled()
    refresh_window = int(current_app.config.get("AUTH_REFRESH_WINDOW_SECONDS", 300))
    refresh_ip_max = int(current_app.config.get("AUTH_REFRESH_IP_MAX_REQUESTS", 30))
    refresh_user_max = int(current_app.config.get("AUTH_REFRESH_USER_MAX_REQUESTS", 20))

    if rate_limits_enabled:
        ip_err = enforce_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            [(f"auth_refresh_ip:{get_client_ip()}", refresh_ip_max, refresh_window)],
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if ip_err is not None:
            return ip_err

    verify_jwt_in_request(refresh=True)

    jwt_data = get_jwt()
    jti = jwt_data.get("jti")
    exp_ts = jwt_data.get("exp")

    try:
        user_id = int(get_jwt_identity())
    except (TypeError, ValueError):
        return _json_error("invalid_token", "Invalid authentication identity.", 401)

    if rate_limits_enabled:
        user_err = enforce_rate_limit_buckets(
            _AUTH_RATE_LIMIT_EXTENSION,
            [(f"auth_refresh_user:{user_id}", refresh_user_max, refresh_window)],
            message=_AUTH_RATE_LIMIT_MESSAGE,
        )
        if user_err is not None:
            return user_err

    user = db.session.get(User, user_id)
    if user is None:
        return _json_error("unauthorized", "Authenticated user account was not found.", 401)

    if not user.is_active:
        return _json_error("account_inactive", "User account is inactive.", 403)

    token_version = getattr(user, "token_version", 1) or 1
    claim_version = jwt_data.get("tv")
    if (token_version > 1 and claim_version != token_version) or (
        claim_version is not None and claim_version != token_version
    ):
        return _json_error(
            "token_revoked",
            "Authentication session has been invalidated. Please sign in again.",
            401,
        )

    if user.role == "branch_manager" and user.branch_id is None:
        return _json_error("forbidden", "Branch manager account is not assigned to a branch.", 403)

    expires_at = datetime.fromtimestamp(exp_ts, tz=timezone.utc)
    rotated = _blocklist_token(jti, "refresh", user.id, expires_at)
    if not rotated:
        return _json_error(
            "token_revoked",
            "Authentication token has been revoked.",
            401,
        )

    claims = _build_token_claims(user)
    identity = str(user.id)
    new_access_token = create_access_token(identity=identity, additional_claims=claims)
    new_refresh_token = create_refresh_token(identity=identity, additional_claims=claims)

    return (
        jsonify(
            {
                "access_token": new_access_token,
                "refresh_token": new_refresh_token,
                "token_type": "Bearer",
                "user": user.to_dict(),
            }
        ),
        200,
    )


@auth_bp.route("/logout", methods=["POST"])
@jwt_required(verify_type=False)
def logout():
    """Revoke the presented JWT token (and optional refresh_token in body)."""
    jwt_data = get_jwt()
    jti = jwt_data.get("jti")
    token_type = jwt_data.get("type", "access")
    exp_ts = jwt_data.get("exp")

    try:
        user_id = int(get_jwt_identity())
    except (TypeError, ValueError):
        return _json_error("invalid_token", "Invalid authentication identity.", 401)

    user = db.session.get(User, user_id)
    if user is None:
        return _json_error("unauthorized", "Authenticated user account was not found.", 401)

    expires_at = datetime.fromtimestamp(exp_ts, tz=timezone.utc)
    _blocklist_token(jti, token_type, user.id, expires_at)

    payload = request.get_json(silent=True)
    if isinstance(payload, dict) and payload.get("refresh_token"):
        raw_refresh = payload.get("refresh_token")
        if isinstance(raw_refresh, str) and raw_refresh.strip():
            try:
                decoded = decode_token(raw_refresh.strip())
                if (
                    decoded.get("type") == "refresh"
                    and decoded.get("sub") == str(user.id)
                    and decoded.get("jti")
                    and decoded.get("exp")
                ):
                    refresh_exp = datetime.fromtimestamp(decoded["exp"], tz=timezone.utc)
                    _blocklist_token(decoded["jti"], "refresh", user.id, refresh_exp)
            except Exception:
                return _json_error(
                    "invalid_token",
                    "Provided refresh token could not be verified.",
                    400,
                )

    return jsonify({"message": "Successfully logged out."}), 200


@auth_bp.route("/me", methods=["GET"])
@authenticated_required
def get_me():
    """Return the authenticated user's profile from the database."""
    user = get_current_user()
    user_data = user.to_dict()
    if user.branch is not None:
        user_data["branch"] = {
            "id": user.branch.id,
            "code": user.branch.code,
            "name": user.branch.name,
            "city": user.branch.city,
        }
    return jsonify({"user": user_data}), 200


def _serialize_branch_manager(user: User) -> dict:
    """Serialize a branch manager with safe branch summary and zero credentials."""
    user_data = user.to_dict()
    if user.branch is not None:
        user_data["branch"] = {
            "id": user.branch.id,
            "code": user.branch.code,
            "name": user.branch.name,
            "city": user.branch.city,
            "is_active": bool(user.branch.is_active),
        }
    else:
        user_data["branch"] = None
    return user_data


def _resolve_active_branch(raw_branch_id) -> tuple[Branch | None, tuple | None]:
    """Validate branch_id and verify it refers to an existing active branch."""
    branch_id, err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
    if err is not None:
        return None, err

    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return None, _json_error(
            "branch_not_found",
            "Target active branch was not found.",
            404,
        )
    if not branch.is_active:
        return None, _json_error(
            "branch_inactive",
            "Target branch is inactive.",
            400,
        )
    return branch, None


def _check_unique_contact(
    *,
    email: str | None = None,
    phone: str | None = None,
    exclude_user_id: int | None = None,
) -> tuple | None:
    """Ensure email and optional phone do not collide with another user account."""
    if email is not None:
        stmt = db.select(User.id).where(User.email == email)
        if exclude_user_id is not None:
            stmt = stmt.where(User.id != exclude_user_id)
        if db.session.execute(stmt).scalar_one_or_none() is not None:
            return _json_error(
                "duplicate_email",
                "An account with this email already exists.",
                409,
            )

    if phone is not None:
        if find_users_matching_canonical_phone(phone, exclude_user_id=exclude_user_id):
            return _json_error(
                "duplicate_phone",
                "An account with this phone number already exists.",
                409,
            )

    return None


def _load_target_branch_manager(manager_id: int) -> tuple[User | None, tuple | None]:
    """Load a branch_manager target safely while protecting owner/self accounts."""
    current_user = get_current_user()
    if current_user is not None and current_user.id == manager_id:
        return None, _json_error(
            "forbidden",
            "You cannot modify or deactivate your own administrative account.",
            403,
        )

    manager = db.session.execute(
        db.select(User)
        .options(selectinload(User.branch))
        .where(User.id == manager_id)
    ).scalar_one_or_none()

    if manager is None:
        return None, _json_error(
            "branch_manager_not_found",
            "Branch manager was not found.",
            404,
        )
    if manager.role == "owner":
        return None, _json_error(
            "forbidden",
            "Owner accounts cannot be managed through branch manager endpoints.",
            403,
        )
    if manager.role != "branch_manager":
        return None, _json_error(
            "branch_manager_not_found",
            "Branch manager was not found.",
            404,
        )
    return manager, None


@auth_bp.route("/change-password", methods=["POST"])
@authenticated_required
def change_own_password():
    """Allow the signed-in user to change their own password and clear first-login flag."""
    user = get_current_user()
    payload, err = _get_json_body()
    if err is not None:
        return err

    current_password = payload.get("current_password")
    if not isinstance(current_password, str) or not current_password:
        return _json_error("validation_error", "current_password is required.", 400)

    if not user.check_password(current_password):
        return _json_error("invalid_credentials", "Current password is incorrect.", 401)

    new_password = payload.get("new_password")
    password_err = validate_password(new_password)
    if password_err:
        return _json_error("validation_error", password_err, 400)

    if new_password == current_password:
        return _json_error(
            "validation_error",
            "New password must differ from the current password.",
            400,
        )

    now = utcnow()
    user.set_password(new_password)
    user.must_change_password = False
    user.password_changed_at = now
    user.token_version = (user.token_version or 1) + 1
    db.session.commit()

    claims = _build_token_claims(user)
    identity = str(user.id)
    access_token = create_access_token(identity=identity, additional_claims=claims)
    refresh_token = create_refresh_token(identity=identity, additional_claims=claims)

    user_data = user.to_dict()
    if user.branch is not None:
        user_data["branch"] = {
            "id": user.branch.id,
            "code": user.branch.code,
            "name": user.branch.name,
            "city": user.branch.city,
        }

    return (
        jsonify(
            {
                "message": "Password updated successfully.",
                "access_token": access_token,
                "refresh_token": refresh_token,
                "token_type": "Bearer",
                "user": user_data,
            }
        ),
        200,
    )


def _generate_secure_temporary_password() -> str:
    """Generate a high-entropy 16-character temporary password satisfying complexity rules."""
    upper = secrets.choice(string.ascii_uppercase)
    lower = secrets.choice(string.ascii_lowercase)
    digit = secrets.choice(string.digits)
    symbol = secrets.choice("!@#$%^&*")
    pool = string.ascii_letters + string.digits + "!@#$%^&*"
    rest = [secrets.choice(pool) for _ in range(12)]
    chars = [upper, lower, digit, symbol, *rest]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


@auth_bp.route("/branch-managers", methods=["GET"])
@owner_required
def list_branch_managers():
    """Owner-only endpoint to list all branch_manager accounts across branches."""
    branch_id, branch_err = parse_int(
        request.args.get("branch_id"),
        "branch_id",
        required=False,
        minimum=1,
    )
    if branch_err is not None:
        return branch_err

    is_active, active_err = parse_optional_bool_query(
        request.args.get("is_active"),
        "is_active",
    )
    if active_err is not None:
        return active_err

    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None:
        if not isinstance(raw_q, str):
            return _json_error("validation_error", "q must be a string.", 400)
        search_term = raw_q.strip()
        if len(search_term) > 120:
            return _json_error(
                "validation_error",
                "q must not exceed 120 characters.",
                400,
            )

    stmt = (
        db.select(User)
        .options(selectinload(User.branch))
        .where(User.role == "branch_manager")
        .order_by(User.full_name.asc(), User.id.asc())
    )

    if branch_id is not None:
        stmt = stmt.where(User.branch_id == branch_id)
    if is_active is not None:
        stmt = stmt.where(User.is_active.is_(is_active))
    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                *build_user_phone_search_clauses(User, search_term, pattern),
            )
        )

    managers = db.session.execute(stmt).scalars().all()
    return (
        jsonify(
            {
                "branch_managers": [_serialize_branch_manager(m) for m in managers],
            }
        ),
        200,
    )


@auth_bp.route("/branch-managers/<int:manager_id>", methods=["GET"])
@owner_required
def get_branch_manager(manager_id: int):
    """Owner-only endpoint to view a single branch_manager account's details."""
    manager, err = _load_target_branch_manager(manager_id)
    if err is not None:
        return err
    return jsonify({"branch_manager": _serialize_branch_manager(manager)}), 200


@auth_bp.route("/branch-managers", methods=["POST"])
@owner_required
def provision_branch_manager():
    """Owner-only endpoint to provision a branch_manager account for a branch."""
    payload, err = _get_json_body()
    if err is not None:
        return err

    if "role" in payload and payload.get("role") != "branch_manager":
        return _json_error(
            "forbidden_role",
            "This endpoint can only provision branch_manager accounts.",
            403,
        )

    full_name, name_err = validate_full_name(payload.get("full_name"))
    if name_err:
        return _json_error("validation_error", name_err, 400)

    email, email_err = validate_email(payload.get("email"))
    if email_err:
        return _json_error("validation_error", email_err, 400)

    phone, phone_err = validate_phone(
        payload.get("phone"),
        phone_country=payload.get("phone_country"),
        required=False,
    )
    if phone_err:
        return _json_error("validation_error", phone_err, 400)

    password = payload.get("password")
    password_err = validate_password(password)
    if password_err:
        return _json_error("validation_error", password_err, 400)

    branch, branch_err = _resolve_active_branch(payload.get("branch_id"))
    if branch_err is not None:
        return branch_err

    dup_err = _check_unique_contact(email=email, phone=phone)
    if dup_err is not None:
        return dup_err

    must_change_pw = False
    if "must_change_password" in payload:
        mc_val, mc_err = parse_bool(
            payload.get("must_change_password"),
            "must_change_password",
            allow_null=False,
        )
        if mc_err is not None:
            return mc_err
        must_change_pw = bool(mc_val)

    manager = User(
        full_name=full_name,
        email=email,
        phone=phone,
        phone_e164=phone,
        role="branch_manager",
        branch_id=branch.id,
        branch=branch,
        is_active=True,
        must_change_password=must_change_pw,
    )
    manager.set_password(password)

    try:
        db.session.add(manager)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return _json_error(
            "conflict",
            "An account with the provided email or phone already exists.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Branch manager provisioned successfully.",
                "user": _serialize_branch_manager(manager),
            }
        ),
        201,
    )


@auth_bp.route("/branch-managers/<int:manager_id>", methods=["PATCH", "PUT"])
@owner_required
def update_branch_manager(manager_id: int):
    """Owner-only endpoint to update a branch_manager's profile or branch assignment."""
    manager, err = _load_target_branch_manager(manager_id)
    if err is not None:
        return err

    payload, body_err = _get_json_body()
    if body_err is not None:
        return body_err

    if "role" in payload and payload.get("role") != "branch_manager":
        return _json_error(
            "forbidden_role",
            "Branch manager role cannot be changed.",
            403,
        )

    updatable_keys = ("full_name", "email", "phone", "branch_id", "is_active")
    if not any(key in payload for key in updatable_keys):
        return _json_error(
            "validation_error",
            "At least one updatable field (full_name, email, phone, branch_id, or is_active) is required.",
            400,
        )

    next_email = None
    next_phone = None
    phone_provided = False
    previous_branch_id = manager.branch_id
    previous_is_active = bool(manager.is_active)
    previous_email = manager.email

    if "full_name" in payload:
        full_name, name_err = validate_full_name(payload.get("full_name"))
        if name_err:
            return _json_error("validation_error", name_err, 400)
        manager.full_name = full_name

    if "email" in payload:
        next_email, email_err = validate_email(payload.get("email"))
        if email_err:
            return _json_error("validation_error", email_err, 400)

    if "phone" in payload:
        phone_provided = True
        next_phone, phone_err = validate_phone(
            payload.get("phone"),
            phone_country=payload.get("phone_country"),
            required=False,
        )
        if phone_err:
            return _json_error("validation_error", phone_err, 400)

    if "branch_id" in payload:
        branch, branch_err = _resolve_active_branch(payload.get("branch_id"))
        if branch_err is not None:
            return branch_err
        manager.branch_id = branch.id
        manager.branch = branch

    if "is_active" in payload:
        is_active_val, active_err = parse_bool(
            payload.get("is_active"),
            "is_active",
            allow_null=False,
        )
        if active_err is not None:
            return active_err
        manager.is_active = is_active_val

    dup_err = _check_unique_contact(
        email=next_email,
        phone=next_phone,
        exclude_user_id=manager.id,
    )
    if dup_err is not None:
        return dup_err

    if next_email is not None:
        manager.email = next_email
    if phone_provided:
        manager.phone = next_phone
        manager.phone_e164 = next_phone

    try:
        manager.validate()
    except ValueError:
        current_app.logger.warning("Validation error updating branch manager %s", manager_id)
        return _json_error("validation_error", "Provided branch manager details are invalid.", 400)

    if (
        manager.branch_id != previous_branch_id
        or bool(manager.is_active) != previous_is_active
        or manager.email != previous_email
    ):
        manager.token_version = (manager.token_version or 1) + 1

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return _json_error(
            "conflict",
            "An account with the provided email or phone already exists.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Branch manager updated successfully.",
                "branch_manager": _serialize_branch_manager(manager),
            }
        ),
        200,
    )


@auth_bp.route("/branch-managers/<int:manager_id>/status", methods=["PATCH"])
@owner_required
def update_branch_manager_status(manager_id: int):
    """Owner-only endpoint to activate or deactivate a branch_manager account."""
    manager, err = _load_target_branch_manager(manager_id)
    if err is not None:
        return err

    payload, body_err = _get_json_body()
    if body_err is not None:
        return body_err

    is_active_val, active_err = parse_bool(
        payload.get("is_active"),
        "is_active",
        allow_null=False,
    )
    if active_err is not None:
        return active_err

    previous_is_active = bool(manager.is_active)
    manager.is_active = is_active_val
    if bool(is_active_val) != previous_is_active or not is_active_val:
        manager.token_version = (manager.token_version or 1) + 1
    db.session.commit()

    action_label = "activated" if is_active_val else "deactivated"
    return (
        jsonify(
            {
                "message": f"Branch manager {action_label} successfully.",
                "branch_manager": _serialize_branch_manager(manager),
            }
        ),
        200,
    )


@auth_bp.route("/branch-managers/<int:manager_id>/reset-password", methods=["POST"])
@owner_required
def reset_branch_manager_password(manager_id: int):
    """Owner-only endpoint to reset a branch_manager password, force change on next login, and revoke active sessions."""
    manager, err = _load_target_branch_manager(manager_id)
    if err is not None:
        return err

    payload = request.get_json(silent=True)
    if payload is None:
        payload = {}
    if not isinstance(payload, dict):
        return _json_error("invalid_request", "Request body must be a valid JSON object.", 400)

    raw_temp = payload.get("temporary_password")
    if raw_temp is None:
        raw_temp = payload.get("password")

    generated = False
    if raw_temp is None or (isinstance(raw_temp, str) and not raw_temp.strip()):
        temp_password = _generate_secure_temporary_password()
        generated = True
    else:
        pw_err = validate_password(raw_temp)
        if pw_err:
            return _json_error("validation_error", pw_err, 400)
        temp_password = raw_temp

    require_change = True
    if "require_password_change" in payload:
        req_val, req_err = parse_bool(
            payload.get("require_password_change"),
            "require_password_change",
            allow_null=False,
        )
        if req_err is not None:
            return req_err
        require_change = bool(req_val)

    manager.set_password(temp_password)
    manager.must_change_password = require_change
    manager.password_changed_at = utcnow()
    manager.token_version = (manager.token_version or 1) + 1
    db.session.commit()

    response_payload = {
        "message": "Branch manager password reset successfully.",
        "branch_manager": _serialize_branch_manager(manager),
    }
    if generated:
        response_payload["temporary_password"] = temp_password
    return jsonify(response_payload), 200

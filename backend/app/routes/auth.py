from datetime import datetime, timezone

from flask import Blueprint, jsonify, request
from flask_jwt_extended import (
    create_access_token,
    create_refresh_token,
    decode_token,
    get_jwt,
    get_jwt_identity,
    jwt_required,
)
from sqlalchemy.exc import IntegrityError

from app.auth.decorators import authenticated_required, get_current_user, owner_required
from app.auth.validators import (
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import Branch, TokenBlocklist, User

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")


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

    phone, phone_err = validate_phone(payload.get("phone"), required=True)
    if phone_err:
        return _json_error("validation_error", phone_err, 400)

    password = payload.get("password")
    password_err = validate_password(password)
    if password_err:
        return _json_error("validation_error", password_err, 400)

    existing_email = db.session.execute(
        db.select(User.id).where(User.email == email)
    ).scalar_one_or_none()
    if existing_email is not None:
        return _json_error(
            "duplicate_email",
            "An account with this email already exists.",
            409,
        )

    existing_phone = db.session.execute(
        db.select(User.id).where(User.phone == phone)
    ).scalar_one_or_none()
    if existing_phone is not None:
        return _json_error(
            "duplicate_phone",
            "An account with this phone number already exists.",
            409,
        )

    user = User(
        full_name=full_name,
        email=email,
        phone=phone,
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
    payload, err = _get_json_body()
    if err is not None:
        return err

    email, email_err = validate_email(payload.get("email"))
    if email_err:
        return _json_error("validation_error", email_err, 400)

    password = payload.get("password")
    if not isinstance(password, str) or not password:
        return _json_error("validation_error", "Password is required.", 400)

    user = db.session.execute(
        db.select(User).where(User.email == email)
    ).scalar_one_or_none()

    if user is None or not user.check_password(password):
        return _json_error(
            "invalid_credentials",
            "Invalid email or password.",
            401,
        )

    if not user.is_active:
        return _json_error(
            "account_inactive",
            "User account is inactive.",
            403,
        )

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
@jwt_required(refresh=True)
def refresh():
    """Rotate a valid refresh token and issue new access and refresh tokens."""
    jwt_data = get_jwt()
    jti = jwt_data.get("jti")
    exp_ts = jwt_data.get("exp")

    try:
        user_id = int(get_jwt_identity())
    except (TypeError, ValueError):
        return _json_error("invalid_token", "Invalid authentication identity.", 401)

    user = db.session.get(User, user_id)
    if user is None:
        return _json_error("unauthorized", "Authenticated user account was not found.", 401)

    if not user.is_active:
        return _json_error("account_inactive", "User account is inactive.", 403)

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

    phone, phone_err = validate_phone(payload.get("phone"), required=False)
    if phone_err:
        return _json_error("validation_error", phone_err, 400)

    password = payload.get("password")
    password_err = validate_password(password)
    if password_err:
        return _json_error("validation_error", password_err, 400)

    raw_branch_id = payload.get("branch_id")
    if isinstance(raw_branch_id, bool):
        return _json_error("validation_error", "A valid branch_id is required.", 400)
    try:
        branch_id = int(raw_branch_id)
    except (TypeError, ValueError):
        return _json_error("validation_error", "A valid branch_id is required.", 400)

    branch = db.session.get(Branch, branch_id)
    if branch is None or not branch.is_active:
        return _json_error(
            "branch_not_found",
            "Target active branch was not found.",
            404,
        )

    existing_email = db.session.execute(
        db.select(User.id).where(User.email == email)
    ).scalar_one_or_none()
    if existing_email is not None:
        return _json_error(
            "duplicate_email",
            "An account with this email already exists.",
            409,
        )

    if phone is not None:
        existing_phone = db.session.execute(
            db.select(User.id).where(User.phone == phone)
        ).scalar_one_or_none()
        if existing_phone is not None:
            return _json_error(
                "duplicate_phone",
                "An account with this phone number already exists.",
                409,
            )

    manager = User(
        full_name=full_name,
        email=email,
        phone=phone,
        role="branch_manager",
        branch_id=branch.id,
        is_active=True,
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
                "user": manager.to_dict(),
            }
        ),
        201,
    )

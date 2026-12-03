from flask import Blueprint, jsonify, request
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError

from app.auth.decorators import roles_required
from app.auth.validators import (
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import User
from app.routes.helpers import (
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_pagination_params,
)

customers_bp = Blueprint("customers", __name__, url_prefix="/api/customers")

MAX_CUSTOMER_SEARCH_LENGTH = 120


def serialize_customer(user: User) -> dict:
    """Serialize a safe customer summary for booking operations without auth fields."""
    return {
        "id": user.id,
        "full_name": user.full_name,
        "email": user.email,
        "phone": user.phone,
        "is_active": bool(user.is_active),
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


@customers_bp.route("", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_customers():
    """Search global active customer accounts by name, email, or phone with pagination."""
    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None:
        if not isinstance(raw_q, str):
            return json_error("validation_error", "q must be a string.", 400)
        search_term = raw_q.strip()
        if len(search_term) > MAX_CUSTOMER_SEARCH_LENGTH:
            return json_error(
                "validation_error",
                f"q must not exceed {MAX_CUSTOMER_SEARCH_LENGTH} characters.",
                400,
            )

    page, limit, page_err = parse_pagination_params(default_limit=20, max_limit=100)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(User)
        .where(User.role == "customer", User.is_active.is_(True))
        .order_by(User.full_name.asc(), User.id.asc())
    )

    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                User.phone.ilike(pattern, escape="\\"),
            )
        )

    customers, pagination = paginate_select(stmt, page, limit)
    return (
        jsonify(
            {
                "customers": [serialize_customer(c) for c in customers],
                "pagination": pagination,
            }
        ),
        200,
    )


@customers_bp.route("", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_walk_in_customer():
    """Create a global walk-in customer account (owner/branch_manager only)."""
    payload, err = get_json_body()
    if err is not None:
        return err

    if "role" in payload and payload.get("role") != "customer":
        return json_error(
            "forbidden_role",
            "Staff can only create global customer accounts.",
            403,
        )
    if payload.get("branch_id") is not None:
        return json_error(
            "forbidden_branch",
            "Customer accounts cannot be assigned to a branch.",
            403,
        )

    full_name, name_err = validate_full_name(payload.get("full_name"))
    if name_err:
        return json_error("validation_error", name_err, 400)

    email, email_err = validate_email(payload.get("email"))
    if email_err:
        return json_error("validation_error", email_err, 400)

    phone, phone_err = validate_phone(payload.get("phone"), required=True)
    if phone_err:
        return json_error("validation_error", phone_err, 400)

    password = payload.get("password")
    password_err = validate_password(password)
    if password_err:
        return json_error("validation_error", password_err, 400)

    existing_email = db.session.execute(
        db.select(User.id).where(User.email == email)
    ).scalar_one_or_none()
    if existing_email is not None:
        return json_error(
            "duplicate_email",
            "An account with this email already exists.",
            409,
        )

    existing_phone = db.session.execute(
        db.select(User.id).where(User.phone == phone)
    ).scalar_one_or_none()
    if existing_phone is not None:
        return json_error(
            "duplicate_phone",
            "An account with this phone number already exists.",
            409,
        )

    customer = User(
        full_name=full_name,
        email=email,
        phone=phone,
        role="customer",
        branch_id=None,
        is_active=True,
    )
    customer.set_password(password)

    try:
        db.session.add(customer)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "conflict",
            "An account with the provided email or phone already exists.",
            409,
        )

    return (
        jsonify(
            {
                "message": "Customer created successfully.",
                "customer": serialize_customer(customer),
            }
        ),
        201,
    )

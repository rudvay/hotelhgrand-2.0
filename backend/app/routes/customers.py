from datetime import datetime, timezone
import io

from flask import Blueprint, Response, current_app, jsonify, request
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, owner_required, roles_required
from app.auth.validators import (
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import Booking, Room, User
from app.models.base import format_utc_iso
from app.routes.helpers import (
    build_user_phone_search_clauses,
    enforce_operations_read_rate_limit,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_pagination_params,
    resolve_authorized_branch,
)
from app.services.availability import ZERO_MONEY, compute_booking_balance, to_money_decimal
from app.services.booking_service import PROPERTY_TIMEZONE, find_users_matching_canonical_phone

customers_bp = Blueprint("customers", __name__, url_prefix="/api/customers")

MAX_CUSTOMER_SEARCH_LENGTH = 120
MIN_CUSTOMER_SEARCH_LENGTH = 2


def serialize_customer(user: User) -> dict:
    """Serialize a safe customer summary for booking operations without auth fields."""
    return {
        "id": user.id,
        "full_name": user.full_name,
        "email": user.email,
        "phone": user.phone,
        "is_active": bool(user.is_active),
        "created_at": format_utc_iso(user.created_at),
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

    if len(search_term) < MIN_CUSTOMER_SEARCH_LENGTH:
        return (
            jsonify(
                {
                    "customers": [],
                    "pagination": {
                        "page": page,
                        "limit": limit,
                        "total": 0,
                        "total_pages": 0,
                        "has_next": False,
                        "has_prev": False,
                    },
                }
            ),
            200,
        )

    stmt = (
        db.select(User)
        .where(User.role == "customer", User.is_active.is_(True))
        .order_by(User.full_name.asc(), User.id.asc())
    )

    pattern = f"%{escape_like_pattern(search_term)}%"
    stmt = stmt.where(
        or_(
            User.full_name.ilike(pattern, escape="\\"),
            User.email.ilike(pattern, escape="\\"),
            *build_user_phone_search_clauses(User, search_term, pattern),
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


@customers_bp.route("/lookup-phone", methods=["GET"])
@roles_required("owner", "branch_manager")
def lookup_customer_by_phone():
    """Find an existing active customer by phone number for instant reception autofill."""
    raw_phone = request.args.get("phone")
    if not isinstance(raw_phone, str) or not raw_phone.strip():
        return json_error("validation_error", "phone query parameter is required.", 400)

    raw_country = request.args.get("phone_country")
    canonical_phone, phone_err = validate_phone(
        raw_phone,
        phone_country=raw_country.strip() if isinstance(raw_country, str) and raw_country.strip() else "IN",
        required=True,
    )
    if phone_err or canonical_phone is None:
        return json_error("validation_error", phone_err or "Invalid phone number.", 400)

    matches = [
        u
        for u in find_users_matching_canonical_phone(canonical_phone)
        if u.role == "customer" and bool(u.is_active)
    ]
    matches.sort(key=lambda u: u.id)
    matched = matches[0] if matches else None
    return (
        jsonify(
            {
                "phone": canonical_phone,
                "customer": serialize_customer(matched) if matched is not None else None,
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

    phone, phone_err = validate_phone(
        payload.get("phone"),
        phone_country=payload.get("phone_country"),
        required=True,
    )
    if phone_err:
        return json_error("validation_error", phone_err, 400)

    raw_password = payload.get("password")
    if raw_password is not None:
        password_err = validate_password(raw_password)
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

    if find_users_matching_canonical_phone(phone):
        return json_error(
            "duplicate_phone",
            "An account with this phone number already exists.",
            409,
        )

    customer = User(
        full_name=full_name,
        email=email,
        phone=phone,
        phone_e164=phone,
        role="customer",
        branch_id=None,
        is_active=True,
    )
    if raw_password is not None:
        customer.set_password(raw_password)
    else:
        customer.password_hash = None

    try:
        db.session.add(customer)
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error creating customer")
        return json_error("validation_error", "Provided customer details are invalid.", 400)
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


def _to_excel_ist_datetime(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    normalized = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
    return normalized.astimezone(PROPERTY_TIMEZONE).replace(tzinfo=None)


def _derive_booking_payment_status_label(booking: Booking) -> str:
    payments = list(booking.payments or [])
    booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(
        booking, payments
    )
    if booking_total <= ZERO_MONEY or paid_amount <= ZERO_MONEY:
        if refunded_amount > ZERO_MONEY:
            return "Refunded"
        return "Unpaid"
    if outstanding_balance <= ZERO_MONEY:
        return "Paid"
    return "Partially Paid"


def _write_styled_worksheet(
    ws,
    *,
    headers: list[str],
    rows: list[list[object]],
    datetime_cols: set[int],
    currency_cols: set[int],
) -> None:
    header_fill = PatternFill(start_color="142D4E", end_color="142D4E", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    body_font = Font(name="Calibri", size=10, color="292D32")

    ws.append(headers)
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 24

    for row_idx, row_vals in enumerate(rows, start=2):
        for col_idx, val in enumerate(row_vals, start=1):
            cell = ws.cell(row=row_idx, column=col_idx)
            cell.font = body_font
            if isinstance(val, datetime):
                cell.value = val
                if col_idx in datetime_cols:
                    cell.number_format = "yyyy-mm-dd hh:mm"
            elif isinstance(val, (int, float)):
                cell.value = val
                if col_idx in currency_cols:
                    cell.number_format = "₹#,##0.00"
                    cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                text_val = "" if val is None else str(val)
                cell.value = text_val
                cell.data_type = "s"
                if text_val.startswith(("=", "+", "-", "@")):
                    cell.quotePrefix = True

    ws.freeze_panes = "A2"
    last_col_letter = get_column_letter(len(headers))
    last_row = max(1, len(rows) + 1)
    ws.auto_filter.ref = f"A1:{last_col_letter}{last_row}"

    for col_idx, header in enumerate(headers, start=1):
        max_len = len(header)
        for row_vals in rows:
            raw_val = row_vals[col_idx - 1]
            if isinstance(raw_val, datetime):
                rendered_len = 16
            elif isinstance(raw_val, float) and col_idx in currency_cols:
                rendered_len = len(f"₹{raw_val:,.2f}")
            else:
                rendered_len = len(str(raw_val or ""))
            if rendered_len > max_len:
                max_len = rendered_len
        ws.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 4, 14), 42)


@customers_bp.route("/export", methods=["GET"])
@roles_required("owner", "branch_manager")
def export_customers_xlsx():
    """Export deduplicated booking customers and individual booking history as an .xlsx workbook."""
    current_user = get_current_user()
    limit_err = enforce_operations_read_rate_limit(
        "customers_export", user_id=current_user.id
    )
    if limit_err is not None:
        return limit_err

    raw_branch_id = request.args.get("branch_id")
    scoped_branch, branch_err = resolve_authorized_branch(
        raw_branch_id,
        current_user,
        required_for_owner=False,
    )
    if branch_err is not None:
        return branch_err

    stmt = (
        db.select(Booking)
        .options(
            selectinload(Booking.customer),
            selectinload(Booking.branch),
            selectinload(Booking.room).selectinload(Room.category),
            selectinload(Booking.payments),
        )
        .order_by(Booking.created_at.desc(), Booking.id.desc())
    )
    if scoped_branch is not None:
        stmt = stmt.where(Booking.branch_id == scoped_branch.id)

    bookings = db.session.execute(stmt).scalars().all()

    bookings_rows: list[list[object]] = []
    customer_latest: dict[int, dict] = {}
    customer_counts: dict[int, int] = {}

    for b in bookings:
        cust = b.customer
        cust_name = (
            b.guest_name
            or (cust.full_name if cust else None)
            or "Guest"
        )
        cust_phone = (
            b.guest_phone
            or (cust.phone if cust else None)
            or (cust.phone_e164 if cust else None)
            or ""
        )
        cust_email = b.guest_email or (cust.email if cust else None) or ""
        branch_name = b.branch.name if b.branch else f"Branch #{b.branch_id}"
        category_name = (
            b.room.category.name
            if (b.room and b.room.category)
            else "Room Category"
        )
        ac_label = (
            "AC" if (b.room and b.room.is_ac) else ("Non-AC" if b.room is not None else "")
        )
        category_display = f"{category_name} ({ac_label})" if ac_label else category_name
        booking_date = _to_excel_ist_datetime(b.created_at)
        check_in_ist = _to_excel_ist_datetime(b.check_in_at)
        check_out_ist = _to_excel_ist_datetime(b.check_out_at)
        booking_status = str(b.status or "").replace("_", " ").title()
        payment_status = _derive_booking_payment_status_label(b)
        total_amount = float(to_money_decimal(b.total_amount)) if b.total_amount is not None else 0.0

        bookings_rows.append(
            [
                b.booking_reference,
                booking_date,
                cust_name,
                cust_phone,
                cust_email,
                branch_name,
                category_display,
                booking_status,
                payment_status,
                total_amount,
                check_in_ist,
                check_out_ist,
            ]
        )

        cust_key = (
            f"contact:{cust_email.strip().lower()}|{cust_phone.strip()}"
            if cust_email.strip() and cust_phone.strip()
            else f"user:{b.user_id}"
        )
        customer_counts[cust_key] = customer_counts.get(cust_key, 0) + 1
        if cust_key not in customer_latest:
            customer_latest[cust_key] = {
                "full_name": cust_name,
                "phone": cust_phone,
                "email": cust_email,
                "branch": branch_name,
                "booking_reference": b.booking_reference,
                "booking_date": booking_date,
                "check_in": check_in_ist,
                "check_out": check_out_ist,
                "room_category": category_display,
                "booking_status": booking_status,
                "payment_status": payment_status,
                "total_amount": total_amount,
            }

    customer_rows: list[list[object]] = []
    for cust_key, latest in customer_latest.items():
        customer_rows.append(
            [
                latest["full_name"],
                latest["phone"],
                latest["email"],
                latest["branch"],
                latest["booking_reference"],
                latest["booking_date"],
                latest["check_in"],
                latest["check_out"],
                latest["room_category"],
                latest["booking_status"],
                latest["payment_status"],
                latest["total_amount"],
                customer_counts[cust_key],
            ]
        )

    wb = Workbook()
    customers_ws = wb.active
    customers_ws.title = "Customers"
    _write_styled_worksheet(
        customers_ws,
        headers=[
            "Customer Full Name",
            "Phone Number",
            "Email",
            "Branch",
            "Booking Reference",
            "Booking Date (IST)",
            "Check-In (IST)",
            "Check-Out (IST)",
            "Room Category",
            "Booking Status",
            "Payment Status",
            "Total Booking Amount (INR)",
            "Total Bookings",
        ],
        rows=customer_rows,
        datetime_cols={6, 7, 8},
        currency_cols={12},
    )

    bookings_ws = wb.create_sheet(title="Bookings")
    _write_styled_worksheet(
        bookings_ws,
        headers=[
            "Booking Reference",
            "Booking Date (IST)",
            "Customer Full Name",
            "Phone Number",
            "Email",
            "Branch",
            "Room Category",
            "Booking Status",
            "Payment Status",
            "Total Booking Amount (INR)",
            "Check-In (IST)",
            "Check-Out (IST)",
        ],
        rows=bookings_rows,
        datetime_cols={2, 11, 12},
        currency_cols={10},
    )

    buffer = io.BytesIO()
    wb.save(buffer)
    buffer.seek(0)

    export_filename = (
        f"hotelhgrand_customers_branch_{scoped_branch.id}.xlsx"
        if scoped_branch is not None
        else "hotelhgrand_customers_export.xlsx"
    )
    return Response(
        buffer.getvalue(),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f'attachment; filename="{export_filename}"',
            "Cache-Control": "no-store",
        },
    )

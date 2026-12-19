from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
import re

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import (
    authorize_branch_access,
    get_current_user,
    owner_required,
    roles_required,
)
from app.extensions import db
from app.models import (
    ATTENDANCE_STATUSES,
    SALARY_PAYMENT_METHODS,
    STAFF_EMPLOYMENT_STATUSES,
    STAFF_JOB_ROLES,
    Branch,
    BranchStaff,
    StaffAttendance,
    StaffSalaryPayment,
)
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_bool,
    parse_non_negative_decimal,
    parse_pagination_params,
    parse_positive_decimal,
    resolve_authorized_branch,
)
from app.services.availability import CENT, SUPPORTED_CURRENCY, ZERO_MONEY
from app.services.booking_service import PROPERTY_TIMEZONE

team_bp = Blueprint("team", __name__, url_prefix="/api/team")

_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_PAY_PERIOD_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _to_money(val) -> Decimal:
    return Decimal(str(val or "0")).quantize(CENT)


def _current_ist_date() -> date:
    return datetime.now(PROPERTY_TIMEZONE).date()


def _parse_date(raw_val, field_name: str, *, required: bool = True) -> tuple[date | None, tuple | None]:
    if raw_val is None or (isinstance(raw_val, str) and not raw_val.strip()):
        if required:
            return None, json_error("validation_error", f"{field_name} is required.", 400)
        return None, None
    if not isinstance(raw_val, str) or not _DATE_ONLY_RE.fullmatch(raw_val.strip()):
        return None, json_error("validation_error", f"{field_name} must be a valid YYYY-MM-DD date.", 400)
    try:
        return date.fromisoformat(raw_val.strip()), None
    except ValueError:
        return None, json_error("validation_error", f"{field_name} must be a valid YYYY-MM-DD date.", 400)


def _parse_pay_period(raw_val, *, default_current: bool = False) -> tuple[str | None, tuple | None]:
    if raw_val is None or (isinstance(raw_val, str) and not raw_val.strip()):
        if default_current:
            return _current_ist_date().strftime("%Y-%m"), None
        return None, json_error("validation_error", "pay_period (YYYY-MM) is required.", 400)
    if not isinstance(raw_val, str) or not _PAY_PERIOD_RE.fullmatch(raw_val.strip()):
        return None, json_error("validation_error", "pay_period must be formatted as YYYY-MM.", 400)
    return raw_val.strip(), None


def _serialize_staff(
    member: BranchStaff,
    *,
    paid_in_period: Decimal | None = None,
    attendance_today: str | None = None,
) -> dict:
    monthly_salary = _to_money(member.monthly_salary)
    paid_val = _to_money(paid_in_period) if paid_in_period is not None else ZERO_MONEY
    outstanding = max(ZERO_MONEY, (monthly_salary - paid_val).quantize(CENT))
    return {
        "id": member.id,
        "branch_id": member.branch_id,
        "branch": (
            {
                "id": member.branch.id,
                "code": member.branch.code,
                "name": member.branch.name,
                "city": member.branch.city,
            }
            if member.branch is not None
            else None
        ),
        "full_name": member.full_name,
        "phone": member.phone,
        "email": member.email,
        "address": member.address,
        "emergency_contact_name": member.emergency_contact_name,
        "emergency_contact_phone": member.emergency_contact_phone,
        "job_role": member.job_role,
        "joining_date": member.joining_date.isoformat() if member.joining_date else None,
        "monthly_salary": float(monthly_salary),
        "currency": SUPPORTED_CURRENCY,
        "employment_status": member.employment_status,
        "is_active": bool(member.is_active),
        "permissions": {
            "can_manage_front_desk": bool(member.can_manage_front_desk),
            "can_manage_housekeeping": bool(member.can_manage_housekeeping),
            "can_manage_maintenance": bool(member.can_manage_maintenance),
            "can_handle_cash": bool(member.can_handle_cash),
        },
        "notes": member.notes,
        "paid_in_period": float(paid_val),
        "salary_outstanding": float(outstanding),
        "attendance_today": attendance_today,
        "created_at": member.created_at.isoformat() if member.created_at else None,
        "updated_at": member.updated_at.isoformat() if member.updated_at else None,
    }


def _serialize_attendance(rec: StaffAttendance) -> dict:
    return {
        "id": rec.id,
        "branch_id": rec.branch_id,
        "staff_id": rec.staff_id,
        "staff_name": rec.staff.full_name if rec.staff is not None else None,
        "job_role": rec.staff.job_role if rec.staff is not None else None,
        "attendance_date": rec.attendance_date.isoformat(),
        "status": rec.status,
        "check_in_note": rec.check_in_note,
        "notes": rec.notes,
        "recorded_by": rec.recorded_by,
        "created_at": rec.created_at.isoformat() if rec.created_at else None,
        "updated_at": rec.updated_at.isoformat() if rec.updated_at else None,
    }


def _serialize_salary_payment(pay: StaffSalaryPayment) -> dict:
    return {
        "id": pay.id,
        "branch_id": pay.branch_id,
        "branch_name": pay.branch.name if pay.branch is not None else None,
        "staff_id": pay.staff_id,
        "staff_name": pay.staff.full_name if pay.staff is not None else None,
        "job_role": pay.staff.job_role if pay.staff is not None else None,
        "pay_period": pay.pay_period,
        "amount": float(_to_money(pay.amount)),
        "currency": SUPPORTED_CURRENCY,
        "payment_date": pay.payment_date.isoformat(),
        "payment_method": pay.payment_method,
        "payment_reference": pay.payment_reference,
        "notes": pay.notes,
        "client_request_id": pay.client_request_id,
        "recorded_by": pay.recorded_by,
        "created_at": pay.created_at.isoformat() if pay.created_at else None,
    }


@team_bp.route("/meta", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_team_metadata():
    """Return allowed job roles, attendance statuses, and salary payment methods."""
    return (
        jsonify(
            {
                "job_roles": list(STAFF_JOB_ROLES),
                "attendance_statuses": list(ATTENDANCE_STATUSES),
                "payment_methods": list(SALARY_PAYMENT_METHODS),
                "employment_statuses": list(STAFF_EMPLOYMENT_STATUSES),
            }
        ),
        200,
    )


@team_bp.route("/employees", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_employees():
    """List branch property staff scoped strictly by caller role and branch isolation."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("team_employees", user_id=user.id)
    if limit_err is not None:
        return limit_err

    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    pay_period, pp_err = _parse_pay_period(request.args.get("pay_period"), default_current=True)
    if pp_err is not None:
        return pp_err

    raw_status = request.args.get("employment_status")
    status_filter = None
    if raw_status is not None and raw_status.strip():
        if raw_status.strip() not in STAFF_EMPLOYMENT_STATUSES:
            return json_error(
                "validation_error",
                "employment_status must be 'active' or 'inactive'.",
                400,
            )
        status_filter = raw_status.strip()

    raw_role = request.args.get("job_role")
    role_filter = None
    if raw_role is not None and raw_role.strip():
        if raw_role.strip() not in STAFF_JOB_ROLES:
            return json_error(
                "validation_error",
                f"job_role must be one of: {', '.join(STAFF_JOB_ROLES)}.",
                400,
            )
        role_filter = raw_role.strip()

    raw_q = request.args.get("q")
    search_term = raw_q.strip() if isinstance(raw_q, str) else ""

    stmt = (
        db.select(BranchStaff)
        .options(selectinload(BranchStaff.branch))
        .order_by(BranchStaff.branch_id.asc(), BranchStaff.full_name.asc(), BranchStaff.id.asc())
    )
    scoped_branch_id = branch.id if branch is not None else None
    if scoped_branch_id is not None:
        stmt = stmt.where(BranchStaff.branch_id == scoped_branch_id)
    if status_filter is not None:
        stmt = stmt.where(BranchStaff.employment_status == status_filter)
    if role_filter is not None:
        stmt = stmt.where(BranchStaff.job_role == role_filter)
    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                BranchStaff.full_name.ilike(pattern, escape="\\"),
                BranchStaff.phone.ilike(pattern, escape="\\"),
                BranchStaff.job_role.ilike(pattern, escape="\\"),
            )
        )

    members = db.session.execute(stmt).scalars().all()
    staff_ids = [m.id for m in members]

    paid_map: dict[int, Decimal] = defaultdict(lambda: ZERO_MONEY)
    today_att_map: dict[int, str] = {}
    if staff_ids:
        sal_rows = db.session.execute(
            db.select(StaffSalaryPayment).where(
                StaffSalaryPayment.staff_id.in_(staff_ids),
                StaffSalaryPayment.pay_period == pay_period,
            )
        ).scalars().all()
        for sp in sal_rows:
            paid_map[sp.staff_id] = (paid_map[sp.staff_id] + _to_money(sp.amount)).quantize(CENT)

        today_d = _current_ist_date()
        att_rows = db.session.execute(
            db.select(StaffAttendance).where(
                StaffAttendance.staff_id.in_(staff_ids),
                StaffAttendance.attendance_date == today_d,
            )
        ).scalars().all()
        for att in att_rows:
            today_att_map[att.staff_id] = att.status

    return (
        jsonify(
            {
                "pay_period": pay_period,
                "employees": [
                    _serialize_staff(
                        m,
                        paid_in_period=paid_map[m.id],
                        attendance_today=today_att_map.get(m.id),
                    )
                    for m in members
                ],
            }
        ),
        200,
    )


@team_bp.route("/employees", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_employee():
    """Create a branch property staff record strictly inside authorized branch scope."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    branch, branch_err = resolve_authorized_branch(
        payload.get("branch_id"),
        user,
        required_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    full_name = str(payload.get("full_name") or "").strip()
    phone = str(payload.get("phone") or "").strip()
    job_role = str(payload.get("job_role") or "").strip()
    if not full_name:
        return json_error("validation_error", "full_name is required.", 400)
    if not phone:
        return json_error("validation_error", "phone is required.", 400)
    if job_role not in STAFF_JOB_ROLES:
        return json_error(
            "validation_error",
            f"job_role must be one of: {', '.join(STAFF_JOB_ROLES)}.",
            400,
        )

    joining_date, jd_err = _parse_date(payload.get("joining_date"), "joining_date", required=True)
    if jd_err is not None:
        return jd_err

    monthly_salary, sal_err = parse_non_negative_decimal(payload.get("monthly_salary"), "monthly_salary")
    if sal_err is not None:
        return sal_err

    perms_payload = payload.get("permissions")
    if perms_payload is not None and user.role != "owner":
        return json_error(
            "forbidden",
            "Only the hotel Owner can configure staff permission flags.",
            403,
        )
    perms_dict = perms_payload if isinstance(perms_payload, dict) else {}

    member = BranchStaff(
        branch_id=branch.id,
        full_name=full_name,
        phone=phone,
        email=(str(payload.get("email")).strip() if payload.get("email") else None),
        address=(str(payload.get("address")).strip() if payload.get("address") else None),
        emergency_contact_name=(
            str(payload.get("emergency_contact_name")).strip()
            if payload.get("emergency_contact_name")
            else None
        ),
        emergency_contact_phone=(
            str(payload.get("emergency_contact_phone")).strip()
            if payload.get("emergency_contact_phone")
            else None
        ),
        job_role=job_role,
        joining_date=joining_date,
        monthly_salary=monthly_salary,
        employment_status="active",
        is_active=True,
        can_manage_front_desk=bool(perms_dict.get("can_manage_front_desk", False)),
        can_manage_housekeeping=bool(perms_dict.get("can_manage_housekeeping", False)),
        can_manage_maintenance=bool(perms_dict.get("can_manage_maintenance", False)),
        can_handle_cash=bool(perms_dict.get("can_handle_cash", False)),
        notes=(str(payload.get("notes")).strip() if payload.get("notes") else None),
        created_by=user.id,
    )
    try:
        member.validate(session=db.session)
        db.session.add(member)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error creating staff member")
        return json_error("database_error", "Database error creating staff member.", 503)

    loaded = db.session.execute(
        db.select(BranchStaff).options(selectinload(BranchStaff.branch)).where(BranchStaff.id == member.id)
    ).scalar_one()
    return (
        jsonify(
            {
                "message": "Staff member added successfully.",
                "employee": _serialize_staff(loaded),
            }
        ),
        201,
    )


@team_bp.route("/employees/<int:staff_id>", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_employee(staff_id: int):
    """Fetch a single staff record with attendance & salary payment history."""
    user = get_current_user()
    member = db.session.execute(
        db.select(BranchStaff)
        .options(selectinload(BranchStaff.branch))
        .where(BranchStaff.id == staff_id)
    ).scalar_one_or_none()
    if member is None:
        return json_error("not_found", "Staff member was not found.", 404)
    if not authorize_branch_access(member.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    pay_period = _current_ist_date().strftime("%Y-%m")
    payments = db.session.execute(
        db.select(StaffSalaryPayment)
        .options(selectinload(StaffSalaryPayment.branch), selectinload(StaffSalaryPayment.staff))
        .where(StaffSalaryPayment.staff_id == member.id)
        .order_by(StaffSalaryPayment.payment_date.desc(), StaffSalaryPayment.id.desc())
        .limit(50)
    ).scalars().all()
    paid_period = sum(
        (_to_money(p.amount) for p in payments if p.pay_period == pay_period),
        ZERO_MONEY,
    )

    attendance = db.session.execute(
        db.select(StaffAttendance)
        .options(selectinload(StaffAttendance.staff))
        .where(StaffAttendance.staff_id == member.id)
        .order_by(StaffAttendance.attendance_date.desc(), StaffAttendance.id.desc())
        .limit(31)
    ).scalars().all()

    return (
        jsonify(
            {
                "employee": _serialize_staff(member, paid_in_period=paid_period),
                "pay_period": pay_period,
                "salary_payments": [_serialize_salary_payment(p) for p in payments],
                "attendance_history": [_serialize_attendance(a) for a in attendance],
            }
        ),
        200,
    )


@team_bp.route("/employees/<int:staff_id>", methods=["PATCH", "PUT"])
@roles_required("owner", "branch_manager")
def update_employee(staff_id: int):
    """Update a property staff profile or employment status (non-destructive; never deletes records)."""
    user = get_current_user()
    member = db.session.execute(
        db.select(BranchStaff)
        .options(selectinload(BranchStaff.branch))
        .where(BranchStaff.id == staff_id)
    ).scalar_one_or_none()
    if member is None:
        return json_error("not_found", "Staff member was not found.", 404)
    if not authorize_branch_access(member.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    payload, err = get_json_body()
    if err is not None:
        return err

    if "permissions" in payload and user.role != "owner":
        return json_error(
            "forbidden",
            "Only the hotel Owner can manage staff permissions.",
            403,
        )

    if "full_name" in payload:
        val = str(payload.get("full_name") or "").strip()
        if not val:
            return json_error("validation_error", "full_name cannot be empty.", 400)
        member.full_name = val
    if "phone" in payload:
        val = str(payload.get("phone") or "").strip()
        if not val:
            return json_error("validation_error", "phone cannot be empty.", 400)
        member.phone = val
    if "email" in payload:
        member.email = str(payload.get("email")).strip() if payload.get("email") else None
    if "address" in payload:
        member.address = str(payload.get("address")).strip() if payload.get("address") else None
    if "emergency_contact_name" in payload:
        member.emergency_contact_name = (
            str(payload.get("emergency_contact_name")).strip()
            if payload.get("emergency_contact_name")
            else None
        )
    if "emergency_contact_phone" in payload:
        member.emergency_contact_phone = (
            str(payload.get("emergency_contact_phone")).strip()
            if payload.get("emergency_contact_phone")
            else None
        )
    if "job_role" in payload:
        role_val = str(payload.get("job_role") or "").strip()
        if role_val not in STAFF_JOB_ROLES:
            return json_error(
                "validation_error",
                f"job_role must be one of: {', '.join(STAFF_JOB_ROLES)}.",
                400,
            )
        member.job_role = role_val
    if "joining_date" in payload:
        jd, jd_err = _parse_date(payload.get("joining_date"), "joining_date", required=True)
        if jd_err is not None:
            return jd_err
        member.joining_date = jd
    if "monthly_salary" in payload:
        sal, sal_err = parse_non_negative_decimal(payload.get("monthly_salary"), "monthly_salary")
        if sal_err is not None:
            return sal_err
        member.monthly_salary = sal
    if "notes" in payload:
        member.notes = str(payload.get("notes")).strip() if payload.get("notes") else None
    if "employment_status" in payload:
        st_val = str(payload.get("employment_status") or "").strip()
        if st_val not in STAFF_EMPLOYMENT_STATUSES:
            return json_error("validation_error", "employment_status must be 'active' or 'inactive'.", 400)
        member.employment_status = st_val
        member.is_active = st_val == "active"
    if "is_active" in payload:
        active_val, act_err = parse_bool(payload.get("is_active"), "is_active", allow_null=False)
        if act_err is not None:
            return act_err
        member.is_active = bool(active_val)
        member.employment_status = "active" if active_val else "inactive"

    if user.role == "owner" and isinstance(payload.get("permissions"), dict):
        perms = payload["permissions"]
        for key in (
            "can_manage_front_desk",
            "can_manage_housekeeping",
            "can_manage_maintenance",
            "can_handle_cash",
        ):
            if key in perms:
                setattr(member, key, bool(perms[key]))

    try:
        member.validate(session=db.session)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error updating staff member")
        return json_error("database_error", "Database error updating staff member.", 503)

    return (
        jsonify(
            {
                "message": "Staff member updated successfully.",
                "employee": _serialize_staff(member),
            }
        ),
        200,
    )


@team_bp.route("/employees/<int:staff_id>/permissions", methods=["PATCH"])
@owner_required
def update_employee_permissions(staff_id: int):
    """Owner-only endpoint to manage operational permission flags for branch staff."""
    member = db.session.execute(
        db.select(BranchStaff)
        .options(selectinload(BranchStaff.branch))
        .where(BranchStaff.id == staff_id)
    ).scalar_one_or_none()
    if member is None:
        return json_error("not_found", "Staff member was not found.", 404)

    payload, err = get_json_body()
    if err is not None:
        return err

    for key in (
        "can_manage_front_desk",
        "can_manage_housekeeping",
        "can_manage_maintenance",
        "can_handle_cash",
    ):
        if key in payload:
            val, b_err = parse_bool(payload.get(key), key, allow_null=False)
            if b_err is not None:
                return b_err
            setattr(member, key, bool(val))

    db.session.commit()
    return (
        jsonify(
            {
                "message": "Staff permissions updated successfully.",
                "employee": _serialize_staff(member),
            }
        ),
        200,
    )


@team_bp.route("/attendance", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_attendance():
    """List branch-scoped daily attendance records."""
    user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    att_date, date_err = _parse_date(request.args.get("attendance_date"), "attendance_date", required=False)
    if date_err is not None:
        return date_err

    page, limit, page_err = parse_pagination_params(default_limit=50, max_limit=200)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(StaffAttendance)
        .options(selectinload(StaffAttendance.staff))
        .order_by(StaffAttendance.attendance_date.desc(), StaffAttendance.id.desc())
    )
    if branch is not None:
        stmt = stmt.where(StaffAttendance.branch_id == branch.id)
    if att_date is not None:
        stmt = stmt.where(StaffAttendance.attendance_date == att_date)

    items, pagination = paginate_select(stmt, page, limit)
    return (
        jsonify(
            {
                "attendance": [_serialize_attendance(item) for item in items],
                "pagination": pagination,
            }
        ),
        200,
    )


@team_bp.route("/attendance", methods=["POST"])
@roles_required("owner", "branch_manager")
def record_attendance():
    """Record or update daily attendance for a staff member within branch isolation."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    staff_id = payload.get("staff_id")
    if not isinstance(staff_id, int) or isinstance(staff_id, bool) or staff_id < 1:
        return json_error("validation_error", "staff_id must be a positive integer.", 400)

    member = db.session.get(BranchStaff, staff_id)
    if member is None:
        return json_error("not_found", "Staff member was not found.", 404)
    if not authorize_branch_access(member.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)
    if not member.is_active:
        return json_error("staff_inactive", "Cannot record attendance for inactive staff.", 400)

    att_date, d_err = _parse_date(payload.get("attendance_date"), "attendance_date", required=True)
    if d_err is not None:
        return d_err

    status = str(payload.get("status") or "").strip()
    if status not in ATTENDANCE_STATUSES:
        return json_error(
            "validation_error",
            f"status must be one of: {', '.join(ATTENDANCE_STATUSES)}.",
            400,
        )

    existing = db.session.execute(
        db.select(StaffAttendance)
        .options(selectinload(StaffAttendance.staff))
        .where(
            StaffAttendance.staff_id == member.id,
            StaffAttendance.attendance_date == att_date,
        )
    ).scalar_one_or_none()

    check_in_note = str(payload.get("check_in_note")).strip() if payload.get("check_in_note") else None
    notes = str(payload.get("notes")).strip() if payload.get("notes") else None

    if existing is not None:
        existing.status = status
        existing.check_in_note = check_in_note
        existing.notes = notes
        existing.recorded_by = user.id
        target = existing
        status_code = 200
    else:
        target = StaffAttendance(
            branch_id=member.branch_id,
            staff_id=member.id,
            attendance_date=att_date,
            status=status,
            check_in_note=check_in_note,
            notes=notes,
            recorded_by=user.id,
        )
        db.session.add(target)
        status_code = 201

    try:
        target.validate(session=db.session)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except SQLAlchemyError:
        db.session.rollback()
        return json_error("database_error", "Could not save attendance record.", 503)

    loaded = db.session.execute(
        db.select(StaffAttendance)
        .options(selectinload(StaffAttendance.staff))
        .where(StaffAttendance.id == target.id)
    ).scalar_one()
    return (
        jsonify(
            {
                "message": "Attendance recorded successfully.",
                "attendance": _serialize_attendance(loaded),
            }
        ),
        status_code,
    )


@team_bp.route("/salary-payments", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_salary_payments():
    """List salary payments scoped strictly by branch authorization."""
    user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    raw_period = request.args.get("pay_period")
    pay_period = None
    if raw_period is not None and raw_period.strip():
        pay_period, pp_err = _parse_pay_period(raw_period, default_current=False)
        if pp_err is not None:
            return pp_err

    page, limit, page_err = parse_pagination_params(default_limit=50, max_limit=200)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(StaffSalaryPayment)
        .options(selectinload(StaffSalaryPayment.branch), selectinload(StaffSalaryPayment.staff))
        .order_by(StaffSalaryPayment.payment_date.desc(), StaffSalaryPayment.id.desc())
    )
    if branch is not None:
        stmt = stmt.where(StaffSalaryPayment.branch_id == branch.id)
    if pay_period is not None:
        stmt = stmt.where(StaffSalaryPayment.pay_period == pay_period)

    items, pagination = paginate_select(stmt, page, limit)
    return (
        jsonify(
            {
                "salary_payments": [_serialize_salary_payment(item) for item in items],
                "pagination": pagination,
            }
        ),
        200,
    )


@team_bp.route("/salary-payments", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_salary_payment():
    """Record an append-only salary disbursement for a branch staff member."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    staff_id = payload.get("staff_id")
    if not isinstance(staff_id, int) or isinstance(staff_id, bool) or staff_id < 1:
        return json_error("validation_error", "staff_id must be a positive integer.", 400)

    member = db.session.get(BranchStaff, staff_id)
    if member is None:
        return json_error("not_found", "Staff member was not found.", 404)
    if not authorize_branch_access(member.branch_id, user):
        return json_error("forbidden", "You do not have access to this branch.", 403)

    pay_period, pp_err = _parse_pay_period(payload.get("pay_period"), default_current=False)
    if pp_err is not None:
        return pp_err

    amount, amt_err = parse_positive_decimal(payload.get("amount"), "amount")
    if amt_err is not None:
        return amt_err

    pay_date, d_err = _parse_date(payload.get("payment_date"), "payment_date", required=True)
    if d_err is not None:
        return d_err

    method = str(payload.get("payment_method") or "").strip()
    if method not in SALARY_PAYMENT_METHODS:
        return json_error(
            "validation_error",
            f"payment_method must be one of: {', '.join(SALARY_PAYMENT_METHODS)}.",
            400,
        )

    raw_req_id = payload.get("client_request_id")
    client_request_id = str(raw_req_id).strip()[:64] if raw_req_id and str(raw_req_id).strip() else None
    if client_request_id is not None:
        existing = db.session.execute(
            db.select(StaffSalaryPayment)
            .options(selectinload(StaffSalaryPayment.branch), selectinload(StaffSalaryPayment.staff))
            .where(StaffSalaryPayment.client_request_id == client_request_id)
        ).scalar_one_or_none()
        if existing is not None:
            if (
                existing.staff_id == member.id
                and existing.pay_period == pay_period
                and _to_money(existing.amount) == amount
            ):
                return (
                    jsonify(
                        {
                            "message": "Salary payment already recorded.",
                            "idempotent_replay": True,
                            "salary_payment": _serialize_salary_payment(existing),
                        }
                    ),
                    200,
                )
            return json_error(
                "duplicate_salary_payment",
                "A salary payment with this client_request_id already exists.",
                409,
            )

    payment = StaffSalaryPayment(
        branch_id=member.branch_id,
        staff_id=member.id,
        pay_period=pay_period,
        amount=amount,
        payment_date=pay_date,
        payment_method=method,
        payment_reference=(
            str(payload.get("payment_reference")).strip()
            if payload.get("payment_reference")
            else None
        ),
        notes=(str(payload.get("notes")).strip() if payload.get("notes") else None),
        client_request_id=client_request_id,
        recorded_by=user.id,
    )
    try:
        payment.validate(session=db.session)
        db.session.add(payment)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_salary_payment",
            "Could not record salary payment due to duplicate request conflict.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        return json_error("database_error", "Database error recording salary payment.", 503)

    loaded = db.session.execute(
        db.select(StaffSalaryPayment)
        .options(selectinload(StaffSalaryPayment.branch), selectinload(StaffSalaryPayment.staff))
        .where(StaffSalaryPayment.id == payment.id)
    ).scalar_one()
    return (
        jsonify(
            {
                "message": "Salary payment recorded successfully.",
                "salary_payment": _serialize_salary_payment(loaded),
            }
        ),
        201,
    )


@team_bp.route("/summary", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_team_summary():
    """Return branch-scoped or company-wide headcount, attendance, and payroll expenditure summary."""
    user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    pay_period, pp_err = _parse_pay_period(request.args.get("pay_period"), default_current=True)
    if pp_err is not None:
        return pp_err

    scoped_branch_id = branch.id if branch is not None else None
    today_d = _current_ist_date()

    staff_stmt = db.select(BranchStaff).options(selectinload(BranchStaff.branch))
    pay_stmt = db.select(StaffSalaryPayment).where(StaffSalaryPayment.pay_period == pay_period)
    att_stmt = db.select(StaffAttendance).where(StaffAttendance.attendance_date == today_d)

    if scoped_branch_id is not None:
        staff_stmt = staff_stmt.where(BranchStaff.branch_id == scoped_branch_id)
        pay_stmt = pay_stmt.where(StaffSalaryPayment.branch_id == scoped_branch_id)
        att_stmt = att_stmt.where(StaffAttendance.branch_id == scoped_branch_id)

    staff_rows = db.session.execute(staff_stmt).scalars().all()
    pay_rows = db.session.execute(pay_stmt).scalars().all()
    att_rows = db.session.execute(att_stmt).scalars().all()

    paid_by_staff: dict[int, Decimal] = defaultdict(lambda: ZERO_MONEY)
    for p in pay_rows:
        paid_by_staff[p.staff_id] = (paid_by_staff[p.staff_id] + _to_money(p.amount)).quantize(CENT)

    active_staff = [s for s in staff_rows if s.is_active]
    inactive_staff = [s for s in staff_rows if not s.is_active]

    monthly_commitment = sum((_to_money(s.monthly_salary) for s in active_staff), ZERO_MONEY)
    total_disbursed = sum((_to_money(p.amount) for p in pay_rows), ZERO_MONEY)
    total_outstanding = sum(
        (
            max(ZERO_MONEY, (_to_money(s.monthly_salary) - paid_by_staff[s.id]).quantize(CENT))
            for s in active_staff
        ),
        ZERO_MONEY,
    )

    att_counts = {"present": 0, "absent": 0, "half_day": 0, "leave": 0}
    for att in att_rows:
        if att.status in att_counts:
            att_counts[att.status] += 1

    branch_breakdown = []
    if user.role == "owner":
        b_stmt = db.select(Branch).order_by(Branch.id.asc())
        if scoped_branch_id is not None:
            b_stmt = b_stmt.where(Branch.id == scoped_branch_id)
        for br in db.session.execute(b_stmt).scalars().all():
            b_staff = [s for s in active_staff if s.branch_id == br.id]
            b_paid = sum((_to_money(p.amount) for p in pay_rows if p.branch_id == br.id), ZERO_MONEY)
            b_comm = sum((_to_money(s.monthly_salary) for s in b_staff), ZERO_MONEY)
            b_out = sum(
                (
                    max(ZERO_MONEY, (_to_money(s.monthly_salary) - paid_by_staff[s.id]).quantize(CENT))
                    for s in b_staff
                ),
                ZERO_MONEY,
            )
            branch_breakdown.append(
                {
                    "branch_id": br.id,
                    "branch_code": br.code,
                    "branch_name": br.name,
                    "active_staff_count": len(b_staff),
                    "monthly_commitment": float(b_comm),
                    "salary_paid": float(b_paid),
                    "salary_outstanding": float(b_out),
                }
            )

    return (
        jsonify(
            {
                "pay_period": pay_period,
                "attendance_date": today_d.isoformat(),
                "currency": SUPPORTED_CURRENCY,
                "summary": {
                    "active_staff_count": len(active_staff),
                    "inactive_staff_count": len(inactive_staff),
                    "monthly_salary_commitment": float(monthly_commitment),
                    "salary_paid": float(total_disbursed),
                    "salary_outstanding": float(total_outstanding),
                    "attendance_today": att_counts,
                },
                "by_branch": branch_breakdown,
            }
        ),
        200,
    )

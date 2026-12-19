from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import re

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, roles_required
from app.extensions import db
from app.models import (
    EXPENSE_CATEGORIES,
    EXPENSE_PAYMENT_METHODS,
    Booking,
    Branch,
    Expense,
    Payment,
)
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_int,
    parse_pagination_params,
    parse_positive_decimal,
    resolve_authorized_branch,
)
from app.services.availability import (
    CENT,
    SUPPORTED_CURRENCY,
    ZERO_MONEY,
    compute_booking_balance,
)
from app.services.booking_service import PROPERTY_TIMEZONE

finance_bp = Blueprint("finance", __name__, url_prefix="/api/finance")

_PROPERTY_TZ = PROPERTY_TIMEZONE
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")


def _to_money(val) -> Decimal:
    return Decimal(str(val or "0")).quantize(CENT)


def _compute_margin(net_profit: Decimal, net_revenue: Decimal) -> float | None:
    if net_revenue <= ZERO_MONEY:
        return None
    return float(((net_profit / net_revenue) * Decimal("100")).quantize(CENT))


def _parse_optional_date(raw_val: str | None, field_name: str) -> tuple[date | None, tuple | None]:
    if raw_val is None or str(raw_val).strip() == "":
        return None, None
    if not isinstance(raw_val, str) or not _DATE_ONLY_RE.fullmatch(raw_val.strip()):
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date.",
            400,
        )
    try:
        return date.fromisoformat(raw_val.strip()), None
    except ValueError:
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date.",
            400,
        )


def _ist_date_to_utc_range(start_d: date | None, end_d: date | None) -> tuple[datetime | None, datetime | None]:
    start_utc = (
        datetime.combine(start_d, time.min, tzinfo=_PROPERTY_TZ).astimezone(timezone.utc)
        if start_d is not None
        else None
    )
    end_utc_excl = (
        datetime.combine(end_d + timedelta(days=1), time.min, tzinfo=_PROPERTY_TZ).astimezone(
            timezone.utc
        )
        if end_d is not None
        else None
    )
    return start_utc, end_utc_excl


def _payment_utc_ts(payment: Payment) -> datetime:
    dt = payment.paid_at or payment.created_at
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _serialize_finance_expense(exp: Expense) -> dict:
    return {
        "id": exp.id,
        "expense_name": exp.expense_name,
        "category": exp.category,
        "expense_type": exp.expense_type,
        "branch_id": exp.branch_id,
        "branch": (
            {
                "id": exp.branch.id,
                "code": exp.branch.code,
                "name": exp.branch.name,
                "city": exp.branch.city,
            }
            if exp.branch is not None
            else None
        ),
        "amount": float(_to_money(exp.amount)),
        "currency": SUPPORTED_CURRENCY,
        "expense_date": exp.expense_date.isoformat() if exp.expense_date else None,
        "description": exp.description,
        "vendor_name": exp.vendor_name,
        "payment_method": exp.payment_method,
        "notes": exp.notes,
        "client_request_id": exp.client_request_id,
        "created_by": exp.created_by,
        "creator": (
            {"id": exp.creator.id, "full_name": exp.creator.full_name}
            if exp.creator is not None
            else None
        ),
        "created_at": exp.created_at.isoformat() if exp.created_at else None,
        "updated_at": exp.updated_at.isoformat() if exp.updated_at else None,
    }


@finance_bp.route("/summary", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_finance_summary():
    """Return branch-scoped or company-wide daily/weekly/monthly income, collections, expenses, and P&L."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("finance_summary", user_id=user.id)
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

    start_date, start_err = _parse_optional_date(request.args.get("date_from"), "date_from")
    if start_err is not None:
        return start_err
    end_date, end_err = _parse_optional_date(request.args.get("date_to"), "date_to")
    if end_err is not None:
        return end_err
    if start_date is not None and end_date is not None and start_date > end_date:
        return json_error("validation_error", "date_from must be on or before date_to.", 400)

    scoped_branch_id = branch.id if branch is not None else None
    is_owner = user.role == "owner"

    now_ist = datetime.now(_PROPERTY_TZ)
    today_ist = now_ist.date()
    week_start_ist = today_ist - timedelta(days=6)
    month_start_ist = today_ist.replace(day=1)

    branch_stmt = db.select(Branch).order_by(Branch.id.asc())
    if scoped_branch_id is not None:
        branch_stmt = branch_stmt.where(Branch.id == scoped_branch_id)
    branches = db.session.execute(branch_stmt).scalars().all()

    pay_stmt = (
        db.select(Payment)
        .options(selectinload(Payment.booking))
        .order_by(Payment.created_at.desc(), Payment.id.desc())
    )
    if scoped_branch_id is not None:
        pay_stmt = pay_stmt.where(Payment.branch_id == scoped_branch_id)
    all_payments = db.session.execute(pay_stmt).scalars().all()

    exp_stmt = db.select(Expense).order_by(Expense.expense_date.desc(), Expense.id.desc())
    if scoped_branch_id is not None:
        exp_stmt = exp_stmt.where(
            Expense.expense_type == "branch",
            Expense.branch_id == scoped_branch_id,
        )
    elif not is_owner:
        # Defense-in-depth: never expose company_wide or other-branch expenses to non-owners
        exp_stmt = exp_stmt.where(Expense.branch_id == user.branch_id)
    all_expenses = db.session.execute(exp_stmt).scalars().all()

    start_utc, end_utc_excl = _ist_date_to_utc_range(start_date, end_date)

    # Aggregate period buckets (IST) across all branch records regardless of date filter
    def _empty_period() -> dict:
        return {
            "gross_revenue": ZERO_MONEY,
            "refunded_amount": ZERO_MONEY,
            "net_revenue": ZERO_MONEY,
            "expenses": ZERO_MONEY,
            "net_profit_loss": ZERO_MONEY,
            "payment_count": 0,
        }

    periods = {
        "daily": _empty_period(),
        "weekly": _empty_period(),
        "monthly": _empty_period(),
    }

    # Active window totals & payment channels
    gross_total = ZERO_MONEY
    refunded_total = ZERO_MONEY
    online_total = ZERO_MONEY
    cash_total = ZERO_MONEY
    upi_total = ZERO_MONEY
    card_total = ZERO_MONEY
    other_channel_total = ZERO_MONEY
    late_review_amount = ZERO_MONEY
    late_review_count = 0

    branch_buckets: dict[int, dict] = {
        b.id: {
            "branch_id": b.id,
            "branch_code": b.code,
            "branch_name": b.name,
            "city": b.city,
            "is_active": bool(b.is_active),
            "gross_revenue": ZERO_MONEY,
            "refunded_amount": ZERO_MONEY,
            "net_revenue": ZERO_MONEY,
            "branch_expenses": ZERO_MONEY,
            "payment_count": 0,
            "expense_count": 0,
        }
        for b in branches
    }

    for p in all_payments:
        if p.post_cancellation:
            if p.requires_investigation:
                late_review_amount = (late_review_amount + _to_money(p.amount)).quantize(CENT)
                late_review_count += 1
            continue
        if p.status not in _SUCCESSFUL_PAYMENT_STATUSES:
            continue

        amt = _to_money(p.amount)
        ref = _to_money(p.refunded_amount)
        net = (amt - ref).quantize(CENT)
        ts_utc = _payment_utc_ts(p)
        pay_date_ist = ts_utc.astimezone(_PROPERTY_TZ).date()

        for p_key, p_start in (
            ("daily", today_ist),
            ("weekly", week_start_ist),
            ("monthly", month_start_ist),
        ):
            if p_start <= pay_date_ist <= today_ist:
                periods[p_key]["gross_revenue"] = (periods[p_key]["gross_revenue"] + amt).quantize(CENT)
                periods[p_key]["refunded_amount"] = (periods[p_key]["refunded_amount"] + ref).quantize(CENT)
                periods[p_key]["net_revenue"] = (periods[p_key]["net_revenue"] + net).quantize(CENT)
                periods[p_key]["payment_count"] += 1

        # Filtered window check
        ts_created = p.created_at
        if ts_created.tzinfo is None:
            ts_created = ts_created.replace(tzinfo=timezone.utc)
        if start_utc is not None and ts_created < start_utc:
            continue
        if end_utc_excl is not None and ts_created >= end_utc_excl:
            continue

        gross_total = (gross_total + amt).quantize(CENT)
        refunded_total = (refunded_total + ref).quantize(CENT)

        booking_source = p.booking.booking_source if p.booking is not None else None
        if booking_source == "online":
            online_total = (online_total + net).quantize(CENT)
        if p.payment_method == "cash":
            cash_total = (cash_total + net).quantize(CENT)
        elif p.payment_method == "upi":
            upi_total = (upi_total + net).quantize(CENT)
        elif p.payment_method == "card":
            card_total = (card_total + net).quantize(CENT)
        else:
            other_channel_total = (other_channel_total + net).quantize(CENT)

        if p.branch_id in branch_buckets:
            row = branch_buckets[p.branch_id]
            row["gross_revenue"] = (row["gross_revenue"] + amt).quantize(CENT)
            row["refunded_amount"] = (row["refunded_amount"] + ref).quantize(CENT)
            row["net_revenue"] = (row["net_revenue"] + net).quantize(CENT)
            row["payment_count"] += 1

    branch_exp_total = ZERO_MONEY
    company_exp_total = ZERO_MONEY
    category_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    category_counts: dict[str, int] = defaultdict(int)

    for exp in all_expenses:
        amt = _to_money(exp.amount)
        for p_key, p_start in (
            ("daily", today_ist),
            ("weekly", week_start_ist),
            ("monthly", month_start_ist),
        ):
            if p_start <= exp.expense_date <= today_ist:
                periods[p_key]["expenses"] = (periods[p_key]["expenses"] + amt).quantize(CENT)

        if start_date is not None and exp.expense_date < start_date:
            continue
        if end_date is not None and exp.expense_date > end_date:
            continue

        category_totals[exp.category] = (category_totals[exp.category] + amt).quantize(CENT)
        category_counts[exp.category] += 1

        if exp.expense_type == "branch" and exp.branch_id is not None:
            branch_exp_total = (branch_exp_total + amt).quantize(CENT)
            if exp.branch_id in branch_buckets:
                row = branch_buckets[exp.branch_id]
                row["branch_expenses"] = (row["branch_expenses"] + amt).quantize(CENT)
                row["expense_count"] += 1
        elif exp.expense_type == "company_wide" and is_owner and scoped_branch_id is None:
            company_exp_total = (company_exp_total + amt).quantize(CENT)

    for p_key, bucket in periods.items():
        bucket["net_profit_loss"] = (bucket["net_revenue"] - bucket["expenses"]).quantize(CENT)

    net_revenue_total = (gross_total - refunded_total).quantize(CENT)
    total_expenses = (branch_exp_total + company_exp_total).quantize(CENT)
    net_profit_loss = (net_revenue_total - total_expenses).quantize(CENT)

    # Pending payments query for non-cancelled/non-no_show bookings in scope
    bk_stmt = (
        db.select(Booking)
        .options(selectinload(Booking.payments), selectinload(Booking.room))
        .where(Booking.status.in_(("pending", "confirmed", "checked_in", "checked_out")))
        .order_by(Booking.check_in_at.desc(), Booking.id.desc())
    )
    if scoped_branch_id is not None:
        bk_stmt = bk_stmt.where(Booking.branch_id == scoped_branch_id)
    active_bookings = db.session.execute(bk_stmt).scalars().all()

    pending_total = ZERO_MONEY
    pending_items: list[dict] = []
    for bk in active_bookings:
        b_total, paid_amt, _, outstanding = compute_booking_balance(bk, list(bk.payments or ()))
        if outstanding > ZERO_MONEY:
            pending_total = (pending_total + outstanding).quantize(CENT)
            if len(pending_items) < 15:
                pending_items.append(
                    {
                        "booking_id": bk.id,
                        "booking_reference": bk.booking_reference,
                        "branch_id": bk.branch_id,
                        "room_number": bk.room.room_number if bk.room else None,
                        "status": bk.status,
                        "booking_source": bk.booking_source,
                        "total_amount": float(b_total),
                        "paid_amount": float(paid_amt),
                        "outstanding_balance": float(outstanding),
                        "check_in_at": bk.check_in_at.isoformat() if bk.check_in_at else None,
                    }
                )

    branch_comparison = []
    for row in branch_buckets.values():
        b_net = row["net_revenue"]
        b_exp = row["branch_expenses"]
        b_profit = (b_net - b_exp).quantize(CENT)
        branch_comparison.append(
            {
                "branch_id": row["branch_id"],
                "branch_code": row["branch_code"],
                "branch_name": row["branch_name"],
                "city": row["city"],
                "is_active": row["is_active"],
                "gross_revenue": float(row["gross_revenue"]),
                "refunded_amount": float(row["refunded_amount"]),
                "net_revenue": float(b_net),
                "branch_expenses": float(b_exp),
                "net_profit_loss": float(b_profit),
                "profit_margin_percent": _compute_margin(b_profit, b_net),
                "payment_count": row["payment_count"],
                "expense_count": row["expense_count"],
            }
        )

    expense_by_category = sorted(
        (
            {
                "category": cat,
                "total_amount": float(total),
                "count": category_counts[cat],
            }
            for cat, total in category_totals.items()
        ),
        key=lambda item: (-item["total_amount"], item["category"]),
    )

    return (
        jsonify(
            {
                "currency": SUPPORTED_CURRENCY,
                "scope": {
                    "role": user.role,
                    "branch_id": scoped_branch_id,
                    "property_date": today_ist.isoformat(),
                    "date_from": start_date.isoformat() if start_date else None,
                    "date_to": end_date.isoformat() if end_date else None,
                },
                "periods": {
                    k: {
                        "gross_revenue": float(v["gross_revenue"]),
                        "refunded_amount": float(v["refunded_amount"]),
                        "net_revenue": float(v["net_revenue"]),
                        "expenses": float(v["expenses"]),
                        "net_profit_loss": float(v["net_profit_loss"]),
                        "payment_count": v["payment_count"],
                    }
                    for k, v in periods.items()
                },
                "collections": {
                    "online": float(online_total),
                    "cash": float(cash_total),
                    "upi": float(upi_total),
                    "card": float(card_total),
                    "other": float(other_channel_total),
                    "late_review_count": late_review_count,
                    "late_review_amount": float(late_review_amount),
                },
                "pending_payments": {
                    "count": len(
                        [
                            1
                            for bk in active_bookings
                            if compute_booking_balance(bk, list(bk.payments or ()))[3] > ZERO_MONEY
                        ]
                    ),
                    "total_amount": float(pending_total),
                    "items": pending_items,
                },
                "summary": {
                    "gross_revenue": float(gross_total),
                    "refunded_amount": float(refunded_total),
                    "net_revenue": float(net_revenue_total),
                    "branch_expenses": float(branch_exp_total),
                    "company_wide_expenses": float(company_exp_total) if is_owner else 0.0,
                    "total_expenses": float(total_expenses),
                    "net_profit_loss": float(net_profit_loss),
                    "profit_margin_percent": _compute_margin(net_profit_loss, net_revenue_total),
                },
                "expense_by_category": expense_by_category,
                "branch_comparison": branch_comparison,
            }
        ),
        200,
    )


@finance_bp.route("/expenses", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_finance_expenses():
    """List expenses scoped by caller role (branch_manager sees strictly own branch)."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("finance_expenses", user_id=user.id)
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

    raw_cat = request.args.get("category")
    category_filter = None
    if raw_cat is not None and raw_cat.strip():
        if raw_cat.strip() not in EXPENSE_CATEGORIES:
            return json_error(
                "validation_error",
                f"category must be one of: {', '.join(EXPENSE_CATEGORIES)}.",
                400,
            )
        category_filter = raw_cat.strip()

    start_date, start_err = _parse_optional_date(request.args.get("date_from"), "date_from")
    if start_err is not None:
        return start_err
    end_date, end_err = _parse_optional_date(request.args.get("date_to"), "date_to")
    if end_err is not None:
        return end_err

    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None and isinstance(raw_q, str):
        search_term = raw_q.strip()

    page, limit, page_err = parse_pagination_params(default_limit=25, max_limit=100)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .order_by(Expense.expense_date.desc(), Expense.id.desc())
    )
    if user.role == "branch_manager":
        stmt = stmt.where(
            Expense.expense_type == "branch",
            Expense.branch_id == user.branch_id,
        )
    elif branch is not None:
        stmt = stmt.where(
            Expense.expense_type == "branch",
            Expense.branch_id == branch.id,
        )

    if category_filter is not None:
        stmt = stmt.where(Expense.category == category_filter)
    if start_date is not None:
        stmt = stmt.where(Expense.expense_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(Expense.expense_date <= end_date)
    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                Expense.expense_name.ilike(pattern, escape="\\"),
                Expense.vendor_name.ilike(pattern, escape="\\"),
                Expense.notes.ilike(pattern, escape="\\"),
            )
        )

    items, pagination = paginate_select(stmt, page, limit)
    return (
        jsonify(
            {
                "expenses": [_serialize_finance_expense(item) for item in items],
                "categories": list(EXPENSE_CATEGORIES),
                "payment_methods": list(EXPENSE_PAYMENT_METHODS),
                "pagination": pagination,
            }
        ),
        200,
    )


@finance_bp.route("/expenses", methods=["POST"])
@roles_required("owner", "branch_manager")
def create_finance_expense():
    """Create a branch expense safely with duplicate-submission guard and strict branch isolation."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    raw_type = str(payload.get("expense_type") or "branch").strip()
    if user.role == "branch_manager" and raw_type != "branch":
        return json_error(
            "forbidden",
            "Branch managers can only record expenses for their assigned branch.",
            403,
        )
    if raw_type not in ("branch", "company_wide"):
        return json_error("validation_error", "expense_type must be 'branch' or 'company_wide'.", 400)

    if raw_type == "branch":
        branch, branch_err = resolve_authorized_branch(
            payload.get("branch_id"),
            user,
            required_for_owner=True,
        )
        if branch_err is not None:
            return branch_err
        target_branch_id = branch.id
    else:
        if payload.get("branch_id") is not None:
            return json_error(
                "validation_error",
                "Company-wide expenses cannot be assigned to a branch.",
                400,
            )
        target_branch_id = None

    raw_name = payload.get("expense_name")
    if not isinstance(raw_name, str) or not raw_name.strip():
        return json_error("validation_error", "expense_name is required.", 400)
    expense_name = raw_name.strip()

    raw_cat = payload.get("category")
    if not isinstance(raw_cat, str) or raw_cat.strip() not in EXPENSE_CATEGORIES:
        return json_error(
            "validation_error",
            f"category must be one of: {', '.join(EXPENSE_CATEGORIES)}.",
            400,
        )
    category = raw_cat.strip()

    amount, amt_err = parse_positive_decimal(payload.get("amount"), "amount")
    if amt_err is not None:
        return amt_err

    exp_date, date_err = _parse_optional_date(payload.get("expense_date"), "expense_date")
    if date_err is not None:
        return date_err
    if exp_date is None:
        return json_error("validation_error", "expense_date is required.", 400)

    raw_method = payload.get("payment_method")
    payment_method = None
    if raw_method is not None and str(raw_method).strip():
        cleaned_method = str(raw_method).strip()
        if cleaned_method not in EXPENSE_PAYMENT_METHODS:
            return json_error(
                "validation_error",
                f"payment_method must be one of: {', '.join(EXPENSE_PAYMENT_METHODS)}.",
                400,
            )
        payment_method = cleaned_method

    raw_client_req = payload.get("client_request_id")
    client_request_id = None
    if raw_client_req is not None and str(raw_client_req).strip():
        client_request_id = str(raw_client_req).strip()[:64]
        existing = db.session.execute(
            db.select(Expense)
            .options(selectinload(Expense.branch), selectinload(Expense.creator))
            .where(Expense.client_request_id == client_request_id)
        ).scalar_one_or_none()
        if existing is not None:
            if (
                existing.branch_id == target_branch_id
                and existing.expense_name == expense_name
                and _to_money(existing.amount) == amount
                and existing.expense_date == exp_date
            ):
                return (
                    jsonify(
                        {
                            "message": "Expense already recorded.",
                            "idempotent_replay": True,
                            "expense": _serialize_finance_expense(existing),
                        }
                    ),
                    200,
                )
            return json_error(
                "duplicate_expense",
                "An expense with this client_request_id already exists.",
                409,
            )

    expense = Expense(
        expense_name=expense_name,
        category=category,
        expense_type=raw_type,
        branch_id=target_branch_id,
        amount=amount,
        expense_date=exp_date,
        description=(str(payload.get("description")).strip() if payload.get("description") else None),
        vendor_name=(str(payload.get("vendor_name")).strip() if payload.get("vendor_name") else None),
        payment_method=payment_method,
        notes=(str(payload.get("notes")).strip() if payload.get("notes") else None),
        client_request_id=client_request_id,
        created_by=user.id,
    )
    try:
        expense.validate(session=db.session)
        db.session.add(expense)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return json_error("validation_error", str(exc), 400)
    except IntegrityError:
        db.session.rollback()
        return json_error(
            "duplicate_expense",
            "Could not create expense due to a duplicate request or constraint conflict.",
            409,
        )
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error creating branch finance expense")
        return json_error("database_error", "Database error creating expense.", 503)

    loaded = db.session.execute(
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .where(Expense.id == expense.id)
    ).scalar_one()
    return (
        jsonify(
            {
                "message": "Expense recorded successfully.",
                "expense": _serialize_finance_expense(loaded),
            }
        ),
        201,
    )

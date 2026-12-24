from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
import re

from flask import Blueprint, current_app, jsonify, request, send_file
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, owner_required
from app.extensions import db
from app.models import (
    EXPENSE_CATEGORIES,
    EXPENSE_PAYMENT_METHODS,
    EXPENSE_TYPES,
    Branch,
    Expense,
)
from app.routes.helpers import (
    escape_like_pattern,
    get_json_body,
    json_error,
    paginate_select,
    parse_bool,
    parse_int,
    parse_pagination_params,
    parse_positive_decimal,
)
from app.services.availability import CENT, SUPPORTED_CURRENCY, ZERO_MONEY
from app.services.expense_receipts import (
    delete_receipt_file,
    resolve_receipt_path,
    save_receipt_file,
)

expenses_bp = Blueprint("expenses", __name__, url_prefix="/api/expenses")

_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SORTABLE_FIELDS = ("expense_date", "amount", "created_at")
_SORT_DIRECTIONS = ("asc", "desc")


def _format_dt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _to_money_decimal(value) -> Decimal:
    return Decimal(str(value)).quantize(CENT)


def _serialize_expense(expense: Expense) -> dict:
    """Serialize an Expense safely without exposing internal paths or user secrets."""
    receipt = None
    if expense.receipt_storage_key and expense.receipt_filename:
        receipt = {
            "has_attachment": True,
            "filename": expense.receipt_filename,
            "mime_type": expense.receipt_mime_type,
            "size_bytes": expense.receipt_size_bytes,
            "download_url": f"/api/expenses/{expense.id}/receipt",
        }

    branch_summary = None
    if expense.branch is not None:
        branch_summary = {
            "id": expense.branch.id,
            "code": expense.branch.code,
            "name": expense.branch.name,
            "city": expense.branch.city,
        }

    creator_summary = None
    if expense.creator is not None:
        creator_summary = {
            "id": expense.creator.id,
            "full_name": expense.creator.full_name,
        }

    return {
        "id": expense.id,
        "expense_name": expense.expense_name,
        "category": expense.category,
        "expense_type": expense.expense_type,
        "branch_id": expense.branch_id,
        "branch": branch_summary,
        "amount": float(_to_money_decimal(expense.amount)),
        "currency": SUPPORTED_CURRENCY,
        "expense_date": expense.expense_date.isoformat() if expense.expense_date else None,
        "description": expense.description,
        "vendor_name": expense.vendor_name,
        "payment_method": expense.payment_method,
        "receipt": receipt,
        "notes": expense.notes,
        "created_by": expense.created_by,
        "creator": creator_summary,
        "created_at": _format_dt(expense.created_at),
        "updated_at": _format_dt(expense.updated_at),
    }


def _parse_expense_date(raw_value, field_name: str, *, required: bool = True):
    if raw_value is None or (isinstance(raw_value, str) and not raw_value.strip()):
        if required:
            return None, json_error("validation_error", f"{field_name} is required.", 400)
        return None, None
    if not isinstance(raw_value, str):
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date.",
            400,
        )
    cleaned = raw_value.strip()
    if not _DATE_ONLY_RE.fullmatch(cleaned):
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date.",
            400,
        )
    try:
        parsed = date.fromisoformat(cleaned)
    except ValueError:
        return None, json_error(
            "validation_error",
            f"{field_name} must be a valid YYYY-MM-DD date.",
            400,
        )
    return parsed, None


def _validate_optional_text(raw_value, field_name: str, *, max_length: int) -> tuple[str | None, tuple | None]:
    if raw_value is None:
        return None, None
    if not isinstance(raw_value, str):
        return None, json_error("validation_error", f"{field_name} must be a string.", 400)
    cleaned = raw_value.strip()
    if not cleaned:
        return None, None
    if len(cleaned) > max_length:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {max_length} characters.",
            400,
        )
    return cleaned, None


def _validate_category(raw_category, *, required: bool = True) -> tuple[str | None, tuple | None]:
    if raw_category is None or (isinstance(raw_category, str) and not raw_category.strip()):
        if required:
            return None, json_error("validation_error", "category is required.", 400)
        return None, None
    if not isinstance(raw_category, str):
        return None, json_error("validation_error", "category must be a string.", 400)
    cleaned = raw_category.strip()
    if cleaned not in EXPENSE_CATEGORIES:
        return None, json_error(
            "validation_error",
            f"category must be one of: {', '.join(EXPENSE_CATEGORIES)}.",
            400,
        )
    return cleaned, None


def _validate_expense_type(raw_type, *, required: bool = True) -> tuple[str | None, tuple | None]:
    if raw_type is None or (isinstance(raw_type, str) and not raw_type.strip()):
        if required:
            return None, json_error("validation_error", "expense_type is required.", 400)
        return None, None
    if not isinstance(raw_type, str):
        return None, json_error("validation_error", "expense_type must be a string.", 400)
    cleaned = raw_type.strip()
    if cleaned not in EXPENSE_TYPES:
        return None, json_error(
            "validation_error",
            "expense_type must be 'branch' or 'company_wide'.",
            400,
        )
    return cleaned, None


def _resolve_expense_branch(
    expense_type: str,
    raw_branch_id,
    *,
    allow_inactive: bool = False,
) -> tuple[Branch | None, tuple | None]:
    """Validate branch_id consistency for branch vs company_wide expenses."""
    if expense_type == "company_wide":
        if raw_branch_id is not None and str(raw_branch_id).strip() != "":
            return None, json_error(
                "validation_error",
                "Company-wide expenses cannot be assigned to a branch.",
                400,
            )
        return None, None

    branch_id, branch_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
    if branch_err is not None:
        return None, branch_err

    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return None, json_error("branch_not_found", "Target branch was not found.", 404)
    if not branch.is_active and not allow_inactive:
        return None, json_error("branch_inactive", "Target branch is inactive.", 400)
    return branch, None


def _extract_expense_request_data() -> tuple[dict | None, object | None, tuple | None]:
    """Extract fields and optional uploaded receipt from JSON or multipart/form-data."""
    if request.content_type and "multipart/form-data" in request.content_type.lower():
        data = {key: value for key, value in request.form.items()}
        receipt_file = request.files.get("receipt")
        return data, receipt_file, None

    payload, err = get_json_body()
    if err is not None:
        return None, None, err
    return payload, None, None


def _build_filtered_expense_stmt():
    """Parse common expense list/summary query filters and build base SQLAlchemy statement."""
    raw_q = request.args.get("q")
    search_term = ""
    if raw_q is not None:
        if not isinstance(raw_q, str):
            return None, None, json_error("validation_error", "q must be a string.", 400)
        search_term = raw_q.strip()
        if len(search_term) > 120:
            return None, None, json_error(
                "validation_error",
                "q must not exceed 120 characters.",
                400,
            )

    category, cat_err = _validate_category(request.args.get("category"), required=False)
    if cat_err is not None:
        return None, None, cat_err

    expense_type, type_err = _validate_expense_type(
        request.args.get("expense_type"),
        required=False,
    )
    if type_err is not None:
        return None, None, type_err

    branch_id, branch_err = parse_int(
        request.args.get("branch_id"),
        "branch_id",
        required=False,
        minimum=1,
    )
    if branch_err is not None:
        return None, None, branch_err

    payment_method, pm_err = _validate_optional_text(
        request.args.get("payment_method"),
        "payment_method",
        max_length=40,
    )
    if pm_err is not None:
        return None, None, pm_err

    date_from, from_err = _parse_expense_date(
        request.args.get("date_from"),
        "date_from",
        required=False,
    )
    if from_err is not None:
        return None, None, from_err

    date_to, to_err = _parse_expense_date(
        request.args.get("date_to"),
        "date_to",
        required=False,
    )
    if to_err is not None:
        return None, None, to_err

    if date_from is not None and date_to is not None and date_from > date_to:
        return None, None, json_error(
            "validation_error",
            "date_from must not be after date_to.",
            400,
        )

    stmt = (
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
    )

    if search_term:
        pattern = f"%{escape_like_pattern(search_term)}%"
        stmt = stmt.where(
            or_(
                Expense.expense_name.ilike(pattern, escape="\\"),
                Expense.vendor_name.ilike(pattern, escape="\\"),
            )
        )
    if category is not None:
        stmt = stmt.where(Expense.category == category)
    if expense_type is not None:
        stmt = stmt.where(Expense.expense_type == expense_type)
    if branch_id is not None:
        stmt = stmt.where(Expense.branch_id == branch_id)
    if payment_method is not None:
        stmt = stmt.where(Expense.payment_method == payment_method)
    if date_from is not None:
        stmt = stmt.where(Expense.expense_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(Expense.expense_date <= date_to)

    filters_meta = {
        "q": search_term or None,
        "category": category,
        "expense_type": expense_type,
        "branch_id": branch_id,
        "payment_method": payment_method,
        "date_from": date_from.isoformat() if date_from else None,
        "date_to": date_to.isoformat() if date_to else None,
    }
    return stmt, filters_meta, None


@expenses_bp.route("/categories", methods=["GET"])
@owner_required
def list_expense_categories():
    """Return predefined expense categories, types, and descriptive payment metadata."""
    return (
        jsonify(
            {
                "categories": list(EXPENSE_CATEGORIES),
                "expense_types": list(EXPENSE_TYPES),
                "payment_methods": list(EXPENSE_PAYMENT_METHODS),
            }
        ),
        200,
    )


@expenses_bp.route("", methods=["GET"])
@owner_required
def list_expenses():
    """List expenses for the Owner with filtering, sorting, and pagination."""
    stmt, _, filter_err = _build_filtered_expense_stmt()
    if filter_err is not None:
        return filter_err

    raw_sort_by = (request.args.get("sort_by") or "expense_date").strip()
    if raw_sort_by not in _SORTABLE_FIELDS:
        return json_error(
            "validation_error",
            f"sort_by must be one of: {', '.join(_SORTABLE_FIELDS)}.",
            400,
        )

    raw_sort_dir = (request.args.get("sort_dir") or "desc").strip().lower()
    if raw_sort_dir not in _SORT_DIRECTIONS:
        return json_error(
            "validation_error",
            "sort_dir must be 'asc' or 'desc'.",
            400,
        )

    sort_col = getattr(Expense, raw_sort_by)
    order_clause = sort_col.asc() if raw_sort_dir == "asc" else sort_col.desc()
    tie_breaker = Expense.id.asc() if raw_sort_dir == "asc" else Expense.id.desc()
    stmt = stmt.order_by(order_clause, tie_breaker)

    page, limit, page_err = parse_pagination_params(default_limit=20, max_limit=100)
    if page_err is not None:
        return page_err

    expenses, pagination = paginate_select(stmt, page, limit)
    return (
        jsonify(
            {
                "expenses": [_serialize_expense(exp) for exp in expenses],
                "pagination": pagination,
            }
        ),
        200,
    )


@expenses_bp.route("/summary", methods=["GET"])
@owner_required
def get_expense_summary():
    """Compute Owner-only expense totals and breakdowns strictly from saved records."""
    stmt, filters_meta, filter_err = _build_filtered_expense_stmt()
    if filter_err is not None:
        return filter_err

    expenses = db.session.execute(stmt).scalars().all()

    total_expenses = ZERO_MONEY
    branch_total = ZERO_MONEY
    company_wide_total = ZERO_MONEY
    branch_count = 0
    company_wide_count = 0

    category_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    category_counts: dict[str, int] = defaultdict(int)

    branch_totals: dict[int, Decimal] = defaultdict(lambda: ZERO_MONEY)
    branch_counts: dict[int, int] = defaultdict(int)
    branch_meta: dict[int, dict] = {}

    monthly_branch_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_company_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_counts: dict[str, int] = defaultdict(int)
    monthly_category_totals: dict[str, dict[str, Decimal]] = defaultdict(
        lambda: defaultdict(lambda: ZERO_MONEY)
    )
    payment_method_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    payment_method_counts: dict[str, int] = defaultdict(int)

    for exp in expenses:
        amt = _to_money_decimal(exp.amount)
        total_expenses = (total_expenses + amt).quantize(CENT)

        category_totals[exp.category] = (category_totals[exp.category] + amt).quantize(CENT)
        category_counts[exp.category] += 1

        pm_label = (exp.payment_method or "Unspecified").strip() or "Unspecified"
        payment_method_totals[pm_label] = (payment_method_totals[pm_label] + amt).quantize(CENT)
        payment_method_counts[pm_label] += 1

        month_key = exp.expense_date.strftime("%Y-%m")
        monthly_counts[month_key] += 1
        monthly_category_totals[month_key][exp.category] = (
            monthly_category_totals[month_key][exp.category] + amt
        ).quantize(CENT)

        if exp.expense_type == "branch":
            branch_total = (branch_total + amt).quantize(CENT)
            branch_count += 1
            monthly_branch_totals[month_key] = (
                monthly_branch_totals[month_key] + amt
            ).quantize(CENT)
            if exp.branch_id is not None:
                branch_totals[exp.branch_id] = (
                    branch_totals[exp.branch_id] + amt
                ).quantize(CENT)
                branch_counts[exp.branch_id] += 1
                if exp.branch_id not in branch_meta and exp.branch is not None:
                    branch_meta[exp.branch_id] = {
                        "branch_id": exp.branch.id,
                        "branch_code": exp.branch.code,
                        "branch_name": exp.branch.name,
                        "city": exp.branch.city,
                    }
        else:
            company_wide_total = (company_wide_total + amt).quantize(CENT)
            company_wide_count += 1
            monthly_company_totals[month_key] = (
                monthly_company_totals[month_key] + amt
            ).quantize(CENT)

    by_category = sorted(
        (
            {
                "category": cat,
                "total_amount": float(cat_total),
                "count": category_counts[cat],
            }
            for cat, cat_total in category_totals.items()
        ),
        key=lambda item: (-item["total_amount"], item["category"]),
    )

    by_branch = sorted(
        (
            {
                **branch_meta.get(
                    bid,
                    {
                        "branch_id": bid,
                        "branch_code": None,
                        "branch_name": f"Branch #{bid}",
                        "city": None,
                    },
                ),
                "total_amount": float(b_total),
                "count": branch_counts[bid],
            }
            for bid, b_total in branch_totals.items()
        ),
        key=lambda item: (-item["total_amount"], item["branch_name"] or ""),
    )

    monthly_trend = []
    monthly_category_matrix = []
    for month_key in sorted(monthly_counts.keys()):
        b_amt = monthly_branch_totals[month_key]
        c_amt = monthly_company_totals[month_key]
        m_total = (b_amt + c_amt).quantize(CENT)
        year_num, month_num = map(int, month_key.split("-"))
        month_label = date(year_num, month_num, 1).strftime("%b %Y")
        monthly_trend.append(
            {
                "month": month_key,
                "label": month_label,
                "branch_total": float(b_amt),
                "company_wide_total": float(c_amt),
                "total_amount": float(m_total),
                "count": monthly_counts[month_key],
            }
        )
        monthly_category_matrix.append(
            {
                "month": month_key,
                "label": month_label,
                "total_amount": float(m_total),
                "categories": {
                    cat: float(cat_amt)
                    for cat, cat_amt in sorted(monthly_category_totals[month_key].items())
                },
            }
        )

    by_payment_method = sorted(
        (
            {
                "payment_method": pm,
                "total_amount": float(pm_total),
                "count": payment_method_counts[pm],
            }
            for pm, pm_total in payment_method_totals.items()
        ),
        key=lambda item: (-item["total_amount"], item["payment_method"]),
    )

    if total_expenses > ZERO_MONEY:
        branch_pct = float(((branch_total / total_expenses) * Decimal("100")).quantize(CENT))
        company_pct = float((Decimal("100.00") - Decimal(str(branch_pct))).quantize(CENT))
    else:
        branch_pct = 0.0
        company_pct = 0.0

    avg_monthly = (
        float((total_expenses / Decimal(len(monthly_trend))).quantize(CENT))
        if monthly_trend
        else 0.0
    )

    return (
        jsonify(
            {
                "currency": SUPPORTED_CURRENCY,
                "filters": filters_meta,
                "total_expenses": float(total_expenses),
                "branch_expenses_total": float(branch_total),
                "company_wide_expenses_total": float(company_wide_total),
                "record_count": len(expenses),
                "branch_record_count": branch_count,
                "company_wide_record_count": company_wide_count,
                "by_category": by_category,
                "by_branch": by_branch,
                "by_payment_method": by_payment_method,
                "monthly_trend": monthly_trend,
                "monthly_category_matrix": monthly_category_matrix,
                "highlights": {
                    "average_monthly_expense": avg_monthly,
                    "highest_spending_category": by_category[0] if by_category else None,
                    "highest_spending_branch": by_branch[0] if by_branch else None,
                },
                "type_comparison": {
                    "branch_total": float(branch_total),
                    "company_wide_total": float(company_wide_total),
                    "branch_percentage": branch_pct,
                    "company_wide_percentage": company_pct,
                },
            }
        ),
        200,
    )


@expenses_bp.route("/<int:expense_id>", methods=["GET"])
@owner_required
def get_expense(expense_id: int):
    """Fetch a single expense record (Owner-only)."""
    expense = db.session.execute(
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .where(Expense.id == expense_id)
    ).scalar_one_or_none()
    if expense is None:
        return json_error("expense_not_found", "Expense record was not found.", 404)
    return jsonify({"expense": _serialize_expense(expense)}), 200


@expenses_bp.route("", methods=["POST"])
@owner_required
def create_expense():
    """Create a branch or company-wide expense record (Owner-only)."""
    current_user = get_current_user()
    payload, receipt_file, req_err = _extract_expense_request_data()
    if req_err is not None:
        return req_err

    raw_name = payload.get("expense_name")
    if not isinstance(raw_name, str) or not raw_name.strip():
        return json_error("validation_error", "expense_name is required.", 400)
    expense_name = raw_name.strip()
    if len(expense_name) > 160:
        return json_error(
            "validation_error",
            "expense_name must not exceed 160 characters.",
            400,
        )

    category, cat_err = _validate_category(payload.get("category"), required=True)
    if cat_err is not None:
        return cat_err

    expense_type, type_err = _validate_expense_type(payload.get("expense_type"), required=True)
    if type_err is not None:
        return type_err

    branch, branch_err = _resolve_expense_branch(
        expense_type,
        payload.get("branch_id"),
        allow_inactive=False,
    )
    if branch_err is not None:
        return branch_err

    amount, amount_err = parse_positive_decimal(payload.get("amount"), "amount")
    if amount_err is not None:
        return amount_err

    expense_date, date_err = _parse_expense_date(
        payload.get("expense_date"),
        "expense_date",
        required=True,
    )
    if date_err is not None:
        return date_err

    vendor_name, vendor_err = _validate_optional_text(
        payload.get("vendor_name"),
        "vendor_name",
        max_length=160,
    )
    if vendor_err is not None:
        return vendor_err

    payment_method, pm_err = _validate_optional_text(
        payload.get("payment_method"),
        "payment_method",
        max_length=40,
    )
    if pm_err is not None:
        return pm_err

    description, desc_err = _validate_optional_text(
        payload.get("description"),
        "description",
        max_length=2000,
    )
    if desc_err is not None:
        return desc_err

    notes, notes_err = _validate_optional_text(
        payload.get("notes"),
        "notes",
        max_length=2000,
    )
    if notes_err is not None:
        return notes_err

    receipt_meta = {}
    if receipt_file is not None and getattr(receipt_file, "filename", ""):
        saved_meta, receipt_err = save_receipt_file(receipt_file)
        if receipt_err is not None:
            return json_error(*receipt_err)
        receipt_meta = saved_meta

    expense = Expense(
        expense_name=expense_name,
        category=category,
        expense_type=expense_type,
        branch_id=branch.id if branch is not None else None,
        branch=branch,
        amount=amount,
        expense_date=expense_date,
        description=description,
        vendor_name=vendor_name,
        payment_method=payment_method,
        receipt_filename=receipt_meta.get("receipt_filename"),
        receipt_storage_key=receipt_meta.get("receipt_storage_key"),
        receipt_mime_type=receipt_meta.get("receipt_mime_type"),
        receipt_size_bytes=receipt_meta.get("receipt_size_bytes"),
        notes=notes,
        created_by=current_user.id,
        creator=current_user,
    )

    try:
        db.session.add(expense)
        db.session.commit()
    except (ValueError, IntegrityError, SQLAlchemyError) as exc:
        db.session.rollback()
        if receipt_meta.get("receipt_storage_key"):
            delete_receipt_file(receipt_meta["receipt_storage_key"])
        if isinstance(exc, ValueError):
            current_app.logger.warning("Validation error creating expense")
            return json_error("validation_error", "Provided expense details are invalid.", 400)
        current_app.logger.exception("Database error while creating expense")
        return json_error("database_error", "Unable to save expense record.", 503)

    return (
        jsonify(
            {
                "message": "Expense recorded successfully.",
                "expense": _serialize_expense(expense),
            }
        ),
        201,
    )


@expenses_bp.route("/<int:expense_id>", methods=["PATCH", "PUT"])
@owner_required
def update_expense(expense_id: int):
    """Update an existing expense record and optionally replace or remove its receipt."""
    expense = db.session.execute(
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .where(Expense.id == expense_id)
    ).scalar_one_or_none()
    if expense is None:
        return json_error("expense_not_found", "Expense record was not found.", 404)

    payload, receipt_file, req_err = _extract_expense_request_data()
    if req_err is not None:
        return req_err

    if "expense_name" in payload:
        raw_name = payload.get("expense_name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            return json_error("validation_error", "expense_name is required.", 400)
        cleaned_name = raw_name.strip()
        if len(cleaned_name) > 160:
            return json_error(
                "validation_error",
                "expense_name must not exceed 160 characters.",
                400,
            )
        expense.expense_name = cleaned_name

    if "category" in payload:
        category, cat_err = _validate_category(payload.get("category"), required=True)
        if cat_err is not None:
            return cat_err
        expense.category = category

    next_type = expense.expense_type
    if "expense_type" in payload:
        next_type, type_err = _validate_expense_type(payload.get("expense_type"), required=True)
        if type_err is not None:
            return type_err

    if "expense_type" in payload or "branch_id" in payload:
        if next_type == "company_wide":
            raw_bid = payload.get("branch_id")
            _, branch_err = _resolve_expense_branch("company_wide", raw_bid)
            if branch_err is not None:
                return branch_err
            expense.expense_type = "company_wide"
            expense.branch_id = None
            expense.branch = None
        else:
            raw_bid = payload.get("branch_id", expense.branch_id)
            branch, branch_err = _resolve_expense_branch(
                "branch",
                raw_bid,
                allow_inactive=True,
            )
            if branch_err is not None:
                return branch_err
            expense.expense_type = "branch"
            expense.branch_id = branch.id
            expense.branch = branch

    if "amount" in payload:
        amount, amount_err = parse_positive_decimal(payload.get("amount"), "amount")
        if amount_err is not None:
            return amount_err
        expense.amount = amount

    if "expense_date" in payload:
        expense_date, date_err = _parse_expense_date(
            payload.get("expense_date"),
            "expense_date",
            required=True,
        )
        if date_err is not None:
            return date_err
        expense.expense_date = expense_date

    if "vendor_name" in payload:
        vendor_name, vendor_err = _validate_optional_text(
            payload.get("vendor_name"),
            "vendor_name",
            max_length=160,
        )
        if vendor_err is not None:
            return vendor_err
        expense.vendor_name = vendor_name

    if "payment_method" in payload:
        payment_method, pm_err = _validate_optional_text(
            payload.get("payment_method"),
            "payment_method",
            max_length=40,
        )
        if pm_err is not None:
            return pm_err
        expense.payment_method = payment_method

    if "description" in payload:
        description, desc_err = _validate_optional_text(
            payload.get("description"),
            "description",
            max_length=2000,
        )
        if desc_err is not None:
            return desc_err
        expense.description = description

    if "notes" in payload:
        notes, notes_err = _validate_optional_text(
            payload.get("notes"),
            "notes",
            max_length=2000,
        )
        if notes_err is not None:
            return notes_err

    remove_receipt = False
    if "remove_receipt" in payload and payload.get("remove_receipt") not in (None, ""):
        remove_receipt, rem_err = parse_bool(
            payload.get("remove_receipt"),
            "remove_receipt",
            allow_null=False,
        )
        if rem_err is not None:
            return rem_err

    old_storage_key = expense.receipt_storage_key
    new_storage_key = None

    if receipt_file is not None and getattr(receipt_file, "filename", ""):
        saved_meta, receipt_err = save_receipt_file(receipt_file)
        if receipt_err is not None:
            return json_error(*receipt_err)
        new_storage_key = saved_meta["receipt_storage_key"]
        expense.receipt_filename = saved_meta["receipt_filename"]
        expense.receipt_storage_key = new_storage_key
        expense.receipt_mime_type = saved_meta["receipt_mime_type"]
        expense.receipt_size_bytes = saved_meta["receipt_size_bytes"]
    elif remove_receipt:
        expense.receipt_filename = None
        expense.receipt_storage_key = None
        expense.receipt_mime_type = None
        expense.receipt_size_bytes = None

    try:
        db.session.commit()
    except (ValueError, IntegrityError, SQLAlchemyError) as exc:
        db.session.rollback()
        if new_storage_key:
            delete_receipt_file(new_storage_key)
        if isinstance(exc, ValueError):
            current_app.logger.warning("Validation error creating expense")
            return json_error("validation_error", "Provided expense details are invalid.", 400)
        current_app.logger.exception("Database error while updating expense %s", expense_id)
        return json_error("database_error", "Unable to update expense record.", 503)

    if old_storage_key and (new_storage_key or remove_receipt):
        delete_receipt_file(old_storage_key)

    return (
        jsonify(
            {
                "message": "Expense updated successfully.",
                "expense": _serialize_expense(expense),
            }
        ),
        200,
    )


@expenses_bp.route("/<int:expense_id>", methods=["DELETE"])
@owner_required
def delete_expense(expense_id: int):
    """Delete an expense record and remove its stored receipt file if present."""
    expense = db.session.get(Expense, expense_id)
    if expense is None:
        return json_error("expense_not_found", "Expense record was not found.", 404)

    storage_key = expense.receipt_storage_key
    try:
        db.session.delete(expense)
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error while deleting expense %s", expense_id)
        return json_error("database_error", "Unable to delete expense record.", 503)

    if storage_key:
        delete_receipt_file(storage_key)

    return jsonify({"message": "Expense deleted successfully."}), 200


@expenses_bp.route("/<int:expense_id>/receipt", methods=["GET"])
@owner_required
def download_expense_receipt(expense_id: int):
    """Stream or download an expense receipt attachment (Owner-only)."""
    expense = db.session.get(Expense, expense_id)
    if expense is None:
        return json_error("expense_not_found", "Expense record was not found.", 404)

    if not expense.receipt_storage_key:
        return json_error("receipt_not_found", "This expense has no receipt attachment.", 404)

    receipt_path = resolve_receipt_path(expense.receipt_storage_key)
    if receipt_path is None:
        return json_error("receipt_not_found", "Receipt attachment file was not found.", 404)

    mime_type = (expense.receipt_mime_type or "application/octet-stream").strip().lower()
    is_pdf = mime_type == "application/pdf" or receipt_path.suffix.lower() == ".pdf"
    as_download = request.args.get("download", "").strip().lower() in ("1", "true", "yes")
    response = send_file(
        receipt_path,
        mimetype=mime_type,
        as_attachment=True if is_pdf else as_download,
        download_name=expense.receipt_filename or receipt_path.name,
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@expenses_bp.route("/<int:expense_id>/receipt", methods=["DELETE"])
@owner_required
def remove_expense_receipt(expense_id: int):
    """Remove the receipt attachment from an expense record (Owner-only)."""
    expense = db.session.execute(
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .where(Expense.id == expense_id)
    ).scalar_one_or_none()
    if expense is None:
        return json_error("expense_not_found", "Expense record was not found.", 404)

    if not expense.receipt_storage_key:
        return json_error("receipt_not_found", "This expense has no receipt attachment.", 404)

    old_key = expense.receipt_storage_key
    expense.receipt_filename = None
    expense.receipt_storage_key = None
    expense.receipt_mime_type = None
    expense.receipt_size_bytes = None

    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        return json_error("database_error", "Unable to remove receipt attachment.", 503)

    delete_receipt_file(old_key)
    return (
        jsonify(
            {
                "message": "Receipt attachment removed successfully.",
                "expense": _serialize_expense(expense),
            }
        ),
        200,
    )

from collections import defaultdict
import csv
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import io
import re

from flask import Blueprint, Response, jsonify, request
from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, owner_required
from app.extensions import db
from app.models import EXPENSE_CATEGORIES, Branch, Expense, Payment
from app.routes.helpers import enforce_operations_read_rate_limit, json_error, parse_int
from app.services.availability import CENT, SUPPORTED_CURRENCY, ZERO_MONEY
from app.services.booking_service import PROPERTY_TIMEZONE
from app.services.simple_pdf import build_tabular_pdf

reports_bp = Blueprint("reports", __name__, url_prefix="/api/reports")

_PROPERTY_TZ = PROPERTY_TIMEZONE
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")


def _to_money(val) -> Decimal:
    return Decimal(str(val or "0")).quantize(CENT)


def _parse_report_date(raw_val: str | None, field_name: str) -> tuple[date | None, tuple | None]:
    if raw_val is None or raw_val == "":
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


def _compute_margin(net_profit: Decimal, net_revenue: Decimal) -> float | None:
    if net_revenue <= ZERO_MONEY:
        return None
    return float(((net_profit / net_revenue) * Decimal("100")).quantize(CENT))


def _sanitize_csv_cell(value: object) -> str:
    text_val = "" if value is None else str(value)
    if text_val.startswith(("=", "+", "-", "@", "\t", "\r")):
        return f"'{text_val}"
    return text_val


def _build_profit_loss_report() -> tuple[dict | None, tuple | None]:
    start_date, start_err = _parse_report_date(request.args.get("date_from"), "date_from")
    if start_err is not None:
        return None, start_err

    end_date, end_err = _parse_report_date(request.args.get("date_to"), "date_to")
    if end_err is not None:
        return None, end_err

    if start_date is not None and end_date is not None and start_date > end_date:
        return None, json_error(
            "validation_error",
            "date_from must be on or before date_to.",
            400,
        )

    branch_id, branch_err = parse_int(
        request.args.get("branch_id"), "branch_id", required=False, minimum=1
    )
    if branch_err is not None:
        return None, branch_err

    scoped_branch = None
    if branch_id is not None:
        scoped_branch = db.session.get(Branch, branch_id)
        if scoped_branch is None:
            return None, json_error("branch_not_found", "Target branch was not found.", 404)

    # Convert IST YYYY-MM-DD bounds to UTC datetimes for Payment.created_at alignment
    start_utc = (
        datetime.combine(start_date, time.min, tzinfo=_PROPERTY_TZ).astimezone(timezone.utc)
        if start_date is not None
        else None
    )
    end_utc_excl = (
        datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=_PROPERTY_TZ).astimezone(
            timezone.utc
        )
        if end_date is not None
        else None
    )

    branch_stmt = db.select(Branch).order_by(Branch.id.asc())
    if branch_id is not None:
        branch_stmt = branch_stmt.where(Branch.id == branch_id)
    branches = db.session.execute(branch_stmt).scalars().all()

    pay_stmt = db.select(Payment).where(
        Payment.post_cancellation.is_(False),
        Payment.status.in_(_SUCCESSFUL_PAYMENT_STATUSES),
    )
    if branch_id is not None:
        pay_stmt = pay_stmt.where(Payment.branch_id == branch_id)
    if start_utc is not None:
        pay_stmt = pay_stmt.where(Payment.created_at >= start_utc)
    if end_utc_excl is not None:
        pay_stmt = pay_stmt.where(Payment.created_at < end_utc_excl)
    payments = db.session.execute(pay_stmt).scalars().all()

    exp_stmt = db.select(Expense)
    if branch_id is not None:
        exp_stmt = exp_stmt.where(
            Expense.expense_type == "branch",
            Expense.branch_id == branch_id,
        )
    if start_date is not None:
        exp_stmt = exp_stmt.where(Expense.expense_date >= start_date)
    if end_date is not None:
        exp_stmt = exp_stmt.where(Expense.expense_date <= end_date)
    expenses = db.session.execute(exp_stmt).scalars().all()

    branch_data: dict[int, dict] = {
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

    gross_total = ZERO_MONEY
    refunded_total = ZERO_MONEY
    monthly_gross: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_refunded: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_branch_exp: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_company_exp: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)

    for payment in payments:
        amt = _to_money(payment.amount)
        ref = _to_money(payment.refunded_amount)
        net = (amt - ref).quantize(CENT)

        gross_total = (gross_total + amt).quantize(CENT)
        refunded_total = (refunded_total + ref).quantize(CENT)

        created_at = payment.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        month_key = created_at.astimezone(_PROPERTY_TZ).strftime("%Y-%m")
        monthly_gross[month_key] = (monthly_gross[month_key] + amt).quantize(CENT)
        monthly_refunded[month_key] = (monthly_refunded[month_key] + ref).quantize(CENT)

        if payment.branch_id in branch_data:
            row = branch_data[payment.branch_id]
            row["gross_revenue"] = (row["gross_revenue"] + amt).quantize(CENT)
            row["refunded_amount"] = (row["refunded_amount"] + ref).quantize(CENT)
            row["net_revenue"] = (row["net_revenue"] + net).quantize(CENT)
            row["payment_count"] += 1

    net_revenue_total = (gross_total - refunded_total).quantize(CENT)

    branch_expenses_total = ZERO_MONEY
    company_expenses_total = ZERO_MONEY
    category_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    category_counts: dict[str, int] = defaultdict(int)

    for exp in expenses:
        amt = _to_money(exp.amount)
        month_key = exp.expense_date.strftime("%Y-%m")
        category_totals[exp.category] = (category_totals[exp.category] + amt).quantize(CENT)
        category_counts[exp.category] += 1

        if exp.expense_type == "branch" and exp.branch_id is not None:
            branch_expenses_total = (branch_expenses_total + amt).quantize(CENT)
            monthly_branch_exp[month_key] = (monthly_branch_exp[month_key] + amt).quantize(CENT)
            if exp.branch_id in branch_data:
                row = branch_data[exp.branch_id]
                row["branch_expenses"] = (row["branch_expenses"] + amt).quantize(CENT)
                row["expense_count"] += 1
        elif exp.expense_type == "company_wide":
            company_expenses_total = (company_expenses_total + amt).quantize(CENT)
            monthly_company_exp[month_key] = (monthly_company_exp[month_key] + amt).quantize(CENT)

    total_expenses = (branch_expenses_total + company_expenses_total).quantize(CENT)
    net_profit_loss = (net_revenue_total - total_expenses).quantize(CENT)
    profit_margin_percent = _compute_margin(net_profit_loss, net_revenue_total)

    by_branch_list = []
    for row in branch_data.values():
        b_net_rev = row["net_revenue"]
        b_exp = row["branch_expenses"]
        b_profit = (b_net_rev - b_exp).quantize(CENT)
        by_branch_list.append(
            {
                "branch_id": row["branch_id"],
                "branch_code": row["branch_code"],
                "branch_name": row["branch_name"],
                "city": row["city"],
                "is_active": row["is_active"],
                "gross_revenue": float(row["gross_revenue"]),
                "refunded_amount": float(row["refunded_amount"]),
                "net_revenue": float(b_net_rev),
                "branch_expenses": float(b_exp),
                "net_profit_loss": float(b_profit),
                "profit_margin_percent": _compute_margin(b_profit, b_net_rev),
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

    all_months = sorted(
        set(monthly_gross.keys())
        | set(monthly_refunded.keys())
        | set(monthly_branch_exp.keys())
        | set(monthly_company_exp.keys())
    )
    monthly_trend = []
    for month_key in all_months:
        m_gross = monthly_gross[month_key]
        m_ref = monthly_refunded[month_key]
        m_rev = (m_gross - m_ref).quantize(CENT)
        m_b_exp = monthly_branch_exp[month_key]
        m_c_exp = monthly_company_exp[month_key]
        m_tot_exp = (m_b_exp + m_c_exp).quantize(CENT)
        m_profit = (m_rev - m_tot_exp).quantize(CENT)
        year_num, month_num = map(int, month_key.split("-"))
        month_label = date(year_num, month_num, 1).strftime("%b %Y")
        monthly_trend.append(
            {
                "month": month_key,
                "label": month_label,
                "gross_revenue": float(m_gross),
                "refunded_amount": float(m_ref),
                "net_revenue": float(m_rev),
                "branch_expenses": float(m_b_exp),
                "company_wide_expenses": float(m_c_exp),
                "total_expenses": float(m_tot_exp),
                "net_profit_loss": float(m_profit),
                "profit_margin_percent": _compute_margin(m_profit, m_rev),
            }
        )

    return (
        {
            "currency": SUPPORTED_CURRENCY,
            "scope": "branch" if branch_id is not None else "company_wide",
            "filters": {
                "date_from": start_date.isoformat() if start_date else None,
                "date_to": end_date.isoformat() if end_date else None,
                "branch_id": branch_id,
                "branch_name": scoped_branch.name if scoped_branch else None,
            },
            "summary": {
                "gross_revenue": float(gross_total),
                "total_refunded": float(refunded_total),
                "net_revenue": float(net_revenue_total),
                "branch_expenses_total": float(branch_expenses_total),
                "company_wide_expenses_total": float(company_expenses_total),
                "total_expenses": float(total_expenses),
                "net_profit_loss": float(net_profit_loss),
                "profit_margin_percent": profit_margin_percent,
                "is_profitable": net_profit_loss >= ZERO_MONEY,
                "payment_count": len(payments),
                "expense_count": len(expenses),
                "has_reliable_revenue": bool(len(payments) > 0 and net_revenue_total > ZERO_MONEY),
                "revenue_status_note": (
                    "Calculated from collected retained payments and recorded expenses for the selected period."
                    if (len(payments) > 0 and net_revenue_total > ZERO_MONEY)
                    else "Reliable collected revenue records are required for this reporting period before Net Profit & Loss can be determined."
                ),
                "company_wide_expenses_excluded_for_branch_scope": branch_id is not None,
            },
            "by_branch": by_branch_list,
            "expense_by_category": expense_by_category,
            "monthly_trend": monthly_trend,
            "definitions": {
                "net_revenue": (
                    "Retained collections (amount minus refunded_amount) from completed, "
                    "partially_refunded, and refunded payments, excluding post-cancellation payments."
                ),
                "net_profit_loss": "net_revenue minus total_expenses (branch + company-wide).",
                "profit_margin_percent": (
                    "(net_profit_loss / net_revenue) * 100 when net_revenue > 0, else null."
                ),
            },
        },
        None,
    )


@reports_bp.route("/profit-loss", methods=["GET"])
@owner_required
def get_profit_loss_report():
    """Return Owner-only consolidated company and branch Profit & Loss report."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("profit_loss", user_id=user.id)
    if limit_err is not None:
        return limit_err

    report, err = _build_profit_loss_report()
    if err is not None:
        return err
    return jsonify(report), 200


@reports_bp.route("/profit-loss/export", methods=["GET"])
@owner_required
def export_profit_loss_report_csv():
    """Export Owner-only Profit & Loss report as a downloadable CSV file."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("profit_loss_export", user_id=user.id)
    if limit_err is not None:
        return limit_err

    report, err = _build_profit_loss_report()
    if err is not None:
        return err

    buf = io.StringIO()
    writer = csv.writer(buf)

    summary = report["summary"]
    filters = report["filters"]

    writer.writerow(["HotelHGrand Profit & Loss Report"])
    writer.writerow(["Currency", report["currency"]])
    writer.writerow(["Scope", report["scope"]])
    writer.writerow(["Date From", filters["date_from"] or "All"])
    writer.writerow(["Date To", filters["date_to"] or "All"])
    writer.writerow(["Branch", filters["branch_name"] or "All Branches (Company-Wide)"])
    writer.writerow([])

    writer.writerow(["Summary Metric", "Value"])
    writer.writerow(["Gross Revenue (INR)", f"{summary['gross_revenue']:.2f}"])
    writer.writerow(["Refunds (INR)", f"{summary['total_refunded']:.2f}"])
    writer.writerow(["Net Revenue (INR)", f"{summary['net_revenue']:.2f}"])
    writer.writerow(["Branch Expenses (INR)", f"{summary['branch_expenses_total']:.2f}"])
    writer.writerow(["Company-Wide Expenses (INR)", f"{summary['company_wide_expenses_total']:.2f}"])
    writer.writerow(["Total Expenses (INR)", f"{summary['total_expenses']:.2f}"])
    writer.writerow(["Net Profit / Loss (INR)", f"{summary['net_profit_loss']:.2f}"])
    writer.writerow(
        [
            "Profit Margin (%)",
            f"{summary['profit_margin_percent']:.2f}"
            if summary["profit_margin_percent"] is not None
            else "N/A",
        ]
    )
    writer.writerow([])

    writer.writerow(
        [
            "Branch Code",
            "Branch Name",
            "Status",
            "Gross Revenue (INR)",
            "Refunds (INR)",
            "Net Revenue (INR)",
            "Branch Expenses (INR)",
            "Net Profit / Loss (INR)",
            "Profit Margin (%)",
        ]
    )
    for row in report["by_branch"]:
        writer.writerow(
            [
                _sanitize_csv_cell(row["branch_code"]),
                _sanitize_csv_cell(row["branch_name"]),
                "Active" if row["is_active"] else "Inactive",
                f"{row['gross_revenue']:.2f}",
                f"{row['refunded_amount']:.2f}",
                f"{row['net_revenue']:.2f}",
                f"{row['branch_expenses']:.2f}",
                f"{row['net_profit_loss']:.2f}",
                f"{row['profit_margin_percent']:.2f}"
                if row["profit_margin_percent"] is not None
                else "N/A",
            ]
        )
    writer.writerow([])

    writer.writerow(["Expense Category", "Total Amount (INR)", "Records"])
    for item in report["expense_by_category"]:
        writer.writerow(
            [
                _sanitize_csv_cell(item["category"]),
                f"{item['total_amount']:.2f}",
                item["count"],
            ]
        )
    writer.writerow([])

    writer.writerow(
        [
            "Month",
            "Net Revenue (INR)",
            "Branch Expenses (INR)",
            "Company-Wide Expenses (INR)",
            "Total Expenses (INR)",
            "Net Profit / Loss (INR)",
            "Profit Margin (%)",
        ]
    )
    for m in report["monthly_trend"]:
        writer.writerow(
            [
                _sanitize_csv_cell(m["month"]),
                f"{m['net_revenue']:.2f}",
                f"{m['branch_expenses']:.2f}",
                f"{m['company_wide_expenses']:.2f}",
                f"{m['total_expenses']:.2f}",
                f"{m['net_profit_loss']:.2f}",
                f"{m['profit_margin_percent']:.2f}"
                if m["profit_margin_percent"] is not None
                else "N/A",
            ]
        )

    csv_content = buf.getvalue()
    resp = Response(csv_content, status=200, mimetype="text/csv; charset=utf-8")
    resp.headers["Content-Disposition"] = 'attachment; filename="hotelhgrand-profit-loss-report.csv"'
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


_EXPENSE_REPORT_TYPES = (
    "daily",
    "weekly",
    "monthly",
    "quarterly",
    "annual",
    "branch_wise",
    "category_wise",
    "company_wide",
)
_EXPENSE_REPORT_SCOPES = ("overall", "branch", "company_wide")


def _resolve_period_bounds(
    report_type: str,
    ref_date: date | None,
    explicit_from: date | None,
    explicit_to: date | None,
) -> tuple[date | None, date | None, str]:
    """Resolve effective reporting period bounds and human-readable label."""
    if explicit_from is not None or explicit_to is not None:
        from_lbl = explicit_from.isoformat() if explicit_from else "Beginning"
        to_lbl = explicit_to.isoformat() if explicit_to else "Present"
        return explicit_from, explicit_to, f"{from_lbl} to {to_lbl}"

    anchor = ref_date or datetime.now(_PROPERTY_TZ).date()
    if report_type == "daily":
        return anchor, anchor, anchor.strftime("%d %b %Y")
    if report_type == "weekly":
        start = anchor - timedelta(days=6)
        return start, anchor, f"{start.strftime('%d %b %Y')} - {anchor.strftime('%d %b %Y')}"
    if report_type == "monthly":
        start = anchor.replace(day=1)
        if start.month == 12:
            end = date(start.year + 1, 1, 1) - timedelta(days=1)
        else:
            end = date(start.year, start.month + 1, 1) - timedelta(days=1)
        return start, end, start.strftime("%B %Y")
    if report_type == "quarterly":
        q_idx = (anchor.month - 1) // 3
        start_month = q_idx * 3 + 1
        start = date(anchor.year, start_month, 1)
        end_month = start_month + 2
        if end_month == 12:
            end = date(anchor.year, 12, 31)
        else:
            end = date(anchor.year, end_month + 1, 1) - timedelta(days=1)
        return start, end, f"Q{q_idx + 1} {anchor.year} ({start.strftime('%b')}-{end.strftime('%b')})"
    if report_type == "annual":
        start = date(anchor.year, 1, 1)
        end = date(anchor.year, 12, 31)
        return start, end, f"Annual {anchor.year}"
    return None, None, "All Recorded Periods"


def _build_structured_expense_report() -> tuple[dict | None, tuple | None]:
    """Compile Owner-only structured financial & expense report strictly from saved DB records."""
    report_type = (request.args.get("report_type") or "monthly").strip().lower()
    if report_type not in _EXPENSE_REPORT_TYPES:
        return None, json_error(
            "validation_error",
            f"report_type must be one of: {', '.join(_EXPENSE_REPORT_TYPES)}.",
            400,
        )

    scope = (request.args.get("scope") or "overall").strip().lower()
    if scope not in _EXPENSE_REPORT_SCOPES:
        return None, json_error(
            "validation_error",
            f"scope must be one of: {', '.join(_EXPENSE_REPORT_SCOPES)}.",
            400,
        )

    if report_type == "company_wide":
        scope = "company_wide"

    branch_id, branch_err = parse_int(
        request.args.get("branch_id"), "branch_id", required=False, minimum=1
    )
    if branch_err is not None:
        return None, branch_err

    scoped_branch = None
    if branch_id is not None:
        scoped_branch = db.session.get(Branch, branch_id)
        if scoped_branch is None:
            return None, json_error("branch_not_found", "Target branch was not found.", 404)
        if scope == "overall":
            scope = "branch"

    raw_cat = (request.args.get("category") or "").strip()
    if raw_cat and raw_cat not in EXPENSE_CATEGORIES:
        return None, json_error(
            "validation_error",
            f"category must be one of: {', '.join(EXPENSE_CATEGORIES)}.",
            400,
        )

    raw_pm = (request.args.get("payment_method") or "").strip()
    if len(raw_pm) > 40:
        return None, json_error("validation_error", "payment_method must not exceed 40 characters.", 400)

    explicit_from, from_err = _parse_report_date(request.args.get("date_from"), "date_from")
    if from_err is not None:
        return None, from_err
    explicit_to, to_err = _parse_report_date(request.args.get("date_to"), "date_to")
    if to_err is not None:
        return None, to_err
    if explicit_from is not None and explicit_to is not None and explicit_from > explicit_to:
        return None, json_error("validation_error", "date_from must be on or before date_to.", 400)

    ref_date, ref_err = _parse_report_date(request.args.get("period_ref"), "period_ref")
    if ref_err is not None:
        return None, ref_err

    start_date, end_date, period_label = _resolve_period_bounds(
        report_type, ref_date, explicit_from, explicit_to
    )

    stmt = (
        db.select(Expense)
        .options(selectinload(Expense.branch), selectinload(Expense.creator))
        .order_by(Expense.expense_date.desc(), Expense.id.desc())
    )
    if scope == "company_wide":
        stmt = stmt.where(Expense.expense_type == "company_wide")
    elif scope == "branch":
        stmt = stmt.where(Expense.expense_type == "branch")
        if branch_id is not None:
            stmt = stmt.where(Expense.branch_id == branch_id)
    if raw_cat:
        stmt = stmt.where(Expense.category == raw_cat)
    if raw_pm:
        stmt = stmt.where(Expense.payment_method == raw_pm)
    if start_date is not None:
        stmt = stmt.where(Expense.expense_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(Expense.expense_date <= end_date)

    expenses = db.session.execute(stmt).scalars().all()

    total_amount = ZERO_MONEY
    branch_total = ZERO_MONEY
    company_total = ZERO_MONEY
    cat_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    cat_counts: dict[str, int] = defaultdict(int)
    pm_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    pm_counts: dict[str, int] = defaultdict(int)
    branch_totals: dict[int, Decimal] = defaultdict(lambda: ZERO_MONEY)
    branch_counts: dict[int, int] = defaultdict(int)
    branch_meta: dict[int, dict] = {}
    monthly_totals: dict[str, Decimal] = defaultdict(lambda: ZERO_MONEY)
    monthly_counts: dict[str, int] = defaultdict(int)

    serialized_rows = []
    for exp in expenses:
        amt = _to_money(exp.amount)
        total_amount = (total_amount + amt).quantize(CENT)
        cat_totals[exp.category] = (cat_totals[exp.category] + amt).quantize(CENT)
        cat_counts[exp.category] += 1
        pm = (exp.payment_method or "Unspecified").strip() or "Unspecified"
        pm_totals[pm] = (pm_totals[pm] + amt).quantize(CENT)
        pm_counts[pm] += 1
        m_key = exp.expense_date.strftime("%Y-%m")
        monthly_totals[m_key] = (monthly_totals[m_key] + amt).quantize(CENT)
        monthly_counts[m_key] += 1

        if exp.expense_type == "branch":
            branch_total = (branch_total + amt).quantize(CENT)
            if exp.branch_id is not None:
                branch_totals[exp.branch_id] = (branch_totals[exp.branch_id] + amt).quantize(CENT)
                branch_counts[exp.branch_id] += 1
                if exp.branch is not None and exp.branch_id not in branch_meta:
                    branch_meta[exp.branch_id] = {
                        "branch_id": exp.branch.id,
                        "branch_code": exp.branch.code,
                        "branch_name": exp.branch.name,
                    }
        else:
            company_total = (company_total + amt).quantize(CENT)

        serialized_rows.append(
            {
                "id": exp.id,
                "expense_name": exp.expense_name,
                "category": exp.category,
                "expense_type": exp.expense_type,
                "branch_name": exp.branch.name if exp.branch is not None else "Company-Wide",
                "amount": float(amt),
                "expense_date": exp.expense_date.isoformat(),
                "payment_method": pm,
                "vendor_name": exp.vendor_name,
            }
        )

    title_map = {
        "daily": "Daily Expense Report",
        "weekly": "Weekly Expense Report",
        "monthly": "Monthly Expense Report",
        "quarterly": "Quarterly Expense Report",
        "annual": "Annual Expense Report",
        "branch_wise": "Branch-Wise Financial Expense Report",
        "category_wise": "Category-Wise Expense Report",
        "company_wide": "Company-Wide Central Expense Report",
    }

    report = {
        "title": f"HotelHGrand {title_map[report_type]}",
        "report_type": report_type,
        "scope": scope,
        "scope_label": (
            scoped_branch.name
            if scoped_branch is not None
            else (
                "Company-Wide (Unallocated)"
                if scope == "company_wide"
                else ("All Branches (Branch-Only)" if scope == "branch" else "Consolidated Overall (All Branches + Company-Wide)")
            )
        ),
        "period_label": period_label,
        "date_from": start_date.isoformat() if start_date else None,
        "date_to": end_date.isoformat() if end_date else None,
        "currency": SUPPORTED_CURRENCY,
        "is_demo": False,
        "summary": {
            "total_expenses": float(total_amount),
            "branch_expenses_total": float(branch_total),
            "company_wide_expenses_total": float(company_total),
            "record_count": len(expenses),
        },
        "by_category": sorted(
            (
                {"category": k, "total_amount": float(v), "count": cat_counts[k]}
                for k, v in cat_totals.items()
            ),
            key=lambda r: (-r["total_amount"], r["category"]),
        ),
        "by_branch": sorted(
            (
                {
                    **branch_meta.get(bid, {"branch_id": bid, "branch_code": None, "branch_name": f"Branch #{bid}"}),
                    "total_amount": float(v),
                    "count": branch_counts[bid],
                }
                for bid, v in branch_totals.items()
            ),
            key=lambda r: (-r["total_amount"], r["branch_name"]),
        ),
        "by_payment_method": sorted(
            (
                {"payment_method": k, "total_amount": float(v), "count": pm_counts[k]}
                for k, v in pm_totals.items()
            ),
            key=lambda r: (-r["total_amount"], r["payment_method"]),
        ),
        "monthly_trend": [
            {"month": m, "total_amount": float(monthly_totals[m]), "count": monthly_counts[m]}
            for m in sorted(monthly_totals.keys())
        ],
        "transactions": serialized_rows,
    }
    return report, None


@reports_bp.route("/expenses", methods=["GET"])
@owner_required
def get_structured_expense_report():
    """Return Owner-only structured financial & expense report across requested period and scope."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("expense_report", user_id=user.id)
    if limit_err is not None:
        return limit_err

    report, err = _build_structured_expense_report()
    if err is not None:
        return err
    return jsonify(report), 200


@reports_bp.route("/expenses/export", methods=["GET"])
@owner_required
def export_structured_expense_report():
    """Export Owner-only structured expense report as Excel (.xlsx), PDF (.pdf), or CSV."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("expense_report_export", user_id=user.id)
    if limit_err is not None:
        return limit_err

    fmt = (request.args.get("format") or "xlsx").strip().lower()
    if fmt not in ("xlsx", "pdf", "csv"):
        return json_error("validation_error", "format must be 'xlsx', 'pdf', or 'csv'.", 400)

    report, err = _build_structured_expense_report()
    if err is not None:
        return err

    filename_base = f"hotelhgrand-{report['report_type']}-{report['scope']}-report"
    summary = report["summary"]

    if fmt == "xlsx":
        wb = Workbook()
        ws_sum = wb.active
        ws_sum.title = "Summary"
        ws_sum.append([report["title"]])
        ws_sum["A1"].font = Font(bold=True, size=14)
        ws_sum.append(["Scope", report["scope_label"]])
        ws_sum.append(["Reporting Period", report["period_label"]])
        ws_sum.append(["Currency", report["currency"]])
        ws_sum.append([])
        ws_sum.append(["Metric", "Amount (INR)"])
        ws_sum["A6"].font = Font(bold=True)
        ws_sum["B6"].font = Font(bold=True)
        ws_sum.append(["Total Expenses", summary["total_expenses"]])
        ws_sum.append(["Branch Expenses", summary["branch_expenses_total"]])
        ws_sum.append(["Company-Wide Expenses", summary["company_wide_expenses_total"]])
        ws_sum.append(["Total Transactions", summary["record_count"]])
        ws_sum.append([])
        ws_sum.append(["Category", "Transactions", "Amount (INR)"])
        for row in report["by_category"]:
            ws_sum.append([row["category"], row["count"], row["total_amount"]])
        ws_sum.append([])
        ws_sum.append(["Branch", "Transactions", "Amount (INR)"])
        for row in report["by_branch"]:
            ws_sum.append([row["branch_name"], row["count"], row["total_amount"]])

        ws_tx = wb.create_sheet("Transactions")
        tx_headers = ["Date", "Title", "Category", "Scope", "Branch", "Payment Method", "Vendor", "Amount (INR)"]
        ws_tx.append(tx_headers)
        for col_idx in range(1, len(tx_headers) + 1):
            ws_tx.cell(row=1, column=col_idx).font = Font(bold=True)
        for tx in report["transactions"]:
            ws_tx.append(
                [
                    tx["expense_date"],
                    tx["expense_name"],
                    tx["category"],
                    "Branch" if tx["expense_type"] == "branch" else "Company-Wide",
                    tx["branch_name"],
                    tx["payment_method"],
                    tx["vendor_name"] or "",
                    tx["amount"],
                ]
            )

        out_bytes = io.BytesIO()
        wb.save(out_bytes)
        resp = Response(
            out_bytes.getvalue(),
            status=200,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        resp.headers["Content-Disposition"] = f'attachment; filename="{filename_base}.xlsx"'
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp

    if fmt == "pdf":
        pdf_bytes = build_tabular_pdf(
            title=report["title"],
            subtitle_lines=[
                f"Scope: {report['scope_label']} | Period: {report['period_label']} | Currency: {report['currency']}",
                f"Total: INR {summary['total_expenses']:.2f} | Branch: INR {summary['branch_expenses_total']:.2f} | Company-Wide: INR {summary['company_wide_expenses_total']:.2f} | Records: {summary['record_count']}",
            ],
            sections=[
                (
                    "Category Breakdown",
                    ["Category", "Count", "Amount (INR)"],
                    [[r["category"], str(r["count"]), f"{r['total_amount']:.2f}"] for r in report["by_category"]]
                    or [["No category records", "0", "0.00"]],
                ),
                (
                    "Branch Breakdown",
                    ["Branch", "Count", "Amount (INR)"],
                    [[r["branch_name"], str(r["count"]), f"{r['total_amount']:.2f}"] for r in report["by_branch"]]
                    or [["No branch records in scope", "0", "0.00"]],
                ),
                (
                    "Expense Transactions",
                    ["Date", "Title", "Category", "Scope/Branch", "Method", "Amount (INR)"],
                    [
                        [
                            t["expense_date"],
                            t["expense_name"][:32],
                            t["category"][:18],
                            t["branch_name"][:18],
                            t["payment_method"][:12],
                            f"{t['amount']:.2f}",
                        ]
                        for t in report["transactions"]
                    ]
                    or [["-", "No transactions recorded", "-", "-", "-", "0.00"]],
                ),
            ],
        )
        resp = Response(pdf_bytes, status=200, mimetype="application/pdf")
        resp.headers["Content-Disposition"] = f'attachment; filename="{filename_base}.pdf"'
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([report["title"]])
    writer.writerow(["Scope", report["scope_label"]])
    writer.writerow(["Reporting Period", report["period_label"]])
    writer.writerow(["Total Expenses (INR)", f"{summary['total_expenses']:.2f}"])
    writer.writerow(["Branch Expenses (INR)", f"{summary['branch_expenses_total']:.2f}"])
    writer.writerow(["Company-Wide Expenses (INR)", f"{summary['company_wide_expenses_total']:.2f}"])
    writer.writerow([])
    writer.writerow(["Date", "Title", "Category", "Type", "Branch", "Payment Method", "Vendor", "Amount (INR)"])
    for tx in report["transactions"]:
        writer.writerow(
            [
                _sanitize_csv_cell(tx["expense_date"]),
                _sanitize_csv_cell(tx["expense_name"]),
                _sanitize_csv_cell(tx["category"]),
                _sanitize_csv_cell(tx["expense_type"]),
                _sanitize_csv_cell(tx["branch_name"]),
                _sanitize_csv_cell(tx["payment_method"]),
                _sanitize_csv_cell(tx["vendor_name"] or ""),
                f"{tx['amount']:.2f}",
            ]
        )
    resp = Response(buf.getvalue(), status=200, mimetype="text/csv; charset=utf-8")
    resp.headers["Content-Disposition"] = f'attachment; filename="{filename_base}.csv"'
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp

from collections import defaultdict
import csv
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import io
import re

from flask import Blueprint, Response, jsonify, request

from app.auth.decorators import get_current_user, owner_required
from app.extensions import db
from app.models import Branch, Expense, Payment
from app.routes.helpers import enforce_operations_read_rate_limit, json_error, parse_int
from app.services.availability import CENT, SUPPORTED_CURRENCY, ZERO_MONEY
from app.services.booking_service import PROPERTY_TIMEZONE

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

from datetime import date, datetime, time, timedelta, timezone
import re

from flask import Blueprint, jsonify, request
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, owner_required
from app.extensions import db
from app.models import (
    MAX_FEEDBACK_RATING,
    MIN_FEEDBACK_RATING,
    Booking,
    Branch,
    CustomerFeedback,
)
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    json_error,
    paginate_select,
    parse_int,
    parse_pagination_params,
)
from app.services.booking_service import PROPERTY_TIMEZONE

feedback_bp = Blueprint("feedback", __name__, url_prefix="/api/feedback")

_PROPERTY_TZ = PROPERTY_TIMEZONE
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _format_dt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_date_filter(raw_val: str | None, field_name: str) -> tuple[date | None, tuple | None]:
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


def _serialize_owner_feedback(item: CustomerFeedback) -> dict:
    booking = item.booking
    branch = item.branch
    guest_name = None
    if booking is not None:
        guest_name = booking.guest_name or (booking.customer.full_name if booking.customer else None)

    return {
        "id": item.id,
        "booking_id": item.booking_id,
        "booking_reference": booking.booking_reference if booking else None,
        "branch_id": item.branch_id,
        "branch": (
            {
                "id": branch.id,
                "name": branch.name,
                "code": branch.code,
                "city": branch.city,
            }
            if branch is not None
            else None
        ),
        "rating": item.rating,
        "comment": item.comment,
        "guest_name": guest_name,
        "check_in_at": _format_dt(booking.check_in_at) if booking else None,
        "check_out_at": _format_dt(booking.check_out_at) if booking else None,
        "created_at": _format_dt(item.created_at),
    }


def _build_filtered_feedback_query():
    branch_id, branch_err = parse_int(
        request.args.get("branch_id"), "branch_id", required=False, minimum=1
    )
    if branch_err is not None:
        return None, None, branch_err
    if branch_id is not None and db.session.get(Branch, branch_id) is None:
        return None, None, json_error("branch_not_found", "Target branch was not found.", 404)

    rating_filter, rating_err = parse_int(
        request.args.get("rating"),
        "rating",
        required=False,
        minimum=MIN_FEEDBACK_RATING,
        maximum=MAX_FEEDBACK_RATING,
    )
    if rating_err is not None:
        return None, None, rating_err

    date_from, from_err = _parse_date_filter(request.args.get("date_from"), "date_from")
    if from_err is not None:
        return None, None, from_err

    date_to, to_err = _parse_date_filter(request.args.get("date_to"), "date_to")
    if to_err is not None:
        return None, None, to_err

    if date_from is not None and date_to is not None and date_from > date_to:
        return None, None, json_error(
            "validation_error",
            "date_from must be on or before date_to.",
            400,
        )

    stmt = (
        db.select(CustomerFeedback)
        .options(
            selectinload(CustomerFeedback.branch),
            selectinload(CustomerFeedback.booking).selectinload(Booking.customer),
        )
        .order_by(CustomerFeedback.created_at.desc(), CustomerFeedback.id.desc())
    )
    if branch_id is not None:
        stmt = stmt.where(CustomerFeedback.branch_id == branch_id)
    if rating_filter is not None:
        stmt = stmt.where(CustomerFeedback.rating == rating_filter)
    if date_from is not None:
        start_utc = datetime.combine(date_from, time.min, tzinfo=_PROPERTY_TZ).astimezone(
            timezone.utc
        )
        stmt = stmt.where(CustomerFeedback.created_at >= start_utc)
    if date_to is not None:
        end_utc_excl = datetime.combine(
            date_to + timedelta(days=1), time.min, tzinfo=_PROPERTY_TZ
        ).astimezone(timezone.utc)
        stmt = stmt.where(CustomerFeedback.created_at < end_utc_excl)

    filters_meta = {
        "branch_id": branch_id,
        "rating": rating_filter,
        "date_from": date_from.isoformat() if date_from else None,
        "date_to": date_to.isoformat() if date_to else None,
    }
    return stmt, filters_meta, None


def _compute_feedback_summary(items: list[CustomerFeedback]) -> dict:
    total_count = len(items)
    distribution = {str(r): 0 for r in range(MIN_FEEDBACK_RATING, MAX_FEEDBACK_RATING + 1)}
    rating_sum = 0
    for item in items:
        rating_sum += int(item.rating)
        key = str(item.rating)
        if key in distribution:
            distribution[key] += 1

    average_rating = round(rating_sum / total_count, 2) if total_count > 0 else None
    return {
        "total_count": total_count,
        "average_rating": average_rating,
        "rating_distribution": distribution,
    }


@feedback_bp.route("", methods=["GET"])
@owner_required
def list_owner_feedback():
    """Owner-only paginated customer feedback list with branch, rating, and date filters."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("feedback", user_id=user.id)
    if limit_err is not None:
        return limit_err

    stmt, filters_meta, filter_err = _build_filtered_feedback_query()
    if filter_err is not None:
        return filter_err

    page, limit, pag_err = parse_pagination_params(default_limit=20, max_limit=100)
    if pag_err is not None:
        return pag_err

    all_matching = db.session.execute(stmt).scalars().all()
    summary = _compute_feedback_summary(all_matching)
    paged_items, pagination = paginate_select(stmt, page, limit)

    return (
        jsonify(
            {
                "feedback": [_serialize_owner_feedback(item) for item in paged_items],
                "pagination": pagination,
                "summary": summary,
                "filters": filters_meta,
            }
        ),
        200,
    )


@feedback_bp.route("/summary", methods=["GET"])
@owner_required
def get_owner_feedback_summary():
    """Owner-only customer feedback KPIs and recent entries."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("feedback_summary", user_id=user.id)
    if limit_err is not None:
        return limit_err

    stmt, filters_meta, filter_err = _build_filtered_feedback_query()
    if filter_err is not None:
        return filter_err

    items = db.session.execute(stmt).scalars().all()
    summary = _compute_feedback_summary(items)
    recent = [_serialize_owner_feedback(item) for item in items[:5]]
    return (
        jsonify(
            {
                **summary,
                "recent_feedback": recent,
                "filters": filters_meta,
            }
        ),
        200,
    )

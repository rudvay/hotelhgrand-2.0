from flask import Blueprint, jsonify, request
from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import (
    authorize_branch_access,
    get_current_user,
    roles_required,
)
from app.extensions import db
from app.models import NOTIFICATION_TYPES, Booking, DashboardNotification, Room
from app.models.base import utcnow
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    json_error,
    paginate_select,
    parse_optional_bool_query,
    parse_pagination_params,
    resolve_authorized_branch,
)

notifications_bp = Blueprint("notifications", __name__, url_prefix="/api/notifications")


def _format_dt(dt) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        from datetime import timezone

        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def serialize_notification(notification: DashboardNotification) -> dict:
    """Serialize a DashboardNotification with safe branch and booking metadata."""
    data = {
        "id": notification.id,
        "branch_id": notification.branch_id,
        "booking_id": notification.booking_id,
        "room_id": notification.room_id,
        "payment_id": notification.payment_id,
        "event_key": notification.event_key,
        "notification_type": notification.notification_type,
        "title": notification.title,
        "message": notification.message,
        "is_read": bool(notification.is_read),
        "read_at": _format_dt(notification.read_at),
        "read_by_user_id": notification.read_by_user_id,
        "created_at": _format_dt(notification.created_at),
        "updated_at": _format_dt(notification.updated_at),
    }
    if notification.branch is not None:
        data["branch"] = {
            "id": notification.branch.id,
            "name": notification.branch.name,
            "code": notification.branch.code,
            "city": notification.branch.city,
        }
    if notification.booking is not None:
        data["booking"] = {
            "id": notification.booking.id,
            "booking_reference": notification.booking.booking_reference,
            "status": notification.booking.status,
            "booking_type": notification.booking.booking_type,
            "booking_source": notification.booking.booking_source,
            "check_in_at": _format_dt(notification.booking.check_in_at),
            "check_out_at": _format_dt(notification.booking.check_out_at),
            "room_number": (
                notification.booking.room.room_number
                if notification.booking.room is not None
                else None
            ),
        }
    if notification.room is not None:
        data["room"] = {
            "id": notification.room.id,
            "room_number": notification.room.room_number,
            "floor": notification.room.floor,
            "status": notification.room.status,
            "is_active": bool(notification.room.is_active),
        }
    return data


def _count_unread_notifications(branch_id: int | None) -> int:
    stmt = db.select(func.count(DashboardNotification.id)).where(
        DashboardNotification.is_read.is_(False)
    )
    if branch_id is not None:
        stmt = stmt.where(DashboardNotification.branch_id == branch_id)
    return int(db.session.execute(stmt).scalar_one() or 0)


@notifications_bp.route("", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_notifications():
    """List persisted dashboard notifications scoped by owner or branch_manager access."""
    current_user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("notifications", user_id=current_user.id)
    if limit_err is not None:
        return limit_err
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        current_user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    is_read_filter, read_err = parse_optional_bool_query(request.args.get("is_read"), "is_read")
    if read_err is not None:
        return read_err

    raw_type = request.args.get("notification_type")
    notification_type_filter = None
    if raw_type is not None and raw_type != "":
        cleaned_type = raw_type.strip()
        if cleaned_type not in NOTIFICATION_TYPES:
            return json_error(
                "validation_error",
                f"notification_type must be one of: {', '.join(NOTIFICATION_TYPES)}.",
                400,
            )
        notification_type_filter = cleaned_type

    page, limit, page_err = parse_pagination_params(default_limit=20, max_limit=100)
    if page_err is not None:
        return page_err

    stmt = (
        db.select(DashboardNotification)
        .options(
            selectinload(DashboardNotification.branch),
            selectinload(DashboardNotification.room),
            selectinload(DashboardNotification.booking).selectinload(Booking.room),
        )
        .order_by(DashboardNotification.created_at.desc(), DashboardNotification.id.desc())
    )

    scoped_branch_id = branch.id if branch is not None else None
    if scoped_branch_id is not None:
        stmt = stmt.where(DashboardNotification.branch_id == scoped_branch_id)
    if is_read_filter is not None:
        stmt = stmt.where(DashboardNotification.is_read == is_read_filter)
    if notification_type_filter is not None:
        stmt = stmt.where(DashboardNotification.notification_type == notification_type_filter)

    items, pagination = paginate_select(stmt, page, limit)
    unread_count = _count_unread_notifications(scoped_branch_id)

    return (
        jsonify(
            {
                "notifications": [serialize_notification(n) for n in items],
                "unread_count": unread_count,
                "pagination": pagination,
            }
        ),
        200,
    )


@notifications_bp.route("/unread-count", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_unread_notification_count():
    """Return unread dashboard notification count within caller's branch scope."""
    current_user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("notifications_unread", user_id=current_user.id)
    if limit_err is not None:
        return limit_err
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        current_user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    scoped_branch_id = branch.id if branch is not None else None
    return (
        jsonify(
            {
                "unread_count": _count_unread_notifications(scoped_branch_id),
                "branch_id": scoped_branch_id,
            }
        ),
        200,
    )


@notifications_bp.route("/<int:notification_id>/read", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def mark_notification_read(notification_id: int):
    """Mark an individual dashboard notification as read within authorized branch scope."""
    current_user = get_current_user()
    notification = db.session.execute(
        db.select(DashboardNotification)
        .options(
            selectinload(DashboardNotification.branch),
            selectinload(DashboardNotification.room),
            selectinload(DashboardNotification.booking).selectinload(Booking.room),
        )
        .where(DashboardNotification.id == notification_id)
    ).scalar_one_or_none()

    if notification is None:
        return json_error("not_found", "Notification was not found.", 404)

    if not authorize_branch_access(notification.branch_id, current_user):
        return json_error("forbidden", "You do not have access to this notification.", 403)

    if not notification.is_read:
        notification.is_read = True
        notification.read_at = utcnow()
        notification.read_by_user_id = current_user.id
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            return json_error(
                "database_error",
                "Could not update notification state.",
                503,
            )

    return (
        jsonify(
            {
                "message": "Notification marked as read.",
                "notification": serialize_notification(notification),
            }
        ),
        200,
    )


@notifications_bp.route("/read-all", methods=["PATCH"])
@roles_required("owner", "branch_manager")
def mark_all_notifications_read():
    """Mark all unread notifications within authorized branch scope as read."""
    current_user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        current_user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    scoped_branch_id = branch.id if branch is not None else None
    now = utcnow()
    stmt = (
        db.update(DashboardNotification)
        .where(DashboardNotification.is_read.is_(False))
        .values(is_read=True, read_at=now, read_by_user_id=current_user.id)
    )
    if scoped_branch_id is not None:
        stmt = stmt.where(DashboardNotification.branch_id == scoped_branch_id)

    try:
        result = db.session.execute(stmt)
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        return json_error(
            "database_error",
            "Could not mark notifications as read.",
            503,
        )

    return (
        jsonify(
            {
                "message": "Notifications marked as read.",
                "marked_count": int(result.rowcount or 0),
                "unread_count": _count_unread_notifications(scoped_branch_id),
                "branch_id": scoped_branch_id,
            }
        ),
        200,
    )

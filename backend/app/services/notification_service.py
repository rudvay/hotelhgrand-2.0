from __future__ import annotations

import uuid

from app.extensions import db
from app.models import Booking, DashboardNotification, Payment, Room
from app.models.base import utcnow


def create_branch_notification_if_absent(
    *,
    branch_id: int,
    event_key: str,
    notification_type: str,
    title: str,
    message: str,
    booking_id: int | None = None,
    room_id: int | None = None,
    payment_id: int | None = None,
) -> DashboardNotification | None:
    """Create a branch-scoped DashboardNotification idempotently by event_key."""
    cleaned_key = str(event_key).strip()[:120]
    existing = db.session.execute(
        db.select(DashboardNotification.id).where(
            DashboardNotification.event_key == cleaned_key
        )
    ).scalar_one_or_none()
    if existing is not None:
        return None

    notif = DashboardNotification(
        branch_id=branch_id,
        booking_id=booking_id,
        room_id=room_id,
        payment_id=payment_id,
        event_key=cleaned_key,
        notification_type=notification_type,
        title=title.strip()[:160],
        message=message.strip()[:500],
        is_read=False,
    )
    db.session.add(notif)
    return notif


def notify_booking_created(booking: Booking, room: Room | None = None) -> DashboardNotification | None:
    """Notify branch manager when a staff or desk booking is created."""
    room_label = f"Room {room.room_number}" if room is not None else f"Room #{booking.room_id}"
    ac_label = "AC" if (room is not None and room.is_ac) else "Non-AC"
    source_label = booking.booking_source.replace("_", " ").title()
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        event_key=f"booking_created:{booking.id}",
        notification_type="booking_created",
        title=f"New {source_label} Booking - {booking.booking_reference}",
        message=(
            f"{source_label} {booking.booking_type.replace('_', '-')} booking "
            f"{booking.booking_reference} created for {room_label} ({ac_label})."
        ),
    )


def notify_booking_cancelled(booking: Booking) -> DashboardNotification | None:
    """Notify branch manager when a booking is cancelled."""
    reason_suffix = f" Reason: {booking.cancellation_reason}" if booking.cancellation_reason else ""
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        event_key=f"booking_cancelled:{booking.id}",
        notification_type="booking_cancelled",
        title=f"Booking Cancelled - {booking.booking_reference}",
        message=(
            f"Booking {booking.booking_reference} has been cancelled.{reason_suffix}"
        ),
    )


def notify_booking_checked_in(booking: Booking, room: Room | None = None) -> DashboardNotification | None:
    """Notify branch manager when a guest checks in."""
    room_label = f"Room {room.room_number}" if room is not None else f"Room #{booking.room_id}"
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        event_key=f"booking_checked_in:{booking.id}",
        notification_type="booking_checked_in",
        title=f"Guest Checked In - {booking.booking_reference}",
        message=f"Guest checked into {room_label} for booking {booking.booking_reference}.",
    )


def notify_booking_checked_out(booking: Booking, room: Room | None = None) -> DashboardNotification | None:
    """Notify branch manager when a guest checks out."""
    room_label = f"Room {room.room_number}" if room is not None else f"Room #{booking.room_id}"
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        event_key=f"booking_checked_out:{booking.id}",
        notification_type="booking_checked_out",
        title=f"Guest Checked Out - {booking.booking_reference}",
        message=(
            f"Guest checked out of {room_label} for booking {booking.booking_reference}. "
            f"Room status moved to cleaning."
        ),
    )


def notify_payment_succeeded(booking: Booking, payment: Payment) -> DashboardNotification | None:
    """Notify branch manager when a payment succeeds."""
    method_label = str(payment.payment_method or "payment").upper()
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        payment_id=payment.id,
        event_key=f"payment_succeeded:{payment.id}",
        notification_type="payment_succeeded",
        title=f"Payment Succeeded - {booking.booking_reference}",
        message=(
            f"Payment of INR {payment.amount} via {method_label} completed for booking "
            f"{booking.booking_reference}."
        ),
    )


def notify_payment_failed(
    booking: Booking,
    *,
    payment_id: int | None = None,
    attempt_reference: str | None = None,
    reason: str | None = None,
) -> DashboardNotification | None:
    """Notify branch manager when an online or recorded payment attempt fails."""
    if attempt_reference:
        event_key = f"payment_failed:attempt:{attempt_reference}"
    elif payment_id is not None:
        event_key = f"payment_failed:payment:{payment_id}"
    else:
        event_key = f"payment_failed:{booking.id}:{uuid.uuid4().hex[:10]}"

    reason_text = f" ({reason})" if reason else ""
    return create_branch_notification_if_absent(
        branch_id=booking.branch_id,
        booking_id=booking.id,
        room_id=booking.room_id,
        payment_id=payment_id,
        event_key=event_key,
        notification_type="payment_failed",
        title=f"Payment Failed - {booking.booking_reference}",
        message=f"Payment attempt failed for booking {booking.booking_reference}{reason_text}.",
    )


def notify_room_status_event(
    room: Room,
    *,
    previous_status: str | None,
    previous_is_active: bool | None,
) -> DashboardNotification | None:
    """Notify branch manager when a room transitions to maintenance or unavailable/inactive."""
    stamp = utcnow().strftime("%Y%m%d%H%M%S%f")
    notes_suffix = f" Notes: {room.notes}" if room.notes else ""
    became_inactive = previous_is_active is True and not bool(room.is_active)
    status_changed = room.status != previous_status

    if status_changed and room.status == "maintenance":
        return create_branch_notification_if_absent(
            branch_id=room.branch_id,
            room_id=room.id,
            event_key=f"maintenance_reported:{room.id}:{stamp}",
            notification_type="maintenance_reported",
            title=f"Maintenance Reported - Room {room.room_number}",
            message=f"Room {room.room_number} (Floor {room.floor}) marked under maintenance.{notes_suffix}",
        )

    if became_inactive or (status_changed and room.status == "out_of_service"):
        reason = "removed from active inventory" if became_inactive else "marked out of service"
        return create_branch_notification_if_absent(
            branch_id=room.branch_id,
            room_id=room.id,
            event_key=f"room_unavailable:{room.id}:{stamp}",
            notification_type="room_unavailable",
            title=f"Room Unavailable - Room {room.room_number}",
            message=f"Room {room.room_number} (Floor {room.floor}) was {reason}.{notes_suffix}",
        )

    return None

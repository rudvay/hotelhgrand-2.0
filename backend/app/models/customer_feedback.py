from sqlalchemy import CheckConstraint, Index, UniqueConstraint
from sqlalchemy.orm import validates

from app.extensions import db
from app.models.base import TimestampMixin, assert_same_branch, resolve_related_instance

MIN_FEEDBACK_RATING = 1
MAX_FEEDBACK_RATING = 5
MAX_FEEDBACK_COMMENT_LENGTH = 1000


class CustomerFeedback(TimestampMixin, db.Model):
    """Booking-linked guest feedback submitted once per completed stay."""

    __tablename__ = "customer_feedbacks"
    __table_args__ = (
        UniqueConstraint("booking_id", name="uq_customer_feedbacks_booking_id"),
        CheckConstraint(
            "rating >= 1 AND rating <= 5",
            name="ck_customer_feedbacks_rating_range",
        ),
        Index("ix_customer_feedbacks_branch_created", "branch_id", "created_at"),
        Index("ix_customer_feedbacks_rating_created", "rating", "created_at"),
    )

    id = db.Column(db.Integer, primary_key=True)
    booking_id = db.Column(
        db.Integer,
        db.ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=False,
    )
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    rating = db.Column(db.Integer, nullable=False)
    comment = db.Column(db.Text, nullable=True)

    booking = db.relationship(
        "Booking",
        foreign_keys=[booking_id],
        lazy="select",
    )
    branch = db.relationship(
        "Branch",
        foreign_keys=[branch_id],
        lazy="select",
    )

    @validates("comment")
    def _normalize_comment(self, key: str, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = str(value).strip()
        return cleaned or None

    def validate(self, session=None) -> None:
        """Validate rating bounds, comment length, and checked-out booking consistency."""
        from app.models.booking import Booking
        from app.models.branch import Branch

        if (
            self.rating is None
            or isinstance(self.rating, bool)
            or not isinstance(self.rating, int)
            or self.rating < MIN_FEEDBACK_RATING
            or self.rating > MAX_FEEDBACK_RATING
        ):
            raise ValueError(
                f"Feedback rating must be an integer between {MIN_FEEDBACK_RATING} and {MAX_FEEDBACK_RATING}."
            )

        if self.comment is not None and len(self.comment) > MAX_FEEDBACK_COMMENT_LENGTH:
            raise ValueError(
                f"Feedback comment must not exceed {MAX_FEEDBACK_COMMENT_LENGTH} characters."
            )

        booking_obj = resolve_related_instance(
            self, "booking", "booking_id", Booking, session=session
        )
        if booking_obj is None:
            raise ValueError("CustomerFeedback must reference an existing Booking.")
        if booking_obj.status != "checked_out":
            raise ValueError("CustomerFeedback can only be submitted for a checked_out booking.")

        branch_obj = resolve_related_instance(
            self, "branch", "branch_id", Branch, session=session
        )
        if branch_obj is None:
            raise ValueError("CustomerFeedback must reference an existing Branch.")

        assert_same_branch(self, booking_obj, "Booking")

    def __repr__(self) -> str:
        return (
            f"<CustomerFeedback id={self.id} booking_id={self.booking_id} "
            f"branch_id={self.branch_id} rating={self.rating}>"
        )

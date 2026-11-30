from sqlalchemy import CheckConstraint

from app.extensions import db
from app.models.base import utcnow


class TokenBlocklist(db.Model):
    """Stores revoked JWT identifiers (jti) for logout and refresh-token rotation."""

    __tablename__ = "token_blocklist"
    __table_args__ = (
        CheckConstraint(
            "token_type IN ('access', 'refresh')",
            name="ck_token_blocklist_type_valid",
        ),
    )

    id = db.Column(db.Integer, primary_key=True)
    jti = db.Column(db.String(36), nullable=False, unique=True, index=True)
    token_type = db.Column(db.String(16), nullable=False)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    expires_at = db.Column(db.DateTime(timezone=True), nullable=False, index=True)
    created_at = db.Column(db.DateTime(timezone=True), nullable=False, default=utcnow)

    user = db.relationship("User", foreign_keys=[user_id], lazy="select")

    def __repr__(self) -> str:
        return (
            f"<TokenBlocklist id={self.id} jti={self.jti!r} "
            f"token_type={self.token_type!r} user_id={self.user_id}>"
        )

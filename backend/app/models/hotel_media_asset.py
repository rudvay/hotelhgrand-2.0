import uuid

import sqlalchemy as sa

from app.extensions import db
from app.models.base import TimestampMixin

MEDIA_SLOT_TYPES = ("logo", "branch_photo", "ac_room", "non_ac_room", "gallery")
MEDIA_STORAGE_BACKENDS = ("cloudinary", "local")


class HotelMediaAsset(TimestampMixin, db.Model):
    __tablename__ = "hotel_media_assets"

    id = db.Column(db.Integer, primary_key=True)
    asset_uuid = db.Column(
        db.String(36),
        nullable=False,
        unique=True,
        index=True,
        default=lambda: str(uuid.uuid4()),
    )
    slot_type = db.Column(db.String(32), nullable=False, index=True)
    branch_id = db.Column(
        db.Integer,
        db.ForeignKey("branches.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    gallery_category = db.Column(db.String(20), nullable=True)
    title = db.Column(db.String(120), nullable=False, default="")
    alt = db.Column(db.String(240), nullable=False, default="")
    original_filename = db.Column(db.String(255), nullable=False, default="")
    public_id = db.Column(db.String(255), nullable=True, index=True)
    secure_url = db.Column(db.String(1024), nullable=True)
    resource_type = db.Column(db.String(32), nullable=False, default="image")
    mime_type = db.Column(db.String(64), nullable=False, default="image/jpeg")
    format = db.Column(db.String(20), nullable=False, default="")
    width = db.Column(db.Integer, nullable=True)
    height = db.Column(db.Integer, nullable=True)
    size_bytes = db.Column(db.Integer, nullable=False, default=0)
    storage_backend = db.Column(db.String(32), nullable=False, default="cloudinary")
    storage_key = db.Column(db.String(255), nullable=True)
    uploaded_by = db.Column(
        db.Integer,
        db.ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    is_active = db.Column(
        db.Boolean,
        nullable=False,
        default=True,
        server_default=sa.true(),
    )

    branch = db.relationship("Branch", lazy="joined")
    uploaded_by_user = db.relationship("User", foreign_keys=[uploaded_by], lazy="select")

    __table_args__ = (
        db.CheckConstraint(
            "slot_type IN ('logo', 'branch_photo', 'ac_room', 'non_ac_room', 'gallery')",
            name="ck_hotel_media_assets_slot_type_valid",
        ),
        db.CheckConstraint(
            "storage_backend IN ('cloudinary', 'local')",
            name="ck_hotel_media_assets_storage_backend_valid",
        ),
        db.Index(
            "ix_hotel_media_assets_slot_branch_active",
            "slot_type",
            "branch_id",
            "is_active",
        ),
    )

    def __repr__(self) -> str:
        return (
            f"<HotelMediaAsset id={self.id} uuid={self.asset_uuid} "
            f"slot={self.slot_type} backend={self.storage_backend}>"
        )

"""add cancellation actor and hotel_media_assets table

Revision ID: f1a9c3e72b80
Revises: d8b4f1a92e30
Create Date: 2026-12-23 17:15:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "f1a9c3e72b80"
down_revision = "d8b4f1a92e30"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("cancelled_by", sa.Integer(), nullable=True),
        )
        batch_op.add_column(
            sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        )
        batch_op.create_index(
            "ix_bookings_cancelled_by",
            ["cancelled_by"],
            unique=False,
        )
        batch_op.create_foreign_key(
            "fk_bookings_cancelled_by_users",
            "users",
            ["cancelled_by"],
            ["id"],
            ondelete="SET NULL",
        )

    op.create_table(
        "hotel_media_assets",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("asset_uuid", sa.String(length=36), nullable=False),
        sa.Column("slot_type", sa.String(length=32), nullable=False),
        sa.Column("branch_id", sa.Integer(), nullable=True),
        sa.Column("gallery_category", sa.String(length=20), nullable=True),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("alt", sa.String(length=240), nullable=False),
        sa.Column("original_filename", sa.String(length=255), nullable=False),
        sa.Column("public_id", sa.String(length=255), nullable=True),
        sa.Column("secure_url", sa.String(length=1024), nullable=True),
        sa.Column("resource_type", sa.String(length=32), nullable=False),
        sa.Column("mime_type", sa.String(length=64), nullable=False),
        sa.Column("format", sa.String(length=20), nullable=False),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("storage_backend", sa.String(length=32), nullable=False),
        sa.Column("storage_key", sa.String(length=255), nullable=True),
        sa.Column("uploaded_by", sa.Integer(), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "slot_type IN ('logo', 'branch_photo', 'ac_room', 'non_ac_room', 'gallery')",
            name="ck_hotel_media_assets_slot_type_valid",
        ),
        sa.CheckConstraint(
            "storage_backend IN ('cloudinary', 'local')",
            name="ck_hotel_media_assets_storage_backend_valid",
        ),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["uploaded_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("asset_uuid", name="uq_hotel_media_assets_asset_uuid"),
    )
    op.create_index(
        "ix_hotel_media_assets_asset_uuid",
        "hotel_media_assets",
        ["asset_uuid"],
        unique=True,
    )
    op.create_index(
        "ix_hotel_media_assets_slot_type",
        "hotel_media_assets",
        ["slot_type"],
        unique=False,
    )
    op.create_index(
        "ix_hotel_media_assets_branch_id",
        "hotel_media_assets",
        ["branch_id"],
        unique=False,
    )
    op.create_index(
        "ix_hotel_media_assets_public_id",
        "hotel_media_assets",
        ["public_id"],
        unique=False,
    )
    op.create_index(
        "ix_hotel_media_assets_uploaded_by",
        "hotel_media_assets",
        ["uploaded_by"],
        unique=False,
    )
    op.create_index(
        "ix_hotel_media_assets_slot_branch_active",
        "hotel_media_assets",
        ["slot_type", "branch_id", "is_active"],
        unique=False,
    )


def downgrade():
    op.drop_index("ix_hotel_media_assets_slot_branch_active", table_name="hotel_media_assets")
    op.drop_index("ix_hotel_media_assets_uploaded_by", table_name="hotel_media_assets")
    op.drop_index("ix_hotel_media_assets_public_id", table_name="hotel_media_assets")
    op.drop_index("ix_hotel_media_assets_branch_id", table_name="hotel_media_assets")
    op.drop_index("ix_hotel_media_assets_slot_type", table_name="hotel_media_assets")
    op.drop_index("ix_hotel_media_assets_asset_uuid", table_name="hotel_media_assets")
    op.drop_table("hotel_media_assets")

    with op.batch_alter_table("bookings", schema=None) as batch_op:
        batch_op.drop_constraint("fk_bookings_cancelled_by_users", type_="foreignkey")
        batch_op.drop_index("ix_bookings_cancelled_by")
        batch_op.drop_column("cancelled_at")
        batch_op.drop_column("cancelled_by")

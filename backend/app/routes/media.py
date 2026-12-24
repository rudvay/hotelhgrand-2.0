from flask import Blueprint, jsonify, request, send_file

from app.auth.decorators import get_current_user, roles_required
from app.extensions import db
from app.models import Branch
from app.routes.helpers import json_error, parse_int
from app.services.hotel_media_service import (
    BRANCH_SINGLE_SLOTS,
    GALLERY_CATEGORIES,
    SLOT_TYPES,
    delete_gallery_item,
    delete_media_slot,
    get_public_media_manifest,
    get_staff_media_overview,
    resolve_media_file_path,
    upload_media_asset,
)

media_bp = Blueprint("media", __name__, url_prefix="/api")


@media_bp.route("/public/media", methods=["GET"])
def public_media_manifest():
    """Return active public branding, branch room photos, and gallery images."""
    return jsonify({"media": get_public_media_manifest()}), 200


@media_bp.route("/public/media/files/<string:storage_key>", methods=["GET"])
def serve_public_media_file(storage_key: str):
    """Serve a validated uploaded hotel image safely without directory traversal."""
    path = resolve_media_file_path(storage_key)
    if path is None:
        return json_error("not_found", "Media file was not found.", 404)

    ext = path.suffix.lower()
    mime = (
        "image/png"
        if ext == ".png"
        else "image/webp"
        if ext == ".webp"
        else "image/jpeg"
    )
    response = send_file(path, mimetype=mime, as_attachment=False, conditional=True)
    response.headers.setdefault("Cache-Control", "public, max-age=3600")
    return response


@media_bp.route("/media", methods=["GET"])
@roles_required("owner", "branch_manager")
def get_media_management():
    """Return Owner company-wide or Branch Manager branch-scoped media overview."""
    current_user = get_current_user()
    branches = (
        db.session.execute(
            db.select(Branch)
            .where(Branch.is_active.is_(True))
            .order_by(Branch.id.asc())
        )
        .scalars()
        .all()
    )
    if current_user.role == "branch_manager" and current_user.branch_id is None:
        return json_error("forbidden", "Branch manager account is missing branch assignment.", 403)

    overview = get_staff_media_overview(
        user_role=current_user.role,
        user_branch_id=current_user.branch_id,
        branches=branches,
    )
    return jsonify({"media": overview}), 200


@media_bp.route("/media/upload", methods=["POST"])
@roles_required("owner", "branch_manager")
def upload_hotel_media():
    """Upload or replace a hotel branding, room, branch, or gallery image with strict RBAC."""
    current_user = get_current_user()
    is_owner = current_user.role == "owner"

    slot_type = (request.form.get("slot_type") or "").strip().lower()
    if slot_type not in SLOT_TYPES:
        return json_error(
            "validation_error",
            f"slot_type must be one of: {', '.join(SLOT_TYPES)}.",
            400,
        )

    if not is_owner:
        if current_user.branch_id is None:
            return json_error("forbidden", "Branch manager account is missing branch assignment.", 403)
        if slot_type == "logo":
            return json_error("forbidden", "Only the Owner can manage the company logo.", 403)
        if slot_type == "branch_photo":
            return json_error("forbidden", "Only the Owner can manage branch exterior photos.", 403)

    raw_branch_id = request.form.get("branch_id")
    parsed_branch_id: int | None = None
    if raw_branch_id is not None and str(raw_branch_id).strip() != "":
        parsed_branch_id, b_err = parse_int(raw_branch_id, "branch_id", required=True, minimum=1)
        if b_err is not None:
            return b_err

    if slot_type in BRANCH_SINGLE_SLOTS and parsed_branch_id is None:
        return json_error("validation_error", "branch_id is required for this photo slot.", 400)

    if not is_owner:
        if slot_type == "gallery" and parsed_branch_id is None:
            return json_error(
                "forbidden",
                "Branch managers can only upload gallery photos for their assigned branch.",
                403,
            )
        if parsed_branch_id != current_user.branch_id:
            return json_error(
                "forbidden",
                "You can only upload or modify photos for your assigned branch.",
                403,
            )

    if parsed_branch_id is not None:
        branch = db.session.get(Branch, parsed_branch_id)
        if branch is None or not branch.is_active:
            return json_error("branch_not_found", "Target active branch was not found.", 404)

    gallery_category = request.form.get("gallery_category")
    if gallery_category and gallery_category.strip().lower() not in GALLERY_CATEGORIES:
        return json_error(
            "validation_error",
            f"gallery_category must be one of: {', '.join(GALLERY_CATEGORIES)}.",
            400,
        )

    asset, upload_err = upload_media_asset(
        file_storage=request.files.get("file"),
        slot_type=slot_type,
        branch_id=parsed_branch_id,
        title=request.form.get("title"),
        alt=request.form.get("alt"),
        gallery_category=gallery_category,
        actor_user_id=current_user.id,
    )
    if upload_err is not None:
        code, msg, status = upload_err
        return json_error(code, msg, status)

    return jsonify({"message": "Image uploaded successfully.", "asset": asset}), 201


@media_bp.route("/media/slots/<string:slot_type>", methods=["DELETE"])
@roles_required("owner", "branch_manager")
def delete_hotel_media_slot(slot_type: str):
    """Delete a custom branding/branch/room photo override and revert to built-in default."""
    current_user = get_current_user()
    is_owner = current_user.role == "owner"
    clean_slot = slot_type.strip().lower()
    if clean_slot not in ("logo", *BRANCH_SINGLE_SLOTS):
        return json_error("validation_error", "Invalid media slot_type.", 400)

    if not is_owner:
        if current_user.branch_id is None:
            return json_error("forbidden", "Branch manager account is missing branch assignment.", 403)
        if clean_slot in ("logo", "branch_photo"):
            return json_error("forbidden", "Only the Owner can remove this media slot.", 403)

    branch_id: int | None = None
    if clean_slot in BRANCH_SINGLE_SLOTS:
        branch_id, b_err = parse_int(request.args.get("branch_id"), "branch_id", required=True, minimum=1)
        if b_err is not None:
            return b_err
        if not is_owner and branch_id != current_user.branch_id:
            return json_error("forbidden", "You can only modify media for your assigned branch.", 403)

    deleted = delete_media_slot(slot_type=clean_slot, branch_id=branch_id)
    if not deleted:
        return json_error("not_found", "No custom uploaded photo exists for this slot.", 404)
    return jsonify({"message": "Custom photo removed; default asset restored."}), 200


@media_bp.route("/media/gallery/<string:item_id>", methods=["DELETE"])
@roles_required("owner", "branch_manager")
def delete_hotel_gallery_photo(item_id: str):
    """Delete a custom gallery photo with strict Owner/Branch Manager RBAC."""
    current_user = get_current_user()
    allowed_branch_id = None if current_user.role == "owner" else current_user.branch_id
    if current_user.role == "branch_manager" and allowed_branch_id is None:
        return json_error("forbidden", "Branch manager account is missing branch assignment.", 403)

    deleted, forbidden = delete_gallery_item(
        item_id=item_id.strip(),
        allowed_branch_id=allowed_branch_id,
    )
    if forbidden:
        return json_error("forbidden", "You can only delete gallery photos for your assigned branch.", 403)
    if not deleted:
        return json_error("not_found", "Gallery photo was not found.", 404)
    return jsonify({"message": "Gallery photo deleted successfully."}), 200

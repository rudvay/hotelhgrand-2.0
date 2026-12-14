from datetime import datetime, timezone

from flask import Blueprint, current_app, jsonify, request
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import selectinload

from app.auth.decorators import get_current_user, roles_required
from app.extensions import db
from app.models import Branch, BranchPricingRule, PricingAuditLog, RoomCategory
from app.routes.helpers import (
    enforce_operations_read_rate_limit,
    get_json_body,
    json_error,
    paginate_select,
    parse_bool,
    parse_int,
    parse_optional_bool_query,
    parse_optional_non_negative_decimal,
    parse_pagination_params,
    parse_positive_decimal,
    resolve_authorized_branch,
    to_optional_money_float,
)
from app.services.availability import parse_utc_datetime

pricing_bp = Blueprint("pricing", __name__, url_prefix="/api/pricing")

MAX_DURATION_HOURS = 720
MAX_SPECIAL_NAME_LENGTH = 120
MAX_SPECIAL_INCLUSIONS_LENGTH = 255
MAX_AUDIT_REASON_LENGTH = 255


def _format_dt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc).isoformat()
    return dt.isoformat()


def _serialize_pricing_rule(rule: BranchPricingRule) -> dict:
    return {
        "id": rule.id,
        "branch_id": rule.branch_id,
        "branch_name": rule.branch.name if rule.branch is not None else None,
        "category_id": rule.category_id,
        "category_name": rule.category.name if rule.category is not None else None,
        "is_ac": bool(rule.is_ac),
        "ac_label": "AC" if rule.is_ac else "Non-AC",
        "duration_hours": rule.duration_hours,
        "package_price": to_optional_money_float(rule.package_price),
        "included_occupancy": rule.included_occupancy,
        "max_occupancy": rule.max_occupancy,
        "extra_person_fee": to_optional_money_float(rule.extra_person_fee),
        "weekday": rule.weekday,
        "is_special": rule.weekday is not None,
        "special_name": rule.special_name,
        "special_inclusions": rule.special_inclusions,
        "valid_from": _format_dt(rule.valid_from),
        "valid_until": _format_dt(rule.valid_until),
        "is_active": bool(rule.is_active),
        "created_by_user_id": rule.created_by_user_id,
        "updated_by_user_id": rule.updated_by_user_id,
        "created_at": _format_dt(rule.created_at),
        "updated_at": _format_dt(rule.updated_at),
    }


def _serialize_audit_log(entry: PricingAuditLog) -> dict:
    return {
        "id": entry.id,
        "pricing_rule_id": entry.pricing_rule_id,
        "branch_id": entry.branch_id,
        "branch_name": entry.branch.name if entry.branch is not None else None,
        "actor_user_id": entry.actor_user_id,
        "actor_name": entry.actor.full_name if entry.actor is not None else None,
        "action": entry.action,
        "previous_state": entry.previous_snapshot,
        "new_state": entry.new_snapshot,
        "reason": entry.change_note,
        "created_at": _format_dt(entry.created_at),
    }


def _parse_optional_string(
    raw_value, field_name: str, *, max_length: int
) -> tuple[str | None, tuple | None]:
    if raw_value is None:
        return None, None
    if not isinstance(raw_value, str):
        return None, json_error("validation_error", f"{field_name} must be a string.", 400)
    cleaned = raw_value.strip()
    if not cleaned:
        return None, None
    if len(cleaned) > max_length:
        return None, json_error(
            "validation_error",
            f"{field_name} must not exceed {max_length} characters.",
            400,
        )
    return cleaned, None


def _parse_optional_utc_datetime(raw_value, field_name: str) -> tuple[datetime | None, tuple | None]:
    if raw_value is None or (isinstance(raw_value, str) and not raw_value.strip()):
        return None, None
    return parse_utc_datetime(raw_value, field_name)


def _windows_overlap(
    start_a: datetime | None,
    end_a: datetime | None,
    start_b: datetime | None,
    end_b: datetime | None,
) -> bool:
    def _norm(dt: datetime | None) -> datetime | None:
        if dt is None:
            return None
        if dt.tzinfo is None or dt.utcoffset() is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)

    sa, ea = _norm(start_a), _norm(end_a)
    sb, eb = _norm(start_b), _norm(end_b)
    if ea is not None and sb is not None and ea <= sb:
        return False
    if eb is not None and sa is not None and eb <= sa:
        return False
    return True


def _find_overlapping_active_rule(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    duration_hours: int,
    weekday: int | None,
    valid_from: datetime | None,
    valid_until: datetime | None,
    exclude_rule_id: int | None = None,
) -> BranchPricingRule | None:
    stmt = db.select(BranchPricingRule).where(
        BranchPricingRule.branch_id == branch_id,
        BranchPricingRule.is_ac == is_ac,
        BranchPricingRule.duration_hours == duration_hours,
        BranchPricingRule.is_active.is_(True),
    )
    if category_id is None:
        stmt = stmt.where(BranchPricingRule.category_id.is_(None))
    else:
        stmt = stmt.where(BranchPricingRule.category_id == category_id)
    if weekday is None:
        stmt = stmt.where(BranchPricingRule.weekday.is_(None))
    else:
        stmt = stmt.where(BranchPricingRule.weekday == weekday)
    if exclude_rule_id is not None:
        stmt = stmt.where(BranchPricingRule.id != exclude_rule_id)

    for candidate in db.session.execute(stmt).scalars().all():
        if _windows_overlap(valid_from, valid_until, candidate.valid_from, candidate.valid_until):
            return candidate
    return None


@pricing_bp.route("/rules", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_pricing_rules():
    """List branch pricing rules scoped by branch access."""
    user = get_current_user()
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    is_ac_filter, ac_err = parse_optional_bool_query(request.args.get("is_ac"), "is_ac")
    if ac_err is not None:
        return ac_err

    is_active_filter, active_err = parse_optional_bool_query(
        request.args.get("is_active"), "is_active"
    )
    if active_err is not None:
        return active_err

    category_id, cat_err = parse_int(
        request.args.get("category_id"),
        "category_id",
        required=False,
        minimum=1,
    )
    if cat_err is not None:
        return cat_err

    weekday_filter, weekday_err = parse_int(
        request.args.get("weekday"),
        "weekday",
        required=False,
        minimum=0,
        maximum=6,
    )
    if weekday_err is not None:
        return weekday_err

    stmt = (
        db.select(BranchPricingRule)
        .options(
            selectinload(BranchPricingRule.branch),
            selectinload(BranchPricingRule.category),
        )
        .order_by(
            BranchPricingRule.branch_id.asc(),
            BranchPricingRule.category_id.asc(),
            BranchPricingRule.is_ac.desc(),
            BranchPricingRule.duration_hours.asc(),
            BranchPricingRule.weekday.asc(),
            BranchPricingRule.id.asc(),
        )
    )
    if branch is not None:
        stmt = stmt.where(BranchPricingRule.branch_id == branch.id)
    if is_ac_filter is not None:
        stmt = stmt.where(BranchPricingRule.is_ac == is_ac_filter)
    if is_active_filter is not None:
        stmt = stmt.where(BranchPricingRule.is_active == is_active_filter)
    if category_id is not None:
        stmt = stmt.where(BranchPricingRule.category_id == category_id)
    if weekday_filter is not None:
        stmt = stmt.where(BranchPricingRule.weekday == weekday_filter)

    rules = db.session.execute(stmt).scalars().all()
    return jsonify({"rules": [_serialize_pricing_rule(r) for r in rules]}), 200


@pricing_bp.route("/rules", methods=["POST"])
@roles_required("owner")
def create_pricing_rule():
    """Create a branch-specific pricing package or weekday special rule with audit logging."""
    user = get_current_user()
    payload, err = get_json_body()
    if err is not None:
        return err

    branch_id, branch_err = parse_int(
        payload.get("branch_id"), "branch_id", required=True, minimum=1
    )
    if branch_err is not None:
        return branch_err
    branch = db.session.get(Branch, branch_id)
    if branch is None:
        return json_error("branch_not_found", "Target branch was not found.", 404)
    if not branch.is_active:
        return json_error("branch_inactive", "Target branch is inactive.", 400)

    category_id = None
    if payload.get("category_id") is not None and payload.get("category_id") != "":
        category_id, cat_err = parse_int(
            payload.get("category_id"), "category_id", required=True, minimum=1
        )
        if cat_err is not None:
            return cat_err
        category = db.session.get(RoomCategory, category_id)
        if category is None:
            return json_error("category_not_found", "Target room category was not found.", 404)
        if category.branch_id != branch.id:
            return json_error(
                "branch_mismatch",
                "Room category does not belong to the selected branch.",
                400,
            )

    is_ac, ac_err = parse_bool(payload.get("is_ac"), "is_ac", allow_null=False)
    if ac_err is not None:
        return ac_err

    duration_hours, dur_err = parse_int(
        payload.get("duration_hours"),
        "duration_hours",
        required=True,
        minimum=1,
        maximum=MAX_DURATION_HOURS,
    )
    if dur_err is not None:
        return dur_err

    package_price, price_err = parse_positive_decimal(
        payload.get("package_price"), "package_price"
    )
    if price_err is not None:
        return price_err

    included_occupancy = 2
    if payload.get("included_occupancy") is not None and payload.get("included_occupancy") != "":
        included_occupancy, inc_err = parse_int(
            payload.get("included_occupancy"),
            "included_occupancy",
            required=True,
            minimum=1,
            maximum=50,
        )
        if inc_err is not None:
            return inc_err

    max_occupancy = None
    if payload.get("max_occupancy") is not None and payload.get("max_occupancy") != "":
        max_occupancy, max_err = parse_int(
            payload.get("max_occupancy"),
            "max_occupancy",
            required=True,
            minimum=included_occupancy,
            maximum=50,
        )
        if max_err is not None:
            return max_err

    extra_person_fee, extra_err = parse_optional_non_negative_decimal(
        payload.get("extra_person_fee"), "extra_person_fee"
    )
    if extra_err is not None:
        return extra_err

    weekday = None
    if payload.get("weekday") is not None and payload.get("weekday") != "":
        weekday, weekday_err = parse_int(
            payload.get("weekday"),
            "weekday",
            required=True,
            minimum=0,
            maximum=6,
        )
        if weekday_err is not None:
            return weekday_err

    special_name, sname_err = _parse_optional_string(
        payload.get("special_name"), "special_name", max_length=MAX_SPECIAL_NAME_LENGTH
    )
    if sname_err is not None:
        return sname_err

    special_inclusions, sinc_err = _parse_optional_string(
        payload.get("special_inclusions"),
        "special_inclusions",
        max_length=MAX_SPECIAL_INCLUSIONS_LENGTH,
    )
    if sinc_err is not None:
        return sinc_err

    valid_from, vf_err = _parse_optional_utc_datetime(payload.get("valid_from"), "valid_from")
    if vf_err is not None:
        return vf_err
    valid_until, vu_err = _parse_optional_utc_datetime(payload.get("valid_until"), "valid_until")
    if vu_err is not None:
        return vu_err
    if valid_from is not None and valid_until is not None and valid_until <= valid_from:
        return json_error("validation_error", "valid_until must be after valid_from.", 400)

    is_active = True
    if "is_active" in payload and payload.get("is_active") is not None:
        is_active, active_err = parse_bool(payload.get("is_active"), "is_active", allow_null=False)
        if active_err is not None:
            return active_err

    reason, reason_err = _parse_optional_string(
        payload.get("reason"), "reason", max_length=MAX_AUDIT_REASON_LENGTH
    )
    if reason_err is not None:
        return reason_err

    if is_active:
        conflict_rule = _find_overlapping_active_rule(
            branch_id=branch.id,
            category_id=category_id,
            is_ac=bool(is_ac),
            duration_hours=duration_hours,
            weekday=weekday,
            valid_from=valid_from,
            valid_until=valid_until,
        )
        if conflict_rule is not None:
            return json_error(
                "conflict",
                f"An overlapping active pricing rule (#{conflict_rule.id}) already exists for this branch, AC option, duration, and weekday.",
                409,
            )

    rule = BranchPricingRule(
        branch_id=branch.id,
        category_id=category_id,
        is_ac=bool(is_ac),
        duration_hours=duration_hours,
        package_price=package_price,
        included_occupancy=included_occupancy,
        max_occupancy=max_occupancy,
        extra_person_fee=extra_person_fee,
        weekday=weekday,
        special_name=special_name,
        special_inclusions=special_inclusions,
        valid_from=valid_from,
        valid_until=valid_until,
        is_active=bool(is_active),
        created_by_user_id=user.id,
        updated_by_user_id=user.id,
    )

    try:
        db.session.add(rule)
        db.session.flush()
        audit_entry = PricingAuditLog(
            pricing_rule_id=rule.id,
            branch_id=rule.branch_id,
            actor_user_id=user.id,
            action="created",
            previous_snapshot=None,
            new_snapshot=rule.to_snapshot_dict(),
            change_note=reason,
        )
        db.session.add(audit_entry)
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error creating pricing rule")
        return json_error("validation_error", "Provided pricing rule details are invalid.", 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error while creating pricing rule")
        return json_error("database_error", "Could not create pricing rule.", 503)

    loaded = db.session.execute(
        db.select(BranchPricingRule)
        .options(
            selectinload(BranchPricingRule.branch),
            selectinload(BranchPricingRule.category),
        )
        .where(BranchPricingRule.id == rule.id)
    ).scalar_one()

    return (
        jsonify(
            {
                "message": "Pricing rule created successfully.",
                "rule": _serialize_pricing_rule(loaded),
            }
        ),
        201,
    )


@pricing_bp.route("/rules/<int:rule_id>", methods=["PUT", "PATCH"])
@roles_required("owner")
def update_pricing_rule(rule_id: int):
    """Update an existing branch pricing rule and append an immutable audit log entry."""
    user = get_current_user()
    rule = db.session.execute(
        db.select(BranchPricingRule)
        .options(
            selectinload(BranchPricingRule.branch),
            selectinload(BranchPricingRule.category),
        )
        .where(BranchPricingRule.id == rule_id)
    ).scalar_one_or_none()
    if rule is None:
        return json_error("not_found", "Pricing rule was not found.", 404)

    payload, err = get_json_body()
    if err is not None:
        return err

    previous_state = rule.to_snapshot_dict()

    if "category_id" in payload:
        if payload.get("category_id") is None or payload.get("category_id") == "":
            rule.category_id = None
        else:
            category_id, cat_err = parse_int(
                payload.get("category_id"), "category_id", required=True, minimum=1
            )
            if cat_err is not None:
                return cat_err
            category = db.session.get(RoomCategory, category_id)
            if category is None:
                return json_error("category_not_found", "Target room category was not found.", 404)
            if category.branch_id != rule.branch_id:
                return json_error(
                    "branch_mismatch",
                    "Room category does not belong to the rule's branch.",
                    400,
                )
            rule.category_id = category_id

    if "is_ac" in payload:
        is_ac, ac_err = parse_bool(payload.get("is_ac"), "is_ac", allow_null=False)
        if ac_err is not None:
            return ac_err
        rule.is_ac = bool(is_ac)

    if "duration_hours" in payload:
        duration_hours, dur_err = parse_int(
            payload.get("duration_hours"),
            "duration_hours",
            required=True,
            minimum=1,
            maximum=MAX_DURATION_HOURS,
        )
        if dur_err is not None:
            return dur_err
        rule.duration_hours = duration_hours

    if "package_price" in payload:
        package_price, price_err = parse_positive_decimal(
            payload.get("package_price"), "package_price"
        )
        if price_err is not None:
            return price_err
        rule.package_price = package_price

    if "included_occupancy" in payload:
        included_occ, inc_err = parse_int(
            payload.get("included_occupancy"),
            "included_occupancy",
            required=True,
            minimum=1,
            maximum=50,
        )
        if inc_err is not None:
            return inc_err
        rule.included_occupancy = included_occ

    if "max_occupancy" in payload:
        if payload.get("max_occupancy") is None or payload.get("max_occupancy") == "":
            rule.max_occupancy = None
        else:
            max_occ, max_err = parse_int(
                payload.get("max_occupancy"),
                "max_occupancy",
                required=True,
                minimum=rule.included_occupancy,
                maximum=50,
            )
            if max_err is not None:
                return max_err
            rule.max_occupancy = max_occ

    if rule.max_occupancy is not None and rule.max_occupancy < rule.included_occupancy:
        return json_error(
            "validation_error",
            "max_occupancy must be greater than or equal to included_occupancy.",
            400,
        )

    if "extra_person_fee" in payload:
        extra_person_fee, extra_err = parse_optional_non_negative_decimal(
            payload.get("extra_person_fee"), "extra_person_fee"
        )
        if extra_err is not None:
            return extra_err
        rule.extra_person_fee = extra_person_fee

    if "weekday" in payload:
        if payload.get("weekday") is None or payload.get("weekday") == "":
            rule.weekday = None
        else:
            weekday, weekday_err = parse_int(
                payload.get("weekday"),
                "weekday",
                required=True,
                minimum=0,
                maximum=6,
            )
            if weekday_err is not None:
                return weekday_err
            rule.weekday = weekday

    if "special_name" in payload:
        special_name, sname_err = _parse_optional_string(
            payload.get("special_name"), "special_name", max_length=MAX_SPECIAL_NAME_LENGTH
        )
        if sname_err is not None:
            return sname_err
        rule.special_name = special_name

    if "special_inclusions" in payload:
        special_inclusions, sinc_err = _parse_optional_string(
            payload.get("special_inclusions"),
            "special_inclusions",
            max_length=MAX_SPECIAL_INCLUSIONS_LENGTH,
        )
        if sinc_err is not None:
            return sinc_err
        rule.special_inclusions = special_inclusions

    if "valid_from" in payload:
        valid_from, vf_err = _parse_optional_utc_datetime(
            payload.get("valid_from"), "valid_from"
        )
        if vf_err is not None:
            return vf_err
        rule.valid_from = valid_from

    if "valid_until" in payload:
        valid_until, vu_err = _parse_optional_utc_datetime(
            payload.get("valid_until"), "valid_until"
        )
        if vu_err is not None:
            return vu_err
        rule.valid_until = valid_until

    if rule.valid_from is not None and rule.valid_until is not None:
        if rule.valid_until <= rule.valid_from:
            return json_error("validation_error", "valid_until must be after valid_from.", 400)

    if "is_active" in payload:
        is_active, active_err = parse_bool(payload.get("is_active"), "is_active", allow_null=False)
        if active_err is not None:
            return active_err
        rule.is_active = bool(is_active)

    reason, reason_err = _parse_optional_string(
        payload.get("reason"), "reason", max_length=MAX_AUDIT_REASON_LENGTH
    )
    if reason_err is not None:
        return reason_err

    if rule.is_active:
        conflict_rule = _find_overlapping_active_rule(
            branch_id=rule.branch_id,
            category_id=rule.category_id,
            is_ac=bool(rule.is_ac),
            duration_hours=rule.duration_hours,
            weekday=rule.weekday,
            valid_from=rule.valid_from,
            valid_until=rule.valid_until,
            exclude_rule_id=rule.id,
        )
        if conflict_rule is not None:
            db.session.rollback()
            return json_error(
                "conflict",
                f"An overlapping active pricing rule (#{conflict_rule.id}) already exists.",
                409,
            )

    rule.updated_by_user_id = user.id

    try:
        db.session.flush()
        audit_entry = PricingAuditLog(
            pricing_rule_id=rule.id,
            branch_id=rule.branch_id,
            actor_user_id=user.id,
            action="updated",
            previous_snapshot=previous_state,
            new_snapshot=rule.to_snapshot_dict(),
            change_note=reason,
        )
        db.session.add(audit_entry)
        db.session.commit()
    except ValueError:
        db.session.rollback()
        current_app.logger.warning("Validation error creating pricing rule")
        return json_error("validation_error", "Provided pricing rule details are invalid.", 400)
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error while updating pricing rule")
        return json_error("database_error", "Could not update pricing rule.", 503)

    db.session.refresh(rule)
    return (
        jsonify(
            {
                "message": "Pricing rule updated successfully.",
                "rule": _serialize_pricing_rule(rule),
            }
        ),
        200,
    )


@pricing_bp.route("/rules/<int:rule_id>/status", methods=["PATCH"])
@roles_required("owner")
def toggle_pricing_rule_status(rule_id: int):
    """Activate or deactivate a branch pricing rule with audit trail."""
    user = get_current_user()
    rule = db.session.execute(
        db.select(BranchPricingRule)
        .options(
            selectinload(BranchPricingRule.branch),
            selectinload(BranchPricingRule.category),
        )
        .where(BranchPricingRule.id == rule_id)
    ).scalar_one_or_none()
    if rule is None:
        return json_error("not_found", "Pricing rule was not found.", 404)

    payload, err = get_json_body()
    if err is not None:
        return err

    is_active, active_err = parse_bool(payload.get("is_active"), "is_active", allow_null=False)
    if active_err is not None:
        return active_err

    reason, reason_err = _parse_optional_string(
        payload.get("reason"), "reason", max_length=MAX_AUDIT_REASON_LENGTH
    )
    if reason_err is not None:
        return reason_err

    if bool(is_active):
        conflict_rule = _find_overlapping_active_rule(
            branch_id=rule.branch_id,
            category_id=rule.category_id,
            is_ac=bool(rule.is_ac),
            duration_hours=rule.duration_hours,
            weekday=rule.weekday,
            valid_from=rule.valid_from,
            valid_until=rule.valid_until,
            exclude_rule_id=rule.id,
        )
        if conflict_rule is not None:
            return json_error(
                "conflict",
                f"Cannot activate because pricing rule #{conflict_rule.id} overlaps.",
                409,
            )

    previous_state = rule.to_snapshot_dict()
    rule.is_active = bool(is_active)
    rule.updated_by_user_id = user.id

    try:
        db.session.flush()
        audit_entry = PricingAuditLog(
            pricing_rule_id=rule.id,
            branch_id=rule.branch_id,
            actor_user_id=user.id,
            action="activated" if rule.is_active else "deactivated",
            previous_snapshot=previous_state,
            new_snapshot=rule.to_snapshot_dict(),
            change_note=reason,
        )
        db.session.add(audit_entry)
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        current_app.logger.exception("Database error while changing pricing rule status")
        return json_error("database_error", "Could not update pricing rule status.", 503)

    db.session.refresh(rule)
    return (
        jsonify(
            {
                "message": "Pricing rule status updated.",
                "rule": _serialize_pricing_rule(rule),
            }
        ),
        200,
    )


@pricing_bp.route("/audit-logs", methods=["GET"])
@roles_required("owner", "branch_manager")
def list_pricing_audit_logs():
    """List immutable pricing audit logs scoped by branch access."""
    user = get_current_user()
    limit_err = enforce_operations_read_rate_limit("pricing_audit", user_id=user.id)
    if limit_err is not None:
        return limit_err
    branch, branch_err = resolve_authorized_branch(
        request.args.get("branch_id"),
        user,
        required_for_owner=False,
        allow_inactive_for_owner=True,
    )
    if branch_err is not None:
        return branch_err

    pricing_rule_id, rule_err = parse_int(
        request.args.get("pricing_rule_id"),
        "pricing_rule_id",
        required=False,
        minimum=1,
    )
    if rule_err is not None:
        return rule_err

    page, limit, pag_err = parse_pagination_params(default_limit=25, max_limit=100)
    if pag_err is not None:
        return pag_err

    stmt = (
        db.select(PricingAuditLog)
        .options(
            selectinload(PricingAuditLog.branch),
            selectinload(PricingAuditLog.actor),
        )
        .order_by(PricingAuditLog.created_at.desc(), PricingAuditLog.id.desc())
    )
    if branch is not None:
        stmt = stmt.where(PricingAuditLog.branch_id == branch.id)
    if pricing_rule_id is not None:
        stmt = stmt.where(PricingAuditLog.pricing_rule_id == pricing_rule_id)

    entries, pagination = paginate_select(stmt, page=page, limit=limit)
    return (
        jsonify(
            {
                "audit_logs": [_serialize_audit_log(item) for item in entries],
                "pagination": pagination,
            }
        ),
        200,
    )

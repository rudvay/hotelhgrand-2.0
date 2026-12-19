from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from app.auth.decorators import _error_response as json_error
from app.extensions import db
from app.models import BranchPricingRule
from app.models.base import utcnow

PROPERTY_TIMEZONE = timezone(timedelta(hours=5, minutes=30))
CENT = Decimal("0.01")
ZERO_MONEY = Decimal("0.00")
MAX_CURRENCY_AMOUNT = Decimal("99999999.99")


@dataclass(frozen=True)
class ResolvedBookingPricing:
    """Authoritative server-calculated pricing result and immutable booking snapshot."""

    pricing_mode: str  # "package" | "hourly" | "full_day"
    duration_units: int
    unit_rate: Decimal
    total_amount: Decimal
    pricing_rule_id: int | None
    base_package_price: Decimal | None
    extra_person_count: int
    extra_person_fee_total: Decimal
    effective_max_occupancy: int | None
    pricing_snapshot: dict | None


def _to_money(value) -> Decimal:
    if value is None:
        return ZERO_MONEY
    if isinstance(value, Decimal):
        return value.quantize(CENT)
    return Decimal(str(value)).quantize(CENT)


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def is_pricing_rule_valid_at(rule: BranchPricingRule, reference_time: datetime) -> bool:
    """Return True when rule is active and reference_time falls within its validity window."""
    if not rule.is_active:
        return False
    ref_utc = _ensure_utc(reference_time)
    if rule.valid_from is not None and ref_utc < _ensure_utc(rule.valid_from):
        return False
    if rule.valid_until is not None and ref_utc > _ensure_utc(rule.valid_until):
        return False
    return True


def _fetch_candidate_rules(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    duration_hours: int | None = None,
    reference_time: datetime | None = None,
) -> list[BranchPricingRule]:
    ref = reference_time or utcnow()
    stmt = (
        db.select(BranchPricingRule)
        .where(
            BranchPricingRule.branch_id == branch_id,
            BranchPricingRule.is_ac == is_ac,
            BranchPricingRule.is_active.is_(True),
        )
        .order_by(BranchPricingRule.duration_hours.asc(), BranchPricingRule.id.desc())
    )
    if category_id is not None:
        stmt = stmt.where(
            (BranchPricingRule.category_id == category_id)
            | (BranchPricingRule.category_id.is_(None))
        )
    else:
        stmt = stmt.where(BranchPricingRule.category_id.is_(None))

    if duration_hours is not None:
        stmt = stmt.where(BranchPricingRule.duration_hours == duration_hours)

    rules = db.session.execute(stmt).scalars().all()
    return [r for r in rules if is_pricing_rule_valid_at(r, ref)]


def has_active_package_rules_for_option(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    reference_time: datetime | None = None,
) -> bool:
    """Return True when any active duration-package rule is configured for this branch/AC option."""
    return len(
        _fetch_candidate_rules(
            branch_id=branch_id,
            category_id=category_id,
            is_ac=is_ac,
            reference_time=reference_time,
        )
    ) > 0


def find_matching_pricing_rule(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    duration_hours: int,
    check_in_at: datetime,
    reference_time: datetime | None = None,
) -> BranchPricingRule | None:
    """Select the highest-precedence valid rule matching branch, category, AC, duration, and IST weekday."""
    candidates = _fetch_candidate_rules(
        branch_id=branch_id,
        category_id=category_id,
        is_ac=is_ac,
        duration_hours=duration_hours,
        reference_time=reference_time,
    )
    if not candidates:
        return None

    ist_weekday = _ensure_utc(check_in_at).astimezone(PROPERTY_TIMEZONE).weekday()

    def _priority_key(rule: BranchPricingRule) -> tuple[int, int, int]:
        # Higher priority: category-specific over branch-wide; exact weekday special over all-days; newer id
        cat_score = 1 if (category_id is not None and rule.category_id == category_id) else 0
        if rule.weekday == ist_weekday:
            day_score = 2
        elif rule.weekday is None:
            day_score = 1
        else:
            day_score = 0
        return (day_score, cat_score, rule.id)

    applicable = [r for r in candidates if r.weekday is None or r.weekday == ist_weekday]
    if not applicable:
        return None
    applicable.sort(key=_priority_key, reverse=True)
    return applicable[0]


def list_public_pricing_packages_for_option(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    check_in_at: datetime | None = None,
    guest_count: int = 1,
    fallback_max_occupancy: int | None = None,
    reference_time: datetime | None = None,
) -> list[dict]:
    """Return effective active duration packages sorted by duration_hours for customer display."""
    ref = reference_time or utcnow()
    candidates = _fetch_candidate_rules(
        branch_id=branch_id,
        category_id=category_id,
        is_ac=is_ac,
        reference_time=ref,
    )
    if not candidates:
        return []

    ist_weekday = (
        _ensure_utc(check_in_at).astimezone(PROPERTY_TIMEZONE).weekday()
        if check_in_at is not None
        else None
    )

    by_duration: dict[int, BranchPricingRule] = {}
    standard_by_duration: dict[int, BranchPricingRule] = {}
    for duration_hr in sorted({r.duration_hours for r in candidates}):
        std_group = [
            r
            for r in candidates
            if r.duration_hours == duration_hr and r.weekday is None
        ]
        if std_group:
            std_group.sort(
                key=lambda r: (
                    1 if (category_id is not None and r.category_id == category_id) else 0,
                    r.id,
                ),
                reverse=True,
            )
            standard_by_duration[duration_hr] = std_group[0]

        group = [
            r
            for r in candidates
            if r.duration_hours == duration_hr
            and (r.weekday is None or (ist_weekday is not None and r.weekday == ist_weekday))
        ]
        if not group:
            continue
        group.sort(
            key=lambda r: (
                1 if (ist_weekday is not None and r.weekday == ist_weekday) else 0,
                1 if (category_id is not None and r.category_id == category_id) else 0,
                r.id,
            ),
            reverse=True,
        )
        by_duration[duration_hr] = group[0]

    serialized: list[dict] = []
    for duration_hr in sorted(by_duration):
        rule = by_duration[duration_hr]
        base_price = _to_money(rule.package_price)
        std_rule = standard_by_duration.get(duration_hr)
        std_price = _to_money(std_rule.package_price) if std_rule is not None else base_price
        discount_amount = (
            (std_price - base_price).quantize(CENT)
            if rule.weekday is not None and std_price > base_price
            else ZERO_MONEY
        )
        extra_count = max(0, guest_count - rule.included_occupancy)
        extra_unit = _to_money(rule.extra_person_fee) if rule.extra_person_fee is not None else None
        extra_total = (
            (extra_unit * Decimal(extra_count)).quantize(CENT)
            if extra_count > 0 and extra_unit is not None
            else ZERO_MONEY
        )
        effective_max = rule.max_occupancy if rule.max_occupancy is not None else fallback_max_occupancy
        serialized.append(
            {
                "id": rule.id,
                "duration_hours": rule.duration_hours,
                "package_price": float(base_price),
                "standard_package_price": float(std_price),
                "discount_amount": float(discount_amount),
                "included_occupancy": rule.included_occupancy,
                "max_occupancy": effective_max,
                "extra_person_fee": float(extra_unit) if extra_unit is not None else None,
                "extra_person_count": extra_count,
                "extra_person_fee_total": float(extra_total),
                "calculated_total": float((base_price + extra_total).quantize(CENT)),
                "weekday": rule.weekday,
                "is_special": rule.weekday is not None,
                "special_name": rule.special_name,
                "special_inclusions": rule.special_inclusions,
                "valid_from": _ensure_utc(rule.valid_from).isoformat() if rule.valid_from else None,
                "valid_until": _ensure_utc(rule.valid_until).isoformat() if rule.valid_until else None,
            }
        )
    return serialized


def list_public_weekday_offers_for_option(
    *,
    branch_id: int,
    category_id: int | None,
    is_ac: bool,
    guest_count: int = 1,
    fallback_max_occupancy: int | None = None,
    reference_time: datetime | None = None,
) -> list[dict]:
    """Return active weekday-specific offer packages sorted by weekday and duration."""
    ref = reference_time or utcnow()
    candidates = _fetch_candidate_rules(
        branch_id=branch_id,
        category_id=category_id,
        is_ac=is_ac,
        reference_time=ref,
    )
    if not candidates:
        return []

    standard_by_duration: dict[int, BranchPricingRule] = {}
    offers_by_key: dict[tuple[int, int], BranchPricingRule] = {}

    for rule in candidates:
        if rule.weekday is None:
            prev = standard_by_duration.get(rule.duration_hours)
            if prev is None or (
                (1 if (category_id is not None and rule.category_id == category_id) else 0, rule.id)
                > (1 if (category_id is not None and prev.category_id == category_id) else 0, prev.id)
            ):
                standard_by_duration[rule.duration_hours] = rule
        else:
            key = (rule.weekday, rule.duration_hours)
            prev = offers_by_key.get(key)
            if prev is None or (
                (1 if (category_id is not None and rule.category_id == category_id) else 0, rule.id)
                > (1 if (category_id is not None and prev.category_id == category_id) else 0, prev.id)
            ):
                offers_by_key[key] = rule

    serialized: list[dict] = []
    for weekday, duration_hr in sorted(offers_by_key):
        rule = offers_by_key[(weekday, duration_hr)]
        base_price = _to_money(rule.package_price)
        std_rule = standard_by_duration.get(duration_hr)
        std_price = _to_money(std_rule.package_price) if std_rule is not None else base_price
        discount_amount = (
            (std_price - base_price).quantize(CENT)
            if std_price > base_price
            else ZERO_MONEY
        )
        extra_count = max(0, guest_count - rule.included_occupancy)
        extra_unit = _to_money(rule.extra_person_fee) if rule.extra_person_fee is not None else None
        extra_total = (
            (extra_unit * Decimal(extra_count)).quantize(CENT)
            if extra_count > 0 and extra_unit is not None
            else ZERO_MONEY
        )
        effective_max = rule.max_occupancy if rule.max_occupancy is not None else fallback_max_occupancy
        serialized.append(
            {
                "id": rule.id,
                "duration_hours": rule.duration_hours,
                "package_price": float(base_price),
                "standard_package_price": float(std_price),
                "discount_amount": float(discount_amount),
                "included_occupancy": rule.included_occupancy,
                "max_occupancy": effective_max,
                "extra_person_fee": float(extra_unit) if extra_unit is not None else None,
                "extra_person_count": extra_count,
                "extra_person_fee_total": float(extra_total),
                "calculated_total": float((base_price + extra_total).quantize(CENT)),
                "weekday": rule.weekday,
                "is_special": True,
                "special_name": rule.special_name,
                "special_inclusions": rule.special_inclusions,
                "valid_from": _ensure_utc(rule.valid_from).isoformat() if rule.valid_from else None,
                "valid_until": _ensure_utc(rule.valid_until).isoformat() if rule.valid_until else None,
            }
        )
    return serialized


def compute_package_quote(
    *,
    rule: BranchPricingRule,
    duration_units: int,
    guest_count: int,
    room_or_category_max_occ: int | None,
    standard_package_price: Decimal | None = None,
    computed_at: datetime | None = None,
) -> tuple[ResolvedBookingPricing | None, tuple | None]:
    """Calculate package total including configured extra-person fee and immutable snapshot."""
    effective_max = rule.max_occupancy if rule.max_occupancy is not None else room_or_category_max_occ
    if effective_max is not None and guest_count > effective_max:
        return None, json_error(
            "validation_error",
            f"guest_count cannot exceed room max_occupancy ({effective_max}).",
            400,
        )

    base_price = _to_money(rule.package_price)
    if base_price <= ZERO_MONEY:
        return None, json_error(
            "pricing_not_configured",
            "Configured package price must be greater than zero.",
            400,
        )

    std_price = (
        _to_money(standard_package_price)
        if standard_package_price is not None
        else base_price
    )
    discount_amount = (
        (std_price - base_price).quantize(CENT)
        if rule.weekday is not None and std_price > base_price
        else ZERO_MONEY
    )
    extra_count = max(0, guest_count - rule.included_occupancy)
    extra_unit = _to_money(rule.extra_person_fee) if rule.extra_person_fee is not None else None
    extra_total = (
        (extra_unit * Decimal(extra_count)).quantize(CENT)
        if extra_count > 0 and extra_unit is not None
        else ZERO_MONEY
    )
    total_amount = (base_price + extra_total).quantize(CENT)
    if total_amount > MAX_CURRENCY_AMOUNT:
        return None, json_error(
            "validation_error",
            f"total_amount must not exceed {MAX_CURRENCY_AMOUNT}.",
            400,
        )

    ts = _ensure_utc(computed_at or utcnow()).isoformat()
    snapshot = {
        "pricing_mode": "package",
        "pricing_rule_id": rule.id,
        "branch_id": rule.branch_id,
        "category_id": rule.category_id,
        "is_ac": bool(rule.is_ac),
        "duration_hours": rule.duration_hours,
        "standard_package_price": float(std_price),
        "package_price": float(base_price),
        "discount_amount": float(discount_amount),
        "is_special": rule.weekday is not None,
        "included_occupancy": rule.included_occupancy,
        "max_occupancy": effective_max,
        "extra_person_count": extra_count,
        "extra_person_fee_unit": float(extra_unit) if extra_unit is not None else None,
        "extra_person_fee_total": float(extra_total),
        "weekday": rule.weekday,
        "special_name": rule.special_name,
        "special_inclusions": rule.special_inclusions,
        "total_amount": float(total_amount),
        "computed_at": ts,
    }
    return (
        ResolvedBookingPricing(
            pricing_mode="package",
            duration_units=duration_units,
            unit_rate=base_price,
            total_amount=total_amount,
            pricing_rule_id=rule.id,
            base_package_price=base_price,
            extra_person_count=extra_count,
            extra_person_fee_total=extra_total,
            effective_max_occupancy=effective_max,
            pricing_snapshot=snapshot,
        ),
        None,
    )

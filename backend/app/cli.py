import hashlib
import os
import secrets
import string

import click
from sqlalchemy.exc import IntegrityError

from app.auth.validators import (
    mask_phone_for_audit,
    normalize_phone_country,
    parse_legacy_phone_strict,
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import Branch, User
from app.services.booking_service import (
    cancel_expired_unpaid_bookings,
    find_users_matching_canonical_phone,
)


def audit_and_backfill_user_phone_e164(
    *,
    default_region: str | None = None,
    apply: bool = False,
) -> dict:
    """Audit users.phone -> canonical E.164 collisions safely without printing PII.

    Defaults to read-only dry-run (apply=False). When apply=True, populates ONLY
    unambiguous, non-colliding users.phone_e164 values while preserving users.id,
    users.phone, bookings, payments, and leaving colliding/invalid rows as NULL.
    """
    normalized_region, region_err = normalize_phone_country(default_region)
    if region_err is not None:
        raise ValueError(region_err)

    rows = db.session.execute(
        db.select(User.id, User.role, User.is_active, User.phone, User.phone_e164).order_by(
            User.id.asc()
        )
    ).all()

    already_populated: dict[str, list[int]] = {}
    candidates: dict[str, list[tuple[int, str, bool, str]]] = {}
    invalid_or_ambiguous_records: list[dict] = []
    empty_phone_count = 0

    for uid, role, is_active, raw_phone, existing_e164 in rows:
        if existing_e164:
            already_populated.setdefault(existing_e164, []).append(uid)
            continue
        if raw_phone is None or not str(raw_phone).strip():
            empty_phone_count += 1
            continue

        e164, reason = parse_legacy_phone_strict(raw_phone, default_region=normalized_region)
        if reason != "ok" or e164 is None:
            invalid_or_ambiguous_records.append(
                {
                    "user_id": uid,
                    "role": role,
                    "is_active": bool(is_active),
                    "reason": reason,
                    "masked_phone": mask_phone_for_audit(raw_phone),
                }
            )
            continue

        candidates.setdefault(e164, []).append(
            (uid, role, bool(is_active), mask_phone_for_audit(raw_phone))
        )

    collision_groups: list[dict] = []
    eligible_updates: list[tuple[int, str]] = []

    for e164, entries in candidates.items():
        existing_ids = already_populated.get(e164, [])
        all_user_ids = existing_ids + [item[0] for item in entries]
        if len(all_user_ids) > 1:
            collision_groups.append(
                {
                    "canonical_token": hashlib.sha256(e164.encode("utf-8")).hexdigest()[:12],
                    "count": len(all_user_ids),
                    "user_ids": sorted(all_user_ids),
                    "masked_phone": entries[0][3],
                }
            )
        else:
            eligible_updates.append((entries[0][0], e164))

    backfilled_count = 0
    if apply and eligible_updates:
        try:
            users_table = User.__table__
            for uid, e164 in eligible_updates:
                res = db.session.execute(
                    db.update(users_table)
                    .where(
                        users_table.c.id == uid,
                        users_table.c.phone_e164.is_(None),
                    )
                    .values(phone_e164=e164)
                )
                if res.rowcount:
                    backfilled_count += int(res.rowcount)
            db.session.commit()
        except IntegrityError as exc:
            db.session.rollback()
            raise RuntimeError(
                "Backfill aborted due to concurrent phone_e164 uniqueness conflict."
            ) from exc

    return {
        "apply": bool(apply),
        "default_region": normalized_region,
        "total_users": len(rows),
        "already_populated_count": sum(len(v) for v in already_populated.values()),
        "empty_phone_count": empty_phone_count,
        "eligible_count": len(eligible_updates),
        "backfilled_count": backfilled_count,
        "collision_group_count": len(collision_groups),
        "invalid_or_ambiguous_count": len(invalid_or_ambiguous_records),
        "collision_groups": collision_groups,
        "invalid_or_ambiguous_records": invalid_or_ambiguous_records,
    }


def register_cli_commands(app) -> None:
    """Register administrative Flask CLI commands without hardcoded passwords."""

    @app.cli.command("create-owner")
    @click.option("--full-name", required=True, help="Full name of the owner.")
    @click.option("--email", required=True, help="Unique login email for the owner.")
    @click.option("--phone", default=None, help="Optional contact phone number.")
    @click.option(
        "--phone-country",
        default=None,
        help="Optional ISO country code (e.g. IN) when phone omits '+' calling code.",
    )
    @click.option(
        "--password",
        prompt=True,
        hide_input=True,
        confirmation_prompt=True,
        help="Account password (10-128 characters).",
    )
    def create_owner_command(
        full_name: str,
        email: str,
        phone: str | None,
        phone_country: str | None,
        password: str,
    ):
        """Create an owner account securely via CLI."""
        cleaned_name, name_err = validate_full_name(full_name)
        if name_err:
            raise click.ClickException(name_err)

        cleaned_email, email_err = validate_email(email)
        if email_err:
            raise click.ClickException(email_err)

        cleaned_phone, phone_err = validate_phone(
            phone,
            phone_country=phone_country,
            required=False,
        )
        if phone_err:
            raise click.ClickException(phone_err)

        password_err = validate_password(password)
        if password_err:
            raise click.ClickException(password_err)

        existing = db.session.execute(
            db.select(User.id).where(User.email == cleaned_email)
        ).scalar_one_or_none()
        if existing is not None:
            raise click.ClickException("An account with this email already exists.")

        if cleaned_phone is not None and find_users_matching_canonical_phone(cleaned_phone):
            raise click.ClickException("An account with this phone number already exists.")

        owner = User(
            full_name=cleaned_name,
            email=cleaned_email,
            phone=cleaned_phone,
            phone_e164=cleaned_phone,
            role="owner",
            branch_id=None,
            is_active=True,
        )
        owner.set_password(password)

        try:
            db.session.add(owner)
            db.session.commit()
        except IntegrityError as exc:
            db.session.rollback()
            raise click.ClickException("Could not create owner due to a uniqueness conflict.") from exc

        click.echo(f"Created owner account: {owner.email} (id={owner.id})")

    @app.cli.command("create-branch-manager")
    @click.option("--full-name", required=True, help="Full name of the branch manager.")
    @click.option("--email", required=True, help="Unique login email for the manager.")
    @click.option("--branch-code", required=True, help="Code of the assigned branch (e.g. HGR-HYD-01).")
    @click.option("--phone", default=None, help="Optional contact phone number.")
    @click.option(
        "--phone-country",
        default=None,
        help="Optional ISO country code (e.g. IN) when phone omits '+' calling code.",
    )
    @click.option(
        "--password",
        prompt=True,
        hide_input=True,
        confirmation_prompt=True,
        help="Account password (10-128 characters).",
    )
    def create_branch_manager_command(
        full_name: str,
        email: str,
        branch_code: str,
        phone: str | None,
        phone_country: str | None,
        password: str,
    ):
        """Create a branch_manager account assigned to a specific branch via CLI."""
        cleaned_name, name_err = validate_full_name(full_name)
        if name_err:
            raise click.ClickException(name_err)

        cleaned_email, email_err = validate_email(email)
        if email_err:
            raise click.ClickException(email_err)

        cleaned_phone, phone_err = validate_phone(
            phone,
            phone_country=phone_country,
            required=False,
        )
        if phone_err:
            raise click.ClickException(phone_err)

        password_err = validate_password(password)
        if password_err:
            raise click.ClickException(password_err)

        normalized_code = branch_code.strip().upper() if branch_code else ""
        branch = db.session.execute(
            db.select(Branch).where(Branch.code == normalized_code)
        ).scalar_one_or_none()
        if branch is None or not branch.is_active:
            raise click.ClickException(f"Active branch with code {normalized_code!r} was not found.")

        existing = db.session.execute(
            db.select(User.id).where(User.email == cleaned_email)
        ).scalar_one_or_none()
        if existing is not None:
            raise click.ClickException("An account with this email already exists.")

        if cleaned_phone is not None and find_users_matching_canonical_phone(cleaned_phone):
            raise click.ClickException("An account with this phone number already exists.")

        manager = User(
            full_name=cleaned_name,
            email=cleaned_email,
            phone=cleaned_phone,
            phone_e164=cleaned_phone,
            role="branch_manager",
            branch_id=branch.id,
            is_active=True,
        )
        manager.set_password(password)

        try:
            db.session.add(manager)
            db.session.commit()
        except IntegrityError as exc:
            db.session.rollback()
            raise click.ClickException("Could not create branch manager due to a uniqueness conflict.") from exc

        click.echo(
            f"Created branch_manager account: {manager.email} "
            f"(id={manager.id}, branch={branch.code})"
        )

    @app.cli.command("cancel-expired-unpaid-bookings")
    @click.option(
        "--grace-minutes",
        type=int,
        default=None,
        help="Override configured UNPAID_BOOKING_GRACE_MINUTES grace period.",
    )
    @click.option(
        "--dry-run",
        is_flag=True,
        default=False,
        help="Evaluate eligible unpaid expired bookings without modifying the database.",
    )
    def cancel_expired_unpaid_bookings_command(grace_minutes: int | None, dry_run: bool):
        """Cancel confirmed bookings that remain completely unpaid past the check-in grace period."""
        try:
            summary = cancel_expired_unpaid_bookings(
                grace_minutes=grace_minutes,
                dry_run=dry_run,
            )
        except ValueError as exc:
            raise click.ClickException(str(exc)) from exc

        prefix = "[DRY-RUN] " if summary["dry_run"] else ""
        click.echo(
            f"{prefix}Processed {summary['evaluated_count']} candidate(s) "
            f"(grace={summary['grace_minutes']}m, cutoff={summary['cutoff_at']}): "
            f"cancelled={summary['cancelled_count']}, "
            f"skipped_paid={summary['skipped_paid_count']}, "
            f"skipped_state={summary['skipped_state_count']}."
        )

    @app.cli.command("audit-phone-e164")
    @click.option(
        "--default-region",
        default=None,
        help="Optional explicit ISO country code (e.g. IN) for interpreting unprefixed legacy phones.",
    )
    @click.option(
        "--apply",
        is_flag=True,
        default=False,
        help="Populate unambiguous users.phone_e164 values without modifying users.phone or merging records.",
    )
    def audit_phone_e164_command(default_region: str | None, apply: bool):
        """Audit legacy users.phone values for E.164 collisions without printing PII."""
        try:
            summary = audit_and_backfill_user_phone_e164(
                default_region=default_region,
                apply=apply,
            )
        except (ValueError, RuntimeError) as exc:
            raise click.ClickException(str(exc)) from exc

        mode_label = "[APPLY]" if summary["apply"] else "[READ-ONLY AUDIT]"
        click.echo(
            f"{mode_label} users={summary['total_users']} "
            f"already_populated={summary['already_populated_count']} "
            f"empty={summary['empty_phone_count']} "
            f"eligible={summary['eligible_count']} "
            f"backfilled={summary['backfilled_count']} "
            f"collision_groups={summary['collision_group_count']} "
            f"invalid_or_ambiguous={summary['invalid_or_ambiguous_count']}"
        )
        for group in summary["collision_groups"]:
            click.echo(
                f"  COLLISION token={group['canonical_token']} "
                f"count={group['count']} user_ids={group['user_ids']} "
                f"phone={group['masked_phone']}"
            )
        for rec in summary["invalid_or_ambiguous_records"]:
            click.echo(
                f"  UNRESOLVED user_id={rec['user_id']} role={rec['role']} "
                f"active={rec['is_active']} reason={rec['reason']} phone={rec['masked_phone']}"
            )

    @app.cli.command("provision-demo-managers")
    @click.option(
        "--force-reset",
        is_flag=True,
        default=False,
        help="Reset existing demo manager passwords and require password change on next login.",
    )
    def provision_demo_managers_command(force_reset: bool):
        """Provision one branch_manager account per approved HotelHGrand branch with first-login password change."""
        branch_specs = (
            ("HGR-HYD-01", "Hastinapuram", "manager.hastinapuram@hotelhgrand.in", "HOTELHGRAND_DEMO_MGR_HGR_HYD_01_PASSWORD"),
            ("HGR-HYD-02", "Panjagutta", "manager.panjagutta@hotelhgrand.in", "HOTELHGRAND_DEMO_MGR_HGR_HYD_02_PASSWORD"),
            ("HGR-HYD-03", "Hayathnagar", "manager.hayathnagar@hotelhgrand.in", "HOTELHGRAND_DEMO_MGR_HGR_HYD_03_PASSWORD"),
            ("HGR-HYD-04", "LB Nagar", "manager.lbnagar@hotelhgrand.in", "HOTELHGRAND_DEMO_MGR_HGR_HYD_04_PASSWORD"),
        )
        shared_env_pw = (os.getenv("HOTELHGRAND_DEMO_MANAGER_PASSWORD") or "").strip()

        def _gen_temp_pw() -> str:
            upper = secrets.choice(string.ascii_uppercase)
            lower = secrets.choice(string.ascii_lowercase)
            digit = secrets.choice(string.digits)
            symbol = secrets.choice("!@#$%^&*")
            pool = string.ascii_letters + string.digits + "!@#$%^&*"
            chars = [upper, lower, digit, symbol, *[secrets.choice(pool) for _ in range(12)]]
            secrets.SystemRandom().shuffle(chars)
            return "".join(chars)

        created = 0
        updated = 0
        skipped = 0
        for code, display_name, email, env_var in branch_specs:
            branch = db.session.execute(
                db.select(Branch).where(Branch.code == code)
            ).scalar_one_or_none()
            if branch is None:
                raise click.ClickException(
                    f"Required branch {code} ({display_name}) was not found."
                )

            existing = db.session.execute(
                db.select(User).where(User.email == email)
            ).scalar_one_or_none()
            raw_pw = (os.getenv(env_var) or "").strip() or shared_env_pw
            pw_source = "env" if raw_pw else "generated"
            if not raw_pw:
                raw_pw = _gen_temp_pw()
            else:
                pw_err = validate_password(raw_pw)
                if pw_err:
                    raise click.ClickException(f"Configured password for {email} is invalid: {pw_err}")

            if existing is not None:
                if force_reset:
                    existing.branch_id = branch.id
                    existing.role = "branch_manager"
                    existing.is_active = True
                    existing.set_password(raw_pw)
                    existing.must_change_password = True
                    existing.token_version = (existing.token_version or 1) + 1
                    updated += 1
                    msg = f"RESET {email} (branch={code}, source={pw_source}, must_change_password=True)"
                    click.echo(msg)
                else:
                    skipped += 1
                    click.echo(f"SKIPPED {email} (already exists for branch={code})")
                continue

            manager = User(
                full_name=f"{display_name} Branch Manager",
                email=email,
                role="branch_manager",
                branch_id=branch.id,
                is_active=True,
                must_change_password=True,
            )
            manager.set_password(raw_pw)
            db.session.add(manager)
            created += 1
            msg = f"CREATED {email} (branch={code}, source={pw_source}, must_change_password=True)"
            click.echo(msg)

        db.session.commit()
        click.echo(
            f"Demo branch managers summary: created={created}, reset={updated}, skipped={skipped}."
        )

    @app.cli.command("migrate-media-cloudinary")
    @click.option(
        "--dry-run",
        is_flag=True,
        default=False,
        help="Preview local images that would be uploaded to Cloudinary without modifying DB or cloud.",
    )
    def migrate_media_cloudinary_command(dry_run: bool) -> None:
        """Idempotently migrate local hotel images and built-in assets to Cloudinary + hotel_media_assets."""
        from app.services.hotel_media_service import migrate_local_media_to_cloudinary

        report = migrate_local_media_to_cloudinary(dry_run=dry_run)
        click.echo(
            f"Cloudinary media migration (dry_run={dry_run}): "
            f"uploaded={len(report['uploaded'])}, "
            f"skipped={len(report['skipped'])}, "
            f"errors={len(report['errors'])}"
        )
        for item in report["uploaded"]:
            click.echo(f"  UPLOADED slot={item['slot_type']} branch_id={item.get('branch_id')} file={item['file']} url={item.get('url', '(dry-run)')}")
        for err in report["errors"]:
            click.echo(f"  ERROR: {err}", err=True)
        if report["errors"]:
            raise SystemExit(1)

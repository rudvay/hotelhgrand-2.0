import click
from sqlalchemy.exc import IntegrityError

from app.auth.validators import (
    validate_email,
    validate_full_name,
    validate_password,
    validate_phone,
)
from app.extensions import db
from app.models import Branch, User


def register_cli_commands(app) -> None:
    """Register administrative Flask CLI commands without hardcoded passwords."""

    @app.cli.command("create-owner")
    @click.option("--full-name", required=True, help="Full name of the owner.")
    @click.option("--email", required=True, help="Unique login email for the owner.")
    @click.option("--phone", default=None, help="Optional contact phone number.")
    @click.option(
        "--password",
        prompt=True,
        hide_input=True,
        confirmation_prompt=True,
        help="Account password (8-128 characters).",
    )
    def create_owner_command(full_name: str, email: str, phone: str | None, password: str):
        """Create an owner account securely via CLI."""
        cleaned_name, name_err = validate_full_name(full_name)
        if name_err:
            raise click.ClickException(name_err)

        cleaned_email, email_err = validate_email(email)
        if email_err:
            raise click.ClickException(email_err)

        cleaned_phone, phone_err = validate_phone(phone, required=False)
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

        if cleaned_phone is not None:
            existing_phone = db.session.execute(
                db.select(User.id).where(User.phone == cleaned_phone)
            ).scalar_one_or_none()
            if existing_phone is not None:
                raise click.ClickException("An account with this phone number already exists.")

        owner = User(
            full_name=cleaned_name,
            email=cleaned_email,
            phone=cleaned_phone,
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
        "--password",
        prompt=True,
        hide_input=True,
        confirmation_prompt=True,
        help="Account password (8-128 characters).",
    )
    def create_branch_manager_command(
        full_name: str,
        email: str,
        branch_code: str,
        phone: str | None,
        password: str,
    ):
        """Create a branch_manager account assigned to a specific branch via CLI."""
        cleaned_name, name_err = validate_full_name(full_name)
        if name_err:
            raise click.ClickException(name_err)

        cleaned_email, email_err = validate_email(email)
        if email_err:
            raise click.ClickException(email_err)

        cleaned_phone, phone_err = validate_phone(phone, required=False)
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

        if cleaned_phone is not None:
            existing_phone = db.session.execute(
                db.select(User.id).where(User.phone == cleaned_phone)
            ).scalar_one_or_none()
            if existing_phone is not None:
                raise click.ClickException("An account with this phone number already exists.")

        manager = User(
            full_name=cleaned_name,
            email=cleaned_email,
            phone=cleaned_phone,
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

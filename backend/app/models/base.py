from datetime import datetime, timezone

from sqlalchemy import event, inspect as sa_inspect
from sqlalchemy.orm import Session

from app.extensions import db


def utcnow() -> datetime:
    """Return the current UTC timestamp."""
    return datetime.now(timezone.utc)


def ensure_utc(dt: datetime) -> datetime:
    """Normalize naive or timezone-aware datetimes to timezone-aware UTC."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_utc_iso(dt: datetime | None) -> str | None:
    """Format a datetime as a UTC ISO-8601 string across dialects."""
    if dt is None:
        return None
    return ensure_utc(dt).isoformat()


class TimestampMixin:
    """Shared created_at and updated_at columns for database models."""

    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=utcnow,
    )
    updated_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
    )


def resolve_related_instance(obj, rel_attr: str, fk_attr: str, model_cls, session=None):
    """Resolve a related ORM object from relationship state or foreign key."""
    state = sa_inspect(obj)
    rel_history = state.attrs[rel_attr].history
    fk_history = state.attrs[fk_attr].history

    if rel_history.has_changes():
        return getattr(obj, rel_attr)

    fk_val = getattr(obj, fk_attr)
    if fk_history.has_changes():
        if fk_val is not None and session is not None:
            return session.get(model_cls, fk_val)
        return None

    rel_obj = getattr(obj, rel_attr)
    if rel_obj is not None:
        return rel_obj
    if fk_val is not None and session is not None:
        return session.get(model_cls, fk_val)
    return None


def resolve_branch_ref(obj, session=None):
    """Return (branch_obj, branch_id) for any model with branch/branch_id."""
    from app.models.branch import Branch

    branch_obj = resolve_related_instance(obj, "branch", "branch_id", Branch, session=session)
    if branch_obj is not None and branch_obj.id is not None:
        return branch_obj, branch_obj.id
    return branch_obj, getattr(obj, "branch_id", None)


def assert_same_branch(left_obj, right_obj, error_message: str, session=None) -> None:
    """Ensure two branch-scoped models belong to the same branch."""
    left_branch, left_branch_id = resolve_branch_ref(left_obj, session=session)
    right_branch, right_branch_id = resolve_branch_ref(right_obj, session=session)

    if left_branch_id is not None and right_branch_id is not None:
        if left_branch_id != right_branch_id:
            raise ValueError(error_message)
        return

    if left_branch is not None and right_branch is not None:
        if left_branch is not right_branch:
            raise ValueError(error_message)
        return

    raise ValueError(error_message)


_VALIDATORS_REGISTERED = False


def _validate_before_flush(session, flush_context, instances) -> None:
    """Run model-level validate(session=...) before SQLAlchemy flushes changes."""
    for obj in tuple(session.new) + tuple(session.dirty):
        if obj in session.deleted:
            continue
        validate_fn = getattr(obj, "validate", None)
        if callable(validate_fn):
            validate_fn(session=session)


def register_model_validators() -> None:
    """Register the global before_flush listener once for all SQLAlchemy sessions."""
    global _VALIDATORS_REGISTERED
    if not _VALIDATORS_REGISTERED:
        event.listen(Session, "before_flush", _validate_before_flush)
        _VALIDATORS_REGISTERED = True

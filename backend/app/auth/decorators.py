from functools import wraps

from flask import g, jsonify
from flask_jwt_extended import get_jwt, get_jwt_identity, verify_jwt_in_request

from app.extensions import db
from app.models.user import User


def _error_response(error_code: str, message: str, status_code: int):
    return jsonify({"error": error_code, "message": message}), status_code


def load_authenticated_user() -> tuple[User | None, tuple | None]:
    """Reload the authenticated user from the database for authoritative RBAC checks."""
    identity = get_jwt_identity()
    try:
        user_id = int(identity)
    except (TypeError, ValueError):
        return None, _error_response(
            "invalid_token",
            "Invalid authentication identity.",
            401,
        )

    user = db.session.get(User, user_id)
    if user is None:
        return None, _error_response(
            "unauthorized",
            "Authenticated user account was not found.",
            401,
        )

    if not user.is_active:
        return None, _error_response(
            "account_inactive",
            "User account is inactive.",
            403,
        )

    jwt_data = get_jwt()
    token_version = getattr(user, "token_version", 1) or 1
    claim_version = jwt_data.get("tv")
    if token_version > 1 and claim_version != token_version:
        return None, _error_response(
            "token_revoked",
            "Authentication session has been invalidated. Please sign in again.",
            401,
        )
    if claim_version is not None and claim_version != token_version:
        return None, _error_response(
            "token_revoked",
            "Authentication session has been invalidated. Please sign in again.",
            401,
        )

    if user.role == "branch_manager" and user.branch_id is None:
        return None, _error_response(
            "forbidden",
            "Branch manager account is not assigned to a branch.",
            403,
        )

    g.current_user = user
    return user, None


def get_current_user() -> User | None:
    """Return the active DB-backed user attached to the current request context."""
    return getattr(g, "current_user", None)


def authorize_branch_access(target_branch_id: int, user: User | None) -> bool:
    """Return True if the DB-loaded user is allowed to manage target_branch_id."""
    if user is None or not user.is_active:
        return False
    if user.role == "owner":
        return True
    if user.role == "branch_manager":
        return user.branch_id is not None and user.branch_id == target_branch_id
    return False


def authorize_customer_access(target_user_id: int, user: User | None) -> bool:
    """Return True if the DB-loaded user owns the customer resource or is an owner."""
    if user is None or not user.is_active:
        return False
    if user.role == "owner":
        return True
    if user.role == "customer":
        return user.id == target_user_id
    return False


def authenticated_required(fn):
    """Protect a route so only active authenticated users may access it."""

    @wraps(fn)
    def wrapper(*args, **kwargs):
        verify_jwt_in_request()
        _, err = load_authenticated_user()
        if err is not None:
            return err
        return fn(*args, **kwargs)

    return wrapper


def roles_required(*allowed_roles: str):
    """Protect a route so only users with one of allowed_roles may access it."""

    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            verify_jwt_in_request()
            user, err = load_authenticated_user()
            if err is not None:
                return err
            if user.role not in allowed_roles:
                return _error_response(
                    "forbidden",
                    "You do not have permission to perform this action.",
                    403,
                )
            return fn(*args, **kwargs)

        return wrapper

    return decorator


owner_required = roles_required("owner")
branch_manager_required = roles_required("branch_manager")
customer_required = roles_required("customer")


def branch_access_required(branch_arg: str = "branch_id"):
    """Restrict branch-scoped management routes to owners or the branch's manager."""

    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            verify_jwt_in_request()
            user, err = load_authenticated_user()
            if err is not None:
                return err

            raw_branch_id = kwargs.get(branch_arg)
            try:
                target_branch_id = int(raw_branch_id)
            except (TypeError, ValueError):
                return _error_response(
                    "invalid_branch",
                    "A valid branch ID is required.",
                    400,
                )

            if not authorize_branch_access(target_branch_id, user):
                return _error_response(
                    "forbidden",
                    "You do not have access to this branch.",
                    403,
                )

            return fn(*args, **kwargs)

        return wrapper

    return decorator

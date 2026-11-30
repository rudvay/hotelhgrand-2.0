from flask import jsonify

from app.extensions import db
from app.models.token_blocklist import TokenBlocklist


def register_jwt_callbacks(jwt_manager) -> None:
    """Register token blocklist checks and safe JSON JWT error handlers."""

    @jwt_manager.token_in_blocklist_loader
    def check_if_token_revoked(jwt_header, jwt_payload) -> bool:
        jti = jwt_payload.get("jti")
        if not jti:
            return True
        blocked = db.session.execute(
            db.select(TokenBlocklist.id).where(TokenBlocklist.jti == jti)
        ).scalar_one_or_none()
        return blocked is not None

    @jwt_manager.expired_token_loader
    def expired_token_response(jwt_header, jwt_payload):
        return (
            jsonify(
                {
                    "error": "token_expired",
                    "message": "Authentication token has expired.",
                }
            ),
            401,
        )

    @jwt_manager.invalid_token_loader
    def invalid_token_response(reason):
        return (
            jsonify(
                {
                    "error": "invalid_token",
                    "message": "Invalid authentication token.",
                }
            ),
            401,
        )

    @jwt_manager.unauthorized_loader
    def missing_token_response(reason):
        return (
            jsonify(
                {
                    "error": "authorization_required",
                    "message": "Authentication token is required.",
                }
            ),
            401,
        )

    @jwt_manager.revoked_token_loader
    def revoked_token_response(jwt_header, jwt_payload):
        return (
            jsonify(
                {
                    "error": "token_revoked",
                    "message": "Authentication token has been revoked.",
                }
            ),
            401,
        )

    @jwt_manager.needs_fresh_token_loader
    def fresh_token_required_response(jwt_header, jwt_payload):
        return (
            jsonify(
                {
                    "error": "fresh_token_required",
                    "message": "A fresh authentication token is required.",
                }
            ),
            401,
        )

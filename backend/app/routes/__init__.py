from app.routes.auth import auth_bp
from app.routes.bookings import bookings_bp
from app.routes.branches import branches_bp
from app.routes.customers import customers_bp
from app.routes.expenses import expenses_bp
from app.routes.feedback import feedback_bp
from app.routes.finance import finance_bp
from app.routes.media import media_bp
from app.routes.notifications import notifications_bp
from app.routes.owner_settings import owner_settings_bp
from app.routes.payments import payments_bp
from app.routes.pricing import pricing_bp
from app.routes.public import public_bp
from app.routes.reports import reports_bp
from app.routes.room_categories import room_categories_bp
from app.routes.rooms import rooms_bp
from app.routes.team import team_bp
from app.routes.webhooks import webhooks_bp

__all__ = [
    "auth_bp",
    "bookings_bp",
    "branches_bp",
    "customers_bp",
    "expenses_bp",
    "feedback_bp",
    "finance_bp",
    "media_bp",
    "notifications_bp",
    "owner_settings_bp",
    "payments_bp",
    "pricing_bp",
    "public_bp",
    "reports_bp",
    "room_categories_bp",
    "rooms_bp",
    "team_bp",
    "webhooks_bp",
]

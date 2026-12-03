from app.routes.auth import auth_bp
from app.routes.bookings import bookings_bp
from app.routes.customers import customers_bp
from app.routes.payments import payments_bp
from app.routes.public import public_bp
from app.routes.room_categories import room_categories_bp
from app.routes.rooms import rooms_bp

__all__ = [
    "auth_bp",
    "bookings_bp",
    "customers_bp",
    "payments_bp",
    "public_bp",
    "room_categories_bp",
    "rooms_bp",
]

import sys
import tempfile
import unittest
from pathlib import Path

from alembic import command as alembic_command
from flask_migrate import downgrade, stamp, upgrade
from sqlalchemy import event, inspect as sa_inspect, text
from sqlalchemy.exc import IntegrityError

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db, migrate
from app.models import Booking, Room


class TestDay10Migration(unittest.TestCase):
    """Verify Day 10 Phase 2 migration upgrade, downgrade protection, and rollback on disposable SQLite."""

    def test_f470410aa9be_upgrade_cleaning_downgrade_protection_and_reupgrade(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_day10_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )
            self.assertTrue(app.config["SQLALCHEMY_DATABASE_URI"].startswith("sqlite:///"))

            with app.app_context():
                # Other test modules attach a global Engine connect listener enabling
                # SQLite PRAGMA foreign_keys=ON, which blocks SQLite batch_alter_table
                # DROP TABLE on parent tables (rooms) that already have child rows (bookings).
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    # Build schema up to 81358fd7eb4a (stamp 5330f61f8a2f whose raw check constraint is MySQL-only)
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="81358fd7eb4a")

                    # Seed pre-Day-10 data (branch, category, available room, user, booking without booking_source)
                    db.session.execute(
                        text(
                            "INSERT INTO branches (name, code, address, city, country, phone, is_active, created_at, updated_at) "
                            "VALUES ('Mig Branch', 'HGR-MIG-01', '123 Road', 'Hyderabad', 'India', '+91-40-11119999', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    branch_id = db.session.execute(
                        text("SELECT id FROM branches WHERE code = 'HGR-MIG-01'")
                    ).scalar_one()

                    db.session.execute(
                        text(
                            "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                            "VALUES (:bid, 'Deluxe', 700.00, 4200.00, 3, 2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id},
                    )
                    cat_id = db.session.execute(
                        text("SELECT id FROM room_categories WHERE branch_id = :bid"),
                        {"bid": branch_id},
                    ).scalar_one()

                    db.session.execute(
                        text(
                            "INSERT INTO rooms (branch_id, category_id, room_number, floor, status, is_ac, amenities, is_active, created_at, updated_at) "
                            "VALUES (:bid, :cid, '201', 2, 'available', 1, '[]', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "cid": cat_id},
                    )
                    room_id = db.session.execute(
                        text("SELECT id FROM rooms WHERE room_number = '201'")
                    ).scalar_one()

                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Guest User', 'mig_guest@example.com', '+91-9000009999', 'hash', 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    user_id = db.session.execute(
                        text("SELECT id FROM users WHERE email = 'mig_guest@example.com'")
                    ).scalar_one()

                    db.session.execute(
                        text(
                            "INSERT INTO bookings (booking_reference, branch_id, room_id, user_id, booking_type, status, "
                            "check_in_at, check_out_at, guest_count, duration_units, unit_rate, total_amount, created_at, updated_at) "
                            "VALUES ('BK-MIG-001', :bid, :rid, :uid, 'hourly', 'confirmed', "
                            "'2026-12-03 10:00:00', '2026-12-03 12:00:00', 2, 2, 700.00, 1400.00, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "rid": room_id, "uid": user_id},
                    )
                    db.session.commit()

                    # 1. Upgrade to head (f470410aa9be)
                    upgrade(directory=migrations_dir, revision="head")
                    db.session.remove()

                    booking = db.session.execute(
                        db.select(Booking).where(Booking.booking_reference == "BK-MIG-001")
                    ).scalar_one()
                    self.assertEqual(booking.booking_source, "online")

                    # Transition room to 'cleaning'
                    db.session.execute(
                        text("UPDATE rooms SET status = 'cleaning' WHERE id = :rid"),
                        {"rid": room_id},
                    )
                    db.session.commit()
                    room = db.session.execute(db.select(Room).where(Room.id == room_id)).scalar_one()
                    self.assertEqual(room.status, "cleaning")
                    db.session.remove()

                    # 2. Downgrade MUST be blocked when any room has status 'cleaning'
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration f470410aa9be: 1 room\(s\) currently have status 'cleaning'",
                    ):
                        alembic_command.downgrade(alembic_cfg, "81358fd7eb4a")

                    with self.assertRaises(SystemExit) as exit_cm:
                        downgrade(directory=migrations_dir, revision="81358fd7eb4a")
                    self.assertEqual(exit_cm.exception.code, 1)

                    # Confirm schema and data were NOT partially downgraded
                    booking_cols = {col["name"] for col in sa_inspect(db.engine).get_columns("bookings")}
                    self.assertIn("booking_source", booking_cols)
                    rev = db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                    self.assertEqual(rev, "f470410aa9be")
                    room_after_blocked = db.session.execute(
                        db.select(Room).where(Room.id == room_id)
                    ).scalar_one()
                    self.assertEqual(room_after_blocked.status, "cleaning")
                    db.session.remove()

                    # 3. Transition room off 'cleaning', then downgrade succeeds cleanly
                    db.session.execute(
                        text("UPDATE rooms SET status = 'available' WHERE id = :rid"),
                        {"rid": room_id},
                    )
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="81358fd7eb4a")

                    rev_after_down = db.session.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    self.assertEqual(rev_after_down, "81358fd7eb4a")

                    booking_cols_down = {col["name"] for col in sa_inspect(db.engine).get_columns("bookings")}
                    self.assertNotIn("booking_source", booking_cols_down)

                    bk_cnt = db.session.execute(
                        text("SELECT COUNT(*) FROM bookings WHERE booking_reference = 'BK-MIG-001'")
                    ).scalar_one()
                    rm_cnt = db.session.execute(
                        text("SELECT COUNT(*) FROM rooms WHERE id = :rid"),
                        {"rid": room_id},
                    ).scalar_one()
                    self.assertEqual(bk_cnt, 1)
                    self.assertEqual(rm_cnt, 1)

                    # Pre-Day-10 constraint rejects 'cleaning' after downgrade
                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text("UPDATE rooms SET status = 'cleaning' WHERE id = :rid"),
                            {"rid": room_id},
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 4. Re-upgrade back to f470410aa9be (head)
                    upgrade(directory=migrations_dir, revision="head")
                    db.session.remove()

                    rev_reup = db.session.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    self.assertEqual(rev_reup, "f470410aa9be")

                    booking_reup = db.session.execute(
                        db.select(Booking).where(Booking.booking_reference == "BK-MIG-001")
                    ).scalar_one()
                    self.assertEqual(booking_reup.booking_source, "online")

                    db.session.execute(
                        text("UPDATE rooms SET status = 'cleaning' WHERE id = :rid"),
                        {"rid": room_id},
                    )
                    db.session.commit()
                finally:
                    db.session.remove()
                    db.engine.dispose()


if __name__ == "__main__":
    unittest.main()

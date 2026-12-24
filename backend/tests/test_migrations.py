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
from app.models import Booking, Room, RoomCategory, User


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

                    # 1. Upgrade to f470410aa9be
                    upgrade(directory=migrations_dir, revision="f470410aa9be")
                    db.session.remove()

                    booking_source = db.session.execute(
                        db.select(Booking.booking_source).where(
                            Booking.booking_reference == "BK-MIG-001"
                        )
                    ).scalar_one()
                    self.assertEqual(booking_source, "online")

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

                    # 4. Re-upgrade back to f470410aa9be
                    upgrade(directory=migrations_dir, revision="f470410aa9be")
                    db.session.remove()

                    rev_reup = db.session.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    self.assertEqual(rev_reup, "f470410aa9be")

                    booking_reup_source = db.session.execute(
                        db.select(Booking.booking_source).where(
                            Booking.booking_reference == "BK-MIG-001"
                        )
                    ).scalar_one()
                    self.assertEqual(booking_reup_source, "online")

                    db.session.execute(
                        text("UPDATE rooms SET status = 'cleaning' WHERE id = :rid"),
                        {"rid": room_id},
                    )
                    db.session.commit()
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_d91ac2817c92_nullable_password_hash_upgrade_downgrade_and_safety(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_day11_stage0_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    # Upgrade to pre-Stage-0 revision f470410aa9be
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="f470410aa9be")

                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Existing Customer', 'existing@example.com', '+91-9000010001', 'scrypt:existing_hash', 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to d91ac2817c92 preserves existing users and allows NULL password_hash
                    upgrade(directory=migrations_dir, revision="d91ac2817c92")
                    db.session.remove()

                    rev = db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                    self.assertEqual(rev, "d91ac2817c92")

                    user_cols = {
                        col["name"]: col for col in sa_inspect(db.engine).get_columns("users")
                    }
                    self.assertTrue(user_cols["password_hash"]["nullable"])

                    existing_hash = db.session.execute(
                        text("SELECT password_hash FROM users WHERE email = 'existing@example.com'")
                    ).scalar_one()
                    self.assertEqual(existing_hash, "scrypt:existing_hash")

                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Walkin Null', 'walkin_mig@example.com', '+91-9000010002', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # 2. Downgrade MUST refuse when any user has NULL password_hash
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration d91ac2817c92: 1 user\(s\) currently have NULL password_hash",
                    ):
                        alembic_command.downgrade(alembic_cfg, "f470410aa9be")

                    with self.assertRaises(SystemExit) as exit_cm:
                        downgrade(directory=migrations_dir, revision="f470410aa9be")
                    self.assertEqual(exit_cm.exception.code, 1)

                    rev_after_blocked = db.session.execute(
                        text("SELECT version_num FROM alembic_version")
                    ).scalar_one()
                    self.assertEqual(rev_after_blocked, "d91ac2817c92")
                    null_user_count = db.session.execute(
                        text("SELECT COUNT(*) FROM users WHERE password_hash IS NULL")
                    ).scalar_one()
                    self.assertEqual(null_user_count, 1)
                    db.session.remove()

                    # 3. Once no NULL password_hash rows remain, downgrade succeeds safely
                    db.session.execute(
                        text(
                            "UPDATE users SET password_hash = 'restored_hash' WHERE email = 'walkin_mig@example.com'"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="f470410aa9be")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f470410aa9be",
                    )
                    user_cols_down = {
                        col["name"]: col for col in sa_inspect(db.engine).get_columns("users")
                    }
                    self.assertFalse(user_cols_down["password_hash"]["nullable"])

                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                                "VALUES ('Should Fail', 'fail_mig@example.com', '+91-9000010003', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 4. Re-upgrade back to d91ac2817c92 succeeds
                    upgrade(directory=migrations_dir, revision="d91ac2817c92")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d91ac2817c92",
                    )
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_e7b2a4c91f08_nullable_room_category_rates_upgrade_downgrade_and_safety(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_day11_stage4_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    # Upgrade to pre-Stage-4 revision d91ac2817c92
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="d91ac2817c92")

                    db.session.execute(
                        text(
                            "INSERT INTO branches (name, code, address, city, country, phone, is_active, created_at, updated_at) "
                            "VALUES ('Stage4 Branch', 'HGR-S4-01', 'Road 1', 'Hyderabad', 'India', '+91-40-11118888', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    branch_id = db.session.execute(
                        text("SELECT id FROM branches WHERE code = 'HGR-S4-01'")
                    ).scalar_one()
                    db.session.execute(
                        text(
                            "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                            "VALUES (:bid, 'Priced Deluxe', 750.00, 4500.00, 3, 2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id},
                    )
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to target Stage 4 revision e7b2a4c91f08 preserves existing data and allows NULL rates
                    upgrade(directory=migrations_dir, revision="e7b2a4c91f08")
                    db.session.remove()

                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e7b2a4c91f08",
                    )
                    cat_cols = {
                        col["name"]: col for col in sa_inspect(db.engine).get_columns("room_categories")
                    }
                    self.assertTrue(cat_cols["base_hourly_rate"]["nullable"])
                    self.assertTrue(cat_cols["base_full_day_rate"]["nullable"])

                    existing_cat = db.session.execute(
                        db.select(RoomCategory).where(RoomCategory.name == "Priced Deluxe")
                    ).scalar_one()
                    self.assertEqual(float(existing_cat.base_hourly_rate), 750.0)
                    self.assertEqual(float(existing_cat.base_full_day_rate), 4500.0)

                    # Insert unpriced category and confirm negative rates are still blocked by CHECK
                    db.session.execute(
                        text(
                            "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                            "VALUES (:bid, 'Standard', NULL, NULL, 2, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id},
                    )
                    db.session.commit()

                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                                "VALUES (:bid, 'NegCat', -10.00, NULL, 2, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"bid": branch_id},
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 2. Downgrade MUST refuse when any category has NULL rates
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration e7b2a4c91f08: 1 room_categorie\(s\) currently have NULL",
                    ):
                        alembic_command.downgrade(alembic_cfg, "d91ac2817c92")

                    with self.assertRaises(SystemExit) as exit_cm:
                        downgrade(directory=migrations_dir, revision="d91ac2817c92")
                    self.assertEqual(exit_cm.exception.code, 1)
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e7b2a4c91f08",
                    )
                    db.session.remove()

                    # 3. Once all categories have non-null rates, downgrade succeeds and restores NOT NULL
                    db.session.execute(
                        text(
                            "UPDATE room_categories SET base_hourly_rate = 500.00, base_full_day_rate = 3000.00 "
                            "WHERE name = 'Standard'"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="d91ac2817c92")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d91ac2817c92",
                    )
                    cat_cols_down = {
                        col["name"]: col for col in sa_inspect(db.engine).get_columns("room_categories")
                    }
                    self.assertFalse(cat_cols_down["base_hourly_rate"]["nullable"])
                    self.assertFalse(cat_cols_down["base_full_day_rate"]["nullable"])

                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                                "VALUES (:bid, 'NullAfterDown', NULL, 2000.00, 2, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"bid": branch_id},
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 4. Re-upgrade back to e7b2a4c91f08 succeeds
                    upgrade(directory=migrations_dir, revision="e7b2a4c91f08")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e7b2a4c91f08",
                    )
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_f9c3e1b24a67_guest_snapshots_and_dashboard_notifications(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_stage5b2b_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="e7b2a4c91f08")

                    db.session.execute(
                        text(
                            "INSERT INTO branches (name, code, address, city, country, phone, is_active, created_at, updated_at) "
                            "VALUES ('Stage5B Branch', 'HGR-5B-01', 'Road 1', 'Hyderabad', 'India', '+91-40-11117777', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    branch_id = db.session.execute(
                        text("SELECT id FROM branches WHERE code = 'HGR-5B-01'")
                    ).scalar_one()
                    db.session.execute(
                        text(
                            "INSERT INTO room_categories (branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                            "VALUES (:bid, 'Deluxe', 750.00, 4500.00, 3, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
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
                            "VALUES (:bid, :cid, '101', 1, 'available', 1, '[]', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "cid": cat_id},
                    )
                    room_id = db.session.execute(
                        text("SELECT id FROM rooms WHERE branch_id = :bid"),
                        {"bid": branch_id},
                    ).scalar_one()
                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Existing Guest', 'mig_5b@example.com', '+91-9000012345', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    user_id = db.session.execute(
                        text("SELECT id FROM users WHERE email = 'mig_5b@example.com'")
                    ).scalar_one()
                    db.session.execute(
                        text(
                            "INSERT INTO bookings (booking_reference, branch_id, room_id, user_id, booking_type, booking_source, status, "
                            "check_in_at, check_out_at, guest_count, duration_units, unit_rate, total_amount, created_at, updated_at) "
                            "VALUES ('HGR-MIG-5B01', :bid, :rid, :uid, 'hourly', 'online', 'confirmed', "
                            "'2026-12-20 10:00:00', '2026-12-20 12:00:00', 1, 2, 750.00, 1500.00, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "rid": room_id, "uid": user_id},
                    )
                    booking_id = db.session.execute(
                        text("SELECT id FROM bookings WHERE booking_reference = 'HGR-MIG-5B01'")
                    ).scalar_one()
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to f9c3e1b24a67
                    upgrade(directory=migrations_dir, revision="f9c3e1b24a67")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f9c3e1b24a67",
                    )
                    booking_cols = {
                        col["name"] for col in sa_inspect(db.engine).get_columns("bookings")
                    }
                    self.assertTrue({"guest_name", "guest_email", "guest_phone"}.issubset(booking_cols))
                    notif_cols = {
                        col["name"]
                        for col in sa_inspect(db.engine).get_columns("dashboard_notifications")
                    }
                    self.assertTrue(
                        {
                            "branch_id",
                            "booking_id",
                            "notification_type",
                            "title",
                            "message",
                            "is_read",
                            "read_at",
                            "read_by_user_id",
                        }.issubset(notif_cols)
                    )

                    # Insert notification and verify uniqueness on booking_id
                    db.session.execute(
                        text(
                            "INSERT INTO dashboard_notifications (branch_id, booking_id, notification_type, title, message, is_read, created_at, updated_at) "
                            "VALUES (:bid, :bkid, 'guest_booking_confirmed', 'New Booking', 'Ref HGR-MIG-5B01', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "bkid": booking_id},
                    )
                    db.session.commit()

                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO dashboard_notifications (branch_id, booking_id, notification_type, title, message, is_read, created_at, updated_at) "
                                "VALUES (:bid, :bkid, 'guest_booking_confirmed', 'Dup', 'Dup', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"bid": branch_id, "bkid": booking_id},
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 2. Downgrade blocked while notifications exist
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration f9c3e1b24a67: 1 dashboard_notification\(s\)",
                    ):
                        alembic_command.downgrade(alembic_cfg, "e7b2a4c91f08")
                    db.session.remove()

                    # 3. Clear notifications -> downgrade succeeds cleanly
                    db.session.execute(text("DELETE FROM dashboard_notifications"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="e7b2a4c91f08")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e7b2a4c91f08",
                    )
                    self.assertFalse(
                        sa_inspect(db.engine).has_table("dashboard_notifications")
                    )

                    # 4. Re-upgrade back to f9c3e1b24a67 succeeds
                    upgrade(directory=migrations_dir, revision="f9c3e1b24a67")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f9c3e1b24a67",
                    )
                    self.assertTrue(
                        sa_inspect(db.engine).has_table("dashboard_notifications")
                    )
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_a4d8c2e19b30_expenses_table_upgrade_downgrade_and_safety(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_stage1_expenses_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="f9c3e1b24a67")

                    db.session.execute(
                        text(
                            "INSERT INTO branches (name, code, address, city, country, phone, is_active, created_at, updated_at) "
                            "VALUES ('Expense Mig Branch', 'HGR-EXP-01', 'Road 1', 'Hyderabad', 'India', '+91-40-11116666', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    branch_id = db.session.execute(
                        text("SELECT id FROM branches WHERE code = 'HGR-EXP-01'")
                    ).scalar_one()
                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Mig Owner', 'mig_owner@hotelhgrand.in', NULL, 'hash', 'owner', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    owner_id = db.session.execute(
                        text("SELECT id FROM users WHERE email = 'mig_owner@hotelhgrand.in'")
                    ).scalar_one()
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to a4d8c2e19b30
                    upgrade(directory=migrations_dir, revision="a4d8c2e19b30")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "a4d8c2e19b30",
                    )
                    expense_cols = {
                        col["name"] for col in sa_inspect(db.engine).get_columns("expenses")
                    }
                    self.assertTrue(
                        {
                            "expense_name",
                            "category",
                            "expense_type",
                            "branch_id",
                            "amount",
                            "expense_date",
                            "description",
                            "vendor_name",
                            "payment_method",
                            "receipt_filename",
                            "receipt_storage_key",
                            "receipt_mime_type",
                            "receipt_size_bytes",
                            "notes",
                            "created_by",
                        }.issubset(expense_cols)
                    )

                    # Insert branch and company-wide expenses; verify CHECK constraints
                    db.session.execute(
                        text(
                            "INSERT INTO expenses (expense_name, category, expense_type, branch_id, amount, expense_date, created_by, created_at, updated_at) "
                            "VALUES ('AC Repair', 'Room Maintenance', 'branch', :bid, 2500.50, '2026-12-10', :uid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"bid": branch_id, "uid": owner_id},
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO expenses (expense_name, category, expense_type, branch_id, amount, expense_date, created_by, created_at, updated_at) "
                            "VALUES ('Cloud Software', 'Other', 'company_wide', NULL, 4999.00, '2026-12-11', :uid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        ),
                        {"uid": owner_id},
                    )
                    db.session.commit()

                    # Invalid branch/company_wide mismatch or non-positive amount rejected by DB constraints
                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO expenses (expense_name, category, expense_type, branch_id, amount, expense_date, created_by, created_at, updated_at) "
                                "VALUES ('Bad Branch', 'Other', 'branch', NULL, 100.00, '2026-12-11', :uid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"uid": owner_id},
                        )
                        db.session.commit()
                    db.session.rollback()

                    with self.assertRaises(IntegrityError):
                        db.session.execute(
                            text(
                                "INSERT INTO expenses (expense_name, category, expense_type, branch_id, amount, expense_date, created_by, created_at, updated_at) "
                                "VALUES ('Bad Amount', 'Other', 'company_wide', NULL, 0.00, '2026-12-11', :uid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"uid": owner_id},
                        )
                        db.session.commit()
                    db.session.rollback()
                    db.session.remove()

                    # 2. Downgrade blocked while expenses exist
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration a4d8c2e19b30: 2 expense\(s\)",
                    ):
                        alembic_command.downgrade(alembic_cfg, "f9c3e1b24a67")
                    db.session.remove()

                    # 3. Clear expenses -> downgrade succeeds cleanly
                    db.session.execute(text("DELETE FROM expenses"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="f9c3e1b24a67")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f9c3e1b24a67",
                    )
                    self.assertFalse(sa_inspect(db.engine).has_table("expenses"))

                    # 4. Re-upgrade back to a4d8c2e19b30 succeeds
                    upgrade(directory=migrations_dir, revision="a4d8c2e19b30")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "a4d8c2e19b30",
                    )
                    self.assertTrue(sa_inspect(db.engine).has_table("expenses"))
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_c7e4a9d21f18_user_settings_and_token_version(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_stage2_owner_settings_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="a4d8c2e19b30")

                    db.session.execute(
                        text(
                            "INSERT INTO users (full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) "
                            "VALUES ('Srikanth', 'owner@hotelhgrand.in', NULL, 'hash', 'owner', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to c7e4a9d21f18 preserves users and sets token_version=1
                    upgrade(directory=migrations_dir, revision="c7e4a9d21f18")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c7e4a9d21f18",
                    )
                    user_cols = {
                        col["name"] for col in sa_inspect(db.engine).get_columns("users")
                    }
                    self.assertTrue(
                        {
                            "token_version",
                            "pending_email",
                            "pending_email_token_hash",
                            "pending_email_expires_at",
                        }.issubset(user_cols)
                    )
                    tv = db.session.execute(
                        text("SELECT token_version FROM users WHERE email = 'owner@hotelhgrand.in'")
                    ).scalar_one()
                    self.assertEqual(tv, 1)
                    db.session.remove()

                    # 2. Downgrade cleanly removes columns and preserves existing users
                    downgrade(directory=migrations_dir, revision="a4d8c2e19b30")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "a4d8c2e19b30",
                    )
                    user_cols_down = {
                        col["name"] for col in sa_inspect(db.engine).get_columns("users")
                    }
                    self.assertFalse(
                        {
                            "token_version",
                            "pending_email",
                            "pending_email_token_hash",
                            "pending_email_expires_at",
                        }.intersection(user_cols_down)
                    )

                    # 3. Re-upgrade back to c7e4a9d21f18 succeeds
                    upgrade(directory=migrations_dir, revision="c7e4a9d21f18")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c7e4a9d21f18",
                    )
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_d9f3a1b72e40_razorpay_gateway_tables_upgrade_downgrade(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_razorpay_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="c7e4a9d21f18")

                    # Seed an existing guest_booking_confirmed notification to verify event_key backfill
                    db.session.execute(
                        text(
                            "INSERT INTO dashboard_notifications "
                            "(branch_id, booking_id, notification_type, title, message, is_read, created_at, updated_at) "
                            "VALUES (1, 10, 'guest_booking_confirmed', 'Existing', 'Existing msg', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade to d9f3a1b72e40
                    upgrade(directory=migrations_dir, revision="d9f3a1b72e40")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d9f3a1b72e40",
                    )
                    inspector = sa_inspect(db.engine)
                    self.assertTrue(inspector.has_table("payment_attempts"))
                    self.assertTrue(inspector.has_table("payment_webhook_events"))
                    payment_cols = {c["name"] for c in inspector.get_columns("payments")}
                    self.assertTrue(
                        {"post_cancellation", "requires_investigation", "investigation_status"}.issubset(
                            payment_cols
                        )
                    )
                    notif_cols = {
                        c["name"] for c in inspector.get_columns("dashboard_notifications")
                    }
                    self.assertTrue({"payment_id", "event_key"}.issubset(notif_cols))
                    backfilled_key = db.session.execute(
                        text("SELECT event_key FROM dashboard_notifications WHERE booking_id = 10")
                    ).scalar_one()
                    self.assertEqual(backfilled_key, "guest_booking_confirmed:10")
                    db.session.remove()

                    # 2. Downgrade cleanly removes tables and restores single-booking notification schema
                    downgrade(directory=migrations_dir, revision="c7e4a9d21f18")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c7e4a9d21f18",
                    )
                    inspector_down = sa_inspect(db.engine)
                    self.assertFalse(inspector_down.has_table("payment_attempts"))
                    self.assertFalse(inspector_down.has_table("payment_webhook_events"))
                    notif_cols_down = {
                        c["name"] for c in inspector_down.get_columns("dashboard_notifications")
                    }
                    self.assertFalse({"payment_id", "event_key"}.intersection(notif_cols_down))

                    # 3. Re-upgrade to d9f3a1b72e40 succeeds
                    upgrade(directory=migrations_dir, revision="d9f3a1b72e40")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d9f3a1b72e40",
                    )
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_e1b4c8d92a11_booking_idempotency_records_upgrade_downgrade(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_booking_idempotency_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="d9f3a1b72e40")
                    db.session.remove()

                    # 1. Upgrade to e1b4c8d92a11
                    upgrade(directory=migrations_dir, revision="e1b4c8d92a11")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e1b4c8d92a11",
                    )
                    inspector = sa_inspect(db.engine)
                    self.assertTrue(inspector.has_table("booking_idempotency_records"))
                    cols = {
                        c["name"] for c in inspector.get_columns("booking_idempotency_records")
                    }
                    self.assertTrue(
                        {
                            "id",
                            "idempotency_key",
                            "request_hash",
                            "booking_id",
                            "token_expires_at",
                            "created_at",
                            "updated_at",
                        }.issubset(cols)
                    )
                    uq_cols = {
                        tuple(uq["column_names"])
                        for uq in inspector.get_unique_constraints("booking_idempotency_records")
                    }
                    self.assertIn(("idempotency_key",), uq_cols)
                    self.assertIn(("booking_id",), uq_cols)

                    # 2. Downgrade protection refuses drop when records exist
                    db.session.execute(
                        text(
                            "INSERT INTO booking_idempotency_records "
                            "(idempotency_key, request_hash, booking_id, token_expires_at, created_at, updated_at) "
                            "VALUES ('11111111-1111-4111-8111-111111111111', "
                            "'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', "
                            "1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration e1b4c8d92a11: 1 booking_idempotency_record\(s\) exist",
                    ):
                        alembic_command.downgrade(alembic_cfg, "d9f3a1b72e40")

                    with self.assertRaises(SystemExit) as exit_cm:
                        downgrade(directory=migrations_dir, revision="d9f3a1b72e40")
                    self.assertEqual(exit_cm.exception.code, 1)

                    # 3. Clearing rows allows clean downgrade to d9f3a1b72e40 and re-upgrade to head
                    db.session.execute(text("DELETE FROM booking_idempotency_records"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="d9f3a1b72e40")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d9f3a1b72e40",
                    )
                    self.assertFalse(sa_inspect(db.engine).has_table("booking_idempotency_records"))

                    upgrade(directory=migrations_dir, revision="head")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c4e8a2b91d10",
                    )
                    self.assertTrue(sa_inspect(db.engine).has_table("booking_idempotency_records"))
                finally:
                    db.session.remove()
                    db.engine.dispose()

    def test_f3a9b2c1d405_users_phone_e164_upgrade_downgrade_and_audit_cli(self):
        migrations_dir = str(BACKEND_DIR / "migrations")

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "disposable_phone_e164_migration.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}",
                    "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                }
            )

            with app.app_context():
                def _disable_sqlite_fk(dbapi_connection, connection_record):
                    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
                        cursor = dbapi_connection.cursor()
                        cursor.execute("PRAGMA foreign_keys=OFF")
                        cursor.close()

                event.listen(db.engine, "connect", _disable_sqlite_fk)
                db.engine.dispose()
                try:
                    upgrade(directory=migrations_dir, revision="494ca5c7e1c0")
                    stamp(directory=migrations_dir, revision="5330f61f8a2f")
                    upgrade(directory=migrations_dir, revision="e1b4c8d92a11")
                    db.session.remove()

                    # Seed historical users at e1b4c8d92a11 before upgrade:
                    # 1) clean '+' prefixed customer (unique canonical)
                    # 2) two colliding legacy rows (+91 9811100001 & +91-98111-00001)
                    # 3) ambiguous/unprefixed row ('9822200002') & nullable phone staff row
                    db.session.execute(
                        text(
                            "INSERT INTO branches (id, name, code, address, city, country, phone, is_active, created_at, updated_at) "
                            "VALUES (1, 'HYD', 'HGR-HYD-01', 'Road', 'Hyderabad', 'India', '+91-40-40001001', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO room_categories (id, branch_id, name, base_hourly_rate, base_full_day_rate, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                            "VALUES (1, 1, 'Deluxe', 750.00, 4500.00, 2, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO rooms (id, branch_id, category_id, room_number, floor, status, is_ac, amenities, is_active, created_at, updated_at) "
                            "VALUES (1, 1, 1, '101', 1, 'available', 1, '[]', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO users (id, full_name, email, phone, password_hash, role, branch_id, is_active, created_at, updated_at) VALUES "
                            "(10, 'Legacy Unique', 'uniq@example.com', '+91 98000 11111', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(11, 'Collision One', 'col1@example.com', '+91 98111 00001', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(12, 'Collision Two', 'col2@example.com', '+91-98111-00001', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(13, 'Unprefixed Cust', 'unpref@example.com', '9822200002', NULL, 'customer', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(14, 'Staff NoPhone', 'staff.nophone@example.com', NULL, 'hash', 'owner', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO bookings (id, booking_reference, branch_id, room_id, user_id, booking_type, booking_source, status, check_in_at, check_out_at, guest_count, duration_units, unit_rate, total_amount, guest_name, guest_email, guest_phone, created_at, updated_at) "
                            "VALUES (50, 'HGR-MIG-P2C4', 1, 1, 10, 'hourly', 'online', 'confirmed', '2026-12-20 10:00:00', '2026-12-20 12:00:00', 1, 2, 750.00, 1500.00, 'Legacy Unique', 'uniq@example.com', '+91 98000 11111', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # 1. Upgrade adds nullable phone_e164 without mutating existing data or failing on collisions
                    upgrade(directory=migrations_dir, revision="f3a9b2c1d405")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f3a9b2c1d405",
                    )
                    user_cols = {c["name"] for c in sa_inspect(db.engine).get_columns("users")}
                    self.assertIn("phone_e164", user_cols)
                    uq_cols = {
                        tuple(uq["column_names"])
                        for uq in sa_inspect(db.engine).get_unique_constraints("users")
                    }
                    self.assertIn(("phone_e164",), uq_cols)

                    # All existing user IDs, raw phone values, and booking guest_phone snapshots are preserved verbatim
                    u10_phone, u10_e164 = db.session.execute(
                        text("SELECT phone, phone_e164 FROM users WHERE id = 10")
                    ).one()
                    self.assertEqual(u10_phone, "+91 98000 11111")
                    self.assertIsNone(u10_e164)
                    self.assertEqual(
                        db.session.execute(
                            text("SELECT guest_phone FROM bookings WHERE id = 50")
                        ).scalar_one(),
                        "+91 98000 11111",
                    )

                    # 2. Read-only audit CLI defaults to read-only, prints no PII, flags collisions & unprefixed
                    runner = app.test_cli_runner()
                    dry_res = runner.invoke(args=["audit-phone-e164"])
                    self.assertEqual(dry_res.exit_code, 0, dry_res.output)
                    self.assertIn("[READ-ONLY AUDIT]", dry_res.output)
                    self.assertIn("eligible=1", dry_res.output)
                    self.assertIn("collision_groups=1", dry_res.output)
                    self.assertIn("invalid_or_ambiguous=1", dry_res.output)
                    self.assertIn("user_ids=[11, 12]", dry_res.output)
                    for secret_pii in ("uniq@example.com", "98000", "98111", "9822200002", "Legacy Unique", "Collision One"):
                        self.assertNotIn(secret_pii, dry_res.output)
                    # Dry-run leaves phone_e164 NULL
                    self.assertIsNone(
                        db.session.execute(text("SELECT phone_e164 FROM users WHERE id = 10")).scalar_one()
                    )

                    # 3. --apply backfills ONLY non-colliding canonical rows; leaves colliding & unprefixed NULL
                    apply_res = runner.invoke(args=["audit-phone-e164", "--apply"])
                    self.assertEqual(apply_res.exit_code, 0, apply_res.output)
                    self.assertIn("[APPLY]", apply_res.output)
                    self.assertIn("backfilled=1", apply_res.output)
                    self.assertEqual(
                        db.session.execute(text("SELECT phone_e164 FROM users WHERE id = 10")).scalar_one(),
                        "+919800011111",
                    )
                    self.assertEqual(
                        db.session.execute(text("SELECT phone FROM users WHERE id = 10")).scalar_one(),
                        "+91 98000 11111",
                    )
                    self.assertIsNone(
                        db.session.execute(text("SELECT phone_e164 FROM users WHERE id = 11")).scalar_one()
                    )
                    self.assertIsNone(
                        db.session.execute(text("SELECT phone_e164 FROM users WHERE id = 12")).scalar_one()
                    )
                    self.assertIsNone(
                        db.session.execute(text("SELECT phone_e164 FROM users WHERE id = 13")).scalar_one()
                    )

                    # 4. Downgrade guard refuses drop while phone_e164 is populated
                    db.session.remove()
                    alembic_cfg = migrate.get_config(migrations_dir)
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration f3a9b2c1d405: 1 user row\(s\) have populated phone_e164",
                    ):
                        alembic_command.downgrade(alembic_cfg, "e1b4c8d92a11")

                    # 5. Clearing phone_e164 permits clean downgrade and re-upgrade without touching users.phone/bookings
                    db.session.execute(text("UPDATE users SET phone_e164 = NULL"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="e1b4c8d92a11")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e1b4c8d92a11",
                    )
                    self.assertNotIn(
                        "phone_e164",
                        {c["name"] for c in sa_inspect(db.engine).get_columns("users")},
                    )
                    self.assertEqual(
                        db.session.execute(text("SELECT phone FROM users WHERE id = 10")).scalar_one(),
                        "+91 98000 11111",
                    )
                    self.assertEqual(
                        db.session.execute(text("SELECT guest_phone FROM bookings WHERE id = 50")).scalar_one(),
                        "+91 98000 11111",
                    )

                    upgrade(directory=migrations_dir, revision="f3a9b2c1d405")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f3a9b2c1d405",
                    )

                    # 6. Upgrade to a9d4e2f18c03 adds whatsapp, google_maps_url and allows NULL address
                    upgrade(directory=migrations_dir, revision="a9d4e2f18c03")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "a9d4e2f18c03",
                    )
                    branch_cols = {c["name"]: c for c in sa_inspect(db.engine).get_columns("branches")}
                    self.assertIn("whatsapp", branch_cols)
                    self.assertIn("google_maps_url", branch_cols)
                    self.assertTrue(branch_cols["address"]["nullable"])

                    db.session.execute(
                        text(
                            "INSERT INTO branches (id, name, code, address, city, state, country, phone, whatsapp, google_maps_url, is_active, created_at, updated_at) "
                            "VALUES (99, 'Hastinapuram', 'HGR-HYD-99', NULL, 'Hyderabad', 'Telangana', 'India', '8328441629', '8328441629', 'https://www.google.com/maps/place/HOTEL+H+GRAND/@17.3257908,78.5574845,17z/', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    # Guarded downgrade refuses NOT NULL restoration while NULL address exists
                    with self.assertRaisesRegex(
                        RuntimeError,
                        r"Cannot downgrade migration a9d4e2f18c03: 1 branch row\(s\) have NULL address",
                    ):
                        alembic_command.downgrade(alembic_cfg, "f3a9b2c1d405")

                    db.session.execute(text("DELETE FROM branches WHERE id = 99"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="f3a9b2c1d405")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f3a9b2c1d405",
                    )
                    branch_cols_after = {c["name"] for c in sa_inspect(db.engine).get_columns("branches")}
                    self.assertNotIn("whatsapp", branch_cols_after)
                    self.assertNotIn("google_maps_url", branch_cols_after)

                    upgrade(directory=migrations_dir, revision="a9d4e2f18c03")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "a9d4e2f18c03",
                    )

                    # 7. Upgrade to c2e7b4a9d810 adds branch_pricing_rules, pricing_audit_logs, and booking snapshots
                    upgrade(directory=migrations_dir, revision="c2e7b4a9d810")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c2e7b4a9d810",
                    )
                    inspector = sa_inspect(db.engine)
                    self.assertTrue(inspector.has_table("branch_pricing_rules"))
                    self.assertTrue(inspector.has_table("pricing_audit_logs"))
                    booking_cols = {c["name"] for c in inspector.get_columns("bookings")}
                    for expected_col in (
                        "pricing_rule_id",
                        "pricing_mode",
                        "base_package_price",
                        "extra_person_count",
                        "extra_person_fee_total",
                        "pricing_snapshot",
                    ):
                        self.assertIn(expected_col, booking_cols)

                    db.session.execute(
                        text(
                            "INSERT INTO branches (id, name, code, address, city, state, country, phone, is_active, created_at, updated_at) "
                            "VALUES (100, 'Pricing Mig', 'HGR-MIG-100', NULL, 'Hyderabad', 'Telangana', 'India', '8328441629', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO branch_pricing_rules (id, branch_id, category_id, is_ac, duration_hours, package_price, included_occupancy, is_active, created_at, updated_at) "
                            "VALUES (100, 100, NULL, 0, 2, 599.00, 2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    with self.assertRaisesRegex(RuntimeError, r"Cannot downgrade migration c2e7b4a9d810"):
                        alembic_command.downgrade(alembic_cfg, "a9d4e2f18c03")

                    db.session.execute(text("DELETE FROM branch_pricing_rules WHERE id = 100"))
                    db.session.execute(text("DELETE FROM branches WHERE id = 100"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="a9d4e2f18c03")
                    self.assertFalse(sa_inspect(db.engine).has_table("branch_pricing_rules"))
                    self.assertFalse(sa_inspect(db.engine).has_table("pricing_audit_logs"))

                    upgrade(directory=migrations_dir, revision="c2e7b4a9d810")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "c2e7b4a9d810",
                    )

                    # 8. Upgrade to d4f8c1e29a07 on empty branches safely leaves 0 pricing rows,
                    # and when the 4 real branches exist, seeds 52 rules + 52 audit logs idempotently.
                    for idx, bname in enumerate(("Hastinapuram", "Panjagutta", "Hayathnagar", "LB Nagar"), start=201):
                        db.session.execute(
                            text(
                                "INSERT INTO branches (id, name, code, address, city, state, country, phone, is_active, created_at, updated_at) "
                                "VALUES (:id, :name, :code, NULL, 'Hyderabad', 'Telangana', 'India', '8328441629', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"id": idx, "name": bname, "code": f"HGR-R-{idx}"},
                        )
                        db.session.execute(
                            text(
                                "INSERT INTO room_categories (id, branch_id, name, max_occupancy, min_booking_hours, is_active, created_at, updated_at) "
                                "VALUES (:cid, :bid, 'Standard', 2, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            ),
                            {"cid": idx + 100, "bid": idx},
                        )
                    db.session.commit()
                    db.session.remove()

                    upgrade(directory=migrations_dir, revision="d4f8c1e29a07")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "d4f8c1e29a07",
                    )
                    self.assertEqual(
                        db.session.execute(text("SELECT COUNT(*) FROM branch_pricing_rules")).scalar_one(),
                        52,
                    )
                    self.assertEqual(
                        db.session.execute(text("SELECT COUNT(*) FROM pricing_audit_logs")).scalar_one(),
                        52,
                    )

                    downgrade(directory=migrations_dir, revision="c2e7b4a9d810")
                    self.assertEqual(
                        db.session.execute(text("SELECT COUNT(*) FROM branch_pricing_rules")).scalar_one(),
                        0,
                    )
                    upgrade(directory=migrations_dir, revision="d4f8c1e29a07")
                    self.assertEqual(
                        db.session.execute(text("SELECT COUNT(*) FROM branch_pricing_rules")).scalar_one(),
                        52,
                    )

                    # 9. Upgrade to e5a1f3c89b02 sets max_occupancy = 4 on all four real Standard categories
                    upgrade(directory=migrations_dir, revision="e5a1f3c89b02")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "e5a1f3c89b02",
                    )
                    occ_values = db.session.execute(
                        text("SELECT DISTINCT max_occupancy FROM room_categories WHERE id IN (301, 302, 303, 304)")
                    ).scalars().all()
                    self.assertEqual(occ_values, [4])

                    downgrade(directory=migrations_dir, revision="d4f8c1e29a07")
                    self.assertEqual(
                        db.session.execute(
                            text("SELECT DISTINCT max_occupancy FROM room_categories WHERE id IN (301, 302, 303, 304)")
                        ).scalars().all(),
                        [2],
                    )
                    upgrade(directory=migrations_dir, revision="e5a1f3c89b02")
                    self.assertEqual(
                        db.session.execute(
                            text("SELECT DISTINCT max_occupancy FROM room_categories WHERE id IN (301, 302, 303, 304)")
                        ).scalars().all(),
                        [4],
                    )

                    # 10. Upgrade to f8c2d9a14e70 creates customer_feedbacks with unique booking & rating check,
                    # guarded downgrade refuses if rows exist, and clean downgrade + re-upgrade work.
                    upgrade(directory=migrations_dir, revision="f8c2d9a14e70")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f8c2d9a14e70",
                    )
                    self.assertTrue(sa_inspect(db.engine).has_table("customer_feedbacks"))
                    fb_cols = {
                        c["name"] for c in sa_inspect(db.engine).get_columns("customer_feedbacks")
                    }
                    for expected_col in ("id", "booking_id", "branch_id", "rating", "comment", "created_at", "updated_at"):
                        self.assertIn(expected_col, fb_cols)

                    db.session.execute(
                        text(
                            "INSERT INTO users (id, full_name, email, phone, role, branch_id, is_active, token_version, created_at, updated_at) "
                            "VALUES (501, 'FB Guest', 'fb.mig@example.com', '+919876500501', 'customer', NULL, 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO rooms (id, branch_id, category_id, room_number, floor, is_ac, status, is_active, created_at, updated_at) "
                            "VALUES (501, 201, 301, '501', '5', 0, 'available', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO bookings (id, booking_reference, branch_id, room_id, user_id, booking_type, booking_source, status, check_in_at, check_out_at, guest_count, duration_units, unit_rate, total_amount, created_at, updated_at) "
                            "VALUES (501, 'HGR-MIG-FB1', 201, 501, 501, 'hourly', 'online', 'checked_out', CURRENT_TIMESTAMP, datetime(CURRENT_TIMESTAMP, '+2 hours'), 2, 2, 599.00, 599.00, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.execute(
                        text(
                            "INSERT INTO customer_feedbacks (id, booking_id, branch_id, rating, comment, created_at, updated_at) "
                            "VALUES (501, 501, 201, 5, 'Clean room', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    db.session.commit()
                    db.session.remove()

                    with self.assertRaisesRegex(RuntimeError, r"Cannot downgrade migration f8c2d9a14e70"):
                        alembic_command.downgrade(alembic_cfg, "e5a1f3c89b02")

                    db.session.execute(text("DELETE FROM customer_feedbacks WHERE id = 501"))
                    db.session.execute(text("DELETE FROM bookings WHERE id = 501"))
                    db.session.execute(text("DELETE FROM rooms WHERE id = 501"))
                    db.session.execute(text("DELETE FROM users WHERE id = 501"))
                    db.session.commit()
                    db.session.remove()

                    downgrade(directory=migrations_dir, revision="e5a1f3c89b02")
                    self.assertFalse(sa_inspect(db.engine).has_table("customer_feedbacks"))

                    upgrade(directory=migrations_dir, revision="f8c2d9a14e70")
                    self.assertEqual(
                        db.session.execute(text("SELECT version_num FROM alembic_version")).scalar_one(),
                        "f8c2d9a14e70",
                    )
                    self.assertTrue(sa_inspect(db.engine).has_table("customer_feedbacks"))

                    upgrade(directory=migrations_dir, revision="d8b4f1a92e30")
                    branch_cols_final = {c["name"] for c in sa_inspect(db.engine).get_columns("branches")}
                    self.assertIn("latitude", branch_cols_final)
                    self.assertIn("longitude", branch_cols_final)

                    downgrade(directory=migrations_dir, revision="c7a8e1f29d10")
                    branch_cols_prev = {c["name"] for c in sa_inspect(db.engine).get_columns("branches")}
                    self.assertNotIn("latitude", branch_cols_prev)
                    self.assertNotIn("longitude", branch_cols_prev)
                    upgrade(directory=migrations_dir, revision="d8b4f1a92e30")
                finally:
                    db.session.remove()
                    db.engine.dispose()


if __name__ == "__main__":
    unittest.main()

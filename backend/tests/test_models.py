import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from flask import Flask
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db, migrate
from app.models import (
    Booking,
    Branch,
    Payment,
    Room,
    RoomCategory,
    User,
)


@event.listens_for(Engine, "connect")
def _enable_sqlite_foreign_keys(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


def create_sqlite_test_app() -> Flask:
    """Create an isolated Flask app backed by in-memory SQLite for model tests."""
    app = Flask(__name__)
    app.config["TESTING"] = True
    app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///:memory:"
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    db.init_app(app)
    migrate.init_app(app, db)
    return app


class TestAppModelRegistration(unittest.TestCase):
    """Verify models are registered with Flask-SQLAlchemy and Flask-Migrate."""

    def test_create_app_registers_all_tables_without_connecting(self):
        app = create_app()
        with app.app_context():
            expected_tables = {
                "branches",
                "users",
                "room_categories",
                "rooms",
                "bookings",
                "payments",
            }
            self.assertTrue(expected_tables.issubset(set(db.metadata.tables.keys())))
            self.assertIs(migrate.db, db)


class TestHotelModels(unittest.TestCase):
    """Isolated tests for SQLAlchemy models, constraints, and cross-field rules."""

    def setUp(self):
        self.app = create_sqlite_test_app()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch_a = Branch(
            name="HotelHGrand Central",
            code="hgr-blr-01",
            address="100 MG Road",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            postal_code="560001",
            phone="+91-80-12345678",
            email="Central@HotelHGrand.com",
        )
        self.branch_b = Branch(
            name="HotelHGrand Airport",
            code="HGR-DEL-01",
            address="22 Aerocity",
            city="New Delhi",
            state="Delhi",
            country="India",
            postal_code="110037",
            phone="+91-11-87654321",
        )
        db.session.add_all([self.branch_a, self.branch_b])
        db.session.flush()

        self.cat_a = RoomCategory(
            branch_id=self.branch_a.id,
            name="Deluxe",
            description="Deluxe room",
            base_hourly_rate=Decimal("750.00"),
            base_full_day_rate=Decimal("4500.00"),
            max_occupancy=3,
            min_booking_hours=2,
        )
        self.cat_b = RoomCategory(
            branch_id=self.branch_b.id,
            name="Deluxe",
            description="Airport deluxe room",
            base_hourly_rate=Decimal("900.00"),
            base_full_day_rate=Decimal("5200.00"),
            max_occupancy=2,
            min_booking_hours=1,
        )
        db.session.add_all([self.cat_a, self.cat_b])
        db.session.flush()

        self.room_a = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="101",
            floor=1,
        )
        self.room_b = Room(
            branch_id=self.branch_b.id,
            category_id=self.cat_b.id,
            room_number="101",
            floor=1,
        )
        db.session.add_all([self.room_a, self.room_b])
        db.session.flush()

        self.customer = User(
            full_name="Asha Rao",
            email="Asha@Example.com",
            phone="+919876543210",
            password_hash="hashed_secret_1",
            role="customer",
        )
        db.session.add(self.customer)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def test_branch_and_user_normalization(self):
        self.assertEqual(self.branch_a.code, "HGR-BLR-01")
        self.assertEqual(self.branch_a.email, "central@hotelhgrand.com")
        self.assertEqual(self.customer.email, "asha@example.com")

    def test_role_and_branch_assignment_order_independence(self):
        # branch_id assigned before role
        manager_1 = User(
            branch_id=self.branch_a.id,
            role="branch_manager",
            full_name="Manager One",
            email="mgr1@hotelhgrand.com",
            password_hash="hash1",
        )
        # role assigned before relationship
        manager_2 = User(
            role="branch_manager",
            branch=self.branch_b,
            full_name="Manager Two",
            email="mgr2@hotelhgrand.com",
            password_hash="hash2",
        )
        owner = User(
            full_name="Owner User",
            email="owner@hotelhgrand.com",
            password_hash="hash3",
            role="owner",
        )
        db.session.add_all([manager_1, manager_2, owner])
        db.session.commit()

        self.assertEqual(manager_1.branch_id, self.branch_a.id)
        self.assertEqual(manager_2.branch_id, self.branch_b.id)
        self.assertIsNone(owner.branch_id)

    def test_branch_manager_without_branch_fails_before_flush(self):
        invalid_mgr = User(
            full_name="No Branch Manager",
            email="nobm@hotelhgrand.com",
            password_hash="hash",
            role="branch_manager",
        )
        db.session.add(invalid_mgr)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_owner_and_customer_with_branch_fail_before_flush(self):
        for role in ("owner", "customer"):
            invalid_user = User(
                full_name=f"Bad {role}",
                email=f"bad_{role}@hotelhgrand.com",
                password_hash="hash",
                role=role,
                branch_id=self.branch_a.id,
            )
            db.session.add(invalid_user)
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

    def test_nullable_password_hash_allowed_only_for_customers(self):
        walk_in = User(
            full_name="Passwordless Walk-In",
            email="pwless_model@hotelhgrand.com",
            phone="+91-9888811111",
            password_hash=None,
            role="customer",
        )
        db.session.add(walk_in)
        db.session.commit()
        self.assertIsNone(walk_in.password_hash)
        self.assertFalse(walk_in.check_password("Anything123!"))

        for staff_role, bid in (("owner", None), ("branch_manager", self.branch_a.id)):
            invalid_staff = User(
                full_name=f"No PW {staff_role}",
                email=f"nopw_{staff_role}@hotelhgrand.com",
                password_hash=None,
                role=staff_role,
                branch_id=bid,
            )
            db.session.add(invalid_staff)
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

        blank_pw_customer = User(
            full_name="Blank PW Customer",
            email="blankpw@hotelhgrand.com",
            password_hash="   ",
            role="customer",
        )
        db.session.add(blank_pw_customer)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_db_check_constraint_enforces_role_branch_rule(self):
        with self.assertRaises(IntegrityError):
            db.session.execute(
                text(
                    "INSERT INTO users (full_name, email, password_hash, role, branch_id, is_active, created_at, updated_at) "
                    "VALUES ('Raw Bad BM', 'rawbm@example.com', 'hash', 'branch_manager', NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                )
            )
        db.session.rollback()

        with self.assertRaises(IntegrityError):
            db.session.execute(
                text(
                    "INSERT INTO users (full_name, email, password_hash, role, branch_id, is_active, created_at, updated_at) "
                    "VALUES ('Raw Bad Owner', 'rawowner@example.com', 'hash', 'owner', :bid, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                ),
                {"bid": self.branch_a.id},
            )
        db.session.rollback()

    def test_room_must_match_category_branch(self):
        mismatched_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_b.id,
            room_number="102",
        )
        db.session.add(mismatched_room)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

        # Also test with ORM relationship objects before flush
        new_branch = Branch(
            name="Branch C",
            code="HGR-MUM-01",
            address="Marine Drive",
            city="Mumbai",
            country="India",
            phone="+91-22-11112222",
        )
        mismatched_rel_room = Room(
            branch=new_branch,
            category=self.cat_a,
            room_number="201",
        )
        db.session.add_all([new_branch, mismatched_rel_room])
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_booking_must_match_room_branch(self):
        now = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
        mismatched_booking = Booking(
            booking_reference="HGR-ERR-001",
            branch_id=self.branch_a.id,
            room_id=self.room_b.id,
            user_id=self.customer.id,
            booking_type="hourly",
            check_in_at=now,
            check_out_at=now + timedelta(hours=3),
            guest_count=2,
            duration_units=3,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("2250.00"),
        )
        db.session.add(mismatched_booking)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_hourly_and_full_day_bookings_and_price_snapshot_preservation(self):
        t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
        hourly_booking = Booking(
            booking_reference="HGR-HR-001",
            branch_id=self.branch_a.id,
            room_id=self.room_a.id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=t0,
            check_out_at=t0 + timedelta(hours=4),
            guest_count=2,
            duration_units=4,
            unit_rate=self.cat_a.base_hourly_rate,
            total_amount=self.cat_a.base_hourly_rate * 4,
        )
        full_day_booking = Booking(
            booking_reference="HGR-FD-001",
            branch_id=self.branch_b.id,
            room_id=self.room_b.id,
            user_id=self.customer.id,
            booking_type="full_day",
            status="pending",
            check_in_at=t0,
            check_out_at=t0 + timedelta(days=2),
            guest_count=1,
            duration_units=2,
            unit_rate=self.cat_b.base_full_day_rate,
            total_amount=self.cat_b.base_full_day_rate * 2,
        )
        db.session.add_all([hourly_booking, full_day_booking])
        db.session.commit()

        # Later update room category prices; existing bookings keep agreed snapshot
        self.cat_a.base_hourly_rate = Decimal("1200.00")
        self.cat_b.base_full_day_rate = Decimal("7000.00")
        db.session.commit()

        refreshed_hourly = db.session.get(Booking, hourly_booking.id)
        refreshed_full_day = db.session.get(Booking, full_day_booking.id)
        self.assertEqual(refreshed_hourly.unit_rate, Decimal("750.00"))
        self.assertEqual(refreshed_hourly.total_amount, Decimal("3000.00"))
        self.assertEqual(refreshed_full_day.unit_rate, Decimal("5200.00"))
        self.assertEqual(refreshed_full_day.total_amount, Decimal("10400.00"))

    def test_payment_defaults_to_inr_and_validates_branch(self):
        t0 = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
        booking = Booking(
            booking_reference="HGR-PAY-001",
            branch_id=self.branch_a.id,
            room_id=self.room_a.id,
            user_id=self.customer.id,
            booking_type="hourly",
            status="confirmed",
            check_in_at=t0,
            check_out_at=t0 + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        db.session.add(booking)
        db.session.flush()

        payment = Payment(
            booking_id=booking.id,
            branch_id=self.branch_a.id,
            user_id=self.customer.id,
            amount=Decimal("1500.00"),
            payment_method="upi",
            status="completed",
            transaction_reference="TXN-INR-001",
        )
        db.session.add(payment)
        db.session.commit()
        self.assertEqual(payment.currency, "INR")
        self.assertEqual(payment.refunded_amount, Decimal("0.00"))
        self.assertIsNone(payment.refunded_at)
        self.assertIsNone(payment.refund_reason)

        # Partial and full refunded_amount values are valid without altering original amount
        payment.refunded_amount = Decimal("500.00")
        payment.status = "partially_refunded"
        payment.refunded_at = t0 + timedelta(hours=1)
        payment.refund_reason = "Early checkout"
        db.session.commit()
        self.assertEqual(payment.amount, Decimal("1500.00"))
        self.assertEqual(payment.refunded_amount, Decimal("500.00"))

        # Negative refunded_amount or refunded_amount > amount rejected
        for bad_refund in (Decimal("-1.00"), Decimal("1500.01")):
            payment.refunded_amount = bad_refund
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

        # DB check constraint enforces 0 <= refunded_amount <= amount
        with self.assertRaises(IntegrityError):
            db.session.execute(
                text(
                    "UPDATE payments SET refunded_amount = 2000.00 WHERE id = :pid"
                ),
                {"pid": payment.id},
            )
        db.session.rollback()

        mismatched_payment = Payment(
            booking_id=booking.id,
            branch_id=self.branch_b.id,
            user_id=self.customer.id,
            amount=Decimal("500.00"),
            payment_method="card",
        )
        db.session.add(mismatched_payment)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_unique_constraints(self):
        dup_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="101",
        )
        db.session.add(dup_room)
        with self.assertRaises(IntegrityError):
            db.session.flush()
        db.session.rollback()

        dup_cat = RoomCategory(
            branch_id=self.branch_a.id,
            name="Deluxe",
            base_hourly_rate=Decimal("800.00"),
            base_full_day_rate=Decimal("4800.00"),
        )
        db.session.add(dup_cat)
        with self.assertRaises(IntegrityError):
            db.session.flush()
        db.session.rollback()

        dup_email = User(
            full_name="Duplicate Email",
            email="asha@example.com",
            password_hash="hash",
            role="customer",
        )
        db.session.add(dup_email)
        with self.assertRaises(IntegrityError):
            db.session.flush()
        db.session.rollback()

    def test_booking_checkout_after_checkin_enforced(self):
        t0 = datetime(2026, 12, 3, 14, 0, tzinfo=timezone.utc)
        invalid_booking = Booking(
            booking_reference="HGR-TIME-001",
            branch_id=self.branch_a.id,
            room_id=self.room_a.id,
            user_id=self.customer.id,
            booking_type="hourly",
            check_in_at=t0,
            check_out_at=t0,
            guest_count=1,
            duration_units=1,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("750.00"),
        )
        db.session.add(invalid_booking)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

    def test_room_defaults_to_ac_and_supports_non_ac(self):
        self.assertTrue(self.room_a.is_ac)
        non_ac_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="102",
            floor=1,
            is_ac=False,
        )
        db.session.add(non_ac_room)
        db.session.commit()

        refreshed = db.session.get(Room, non_ac_room.id)
        self.assertFalse(refreshed.is_ac)
        self.assertTrue(db.session.get(Room, self.room_a.id).is_ac)

    def test_room_amenities_storage_trimming_dedup_and_validation(self):
        # Default and NULL amenities resolve to empty list
        self.assertEqual(self.room_a.amenities, [])

        raw_null_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="103",
            amenities=None,
        )
        db.session.add(raw_null_room)
        db.session.commit()
        self.assertEqual(db.session.get(Room, raw_null_room.id).amenities, [])

        # Raw SQL NULL in amenities also resolves to [] when read via ORM
        db.session.execute(
            text("UPDATE rooms SET amenities = NULL WHERE id = :rid"),
            {"rid": raw_null_room.id},
        )
        db.session.expire(raw_null_room)
        self.assertEqual(db.session.get(Room, raw_null_room.id).amenities, [])

        # Trimming and case-insensitive deduplication preserving first casing
        room_with_amenities = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="104",
            amenities=["  Wi-Fi ", "TV", "wi-fi", "Work Desk  ", "WORK DESK", "Balcony"],
        )
        db.session.add(room_with_amenities)
        db.session.commit()
        refreshed = db.session.get(Room, room_with_amenities.id)
        self.assertEqual(refreshed.amenities, ["Wi-Fi", "TV", "Work Desk", "Balcony"])

        # Empty/whitespace-only amenity entries, non-list, non-string, and oversized lists rejected
        for invalid_amenities in (
            [""],
            ["Wi-Fi", "   "],
            "Wi-Fi",
            [123],
            ["X" * 51],
            [f"Amenity {i}" for i in range(31)],
        ):
            with self.assertRaises(ValueError):
                Room(
                    branch_id=self.branch_a.id,
                    category_id=self.cat_a.id,
                    room_number="105",
                    amenities=invalid_amenities,
                )

    def test_room_override_validation_and_db_check_constraints(self):
        invalid_cases = [
            {"hourly_rate": Decimal("-0.01")},
            {"full_day_rate": Decimal("-10.00")},
            {"min_booking_hours": 0},
            {"min_booking_hours": -2},
            {"max_occupancy": 0},
            {"max_occupancy": -1},
        ]
        for kwargs in invalid_cases:
            bad_room = Room(
                branch_id=self.branch_a.id,
                category_id=self.cat_a.id,
                room_number="106",
                **kwargs,
            )
            db.session.add(bad_room)
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

        # DB-level check constraints enforce valid bounds on raw SQL updates
        for sql_update in (
            "UPDATE rooms SET hourly_rate = -1.00 WHERE id = :rid",
            "UPDATE rooms SET full_day_rate = -5.00 WHERE id = :rid",
            "UPDATE rooms SET min_booking_hours = 0 WHERE id = :rid",
            "UPDATE rooms SET max_occupancy = 0 WHERE id = :rid",
        ):
            with self.assertRaises(IntegrityError):
                db.session.execute(text(sql_update), {"rid": self.room_a.id})
            db.session.rollback()

    def test_room_effective_inheritance_overrides_and_category_updates(self):
        # self.room_a has NULL overrides -> inherits self.cat_a defaults
        self.assertIsNone(self.room_a.hourly_rate)
        self.assertIsNone(self.room_a.full_day_rate)
        self.assertIsNone(self.room_a.min_booking_hours)
        self.assertIsNone(self.room_a.max_occupancy)
        self.assertEqual(self.room_a.effective_hourly_rate, Decimal("750.00"))
        self.assertEqual(self.room_a.effective_full_day_rate, Decimal("4500.00"))
        self.assertEqual(self.room_a.effective_min_booking_hours, 2)
        self.assertEqual(self.room_a.effective_max_occupancy, 3)

        # Room with explicit overrides takes precedence over category defaults
        overridden_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="107",
            is_ac=False,
            hourly_rate=Decimal("600.00"),
            full_day_rate=Decimal("3800.00"),
            min_booking_hours=3,
            max_occupancy=4,
        )
        db.session.add(overridden_room)
        db.session.commit()

        self.assertEqual(overridden_room.effective_hourly_rate, Decimal("600.00"))
        self.assertEqual(overridden_room.effective_full_day_rate, Decimal("3800.00"))
        self.assertEqual(overridden_room.effective_min_booking_hours, 3)
        self.assertEqual(overridden_room.effective_max_occupancy, 4)

        # Updating category defaults affects only rooms inheriting those values
        self.cat_a.base_hourly_rate = Decimal("850.00")
        self.cat_a.base_full_day_rate = Decimal("5000.00")
        self.cat_a.min_booking_hours = 4
        self.cat_a.max_occupancy = 5
        db.session.commit()

        db.session.refresh(self.room_a)
        db.session.refresh(overridden_room)
        self.assertEqual(self.room_a.effective_hourly_rate, Decimal("850.00"))
        self.assertEqual(self.room_a.effective_full_day_rate, Decimal("5000.00"))
        self.assertEqual(self.room_a.effective_min_booking_hours, 4)
        self.assertEqual(self.room_a.effective_max_occupancy, 5)

        self.assertEqual(overridden_room.effective_hourly_rate, Decimal("600.00"))
        self.assertEqual(overridden_room.effective_full_day_rate, Decimal("3800.00"))
        self.assertEqual(overridden_room.effective_min_booking_hours, 3)
        self.assertEqual(overridden_room.effective_max_occupancy, 4)
        self.assertEqual(overridden_room.category_id, self.cat_a.id)
        self.assertEqual(overridden_room.branch_id, self.branch_a.id)

    def test_room_cleaning_status_valid_and_invalid_rejected(self):
        cleaning_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="108",
            status="cleaning",
        )
        db.session.add(cleaning_room)
        db.session.commit()
        self.assertEqual(db.session.get(Room, cleaning_room.id).status, "cleaning")

        # Invalid status rejected at model validation and DB constraint levels
        bad_room = Room(
            branch_id=self.branch_a.id,
            category_id=self.cat_a.id,
            room_number="109",
            status="renovating",
        )
        db.session.add(bad_room)
        with self.assertRaises(ValueError):
            db.session.flush()
        db.session.rollback()

        with self.assertRaises(IntegrityError):
            db.session.execute(
                text("UPDATE rooms SET status = 'renovating' WHERE id = :rid"),
                {"rid": cleaning_room.id},
            )
        db.session.rollback()

    def test_booking_source_default_valid_values_and_rejection(self):
        t0 = datetime(2026, 12, 10, 10, 0, tzinfo=timezone.utc)

        # Default booking_source is 'online'
        default_booking = Booking(
            booking_reference="HGR-SRC-DEF",
            branch_id=self.branch_a.id,
            room_id=self.room_a.id,
            user_id=self.customer.id,
            booking_type="hourly",
            check_in_at=t0,
            check_out_at=t0 + timedelta(hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("750.00"),
            total_amount=Decimal("1500.00"),
        )
        db.session.add(default_booking)
        db.session.commit()
        self.assertEqual(db.session.get(Booking, default_booking.id).booking_source, "online")

        # All three valid booking sources accepted
        for idx, source in enumerate(("online", "offline", "walk_in"), start=1):
            b = Booking(
                booking_reference=f"HGR-SRC-{idx}",
                branch_id=self.branch_a.id,
                room_id=self.room_a.id,
                user_id=self.customer.id,
                booking_type="hourly",
                booking_source=source,
                check_in_at=t0 + timedelta(hours=3 * idx),
                check_out_at=t0 + timedelta(hours=3 * idx + 2),
                guest_count=1,
                duration_units=2,
                unit_rate=Decimal("750.00"),
                total_amount=Decimal("1500.00"),
            )
            db.session.add(b)
        db.session.commit()

        # Invalid booking_source rejected by model validation and DB check constraint
        for bad_source in ("phone_hack", "", None):
            if bad_source is None:
                # Persistent booking cannot have booking_source set to None
                default_booking.booking_source = None
                with self.assertRaises(ValueError):
                    db.session.flush()
                db.session.rollback()
                continue
            bad_booking = Booking(
                booking_reference="HGR-SRC-BAD",
                branch_id=self.branch_a.id,
                room_id=self.room_a.id,
                user_id=self.customer.id,
                booking_type="hourly",
                booking_source=bad_source,
                check_in_at=t0 + timedelta(days=2),
                check_out_at=t0 + timedelta(days=2, hours=2),
                guest_count=1,
                duration_units=2,
                unit_rate=Decimal("750.00"),
                total_amount=Decimal("1500.00"),
            )
            db.session.add(bad_booking)
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

        with self.assertRaises(IntegrityError):
            db.session.execute(
                text("UPDATE bookings SET booking_source = 'invalid_src' WHERE id = :bid"),
                {"bid": default_booking.id},
            )
        db.session.rollback()

    def test_room_category_allows_null_rates_while_rejecting_negative_rates(self):
        unpriced_cat = RoomCategory(
            branch_id=self.branch_a.id,
            name="Unpriced Standard",
            base_hourly_rate=None,
            base_full_day_rate=None,
        )
        db.session.add(unpriced_cat)
        db.session.flush()

        unpriced_room = Room(
            branch_id=self.branch_a.id,
            category_id=unpriced_cat.id,
            room_number="199",
        )
        db.session.add(unpriced_room)
        db.session.commit()

        refreshed_cat = db.session.get(RoomCategory, unpriced_cat.id)
        refreshed_room = db.session.get(Room, unpriced_room.id)
        self.assertIsNone(refreshed_cat.base_hourly_rate)
        self.assertIsNone(refreshed_cat.base_full_day_rate)
        self.assertIsNone(refreshed_room.effective_hourly_rate)
        self.assertIsNone(refreshed_room.effective_full_day_rate)

        # Negative rates still rejected by ORM validator and DB check constraints
        for kwargs in (
            {"base_hourly_rate": Decimal("-1.00"), "base_full_day_rate": None},
            {"base_hourly_rate": None, "base_full_day_rate": Decimal("-0.01")},
        ):
            bad_cat = RoomCategory(
                branch_id=self.branch_a.id,
                name="Bad Negative",
                **kwargs,
            )
            db.session.add(bad_cat)
            with self.assertRaises(ValueError):
                db.session.flush()
            db.session.rollback()

        for sql_stmt in (
            "UPDATE room_categories SET base_hourly_rate = -1.00 WHERE id = :cid",
            "UPDATE room_categories SET base_full_day_rate = -1.00 WHERE id = :cid",
        ):
            with self.assertRaises(IntegrityError):
                db.session.execute(text(sql_stmt), {"cid": unpriced_cat.id})
            db.session.rollback()


if __name__ == "__main__":
    unittest.main(verbosity=2)

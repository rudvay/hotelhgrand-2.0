import sys
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

from flask_jwt_extended import create_access_token
from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, Payment, Room, RoomCategory, User
from app.services.booking_service import cancel_expired_unpaid_bookings


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestInspectBookingAndRoomStatusSync(unittest.TestCase):
    """Focused tests for notification Inspect Booking details/permissions and room status sync."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branch_1 = Branch(
            name="Hastinapuram",
            code="HGR-HYD-01",
            address="Hastinapuram Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001001",
            is_active=True,
        )
        self.branch_2 = Branch(
            name="Panjagutta",
            code="HGR-HYD-02",
            address="Panjagutta Main Road",
            city="Hyderabad",
            state="Telangana",
            country="India",
            phone="+91-40-40001002",
            is_active=True,
        )
        db.session.add_all([self.branch_1, self.branch_2])
        db.session.flush()

        self.cat_1 = RoomCategory(
            branch_id=self.branch_1.id,
            name="Standard AC",
            base_hourly_rate=Decimal("699.00"),
            base_full_day_rate=Decimal("1799.00"),
            max_occupancy=4,
            min_booking_hours=2,
            is_active=True,
        )
        self.cat_2 = RoomCategory(
            branch_id=self.branch_2.id,
            name="Deluxe AC",
            base_hourly_rate=Decimal("899.00"),
            base_full_day_rate=Decimal("2199.00"),
            max_occupancy=4,
            min_booking_hours=2,
            is_active=True,
        )
        db.session.add_all([self.cat_1, self.cat_2])
        db.session.flush()

        self.room_1 = Room(
            branch_id=self.branch_1.id,
            category_id=self.cat_1.id,
            room_number="101",
            floor=1,
            status="available",
            is_ac=True,
            is_active=True,
        )
        self.room_2 = Room(
            branch_id=self.branch_2.id,
            category_id=self.cat_2.id,
            room_number="201",
            floor=2,
            status="available",
            is_ac=True,
            is_active=True,
        )
        db.session.add_all([self.room_1, self.room_2])
        db.session.flush()

        self.owner = User(
            full_name="Owner Admin",
            email="owner@hotelhgrand.in",
            role="owner",
            is_active=True,
        )
        self.owner.set_password("OwnerStrong!123")

        self.mgr_1 = User(
            full_name="Hastinapuram Manager",
            email="mgr1@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branch_1.id,
            is_active=True,
        )
        self.mgr_1.set_password("MgrStrong!123")

        self.mgr_2 = User(
            full_name="Panjagutta Manager",
            email="mgr2@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branch_2.id,
            is_active=True,
        )
        self.mgr_2.set_password("MgrStrong!123")

        self.customer = User(
            full_name="Keerthana Guest",
            email="keerthana@example.com",
            phone="+919876543210",
            role="customer",
            is_active=True,
        )
        db.session.add_all([self.owner, self.mgr_1, self.mgr_2, self.customer])
        db.session.commit()

        self.owner_tok = self._make_token(self.owner)
        self.mgr1_tok = self._make_token(self.mgr_1)
        self.mgr2_tok = self._make_token(self.mgr_2)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _make_token(self, user: User) -> str:
        return create_access_token(
            identity=str(user.id),
            additional_claims={
                "role": user.role,
                "branch_id": user.branch_id,
                "token_version": user.token_version,
            },
        )

    def _auth(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}

    def test_inspect_booking_payload_and_branch_permissions(self):
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        booking = Booking(
            booking_reference="HGR-INSPECT-001",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=now + timedelta(days=2),
            check_out_at=now + timedelta(days=2, hours=2),
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("349.50"),
            total_amount=Decimal("699.00"),
            guest_name="Keerthana Snapshot",
            guest_email="keerthana@example.com",
            guest_phone="+919876543210",
        )
        db.session.add(booking)
        db.session.flush()
        payment = Payment(
            booking_id=booking.id,
            branch_id=self.branch_1.id,
            user_id=self.customer.id,
            amount=Decimal("699.00"),
            payment_method="upi",
            status="completed",
        )
        db.session.add(payment)
        db.session.commit()

        # Owner can inspect across branches and receives branch, guest, room, duration, payment_status
        res_owner = self.client.get(
            f"/api/bookings/{booking.id}",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(res_owner.status_code, 200)
        b_data = res_owner.get_json()["booking"]
        self.assertEqual(b_data["booking_reference"], "HGR-INSPECT-001")
        self.assertEqual(b_data["branch"]["name"], "Hastinapuram")
        self.assertEqual(b_data["room"]["room_number"], "101")
        self.assertEqual(b_data["guest"]["full_name"], "Keerthana Snapshot")
        self.assertEqual(b_data["guest"]["phone"], "+919876543210")
        self.assertEqual(b_data["duration_units"], 2)
        self.assertEqual(b_data["status"], "confirmed")
        self.assertEqual(b_data["payment_status"], "paid")
        self.assertEqual(b_data["paid_amount"], 699.0)
        self.assertEqual(b_data["outstanding_balance"], 0.0)

        # Own-branch manager succeeds
        res_mgr1 = self.client.get(
            f"/api/bookings/{booking.id}",
            headers=self._auth(self.mgr1_tok),
        )
        self.assertEqual(res_mgr1.status_code, 200)

        # Cross-branch manager gets 403 forbidden
        res_mgr2 = self.client.get(
            f"/api/bookings/{booking.id}",
            headers=self._auth(self.mgr2_tok),
        )
        self.assertEqual(res_mgr2.status_code, 403)

        # Non-existent booking returns 404
        res_missing = self.client.get(
            "/api/bookings/999999",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(res_missing.status_code, 404)

    def test_room_status_sync_lifecycle_and_reservation_visibility(self):
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        ci = (now + timedelta(hours=3)).isoformat()
        co = (now + timedelta(hours=5)).isoformat()

        # 1. Create & confirm future booking -> room stays available (NOT occupied) and marked reserved
        create_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.customer.id,
                "branch_id": self.branch_1.id,
                "room_id": self.room_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": ci,
                "check_out_at": co,
                "guest_count": 2,
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        booking_id = create_resp.get_json()["booking"]["id"]
        booking_ref = create_resp.get_json()["booking"]["booking_reference"]

        confirm_resp = self.client.patch(
            f"/api/bookings/{booking_id}/confirm",
            headers=self._auth(self.mgr1_tok),
        )
        self.assertEqual(confirm_resp.status_code, 200)

        rooms_resp = self.client.get(
            f"/api/rooms?branch_id={self.branch_1.id}",
            headers=self._auth(self.owner_tok),
        )
        self.assertEqual(rooms_resp.status_code, 200)
        room_payload = rooms_resp.get_json()["rooms"][0]
        self.assertEqual(room_payload["status"], "available")
        self.assertTrue(room_payload["is_reserved"])
        self.assertEqual(room_payload["reserved_bookings_count"], 1)
        self.assertEqual(room_payload["next_confirmed_booking"]["booking_reference"], booking_ref)

        # Maintenance cannot be set while an upcoming confirmed booking exists (409)
        maint_blocked = self.client.patch(
            f"/api/rooms/{self.room_1.id}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "maintenance"},
        )
        self.assertEqual(maint_blocked.status_code, 409)

        # Overlapping booking cannot reserve the same room (409)
        overlap_resp = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.customer.id,
                "branch_id": self.branch_1.id,
                "room_id": self.room_1.id,
                "booking_type": "hourly",
                "booking_source": "walk_in",
                "check_in_at": ci,
                "check_out_at": co,
            },
        )
        self.assertEqual(overlap_resp.status_code, 409)

        # 2. Check-in -> Room operational status transitions to occupied
        ci_resp = self.client.patch(
            f"/api/bookings/{booking_id}/check-in",
            headers=self._auth(self.mgr1_tok),
        )
        self.assertEqual(ci_resp.status_code, 200)
        self.assertEqual(ci_resp.get_json()["booking"]["room"]["status"], "occupied")

        rooms_after_ci = self.client.get(
            f"/api/rooms/{self.room_1.id}",
            headers=self._auth(self.mgr1_tok),
        ).get_json()["room"]
        self.assertEqual(rooms_after_ci["status"], "occupied")
        self.assertEqual(rooms_after_ci["active_checked_in_booking"]["booking_reference"], booking_ref)

        # 3. Check-out -> Room transitions to cleaning (blocks check-in/bookings until housekeeping cleared)
        co_resp = self.client.patch(
            f"/api/bookings/{booking_id}/check-out",
            headers=self._auth(self.mgr1_tok),
        )
        self.assertEqual(co_resp.status_code, 200)
        self.assertEqual(co_resp.get_json()["booking"]["room"]["status"], "cleaning")

        # 4. Housekeeping clearance -> Room transitions to available
        clean_resp = self.client.patch(
            f"/api/rooms/{self.room_1.id}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "available"},
        )
        self.assertEqual(clean_resp.status_code, 200)
        self.assertEqual(clean_resp.get_json()["room"]["status"], "available")
        self.assertFalse(clean_resp.get_json()["room"]["is_reserved"])

        # 5. Maintenance blocks allocation while active
        maint_ok = self.client.patch(
            f"/api/rooms/{self.room_1.id}/status",
            headers=self._auth(self.mgr1_tok),
            json={"status": "maintenance", "notes": "AC servicing"},
        )
        self.assertEqual(maint_ok.status_code, 200)

        maint_book_blocked = self.client.post(
            "/api/bookings",
            headers=self._auth(self.mgr1_tok),
            json={
                "user_id": self.customer.id,
                "branch_id": self.branch_1.id,
                "room_id": self.room_1.id,
                "booking_type": "hourly",
                "booking_source": "offline",
                "check_in_at": (now + timedelta(days=1)).isoformat(),
                "check_out_at": (now + timedelta(days=1, hours=2)).isoformat(),
            },
        )
        self.assertEqual(maint_book_blocked.status_code, 409)

        # Clear maintenance
        self.assertEqual(
            self.client.patch(
                f"/api/rooms/{self.room_1.id}/status",
                headers=self._auth(self.mgr1_tok),
                json={"status": "available"},
            ).status_code,
            200,
        )

        # 6. Cancellation & unpaid auto-cancellation release reservation cleanly
        fut_ci = (now - timedelta(minutes=45)).replace(second=0, microsecond=0)
        fut_co = fut_ci + timedelta(hours=2)
        expired_unpaid = Booking(
            booking_reference="HGR-UNPAID-EXP-1",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=fut_ci,
            check_out_at=fut_co,
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("349.50"),
            total_amount=Decimal("699.00"),
        )
        db.session.add(expired_unpaid)
        db.session.commit()

        summary = cancel_expired_unpaid_bookings(grace_minutes=30)
        self.assertEqual(summary["cancelled_count"], 1)
        room_after_auto_cancel = self.client.get(
            f"/api/rooms/{self.room_1.id}",
            headers=self._auth(self.owner_tok),
        ).get_json()["room"]
        self.assertEqual(room_after_auto_cancel["status"], "available")
        self.assertFalse(room_after_auto_cancel["is_reserved"])

    def test_booking_details_api_across_all_lifecycle_types_for_owner_and_manager(self):
        now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)

        confirmed_b = Booking(
            booking_reference="HGR-DET-CONF",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=now + timedelta(days=2),
            check_out_at=now + timedelta(days=2, hours=2),
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("699.00"),
            base_package_price=Decimal("699.00"),
            total_amount=Decimal("699.00"),
            guest_name="Confirmed Guest",
            guest_email="confirmed@example.com",
            guest_phone="+919876543211",
        )
        cust_cancelled_b = Booking(
            booking_reference="HGR-DET-CCAN",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status="cancelled",
            check_in_at=now + timedelta(days=3),
            check_out_at=now + timedelta(days=3, hours=2),
            guest_count=1,
            duration_units=2,
            unit_rate=Decimal("699.00"),
            base_package_price=Decimal("699.00"),
            total_amount=Decimal("699.00"),
            guest_name="Cancelled Guest",
            guest_email="cancelled@example.com",
            guest_phone="+919876543212",
            cancellation_reason="Travel plans postponed",
            cancellation_initiator="customer",
            cancellation_source="guest_self_service",
            cancelled_by=self.customer.id,
            cancelled_at=now,
        )
        auto_cancelled_b = Booking(
            booking_reference="HGR-DET-ACAN",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="online",
            status="confirmed",
            check_in_at=now - timedelta(minutes=45),
            check_out_at=now + timedelta(hours=2),
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("699.00"),
            base_package_price=Decimal("699.00"),
            total_amount=Decimal("699.00"),
            guest_name="AutoCancel Guest",
            guest_email="autocancel@example.com",
            guest_phone="+919876543213",
        )
        completed_b = Booking(
            booking_reference="HGR-DET-DONE",
            branch_id=self.branch_1.id,
            room_id=self.room_1.id,
            user_id=self.customer.id,
            booking_type="full_day",
            booking_source="online",
            status="checked_out",
            check_in_at=now - timedelta(days=2),
            check_out_at=now - timedelta(days=1),
            actual_check_in_at=now - timedelta(days=2),
            actual_check_out_at=now - timedelta(days=1),
            guest_count=2,
            duration_units=1,
            unit_rate=Decimal("1799.00"),
            base_package_price=Decimal("1799.00"),
            total_amount=Decimal("1799.00"),
            guest_name="Completed Guest",
            guest_email="completed@example.com",
            guest_phone="+919876543214",
        )
        offline_b = Booking(
            booking_reference="HGR-DET-OFFL",
            branch_id=self.branch_2.id,
            room_id=self.room_2.id,
            user_id=self.customer.id,
            booking_type="hourly",
            booking_source="offline",
            status="confirmed",
            check_in_at=now + timedelta(days=4),
            check_out_at=now + timedelta(days=4, hours=2),
            guest_count=2,
            duration_units=2,
            unit_rate=Decimal("899.00"),
            base_package_price=Decimal("899.00"),
            total_amount=Decimal("899.00"),
            guest_name="Offline Guest",
            guest_email="offline@example.com",
            guest_phone="+919876543215",
        )
        db.session.add_all([confirmed_b, cust_cancelled_b, auto_cancelled_b, completed_b, offline_b])
        db.session.flush()
        db.session.add(
            Payment(
                booking_id=offline_b.id,
                branch_id=self.branch_2.id,
                user_id=self.customer.id,
                amount=Decimal("899.00"),
                payment_method="cash",
                status="completed",
                transaction_reference="CASH-DESK-002",
            )
        )
        db.session.commit()

        # Owner can inspect all 5 bookings across both branches (and GET triggers auto-cancel sweep)
        for booking_obj, expected_status in (
            (confirmed_b, "confirmed"),
            (cust_cancelled_b, "cancelled"),
            (auto_cancelled_b, "cancelled"),
            (completed_b, "checked_out"),
            (offline_b, "confirmed"),
        ):
            res = self.client.get(
                f"/api/bookings/{booking_obj.id}",
                headers=self._auth(self.owner_tok),
            )
            self.assertEqual(res.status_code, 200)
            payload = res.get_json()["booking"]
            self.assertEqual(payload["status"], expected_status)
            self.assertEqual(payload["room"]["floor"], 2 if booking_obj.branch_id == self.branch_2.id else 1)
            self.assertIsNotNone(payload["room"]["category_name"])
            self.assertIsNotNone(payload["base_package_price"])

        # Own-branch manager can inspect branch_1 confirmed, customer-cancelled, auto-cancelled, and completed
        for booking_obj in (confirmed_b, cust_cancelled_b, auto_cancelled_b, completed_b):
            res_mgr1 = self.client.get(
                f"/api/bookings/{booking_obj.id}",
                headers=self._auth(self.mgr1_tok),
            )
            self.assertEqual(res_mgr1.status_code, 200)
        # Branch 1 manager is denied branch 2 offline booking; Branch 2 manager accesses it + transaction ref
        self.assertEqual(
            self.client.get(f"/api/bookings/{offline_b.id}", headers=self._auth(self.mgr1_tok)).status_code,
            403,
        )
        mgr2_booking = self.client.get(f"/api/bookings/{offline_b.id}", headers=self._auth(self.mgr2_tok))
        self.assertEqual(mgr2_booking.status_code, 200)
        self.assertEqual(mgr2_booking.get_json()["booking"]["booking_source"], "offline")
        mgr2_payments = self.client.get(
            f"/api/bookings/{offline_b.id}/payments",
            headers=self._auth(self.mgr2_tok),
        )
        self.assertEqual(mgr2_payments.status_code, 200)
        self.assertEqual(mgr2_payments.get_json()["payments"][0]["transaction_reference"], "CASH-DESK-002")

        # Unauthenticated requests denied
        self.assertEqual(self.client.get(f"/api/bookings/{confirmed_b.id}").status_code, 401)


if __name__ == "__main__":
    unittest.main()

import hashlib
import io
import json
from pathlib import Path
import smtplib
import struct
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from unittest.mock import patch
import zlib

from openpyxl import load_workbook

from app import create_app
from app.extensions import db
from app.models import (
    Booking,
    Branch,
    HotelMediaAsset,
    Payment,
    Room,
    RoomCategory,
    User,
)
from app.services.hotel_media_service import migrate_local_media_to_cloudinary
from app.services.payment_gateway import GatewayConfigurationError, RazorpayAdapter


def _make_valid_png(width: int = 400, height: int = 300) -> bytes:
    """Create a minimal standards-compliant PNG file with exact dimensions."""
    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw_row = b"\x00" + (b"\x14\x2d\x4e" * width)
    idat = zlib.compress(raw_row * height)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


class TestStage1To8OperationsAndOwnerControls(unittest.TestCase):
    def setUp(self):
        self._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        base = Path(self._tmpdir.name)
        self._db_path = base / "stage1_8_test.db"
        self._smtp_path = base / "smtp_settings.json"
        self._media_dir = base / "media_uploads"

        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": f"sqlite:///{self._db_path.as_posix()}",
                "SQLALCHEMY_ENGINE_OPTIONS": {
                    "connect_args": {"check_same_thread": False, "timeout": 15}
                },
                "SECRET_KEY": "test-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                "PUBLIC_PAYMENT_RATE_LIMIT_ENABLED": False,
                "OWNER_SETTINGS_RATE_LIMIT_ENABLED": False,
                "OPERATIONS_RATE_LIMIT_ENABLED": False,
                "SMTP_SETTINGS_PATH": str(self._smtp_path),
                "MEDIA_UPLOAD_DIR": str(self._media_dir),
                "CLOUDINARY_CLOUD_NAME": "",
                "CLOUDINARY_API_KEY": "",
                "CLOUDINARY_API_SECRET": "",
                "ONLINE_PAYMENTS_ENABLED": True,
                "RAZORPAY_PROVIDER": "razorpay",
                "RAZORPAY_ENVIRONMENT": "test",
                "RAZORPAY_LIVE_MODE_APPROVED": False,
                "RAZORPAY_KEY_ID": "rzp_test_HotelHGrand01",
                "RAZORPAY_KEY_SECRET": "rzp_test_secret_1234567890",
                "RAZORPAY_WEBHOOK_SECRET": "rp_webhook_secret_1234567890",
            }
        )
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()
        self.client = self.app.test_client()

        self.owner = User(
            full_name="Srikanth Owner",
            email="owner@hotelhgrand.in",
            role="owner",
            branch_id=None,
            is_active=True,
        )
        self.owner.set_password("OwnerPass#2026")
        db.session.add(self.owner)

        self.branches = []
        for idx, (name, code) in enumerate(
            [
                ("Hastinapuram", "HGR-HYD-01"),
                ("Panjagutta", "HGR-HYD-02"),
                ("Hayathnagar", "HGR-HYD-03"),
                ("LB Nagar", "HGR-HYD-04"),
            ],
            start=1,
        ):
            b = Branch(
                name=name,
                code=code,
                address=f"Road {idx}",
                city="Hyderabad",
                state="Telangana",
                country="India",
                phone=f"+91-40-4100000{idx}",
                is_active=True,
            )
            db.session.add(b)
            self.branches.append(b)
        db.session.flush()

        self.mgr_b1 = User(
            full_name="Hastinapuram Manager",
            email="mgr1@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branches[0].id,
            is_active=True,
        )
        self.mgr_b1.set_password("MgrPass#2026")
        self.mgr_b2 = User(
            full_name="Panjagutta Manager",
            email="mgr2@hotelhgrand.in",
            role="branch_manager",
            branch_id=self.branches[1].id,
            is_active=True,
        )
        self.mgr_b2.set_password("MgrPass#2026")
        db.session.add_all([self.mgr_b1, self.mgr_b2])

        self.categories = {}
        self.rooms = {}
        for b in self.branches:
            cat = RoomCategory(
                branch_id=b.id,
                name="Standard",
                base_hourly_rate=Decimal("350.00"),
                base_full_day_rate=Decimal("1600.00"),
                max_occupancy=4,
                min_booking_hours=1,
                is_active=True,
            )
            db.session.add(cat)
            db.session.flush()
            self.categories[b.id] = cat

            r101 = Room(
                branch_id=b.id,
                category_id=cat.id,
                room_number="101",
                floor=1,
                is_ac=True,
                status="available",
                is_active=True,
            )
            r102 = Room(
                branch_id=b.id,
                category_id=cat.id,
                room_number="102",
                floor=1,
                is_ac=True,
                status="available",
                is_active=True,
            )
            r201 = Room(
                branch_id=b.id,
                category_id=cat.id,
                room_number="201",
                floor=2,
                is_ac=False,
                status="available",
                is_active=True,
            )
            db.session.add_all([r101, r102, r201])
            db.session.flush()
            self.rooms[b.id] = [r101, r102, r201]

        db.session.commit()

    def tearDown(self):
        db.session.remove()
        self.ctx.pop()
        self._tmpdir.cleanup()

    def _login_headers(self, email: str, password: str) -> dict[str, str]:
        resp = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": password},
        )
        self.assertEqual(resp.status_code, 200)
        token = resp.get_json()["access_token"]
        return {"Authorization": f"Bearer {token}"}

    # ------------------------------------------------------------------
    # STAGE 1: Room Allocation, Overlap, Concurrency & Cancellation Release
    # ------------------------------------------------------------------
    def test_stage1_sequential_overlapping_concurrent_and_cancelled_room_allocation(self):
        b1 = self.branches[0]
        b3 = self.branches[2]
        cat1 = self.categories[b1.id]
        cat3 = self.categories[b3.id]

        t1 = datetime.now(timezone.utc) + timedelta(days=2)
        t2 = t1 + timedelta(hours=2)
        t3 = t2 + timedelta(hours=1)
        t4 = t3 + timedelta(hours=2)

        # 1. First public category booking allocates Room 101
        r1 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": t1.isoformat(),
                "check_out_at": t2.isoformat(),
                "guest_count": 2,
                "full_name": "Guest One",
                "email": "guest.alloc@example.com",
                "phone": "+919876543210",
            },
        )
        self.assertEqual(r1.status_code, 201)
        b1_id = r1.get_json()["booking"]["id"]
        tok1 = r1.get_json()["guest_token"]
        ref1 = r1.get_json()["booking"]["booking_reference"]
        disc = self.client.get(f"/api/public/categories?branch_id={b1.id}")
        self.assertNotIn('"room_number"', json.dumps(disc.get_json()))

        db_b1 = db.session.get(Booking, b1_id)
        self.assertEqual(db_b1.room_id, self.rooms[b1.id][0].id)  # Room 101

        # 2. Overlapping booking in same branch+category allocates Room 102 (never double-books 101)
        r2 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": (t1 + timedelta(minutes=30)).isoformat(),
                "check_out_at": (t2 + timedelta(minutes=30)).isoformat(),
                "guest_count": 2,
                "full_name": "Guest Two",
                "email": "guest.two@example.com",
                "phone": "+919876543211",
            },
        )
        self.assertEqual(r2.status_code, 201)
        db_b2 = db.session.get(Booking, r2.get_json()["booking"]["id"])
        self.assertEqual(db_b2.room_id, self.rooms[b1.id][1].id)  # Room 102

        # 3. Third overlapping booking when both AC rooms are booked must fail with 409 conflict
        r3 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": t1.isoformat(),
                "check_out_at": t2.isoformat(),
                "guest_count": 2,
                "full_name": "Guest Three",
                "email": "guest.three@example.com",
                "phone": "+919876543212",
            },
        )
        self.assertEqual(r3.status_code, 409)

        # 4. Sequential non-overlapping booking legitimately reuses Room 101
        r_seq = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": t3.isoformat(),
                "check_out_at": t4.isoformat(),
                "guest_count": 2,
                "full_name": "Guest Seq",
                "email": "guest.alloc@example.com",
                "phone": "+919876543210",
            },
        )
        self.assertEqual(r_seq.status_code, 201)
        self.assertEqual(
            db.session.get(Booking, r_seq.get_json()["booking"]["id"]).room_id,
            self.rooms[b1.id][0].id,
        )

        # 5. Cancelling Booking 1 releases Room 101 for the [t1, t2) window
        cancel_resp = self.client.patch(
            f"/api/public/bookings/{ref1}/cancel",
            headers={"X-Guest-Token": tok1},
            json={"cancellation_reason": "Plan changed"},
        )
        self.assertEqual(cancel_resp.status_code, 200)

        r_rebook = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": t1.isoformat(),
                "check_out_at": t2.isoformat(),
                "guest_count": 2,
                "full_name": "Guest Rebook",
                "email": "guest.rebook@example.com",
                "phone": "+919876543215",
            },
        )
        self.assertEqual(r_rebook.status_code, 201)
        self.assertEqual(
            db.session.get(Booking, r_rebook.get_json()["booking"]["id"]).room_id,
            self.rooms[b1.id][0].id,
        )

        # 6. Branch 3 allocates its own Room 101 independently during [t1, t2)
        r_b3 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b3.id,
                "category_id": cat3.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": t1.isoformat(),
                "check_out_at": t2.isoformat(),
                "guest_count": 2,
                "full_name": "Guest B3",
                "email": "guest.b3@example.com",
                "phone": "+919876543216",
            },
        )
        self.assertEqual(r_b3.status_code, 201)
        self.assertEqual(
            db.session.get(Booking, r_b3.get_json()["booking"]["id"]).room_id,
            self.rooms[b3.id][0].id,
        )

    def test_stage1_concurrent_booking_requests_never_double_allocate(self):
        from sqlalchemy.dialects import postgresql
        from app.services.booking_service import execute_locked_category_booking_creation

        # Confirm PostgreSQL compiles Room -> FOR UPDATE row lock
        pg_sql = str(
            db.select(Room)
            .where(Room.id == 1)
            .with_for_update()
            .compile(dialect=postgresql.dialect())
        )
        self.assertIn("FOR UPDATE", pg_sql)

        b2_id = self.branches[1].id
        cat2_id = self.categories[b2_id].id
        ci = datetime.now(timezone.utc) + timedelta(days=5)
        co = ci + timedelta(hours=2)

        # Pre-create distinct guest users cleanly before concurrent worker launch
        cust_ids: list[int] = []
        for idx in range(3):
            cust = User(
                full_name=f"Concurrent {idx}",
                email=f"conc{idx}@example.com",
                phone=f"+91987650001{idx}",
                phone_e164=f"+91987650001{idx}",
                role="customer",
                is_active=True,
            )
            db.session.add(cust)
            db.session.flush()
            cust_ids.append(cust.id)
        db.session.commit()

        # Serialize concurrent workers via both per-room lock & SQLite write serialization
        # (PostgreSQL handles row locks natively in MVCC; SQLite file locks entire DB on write)
        room_locks: dict[int, threading.Lock] = {}
        room_locks_guard = threading.Lock()
        sqlite_tx_guard = threading.Lock()
        active_lock_holder = threading.local()

        def _emulate_pg_for_update(rid: int):
            prev_held = getattr(active_lock_holder, "held_locks", None) or []
            with room_locks_guard:
                rlock = room_locks.setdefault(rid, threading.Lock())
            if rlock not in prev_held:
                rlock.acquire()
                prev_held.append(rlock)
            active_lock_holder.held_locks = prev_held
            return db.session.get(Room, rid)

        results: list[tuple[int, int | None, str | None]] = []
        results_lock = threading.Lock()
        barrier = threading.Barrier(3)

        def _worker(idx: int):
            barrier.wait(timeout=10)
            with sqlite_tx_guard:
                with self.app.app_context():
                    status = -1
                    bid = None
                    err_detail = None
                    try:
                        booking, err = execute_locked_category_booking_creation(
                            branch_id=b2_id,
                            category_id=cat2_id,
                            is_ac=True,
                            booking_type="hourly",
                            booking_source="online",
                            check_in_at=ci,
                            check_out_at=co,
                            guest_count=2,
                            special_requests=None,
                            status="confirmed",
                            resolve_customer_fn=lambda: (cust_ids[idx], None),
                            lock_room_fn=_emulate_pg_for_update,
                        )
                        status = 201 if booking is not None else err[1]
                        bid = booking.id if booking is not None else None
                        if err is not None:
                            err_detail = str(err[0].get_json(silent=True))
                    except Exception as exc:
                        err_detail = f"{type(exc).__name__}: {exc}"
                    finally:
                        for held in getattr(active_lock_holder, "held_locks", None) or []:
                            if held.locked():
                                held.release()
                        active_lock_holder.held_locks = []
                        db.session.remove()
                    with results_lock:
                        results.append((status, bid, err_detail))

        threads = [threading.Thread(target=_worker, args=(i,)) for i in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=15)

        success_ids = [bid for status, bid, _ in results if status == 201 and bid is not None]
        conflict_count = sum(1 for status, _, _ in results if status == 409)
        self.assertEqual(len(success_ids), 2, f"Unexpected worker results: {results}")
        self.assertEqual(conflict_count, 1, f"Unexpected worker results: {results}")
        room_ids = {db.session.get(Booking, bid).room_id for bid in success_ids}
        self.assertEqual(len(room_ids), 2)

    # ------------------------------------------------------------------
    # STAGE 2: Owner SMTP Configuration, Validation & Safe Test Email
    # ------------------------------------------------------------------
    def test_stage2_owner_smtp_validation_persistence_masking_and_test_email(self):
        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        mgr_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")

        # Manager cannot configure or test SMTP
        self.assertEqual(
            self.client.put(
                "/api/auth/owner/settings/smtp",
                headers=mgr_hdrs,
                json={"host": "smtp.example.com", "port": 587, "from_email": "a@example.com"},
            ).status_code,
            403,
        )

        # Invalid settings rejected cleanly
        bad_resp = self.client.put(
            "/api/auth/owner/settings/smtp",
            headers=owner_hdrs,
            json={
                "host": "smtp.example.com",
                "port": 99999,
                "security_mode": "starttls",
                "from_email": "owner@hotelhgrand.in",
            },
        )
        self.assertEqual(bad_resp.status_code, 400)

        # Valid save persists server-side, reloads immediately, never exposes password
        save_resp = self.client.put(
            "/api/auth/owner/settings/smtp",
            headers=owner_hdrs,
            json={
                "host": "smtp.gmail.com",
                "port": 587,
                "security_mode": "starttls",
                "from_email": "reservations@hotelhgrand.in",
                "username": "reservations@hotelhgrand.in",
                "password": "super-secret-smtp-password",
            },
        )
        self.assertEqual(save_resp.status_code, 200)
        save_json = save_resp.get_json()
        self.assertNotIn("super-secret-smtp-password", json.dumps(save_json))
        self.assertTrue(save_json["smtp"]["configured"])
        self.assertTrue(save_json["smtp"]["password_configured"])
        self.assertNotIn("password", save_json["smtp"])
        self.assertTrue(self._smtp_path.is_file())

        # Updating without re-typing password preserves existing saved password
        upd_resp = self.client.put(
            "/api/auth/owner/settings/smtp",
            headers=owner_hdrs,
            json={
                "host": "smtp.gmail.com",
                "port": 465,
                "security_mode": "ssl",
                "from_email": "reservations@hotelhgrand.in",
                "username": "reservations@hotelhgrand.in",
                "password": "",
            },
        )
        self.assertEqual(upd_resp.status_code, 200)
        self.assertTrue(upd_resp.get_json()["smtp"]["password_configured"])
        self.assertEqual(upd_resp.get_json()["smtp"]["port"], 465)

        # Explicit recipient required for test email
        missing_rcpt = self.client.post(
            "/api/auth/owner/settings/smtp/test",
            headers=owner_hdrs,
            json={"recipient_email": "bad-email"},
        )
        self.assertEqual(missing_rcpt.status_code, 400)

        # Test email sends via SMTP transport and safely reports auth failure without secret leak
        with patch("app.services.email_service.smtplib.SMTP_SSL") as mock_smtp_ssl:
            mock_client = mock_smtp_ssl.return_value.__enter__.return_value
            ok_test = self.client.post(
                "/api/auth/owner/settings/smtp/test",
                headers=owner_hdrs,
                json={"recipient_email": "verify@hotelhgrand.in"},
            )
            self.assertEqual(ok_test.status_code, 200)
            mock_client.login.assert_called_once_with(
                "reservations@hotelhgrand.in", "super-secret-smtp-password"
            )
            mock_client.send_message.assert_called_once()

            mock_client.login.side_effect = smtplib.SMTPAuthenticationError(535, b"Bad credentials")
            fail_test = self.client.post(
                "/api/auth/owner/settings/smtp/test",
                headers=owner_hdrs,
                json={"recipient_email": "verify@hotelhgrand.in"},
            )
            self.assertEqual(fail_test.status_code, 502)
            self.assertNotIn("super-secret-smtp-password", json.dumps(fail_test.get_json()))
            self.assertIn("authentication failed", fail_test.get_json()["message"].lower())

    # ------------------------------------------------------------------
    # STAGES 3 & 4: Owner Branding/Photo Upload & Manager Branch RBAC
    # ------------------------------------------------------------------
    def test_stage3_and_4_media_upload_validation_replacement_and_rbac(self):
        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        mgr1_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")

        valid_png = _make_valid_png(480, 320)
        small_png = _make_valid_png(50, 50)
        b1_id = self.branches[0].id
        b2_id = self.branches[1].id

        # Reject invalid magic bytes / too-small image dimensions
        bad_bytes = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={"slot_type": "logo", "file": (io.BytesIO(b"not-a-png"), "logo.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(bad_bytes.status_code, 400)

        too_small = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={
                "slot_type": "ac_room",
                "branch_id": str(b1_id),
                "file": (io.BytesIO(small_png), "tiny.png"),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(too_small.status_code, 400)

        # Owner uploads company logo
        logo_resp = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={"slot_type": "logo", "file": (io.BytesIO(_make_valid_png(128, 128)), "brand.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(logo_resp.status_code, 201)
        logo_url = logo_resp.get_json()["asset"]["url"]

        # Manager forbidden from uploading logo, branch_photo, company gallery, or other branch
        self.assertEqual(
            self.client.post(
                "/api/media/upload",
                headers=mgr1_hdrs,
                data={"slot_type": "logo", "file": (io.BytesIO(valid_png), "logo.png")},
                content_type="multipart/form-data",
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/media/upload",
                headers=mgr1_hdrs,
                data={
                    "slot_type": "branch_photo",
                    "branch_id": str(b1_id),
                    "file": (io.BytesIO(valid_png), "ext.png"),
                },
                content_type="multipart/form-data",
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/media/upload",
                headers=mgr1_hdrs,
                data={
                    "slot_type": "ac_room",
                    "branch_id": str(b2_id),
                    "file": (io.BytesIO(valid_png), "other.png"),
                },
                content_type="multipart/form-data",
            ).status_code,
            403,
        )

        # Manager uploads own branch AC photo & replaces it; old file cleaned up only on success
        m_up1 = self.client.post(
            "/api/media/upload",
            headers=mgr1_hdrs,
            data={
                "slot_type": "ac_room",
                "branch_id": str(b1_id),
                "file": (io.BytesIO(valid_png), "ac1.png"),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(m_up1.status_code, 201)
        first_url = m_up1.get_json()["asset"]["url"]
        first_key = first_url.rsplit("/", 1)[-1]
        self.assertTrue((self._media_dir / first_key).is_file())

        # Failed replacement preserves existing image!
        fail_replace = self.client.post(
            "/api/media/upload",
            headers=mgr1_hdrs,
            data={
                "slot_type": "ac_room",
                "branch_id": str(b1_id),
                "file": (io.BytesIO(small_png), "bad_replace.png"),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(fail_replace.status_code, 400)
        self.assertTrue((self._media_dir / first_key).is_file())

        # Successful replacement serves new file and removes old file
        m_up2 = self.client.post(
            "/api/media/upload",
            headers=mgr1_hdrs,
            data={
                "slot_type": "ac_room",
                "branch_id": str(b1_id),
                "file": (io.BytesIO(_make_valid_png(640, 480)), "ac2.png"),
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(m_up2.status_code, 201)
        second_url = m_up2.get_json()["asset"]["url"]
        second_key = second_url.rsplit("/", 1)[-1]
        self.assertNotEqual(first_key, second_key)
        self.assertFalse((self._media_dir / first_key).exists())
        self.assertTrue((self._media_dir / second_key).is_file())

        # Public manifest reflects both custom logo and branch AC room photo & file serves safely
        pub_manifest = self.client.get("/api/public/media")
        self.assertEqual(pub_manifest.status_code, 200)
        pub_data = pub_manifest.get_json()["media"]
        self.assertEqual(pub_data["logo"]["url"], logo_url)
        self.assertEqual(pub_data["branches"][str(b1_id)]["ac_room"]["url"], second_url)

        file_resp = self.client.get(second_url)
        self.assertEqual(file_resp.status_code, 200)
        self.assertTrue(file_resp.data.startswith(b"\x89PNG"))
        file_resp.close()

    # ------------------------------------------------------------------
    # STAGE 6: Owner-Only Excel (.xlsx) Customer Export
    # ------------------------------------------------------------------
    def test_stage6_customer_excel_export_dedup_worksheets_and_rbac(self):
        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        mgr_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")

        # Branch Manager can export branch-scoped workbook, forbidden from other branch; unauthenticated 401
        self.assertEqual(self.client.get("/api/customers/export").status_code, 401)
        b1 = self.branches[0]
        b2 = self.branches[1]
        cat1 = self.categories[b1.id]
        cat2 = self.categories[b2.id]
        self.assertEqual(
            self.client.get(f"/api/customers/export?branch_id={b2.id}", headers=mgr_hdrs).status_code,
            403,
        )

        ci1 = datetime.now(timezone.utc) + timedelta(days=3)
        co1 = ci1 + timedelta(hours=2)
        ci2 = datetime.now(timezone.utc) + timedelta(days=6)
        co2 = ci2 + timedelta(hours=4)

        # Create 2 bookings for the same repeat customer in branch 1 + 1 booking for a branch 2 guest
        resp_a = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci1.isoformat(),
                "check_out_at": co1.isoformat(),
                "guest_count": 2,
                "full_name": "Charmi Test",
                "email": "charmi.export@example.com",
                "phone": "+919876543299",
            },
        )
        self.assertEqual(resp_a.status_code, 201)
        resp_b = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": ci2.isoformat(),
                "check_out_at": co2.isoformat(),
                "guest_count": 2,
                "full_name": "Charmi Test",
                "email": "charmi.export@example.com",
                "phone": "+919876543299",
            },
        )
        self.assertEqual(resp_b.status_code, 201)
        resp_c = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b2.id,
                "category_id": cat2.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci1.isoformat(),
                "check_out_at": co1.isoformat(),
                "guest_count": 2,
                "full_name": "Branch Two Guest",
                "email": "b2.export@example.com",
                "phone": "+919876543277",
            },
        )
        self.assertEqual(resp_c.status_code, 201)

        mgr_export = self.client.get("/api/customers/export", headers=mgr_hdrs)
        self.assertEqual(mgr_export.status_code, 200)
        mgr_wb = load_workbook(io.BytesIO(mgr_export.data))
        self.assertEqual(mgr_wb["Customers"].max_row, 2)  # only Charmi Test from Branch 1
        self.assertEqual(mgr_wb["Bookings"].max_row, 3)

        export_resp = self.client.get("/api/customers/export", headers=owner_hdrs)
        self.assertEqual(export_resp.status_code, 200)
        self.assertEqual(
            export_resp.mimetype,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        self.assertIn(".xlsx", export_resp.headers.get("Content-Disposition", ""))

        wb = load_workbook(io.BytesIO(export_resp.data))
        self.assertEqual(wb.sheetnames, ["Customers", "Bookings"])

        cust_ws = wb["Customers"]
        book_ws = wb["Bookings"]
        # 1 header + 2 deduplicated customer rows across both branches
        self.assertEqual(cust_ws.max_row, 3)
        # 1 header + 3 booking rows
        self.assertEqual(book_ws.max_row, 4)

        cust_headers = [cust_ws.cell(1, c).value for c in range(1, cust_ws.max_column + 1)]
        self.assertIn("Customer Full Name", cust_headers)
        self.assertIn("Phone Number", cust_headers)
        self.assertIn("Email", cust_headers)
        self.assertIn("Total Booking Amount (INR)", cust_headers)
        self.assertIn("Total Bookings", cust_headers)
        charmi_counts = {
            cust_ws.cell(r, 1).value: cust_ws.cell(r, 13).value
            for r in range(2, cust_ws.max_row + 1)
        }
        self.assertEqual(charmi_counts.get("Charmi Test"), 2)
        self.assertEqual(charmi_counts.get("Branch Two Guest"), 1)
        self.assertIsNotNone(cust_ws.auto_filter.ref)
        self.assertIsNotNone(book_ws.auto_filter.ref)

        # Ensure zero sensitive hashes/secrets appear anywhere in workbook
        all_text = json.dumps(
            [
                [ws.cell(r, c).value for c in range(1, ws.max_column + 1)]
                for ws in (cust_ws, book_ws)
                for r in range(1, ws.max_row + 1)
            ],
            default=str,
        )
        self.assertNotIn("password", all_text.lower())
        self.assertNotIn("rzp_test_secret", all_text)

    # ------------------------------------------------------------------
    # STAGE 8: Razorpay Test Mode Guard Verification
    # ------------------------------------------------------------------
    def test_stage8_razorpay_live_mode_rejects_test_keys_and_status_exposes_env(self):
        adapter = RazorpayAdapter(
            key_id="rzp_test_HotelHGrand01",
            key_secret="rzp_test_secret_1234567890",
            webhook_secret="rp_webhook_secret_1234567890",
            environment="live",
            live_mode_approved=True,
        )
        with self.assertRaises(GatewayConfigurationError):
            adapter._require_api_credentials()

        b1 = self.branches[0]
        cat1 = self.categories[b1.id]
        ci = datetime.now(timezone.utc) + timedelta(days=2)
        co = ci + timedelta(hours=2)
        b_resp = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
                "full_name": "Env Check Guest",
                "email": "env.check@example.com",
                "phone": "+919876543288",
            },
        )
        self.assertEqual(b_resp.status_code, 201)
        ref = b_resp.get_json()["booking"]["booking_reference"]
        tok = b_resp.get_json()["guest_token"]

        st = self.client.get(
            f"/api/public/bookings/{ref}/payments/status",
            headers={"X-Guest-Token": tok},
        )
        self.assertEqual(st.status_code, 200)
        st_json = st.get_json()
        self.assertEqual(st_json["gateway_environment"], "test")
        self.assertNotIn("rzp_test_secret", json.dumps(st_json))
        self.assertNotIn("rp_webhook_secret", json.dumps(st_json))

    def test_simultaneous_owner_and_manager_sessions_and_owner_email_rotation(self):
        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        mgr1_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")

        # Both sessions stay valid across interleaved reads
        self.assertEqual(self.client.get("/api/auth/me", headers=owner_hdrs).status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr1_hdrs).status_code, 200)

        captured_tokens = []

        def _fake_send(*, to_email, owner_name, verification_token, expires_minutes):
            captured_tokens.append((to_email, verification_token))

        with (
            patch("app.routes.owner_settings.is_email_delivery_configured", return_value=True),
            patch("app.routes.owner_settings.send_owner_email_verification", side_effect=_fake_send),
        ):
            req_resp = self.client.post(
                "/api/auth/owner/settings/email",
                headers=owner_hdrs,
                json={"new_email": "owner.updated@hotelhgrand.in", "current_password": "OwnerPass#2026"},
            )
        self.assertEqual(req_resp.status_code, 202)
        self.assertEqual(len(captured_tokens), 1)
        tok = captured_tokens[0][1]

        ver_resp = self.client.post(
            "/api/auth/owner/settings/email/verify",
            headers=owner_hdrs,
            json={"token": tok},
        )
        self.assertEqual(ver_resp.status_code, 200)
        ver_data = ver_resp.get_json()
        self.assertEqual(ver_data["settings"]["user"]["email"], "owner.updated@hotelhgrand.in")
        self.assertIn("access_token", ver_data)

        rotated_owner_hdrs = {"Authorization": f"Bearer {ver_data['access_token']}"}
        self.assertEqual(self.client.get("/api/auth/me", headers=rotated_owner_hdrs).status_code, 200)
        # Manager session remains unaffected
        self.assertEqual(self.client.get("/api/auth/me", headers=mgr1_hdrs).status_code, 200)
        # Immediate login with new email succeeds
        relogin_hdrs = self._login_headers("owner.updated@hotelhgrand.in", "OwnerPass#2026")
        self.assertEqual(self.client.get("/api/auth/me", headers=relogin_hdrs).status_code, 200)

    def test_manager_online_booking_cancellation_actor_release_and_branch_isolation(self):
        mgr1_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")
        mgr2_hdrs = self._login_headers("mgr2@hotelhgrand.in", "MgrPass#2026")

        b1 = self.branches[0]
        cat1 = self.categories[b1.id]
        ci = datetime.now(timezone.utc) + timedelta(days=5)
        co = ci + timedelta(hours=3)

        created = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
                "full_name": "Cancel Actor Guest",
                "email": "cancel.actor@example.com",
                "phone": "+919876543211",
            },
        )
        self.assertEqual(created.status_code, 201)
        booking_id = created.get_json()["booking"]["id"]

        # Branch 2 manager forbidden
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/cancel",
                headers=mgr2_hdrs,
                json={"cancellation_reason": "Wrong branch attempt"},
            ).status_code,
            403,
        )

        # Branch 1 manager cancels successfully with audit fields
        cancel_resp = self.client.patch(
            f"/api/bookings/{booking_id}/cancel",
            headers=mgr1_hdrs,
            json={"cancellation_reason": "Guest requested front-desk cancel"},
        )
        self.assertEqual(cancel_resp.status_code, 200)
        b_json = cancel_resp.get_json()["booking"]
        self.assertEqual(b_json["status"], "cancelled")
        self.assertEqual(b_json["cancelled_by"], self.mgr_b1.id)
        self.assertIsNotNone(b_json["cancelled_at"])
        self.assertEqual(b_json["cancellation_reason"], "Guest requested front-desk cancel")

        # Duplicate cancellation rejected
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{booking_id}/cancel",
                headers=mgr1_hdrs,
                json={"cancellation_reason": "Duplicate"},
            ).status_code,
            409,
        )

        # Slot released: new public booking for exact same slot succeeds
        rebook = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": b1.id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": ci.isoformat(),
                "check_out_at": co.isoformat(),
                "guest_count": 2,
                "full_name": "Rebook After Cancel",
                "email": "rebook.cancel@example.com",
                "phone": "+919876543212",
            },
        )
        self.assertEqual(rebook.status_code, 201)

    def test_staff_walkin_category_booking_phone_lookup_partial_payment_and_idempotency(self):
        mgr1_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")
        b1 = self.branches[0]
        cat1 = self.categories[b1.id]

        # Lookup on empty DB returns null customer
        miss = self.client.get("/api/customers/lookup-phone?phone=9876500111", headers=mgr1_hdrs)
        self.assertEqual(miss.status_code, 200)
        self.assertIsNone(miss.get_json()["customer"])

        ci = datetime.now(timezone.utc) + timedelta(days=4)
        co = ci + timedelta(hours=2)
        idem_key = "11111111-2222-4333-8444-555555555555"
        payload = {
            "category_id": cat1.id,
            "is_ac": True,
            "booking_type": "hourly",
            "booking_source": "walk_in",
            "check_in_at": ci.isoformat(),
            "check_out_at": co.isoformat(),
            "guest_count": 2,
            "confirm": True,
            "guest": {
                "full_name": "Walkin Guest One",
                "phone": "9876500111",
                "phone_country": "IN",
                "email": "walkin1@example.com",
            },
            "initial_payment": {
                "payment_method": "upi",
                "amount_paid": "300.00",
                "notes": "Front desk UPI advance",
            },
        }
        create_resp = self.client.post(
            "/api/bookings",
            headers={**mgr1_hdrs, "Idempotency-Key": idem_key},
            json=payload,
        )
        self.assertEqual(create_resp.status_code, 201, msg=str(create_resp.get_json()))
        data = create_resp.get_json()["booking"]
        self.assertEqual(data["status"], "confirmed")
        self.assertEqual(Decimal(str(data["paid_amount"])), Decimal("300.00"))
        self.assertEqual(
            Decimal(str(data["outstanding_balance"])),
            Decimal(str(data["total_amount"])) - Decimal("300.00"),
        )
        self.assertEqual(data["payment_status"], "partially_paid")

        # Idempotent replay returns exact same booking without double-booking or double-payment
        replay = self.client.post(
            "/api/bookings",
            headers={**mgr1_hdrs, "Idempotency-Key": idem_key},
            json=payload,
        )
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.get_json()["booking"]["id"], data["id"])

        # Phone lookup now auto-fills existing customer
        hit = self.client.get("/api/customers/lookup-phone?phone=+919876500111", headers=mgr1_hdrs)
        self.assertEqual(hit.status_code, 200)
        self.assertEqual(hit.get_json()["customer"]["email"], "walkin1@example.com")

        # Repeat booking by same customer in another timeslot succeeds cleanly
        ci2 = ci + timedelta(days=2)
        co2 = ci2 + timedelta(hours=2)
        payload2 = {
            **payload,
            "check_in_at": ci2.isoformat(),
            "check_out_at": co2.isoformat(),
            "initial_payment": {"payment_method": "cash", "amount_paid": "100.00"},
        }
        repeat_resp = self.client.post("/api/bookings", headers=mgr1_hdrs, json=payload2)
        self.assertEqual(repeat_resp.status_code, 201)
        self.assertEqual(
            repeat_resp.get_json()["booking"]["user_id"],
            data["user_id"],
        )

    def test_cloudinary_upload_rollback_refcount_cleanup_and_migration_idempotency(self):
        uploaded_calls = []
        destroyed_ids = []

        def fake_upload(**kwargs):
            uploaded_calls.append({"folder": kwargs["folder"], "public_id": kwargs["public_id"]})
            pid = kwargs["public_id"]
            ext = kwargs["ext"].lstrip(".")
            return {
                "public_id": pid,
                "secure_url": f"https://res.cloudinary.com/dg6yfnano/image/upload/v1700000/{pid}.{ext}",
                "resource_type": "image",
                "format": ext,
                "width": 480,
                "height": 320,
                "bytes": len(kwargs["raw_bytes"]),
            }

        def fake_destroy(public_id):
            destroyed_ids.append(public_id)

        self.app.config["CLOUDINARY_CLOUD_NAME"] = "dg6yfnano"
        self.app.config["CLOUDINARY_API_KEY"] = "test-key"
        self.app.config["CLOUDINARY_API_SECRET"] = "test-secret"
        self.app.config["CLOUDINARY_UPLOAD_HANDLER"] = fake_upload
        self.app.config["CLOUDINARY_DESTROY_HANDLER"] = fake_destroy

        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        png = _make_valid_png(480, 320)
        b1_id = self.branches[0].id

        up1 = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={"slot_type": "ac_room", "branch_id": str(b1_id), "file": (io.BytesIO(png), "ac1.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(up1.status_code, 201)
        asset1 = up1.get_json()["asset"]
        self.assertEqual(asset1["storage_backend"], "cloudinary")
        self.assertTrue(asset1["url"].startswith("https://res.cloudinary.com/dg6yfnano/image/upload/"))
        self.assertIn("f_auto,q_auto", asset1["card_url"])
        self.assertEqual(uploaded_calls[-1]["folder"], "hotelhgrand/rooms/ac")

        # Simulated upload failure keeps existing DB record untouched and destroys nothing
        def failing_upload(**kwargs):
            raise RuntimeError("Network timeout")

        self.app.config["CLOUDINARY_UPLOAD_HANDLER"] = failing_upload
        failed_replace = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={"slot_type": "ac_room", "branch_id": str(b1_id), "file": (io.BytesIO(png), "ac_fail.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(failed_replace.status_code, 502)
        self.assertEqual(len(destroyed_ids), 0)

        # Successful replacement destroys old public_id only after commit
        self.app.config["CLOUDINARY_UPLOAD_HANDLER"] = fake_upload
        up2 = self.client.post(
            "/api/media/upload",
            headers=owner_hdrs,
            data={"slot_type": "ac_room", "branch_id": str(b1_id), "file": (io.BytesIO(png), "ac2.png")},
            content_type="multipart/form-data",
        )
        self.assertEqual(up2.status_code, 201)
        self.assertEqual(destroyed_ids, [asset1["public_id"]])

        # Migration is idempotent: second run skips everything already in DB
        first_mig = migrate_local_media_to_cloudinary(dry_run=False)
        self.assertEqual(len(first_mig["errors"]), 0)
        second_mig = migrate_local_media_to_cloudinary(dry_run=False)
        self.assertEqual(len(second_mig["uploaded"]), 0)
        self.assertGreaterEqual(len(second_mig["skipped"]), 1)

        # Active records stored cleanly in DB
        active_cnt = db.session.execute(
            db.select(db.func.count(HotelMediaAsset.id)).where(
                HotelMediaAsset.storage_backend == "cloudinary",
                HotelMediaAsset.is_active.is_(True),
            )
        ).scalar_one()
        self.assertGreaterEqual(active_cnt, 13)

    def test_persistent_cancellation_audit_all_initiators_immutability_and_filters(self):
        b1 = self.branches[0]
        b2 = self.branches[1]
        cat1 = self.categories[b1.id]
        cat2 = self.categories[b2.id]
        ci = datetime.now(timezone.utc) + timedelta(days=5)

        def _create_public_booking(branch, cat, offset_days, email, phone):
            r = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": branch.id,
                    "category_id": cat.id,
                    "is_ac": True,
                    "booking_type": "hourly",
                    "check_in_at": (ci + timedelta(days=offset_days)).isoformat(),
                    "check_out_at": (ci + timedelta(days=offset_days, hours=2)).isoformat(),
                    "guest_count": 1,
                    "full_name": "Audit Cancel Guest",
                    "email": email,
                    "phone": phone,
                },
            )
            self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
            return r.get_json()

        # 1. Customer self-service cancellation (branch 1)
        cust_res = _create_public_booking(b1, cat1, 0, "cust.cancel.audit@example.com", "+919876500201")
        cust_ref = cust_res["booking"]["booking_reference"]
        cust_id = cust_res["booking"]["id"]
        cust_tok = cust_res["guest_token"]
        c_resp = self.client.patch(
            f"/api/public/bookings/{cust_ref}/cancel",
            headers={"X-Guest-Token": cust_tok},
            json={"cancellation_reason": "Travel itinerary changed"},
        )
        self.assertEqual(c_resp.status_code, 200)
        self.assertEqual(c_resp.get_json()["booking"]["cancellation_initiator"], "customer")
        self.assertEqual(c_resp.get_json()["booking"]["cancellation_source"], "guest_self_service")
        self.assertTrue(str(c_resp.get_json()["booking"]["cancelled_at_ist"]).endswith("+05:30"))

        # 2. Manager cancellation (branch 1) with empty reason -> non-empty fallback stored cleanly
        mgr_res = _create_public_booking(b1, cat1, 1, "mgr.cancel.audit@example.com", "+919876500202")
        mgr_id = mgr_res["booking"]["id"]
        mgr_hdrs = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")
        m_resp = self.client.patch(
            f"/api/bookings/{mgr_id}/cancel",
            headers=mgr_hdrs,
            json={"cancellation_reason": "   "},
        )
        self.assertEqual(m_resp.status_code, 200)
        m_bk = m_resp.get_json()["booking"]
        self.assertEqual(m_bk["cancellation_initiator"], "manager")
        self.assertEqual(m_bk["cancellation_source"], "manager_dashboard")
        self.assertEqual(m_bk["cancelled_by"], self.mgr_b1.id)
        self.assertTrue(bool(m_bk["cancellation_reason"]))
        self.assertTrue(str(m_bk["cancelled_at_ist"]).endswith("+05:30"))

        # 3. Owner cancellation (branch 2)
        own_res = _create_public_booking(b2, cat2, 2, "own.cancel.audit@example.com", "+919876500203")
        own_bk_id = own_res["booking"]["id"]
        owner_hdrs = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        o_resp = self.client.patch(
            f"/api/bookings/{own_bk_id}/cancel",
            headers=owner_hdrs,
            json={"cancellation_reason": "VIP suite maintenance reallocation"},
        )
        self.assertEqual(o_resp.status_code, 200)
        o_bk = o_resp.get_json()["booking"]
        self.assertEqual(o_bk["cancellation_initiator"], "owner")
        self.assertEqual(o_bk["cancellation_source"], "owner_dashboard")
        self.assertEqual(o_bk["cancelled_by"], self.owner.id)
        self.assertEqual(o_bk["cancellation_reason"], "VIP suite maintenance reallocation")

        # 4. Automatic unpaid cancellation (branch 1)
        sys_res = _create_public_booking(b1, cat1, 3, "sys.cancel.audit@example.com", "+919876500204")
        sys_bk_id = sys_res["booking"]["id"]
        sys_row = db.session.get(Booking, sys_bk_id)
        sys_row.check_in_at = datetime.now(timezone.utc) - timedelta(minutes=40)
        sys_row.check_out_at = sys_row.check_in_at + timedelta(hours=2)
        db.session.commit()

        # Re-login as Owner and Manager: reasons stay persistent & consistent; re-cancelling never overwrites
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{cust_id}/cancel",
                headers=owner_hdrs,
                json={"cancellation_reason": "Attempted overwrite"},
            ).status_code,
            409,
        )
        owner_relogin = self._login_headers("owner@hotelhgrand.in", "OwnerPass#2026")
        mgr_relogin = self._login_headers("mgr1@hotelhgrand.in", "MgrPass#2026")

        # Owner queries history with branch/date/initiator filters
        today_ist = (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date().isoformat()
        owner_all = self.client.get(
            f"/api/bookings/history?status=cancelled&cancelled_from={today_ist}&cancelled_to={today_ist}",
            headers=owner_relogin,
        )
        self.assertEqual(owner_all.status_code, 200)
        by_id = {b["id"]: b for b in owner_all.get_json()["bookings"]}
        self.assertEqual(set(by_id.keys()), {cust_id, mgr_id, own_bk_id, sys_bk_id})
        self.assertEqual(by_id[cust_id]["cancellation_reason"], "Travel itinerary changed")
        self.assertEqual(by_id[sys_bk_id]["cancellation_initiator"], "system")
        self.assertEqual(by_id[sys_bk_id]["cancellation_source"], "auto_unpaid_grace")
        self.assertIsNone(by_id[sys_bk_id]["cancelled_by"])

        owner_sys = self.client.get(
            "/api/bookings/history?cancellation_initiator=system",
            headers=owner_relogin,
        )
        self.assertEqual([b["id"] for b in owner_sys.get_json()["bookings"]], [sys_bk_id])

        # Manager sees assigned branch cancellations consistently & cannot read branch 2
        mgr_hist = self.client.get("/api/bookings/history?status=cancelled", headers=mgr_relogin)
        self.assertEqual(mgr_hist.status_code, 200)
        mgr_by_id = {b["id"]: b for b in mgr_hist.get_json()["bookings"]}
        self.assertEqual(set(mgr_by_id.keys()), {cust_id, mgr_id, sys_bk_id})
        self.assertEqual(mgr_by_id[cust_id]["cancellation_reason"], by_id[cust_id]["cancellation_reason"])
        self.assertEqual(
            self.client.get(f"/api/bookings/{own_bk_id}", headers=mgr_relogin).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/bookings/history?branch_id={b2.id}", headers=mgr_relogin).status_code,
            403,
        )


if __name__ == "__main__":
    unittest.main()

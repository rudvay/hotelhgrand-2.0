import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from flask_jwt_extended import create_access_token
from sqlalchemy import event
from sqlalchemy.engine import Engine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Booking, Branch, BranchPricingRule, Room, RoomCategory, User
from app.services import availability as avail_svc
from app.services.production_pricing_seed import seed_approved_production_pricing

IST = timezone(timedelta(hours=5, minutes=30))


@event.listens_for(Engine, "connect")
def _enable_sqlite_fk(dbapi_connection, connection_record):
    if dbapi_connection.__class__.__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


class TestApprovedProductionPricing(unittest.TestCase):
    """End-to-end verification of Phase 2D.5 approved HotelHGrand pricing rules."""

    def setUp(self):
        self.app = create_app(
            {
                "TESTING": True,
                "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
                "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
            }
        )
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        db.create_all()

        self.branches = [
            Branch(name="Hastinapuram", code="HGR-HYD-01", city="Hyderabad", country="India", phone="8328441629", is_active=True),
            Branch(name="Panjagutta", code="HGR-HYD-02", city="Hyderabad", country="India", phone="8712831554", is_active=True),
            Branch(name="Hayathnagar", code="HGR-HYD-03", city="Hyderabad", country="India", phone="8374973439", is_active=True),
            Branch(name="LB Nagar", code="HGR-HYD-04", city="Hyderabad", country="India", phone="9963868833", is_active=True),
        ]
        db.session.add_all(self.branches)
        db.session.flush()

        # Asymmetric dynamic room inventory across all 4 branches (not fixed 20/20).
        self.categories = []
        for idx, branch in enumerate(self.branches):
            cat = RoomCategory(
                branch_id=branch.id,
                name="Standard",
                max_occupancy=4,
                min_booking_hours=1,
                is_active=True,
            )
            db.session.add(cat)
            db.session.flush()
            self.categories.append(cat)

            for n in range(1, idx + 3):  # Non-AC rooms: 2..5
                db.session.add(
                    Room(
                        branch_id=branch.id,
                        category_id=cat.id,
                        room_number=f"{idx+1}0{n}",
                        is_ac=False,
                        status="available",
                        is_active=True,
                    )
                )
            for n in range(1, 5 - idx):  # AC rooms: 4..1
                db.session.add(
                    Room(
                        branch_id=branch.id,
                        category_id=cat.id,
                        room_number=f"{idx+1}5{n}",
                        is_ac=True,
                        status="available",
                        is_active=True,
                    )
                )

        self.owner = User(full_name="Srikanth", email="owner@hotelhgrand.test", role="owner", is_active=True)
        self.owner.set_password("OwnerPass#123")
        self.manager = User(
            full_name="Branch Manager",
            email="mgr@hotelhgrand.test",
            role="branch_manager",
            branch_id=self.branches[0].id,
            is_active=True,
        )
        self.manager.set_password("ManagerPass#123")
        db.session.add_all([self.owner, self.manager])
        db.session.commit()

        result = seed_approved_production_pricing(db.session)
        db.session.commit()
        self.assertEqual(result["branches_matched"], 4)
        self.assertEqual(result["rules_created"], 52)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def _auth_headers(self, user: User) -> dict[str, str]:
        token = create_access_token(
            identity=str(user.id),
            additional_claims={"role": user.role, "branch_id": user.branch_id},
        )
        return {"Authorization": f"Bearer {token}"}

    def _next_ist_weekday_window(self, target_weekday: int, duration_hours: int, hour: int = 12, minute: int = 0):
        now_ist = datetime.now(timezone.utc).astimezone(IST)
        days_ahead = (target_weekday - now_ist.weekday()) % 7 + 7
        ci_ist = (now_ist + timedelta(days=days_ahead)).replace(
            hour=hour, minute=minute, second=0, microsecond=0
        )
        co_ist = ci_ist + timedelta(hours=duration_hours)
        return ci_ist.astimezone(timezone.utc).isoformat(), co_ist.astimezone(timezone.utc).isoformat()

    def test_all_standard_non_ac_and_ac_durations_across_all_four_branches(self):
        non_ac_expected = {1: 999.0, 2: 599.0, 4: 699.0, 6: 799.0, 12: 999.0, 24: 1299.0}
        ac_expected = {2: 699.0, 4: 799.0, 6: 999.0, 12: 1399.0, 24: 1599.0}

        # Test across all 4 branches on Tuesday (standard weekday, weekday=1)
        for idx, branch in enumerate(self.branches):
            cat = self.categories[idx]
            for hours, expected_price in non_ac_expected.items():
                booking_type = "full_day" if hours == 24 else "hourly"
                ci, co = self._next_ist_weekday_window(1, hours, hour=10 + (hours % 5))
                res = self.client.get(
                    f"/api/public/categories?branch_id={branch.id}&is_ac=false"
                    f"&booking_type={booking_type}&check_in_at={ci.replace('+', '%2B')}"
                    f"&check_out_at={co.replace('+', '%2B')}&guest_count=2"
                )
                self.assertEqual(res.status_code, 200)
                opt = res.get_json()["categories"][0]
                self.assertTrue(opt["is_bookable"], f"{branch.name} Non-AC {hours}h should be bookable")
                self.assertEqual(opt["estimated_total"], expected_price)
                self.assertFalse(opt["matched_package"]["is_special"])

            for hours, expected_price in ac_expected.items():
                booking_type = "full_day" if hours == 24 else "hourly"
                ci, co = self._next_ist_weekday_window(1, hours, hour=10 + (hours % 5))
                res = self.client.get(
                    f"/api/public/categories?branch_id={branch.id}&is_ac=true"
                    f"&booking_type={booking_type}&check_in_at={ci.replace('+', '%2B')}"
                    f"&check_out_at={co.replace('+', '%2B')}&guest_count=2"
                )
                self.assertEqual(res.status_code, 200)
                opt = res.get_json()["categories"][0]
                self.assertTrue(opt["is_bookable"], f"{branch.name} AC {hours}h should be bookable")
                self.assertEqual(opt["estimated_total"], expected_price)
                self.assertFalse(opt["matched_package"]["is_special"])

            # Verify AC never has a 1-hour package and booking 1h AC is strictly rejected.
            ci_1h, co_1h = self._next_ist_weekday_window(0, 1)  # Even on Monday!
            ac_1h_book = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": branch.id,
                    "category_id": cat.id,
                    "is_ac": True,
                    "booking_type": "hourly",
                    "check_in_at": ci_1h,
                    "check_out_at": co_1h,
                    "guest_count": 1,
                    "full_name": "Guest AC",
                    "email": f"ac1h_{idx}@example.com",
                    "phone": f"987654320{idx}",
                    "phone_country": "IN",
                },
            )
            self.assertEqual(ac_1h_book.status_code, 400)
            self.assertEqual(ac_1h_book.get_json()["error"], "pricing_not_configured")

    def test_monday_and_thursday_non_ac_offers_and_ac_exclusion(self):
        # 1. All 4 branches get Monday 1h Non-AC = ₹99 (with Standard ₹999 captured in snapshot).
        for idx, branch in enumerate(self.branches):
            cat = self.categories[idx]
            mon_ci, mon_co = self._next_ist_weekday_window(0, 1, hour=0, minute=0)  # 00:00 IST Monday (18:30Z Sunday!)
            res_mon = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": branch.id,
                    "category_id": cat.id,
                    "is_ac": False,
                    "booking_type": "hourly",
                    "check_in_at": mon_ci,
                    "check_out_at": mon_co,
                    "guest_count": 2,
                    "full_name": f"Monday Guest {idx}",
                    "email": f"mon{idx}@example.com",
                    "phone": f"987650010{idx}",
                    "phone_country": "IN",
                },
            )
            self.assertEqual(res_mon.status_code, 201, res_mon.get_data(as_text=True))
            mon_b = res_mon.get_json()["booking"]
            self.assertEqual(mon_b["base_package_price"], 99.0)
            self.assertEqual(mon_b["total_amount"], 99.0)
            self.assertEqual(mon_b["pricing_snapshot"]["standard_package_price"], 999.0)
            self.assertEqual(mon_b["pricing_snapshot"]["discount_amount"], 900.0)
            self.assertTrue(mon_b["pricing_snapshot"]["is_special"])

            # Sunday 23:59 IST (= 18:29Z Sunday, 1 minute earlier) gets Sunday standard ₹999 (NOT Monday ₹99).
            sun_ci, sun_co = self._next_ist_weekday_window(6, 1, hour=23, minute=59)
            res_sun = self.client.get(
                f"/api/public/categories?branch_id={branch.id}&is_ac=false"
                f"&booking_type=hourly&check_in_at={sun_ci.replace('+', '%2B')}"
                f"&check_out_at={sun_co.replace('+', '%2B')}&guest_count=2"
            )
            self.assertEqual(res_sun.status_code, 200)
            self.assertEqual(res_sun.get_json()["categories"][0]["estimated_total"], 999.0)

        # 2. All 4 branches get Thursday 2h Non-AC = ₹299 + chicken biryani & cool drink,
        # while Thursday 2h AC gets Standard AC ₹699 and Thursday 4h Non-AC gets Standard Non-AC ₹699.
        for idx, branch in enumerate(self.branches):
            cat = self.categories[idx]
            thu_2ci, thu_2co = self._next_ist_weekday_window(3, 2, hour=14)
            res_thu_non_ac = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": branch.id,
                    "category_id": cat.id,
                    "is_ac": False,
                    "booking_type": "hourly",
                    "check_in_at": thu_2ci,
                    "check_out_at": thu_2co,
                    "guest_count": 2,
                    "full_name": f"Thursday NonAC {idx}",
                    "email": f"thu_na{idx}@example.com",
                    "phone": f"987650020{idx}",
                    "phone_country": "IN",
                },
            )
            self.assertEqual(res_thu_non_ac.status_code, 201)
            thu_b = res_thu_non_ac.get_json()["booking"]
            self.assertEqual(thu_b["total_amount"], 299.0)
            self.assertEqual(thu_b["pricing_snapshot"]["standard_package_price"], 599.0)
            self.assertEqual(
                thu_b["pricing_snapshot"]["special_inclusions"],
                "Includes chicken biryani and a cool drink",
            )

            # Thursday 2h AC must NOT receive the Thursday ₹299 offer.
            res_thu_ac = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": branch.id,
                    "category_id": cat.id,
                    "is_ac": True,
                    "booking_type": "hourly",
                    "check_in_at": thu_2ci,
                    "check_out_at": thu_2co,
                    "guest_count": 2,
                    "full_name": f"Thursday AC {idx}",
                    "email": f"thu_ac{idx}@example.com",
                    "phone": f"987650030{idx}",
                    "phone_country": "IN",
                },
            )
            self.assertEqual(res_thu_ac.status_code, 201)
            thu_ac_b = res_thu_ac.get_json()["booking"]
            self.assertEqual(thu_ac_b["total_amount"], 699.0)
            self.assertFalse(thu_ac_b["pricing_snapshot"]["is_special"])

            # Thursday 4h Non-AC uses Standard Non-AC 4h (₹699), no stacking.
            thu_4ci, thu_4co = self._next_ist_weekday_window(3, 4, hour=17)
            res_thu_4h = self.client.get(
                f"/api/public/categories?branch_id={branch.id}&is_ac=false"
                f"&booking_type=hourly&check_in_at={thu_4ci.replace('+', '%2B')}"
                f"&check_out_at={thu_4co.replace('+', '%2B')}&guest_count=2"
            )
            self.assertEqual(res_thu_4h.get_json()["categories"][0]["estimated_total"], 699.0)

    def test_extra_person_charge_and_owner_permissions_and_snapshot_immutability(self):
        # 1. With max_occupancy = 4, included_occupancy = 2, extra_person_fee = ₹300:
        #    - 1 or 2 guests -> ₹0 extra fee
        #    - 3 guests -> ₹300 extra fee (AC and Non-AC)
        #    - 4 guests -> ₹600 extra fee (standard and Monday/Thursday Non-AC offers)
        #    - > 4 guests (5 guests) -> rejected authoritatively by backend for AC and Non-AC
        cat = self.categories[0]
        tue_ci, tue_co = self._next_ist_weekday_window(1, 2, hour=12)

        # Availability quote for 4 guests on Non-AC 2h (599 + 2*300 = 1199) and AC 2h (699 + 2*300 = 1299)
        q_non_ac_4 = self.client.get(
            f"/api/public/categories?branch_id={self.branches[0].id}&is_ac=false"
            f"&booking_type=hourly&check_in_at={tue_ci.replace('+', '%2B')}"
            f"&check_out_at={tue_co.replace('+', '%2B')}&guest_count=4"
        )
        self.assertEqual(q_non_ac_4.status_code, 200)
        opt_na_4 = q_non_ac_4.get_json()["categories"][0]
        self.assertTrue(opt_na_4["is_bookable"])
        self.assertEqual(opt_na_4["max_occupancy"], 4)
        self.assertEqual(opt_na_4["matched_package"]["extra_person_count"], 2)
        self.assertEqual(opt_na_4["matched_package"]["extra_person_fee_total"], 600.0)
        self.assertEqual(opt_na_4["estimated_total"], 1199.0)

        q_ac_4 = self.client.get(
            f"/api/public/categories?branch_id={self.branches[0].id}&is_ac=true"
            f"&booking_type=hourly&check_in_at={tue_ci.replace('+', '%2B')}"
            f"&check_out_at={tue_co.replace('+', '%2B')}&guest_count=4"
        )
        self.assertEqual(q_ac_4.status_code, 200)
        opt_ac_4 = q_ac_4.get_json()["categories"][0]
        self.assertTrue(opt_ac_4["is_bookable"])
        self.assertEqual(opt_ac_4["estimated_total"], 1299.0)

        # Availability quote for 5 guests (> 4) must be unbookable for both AC & Non-AC
        q_5 = self.client.get(
            f"/api/public/categories?branch_id={self.branches[0].id}"
            f"&booking_type=hourly&check_in_at={tue_ci.replace('+', '%2B')}"
            f"&check_out_at={tue_co.replace('+', '%2B')}&guest_count=5"
        )
        self.assertEqual(q_5.status_code, 200)
        for opt in q_5.get_json()["categories"]:
            self.assertFalse(opt["is_bookable"])
            self.assertFalse(opt["meets_occupancy"])
            self.assertIsNone(opt["estimated_total"])

        # Direct API bookings with guest_count = 5 are authoritatively rejected (400 validation_error) for AC & Non-AC.
        for is_ac_val, email_tag in ((False, "nonac5"), (True, "ac5")):
            res_rejected_5 = self.client.post(
                "/api/public/bookings",
                json={
                    "branch_id": self.branches[0].id,
                    "category_id": cat.id,
                    "is_ac": is_ac_val,
                    "booking_type": "hourly",
                    "check_in_at": tue_ci,
                    "check_out_at": tue_co,
                    "guest_count": 5,
                    "full_name": "Guest Five",
                    "email": f"{email_tag}@example.com",
                    "phone": "9876543288",
                    "phone_country": "IN",
                },
            )
            self.assertEqual(res_rejected_5.status_code, 400)
            self.assertEqual(res_rejected_5.get_json()["error"], "validation_error")

        # Non-AC 2h with 3 guests -> 599 + 300 = 899
        res_std_3 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": tue_ci,
                "check_out_at": tue_co,
                "guest_count": 3,
                "full_name": "Guest Three Std",
                "email": "std3@example.com",
                "phone": "9876543289",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_std_3.status_code, 201)
        b_std3 = res_std_3.get_json()["booking"]
        self.assertEqual(b_std3["base_package_price"], 599.0)
        self.assertEqual(b_std3["extra_person_count"], 1)
        self.assertEqual(b_std3["extra_person_fee_total"], 300.0)
        self.assertEqual(b_std3["total_amount"], 899.0)

        # AC 2h with 3 guests -> 699 + 300 = 999
        res_ac_3 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": tue_ci,
                "check_out_at": tue_co,
                "guest_count": 3,
                "full_name": "Guest Three AC",
                "email": "ac3@example.com",
                "phone": "9876543291",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_ac_3.status_code, 201)
        b_ac3 = res_ac_3.get_json()["booking"]
        self.assertEqual(b_ac3["base_package_price"], 699.0)
        self.assertEqual(b_ac3["extra_person_count"], 1)
        self.assertEqual(b_ac3["extra_person_fee_total"], 300.0)
        self.assertEqual(b_ac3["total_amount"], 999.0)

        # Monday Non-AC 1h with 3 guests -> 99 + 300 = 399
        mon_ci, mon_co = self._next_ist_weekday_window(0, 1, hour=11)
        res_mon_3 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": mon_ci,
                "check_out_at": mon_co,
                "guest_count": 3,
                "full_name": "Guest Three Mon",
                "email": "mon3@example.com",
                "phone": "9876543292",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_mon_3.status_code, 201)
        self.assertEqual(res_mon_3.get_json()["booking"]["total_amount"], 399.0)

        # Thursday Non-AC 2h with 4 guests -> 299 + 2 * 300 = 899, plus verify confirmation GET returns same totals/snapshot
        thu_ci, thu_co = self._next_ist_weekday_window(3, 2, hour=15)
        res_thu_4 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": thu_ci,
                "check_out_at": thu_co,
                "guest_count": 4,
                "full_name": "Guest Four Thu",
                "email": "thu4@example.com",
                "phone": "9876543290",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_thu_4.status_code, 201)
        thu_payload = res_thu_4.get_json()
        b_thu4 = thu_payload["booking"]
        self.assertEqual(b_thu4["base_package_price"], 299.0)
        self.assertEqual(b_thu4["extra_person_count"], 2)
        self.assertEqual(b_thu4["extra_person_fee_total"], 600.0)
        self.assertEqual(b_thu4["total_amount"], 899.0)

        conf_res = self.client.get(
            f"/api/public/bookings/{b_thu4['booking_reference']}",
            headers={"X-Guest-Token": thu_payload["guest_token"]},
        )
        self.assertEqual(conf_res.status_code, 200)
        conf_b = conf_res.get_json()["booking"]
        self.assertEqual(conf_b["total_amount"], 899.0)
        self.assertEqual(conf_b["extra_person_count"], 2)
        self.assertEqual(conf_b["extra_person_fee_total"], 600.0)
        self.assertEqual(conf_b["pricing_snapshot"]["total_amount"], 899.0)

        # 3. Branch manager cannot modify pricing rules; Owner update preserves existing booking snapshot.
        target_rule = db.session.execute(
            db.select(BranchPricingRule).where(
                BranchPricingRule.branch_id == self.branches[0].id,
                BranchPricingRule.is_ac.is_(False),
                BranchPricingRule.duration_hours == 2,
                BranchPricingRule.weekday == 3,
            )
        ).scalar_one()

        mgr_upd = self.client.put(
            f"/api/pricing/rules/{target_rule.id}",
            headers=self._auth_headers(self.manager),
            json={"package_price": 399},
        )
        self.assertEqual(mgr_upd.status_code, 403)

        owner_upd = self.client.put(
            f"/api/pricing/rules/{target_rule.id}",
            headers=self._auth_headers(self.owner),
            json={"package_price": 349, "reason": "Post-booking rate test"},
        )
        self.assertEqual(owner_upd.status_code, 200)

        persisted = db.session.execute(
            db.select(Booking).where(Booking.booking_reference == b_thu4["booking_reference"])
        ).scalar_one()
        self.assertEqual(Decimal(str(persisted.base_package_price)), Decimal("299.00"))
        self.assertEqual(Decimal(str(persisted.total_amount)), Decimal("899.00"))

    def test_guest_count_only_update_recalculates_package_pricing_and_enforces_max_4(self):
        cat = self.categories[0]
        thu_ci, thu_co = self._next_ist_weekday_window(3, 2, hour=14)
        tue_ci, tue_co = self._next_ist_weekday_window(1, 2, hour=16)

        # Create Thursday 2h Non-AC offer booking for 2 guests -> ₹299.00 (extra = 0)
        res_thu = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": thu_ci,
                "check_out_at": thu_co,
                "guest_count": 2,
                "full_name": "Guest Update NonAC",
                "email": "upd.nonac@example.com",
                "phone": "9876544101",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_thu.status_code, 201)
        b_thu = res_thu.get_json()["booking"]
        self.assertEqual(b_thu["total_amount"], 299.0)
        orig_rule_id = b_thu["pricing_snapshot"]["pricing_rule_id"]

        # Create Standard 2h AC booking for 2 guests -> ₹699.00 (extra = 0)
        res_ac = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": tue_ci,
                "check_out_at": tue_co,
                "guest_count": 2,
                "full_name": "Guest Update AC",
                "email": "upd.ac@example.com",
                "phone": "9876544102",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_ac.status_code, 201)
        b_ac = res_ac.get_json()["booking"]
        self.assertEqual(b_ac["total_amount"], 699.0)

        # Increasing guest_count 2 -> 3 ignores client price/rule tampering & adds ₹300
        upd_3 = self.client.put(
            f"/api/bookings/{b_thu['id']}",
            headers=self._auth_headers(self.manager),
            json={
                "guest_count": 3,
                "total_amount": 1.0,
                "unit_rate": 1.0,
                "pricing_rule_id": 999999,
            },
        )
        self.assertEqual(upd_3.status_code, 200)
        d3 = upd_3.get_json()["booking"]
        self.assertEqual(d3["guest_count"], 3)
        self.assertEqual(d3["pricing_mode"], "package")
        self.assertEqual(d3["base_package_price"], 299.0)
        self.assertEqual(d3["extra_person_count"], 1)
        self.assertEqual(d3["extra_person_fee_total"], 300.0)
        self.assertEqual(d3["total_amount"], 599.0)
        self.assertEqual(d3["pricing_snapshot"]["pricing_rule_id"], orig_rule_id)
        self.assertEqual(d3["pricing_snapshot"]["extra_person_count"], 1)
        self.assertEqual(d3["pricing_snapshot"]["extra_person_fee_total"], 300.0)
        self.assertEqual(d3["pricing_snapshot"]["total_amount"], 599.0)
        self.assertEqual(
            d3["pricing_snapshot"]["special_inclusions"],
            "Includes chicken biryani and a cool drink",
        )

        # Increasing guest_count 3 -> 4 adds ₹600 total extra fee (₹299 + ₹600 = ₹899)
        upd_4 = self.client.put(
            f"/api/bookings/{b_thu['id']}",
            headers=self._auth_headers(self.manager),
            json={"guest_count": 4},
        )
        self.assertEqual(upd_4.status_code, 200)
        d4 = upd_4.get_json()["booking"]
        self.assertEqual(d4["guest_count"], 4)
        self.assertEqual(d4["extra_person_count"], 2)
        self.assertEqual(d4["extra_person_fee_total"], 600.0)
        self.assertEqual(d4["total_amount"], 899.0)
        self.assertEqual(d4["pricing_snapshot"]["extra_person_count"], 2)
        self.assertEqual(d4["pricing_snapshot"]["total_amount"], 899.0)

        # Guest count = 5 (> 4) is rejected without altering booking/snapshot
        rej_5 = self.client.put(
            f"/api/bookings/{b_thu['id']}",
            headers=self._auth_headers(self.manager),
            json={"guest_count": 5},
        )
        self.assertEqual(rej_5.status_code, 400)
        self.assertEqual(rej_5.get_json()["error"], "validation_error")

        persisted_thu = db.session.get(Booking, b_thu["id"])
        self.assertEqual(persisted_thu.guest_count, 4)
        self.assertEqual(Decimal(str(persisted_thu.total_amount)), Decimal("899.00"))
        self.assertEqual(persisted_thu.pricing_rule_id, orig_rule_id)

        # AC booking guest_count 2 -> 4 -> ₹699 + ₹600 = ₹1,299; > 4 rejected
        upd_ac_4 = self.client.put(
            f"/api/bookings/{b_ac['id']}",
            headers=self._auth_headers(self.manager),
            json={"guest_count": 4},
        )
        self.assertEqual(upd_ac_4.status_code, 200)
        dac4 = upd_ac_4.get_json()["booking"]
        self.assertEqual(dac4["base_package_price"], 699.0)
        self.assertEqual(dac4["extra_person_count"], 2)
        self.assertEqual(dac4["extra_person_fee_total"], 600.0)
        self.assertEqual(dac4["total_amount"], 1299.0)
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{b_ac['id']}",
                headers=self._auth_headers(self.manager),
                json={"guest_count": 5},
            ).status_code,
            400,
        )

        # Decreasing guest_count below collected payment is blocked (409 total_below_paid_amount)
        pay_res = self.client.post(
            "/api/payments",
            headers=self._auth_headers(self.manager),
            json={
                "booking_id": b_thu["id"],
                "amount": 700,
                "payment_method": "upi",
                "status": "completed",
            },
        )
        self.assertEqual(pay_res.status_code, 201)
        below_paid = self.client.put(
            f"/api/bookings/{b_thu['id']}",
            headers=self._auth_headers(self.manager),
            json={"guest_count": 2},
        )
        self.assertEqual(below_paid.status_code, 409)
        self.assertEqual(below_paid.get_json()["error"], "total_below_paid_amount")

    def test_legacy_public_availability_enforces_packages_offers_occupancy_branch_and_unpriced_filters(self):
        from urllib.parse import urlencode

        branch0 = self.branches[0]
        branch1 = self.branches[1]

        def _avail(**params):
            resp = self.client.get(f"/api/public/availability?{urlencode(params)}")
            self.assertEqual(resp.status_code, 200)
            return resp.get_json()

        # 1. Standard Non-AC (Tue IST) and Standard AC (Tue IST) durations + 1h AC excluded
        non_ac_expected = {1: 999.0, 2: 599.0, 4: 699.0, 6: 799.0, 12: 999.0, 24: 1299.0}
        ac_expected = {2: 699.0, 4: 799.0, 6: 999.0, 12: 1399.0, 24: 1599.0}

        for hours, expected_price in non_ac_expected.items():
            ci, co = self._next_ist_weekday_window(1, hours, hour=10)
            data = _avail(
                branch_id=branch0.id,
                is_ac="false",
                booking_type="hourly",
                guest_count=2,
                check_in_at=ci,
                check_out_at=co,
            )
            self.assertGreater(data["available_count"], 0)
            self.assertEqual(data["available_rooms"][0]["estimated_total"], expected_price)

        ci_1h_ac, co_1h_ac = self._next_ist_weekday_window(1, 1, hour=10)
        ac_1h = _avail(
            branch_id=branch0.id,
            is_ac="true",
            booking_type="hourly",
            guest_count=2,
            check_in_at=ci_1h_ac,
            check_out_at=co_1h_ac,
        )
        self.assertEqual(ac_1h["available_count"], 0)

        for hours, expected_price in ac_expected.items():
            ci, co = self._next_ist_weekday_window(1, hours, hour=10)
            data = _avail(
                branch_id=branch0.id,
                is_ac="true",
                booking_type="hourly",
                guest_count=2,
                check_in_at=ci,
                check_out_at=co,
            )
            self.assertGreater(data["available_count"], 0)
            self.assertEqual(data["available_rooms"][0]["estimated_total"], expected_price)

        # 2. Monday ₹99 / 1h Non-AC offer; AC excluded
        mon_ci, mon_co = self._next_ist_weekday_window(0, 1, hour=11)
        mon_non_ac = _avail(
            branch_id=branch0.id,
            is_ac="false",
            booking_type="hourly",
            guest_count=2,
            check_in_at=mon_ci,
            check_out_at=mon_co,
        )
        self.assertGreater(mon_non_ac["available_count"], 0)
        self.assertEqual(mon_non_ac["available_rooms"][0]["estimated_total"], 99.0)
        self.assertTrue(mon_non_ac["available_rooms"][0]["pricing_snapshot"]["is_special"])

        mon_ac = _avail(
            branch_id=branch0.id,
            is_ac="true",
            booking_type="hourly",
            guest_count=2,
            check_in_at=mon_ci,
            check_out_at=mon_co,
        )
        self.assertEqual(mon_ac["available_count"], 0)

        # 3. Thursday ₹299 / 2h Non-AC offer + extra-person ₹300 (3->599, 4->899); AC excluded (699, 3->999)
        thu_ci, thu_co = self._next_ist_weekday_window(3, 2, hour=14)
        for guests, exp_non_ac, exp_ac in ((2, 299.0, 699.0), (3, 599.0, 999.0), (4, 899.0, 1299.0)):
            non_ac_q = _avail(
                branch_id=branch0.id,
                is_ac="false",
                booking_type="hourly",
                guest_count=guests,
                check_in_at=thu_ci,
                check_out_at=thu_co,
            )
            self.assertGreater(non_ac_q["available_count"], 0)
            self.assertEqual(non_ac_q["available_rooms"][0]["estimated_total"], exp_non_ac)
            self.assertEqual(
                non_ac_q["available_rooms"][0]["pricing_snapshot"]["special_inclusions"],
                "Includes chicken biryani and a cool drink",
            )

            ac_q = _avail(
                branch_id=branch0.id,
                is_ac="true",
                booking_type="hourly",
                guest_count=guests,
                check_in_at=thu_ci,
                check_out_at=thu_co,
            )
            self.assertGreater(ac_q["available_count"], 0)
            self.assertEqual(ac_q["available_rooms"][0]["estimated_total"], exp_ac)
            self.assertFalse(ac_q["available_rooms"][0]["pricing_snapshot"]["is_special"])

        # 4. Guest count = 5 (> 4) returns 0 rooms for both Non-AC and AC
        for ac_flag in ("false", "true"):
            over_cap = _avail(
                branch_id=branch0.id,
                is_ac=ac_flag,
                booking_type="hourly",
                guest_count=5,
                check_in_at=thu_ci,
                check_out_at=thu_co,
            )
            self.assertEqual(over_cap["available_count"], 0)

        # 5. Unpriced and inactive categories never presented as bookable inventory
        unpriced_cat = RoomCategory(
            branch_id=branch0.id,
            name="Unpriced Suite",
            max_occupancy=4,
            min_booking_hours=1,
            is_active=True,
        )
        inactive_cat = RoomCategory(
            branch_id=branch0.id,
            name="Inactive Suite",
            base_hourly_rate=Decimal("900.00"),
            max_occupancy=4,
            min_booking_hours=1,
            is_active=False,
        )
        db.session.add_all([unpriced_cat, inactive_cat])
        db.session.flush()
        db.session.add_all(
            [
                Room(
                    branch_id=branch0.id,
                    category_id=unpriced_cat.id,
                    room_number="190",
                    is_ac=True,
                    status="available",
                    is_active=True,
                ),
                Room(
                    branch_id=branch0.id,
                    category_id=inactive_cat.id,
                    room_number="191",
                    is_ac=True,
                    status="available",
                    is_active=True,
                ),
            ]
        )
        db.session.commit()

        for cid in (unpriced_cat.id, inactive_cat.id):
            self.assertEqual(
                _avail(
                    branch_id=branch0.id,
                    category_id=cid,
                    booking_type="hourly",
                    check_in_at=thu_ci,
                    check_out_at=thu_co,
                )["available_count"],
                0,
            )

        # 6. Branch-specific pricing: updating Branch 1 AC 2h does not alter Branch 2 AC 2h
        b0_ac_rule = db.session.execute(
            db.select(BranchPricingRule).where(
                BranchPricingRule.branch_id == branch0.id,
                BranchPricingRule.is_ac.is_(True),
                BranchPricingRule.duration_hours == 2,
                BranchPricingRule.weekday.is_(None),
            )
        ).scalar_one()
        b0_upd = self.client.put(
            f"/api/pricing/rules/{b0_ac_rule.id}",
            headers=self._auth_headers(self.owner),
            json={"package_price": 749, "reason": "Branch 0 AC adjustment"},
        )
        self.assertEqual(b0_upd.status_code, 200)

        tue_ci, tue_co = self._next_ist_weekday_window(1, 2, hour=14)
        self.assertEqual(
            _avail(
                branch_id=branch0.id,
                is_ac="true",
                booking_type="hourly",
                guest_count=2,
                check_in_at=tue_ci,
                check_out_at=tue_co,
            )["available_rooms"][0]["estimated_total"],
            749.0,
        )
        self.assertEqual(
            _avail(
                branch_id=branch1.id,
                is_ac="true",
                booking_type="hourly",
                guest_count=2,
                check_in_at=tue_ci,
                check_out_at=tue_co,
            )["available_rooms"][0]["estimated_total"],
            699.0,
        )

    def test_prohibited_duration_schedule_stay_option_and_extension_operations(self):
        cat0 = self.categories[0]
        cat1 = self.categories[1]
        thu_ci, thu_co = self._next_ist_weekday_window(3, 2, hour=14)
        tue_ci, tue_co = self._next_ist_weekday_window(1, 2, hour=12)

        # Create a confirmed booking at Branch 0 (Thursday 2h Non-AC offer) and Branch 1
        res_b0 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[0].id,
                "category_id": cat0.id,
                "is_ac": False,
                "booking_type": "hourly",
                "check_in_at": thu_ci,
                "check_out_at": thu_co,
                "guest_count": 2,
                "full_name": "Scope Check Guest",
                "email": "scope.b0@example.com",
                "phone": "9876545101",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_b0.status_code, 201)
        b0 = res_b0.get_json()["booking"]

        res_b1 = self.client.post(
            "/api/public/bookings",
            json={
                "branch_id": self.branches[1].id,
                "category_id": cat1.id,
                "is_ac": True,
                "booking_type": "hourly",
                "check_in_at": tue_ci,
                "check_out_at": tue_co,
                "guest_count": 2,
                "full_name": "Branch 1 Guest",
                "email": "scope.b1@example.com",
                "phone": "9876545102",
                "phone_country": "IN",
            },
        )
        self.assertEqual(res_b1.status_code, 201)
        b1_id = res_b1.get_json()["booking"]["id"]

        # 1. Cross-branch isolation on PUT, PATCH /extend, check-in, check-out, cancel
        self.assertEqual(
            self.client.put(
                f"/api/bookings/{b1_id}",
                headers=self._auth_headers(self.manager),
                json={"guest_count": 3},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                f"/api/bookings/{b1_id}/extend",
                headers=self._auth_headers(self.manager),
                json={"extend_hours": 1},
            ).status_code,
            403,
        )

        # 2. Prohibited PUT attempts (duration, check_in_at, check_out_at, booking_type) fail explicitly without mutation
        ci_dt = datetime.fromisoformat(b0["check_in_at"])
        co_dt = datetime.fromisoformat(b0["check_out_at"])
        prohibited_payloads = [
            {"booking_type": "full_day"},
            {"booking_type": "hourly"},
            {"check_in_at": (ci_dt + timedelta(hours=1)).isoformat()},
            {"check_in_at": ci_dt.isoformat()},
            {"check_out_at": (co_dt + timedelta(hours=2)).isoformat()},
            {"check_out_at": co_dt.isoformat()},
            {"duration_units": 4},
            {"duration_hours": 4},
            {"duration": 4},
            {"guest_count": 3, "check_out_at": (co_dt + timedelta(hours=1)).isoformat()},
        ]
        for bad_json in prohibited_payloads:
            resp = self.client.put(
                f"/api/bookings/{b0['id']}",
                headers=self._auth_headers(self.manager),
                json=bad_json,
            )
            self.assertEqual(resp.status_code, 400, f"Expected 400 for {bad_json}")
            self.assertEqual(resp.get_json()["error"], "operation_not_supported")

        persisted_after_bad = db.session.get(Booking, b0["id"])
        self.assertEqual(persisted_after_bad.guest_count, 2)
        self.assertEqual(persisted_after_bad.duration_units, 2)
        self.assertEqual(persisted_after_bad.booking_type, "hourly")
        self.assertEqual(Decimal(str(persisted_after_bad.total_amount)), Decimal("299.00"))
        self.assertEqual(persisted_after_bad.pricing_snapshot["total_amount"], 299.0)

        # 3. Permitted guest_count + special_requests updates still work cleanly
        ok_upd = self.client.put(
            f"/api/bookings/{b0['id']}",
            headers=self._auth_headers(self.manager),
            json={"guest_count": 3, "special_requests": "Ground floor if open"},
        )
        self.assertEqual(ok_upd.status_code, 200)
        upd_booking = ok_upd.get_json()["booking"]
        self.assertEqual(upd_booking["guest_count"], 3)
        self.assertEqual(upd_booking["special_requests"], "Ground floor if open")
        self.assertEqual(upd_booking["total_amount"], 599.0)
        self.assertEqual(upd_booking["extra_person_fee_total"], 300.0)

        # 4. Normal arrival/departure lifecycle actions still work while PATCH /extend fails explicitly
        ci_res = self.client.patch(
            f"/api/bookings/{b0['id']}/check-in",
            headers=self._auth_headers(self.manager),
        )
        self.assertEqual(ci_res.status_code, 200)
        self.assertEqual(ci_res.get_json()["booking"]["status"], "checked_in")

        ext_res = self.client.patch(
            f"/api/bookings/{b0['id']}/extend",
            headers=self._auth_headers(self.owner),
            json={"extend_hours": 2},
        )
        self.assertEqual(ext_res.status_code, 400)
        self.assertEqual(ext_res.get_json()["error"], "operation_not_supported")

        persisted_after_ext = db.session.get(Booking, b0["id"])
        self.assertEqual(persisted_after_ext.duration_units, 2)
        self.assertEqual(Decimal(str(persisted_after_ext.total_amount)), Decimal("599.00"))

        co_res = self.client.patch(
            f"/api/bookings/{b0['id']}/check-out",
            headers=self._auth_headers(self.manager),
        )
        self.assertEqual(co_res.status_code, 200)
        self.assertEqual(co_res.get_json()["booking"]["status"], "checked_out")

        # Cancel on Branch 1 booking by Owner still works cleanly
        cancel_res = self.client.patch(
            f"/api/bookings/{b1_id}/cancel",
            headers=self._auth_headers(self.owner),
            json={"cancellation_reason": "Guest cancelled"},
        )
        self.assertEqual(cancel_res.status_code, 200)
        self.assertEqual(cancel_res.get_json()["booking"]["status"], "cancelled")


class TestConcurrentProductionPricingBookings(unittest.TestCase):
    """Concurrent booking safety with seeded approved production pricing."""

    def test_concurrent_thursday_non_ac_offer_bookings_allocate_separate_rooms(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmpdir:
            db_path = Path(tmpdir) / "concurrent_prod_pricing.db"
            app = create_app(
                {
                    "TESTING": True,
                    "SQLALCHEMY_DATABASE_URI": f"sqlite:///{db_path.as_posix()}?timeout=30",
                    "SECRET_KEY": "test-flask-secret-key-at-least-32-bytes-long",
                    "JWT_SECRET_KEY": "test-jwt-secret-key-at-least-32-bytes-long",
                    "PUBLIC_BOOKING_RATE_LIMIT_ENABLED": False,
                }
            )
            try:
                with app.app_context():
                    db.create_all()
                    b = Branch(name="Hastinapuram", code="HGR-HYD-01", city="Hyderabad", country="India", phone="8328441629", is_active=True)
                    db.session.add(b)
                    db.session.flush()
                    cat = RoomCategory(branch_id=b.id, name="Standard", max_occupancy=2, is_active=True)
                    db.session.add(cat)
                    db.session.flush()
                    r1 = Room(branch_id=b.id, category_id=cat.id, room_number="101", is_ac=False, status="available", is_active=True)
                    r2 = Room(branch_id=b.id, category_id=cat.id, room_number="102", is_ac=False, status="available", is_active=True)
                    db.session.add_all([r1, r2])
                    db.session.commit()
                    seed_approved_production_pricing(db.session)
                    db.session.commit()
                    branch_id, cat_id = b.id, cat.id
                    db.session.remove()

                now_ist = datetime.now(timezone.utc).astimezone(IST)
                days_ahead = (3 - now_ist.weekday()) % 7 + 7
                ci_ist = (now_ist + timedelta(days=days_ahead)).replace(hour=13, minute=0, second=0, microsecond=0)
                co_ist = ci_ist + timedelta(hours=2)
                ci_iso = ci_ist.astimezone(timezone.utc).isoformat()
                co_iso = co_ist.astimezone(timezone.utc).isoformat()

                barrier = threading.Barrier(2)
                serialize_lock = threading.RLock()
                orig_lock_room = avail_svc.lock_room_for_update
                responses: list[tuple[int, dict]] = []
                resp_lock = threading.Lock()
                thread_locks = threading.local()

                def locked_room_sqlite(rid):
                    if not getattr(thread_locks, "held", False):
                        serialize_lock.acquire()
                        thread_locks.held = True
                    return orig_lock_room(rid)

                def _book(idx: int):
                    with app.test_client() as client:
                        barrier.wait(timeout=5)
                        try:
                            resp = client.post(
                                "/api/public/bookings",
                                json={
                                    "branch_id": branch_id,
                                    "category_id": cat_id,
                                    "is_ac": False,
                                    "booking_type": "hourly",
                                    "check_in_at": ci_iso,
                                    "check_out_at": co_iso,
                                    "guest_count": 2,
                                    "full_name": f"Concurrent Thu {idx}",
                                    "email": f"cthu{idx}@example.com",
                                    "phone": f"987654111{idx}",
                                    "phone_country": "IN",
                                },
                            )
                            with resp_lock:
                                responses.append((resp.status_code, resp.get_json()))
                        finally:
                            if getattr(thread_locks, "held", False):
                                thread_locks.held = False
                                serialize_lock.release()

                with patch("app.services.availability.lock_room_for_update", side_effect=locked_room_sqlite):
                    t1 = threading.Thread(target=_book, args=(1,))
                    t2 = threading.Thread(target=_book, args=(2,))
                    t1.start()
                    t2.start()
                    t1.join(timeout=10)
                    t2.join(timeout=10)

                self.assertEqual([r[0] for r in responses], [201, 201])
                room_ids = {r[1]["booking"]["room_id"] for r in responses}
                self.assertEqual(len(room_ids), 2)
                for _, payload in responses:
                    self.assertEqual(payload["booking"]["total_amount"], 299.0)
                    self.assertEqual(
                        payload["booking"]["pricing_snapshot"]["special_inclusions"],
                        "Includes chicken biryani and a cool drink",
                    )
            finally:
                with app.app_context():
                    db.session.remove()
                    db.engine.dispose()


if __name__ == "__main__":
    unittest.main()

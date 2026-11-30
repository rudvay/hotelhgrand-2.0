import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import create_app
from app.extensions import db
from app.models import Branch

SAMPLE_BRANCHES = (
    {
        "name": "HotelHGrand Hyderabad",
        "code": "HGR-HYD-01",
        "address": "Plot 42, Road No. 12, Banjara Hills",
        "city": "Hyderabad",
        "state": "Telangana",
        "country": "India",
        "postal_code": "500034",
        "phone": "+91-40-40001001",
        "email": "hyderabad@hotelhgrand.in",
        "is_active": True,
    },
    {
        "name": "HotelHGrand Bengaluru",
        "code": "HGR-BLR-01",
        "address": "88, 100 Feet Road, Indiranagar",
        "city": "Bengaluru",
        "state": "Karnataka",
        "country": "India",
        "postal_code": "560038",
        "phone": "+91-80-40002002",
        "email": "bengaluru@hotelhgrand.in",
        "is_active": True,
    },
    {
        "name": "HotelHGrand Chennai",
        "code": "HGR-CHN-01",
        "address": "15, Cathedral Road, Gopalapuram",
        "city": "Chennai",
        "state": "Tamil Nadu",
        "country": "India",
        "postal_code": "600086",
        "phone": "+91-44-40003003",
        "email": "chennai@hotelhgrand.in",
        "is_active": True,
    },
    {
        "name": "HotelHGrand Vijayawada",
        "code": "HGR-VJA-01",
        "address": "27-14-9, MG Road, Governorpet",
        "city": "Vijayawada",
        "state": "Andhra Pradesh",
        "country": "India",
        "postal_code": "520002",
        "phone": "+91-866-4000404",
        "email": "vijayawada@hotelhgrand.in",
        "is_active": True,
    },
)


def seed_branches() -> dict[str, int]:
    """Idempotently seed the four sample HotelHGrand branches using ORM."""
    created_count = 0
    existing_count = 0

    try:
        for branch_data in SAMPLE_BRANCHES:
            normalized_code = branch_data["code"].strip().upper()
            existing_branch = db.session.execute(
                db.select(Branch).where(
                    (Branch.code == normalized_code)
                    | (Branch.name == branch_data["name"])
                )
            ).scalar_one_or_none()

            if existing_branch is not None:
                existing_count += 1
                print(
                    f"[EXISTS] Branch already exists: "
                    f"{existing_branch.name} ({existing_branch.code}) - skipping."
                )
                continue

            branch = Branch(**branch_data)
            db.session.add(branch)
            db.session.flush()
            created_count += 1
            print(
                f"[CREATED] Seeded branch: "
                f"{branch.name} ({branch.code}) in {branch.city}, {branch.state}."
            )

        if created_count > 0:
            db.session.commit()
        else:
            db.session.rollback()

    except Exception:
        db.session.rollback()
        raise

    print(
        f"Branch seeding complete: {created_count} created, "
        f"{existing_count} already existed."
    )
    return {"created": created_count, "existing": existing_count}


def main() -> None:
    """Create the Flask app context and execute branch seeding."""
    app = create_app()
    with app.app_context():
        seed_branches()


if __name__ == "__main__":
    main()

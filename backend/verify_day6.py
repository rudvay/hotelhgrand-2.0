from app import create_app
from app.extensions import db

app = create_app()

with app.app_context():
    revision = db.session.execute(
        db.text("SELECT version_num FROM alembic_version")
    ).scalar()

    print("Alembic revision:", revision)
    print("\nPayment columns:")

    rows = db.session.execute(
        db.text("SHOW COLUMNS FROM payments")
    ).all()

    for row in rows:
        print(row[0], row[1], "NULL=" + row[2], "DEFAULT=" + str(row[4]))

    print("\nPayment check constraints:")

    constraints = db.session.execute(
        db.text("""
            SELECT CONSTRAINT_NAME
            FROM information_schema.TABLE_CONSTRAINTS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'payments'
              AND CONSTRAINT_TYPE = 'CHECK'
        """)
    ).all()

    for constraint in constraints:
        print(constraint[0])

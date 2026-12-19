import sqlalchemy as sa

from app import create_app
from app.extensions import db

app = create_app()

with app.app_context():
    revision = db.session.execute(
        sa.text("SELECT version_num FROM alembic_version")
    ).scalar()

    inspector = sa.inspect(db.engine)
    print("Database dialect:", inspector.dialect.name)
    print("Alembic revision:", revision)
    print("\nPayment columns:")

    for col in inspector.get_columns("payments"):
        print(
            col["name"],
            col["type"],
            "NULL=" + ("YES" if col.get("nullable") else "NO"),
            "DEFAULT=" + str(col.get("default")),
        )

    print("\nPayment check constraints:")

    for constraint in inspector.get_check_constraints("payments"):
        print(constraint.get("name"))

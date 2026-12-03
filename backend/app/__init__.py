
import os
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify
from flask_cors import CORS
from sqlalchemy import URL, text
from sqlalchemy.exc import SQLAlchemyError

from app.extensions import db, migrate, jwt

load_dotenv(Path(__file__).resolve().parent.parent / ".env")


def create_app(test_config: dict | None = None):
    app = Flask(__name__)

    required_vars = [
        "DB_NAME",
        "DB_USER",
        "DB_PASSWORD",
        "SECRET_KEY",
    ]

    missing = [key for key in required_vars if not os.getenv(key)]
    if missing and test_config is None:
        raise RuntimeError(
            "Missing environment variables: " + ", ".join(missing)
        )

    if test_config and "SQLALCHEMY_DATABASE_URI" in test_config:
        database_url = test_config["SQLALCHEMY_DATABASE_URI"]
    else:
        database_url = URL.create(
            drivername="mysql+pymysql",
            username=os.getenv("DB_USER"),
            password=os.getenv("DB_PASSWORD"),
            host=os.getenv("DB_HOST", "127.0.0.1"),
            port=int(os.getenv("DB_PORT", "3306")),
            database=os.getenv("DB_NAME"),
        )

    app.config["SECRET_KEY"] = os.getenv("SECRET_KEY")
    app.config["SQLALCHEMY_DATABASE_URI"] = database_url
    app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
    app.config["JWT_SECRET_KEY"] = os.getenv("SECRET_KEY")
    app.config["JWT_ACCESS_TOKEN_EXPIRES"] = timedelta(minutes=15)
    app.config["JWT_REFRESH_TOKEN_EXPIRES"] = timedelta(days=7)

    if test_config:
        app.config.update(test_config)

    db.init_app(app)
    from app import models  # noqa: F401
    migrate.init_app(app, db)
    jwt.init_app(app)
    CORS(app)

    from app.auth import register_jwt_callbacks
    from app.cli import register_cli_commands
    from app.routes import (
        auth_bp,
        bookings_bp,
        customers_bp,
        payments_bp,
        public_bp,
        room_categories_bp,
        rooms_bp,
    )

    register_jwt_callbacks(jwt)
    app.register_blueprint(auth_bp)
    app.register_blueprint(room_categories_bp)
    app.register_blueprint(rooms_bp)
    app.register_blueprint(bookings_bp)
    app.register_blueprint(customers_bp)
    app.register_blueprint(payments_bp)
    app.register_blueprint(public_bp)
    register_cli_commands(app)

    @app.route("/", methods=["GET"])
    def home():
        return jsonify({
            "message": "Welcome to HotelHGrand API!",
            "status": "running",
            "project": "HotelHGrand"
        })

    @app.route("/api/health", methods=["GET"])
    def health():
        return jsonify({
            "status": "healthy",
            "service": "HotelHGrand Backend"
        }), 200

    @app.route("/api/db-health", methods=["GET"])
    def database_health():
        try:
            database_name = db.session.execute(
                text("SELECT DATABASE()")
            ).scalar_one()

            return jsonify({
                "status": "connected",
                "database": database_name
            }), 200

        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Database connection failed")
            return jsonify({
                "status": "error",
                "message": "Database connection failed"
            }), 503

    return app

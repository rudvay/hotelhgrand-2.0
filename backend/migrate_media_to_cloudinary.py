"""Standalone idempotent runner to migrate local hotel assets to Cloudinary.

Usage:
    python migrate_media_to_cloudinary.py [--dry-run]
"""
from __future__ import annotations

import argparse
import sys

from app import create_app
from app.services.hotel_media_service import migrate_local_media_to_cloudinary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate local hotel media assets to Cloudinary")
    parser.add_argument("--dry-run", action="store_true", help="List planned uploads without modifying DB or Cloudinary")
    args = parser.parse_args(argv)

    app = create_app()
    with app.app_context():
        report = migrate_local_media_to_cloudinary(dry_run=args.dry_run)
        print(
            f"Cloudinary migration complete (dry_run={args.dry_run}): "
            f"uploaded={len(report['uploaded'])}, "
            f"skipped={len(report['skipped'])}, "
            f"errors={len(report['errors'])}"
        )
        for item in report["uploaded"]:
            print(
                f"  UPLOADED slot={item['slot_type']} branch_id={item.get('branch_id')} "
                f"file={item['file']} public_id={item.get('public_id')} url={item.get('url')}"
            )
        if report["errors"]:
            for err in report["errors"]:
                print(f"  ERROR: {err}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

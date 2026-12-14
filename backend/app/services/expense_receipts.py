import re
import uuid
from pathlib import Path

from flask import current_app
from werkzeug.utils import secure_filename

DEFAULT_MAX_RECEIPT_BYTES = 5 * 1024 * 1024  # 5 MiB

ALLOWED_RECEIPT_EXTENSIONS: dict[str, str] = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}

_STORAGE_KEY_RE = re.compile(r"^[a-f0-9]{32}\.(pdf|png|jpg|jpeg|webp)$")


def get_receipt_upload_root() -> Path:
    """Resolve the configured directory where expense receipts are stored."""
    configured = current_app.config.get("EXPENSE_RECEIPT_UPLOAD_DIR")
    if configured:
        root = Path(configured)
    else:
        root = Path(current_app.instance_path) / "uploads" / "expense_receipts"
    root.mkdir(parents=True, exist_ok=True)
    return root.resolve()


def get_max_receipt_bytes() -> int:
    """Return configured maximum receipt upload size in bytes."""
    raw = current_app.config.get("EXPENSE_RECEIPT_MAX_BYTES", DEFAULT_MAX_RECEIPT_BYTES)
    try:
        parsed = int(raw)
        return parsed if parsed > 0 else DEFAULT_MAX_RECEIPT_BYTES
    except (TypeError, ValueError):
        return DEFAULT_MAX_RECEIPT_BYTES


def _matches_magic_bytes(ext: str, header: bytes) -> bool:
    """Verify file magic-byte signature matches the declared extension."""
    if ext == ".pdf":
        return header.startswith(b"%PDF-")
    if ext == ".png":
        return header.startswith(b"\x89PNG\r\n\x1a\n")
    if ext in (".jpg", ".jpeg"):
        return header.startswith(b"\xff\xd8\xff")
    if ext == ".webp":
        return len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"
    return False


def _sanitize_display_filename(raw_filename: str | None, ext: str) -> str:
    """Produce a safe basename for display without path segments."""
    cleaned = secure_filename((raw_filename or "").strip())
    if not cleaned:
        return f"receipt{ext}"
    if len(cleaned) > 200:
        stem = cleaned[: 200 - len(ext)]
        return f"{stem}{ext}"
    return cleaned


def save_receipt_file(file_storage) -> tuple[dict | None, tuple[str, str, int] | None]:
    """Validate and persist an uploaded receipt file safely on disk.

    Returns (metadata_dict, None) on success, or (None, (error_code, message, status_code)).
    """
    if file_storage is None:
        return None, ("validation_error", "Receipt file is required.", 400)

    raw_name = getattr(file_storage, "filename", None) or ""
    if not raw_name.strip():
        return None, ("validation_error", "Receipt file name cannot be empty.", 400)

    ext = Path(raw_name).suffix.lower()
    if ext not in ALLOWED_RECEIPT_EXTENSIONS:
        return None, (
            "validation_error",
            "Receipt must be a PDF, PNG, JPG, JPEG, or WEBP file.",
            400,
        )

    max_bytes = get_max_receipt_bytes()
    stream = file_storage.stream
    try:
        stream.seek(0)
    except Exception:
        pass

    content = stream.read(max_bytes + 1)
    if not content:
        return None, ("validation_error", "Uploaded receipt file is empty.", 400)
    if len(content) > max_bytes:
        max_mb = max(1, max_bytes // (1024 * 1024))
        return None, (
            "file_too_large",
            f"Receipt file size must not exceed {max_mb} MB.",
            413,
        )

    if not _matches_magic_bytes(ext, content[:16]):
        return None, (
            "validation_error",
            "Uploaded file content does not match a valid PDF or image format.",
            400,
        )

    upload_root = get_receipt_upload_root()
    storage_key = f"{uuid.uuid4().hex}{ext}"
    target_path = (upload_root / storage_key).resolve()
    if target_path.parent != upload_root:
        return None, ("invalid_path", "Invalid receipt storage destination.", 400)

    target_path.write_bytes(content)

    return (
        {
            "receipt_filename": _sanitize_display_filename(raw_name, ext),
            "receipt_storage_key": storage_key,
            "receipt_mime_type": ALLOWED_RECEIPT_EXTENSIONS[ext],
            "receipt_size_bytes": len(content),
        },
        None,
    )


def resolve_receipt_path(storage_key: str | None) -> Path | None:
    """Safely resolve an existing receipt file path inside the upload root."""
    if not storage_key or not _STORAGE_KEY_RE.fullmatch(storage_key):
        return None
    upload_root = get_receipt_upload_root()
    candidate = (upload_root / storage_key).resolve()
    if candidate.parent != upload_root or not candidate.is_file():
        return None
    return candidate


def delete_receipt_file(storage_key: str | None) -> None:
    """Best-effort safe deletion of a receipt file inside the upload root."""
    path = resolve_receipt_path(storage_key)
    if path is not None:
        try:
            path.unlink()
        except OSError:
            pass

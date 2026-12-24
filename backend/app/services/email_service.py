from datetime import datetime, timezone
from email.message import EmailMessage
import json
import os
from pathlib import Path
import re
import smtplib
import socket
import ssl
import threading

from flask import current_app

from app.auth.validators import validate_email

_SMTP_LOCK = threading.Lock()
_SECURITY_MODES = ("starttls", "ssl", "none")
_SAFE_HOSTNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-]{0,253}[A-Za-z0-9]?$")


class EmailDeliveryNotConfiguredError(RuntimeError):
    """Raised when no SMTP or configured email delivery provider is available."""


class EmailDeliveryFailedError(RuntimeError):
    """Raised when an external email delivery provider fails to deliver a message."""


class SmtpConfigurationValidationError(ValueError):
    """Raised when supplied SMTP configuration settings are invalid."""


def _resolve_smtp_settings_file() -> Path | None:
    """Resolve persistent server-side SMTP config path, isolating unit tests unless explicitly configured."""
    explicit = current_app.config.get("SMTP_SETTINGS_PATH")
    if explicit:
        return Path(str(explicit))
    if current_app.config.get("TESTING"):
        return None
    return Path(current_app.instance_path) / "config" / "smtp_settings.json"


def _load_saved_smtp_overrides() -> dict | None:
    cfg_path = _resolve_smtp_settings_file()
    if cfg_path is None or not cfg_path.is_file():
        return None
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else None
    except (OSError, ValueError):
        return None


def _resolve_security_mode(use_ssl: bool, use_tls: bool) -> str:
    if use_ssl:
        return "ssl"
    if use_tls:
        return "starttls"
    return "none"


def _get_smtp_settings() -> dict:
    env_host = (current_app.config.get("SMTP_HOST") or "").strip()
    env_from_email = (current_app.config.get("SMTP_FROM_EMAIL") or "").strip()
    env_username = (current_app.config.get("SMTP_USERNAME") or "").strip()
    env_password = current_app.config.get("SMTP_PASSWORD") or ""
    env_use_ssl = bool(current_app.config.get("SMTP_USE_SSL", False))
    env_use_tls = bool(current_app.config.get("SMTP_USE_TLS", True))
    try:
        env_port = int(current_app.config.get("SMTP_PORT", 587))
    except (TypeError, ValueError):
        env_port = 587

    saved = _load_saved_smtp_overrides()
    if saved:
        host = str(saved.get("host") or "").strip()
        from_email = str(saved.get("from_email") or "").strip()
        username = str(saved.get("username") or "").strip()
        password = str(saved.get("password") or "")
        use_ssl = bool(saved.get("use_ssl", False))
        use_tls = False if use_ssl else bool(saved.get("use_tls", True))
        try:
            port = int(saved.get("port", 587))
        except (TypeError, ValueError):
            port = 587
        source = "owner_settings"
        updated_at = saved.get("updated_at")
    else:
        host = env_host
        from_email = env_from_email
        username = env_username
        password = env_password
        use_ssl = env_use_ssl
        use_tls = False if env_use_ssl else env_use_tls
        port = env_port
        source = "environment" if (env_host and env_from_email) else "unconfigured"
        updated_at = None

    return {
        "host": host,
        "port": port,
        "from_email": from_email,
        "username": username,
        "password": password,
        "use_ssl": use_ssl,
        "use_tls": use_tls,
        "security_mode": _resolve_security_mode(use_ssl, use_tls),
        "source": source,
        "updated_at": updated_at,
    }


def get_safe_smtp_status() -> dict:
    """Return non-secret SMTP settings summary for Owner UI (never exposes passwords)."""
    cfg = _get_smtp_settings()
    custom_handler = callable(current_app.config.get("EMAIL_DELIVERY_HANDLER"))
    smtp_ready = bool(cfg["host"] and cfg["from_email"])
    return {
        "configured": bool(custom_handler or smtp_ready),
        "smtp_configured": smtp_ready,
        "source": "custom_handler" if (custom_handler and not smtp_ready) else cfg["source"],
        "host": cfg["host"],
        "port": cfg["port"],
        "security_mode": cfg["security_mode"],
        "use_ssl": cfg["use_ssl"],
        "use_tls": cfg["use_tls"],
        "from_email": cfg["from_email"],
        "username": cfg["username"],
        "password_configured": bool(cfg["password"]),
        "updated_at": cfg["updated_at"],
    }


def validate_and_save_smtp_settings(payload: dict, *, actor_user_id: int | None = None) -> dict:
    """Validate Owner-supplied SMTP settings, persist securely server-side, and reload config."""
    if not isinstance(payload, dict):
        raise SmtpConfigurationValidationError("SMTP payload must be a JSON object.")

    raw_host = payload.get("host")
    if not isinstance(raw_host, str) or not raw_host.strip():
        raise SmtpConfigurationValidationError("SMTP host is required.")
    host = raw_host.strip()
    if any(ch in host for ch in ("\r", "\n", "\x00")) or not _SAFE_HOSTNAME_RE.fullmatch(host):
        raise SmtpConfigurationValidationError("SMTP host must be a valid hostname or IP address.")

    raw_port = payload.get("port", 587)
    if isinstance(raw_port, bool):
        raise SmtpConfigurationValidationError("SMTP port must be an integer between 1 and 65535.")
    try:
        port = int(raw_port)
    except (TypeError, ValueError) as exc:
        raise SmtpConfigurationValidationError(
            "SMTP port must be an integer between 1 and 65535."
        ) from exc
    if port < 1 or port > 65535:
        raise SmtpConfigurationValidationError("SMTP port must be between 1 and 65535.")

    raw_mode = payload.get("security_mode")
    if raw_mode is not None:
        if not isinstance(raw_mode, str) or raw_mode.strip().lower() not in _SECURITY_MODES:
            raise SmtpConfigurationValidationError(
                "security_mode must be 'starttls', 'ssl', or 'none'."
            )
        security_mode = raw_mode.strip().lower()
        use_ssl = security_mode == "ssl"
        use_tls = security_mode == "starttls"
    else:
        use_ssl = bool(payload.get("use_ssl", False))
        use_tls = bool(payload.get("use_tls", True))
        if use_ssl and use_tls:
            raise SmtpConfigurationValidationError(
                "SMTP SSL and STARTTLS cannot both be enabled simultaneously."
            )
        security_mode = _resolve_security_mode(use_ssl, use_tls)

    from_email, from_err = validate_email(payload.get("from_email"))
    if from_err or not from_email:
        raise SmtpConfigurationValidationError(from_err or "Valid From email address is required.")

    raw_username = payload.get("username")
    if raw_username is None:
        username = ""
    elif isinstance(raw_username, str):
        username = raw_username.strip()
        if any(ch in username for ch in ("\r", "\n", "\x00")) or len(username) > 255:
            raise SmtpConfigurationValidationError("SMTP username contains invalid characters or exceeds 255 chars.")
    else:
        raise SmtpConfigurationValidationError("SMTP username must be a string.")

    current_cfg = _get_smtp_settings()
    clear_password = bool(payload.get("clear_password", False))
    raw_password = payload.get("password")
    if raw_password is not None and not isinstance(raw_password, str):
        raise SmtpConfigurationValidationError("SMTP password must be a string.")

    if clear_password:
        password = ""
    elif isinstance(raw_password, str) and raw_password != "":
        if any(ch in raw_password for ch in ("\r", "\n", "\x00")):
            raise SmtpConfigurationValidationError("SMTP password contains invalid control characters.")
        password = raw_password
    else:
        password = current_cfg["password"] or ""

    if username and not password:
        raise SmtpConfigurationValidationError(
            "An SMTP password or app password is required when an SMTP username is configured."
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    record = {
        "host": host,
        "port": port,
        "security_mode": security_mode,
        "use_ssl": use_ssl,
        "use_tls": use_tls,
        "from_email": from_email,
        "username": username,
        "password": password,
        "updated_at": now_iso,
        "updated_by_user_id": actor_user_id,
    }

    with _SMTP_LOCK:
        cfg_path = _resolve_smtp_settings_file()
        if cfg_path is not None:
            cfg_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = cfg_path.with_suffix(".tmp")
            tmp_path.write_text(json.dumps(record, indent=2), encoding="utf-8")
            try:
                os.chmod(tmp_path, 0o600)
            except OSError:
                pass
            os.replace(tmp_path, cfg_path)
            try:
                os.chmod(cfg_path, 0o600)
            except OSError:
                pass

        # Reload live Flask app.config values immediately
        current_app.config["SMTP_HOST"] = host
        current_app.config["SMTP_PORT"] = port
        current_app.config["SMTP_FROM_EMAIL"] = from_email
        current_app.config["SMTP_USERNAME"] = username
        current_app.config["SMTP_PASSWORD"] = password
        current_app.config["SMTP_USE_SSL"] = use_ssl
        current_app.config["SMTP_USE_TLS"] = use_tls

    return get_safe_smtp_status()


def is_email_delivery_configured() -> bool:
    """Return True only when an email delivery handler or SMTP transport is configured."""
    if callable(current_app.config.get("EMAIL_DELIVERY_HANDLER")):
        return True
    smtp_cfg = _get_smtp_settings()
    return bool(smtp_cfg["host"] and smtp_cfg["from_email"])


def _deliver_smtp_message(msg: EmailMessage, smtp_cfg: dict) -> None:
    tls_context = ssl.create_default_context()
    try:
        if smtp_cfg["use_ssl"]:
            with smtplib.SMTP_SSL(
                smtp_cfg["host"],
                smtp_cfg["port"],
                timeout=10,
                context=tls_context,
            ) as client:
                client.ehlo()
                if smtp_cfg["username"]:
                    client.login(smtp_cfg["username"], smtp_cfg["password"])
                client.send_message(msg)
        else:
            with smtplib.SMTP(smtp_cfg["host"], smtp_cfg["port"], timeout=10) as client:
                client.ehlo()
                if smtp_cfg["use_tls"]:
                    client.starttls(context=tls_context)
                    client.ehlo()
                if smtp_cfg["username"]:
                    client.login(smtp_cfg["username"], smtp_cfg["password"])
                client.send_message(msg)
    except smtplib.SMTPAuthenticationError as exc:
        raise EmailDeliveryFailedError(
            "SMTP authentication failed. Verify the SMTP username and app password."
        ) from exc
    except ssl.SSLError as exc:
        raise EmailDeliveryFailedError(
            "TLS/SSL handshake failed. Confirm SSL (port 465) vs STARTTLS (port 587) matches the SMTP server."
        ) from exc
    except (smtplib.SMTPConnectError, socket.gaierror, TimeoutError) as exc:
        raise EmailDeliveryFailedError(
            "Could not connect to the SMTP server. Verify SMTP host, port, and network connectivity."
        ) from exc
    except smtplib.SMTPSenderRefused as exc:
        raise EmailDeliveryFailedError(
            "SMTP server rejected the configured From email address."
        ) from exc
    except smtplib.SMTPRecipientsRefused as exc:
        raise EmailDeliveryFailedError(
            "SMTP server rejected the recipient email address."
        ) from exc
    except (smtplib.SMTPException, OSError) as exc:
        raise EmailDeliveryFailedError(
            "SMTP server failed to deliver the email message."
        ) from exc


def send_owner_email_verification(
    *,
    to_email: str,
    owner_name: str,
    verification_token: str,
    expires_minutes: int,
) -> None:
    """Send an Owner email-change verification token via the configured provider."""
    if not is_email_delivery_configured():
        raise EmailDeliveryNotConfiguredError(
            "Email verification delivery is not configured on this server. "
            "Configure SMTP settings in Owner Account Settings before changing your login email."
        )

    subject = "HotelHGrand — Verify Your New Owner Login Email"
    body = (
        f"Hello {owner_name},\n\n"
        "A request was made to change your HotelHGrand Owner login email to this address.\n"
        f"Enter the following verification token in Owner Account Settings within {expires_minutes} minutes:\n\n"
        f"{verification_token}\n\n"
        "If you did not request this change, ignore this message and review your Owner password.\n"
    )

    custom_handler = current_app.config.get("EMAIL_DELIVERY_HANDLER")
    if callable(custom_handler):
        try:
            custom_handler(
                to_email=to_email,
                subject=subject,
                body=body,
                token=verification_token,
            )
            return
        except Exception as exc:
            raise EmailDeliveryFailedError("Configured email provider failed to send verification email.") from exc

    smtp_cfg = _get_smtp_settings()
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = smtp_cfg["from_email"]
    msg["To"] = to_email
    msg.set_content(body)
    _deliver_smtp_message(msg, smtp_cfg)


def send_smtp_test_email(*, to_email: str, actor_name: str) -> dict:
    """Validate recipient and send a live SMTP verification test message cleanly."""
    clean_recipient, recipient_err = validate_email(to_email)
    if recipient_err or not clean_recipient:
        raise SmtpConfigurationValidationError(
            recipient_err or "A valid test recipient email address is required."
        )

    if not is_email_delivery_configured():
        raise EmailDeliveryNotConfiguredError(
            "SMTP settings are not configured yet. Save SMTP host and From email before testing."
        )

    subject = "HotelHGrand — SMTP Configuration Test Email"
    body = (
        f"Hello {actor_name},\n\n"
        "This test email confirms that HotelHGrand's Owner SMTP configuration "
        "is valid and able to deliver emails successfully.\n"
    )

    custom_handler = current_app.config.get("EMAIL_DELIVERY_HANDLER")
    if callable(custom_handler):
        try:
            custom_handler(
                to_email=clean_recipient,
                subject=subject,
                body=body,
                token=None,
            )
            return {"recipient_email": clean_recipient, "transport": "custom_handler"}
        except Exception as exc:
            raise EmailDeliveryFailedError(
                "Configured email handler failed to send test email."
            ) from exc

    smtp_cfg = _get_smtp_settings()
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = smtp_cfg["from_email"]
    msg["To"] = clean_recipient
    msg.set_content(body)
    _deliver_smtp_message(msg, smtp_cfg)
    return {"recipient_email": clean_recipient, "transport": smtp_cfg["security_mode"]}

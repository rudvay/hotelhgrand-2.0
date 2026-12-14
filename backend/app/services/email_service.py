from email.message import EmailMessage
import smtplib

from flask import current_app


class EmailDeliveryNotConfiguredError(RuntimeError):
    """Raised when no SMTP or configured email delivery provider is available."""


class EmailDeliveryFailedError(RuntimeError):
    """Raised when an external email delivery provider fails to deliver a message."""


def _get_smtp_settings() -> dict:
    host = (current_app.config.get("SMTP_HOST") or "").strip()
    from_email = (current_app.config.get("SMTP_FROM_EMAIL") or "").strip()
    username = (current_app.config.get("SMTP_USERNAME") or "").strip()
    password = current_app.config.get("SMTP_PASSWORD") or ""
    use_ssl = bool(current_app.config.get("SMTP_USE_SSL", False))
    use_tls = bool(current_app.config.get("SMTP_USE_TLS", True))
    try:
        port = int(current_app.config.get("SMTP_PORT", 587))
    except (TypeError, ValueError):
        port = 587
    return {
        "host": host,
        "port": port,
        "from_email": from_email,
        "username": username,
        "password": password,
        "use_ssl": use_ssl,
        "use_tls": use_tls,
    }


def is_email_delivery_configured() -> bool:
    """Return True only when an email delivery handler or SMTP transport is configured."""
    if callable(current_app.config.get("EMAIL_DELIVERY_HANDLER")):
        return True
    smtp_cfg = _get_smtp_settings()
    return bool(smtp_cfg["host"] and smtp_cfg["from_email"])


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
            "Configure SMTP_HOST and SMTP_FROM_EMAIL before changing your login email."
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

    try:
        if smtp_cfg["use_ssl"]:
            with smtplib.SMTP_SSL(smtp_cfg["host"], smtp_cfg["port"], timeout=10) as client:
                if smtp_cfg["username"]:
                    client.login(smtp_cfg["username"], smtp_cfg["password"])
                client.send_message(msg)
        else:
            with smtplib.SMTP(smtp_cfg["host"], smtp_cfg["port"], timeout=10) as client:
                if smtp_cfg["use_tls"]:
                    client.starttls()
                if smtp_cfg["username"]:
                    client.login(smtp_cfg["username"], smtp_cfg["password"])
                client.send_message(msg)
    except Exception as exc:
        raise EmailDeliveryFailedError("SMTP server failed to send verification email.") from exc

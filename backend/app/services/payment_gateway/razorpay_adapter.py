import base64
import hashlib
import hmac
import json
import socket
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

from app.services.payment_gateway.base import (
    GatewayConfigurationError,
    GatewayOrderRequest,
    GatewayOrderResult,
    GatewayPaymentResult,
    GatewaySignatureError,
    GatewayStatusLookupResult,
    GatewayTimeoutError,
    GatewayUpstreamError,
    GatewayWebhookEventData,
    PaymentGatewayAdapter,
)

ONLINE_PAYMENT_METHODS = ("upi", "card", "netbanking", "wallet")
RAZORPAY_PROVIDER = "razorpay"
DEFAULT_RAZORPAY_API_BASE_URL = "https://api.razorpay.com/v1"
DEFAULT_RAZORPAY_HTTP_TIMEOUT_SECONDS = 10.0


def _clean_optional_str(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text if text else None


def _coerce_epoch_to_utc(epoch_val) -> datetime | None:
    if epoch_val is None or isinstance(epoch_val, bool):
        return None
    try:
        return datetime.fromtimestamp(int(epoch_val), tz=timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _sanitize_notes(notes) -> dict[str, str]:
    if not isinstance(notes, dict):
        return {}
    allowed_keys = ("attempt_reference", "booking_reference", "branch_id")
    cleaned: dict[str, str] = {}
    for key in allowed_keys:
        val = notes.get(key)
        if val is not None:
            cleaned[key] = str(val).strip()[:120]
    return cleaned


def _sanitize_order_entity(order_data: dict) -> dict:
    return {
        "id": _clean_optional_str(order_data.get("id")),
        "entity": _clean_optional_str(order_data.get("entity")),
        "amount": order_data.get("amount"),
        "amount_paid": order_data.get("amount_paid"),
        "amount_due": order_data.get("amount_due"),
        "currency": _clean_optional_str(order_data.get("currency")),
        "receipt": _clean_optional_str(order_data.get("receipt")),
        "status": _clean_optional_str(order_data.get("status")),
        "attempts": order_data.get("attempts"),
        "notes": _sanitize_notes(order_data.get("notes")),
        "created_at": order_data.get("created_at"),
    }


def _sanitize_payment_entity(payment_data: dict) -> dict:
    return {
        "id": _clean_optional_str(payment_data.get("id")),
        "entity": _clean_optional_str(payment_data.get("entity")),
        "amount": payment_data.get("amount"),
        "currency": _clean_optional_str(payment_data.get("currency")),
        "status": _clean_optional_str(payment_data.get("status")),
        "order_id": _clean_optional_str(payment_data.get("order_id")),
        "method": _clean_optional_str(payment_data.get("method")),
        "captured": bool(payment_data.get("captured")),
        "bank": _clean_optional_str(payment_data.get("bank")),
        "wallet": _clean_optional_str(payment_data.get("wallet")),
        "error_code": _clean_optional_str(payment_data.get("error_code")),
        "error_description": _clean_optional_str(payment_data.get("error_description")),
        "error_reason": _clean_optional_str(payment_data.get("error_reason")),
        "notes": _sanitize_notes(payment_data.get("notes")),
        "created_at": payment_data.get("created_at"),
    }


class RazorpayAdapter(PaymentGatewayAdapter):
    """Concrete Razorpay REST API v1 and signed webhook adapter."""

    provider_name = RAZORPAY_PROVIDER

    def __init__(
        self,
        *,
        key_id: str = "",
        key_secret: str = "",
        webhook_secret: str = "",
        configured_provider: str = RAZORPAY_PROVIDER,
        environment: str = "test",
        live_mode_approved: bool = False,
        unique_receipt: bool = False,
        api_base_url: str = DEFAULT_RAZORPAY_API_BASE_URL,
        http_timeout_seconds: float = DEFAULT_RAZORPAY_HTTP_TIMEOUT_SECONDS,
        urlopen_fn=None,
    ) -> None:
        self.configured_provider = (configured_provider or "").strip().lower()
        self.key_id = (key_id or "").strip()
        self.key_secret = (key_secret or "").strip()
        self.webhook_secret = (webhook_secret or "").strip()
        self.environment = (environment or "test").strip().lower()
        self.live_mode_approved = bool(live_mode_approved)
        self.unique_receipt = bool(unique_receipt)
        self.api_base_url = (api_base_url or DEFAULT_RAZORPAY_API_BASE_URL).strip().rstrip("/")
        self.http_timeout_seconds = (
            float(http_timeout_seconds)
            if http_timeout_seconds and float(http_timeout_seconds) > 0
            else DEFAULT_RAZORPAY_HTTP_TIMEOUT_SECONDS
        )
        self._urlopen = urlopen_fn or urllib.request.urlopen

    def _validate_environment_guard(self) -> None:
        if self.configured_provider != RAZORPAY_PROVIDER:
            raise GatewayConfigurationError(
                "gateway_configuration_error",
                "RAZORPAY_PROVIDER must be 'razorpay'.",
                http_status=503,
            )
        if self.environment not in ("test", "live"):
            raise GatewayConfigurationError(
                "gateway_configuration_error",
                "RAZORPAY_ENVIRONMENT must be 'test' or 'live'.",
                http_status=503,
            )
        if self.environment == "live" and not self.live_mode_approved:
            raise GatewayConfigurationError(
                "live_mode_not_approved",
                "Razorpay live mode is not authorized without explicit commercial approval.",
                http_status=503,
            )
        if self.environment == "test" and self.key_id.startswith("rzp_live_"):
            raise GatewayConfigurationError(
                "gateway_configuration_error",
                "Live Razorpay key credentials are not permitted while RAZORPAY_ENVIRONMENT='test'.",
                http_status=503,
            )
        if self.environment == "live" and self.key_id.startswith("rzp_test_"):
            raise GatewayConfigurationError(
                "gateway_configuration_error",
                "Test Razorpay key credentials are not permitted while RAZORPAY_ENVIRONMENT='live'.",
                http_status=503,
            )

    def _require_api_credentials(self) -> None:
        self._validate_environment_guard()
        if not self.key_id or not self.key_secret:
            raise GatewayConfigurationError(
                "gateway_not_configured",
                "Razorpay API credentials are not configured.",
                http_status=503,
            )

    def _require_key_secret(self) -> None:
        self._validate_environment_guard()
        if not self.key_secret:
            raise GatewayConfigurationError(
                "gateway_not_configured",
                "Razorpay key secret is not configured.",
                http_status=503,
            )

    def _require_webhook_secret(self) -> None:
        self._validate_environment_guard()
        if not self.webhook_secret:
            raise GatewayConfigurationError(
                "webhook_secret_not_configured",
                "Razorpay webhook secret is not configured.",
                http_status=503,
            )

    def get_public_checkout_config(self) -> dict:
        self._validate_environment_guard()
        return {
            "provider": self.provider_name,
            "environment": self.environment,
            "key_id": self.key_id or None,
        }

    def _build_basic_auth_header(self) -> str:
        raw = f"{self.key_id}:{self.key_secret}".encode("utf-8")
        encoded = base64.b64encode(raw).decode("ascii")
        return f"Basic {encoded}"

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, str] | None = None,
        payload: dict | None = None,
    ) -> dict:
        self._require_api_credentials()
        url = f"{self.api_base_url}/{path.lstrip('/')}"
        if query:
            url = f"{url}?{urllib.parse.urlencode(query)}"

        body_bytes = None
        headers = {
            "Authorization": self._build_basic_auth_header(),
            "Accept": "application/json",
            "User-Agent": "HotelHGrand-RazorpayAdapter/1.0",
        }
        if payload is not None:
            body_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(
            url,
            data=body_bytes,
            headers=headers,
            method=method.upper(),
        )
        try:
            with self._urlopen(req, timeout=self.http_timeout_seconds) as resp:
                raw_text = resp.read().decode("utf-8")
                return json.loads(raw_text) if raw_text else {}
        except (TimeoutError, socket.timeout) as exc:
            raise GatewayTimeoutError(
                "gateway_timeout",
                f"Razorpay request timed out ({method.upper()} {path}).",
            ) from exc
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace")
            except Exception:
                err_body = ""
            err_code = "gateway_http_error"
            err_msg = f"Razorpay API returned HTTP {exc.code}."
            err_reason = None
            existing_order_id = None
            is_duplicate_receipt = False
            is_concurrent_conflict = False
            if err_body:
                try:
                    parsed_err = json.loads(err_body)
                    rp_err = parsed_err.get("error") if isinstance(parsed_err, dict) else None
                    if isinstance(rp_err, dict):
                        if rp_err.get("code"):
                            err_code = str(rp_err["code"])[:64]
                        if rp_err.get("description"):
                            err_msg = str(rp_err["description"])[:240]
                        if rp_err.get("reason"):
                            err_reason = str(rp_err["reason"])[:64]
                        metadata = rp_err.get("metadata")
                        if isinstance(metadata, dict):
                            existing_order_id = _clean_optional_str(metadata.get("order_id"))

                        desc_lower = err_msg.lower()
                        reason_lower = (err_reason or "").lower()
                        if (
                            "same receipt" in desc_lower
                            or "receipt should be unique" in desc_lower
                            or "duplicate request" in desc_lower
                            or reason_lower == "duplicate_request"
                            or (existing_order_id is not None and "receipt" in desc_lower)
                        ):
                            is_duplicate_receipt = True
                        if (
                            "another order operation is in progress" in desc_lower
                            or "another request in progress" in desc_lower
                        ):
                            is_concurrent_conflict = True
                except ValueError:
                    pass
            is_transient = exc.code >= 500 or exc.code == 429 or is_concurrent_conflict
            http_status = 409 if is_concurrent_conflict else (502 if is_transient else 400)
            raise GatewayUpstreamError(
                err_code,
                err_msg,
                is_transient=is_transient,
                http_status=http_status,
                reason=err_reason,
                existing_order_id=existing_order_id,
                is_duplicate_receipt=is_duplicate_receipt,
                is_concurrent_conflict=is_concurrent_conflict,
            ) from exc
        except urllib.error.URLError as exc:
            reason = getattr(exc, "reason", None)
            if isinstance(reason, (TimeoutError, socket.timeout)):
                raise GatewayTimeoutError(
                    "gateway_timeout",
                    f"Razorpay request timed out ({method.upper()} {path}).",
                ) from exc
            raise GatewayUpstreamError(
                "gateway_network_error",
                "Could not reach Razorpay payment gateway.",
                is_transient=True,
                http_status=503,
            ) from exc
        except ValueError as exc:
            raise GatewayUpstreamError(
                "gateway_invalid_response",
                "Invalid JSON response returned from Razorpay.",
                is_transient=True,
                http_status=502,
            ) from exc

    def _parse_order_result(self, data: dict) -> GatewayOrderResult:
        order_id = _clean_optional_str(data.get("id"))
        amount = data.get("amount")
        currency = (_clean_optional_str(data.get("currency")) or "INR").upper()
        if not order_id or not isinstance(amount, int) or isinstance(amount, bool) or amount <= 0:
            raise GatewayUpstreamError(
                "gateway_invalid_response",
                "Razorpay order payload missing valid id or integer amount.",
                is_transient=False,
                http_status=502,
            )
        return GatewayOrderResult(
            provider=self.provider_name,
            gateway_order_id=order_id,
            amount_paise=amount,
            currency=currency,
            receipt=_clean_optional_str(data.get("receipt")),
            status=(_clean_optional_str(data.get("status")) or "created").lower(),
            attempts=int(data.get("attempts") or 0),
            key_id_public=self.key_id or None,
            raw_sanitized=_sanitize_order_entity(data),
        )

    def _parse_payment_result(self, data: dict) -> GatewayPaymentResult:
        payment_id = _clean_optional_str(data.get("id"))
        amount = data.get("amount")
        currency = (_clean_optional_str(data.get("currency")) or "INR").upper()
        if not payment_id or not isinstance(amount, int) or isinstance(amount, bool) or amount <= 0:
            raise GatewayUpstreamError(
                "gateway_invalid_response",
                "Razorpay payment payload missing valid id or integer amount.",
                is_transient=False,
                http_status=502,
            )
        notes = data.get("notes") if isinstance(data.get("notes"), dict) else {}
        attempt_reference = _clean_optional_str(notes.get("attempt_reference"))
        raw_method = _clean_optional_str(data.get("method"))
        return GatewayPaymentResult(
            provider=self.provider_name,
            gateway_payment_id=payment_id,
            gateway_order_id=_clean_optional_str(data.get("order_id")),
            amount_paise=amount,
            currency=currency,
            status=(_clean_optional_str(data.get("status")) or "").lower(),
            captured=bool(data.get("captured")),
            method=raw_method.lower() if raw_method else None,
            attempt_reference=attempt_reference,
            error_code=_clean_optional_str(data.get("error_code")),
            error_description=_clean_optional_str(data.get("error_description")),
            captured_at=_coerce_epoch_to_utc(data.get("created_at")),
            raw_sanitized=_sanitize_payment_entity(data),
        )

    def create_order(self, req: GatewayOrderRequest) -> GatewayOrderResult:
        if req.amount_paise <= 0:
            raise ValueError("amount_paise must be positive.")
        if req.currency.upper() != "INR":
            raise ValueError("Only INR currency is supported.")

        clean_receipt = _clean_optional_str(req.attempt_reference)
        if not clean_receipt or len(clean_receipt) > 40 or not clean_receipt.isascii():
            raise ValueError("Order receipt (attempt_reference) must be 1..40 ASCII characters.")

        notes_payload = dict(req.notes or {})
        notes_payload["attempt_reference"] = clean_receipt
        notes_payload["booking_reference"] = req.booking_reference

        body: dict = {
            "amount": int(req.amount_paise),
            "currency": "INR",
            "receipt": clean_receipt,
            "notes": notes_payload,
        }
        if self.unique_receipt or req.unique_receipt:
            body["unique_receipt"] = True

        data = self._request_json("POST", "/orders", payload=body)
        return self._parse_order_result(data)

    def verify_checkout_signature(
        self,
        *,
        gateway_order_id: str,
        gateway_payment_id: str,
        gateway_signature: str,
    ) -> None:
        self._require_key_secret()
        order_id = (gateway_order_id or "").strip()
        payment_id = (gateway_payment_id or "").strip()
        signature = (gateway_signature or "").strip()
        if not order_id or not payment_id or not signature:
            raise GatewaySignatureError(
                "invalid_gateway_signature",
                "Missing required Razorpay signature parameters.",
            )
        message = f"{order_id}|{payment_id}".encode("utf-8")
        expected = hmac.new(
            self.key_secret.encode("utf-8"),
            message,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, signature):
            raise GatewaySignatureError(
                "invalid_gateway_signature",
                "Razorpay checkout payment signature verification failed.",
            )

    def _fetch_order_payments(self, gateway_order_id: str) -> tuple[GatewayPaymentResult, ...]:
        collection = self._request_json("GET", f"/orders/{urllib.parse.quote(gateway_order_id)}/payments")
        items = collection.get("items") if isinstance(collection, dict) else None
        if not isinstance(items, list):
            return ()
        return tuple(self._parse_payment_result(item) for item in items if isinstance(item, dict))

    def fetch_order_status(
        self,
        *,
        gateway_order_id: str | None = None,
        attempt_reference: str | None = None,
    ) -> GatewayStatusLookupResult:
        clean_order_id = _clean_optional_str(gateway_order_id)
        clean_attempt_ref = _clean_optional_str(attempt_reference)

        if clean_order_id is not None:
            order_data = self._request_json("GET", f"/orders/{urllib.parse.quote(clean_order_id)}")
            parsed_order = self._parse_order_result(order_data)
            payments = self._fetch_order_payments(parsed_order.gateway_order_id)
            return GatewayStatusLookupResult(
                provider=self.provider_name,
                gateway_order_id=parsed_order.gateway_order_id,
                order_found=True,
                ambiguous_orders_count=1,
                order=parsed_order,
                payments=payments,
            )

        if clean_attempt_ref is None:
            raise ValueError("Either gateway_order_id or attempt_reference is required.")

        # Documented Fetch All Orders query params (GET /v1/orders):
        # receipt, count (default 10, max 100), skip, from, to, authorized, expand[]
        exact_matches: list[dict] = []
        skip = 0
        page_size = 100
        max_pages = 3
        saturated_without_match = False

        for _ in range(max_pages):
            query_params = {"receipt": clean_attempt_ref, "count": str(page_size)}
            if skip > 0:
                query_params["skip"] = str(skip)

            collection = self._request_json(
                "GET",
                "/orders",
                query=query_params,
            )
            items = collection.get("items") if isinstance(collection, dict) else []
            if not isinstance(items, list):
                items = []

            page_matches = [
                item
                for item in items
                if isinstance(item, dict) and _clean_optional_str(item.get("receipt")) == clean_attempt_ref
            ]
            exact_matches.extend(page_matches)

            if len(exact_matches) > 1:
                return GatewayStatusLookupResult(
                    provider=self.provider_name,
                    gateway_order_id=None,
                    order_found=True,
                    ambiguous_orders_count=len(exact_matches),
                    order=None,
                    payments=(),
                )

            if len(items) < page_size:
                saturated_without_match = False
                break

            # A full 100-item page where none matched receipt indicates either >100 orders or
            # ignored filter; continue bounded pagination or fail safely to manual review.
            if not exact_matches:
                saturated_without_match = True
                skip += page_size
            else:
                # 1 exact match found alongside 100 items -> check one extra page? If >=100 items existed
                # under a single receipt query, treat as potentially incomplete/ambiguous.
                saturated_without_match = False
                break

        if saturated_without_match and not exact_matches:
            return GatewayStatusLookupResult(
                provider=self.provider_name,
                gateway_order_id=None,
                order_found=True,
                ambiguous_orders_count=2,
                order=None,
                payments=(),
            )

        if not exact_matches:
            return GatewayStatusLookupResult(
                provider=self.provider_name,
                gateway_order_id=None,
                order_found=False,
                ambiguous_orders_count=0,
                order=None,
                payments=(),
            )

        parsed_order = self._parse_order_result(exact_matches[0])
        payments = self._fetch_order_payments(parsed_order.gateway_order_id)
        return GatewayStatusLookupResult(
            provider=self.provider_name,
            gateway_order_id=parsed_order.gateway_order_id,
            order_found=True,
            ambiguous_orders_count=1,
            order=parsed_order,
            payments=payments,
        )

    def fetch_payment_status(self, gateway_payment_id: str) -> GatewayPaymentResult:
        clean_id = _clean_optional_str(gateway_payment_id)
        if not clean_id:
            raise ValueError("gateway_payment_id is required.")
        data = self._request_json("GET", f"/payments/{urllib.parse.quote(clean_id)}")
        return self._parse_payment_result(data)

    def verify_and_parse_webhook(
        self,
        *,
        raw_body: bytes,
        signature: str | None,
        event_id: str | None,
    ) -> GatewayWebhookEventData:
        self._require_webhook_secret()
        sig = (signature or "").strip()
        if not sig or not isinstance(raw_body, (bytes, bytearray)) or len(raw_body) == 0:
            raise GatewaySignatureError(
                "invalid_webhook_signature",
                "Missing Razorpay webhook signature or body.",
            )

        expected = hmac.new(
            self.webhook_secret.encode("utf-8"),
            bytes(raw_body),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, sig):
            raise GatewaySignatureError(
                "invalid_webhook_signature",
                "Razorpay webhook signature verification failed.",
            )

        clean_event_id = _clean_optional_str(event_id)
        if not clean_event_id:
            raise GatewaySignatureError(
                "missing_webhook_event_id",
                "X-Razorpay-Event-Id header is required for webhook deduplication.",
            )

        try:
            parsed = json.loads(bytes(raw_body).decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise GatewayUpstreamError(
                "invalid_webhook_payload",
                "Webhook body must be valid UTF-8 JSON.",
                http_status=400,
            ) from exc

        if not isinstance(parsed, dict) or not _clean_optional_str(parsed.get("event")):
            raise GatewayUpstreamError(
                "invalid_webhook_payload",
                "Webhook payload missing event field.",
                http_status=400,
            )

        event_type = _clean_optional_str(parsed.get("event")).lower()
        payload_section = parsed.get("payload") if isinstance(parsed.get("payload"), dict) else {}

        payment_entity = None
        if isinstance(payload_section.get("payment"), dict) and isinstance(
            payload_section["payment"].get("entity"), dict
        ):
            payment_entity = payload_section["payment"]["entity"]

        order_entity = None
        if isinstance(payload_section.get("order"), dict) and isinstance(
            payload_section["order"].get("entity"), dict
        ):
            order_entity = payload_section["order"]["entity"]

        parsed_payment = self._parse_payment_result(payment_entity) if payment_entity else None
        parsed_order = self._parse_order_result(order_entity) if order_entity else None

        gateway_order_id = (
            (parsed_payment.gateway_order_id if parsed_payment else None)
            or (parsed_order.gateway_order_id if parsed_order else None)
        )
        gateway_payment_id = parsed_payment.gateway_payment_id if parsed_payment else None

        attempt_reference = None
        if parsed_payment and parsed_payment.attempt_reference:
            attempt_reference = parsed_payment.attempt_reference
        elif parsed_order:
            attempt_reference = (
                parsed_order.raw_sanitized.get("notes", {}).get("attempt_reference")
                if parsed_order.raw_sanitized
                else None
            ) or parsed_order.receipt

        amount_paise = (
            parsed_payment.amount_paise
            if parsed_payment is not None
            else (parsed_order.amount_paise if parsed_order is not None else None)
        )
        currency = (
            parsed_payment.currency
            if parsed_payment is not None
            else (parsed_order.currency if parsed_order is not None else None)
        )

        sanitized_payload = {
            "event": event_type,
            "account_id": _clean_optional_str(parsed.get("account_id")),
            "created_at": parsed.get("created_at"),
            "payment": parsed_payment.raw_sanitized if parsed_payment else None,
            "order": parsed_order.raw_sanitized if parsed_order else None,
        }

        return GatewayWebhookEventData(
            provider=self.provider_name,
            provider_event_id=clean_event_id,
            event_type=event_type,
            gateway_order_id=gateway_order_id,
            gateway_payment_id=gateway_payment_id,
            attempt_reference=attempt_reference,
            amount_paise=amount_paise,
            currency=currency,
            payment=parsed_payment,
            order=parsed_order,
            sanitized_payload=sanitized_payload,
        )


def is_online_payments_enabled(config: dict) -> bool:
    """Return True only when the dedicated online-payments activation flag is explicitly enabled."""
    raw = config.get("ONLINE_PAYMENTS_ENABLED", False)
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return bool(raw)


def is_razorpay_gateway_configured(config: dict) -> bool:
    """Return True when online payments are explicitly enabled and Razorpay credentials (or a test override adapter) are valid."""
    if not is_online_payments_enabled(config):
        return False
    if config.get("PAYMENT_GATEWAY_ADAPTER_OVERRIDE") is not None:
        return True
    adapter = build_razorpay_adapter_from_config(config)
    try:
        adapter._require_api_credentials()
    except GatewayConfigurationError:
        return False
    return True


def build_razorpay_adapter_from_config(config: dict) -> RazorpayAdapter:
    """Build a RazorpayAdapter from Flask app configuration (testable/monkeypatchable)."""
    override = config.get("PAYMENT_GATEWAY_ADAPTER_OVERRIDE")
    if override is not None:
        return override

    return RazorpayAdapter(
        key_id=config.get("RAZORPAY_KEY_ID", ""),
        key_secret=config.get("RAZORPAY_KEY_SECRET", ""),
        webhook_secret=config.get("RAZORPAY_WEBHOOK_SECRET", ""),
        configured_provider=config.get("RAZORPAY_PROVIDER", RAZORPAY_PROVIDER),
        environment=config.get("RAZORPAY_ENVIRONMENT", "test"),
        live_mode_approved=bool(config.get("RAZORPAY_LIVE_MODE_APPROVED", False)),
        unique_receipt=bool(config.get("RAZORPAY_USE_UNIQUE_RECEIPT", False)),
        api_base_url=config.get("RAZORPAY_API_BASE_URL", DEFAULT_RAZORPAY_API_BASE_URL),
        http_timeout_seconds=config.get(
            "RAZORPAY_HTTP_TIMEOUT_SECONDS", DEFAULT_RAZORPAY_HTTP_TIMEOUT_SECONDS
        ),
    )

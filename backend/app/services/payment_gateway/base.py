from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime


class GatewayError(Exception):
    """Base error raised by payment gateway adapters."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        is_transient: bool = False,
        is_timeout: bool = False,
        http_status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.is_transient = is_transient
        self.is_timeout = is_timeout
        self.http_status = http_status


class GatewayConfigurationError(GatewayError):
    """Raised when required gateway configuration is missing or violates environment guards."""


class GatewayTimeoutError(GatewayError):
    """Raised when an outbound gateway HTTP request times out cleanly."""

    def __init__(self, code: str = "gateway_timeout", message: str = "Gateway request timed out.") -> None:
        super().__init__(code, message, is_transient=True, is_timeout=True, http_status=504)


class GatewayUpstreamError(GatewayError):
    """Raised when an outbound gateway request fails at HTTP or network level."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        is_transient: bool = False,
        is_timeout: bool = False,
        http_status: int | None = None,
        reason: str | None = None,
        existing_order_id: str | None = None,
        is_duplicate_receipt: bool = False,
        is_concurrent_conflict: bool = False,
    ) -> None:
        super().__init__(
            code,
            message,
            is_transient=is_transient,
            is_timeout=is_timeout,
            http_status=http_status,
        )
        self.reason = reason
        self.existing_order_id = existing_order_id
        self.is_duplicate_receipt = is_duplicate_receipt
        self.is_concurrent_conflict = is_concurrent_conflict


class GatewaySignatureError(GatewayError):
    """Raised when a Checkout or Webhook HMAC signature check fails."""

    def __init__(
        self,
        code: str = "invalid_gateway_signature",
        message: str = "Gateway signature verification failed.",
    ) -> None:
        super().__init__(code, message, is_transient=False, is_timeout=False, http_status=400)


@dataclass(frozen=True)
class GatewayOrderRequest:
    booking_reference: str
    attempt_reference: str
    amount_paise: int
    currency: str
    idempotency_key: str
    notes: dict[str, str] = field(default_factory=dict)
    unique_receipt: bool = False


@dataclass(frozen=True)
class GatewayOrderResult:
    provider: str
    gateway_order_id: str
    amount_paise: int
    currency: str
    receipt: str | None
    status: str
    attempts: int = 0
    key_id_public: str | None = None
    raw_sanitized: dict | None = None


@dataclass(frozen=True)
class GatewayPaymentResult:
    provider: str
    gateway_payment_id: str
    gateway_order_id: str | None
    amount_paise: int
    currency: str
    status: str
    captured: bool
    method: str | None = None
    attempt_reference: str | None = None
    error_code: str | None = None
    error_description: str | None = None
    captured_at: datetime | None = None
    raw_sanitized: dict | None = None


@dataclass(frozen=True)
class GatewayStatusLookupResult:
    provider: str
    gateway_order_id: str | None
    order_found: bool
    ambiguous_orders_count: int = 0
    order: GatewayOrderResult | None = None
    payments: tuple[GatewayPaymentResult, ...] = ()


@dataclass(frozen=True)
class GatewayWebhookEventData:
    provider: str
    provider_event_id: str
    event_type: str
    gateway_order_id: str | None
    gateway_payment_id: str | None
    attempt_reference: str | None
    amount_paise: int | None
    currency: str | None
    payment: GatewayPaymentResult | None
    order: GatewayOrderResult | None
    sanitized_payload: dict


class PaymentGatewayAdapter(ABC):
    """Provider-independent contract for online payment gateways."""

    provider_name: str

    @abstractmethod
    def get_public_checkout_config(self) -> dict:
        """Return non-secret public checkout configuration safe for guest clients."""

    @abstractmethod
    def create_order(self, req: GatewayOrderRequest) -> GatewayOrderResult:
        """Create a payment order with the gateway for an exact INR paise total."""

    @abstractmethod
    def verify_checkout_signature(
        self,
        *,
        gateway_order_id: str,
        gateway_payment_id: str,
        gateway_signature: str,
    ) -> None:
        """Verify client-returned Checkout signature using server-only secrets."""

    @abstractmethod
    def fetch_order_status(
        self,
        *,
        gateway_order_id: str | None = None,
        attempt_reference: str | None = None,
    ) -> GatewayStatusLookupResult:
        """Read-only order and payment lookup by gateway_order_id or attempt_reference (receipt)."""

    @abstractmethod
    def fetch_payment_status(self, gateway_payment_id: str) -> GatewayPaymentResult:
        """Read-only authoritative payment status lookup by gateway_payment_id."""

    @abstractmethod
    def verify_and_parse_webhook(
        self,
        *,
        raw_body: bytes,
        signature: str | None,
        event_id: str | None,
    ) -> GatewayWebhookEventData:
        """Verify HMAC signature on raw HTTP bytes and parse sanitized webhook fields."""

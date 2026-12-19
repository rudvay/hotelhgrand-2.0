# HotelHGrand — Payment Gateway Technical Architecture Assessment (Stage 5B.2C.4B.1)

**Document Status:** Technical Architecture Assessment (Read-Only Assessment Complete)
**Date:** 2026-12-11
**Stage:** 5B.2C.4B.1 — Payment Gateway Architecture Assessment
**Authoritative Policy Reference:** `documentation/HotelHGrand_Payment_Business_Rules_Stage_5B_2C_4A.md`
**Preceding Stages:** Stage 5B.2C.4 (Payment Architecture Audit), Stage 5B.2C.4A (Payment Business Rules Documentation)

---

## Governance Tag Legend

Every statement in this assessment uses one of four explicit governance labels to separate verified repository facts, approved policy, proposed engineering designs, and unresolved business decisions:

| Tag | Meaning |
| :--- | :--- |
| **EXISTING SYSTEM BEHAVIOR** | Implemented behavior directly verified in the current HotelHGrand backend and frontend source files. |
| **APPROVED BUSINESS RULE** | Ratified policy defined in `HotelHGrand_Payment_Business_Rules_Stage_5B_2C_4A.md`. |
| **PROPOSED TECHNICAL DESIGN** | Provider-independent architecture, schema, API, and UI design proposed for upcoming implementation stages (not yet implemented). |
| **NOT DECIDED** | Unresolved business policy decision from Stage 5B.2C.4A; engineering must **not** select a default or hardcode policy. |

---

## 1. Executive Summary

HotelHGrand currently supports the complete pre-payment public guest booking flow (`Room Details -> Availability -> Guest Details -> Booking Review -> Confirmed – Unpaid Booking`) and a staff-authenticated payment ledger (`POST /api/payments`, `PATCH /api/payments/<id>/status`, `POST /api/payments/<id>/refund`) for reception/walk-in collections (**EXISTING SYSTEM BEHAVIOR**). Unauthenticated website guest checkout stops at a temporary `Confirmed – Unpaid` handoff banner in `frontend/src/pages/GuestBookingPage.tsx`, and the backend does not yet contain gateway adapters, guest payment endpoints, webhook receivers, or frontend notification views (**EXISTING SYSTEM BEHAVIOR**).

Under Stage 5B.2C.4A, online website customers must pay **100% of the booking total online** (no Pay at Property, no online partial payments), failed attempts must allow retries while keeping the booking `Confirmed – Unpaid` until verified gateway confirmation or the **30-minute post-check-in unpaid auto-cancellation** cutoff, verified late payments arriving after cancellation must preserve the cancelled booking state and alert staff for manual refund, and refunds remain manual staff actions (**APPROVED BUSINESS RULE**).

This document defines a **provider-independent payment gateway architecture** built on top of HotelHGrand's existing `Decimal` INR ledger, `Room -> Booking -> Payment` database locking hierarchy, and booking-scoped `X-Guest-Token` security boundary (**PROPOSED TECHNICAL DESIGN**). Implementation of live provider integration and late-payment accounting remains blocked on business resolution of gateway selection (**NOT DECIDED #1**) and late-payment reconciliation procedure (**NOT DECIDED #5**), while architectural prerequisites (payment attempt/webhook foundation, idempotency, dashboard notification schema expansion, and frontend notification UI) can be prepared independently (**PROPOSED TECHNICAL DESIGN**).

---

## 2. Verified Current Architecture (**EXISTING SYSTEM BEHAVIOR**)

Direct source inspection across backend and frontend establishes the following verified baseline:

### 2.1 Backend Ledger, Pricing & Balance Mechanics
- **Payment Model (`backend/app/models/payment.py`):**
  - Enforces `amount > 0` (`ck_payments_amount_positive`), `0 <= refunded_amount <= amount` (`ck_payments_refunded_amount_range`), 3-letter currency defaulting to `'INR'`, `payment_method IN ('card', 'upi', 'cash', 'bank_transfer', 'wallet')`, `status IN ('pending', 'completed', 'failed', 'refunded', 'partially_refunded')`, and nullable globally unique `transaction_reference` (`uq_payments_transaction_reference`).
  - Validates same-branch and same-user consistency against `Booking`.
  - Contains no columns for gateway provider name, gateway order ID, idempotency key, investigation flag, or webhook event correlation.
- **Authoritative Balance & Precision (`backend/app/services/availability.py`):**
  - Uses `Decimal` with 2-decimal quantization (`CENT = Decimal("0.01")`, `ZERO_MONEY = Decimal("0.00")`, `SUPPORTED_CURRENCY = "INR"`, `MAX_CURRENCY_AMOUNT = Decimal("99999999.99")`).
  - `compute_booking_balance(booking, payments)` sums `(amount - refunded_amount)` exclusively across `SUCCESSFUL_PAYMENT_STATUSES = ("completed", "partially_refunded", "refunded")`; `pending` and `failed` payments never reduce `outstanding_balance`.
  - `compute_duration_and_pricing` and `execute_locked_booking_creation` reject `NULL`, zero, or negative room/category rates (`400 pricing_not_configured`).
- **Staff & JWT Customer Payment Routes (`backend/app/routes/payments.py`):**
  - Protected by `@authenticated_required` or `@roles_required("owner", "branch_manager")` JWT checks; unauthenticated guest tokens (`X-Guest-Token`) cannot access `/api/payments`.
  - `ALLOWED_PAYMENT_TRANSITIONS` permits `pending -> completed | failed`, `completed -> partially_refunded | refunded`, and `partially_refunded -> partially_refunded | refunded` (`failed` and `refunded` are terminal).
  - `DISALLOWED_BOOKING_PAYMENT_STATUSES = ("cancelled", "no_show")` blocks `POST /api/payments` and `PATCH /api/payments/<id>/status` (`-> completed`) with HTTP `409 invalid_booking_status`.
  - Acquires locks in `Booking -> Payment` order via `_lock_booking_for_update` and `lock_booking_payments_for_update`.
  - `GET /api/payments/summary` aggregates `gross_collected_amount`, `total_refunded_amount`, and `net_collected_amount` across `SUCCESSFUL_PAYMENT_STATUSES` only.
- **Dependencies (`backend/requirements.txt`):**
  - Uses `Flask==3.1.3`, `Flask-SQLAlchemy==3.1.1`, `Flask-JWT-Extended==4.7.4`, `itsdangerous==2.2.0`, `PyMySQL==1.2.4`. No payment gateway SDK or HTTP client (`requests`/`httpx`) is currently installed.

### 2.2 Booking Lifecycle, Guest Tokens & Unpaid Auto-Cancellation
- **Public Booking Routes (`backend/app/routes/public.py`):**
  - `POST /api/public/bookings` executes `execute_locked_booking_creation` (`status="confirmed"`, `booking_source="online"`, `create_notification=True`) under `Room -> Booking` row locking, enforces `InMemorySlidingWindowLimiter` IP and email/phone sliding-window rate limits (`429` + `Retry-After`), never creates a `Payment` row, and returns `{ booking, guest_token, guest_token_expires_at }`.
  - `GET /api/public/bookings/<booking_reference>` and `PATCH /api/public/bookings/<booking_reference>/cancel` require `X-Guest-Token` header auth (`_extract_guest_token_from_header` explicitly rejects `?guest_token=` and `?token=` query params with HTTP `400`).
  - `_serialize_guest_booking` returns `payment_status` (`unpaid | partially_paid | paid`), `total_amount`, `paid_amount`, `refunded_amount`, and `outstanding_balance`, stripping user IDs and internal fields.
- **Guest Token Signing (`backend/app/auth/guest_tokens.py`):**
  - Uses `itsdangerous.URLSafeTimedSerializer` with salt `"hotelhgrand-guest-booking-token-v1"`, claims `{ purpose: "guest_booking_access", booking_id, booking_reference, exp }`, default post-checkout retention 7 days and 90-day lifetime cap.
- **Background Expiry (`backend/app/services/booking_service.py`, `backend/app/cli.py`):**
  - `cancel_expired_unpaid_bookings` (`flask cancel-expired-unpaid-bookings`) queries `Booking.status == "confirmed"` with `check_in_at <= ref_utc - 30m` (`DEFAULT_UNPAID_BOOKING_GRACE_MINUTES = 30`), locks strictly `Room -> Booking -> Payment`, skips if `paid_amount > 0` or any `completed` / `partially_refunded` payment (`amount > 0`) exists, and otherwise sets `status = "cancelled"` without touching room operational status.
- **No-Show Transition (`backend/app/routes/bookings.py`):**
  - `PATCH /api/bookings/<id>/no-show` (`owner`/`branch_manager`) transitions `confirmed -> no_show` under `Room -> Booking` lock without inspecting `payments` or creating review flags/notifications.

### 2.3 Notifications & Frontend Integration
- **Notification Model & Routes (`backend/app/models/dashboard_notification.py`, `backend/app/routes/notifications.py`):**
  - `DashboardNotification` enforces `UniqueConstraint("booking_id")` (at most 1 notification per booking) and `CheckConstraint("notification_type IN ('guest_booking_confirmed')")`.
  - `notifications_bp` exposes `GET /api/notifications`, `GET /api/notifications/unread-count`, and `PATCH /api/notifications/<id>/read` restricted to `owner` and branch-scoped `branch_manager`.
- **Frontend Guest Journey & Operations (`frontend/src/App.tsx`, `GuestBookingPage.tsx`, `publicApi.ts`, `guestTokenStorage.ts`, `OperationsPage.tsx`):**
  - Routes: `/rooms/:roomId`, `/rooms/:roomId/book` (`GuestBookingPage`), and private `/manage/operations`, `/manage/rooms`. No `/bookings/:bookingReference/payment` or `/bookings/:bookingReference/confirmation` route exists yet.
  - `frontend/src/services/api.ts` supports `auth: false` and custom `headers`, ensuring guest requests never attach staff `Bearer` JWTs from `localStorage`.
  - `guestTokenStorage.ts` writes `{ token, expiresAt }` per uppercase `booking_reference` to `sessionStorage` with a module-scoped `Map` fallback (ephemeral; lost on full browser reload or external redirect return if `sessionStorage` is blocked).
  - Staff `OperationsPage.tsx` and `BookingPaymentsPanel.tsx` manage offline/reception collections and refunds using `parseInrInputToPaise` / `paiseToInrAmount` (`operations.ts`), and **no frontend component currently consumes `/api/notifications`**.

---

## 3. Proposed Provider-Independent Payment Architecture (**PROPOSED TECHNICAL DESIGN**)

Because provider selection is **NOT DECIDED** (Section 11, Item 1), the backend must isolate all provider-specific cryptography, payload shapes, and HTTP APIs behind an internal gateway adapter layer while keeping HotelHGrand's database, balance math, and API contracts provider-agnostic.

### 3.1 Logical Component Topology

```mermaid
flowchart TD
    GuestUI["Frontend Guest Checkout UI (/bookings/:ref/payment)"] -->|"X-Guest-Token (auth: false)"| PublicPayAPI["Public Guest Payment Routes (/api/public/bookings/:ref/payments/*)"]
    GatewayExt["External Payment Gateway (NOT DECIDED)"] -->|"Signed Webhook POST + Raw Body"| WebhookAPI["Webhook Receiver (/api/webhooks/payments/:provider)"]
    PublicPayAPI --> LockCoord["Payment Service (Two-Phase: Tx A -> Lock-Free GW -> Tx B)"]
    WebhookAPI --> Dedup["payment_webhook_events (Dedup + unmatched_retry_pending Queue)"]
    Dedup --> LockCoord
    LockCoord --> AttemptsTbl["payment_attempts Table (attempt_reference, Orders, Retries)"]
    LockCoord --> Adapter["GatewayAdapter Interface (Abstract Provider Contract)"]
    Adapter --> ProviderImpl["Concrete Provider Adapter (Future Stage after Decision #1)"]
    ProviderImpl -->|"HTTPS / Server-to-Server Capture Verification (Zero DB Locks Held)"| GatewayExt
    LockCoord -->|"Creates/Promotes completed Payment Only when Booking Confirmed"| PaymentLedger["Existing Payment Ledger (backend/app/models/payment.py)"]
    PaymentLedger --> BalanceSvc["availability.compute_booking_balance (Decimal INR)"]
    LockCoord -->|"Verified Capture on Cancelled Booking"| Reconcile["Late-Payment Reconciliation Handler (Pending Decision #5)"]
    LockCoord --> NotifSvc["Expanded DashboardNotification Service"]
    NotifSvc --> OpsUI["Operations Dashboard Notification UI"]
```

### 3.2 Core Design Rules
1. **Abstract `PaymentGatewayAdapter` Contract (**PROPOSED TECHNICAL DESIGN**):**
   - `create_order(booking_reference, attempt_reference, amount_paise, currency, idempotency_key, receipt_meta) -> GatewayOrderResult` — creates a gateway order carrying HotelHGrand's pre-committed `attempt_reference` as merchant reference/receipt/metadata wherever supported. During timeout recovery, replaying this exact call with the identical `attempt_reference`, `idempotency_key`, `amount_paise`, `currency`, and original order parameters serves as **Idempotent Order-Creation Replay** *only* when the chosen provider guarantees that replay returns the existing order without creating another independent order.
   - `verify_client_completion(payload) -> GatewaySignatureCheckResult` — cryptographic signature verification step only (never sufficient alone to mark a payment completed).
   - `fetch_order_or_payment_status(attempt_reference=None, gateway_order_id=None, gateway_payment_id=None) -> GatewayReconciliationResult` — **read-only server-to-server lookup** (**Merchant-Reference Lookup** or ID lookup) of an existing gateway order or payment (`not_created`, `pending`, `captured`, `failed`). Must **never** create a new order and does **not** perform order-creation replay or accept `idempotency_key`.
   - `verify_and_parse_webhook(raw_body_bytes, headers) -> GatewayWebhookEvent` — authentic server-to-server signed event parsing, extracting `gateway_order_id`, `gateway_payment_id`, captured INR amount, and `attempt_reference` metadata when supported.
2. **Strict 100% Full-Amount Enforcement (**APPROVED BUSINESS RULE** + **PROPOSED TECHNICAL DESIGN**):**
   - Server always computes `booking_total, paid_amount, refunded_amount, outstanding_balance = compute_booking_balance(booking, payments)` from locked database rows—never trusting client-submitted amounts.
   - Guest online payment order creation enforces: `booking.booking_source == "online"`, `booking.status == "confirmed"`, `booking_total > Decimal("0.00")`, `paid_amount == Decimal("0.00")` (no prior partial/completed online payment), and `outstanding_balance == booking_total`.
   - Any partial payment request or zero/negative booking total is rejected server-side (`400` / `409`).
3. **INR & Decimal / Paise Precision Mapping (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED TECHNICAL DESIGN**):**
   - All persistent HotelHGrand ledger columns remain `Numeric(10, 2)` INR (`Decimal` quantized to `0.01`).
   - Conversion to gateway minor units occurs solely at the adapter boundary: `amount_paise = int((amount_inr * 100).to_integral_value(rounding=ROUND_HALF_UP))` after validating `amount_inr == amount_inr.quantize(CENT)` and `currency == "INR"`.
   - Authoritative capture verification checks exact minor-unit equality (`captured_paise == expected_paise` and `captured_currency == "INR"`) before creating/promoting a `Payment` record.
4. **Authoritative Capture Verification Only (**APPROVED BUSINESS RULE** + **PROPOSED TECHNICAL DESIGN**):**
   - **A client redirect, callback payload, UI completion status, or client-side signature alone must never establish successful capture or mark a booking paid.**
   - Client checkout callbacks trigger `POST /verify`, which validates any provider callback signature and corroborates actual capture (`status == captured`, exact `INR` `amount_paise`) through the provider's server-to-server status verification API (`fetch_order_or_payment_status`)—executed outside database locks via the two-phase pattern (Section 7.1)—or an already-verified signed webhook capture event before creating/updating a `completed` `Payment` row.
5. **Locking, Two-Phase Gateway I/O & Timeout Reconciliation (**APPROVED BUSINESS RULE** + **PROPOSED TECHNICAL DESIGN**):**
   - **Critical Technical Invariant:** **No external gateway HTTP/SDK request may execute inside a database transaction that holds `Room`, `Booking`, `Payment`, `payment_attempts`, or other database row locks.**
   - All gateway network operations (`create_order`, `fetch_order_or_payment_status`) execute strictly between short database transactions (**Transaction A -> External Gateway Call -> Transaction B**, defined in Section 7.1) so gateway latency or timeouts never hold database locks or stall connection pools.
   - Database mutations preserve the established hierarchy (`Room -> Booking -> Payment -> payment_attempts` when `Room` is involved; `Booking -> Payment -> payment_attempts` when `Room` is untouched).
   - Inside `Transaction A`, HotelHGrand persists a unique stable **`attempt_reference`** and deterministic `idempotency_key` before issuing `create_order`. If `create_order` times out before `gateway_order_id` is saved—or any active `'initiating'`, `'pending'`, or `'reconciling'` attempt exists—HotelHGrand recovers strictly outside DB locks using the provider's supported mechanism: **(a) Merchant-Reference Lookup** via `fetch_order_or_payment_status(attempt_reference=...)` (read-only lookup; creates no new order), **OR (b) Idempotent Order-Creation Replay** via replaying the exact original `create_order(booking_reference, attempt_reference, amount_paise, currency, idempotency_key, receipt_meta)` (only when the provider guarantees no second independent order is created, followed by `fetch_order_or_payment_status(gateway_order_id=...)` if needed), and persists the reconciled result in `Transaction B` **before** permitting any new independent order.

### 3.3 Ledger Method Representation & NetBanking Mapping (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED TECHNICAL DESIGN**)
- **Existing Enum Constraint (`backend/app/models/payment.py`):** `PAYMENT_METHODS` permits strictly `('card', 'upi', 'cash', 'bank_transfer', 'wallet')` via database constraint `ck_payments_method_valid`. There is currently **no `'netbanking'`** enum value.
- **Direct Matches:** Online guest payments completed via `UPI`, `Card`, or `Wallet` map directly to `'upi'`, `'card'`, and `'wallet'`.
- **NetBanking Representation Gap (**PROPOSED TECHNICAL DESIGN**):** Supporting NetBanking on the online checkout checklist requires an explicit schema/mapping decision during implementation review (do not map silently):
  - **Option 1 (Preferred Schema Extension):** Add `'netbanking'` to `PAYMENT_METHODS`, `ck_payments_method_valid`, and frontend `PaymentMethod` types/labels via an Alembic migration so analytics and staff receipts distinguish NetBanking cleanly from manual `'bank_transfer'` (NEFT/IMPS/RTGS).
  - **Option 2 (Explicit Mapped Enum):** Keep `PAYMENT_METHODS` unchanged and explicitly document mapping verified NetBanking captures to `'bank_transfer'` while storing raw gateway method/bank details (`"netbanking"`) on `payment_attempts`.

---

## 4. API Endpoint Design Recommendations (**PROPOSED TECHNICAL DESIGN**)

All staff endpoints (`/api/payments/*`) remain unchanged for offline/reception workflows (**EXISTING SYSTEM BEHAVIOR**). Unauthenticated website guests interact solely with booking-scoped `/api/public/bookings/<booking_reference>/payments/*` endpoints secured by `X-Guest-Token`.

| Endpoint | Auth Boundary | Purpose & Locking | Key Validation & Outcome |
| :--- | :--- | :--- | :--- |
| `POST /api/public/bookings/<booking_reference>/payments/order` | `X-Guest-Token` (`_load_authorized_guest_booking`) | Two-phase initiation/reconciliation of a `payment_attempts` order for **100%** of `outstanding_balance`. `Transaction A` locks `Room -> Booking -> Payment -> payment_attempts` *(or `Booking -> Payment -> payment_attempts` if Room untouched)* to validate and commit a stable `attempt_reference` + `idempotency_key`; outside DB locks, executes either new `create_order`, read-only `fetch_order_or_payment_status(attempt_reference/IDs)`, or exact-parameter `create_order` idempotent replay (provider-guaranteed); `Transaction B` reacquires locks and persists result. | Rejects `cancelled`, `no_show`, `checked_out`, or already `paid` bookings (`409`). Rejects unconfigured `<= 0` totals. If an active `'initiating'`/`'pending'`/`'reconciling'` attempt exists (even with missing `gateway_order_id`), resolves it via read-only `fetch_order_or_payment_status(attempt_reference=..., gateway_order_id=...)` lookup **or** exact `create_order(..., idempotency_key=...)` idempotent replay (where guaranteed) before permitting any new independent order; checks for any early `'unmatched_retry_pending'` webhook upon saving `gateway_order_id`. Does **not** create a `completed` `Payment` row on initiation. |
| `POST /api/public/bookings/<booking_reference>/payments/verify` | `X-Guest-Token` (`_load_authorized_guest_booking`) | Two-phase verification of client checkout callback. `Transaction A` validates signature & reads expected order/amount under `Booking -> Payment -> payment_attempts` lock and commits; gateway status fetch executes **outside DB locks**; `Transaction B` reacquires `Booking -> Payment -> payment_attempts` to settle idempotently. | Validates callback signature + binds `gateway_order_id` to `booking.id`, then corroborates actual capture (`captured`, exact `INR` paise) via lock-free server-to-server gateway status API (or prior verified webhook capture). Signature/redirect alone never marks paid. In `Transaction B`, creates/promotes `completed` `Payment` only if `booking.status == 'confirmed'`; if `booking.status == 'cancelled'`, keeps booking cancelled and routes to Section 8 without choosing Option A/B/C. |
| `GET /api/public/bookings/<booking_reference>/payments/status` | `X-Guest-Token` (`_load_authorized_guest_booking`) | Retrieves authoritative booking + latest `payment_attempts` state during redirects, pending states, or page reloads. Read-only query; any bounded reconciliation uses the two-phase lock-free external call + short `Booking -> Payment -> payment_attempts` transaction. | Returns serialized `GuestBooking` summary (`status`, `payment_status`, `paid_amount`, `outstanding_balance`) plus sanitized attempt status (`initiating`, `pending`, `reconciling`, `succeeded`, `failed`, `late_after_cancellation`) without raw gateway secrets or staff IDs. |
| `POST /api/webhooks/payments/<provider>` | Cryptographic gateway signature header (raw body verification; no JWT/guest token) | Processes inbound authenticated gateway notifications (`captured`, `failed`). Deduplicates `(provider, provider_event_id)` in `payment_webhook_events` and locks `Booking -> Payment -> payment_attempts`. Correlates via `gateway_order_id` or fallback `attempt_reference`; retains unmatched events durably (`unmatched_retry_pending`). Any optional outbound gateway query runs **outside DB locks** beforehand. | Rejects invalid/missing signature (`401`/`400`) before mutating state. If `gateway_order_id` is not yet on `payment_attempts` (early webhook before `Transaction B`), matches via `attempt_reference` metadata when supported and backfills `gateway_order_id`; if still unmatched, persists durable `unmatched_retry_pending` record (never silently dropped) for `Transaction B` / retry-sweep reconciliation. Creates/promotes `Payment` idempotently only on authoritative capture while `booking.status == 'confirmed'`; routes verified capture on `cancelled` booking to Section 8 reconciliation. |

**Rate Limiting & Sanitization (**PROPOSED TECHNICAL DESIGN**):**
- Extend `InMemorySlidingWindowLimiter` (or multi-worker shared store in production) to `POST .../payments/order` and `.../verify` keyed by IP and `booking_reference`, returning HTTP `429` with `Retry-After` (matching existing `/api/public/bookings` error shape).
- Never echo `X-Guest-Token`, gateway secret keys, webhook signing secrets, or raw SQL/provider stack traces in responses or logs.

---

## 5. Payment Attempt Lifecycle & Separation from Financial Ledger (**PROPOSED TECHNICAL DESIGN**)

### 5.1 Separating `payment_attempts` from the Financial `Payment` Ledger
- **Why Separate Tables Are Needed (**PROPOSED TECHNICAL DESIGN**):** The existing `Payment` table (`backend/app/models/payment.py`) represents authoritative booking financial ledger transactions (Collections & Refunds). Storing every gateway order retry, browser refresh, or ambiguous timeout directly as multiple `Payment` rows would clutter financial folios and receipts before money is ever captured.
- **Proposed `payment_attempts` Entity (**PROPOSED TECHNICAL DESIGN**):** Tracks individual online checkout sessions/orders (`id`, `booking_id`, `attempt_reference` unique non-null merchant reference e.g. `HGR-ATT-...`, `provider`, `gateway_order_id` unique nullable per provider until persisted, `gateway_payment_id` unique nullable per provider, `idempotency_key` unique per booking, `amount_paise`, `currency='INR'`, `attempt_status` in `('initiating', 'pending', 'reconciling', 'succeeded', 'failed', 'late_after_cancellation')`, nullable `payment_id` FK to `payments.id`, `failure_reason_sanitized`, timestamps).
  - Pre-committing unique `attempt_reference` and `idempotency_key` inside `Transaction A` ensures a durable correlation handle exists **before** any external `create_order` network call executes.
- **Proposed `payment_webhook_events` Entity & Replay Handling (**PROPOSED TECHNICAL DESIGN**):** Stores verified inbound webhook deliveries (`id`, `provider`, `provider_event_id`, unique constraint on `(provider, provider_event_id)`, `event_type`, `gateway_order_id`, `gateway_payment_id`, `attempt_reference`, `amount_paise`, `currency='INR'`, `processing_status` in `('received', 'processed', 'unmatched_retry_pending', 'dead_letter_investigation')`, `retry_count`, `next_retry_at`, `verified_payload_sanitized`, `processed_at`, `created_at`).
  - Authenticated events that cannot immediately correlate to a `payment_attempts` row are never silently discarded: they persist as `'unmatched_retry_pending'` for pickup either when `Transaction B` persists `gateway_order_id` or by a scheduled lock-free reconciliation/retry sweep.
- **When a Financial `Payment` Row Is Created or Updated (**PROPOSED TECHNICAL DESIGN**):**
  - Claiming or creating an order (`POST .../payments/order`) creates/updates a `payment_attempts` row only (`initiating` -> `pending` in `Transaction A` / `Transaction B`). It does **not** create a `completed` `Payment` row, and `compute_booking_balance` continues to return `paid_amount = 0.00`.
  - **Normal Capture (`booking.status == 'confirmed'`):** Only after authoritative server-side verification or authenticated webhook capture of the exact INR amount—verified under fresh row locks in `Transaction B` or the webhook transaction—does the backend create (or promote) a `Payment` ledger row (`status = 'completed'`, `transaction_reference = gateway_payment_id`, `paid_at = capture_time`), link `attempt.payment_id = payment.id`, and mark `attempt_status = 'succeeded'`. At that moment—while `Booking.status` was **already `confirmed`** since booking creation—`Booking.payment_status` transitions from `'unpaid'` to `'paid'`.
  - **Early Webhook Before `Transaction B` Saves `gateway_order_id`:** If an authentic webhook arrives before `Transaction B` commits `gateway_order_id`, it correlates the attempt via `attempt_reference` metadata (if supported by the provider), backfills `gateway_order_id`, and settles the verified capture under `Booking -> Payment -> payment_attempts` lock. When delayed `Transaction B` later acquires those locks (`populate_existing=True`), it sees `attempt_status` is already `'succeeded'` (or `'late_after_cancellation'`) and no-ops idempotently. If the webhook lacks `attempt_reference`, `payment_webhook_events` stores the verified payload durably as `'unmatched_retry_pending'` (never silently discarded) so `Transaction B` (upon saving `gateway_order_id`) or a lock-free retry reconciliation sweep finishes correlation without double-creating a `Payment`.
  - **Failed, Initiating, Pending, or Reconciling Attempts:** Remain on `payment_attempts` (`initiating` / `pending` / `reconciling` / `failed`) and never count toward `paid_amount` (`EXISTING SYSTEM BEHAVIOR`: non-completed entries never reduce `outstanding_balance`). If the external `create_order` call times out before `gateway_order_id` is saved, the attempt stays `'initiating'` / `'reconciling'` (never assumed `'failed'`) and must be recovered via read-only `fetch_order_or_payment_status(attempt_reference=...)` **or** provider-guaranteed exact `create_order(..., idempotency_key=...)` replay before another independent order can be created.
  - **Late Capture (`booking.status == 'cancelled'`):** Whether discovered by `Transaction B`, early webhook backfill, timeout reconciliation, or delayed unmatched-webhook replay, `Booking.status` remains `'cancelled'`, `attempt_status` becomes `'late_after_cancellation'`, staff/branch manager notifications are raised, and financial ledger persistence strictly follows **NOT DECIDED #5** (Section 8).
- **Duplicate Prevention (**PROPOSED TECHNICAL DESIGN**):** An active-attempt reservation (`initiating` / `pending` / `reconciling` enforced via `Transaction A` lock check / partial uniqueness per booking), unique `attempt_reference`, unique `(provider, gateway_order_id)`, `(provider, gateway_payment_id)`, `(booking_id, idempotency_key)`, `(provider, provider_event_id)` in `payment_webhook_events` (with `processing_status` tracking), and unique `Payment.transaction_reference`, combined with `Booking -> Payment -> payment_attempts` row locks, guarantee that concurrent requests, `create_order` timeouts, early webhooks, client callbacks, and duplicate webhooks cannot create competing live orders or duplicate financial `Payment` rows.

### 5.2 Payment Attempt & Settlement Lifecycle

```mermaid
stateDiagram-v2
    [*] --> AttemptInitiating: Tx A Claims Active Slot + attempt_reference and Commits (DB Locks Released)
    AttemptInitiating --> AttemptPending: Lock-Free create_order Returns Order -> Tx B Persists gateway_order_id (unpaid)
    AttemptInitiating --> AttemptReconciling: create_order Call Timed Out (gateway_order_id Unknown - Must Reconcile via attempt_reference)
    AttemptInitiating --> AttemptSucceeded: Early Webhook Correlated via attempt_reference Before Tx B (Booking Confirmed -> paid)
    AttemptInitiating --> LateAfterCancel: Early Webhook Correlated Capture After Booking Cancelled (Booking stays cancelled)
    AttemptPending --> AttemptSucceeded: Lock-Free Capture Verified or Webhook/Unmatched Replay -> Completed Payment (paid)
    AttemptPending --> AttemptFailed: Verified Gateway Failure or Non-Capture Confirmed on Reconciliation
    AttemptPending --> AttemptReconciling: Ambiguous Timeout / Redirect Return Without Authoritative Capture Yet
    AttemptReconciling --> AttemptSucceeded: Lock-Free Reconciliation via attempt_reference/IDs -> Tx B Sees Booking Confirmed (paid)
    AttemptReconciling --> LateAfterCancel: Reconciliation Confirms Capture -> Tx B Sees Booking Cancelled (Booking stays cancelled)
    AttemptReconciling --> AttemptFailed: Reconciliation Confirms Failure or Order Never Created before New Retry
    AttemptPending --> LateAfterCancel: Webhook or Verify Confirms Capture -> Tx B Sees Booking Cancelled (Booking stays cancelled)
```

*(Note: Once `AttemptSucceeded` creates the linked `Payment` ledger row with `status = 'completed'`, any future refund follows the existing staff manual refund lifecycle on `Payment`: `completed -> partially_refunded -> refunded` via `POST /api/payments/<id>/refund`.)*

### 5.3 Key State Invariants
1. **Booking Already Confirmed Before Payment (**APPROVED BUSINESS RULE** + **EXISTING SYSTEM BEHAVIOR**):** `Booking.status` becomes `'confirmed'` when `POST /api/public/bookings` succeeds (with zero `Payment` rows). Successful payment changes **payment state** (`payment_status = 'paid'`), not booking confirmation status.
2. **Initiating / Pending / Reconciling Does Not Imply Paid (**APPROVED BUSINESS RULE** + **EXISTING SYSTEM BEHAVIOR**):** None of `AttemptInitiating`, `AttemptPending`, or `AttemptReconciling` creates a `completed` `Payment`, alters `payment_status` (`unpaid`), or prevents `cancel_expired_unpaid_bookings` from cancelling after `check_in_at + 30 minutes`.
3. **Unknown Timeouts Never Auto-Mark Failed (**APPROVED BUSINESS RULE** + **PROPOSED TECHNICAL DESIGN**):** A network timeout during `create_order` (even before `gateway_order_id` is persisted) or during verification leaves `payment_attempts` in `AttemptInitiating` / `AttemptReconciling` until lock-free two-phase reconciliation—via either read-only `fetch_order_or_payment_status(attempt_reference=..., gateway_order_id=...)` lookup **or** provider-guaranteed exact `create_order(..., idempotency_key=...)` replay—resolves its true outcome (`AttemptPending` / `AttemptSucceeded` / `LateAfterCancel` / `AttemptFailed`) before a new independent order can be created.
4. **No Separate Retry Deadline (**APPROVED BUSINESS RULE** + **NOT DECIDED #7**):** Retries remain permitted whenever `booking.status == 'confirmed'` and `outstanding_balance > 0` up until the 30-minute post-check-in auto-cancel cutoff; no booking-creation timer or retry cap is enforced unless **NOT DECIDED #7** is resolved later.

---

## 6. Guest Security & Token Strategy (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED TECHNICAL DESIGN**)

### 6.1 Transport & Storage Boundary
- **Booking-Scoped `X-Guest-Token` Only (**EXISTING SYSTEM BEHAVIOR**):** All guest payment endpoints (`POST .../order`, `POST .../verify`, `GET .../status`) must extract the credential exclusively via `_extract_guest_token_from_header()`, rejecting URL query parameters (`?guest_token=`, `?token=`), request bodies, or `Authorization: Bearer ...` headers.
- **No Staff JWT Reuse (**APPROVED BUSINESS RULE** + **EXISTING SYSTEM BEHAVIOR**):** Staff endpoints (`/api/payments/*`) rely on `localStorage` staff JWTs (`owner`, `branch_manager`) with broad branch access and offline mutation rights (`create completed`, `refund`). Public payment callers in `publicApi.ts` must always pass `auth: false` so a staff member browsing the public site never accidentally attaches their staff JWT to a guest booking checkout.
- **Cross-Booking Isolation (**EXISTING SYSTEM BEHAVIOR**):** `verify_guest_booking_token(raw_token, expected_booking_reference)` checks signed HMAC signature, expiration, `purpose == "guest_booking_access"`, and case-normalized `claims.booking_reference == path_booking_reference`, plus SQL predicate `Booking.id == claims["booking_id"]`. One guest token can never query, pay for, or cancel another guest's booking.
- **Zero Token Leakage (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED TECHNICAL DESIGN**):** Guest tokens must never appear in React Router paths, browser history, query parameters, `localStorage`, DOM markup, analytics events, or Flask exception logs.

### 6.2 Browser Refresh, Redirect & Fallback Risk Analysis
- **Current SPA Persistence (`frontend/src/utils/guestTokenStorage.ts`):**
  - When `sessionStorage` is available, tokens keyed by `hotelhgrand_guest_booking_token:<BOOKING_REF>` survive soft refreshes and same-tab external redirects back to `/bookings/:bookingReference/payment` or `/bookings/:bookingReference/confirmation`.
  - When `sessionStorage` is blocked or throws, the `inMemoryGuestTokens` `Map` fallback supports SPA navigation within a single page load **only**; a full-page gateway hosted redirect or browser reload loses the in-memory token (**EXISTING SYSTEM BEHAVIOR**).
- **Architectural Implication for Checkout Mode (**PROPOSED TECHNICAL DESIGN**):**
  - **Embedded/Modal Checkout (within the SPA tab)** keeps the JS runtime alive so even guests with blocked `sessionStorage` retain `inMemoryGuestTokens` across checkout and confirmation without page reload.
  - **Hosted Full-Page Gateway Redirect** triggers a full document navigation away from the SPA; upon redirect return, `sessionStorage` works normally for standard browsers, whereas browsers blocking `sessionStorage` will prompt the user cleanly (`guest_token_required` / expired session guidance without leaking confirmation data or introducing unverified lookup). Any future email-link recovery mechanism remains out of scope unless explicitly authorized later.
  - **Gateway Redirect URLs Must Stay Clean:** Provider return/callback URLs (`success_url` / `cancel_url`) must contain only non-secret identifiers such as `/bookings/<booking_reference>/payment` and never embed `X-Guest-Token`. Server webhooks still act as the primary asynchronous settlement net even if the customer closes the tab after paying at a redirect page.

---

## 7. Concurrency, Locking & Idempotency Strategy (**PROPOSED TECHNICAL DESIGN**)

### 7.1 Mandatory Technical Invariant & Two-Phase Gateway Execution
> **TECHNICAL INVARIANT:** **No external gateway HTTP/SDK request may execute inside a database transaction that holds `Room`, `Booking`, `Payment`, `payment_attempts`, or other database row locks.**

Executing gateway network calls while holding row locks would tie up database transactions across multi-second network latency or gateway timeouts, triggering lock-wait contention and connection-pool exhaustion. Every operation involving outbound gateway communication (`create_order`, `fetch_order_or_payment_status`) must follow the **Two-Phase Pattern**:

1. **Transaction A (Short Claim & Validate):**
   - Acquire required row locks in strict hierarchy: `Room -> Booking -> Payment -> payment_attempts` (whenever `Room` is checked/mutated) or `Booking -> Payment -> payment_attempts` (when `Room` is untouched).
   - Validate booking eligibility (`booking.status == 'confirmed'`, `outstanding_balance > 0`, 100% full-amount rule, no completed `Payment`).
   - Claim/mark the `payment_attempts` row (`'initiating'` with a newly generated stable unique **`attempt_reference`** and deterministic `idempotency_key` for new orders, or `'reconciling'` preserving the existing `attempt_reference`/`idempotency_key` and original order parameters when recovering an active or timed-out attempt), then **`COMMIT` immediately** to release all database locks and DB connections.
2. **External Gateway Operation (Lock-Free Network I/O):**
   - Execute outbound gateway calls **completely outside any database transaction or lock**, strictly separating the recovery mechanisms:
     - **New Order Initiation:** `adapter.create_order(booking_reference, attempt_reference, amount_paise, currency, idempotency_key, receipt_meta)`.
     - **Recovery Mechanism A — Merchant-Reference / ID Lookup (Read-Only):** `adapter.fetch_order_or_payment_status(attempt_reference=..., gateway_order_id=..., gateway_payment_id=...)` queries an existing order or payment without creating a new order.
     - **Recovery Mechanism B — Idempotent Order-Creation Replay:** Replays the exact original `adapter.create_order(booking_reference, attempt_reference, amount_paise, currency, idempotency_key, receipt_meta)` with the identical `attempt_reference`, `idempotency_key`, amount, currency, and original order parameters—permitted **only** when the selected provider guarantees that replaying the same `idempotency_key` returns the existing order without creating another independent order (followed by read-only `fetch_order_or_payment_status(gateway_order_id=...)` if capture status must be queried).
   - If `create_order` times out before `gateway_order_id` is returned, **do not** mark the attempt `'failed'`; it stays `'initiating'` / `'reconciling'` until Mechanism A or Mechanism B resolves whether the order exists before any new independent order may be created.
3. **Transaction B (Short Revalidate, Webhook Drain & Persist Idempotently):**
   - Reacquire row locks in strict order (`Booking -> Payment -> payment_attempts`, or `Room -> Booking -> Payment -> payment_attempts` if `Room` is involved) using fresh reads (`populate_existing=True`).
   - Recheck whether `cancel_expired_unpaid_bookings` cancelled the booking during the network call, whether an early webhook already correlated via `attempt_reference` and settled the attempt, or whether an unmatched webhook (`processing_status = 'unmatched_retry_pending'`) already arrived for the newly learned `gateway_order_id`.
   - Persist the verified outcome idempotently: store `gateway_order_id` (`'pending'`), consume any waiting `'unmatched_retry_pending'` webhook capture, create `completed` `Payment` + `'succeeded'` attempt if `booking.status == 'confirmed'`, or route captured funds to Section 8 (`'late_after_cancellation'`) while keeping `booking.status == 'cancelled'`.

```mermaid
sequenceDiagram
    participant Client as Guest Browser
    participant API as HotelHGrand Backend
    participant DB as Database (Short Locks Only)
    participant GW as Payment Gateway (External Network)

    Client->>API: POST order / verify
    API->>DB: Transaction A - Lock (Room->)Booking->Payment->payment_attempts; Claim attempt_reference & idempotency_key
    DB-->>API: State Validated and Attempt Claimed; COMMIT (Locks Released)
    API->>GW: Lock-Free External Call - create_order (new or exact idempotent replay) OR read-only fetch_order_or_payment_status
    GW-->>API: Existing/New Order, Timeout, or Authoritative Capture Status
    API->>DB: Transaction B - Reacquire Locks & Fresh Read (populate_existing=True)
    Note over API,DB: Rechecks expiry cancellation, early attempt_reference settlement, or unmatched_retry_pending webhook
    DB-->>API: Persist gateway_order_id / completed Payment / Late-After-Cancel Idempotently; COMMIT
    API-->>Client: Safe Response (Never Reactivates Cancelled Booking)
```

### 7.2 Explicit Lock Hierarchy Across Operations
All short database transactions (`Transaction A`, `Transaction B`, webhooks, staff payments/refunds, expiry jobs) strictly follow the global Directed Acyclic Graph (DAG) hierarchy: **`Room -> Booking -> Payment -> payment_attempts`**. Because `Booking -> Payment -> payment_attempts` transactions never lock `Room`, they cannot invert locks or deadlock against **`Room -> Booking -> Payment -> payment_attempts`** transactions (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED TECHNICAL DESIGN**).

| Operation | Transaction A / Tx Lock Order | External I/O Lock State | Transaction B Lock Order |
| :--- | :--- | :--- | :--- |
| **Unpaid Auto-Cancellation (`cancel_expired_unpaid_bookings`)** | Single Tx: `Room -> Booking -> Payment` (plus `payment_attempts` read) | None | N/A |
| **Online Booking Creation (`POST /api/public/bookings`)** | Single Tx: `Room -> Booking` | None | N/A |
| **Order Creation / Timeout Recovery (`POST .../payments/order`)** | `Room -> Booking -> Payment -> payment_attempts` *(if checking Room)* or `Booking -> Payment -> payment_attempts` | **Zero DB locks held** (`create_order` new call, read-only `fetch_order_or_payment_status(attempt_reference=...)`, or exact `create_order(..., idempotency_key=...)` idempotent replay) | `Booking -> Payment -> payment_attempts` *(or with `Room` first if rechecking Room)*; checks/consumes `'unmatched_retry_pending'` webhooks |
| **Payment Verification (`POST .../payments/verify`)** | `Booking -> Payment -> payment_attempts` (signature/amount read & release) | **Zero DB locks held** (`fetch_order_or_payment_status`) | `Booking -> Payment -> payment_attempts` |
| **Webhook Processing (`POST /api/webhooks/payments/<provider>`)** | Correlate `gateway_order_id` or fallback `attempt_reference` -> lock `Booking -> Payment -> payment_attempts`; if uncorrelated, persist `'unmatched_retry_pending'` in `payment_webhook_events` | **Zero DB locks held** (any optional outbound query precedes DB tx) | N/A (single short write Tx, or deferred retry/Transaction B pickup if unmatched) |
| **Staff Manual Payment / Refund (`/api/payments*`)** | Single Tx: `Booking -> Payment` (**EXISTING SYSTEM BEHAVIOR**) | None | N/A |

**Why Racing Settlement, Early Webhooks & Expiry Cannot Deadlock or Bypass Cancellation:**
1. **No Deadlock:** Every DB transaction acquires parent-before-child (`Room < Booking < Payment < payment_attempts`) and releases locks before any gateway HTTP/SDK call.
2. **No Cancellation Bypass:** Because `Transaction B`, early-webhook handlers, and unmatched-webhook replay processors all acquire the `Booking` lock `FOR UPDATE` (`populate_existing=True`) before creating/updating any `Payment`:
   - If `cancel_expired_unpaid_bookings` committed `Booking.status = 'cancelled'` while the gateway call or webhook correlation was in flight, the settling transaction observes `Booking.status == 'cancelled'`, **never reactivates the booking**, and routes the verified capture to **Late Online Payment After Cancellation** (Section 8).
   - If settlement committed a `completed` `Payment` first, `cancel_expired_unpaid_bookings` acquires `Room -> Booking -> Payment`, reads the fresh committed `Payment`, sees `paid_amount > 0`, and skips cancellation (`skipped_paid_count`).
3. **No Dropped Early Webhooks & No Duplicate Payments:**
   - **With `attempt_reference` correlation:** Webhook acquires `Booking -> Payment -> payment_attempts` directly via `attempt_reference`, backfills `gateway_order_id`, and commits `Payment` + `'succeeded'`. Delayed `Transaction B` reloads `attempt_status == 'succeeded'` and exits idempotently without creating a second `Payment`.
   - **Without `attempt_reference` metadata:** Webhook persists `(provider, provider_event_id)` in `payment_webhook_events` with `processing_status = 'unmatched_retry_pending'` (never silently discarded), then either `Transaction B` consumes that pending capture upon persisting `gateway_order_id` or a lock-free retry reconciliation sweep resolves `gateway_order_id` against the gateway (`fetch_order_or_payment_status`) and runs short `Booking -> Payment -> payment_attempts` settlement.

- **Idempotency Constraints (**PROPOSED TECHNICAL DESIGN**):** Active-attempt reservation (`initiating` / `pending` / `reconciling`) enforced during `Transaction A`, unique `attempt_reference`, plus unique constraints on `(provider, gateway_order_id)`, `(provider, gateway_payment_id)`, `(booking_id, idempotency_key)`, `(provider, provider_event_id)` in `payment_webhook_events` (with `processing_status`), and `Payment.transaction_reference`.

### 7.3 Scenario Mitigation Matrix

| # | Concurrent Risk Scenario | Required Two-Phase Locking & Idempotency Behavior (**PROPOSED TECHNICAL DESIGN**) |
| :-: | :--- | :--- |
| **1** | **Simultaneous payment initiation / double clicks** | Frontend maintains synchronous `inFlightRef` lock. On the server, `Transaction A` locks `Booking -> Payment -> payment_attempts` (or with `Room` first): if an attempt is already `'initiating'`, `'pending'`, or `'reconciling'`, a second concurrent request immediately sees the claimed row (keyed by `attempt_reference`) and rejects/returns current state (`409` or active order descriptor)—two requests can never launch competing external `create_order` calls. |
| **2** | **Duplicate webhook, `/verify` race, or early webhook before `Transaction B` saves `gateway_order_id`** | Deduplicated via `(provider, provider_event_id)` in `payment_webhook_events`. If a verified webhook arrives before `Transaction B` writes `gateway_order_id`, it correlates via `attempt_reference` (when echoed by the provider), backfills `gateway_order_id`, and settles under `Booking -> Payment -> payment_attempts`; delayed `Transaction B` observes `'succeeded'`/`'late_after_cancellation'` and exits idempotently. If metadata is unavailable, the event is stored as `'unmatched_retry_pending'` (never discarded) and consumed when `Transaction B` saves `gateway_order_id` or by retry reconciliation. Unique `Payment.transaction_reference` and `attempt.payment_id` prevent duplicate `Payment` entries across all paths. |
| **3** | **Browser refresh during checkout** | Frontend fetches `GET /api/public/bookings/<ref>/payments/status` using `X-Guest-Token` from `sessionStorage`; backend returns current authoritative `payment_status` and attempt status (`initiating`, `pending`, `reconciling`, `succeeded`, `failed`) without creating a duplicate order. |
| **4** | **Network timeout on `create_order` (missing `gateway_order_id`) or verification** | **Never** treat a timeout during external `create_order` or verification as a failed payment. Because `Transaction A` already committed a unique `attempt_reference` + `idempotency_key` and original order parameters, the attempt stays `'initiating'` / `'reconciling'`. On recovery, `Transaction A` sets `'reconciling'` and releases locks; outside DB locks, HotelHGrand executes either **(a)** read-only `fetch_order_or_payment_status(attempt_reference=..., gateway_order_id=...)` (creating no new order) **or (b)** exact-parameter `create_order(booking_reference, attempt_reference, amount_paise, currency, idempotency_key, receipt_meta)` idempotent replay when provider-guaranteed not to create an independent order (followed by `fetch_order_or_payment_status` if capture check is needed). `Transaction B` recovers `gateway_order_id` (`'pending'`), settles a confirmed capture (`'succeeded'` / `'late_after_cancellation'`), or marks `'failed'` only if the gateway confirms no order/payment exists before permitting another independent order. |
| **5** | **Payment success racing with `cancel_expired_unpaid_bookings`** | Expiry locks `Room -> Booking -> Payment`; `/verify` `Transaction B`, early-webhook processing, and unmatched-webhook replay lock `Booking -> Payment -> payment_attempts`. Strict short-lock revalidation guarantees either payment commits first (expiry sees `paid_amount > 0` and skips cancellation) or expiry commits first (settlement sees `status == 'cancelled'` and routes to Section 8 without reactivating the booking). |
| **6** | **Verified gateway success received after cancellation** | `Transaction B` / webhook sees `Booking.status == 'cancelled'`, **keeps `booking.status = 'cancelled'`** (**APPROVED BUSINESS RULE**), marks `attempt_status = 'late_after_cancellation'`, flags for staff investigation, notifies the branch manager, and awaits manual staff refund (**Section 8**). |
| **7** | **Offline staff collection on the same booking** | Online bookings require 100% online payment (**APPROVED BUSINESS RULE**). Concurrent staff actions lock `Booking -> Payment`, `compute_booking_balance` prevents overpayment (`409 overpayment`), and online `Transaction A`/`Transaction B` reject any booking where `outstanding_balance != booking_total` (or `paid_amount > 0`). |
| **8** | **Refund processing & balance recalculation** | Existing `POST /api/payments/<id>/refund` locks `Booking -> Payment`, enforces `0 <= refunded_amount <= amount`, preserves `status` (`partially_refunded` / `refunded`), and recalculates `compute_booking_balance` atomically. Manual execution only (**APPROVED BUSINESS RULE**). |

---

## 8. Late-Payment Reconciliation Alternatives (**NOT DECIDED #5**)

### 8.1 Policy Requirements vs. Current Code Conflict
- **Approved Rule (**APPROVED BUSINESS RULE**):** If verified gateway payment arrives after `booking.status == 'cancelled'`, the booking **must stay `cancelled`** (never reactivated), the verified gateway payment record **must be preserved**, the payment **must be flagged for staff investigation**, the **branch manager must be notified**, and **staff handles the refund manually**.
- **Existing Code Friction (**EXISTING SYSTEM BEHAVIOR**):** `backend/app/routes/payments.py` defines `DISALLOWED_BOOKING_PAYMENT_STATUSES = ("cancelled", "no_show")`, blocking `completed` payment writes on cancelled bookings (`409 invalid_booking_status`), while `/api/payments/summary` counts all `completed` / `partially_refunded` / `refunded` rows in `gross_collected_amount` / `net_collected_amount` and `_serialize_guest_booking` computes `payment_status` from `Booking.payments`.

### 8.2 Viable Technical Approaches (Decision #5 Remains **NOT DECIDED**)

| Approach | Technical Design | Advantages | Risks & Accounting Implications |
| :--- | :--- | :--- | :--- |
| **Option A: Flagged `Payment` Row Linked to Cancelled Booking** | Permit a gateway verification/webhook path to insert/promote a `Payment` row (`status='completed'`, `requires_investigation=True`, `post_cancellation=True`) on a `cancelled` booking while keeping staff `POST /api/payments` strict (`409` on `cancelled`). | Single `payments` ledger table; reuses existing `POST /api/payments/<id>/refund` mechanics directly for manual refund (`refunded_amount`, `refunded_at`, `refund_reason`). | Mixes unapplied post-cancellation receipts with earned booking revenue in `GET /api/payments/summary` unless `/summary` and `compute_booking_balance` filter/separate `post_cancellation` rows; risks `_serialize_guest_booking` displaying a `cancelled` booking as `"paid"` instead of `"cancelled – refund pending"`. |
| **Option B: Dedicated `PaymentReconciliationItem` / Unapplied Receipt Table** | Store late verified captures in a separate `late_payment_reconciliations` (or `unapplied_gateway_receipts`) table referencing `booking_id`, `branch_id`, gateway TX IDs, amount, `investigation_status`, and manual refund audit fields. Keep `Payment` strictly tied to active/settled bookings. | Zero pollution of booking balance calculations (`outstanding_balance`), zero confusion with earned revenue in `/api/payments/summary`, clean separation of unapplied cash liability vs recognized room revenue. | Requires a dedicated staff investigation & manual-refund audit workflow/UI endpoint separate from `POST /api/payments/<id>/refund` (or bridging to it). |
| **Option C: Dual-Record Gateway Capture Log + Explicit Staff Resolution** | Persist an immutable `gateway_transactions` log row for every verified capture (`resolution_state='unreconciled_post_cancellation'`) without creating a normal booking `Payment` until staff reviews and records/confirms the refund settlement entry. | Preserves strict financial audit trail of every gateway event regardless of booking state; cleanly supports future chargebacks/multi-capture logs. | Adds schema complexity (`gateway_transactions` + `payments` sync) and delays financial ledger visibility if staff dashboards query `payments` only. |

**Required Business Decision (**NOT DECIDED #5**):** Operations and finance must decide whether late post-cancellation receipts appear inside the main `/api/payments` ledger & revenue summary (as flagged unapplied liability rows prior to refund) or in a segregated investigation/unapplied-receipt queue, and whether refund resolution requires recording a gateway refund reference inside HotelHGrand vs triggering an admin-initiated gateway refund.

---

## 9. Dashboard Notification Architecture Changes (**PROPOSED TECHNICAL DESIGN**)

### 9.1 Verified Gaps in Current Implementation
1. **Single Notification Per Booking (**EXISTING SYSTEM BEHAVIOR**):** `dashboard_notifications` enforces `UniqueConstraint("booking_id", name="uq_dashboard_notifications_booking_id")` (`backend/app/models/dashboard_notification.py`). Once a public booking gets `guest_booking_confirmed` at booking creation, no second notification (such as a late payment or no-show review alert) can currently be inserted for that `booking_id`.
2. **Enum Constraint (**EXISTING SYSTEM BEHAVIOR**):** `ck_dashboard_notifications_type_valid` permits `'guest_booking_confirmed'` only.
3. **Missing Operations UI Integration (**EXISTING SYSTEM BEHAVIOR**):** Backend routes exist at `GET /api/notifications`, `GET /api/notifications/unread-count`, and `PATCH /api/notifications/<id>/read`, but `frontend/src` does not yet call or display them.

### 9.2 Proposed Changes (Not Yet Implemented)
- **Database Migration & Model (`backend/app/models/dashboard_notification.py` + Alembic migration):**
  - Drop `uq_dashboard_notifications_booking_id`.
  - Expand `NOTIFICATION_TYPES` and the DB `CheckConstraint` to include:
    - `'guest_booking_confirmed'` (**EXISTING SYSTEM BEHAVIOR**)
    - `'late_payment_after_cancellation'` (**PROPOSED TECHNICAL DESIGN** for Approved Rule C)
    - `'partially_paid_no_show_review'` (**PROPOSED TECHNICAL DESIGN** for Approved Rule D — scoped to offline/reception/walk-in bookings)
  - Add idempotency uniqueness appropriate per event (e.g., `event_key` unique string such as `confirmed:<booking_id>`, `late_pay:<gateway_tx_ref>`, `no_show_review:<booking_id>`), plus optional nullable `payment_id` / `metadata_json` or descriptive context.
- **No-Show Hook (`backend/app/routes/bookings.py`):**
  - Update `mark_booking_no_show` (`PATCH /api/bookings/<id>/no-show`) to lock `Room -> Booking -> Payment` and evaluate `compute_booking_balance(booking, payments)`.
  - Specifically for **offline / reception / walk-in bookings (`booking.booking_source IN ('offline', 'walk_in')`)** with partial payment (`paid_amount > 0` and `outstanding_balance > 0`):
    - Preserve all `Payment` records untouched (never automatically cancel, refund, or forfeit partial payments; **APPROVED BUSINESS RULE**).
    - Do not introduce partial payments on online guest bookings (`booking_source == 'online'` strictly requires 100% full online payment; **APPROVED BUSINESS RULE**).
    - Set a booking manager-review flag (`requires_manager_review = True`) and insert an unread `partially_paid_no_show_review` `DashboardNotification` scoped to `booking.branch_id`.
- **Notification API & RBAC (`backend/app/routes/notifications.py`):**
  - Keep strict `@roles_required("owner", "branch_manager")` and `authorize_branch_access` isolation (`branch_manager` restricted to own `branch_id`; `owner` able to view all or filter by `branch_id`).
  - Optionally support `notification_type` filter on `GET /api/notifications` and `PATCH /api/notifications/read-all` for bulk triage, plus surfacing review/investigation flags in serialized booking/notification payloads.
- **Frontend Operations UI (`frontend/src/services/operationsApi.ts`, `OperationsPage.tsx`, notification drawer/feed component):**
  - Poll/fetch `/api/notifications/unread-count` and `/api/notifications`, display distinct severity badges for late-payment investigation and partially-paid no-show review alerts alongside confirmed booking alerts, and deep-link staff directly to the relevant booking folio/payment panel in `OperationsPage`.

---

## 10. Gateway Provider Evaluation Checklist (**NOT DECIDED #1**)

Because provider selection is **NOT DECIDED**, use the following vendor evaluation matrix before choosing a payment gateway for Stage 5B.2C.4B:

| Evaluation Criterion | Priority | Assessment Requirement for HotelHGrand |
| :--- | :--- | :--- |
| **Indian Business Onboarding & KYC** | **Mandatory** | Supports Indian hospitality merchant category (MCC), INR GST/PAN/current-account verification, and acceptable settlement T+N payout cycles. |
| **INR Native Support & Paise Precision** | **Mandatory** | Native `INR` processing in integer paise (`100` paise = ₹1.00) with zero forced FX conversion. |
| **Required Online Payment Methods** | **Mandatory** | Supports **UPI** (Collect/Intent/QR), **Debit & Credit Cards** (Visa/Mastercard/RuPay), **NetBanking** *(requires schema/enum mapping choice in Section 3.3)*, and major **Wallets** required for Indian hotel guests. |
| **Server-Side Payment Verification & Status Query API** | **Mandatory** | Provides server-to-server `GET order/payment` status APIs confirming authoritative **capture** in INR (`amount_paise`) so client callbacks and timeouts can be verified without trusting client redirects. |
| **Timeout Order Recovery (Merchant-Reference Lookup OR Idempotent Order Replay)** | **Mandatory** | Do **not** assume all providers support both mechanisms. To safely recover orders whose `create_order` response timed out before `gateway_order_id` was persisted, the provider **must** support **either**: **(a) Merchant-Reference Lookup** — read-only `fetch_order_or_payment_status(attempt_reference=...)` querying existing orders/payments by HotelHGrand's pre-committed `attempt_reference` without creating a new order, **OR (b) Idempotent Order-Creation Replay** — replaying the exact `create_order(..., attempt_reference, amount_paise, currency, idempotency_key, receipt_meta)` request where the provider guarantees returning the existing `gateway_order_id` without creating a second independent order (never using `fetch_order_or_payment_status` for order replay). |
| **Webhook Signature Verification & Correlation Metadata** | **Mandatory** (Signature); **Recommended / High** (Echoing `attempt_reference` metadata in webhooks) | Signs raw HTTP webhook payloads with verifiable HMAC-SHA256 (or asymmetric signature) plus stable unique event/payment IDs (`provider_event_id`) for deduplication. Echoing HotelHGrand's merchant reference (`attempt_reference`) in order/payment webhooks enables instant early-webhook correlation before `Transaction B` saves `gateway_order_id`; if a provider does not echo custom metadata in webhooks, HotelHGrand retains unmatched events as `'unmatched_retry_pending'` for `Transaction B` / scheduled gateway lookup reconciliation. |
| **Refund Capabilities (Dashboard Manual vs. Provider Refund API)** | **Merchant Dashboard Refund & Settlement Audit: Mandatory**; **Gateway Refund API Integration: Optional / Future Staff-Triggered Only** | **Automatic customer refunds are prohibited (`APPROVED BUSINESS RULE`).** At minimum, authorized staff must be able to execute manual refunds in the provider merchant dashboard and record/audit them in HotelHGrand (`POST /api/payments/<id>/refund`). Provider Refund API + refund-status webhooks are optional for a future staff-triggered button (never automated), and any additional refund approval gate remains **NOT DECIDED #6**. |
| **Sandbox / Test Mode Credentials** | **Mandatory** | Isolated test API keys and deterministic test UPI/card flows with zero live money movement for CI and staging verification. |
| **Checkout UX Model (Hosted vs. Embedded)** | **Design Tradeoff** | **Embedded JS SDK / Modal** keeps SPA memory alive (preventing token loss when `sessionStorage` is blocked). **Hosted Redirect** reduces PCI scope & handles 3DS cleanly, but requires clean return URLs (`/bookings/<ref>/payment` without tokens) and handles `sessionStorage`-blocked reloads cleanly. |
| **Transaction Fees & Settlement Reporting** | **Mandatory (Commercial)** | Transparent MDR/UPI fee schedule, settlement UTR reconciliation reports, and downloadable GST invoices matching HotelHGrand `/api/payments/summary` audits. |
| **Documentation, Python/TS SDK Quality & Support** | **Mandatory (Operational)** | Maintained official Python REST/SDK compatibility (`Flask` 3.x), clean TypeScript checkout types, responsive merchant dispute/chargeback support, and clear downtime SLAs. |

---

## 11. Unresolved Business Decisions (**NOT DECIDED**)

All eight unresolved decisions from Stage 5B.2C.4A remain **NOT DECIDED**. None may be guessed during implementation:

| # | Unresolved Decision | Status | Blocking Classification & Impact |
| :-: | :--- | :--- | :--- |
| **1** | Payment gateway / provider selection (Razorpay or another provider) | **NOT DECIDED** | **Hard Blocker for Stage 5B.2C.4B (Provider Adapter & Checkout Widget):** Determines concrete SDK/REST client, signature verification scheme, and hosted vs embedded checkout UX. |
| **2** | Detailed cancellation and refund eligibility for fully paid bookings | **NOT DECIDED** | **Deferrable (Does Not Block Initial Checkout):** Required only when building paid cancellation windows/eligibility calculators beyond existing manual staff handling. |
| **3** | Cancellation charges, penalties, or non-refundable amounts | **NOT DECIDED** | **Deferrable:** Blocks automated deduction/fee calculation; manual staff refunds via `POST /api/payments/<id>/refund` already support arbitrary `refund_amount <= refundable_amount`. |
| **4** | Separate payment deadline for offline partially paid bookings | **NOT DECIDED** | **Deferrable:** Currently offline partially paid bookings stay exempt from the 30-min auto-cancel job and enter manual manager review on `no_show`. |
| **5** | How staff should record and reconcile a verified gateway payment received after cancellation | **NOT DECIDED** | **Hard Blocker for Late-Payment Persistence Schema (Stage 5B.2C.4B):** Determines Option A vs B vs C in Section 8 and `/api/payments/summary` revenue reporting rules. |
| **6** | Additional manager approval for refunds beyond existing `owner`/`branch_manager` RBAC | **NOT DECIDED** | **Deferrable (Does Not Block Stage 5B.2C.4B Checkout):** Existing `owner`/`branch_manager` refund authorization remains authoritative until a maker-checker workflow is specified. |
| **7** | Separate online payment retry deadline or retry-count limit beyond 30-minute post-check-in expiry | **NOT DECIDED** | **Deferrable:** Initial implementation permits retries up to the 30-minute post-check-in cutoff with zero booking-creation timer or retry cap assumed. |
| **8** | Additional manager approval for staff-entered offline payments | **NOT DECIDED** | **Deferrable:** Existing `owner`/`branch_manager` collection, monitoring, and audit flow remains unchanged unless maker-checker rules are approved later. |

---

## 12. Dependency-Ordered Implementation Roadmap (**PROPOSED TECHNICAL DESIGN**)

Do **not** begin coding Stage 5B.2C.4B until at least **NOT DECIDED #1** and **#5** are formally signed off (or isolate provider-agnostic prep work first):

| Stage | Workstream | Prerequisites | Expected Code Changes (Future) | Key Risks & Verification Acceptance Criteria |
| :---: | :--- | :--- | :--- | :--- |
| **4B.1** | **Gateway Foundation, Attempt & Webhook Idempotency Schema** | Decision #5 (or isolate reconciliation fields); `Stage 5B.2C.4B.1` sign-off | Abstract `GatewayAdapter` interface; Alembic migration for `payment_attempts` + `payment_webhook_events` dedupe table; NetBanking enum/mapping decision (Section 3.3); paise/Decimal helpers. | **Risk:** Drift between `Booking.payments` balance math and `payment_attempts`. **Accept:** Uniqueness constraints prevent duplicate orders/webhook events; zero impact on `cancel_expired_unpaid_bookings` or offline `Payment` tests. |
| **4B.2** | **Dashboard Notifications & Review Flags Extension** | None (unblocked by Decisions #1/#5) | Migration expanding `dashboard_notifications` (`notification_type`, dropping booking-only uniqueness, `event_key`); offline/walk-in `mark_booking_no_show` review flag + `partially_paid_no_show_review` alert; `operationsApi.ts` + Operations notification panel UI. | **Risk:** Existing tests expecting 1-per-booking uniqueness or single type. **Accept:** Confirmed booking + offline partial no-show + late-payment alerts coexist per booking with strict `branch_manager` branch isolation. |
| **4B.3** | **Concrete Provider Adapter, Guest Payment Order, Verify & Webhook Routes** | **NOT DECIDED #1** & **#5** approved; 4B.1 complete | Provider SDK/REST adapter implementation; `POST .../payments/order`, `POST .../payments/verify`, `GET .../payments/status`, `POST /api/webhooks/payments/<provider>`; rate limiting; **Option A/B/C** late-payment handler + `late_payment_after_cancellation` notification. | **Risk:** Webhook/verify race, timeout double-charging, late capture reactivation bug, unauthenticated tampering. **Accept:** Automated tests prove `Booking -> Payment` vs. `Room -> Booking -> Payment` deadlock-free race safety, server-to-server capture verification, exact 100% INR enforcement, rejected tampered signatures, timeout reconciliation before retry, and cancelled bookings never reactivating. |
| **4C.1** | **Frontend Guest Payment Page (`/bookings/:ref/payment`) & Redirect/Checkout UX** | 4B.3 API live; **NOT DECIDED #1** (hosted vs embedded mode) | New routes in `App.tsx`; replace temporary handoff banner in `GuestBookingPage.tsx` with transition to dedicated payment route; `publicApi.ts` payment methods (`auth: false`, `X-Guest-Token`); checkout launcher & loading/retry states. | **Risk:** Token exposure in URLs/logs, duplicate click submission, `sessionStorage`-blocked redirect edge case. **Accept:** Token sent strictly in `X-Guest-Token`; guest can retry safely after verified failure or recover pending status on refresh without duplicate orders. |
| **4C.2** | **Payment Success, Failure, Pending, Confirmation & Recovery UI + End-to-End Tests** | 4C.1 complete | Dedicated confirmation route (`/bookings/:ref/confirmation`), distinct UI states for **Confirmed – Paid**, **Confirmed – Unpaid (Retry Available)**, **Verification Pending**, and **Cancelled / Late-Payment Investigation Guidance**; full unit, integration, and security regression tests. | **Risk:** Confusing pending/unverified checkout for paid confirmation. **Accept:** Confirmation displays Paid **only** when backend `payment_status === "paid"`; unpaid bookings show accurate 30-min check-in expiry notice; full suite (`npm test`, `typecheck`, `build`, `unittest`) passes cleanly. |

---

## 13. Risks, Dependencies & Acceptance Criteria Summary (**PROPOSED TECHNICAL DESIGN**)

### 13.1 Cross-Cutting Technical Risks
1. **In-Memory Fallback vs. Hosted Redirects:** If a guest's browser blocks `sessionStorage` and a hosted-redirect gateway leaves the SPA page, `inMemoryGuestTokens` (`guestTokenStorage.ts`) will not survive the cross-origin return navigation—making embedded checkout or clear session-cookie/storage UX guidance important during provider selection.
2. **Multi-Worker Rate Limiting:** `InMemorySlidingWindowLimiter` (`backend/app/services/rate_limiter.py`) is per-process; multi-worker production deployments must note per-worker variance or upgrade to a shared store (e.g., Redis) before high-concurrency load.
3. **Dev Database Pricing Guardrails:** `backend/seed_dev_inventory.py` keeps room and fallback category rates `NULL` (rejecting any manifest price fields so authoritative `BranchPricingRule` pricing is never overwritten). Both `compute_duration_and_pricing` and guest checkout order initiation must continue blocking zero/null/negative pricing so live test checkouts can only run against explicitly priced test fixtures.
4. **No Dependency Drift Until Decision #1:** Keep `backend/requirements.txt` and `frontend/package.json` free of provider SDKs until the gateway provider (**NOT DECIDED #1**) is formally chosen.

### 13.2 Architecture Sign-Off Acceptance Criteria for Entering Stage 5B.2C.4B
Before implementing any gateway code:
- All **NOT DECIDED** items required for the target slice (**#1** for gateway choice, **#5** for late-payment accounting/reconciliation) are formally resolved and documented.
- Every proposed public guest endpoint strictly enforces `X-Guest-Token` header scoping and `auth: false`, never exposes tokens in URLs/logs/UI, and never reuses staff JWT endpoints.
- Every state-mutating transaction preserves `Room -> Booking -> Payment -> payment_attempts` (or `Booking -> Payment -> payment_attempts` when `Room` is untouched) row lock ordering, executes zero gateway HTTP/SDK calls while holding database locks, preserves authoritative `Decimal` `compute_booking_balance` checks, and keeps `cancel_expired_unpaid_bookings` unpaid-only semantics intact.

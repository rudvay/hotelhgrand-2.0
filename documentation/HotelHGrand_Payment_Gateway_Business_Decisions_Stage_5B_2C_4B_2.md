# HotelHGrand — Payment Gateway Business Decision Resolution (Stage 5B.2C.4B.2)

**Document Status:** Business Decision Record (Stage 5B.2C.4B.2 Updated — Test-Mode Backend Implementation Authorized)
**Original Date:** 2026-12-11
**Updated Date:** 2026-12-12
**Stage:** 5B.2C.4B.2 — Payment Gateway Business Decision Resolution
**Authoritative References:**
- `documentation/HotelHGrand_Payment_Business_Rules_Stage_5B_2C_4A.md` (Stage 5B.2C.4A)
- `documentation/HotelHGrand_Payment_Gateway_Architecture_Stage_5B_2C_4B_1.md` (Stage 5B.2C.4B.1)
**Scope Type:** Formal Business Decision Record (Historical Decisions Preserved; Owner Razorpay Test-Mode Authorization Recorded)

---

## Governance Status Legend

| Label | Meaning |
| :--- | :--- |
| **APPROVED DECISION** | Directional business decision formally recorded in Stage 5B.2C.4B.2 (subject to any linked pending parameters or technical/commercial gates listed in Section 3). |
| **OWNER SELECTED (TEST MODE AUTHORIZED)** | Provider formally selected by the Owner for Stage 5B.2C.4B Test Mode implementation (`RAZORPAY_ENVIRONMENT=test`), strictly separate from final live-production commercial and onboarding sign-off. |
| **HISTORICAL CANDIDATE (UNAPPROVED)** | Prior vendor/provider candidate recorded in historical revisions; preserved for audit history. |
| **PRESERVED APPROVED RULE** | Previously ratified business rule or architectural safeguard from Stage 5B.2C.4A or Stage 5B.2C.4B.1 retained unchanged. |
| **UNRESOLVED / PENDING** | Open business, technical, or commercial item intentionally left undecided; engineering must **never** assume values or implement policy defaults. |

---

## Section 1 — Approved Business Decisions

### Decision 1 — Payment Gateway Provider (`OWNER SELECTED (TEST MODE AUTHORIZED)`)
- **Historical Record (2026-12-11 — Preserved):** On `2026-12-11`, **Paytm Payment Gateway** was recorded as a `SELECTED CANDIDATE (UNAPPROVED)` pending evaluation, without authorizing any implementation.
- **Owner Selection & Test-Mode Authorization (2026-12-12):** The HotelHGrand Owner formally selected **Razorpay** as the payment gateway provider and explicitly authorized resuming **Stage 5B.2C.4B** backend payment gateway implementation in **Test Mode only** (`RAZORPAY_ENVIRONMENT=test`).
- **Distinction Between Provider Selection, Test-Mode Technical Verification, and Live/Commercial Approval:**
  - **Authorized Now (Test Mode Backend Only):** Provider-independent `PaymentGatewayAdapter` architecture, `RazorpayAdapter` implementation against official Razorpay REST v1 & webhook specifications, mocked automated test verification, `payment_attempts` / `payment_webhook_events` schema & migrations, guest booking payment endpoints, webhook signature/idempotency handling, and strict Test Mode safeguards.
  - **Verified Technical Contract (Razorpay Official Documentation):**
    1. **Orders API (`POST /v1/orders` & `GET /v1/orders`) — Verified Docs (`create.md`, `fetch-all.md`, `test-s2s/orders.md` `ORD-05`, `retries-and-idempotency.md`, `payment-status-recovery.md`):**
       - HTTP Basic Auth (`key_id:key_secret`), integer `amount` in paise (`currency: "INR"`), `receipt` (`<= 40` ASCII chars holding `attempt_reference`), and `notes` metadata (`attempt_reference`, `booking_reference`).
       - **`GET /v1/orders` Query Parameters (`fetch-all.md`, updated Dec 4, 2026):** Official specification documents `authorized` (`0`/`1`), `receipt` (string), `from` (Unix timestamp), `to` (Unix timestamp), `count` (`1..100`, default `10`), `skip` (default `0`), and `expand[]` (`payments`, `payments.card`, `transfers`, `virtual_account`, `offers`).
       - **Receipt Uniqueness & Repeated `POST /v1/orders` Behavior:** Per `test-s2s/orders.md` (`ORD-05`) and `create.md`, Razorpay enforces `receipt` uniqueness **only** when `unique_receipt: true` is passed (returning HTTP `200` with the existing order on retry when supported by the merchant account) or when account-level receipt uniqueness is enabled (rejecting duplicate `receipt` creates with HTTP `400` `Order receipt should be unique.` + `metadata.order_id` or `Duplicate request. This request has already been processed.`, or concurrent `400` lock error). Without either flag, `POST /v1/orders` can create a second order with the same `receipt` (as illustrated by `fetch-all.md`'s example).
       - **Safe Timeout Recovery:** HotelHGrand **never** blindly repeats `POST /v1/orders` on timeout. Instead, on `create_order` timeout/5xx, the attempt transitions to `reconciling` (`pending_lookup`) and reconciles read-only via **`GET /v1/orders?receipt={attempt_reference}&count=100`** (with exact client-side `receipt`, `amount_paise`, and `INR` invariant checks, bounded pagination, and **`manual_review_required`** escalation if `>= 2` matches, saturated `>= 100` unfiltered pages, or `status == 'paid'` without verified captured payment occurs) plus **`GET /v1/orders/{order_id}/payments`** (`RAZORPAY_USE_UNIQUE_RECEIPT` defaults to `false` to prevent `extra_field_sent` on standard accounts, while HTTP `400` duplicate-receipt rejections automatically trigger read-only recovery via `metadata.order_id` or `GET /v1/orders?receipt=...`).
    2. **Capture Verification (`GET /v1/orders/{order_id}/payments` & `GET /v1/payments/{payment_id}`):** Checkout signature verification (`HMAC-SHA256(key_secret, f"{razorpay_order_id}|{razorpay_payment_id}")`) is combined with authoritative capture confirmation (`status == "captured"` and `captured is True`, exact INR `amount_paise` match). `"authorized"` payments with `captured == False` never count as paid.
    3. **Signed Webhooks (`X-Razorpay-Signature`, `X-Razorpay-Event-Id`):** HMAC-SHA256 verified strictly against raw HTTP request bytes using `RAZORPAY_WEBHOOK_SECRET`, deduplicated via `(provider, provider_event_id)`, and correlated via `gateway_order_id`, `notes.attempt_reference`, or `order.receipt`.
  - **Pending Gates Required Before Any Live Mode / Real-Money Activation:**
    1. End-to-end staging validation with Owner-provisioned Razorpay Test Mode keys (`rzp_test_...`) and webhook secret.
    2. Commercial onboarding, Indian hospitality MCC KYC, settlement T+N payout verification, and final fee/pricing sign-off with Razorpay.
    3. Explicit Owner approval to transition configuration from `RAZORPAY_ENVIRONMENT=test` to live mode (`RAZORPAY_LIVE_MODE_APPROVED=true`).

### Decision 2 — Cancellation of Fully Paid Online Bookings (`APPROVED DECISION`)
- **Customers cannot directly cancel fully paid online bookings through the website.**
- **Customers must contact hotel staff** to request cancellation of a paid booking.
- **Authorized staff review the cancellation request and process the cancellation** (preserving the booking cancellation workflow in staff endpoints where cancellation updates booking status to `cancelled` and preserves all successful payment records).
- **Staff review refund eligibility and manually process any eligible refund.**
- **Do not introduce automatic refunds.**
- **Preserve the existing backend restriction** (`execute_locked_booking_cancellation(..., block_if_paid=True)`) that blocks customer self-service cancellation of paid bookings (`409 payment_refund_required`).
- **Do not change cancellation permissions** for unpaid bookings or other booking statuses unless already explicitly defined elsewhere in the document.

### Decision 3 — Cancellation Charges and Penalties (`APPROVED DECISION` + Configurable Policy Pending)
- Cancellation charges and penalty rules **must be configurable** (never hardcoded).
- Cancellation charges remain **disabled by default** until a formal cancellation fee and eligibility policy is approved.
- **Do not assume** fixed or percentage-based penalties.
- **Do not assume** refund eligibility rules or calculated refund amounts.

### Decision 4 — Offline Partial-Payment Deadline (`UNRESOLVED / PENDING`)
- The offline partial-payment deadline **remains undecided**.
- This policy applies strictly to **reception-created / offline bookings** (`booking_source IN ('offline', 'walk_in')`) with partial payments.
- **Do not** apply online guest booking payment rules to offline bookings.
- **Do not** introduce automatic cancellation for offline partially paid bookings without an approved business policy (preserving the existing behavior where `cancel_expired_unpaid_bookings` skips bookings with `paid_amount > 0`).

**Explicit Channel Distinction (`PRESERVED APPROVED RULE` + `APPROVED DECISION`):**
- **Online guest bookings (`booking_source = 'online'`):** Must pay **100% of the booking total** online during the booking process. No offline payment option and no **Pay at Property** option are permitted for online bookings.
- **Offline / reception bookings (`booking_source IN ('offline', 'walk_in')`):** May accept manual property payments using **`cash`**, **`upi`**, **`card`**, **`bank_transfer`**, and **`wallet`** (including partial and multiple collections).

### Decision 5 — Late Verified Gateway Payment After Cancellation (`APPROVED DECISION`)
If a verified successful gateway capture arrives for an online booking whose status is already **`cancelled`**:
1. **Keep the booking `cancelled`** — never automatically reactivate or re-confirm the cancelled booking.
2. **Preserve** the successful payment record and gateway transaction history cleanly.
3. **Mark the payment for `late_payment_review`** so it is unambiguously surfaced as an unapplied/post-cancellation receipt requiring investigation.
4. **Notify the relevant branch manager through the dashboard** (branch-scoped visibility + owner access).
5. **Require authorized staff to investigate** the flagged late payment and determine the appropriate financial resolution manually.
6. **Never** automatically reactivate the booking and **never** automatically issue a refund.

*(Stage 5B.2C.4B Technical Implementation Note: Uses segregated post-cancellation flagging on `Payment` (`post_cancellation=True`, `requires_investigation=True`, `investigation_status='late_payment_review'`), keeps `compute_booking_balance` and `/api/payments/summary` earned revenue isolated from post-cancellation receipts, surfaces `late_payment_review` cleanly, and notifies staff via `late_payment_after_cancellation` while leaving refund eligibility/fee policies strictly unresolved and manual.)*

### Decision 6 — Additional Approval for Refunds (`APPROVED DECISION` + Threshold Pending)
- Refunds **at or below** a configurable INR threshold may be processed directly by authorized staff.
- Refunds **above** that configured threshold **require branch-manager approval**.
- The actual threshold monetary value **remains undecided** (must not be assumed or hardcoded).
- Enforce role-based access permissions (RBAC + branch isolation) and retain full **approval history** for auditability.
- Detailed multi-step refund approval and **owner-override workflow** details (if applicable) remain undecided pending policy sign-off (Section 3, Item 8).

### Decision 7 — Online Payment Retries (`APPROVED DECISION` — Stage 5B.2C.4C.2 Policy Approved 2026-12-12)
- **Historical Record (2026-12-11 / Early Stage 5B.2C.4B — Preserved):** Earlier revisions recorded maximum retry count and retry deadline as configurable with undecided numeric values (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None`, `ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = None`), failing retries safely while unset.
- **Approved Online Payment Retry Policy (2026-12-12 — Supersedes Unresolved Retry Settings):**
  - **Retry deadline:** Scheduled check-in + 30 minutes (`booking.check_in_at + 30 minutes`), independently configured via `ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = 30`.
  - **Maximum retry count:** **Unlimited** (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None` represents the explicitly approved unlimited retry policy, not missing configuration).
  - **Strict independence:** The retry deadline is independently configured and must **never** be derived from `UNPAID_BOOKING_GRACE_MINUTES` (and vice versa).
  - **Hard cutoff & server authority:** Retries after a definitively failed attempt (`attempt_status = 'failed'`) are permitted only while `booking.status == 'confirmed'`, `outstanding_balance > 0`, and `now <= booking.check_in_at + 30 minutes`. Requests after the deadline are authoritatively rejected by the backend (`409 payment_retry_deadline_exceeded`).
  - **Unresolved attempt protection:** **Never** create a new order while a prior attempt is `initiating`, `pending`, or `reconciling` (or otherwise has unresolved gateway verification). Ambiguous timeouts must be reconciled with Razorpay (via read-only order/payment lookup) before creating another independent order.
  - **Status integrity:** **Never** treat a `pending`, `reconciling`, or `failed` transaction as a successful payment.

### Decision 8 — Staff-Entered Offline Payments (`APPROVED DECISION`)
- Authorized reception/staff users may **independently record offline payments**.
- **No additional manager approval is required** for each individual offline payment recorded by authorized staff.
- Supported payment methods: **`cash`**, **`upi`**, **`card`**, **`bank_transfer`**, and **`wallet`**.
- Enforce role-based and branch-level permissions (`authorize_branch_access` / branch scoping) across all recording and audit operations.
- Retain complete payment history and audit logs.

---

## Section 2 — Previously Approved Rules to Preserve (`PRESERVED APPROVED RULE`)

All rules and architectural invariants established in Stage 5B.2C.4A and Stage 5B.2C.4B.1 remain unchanged and binding:

1. **Full Online Payment:** Online guest bookings require **100% payment** during the booking process (no online partial payments).
2. **No Pay at Property:** Online bookings must not offer Pay at Property or Pay on Arrival options.
3. **Auto-Confirmation Into Payment Workflow:** Online bookings are automatically confirmed (`status = 'confirmed'`) when the requested room and time slot are available and validated, entering the payment workflow (`Confirmed – Unpaid`) without manager approval and without marking the booking paid upon confirmation alone.
4. **30-Minute Unpaid Auto-Cancellation:** Completely unpaid online bookings (`paid_amount == 0` and no `completed`/`partially_refunded` payment) are automatically cancelled **30 minutes after scheduled check-in**, releasing the room slot.
5. **Configurable Grace Period:** The 30-minute post-check-in grace period (`UNPAID_BOOKING_GRACE_MINUTES = 30`) must remain configurable.
6. **Non-Successful Status Isolation:** `pending` and `failed` transactions never count as successful payments, never reduce `outstanding_balance`, and never block the 30-minute unpaid auto-cancellation rule.
7. **Offline Partial-Payment No-Show Review:** Offline bookings with partial payment that become `no_show` require manager review and dashboard notification; never automatically refund, forfeit, or cancel them under an assumed policy, and preserve all payment records.
8. **Guest Token Secrecy:** Guest authentication tokens (`X-Guest-Token`) must never appear in URLs, query parameters, browser history, application logs, or rendered UI.
9. **Database Lock Hierarchy:** Preserve `Room -> Booking -> Payment -> payment_attempts` locking wherever `Room` is involved, and `Booking -> Payment -> payment_attempts` when `Room` is untouched.
10. **Lock-Free Gateway I/O:** **Never** execute external payment gateway HTTP/SDK calls while holding database row locks (strictly use Two-Phase Transaction A -> Lock-Free External Call -> Transaction B).
11. **Lookup vs. Order-Retry Separation:** Preserve strict separation between **read-only payment/order status lookup** (`fetch_order_or_payment_status(attempt_reference=..., gateway_order_id=..., gateway_payment_id=...)`, which must never create a new order) and **idempotent order-creation replay** (`create_order(...)` using exact original parameters + `idempotency_key`, permitted only when the provider guarantees no duplicate independent order is created).

---

## Section 3 — Remaining Unresolved Matters (`UNRESOLVED / PENDING`)

No unresolved item below may be silently decided or approximated with placeholder defaults in code:

| # | Unresolved Matter | Classification | Impact / Dependency Notes |
| :-: | :--- | :--- | :--- |
| **1** | **Offline partial-payment deadline** | **Business decision pending** | Determines whether offline/reception bookings with partial deposits stay open indefinitely until arrival/`no_show` or require settlement by a separate deadline. |
| **2** | **Actual refund-approval threshold** | **Business decision pending** | Exact INR monetary ceiling at/below which authorized staff may process manual refunds directly vs. above which branch-manager approval is required (Decision 6). |
| **3** | **Cancellation and refund eligibility policy** | **Business decision pending** | Defines conditions/time windows under which cancelled fully paid online or offline bookings qualify for full, partial, or zero refund (Decisions 2 & 3). |
| **4** | **Cancellation penalties and charges** | **Business decision pending** | Defines configurable fee/deduction formulas once enabled; remains **disabled by default** until approved (Decision 3). |
| **5** | **Online retry count and retry deadline values** | **Resolved (`2026-12-12`, Stage 5B.2C.4C.2)** | Previously pending on `2026-12-11` / Stage 5B.2C.4B; superseded on `2026-12-12` by approved Decision 7: retries permitted until `booking.check_in_at + 30 minutes` (`ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = 30`, independently configured from `UNPAID_BOOKING_GRACE_MINUTES`) with unlimited retry count (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None` treated as explicitly unlimited). |
| **6** | **Razorpay staging E2E & gateway refund API scope** | **Technical / staging verification pending** | Official Razorpay REST v1 order, payment verification, receipt timeout lookup, and webhook contracts are verified for Test Mode implementation; live test-key E2E run against Razorpay sandbox and optional future staff-triggered gateway refund API integration remain pending (Decision 1). *(Historical note: prior Paytm Item 6 superseded by Owner selection of Razorpay on 2026-12-12.)* |
| **7** | **Razorpay merchant onboarding, settlement terms, and final pricing** | **Commercial verification pending** | Must confirm Indian hospitality MCC onboarding, KYC/documentation, payout settlement T+N terms, MDR/UPI fees, and live contractual approval before live mode activation (Decision 1). *(Historical note: prior Paytm Item 7 superseded by Owner selection of Razorpay on 2026-12-12.)* |
| **8** | **Detailed refund approval and owner-override workflow (if applicable)** | **Business decision pending** | Defines maker-checker workflow states, escalation rules, and whether/when an `owner` can override a `branch_manager` approval gate above the Decision 6 threshold. |

---

## Section 4 — Implementation Readiness

1. **Test-Mode Backend Authorized (`2026-12-12`):** Owner selection of Razorpay authorizes implementing the Stage 5B.2C.4B **Test Mode backend integration** (`RAZORPAY_ENVIRONMENT=test`) with provider-agnostic gateway abstraction, `payment_attempts` / `payment_webhook_events` migrations, guest payment endpoints, webhook verification, and mocked automated tests.
2. **Live Production Activation Not Authorized:** Commercial onboarding (Section 3, Item 7), end-to-end staging tests with live/sandbox merchant keys (Section 3, Item 6), and explicit Owner sign-off remain mandatory before activating real-money live processing (`RAZORPAY_ENVIRONMENT=live`).
3. **No Implementation With Remaining Assumed Policy Values:** Decisions that still depend on unresolved financial policies or numeric parameters—including cancellation eligibility, cancellation fees/penalties, offline partial-payment deadlines, refund-approval thresholds, and owner-override rules—**must not be implemented using guessed or hardcoded values**. Online retry eligibility uses the formally approved `2026-12-12` Decision 7 policy (`booking.check_in_at + 30 minutes` independently configured, unlimited retry count).
4. **Architecture Alignment Required:** All technical implementation adheres strictly to the approved Stage 5B.2C.4B.1 technical architecture (`documentation/HotelHGrand_Payment_Gateway_Architecture_Stage_5B_2C_4B_1.md`).
5. **Automated Refunds Prohibited:** All refunds remain manual staff-initiated operations only.

---

## Section 5 — Verification Checklist

| Verification Item | Verified Status | Notes |
| :--- | :---: | :--- |
| **Consistency with Stage 5B.2C.4A (`HotelHGrand_Payment_Business_Rules_Stage_5B_2C_4A.md`)** | **Verified** | Preserves 100% online payment, no Pay at Property, auto-confirmation into `Confirmed – Unpaid`, configurable 30-min unpaid cancellation, manual staff-only refunds, `late_payment_review` keeping cancelled bookings cancelled, and offline partial-payment rules (`cash`, `upi`, `card`, `bank_transfer`, `wallet`). |
| **Paid Online Cancellation Restriction Preserved** | **Verified** | Customers cannot directly cancel fully paid online bookings through the website (`block_if_paid=True` preserved); staff-assisted cancellation and manual refund eligibility review remain available without auto-refunds. |
| **Retry Policy Independence Verified** | **Verified (`2026-12-12`)** | Decision 7 approved (`2026-12-12`): retry deadline is `booking.check_in_at + 30 minutes` (`ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = 30`, independently configured and never derived from `UNPAID_BOOKING_GRACE_MINUTES`) with unlimited retry count (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None`). |
| **Consistency with Stage 5B.2C.4B.1 (`HotelHGrand_Payment_Gateway_Architecture_Stage_5B_2C_4B_1.md`)** | **Verified** | Preserves `attempt_reference`, read-only lookup vs. idempotent replay separation, two-phase lock-free gateway I/O, `Room -> Booking -> Payment -> payment_attempts` / `Booking -> Payment -> payment_attempts` lock hierarchy, `X-Guest-Token` boundaries, dashboard notification extensibility, and `Payment` method auditability. |
| **All Eight Decisions Accurately Represented** | **Verified** | Decisions 1 through 8 match approved directions completely, recording Owner selection of Razorpay (`2026-12-12`), Stage 5B.2C.4C.2 retry policy approval (`2026-12-12`), and preserving prior historical records (`2026-12-11`). |
| **Unresolved Matters Remain Explicitly Unresolved** | **Verified** | Remaining unresolved business, technical, and commercial items in Section 3 contain zero invented figures or defaults, while resolved Item 5 (`2026-12-12`) preserves history transparently. |
| **No New Business Rules Invented** | **Verified** | Zero unauthorized fees, deadlines, thresholds, or automated refund rules added. |
| **Documentation Scope History Preserved** | **Verified** | Historical `2026-12-11` decision record entries preserved and updated incrementally on `2026-12-12` alongside authorized Stage 5B.2C.4B test-mode backend integration. |

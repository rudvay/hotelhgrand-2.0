# HotelHGrand — Payment Business Rules & Workflow Specification (Stage 5B.2C.4A)

**Document Status:** Approved Business Rules (Stage 5B.2C.4A)
**Date:** 2026-12-11
**Stage:** 5B.2C.4A — Payment Business Rules Documentation
**Preceding Audit:** Stage 5B.2C.4 Payment Architecture Audit
**Scope Type:** Business Rules & Functional Alignment Specification (Documentation Only)

---

## Governance Tag Legend

Throughout this document, every requirement or behavior is explicitly labeled with one of four governance tags so engineering and operations teams can distinguish policy from live code and pending decisions:

| Tag | Meaning |
| :--- | :--- |
| **APPROVED RULE** | Confirmed business rule ratified in Stage 5B.2C.4A; authoritative for upcoming implementation stages. |
| **EXISTING SYSTEM BEHAVIOR** | Behavior already implemented and verified in the current HotelHGrand backend/frontend codebase. |
| **PROPOSED FUTURE REQUIREMENT** | Required system behavior derived from Approved Rules that does not yet exist in code and must be designed/built in subsequent stages (e.g., Stage 5B.2C.4B+). |
| **NOT DECIDED** | Open business policy question intentionally left unresolved; engineering must **not** assume or hardcode an answer. |

---

## 1. Purpose & Scope

### 1.1 Purpose
This document defines the formal business rules governing **online guest booking payments**, **offline reception payments**, **payment retries**, **unpaid cancellation lifecycles**, **late gateway payments after cancellation**, **partially paid no-shows**, **refund responsibilities**, and **branch-manager audit notifications** for HotelHGrand.

### 1.2 In Scope
- Public website guest booking payment rules (`booking_source = 'online'`, unauthenticated guest-token flow).
- Reception, walk-in, and offline booking payment rules (`booking_source IN ('offline', 'walk_in')`).
- Relationship between booking lifecycle states (`confirmed`, `checked_in`, `checked_out`, `cancelled`, `no_show`) and payment ledger states (`pending`, `completed`, `failed`, `refunded`, `partially_refunded`).
- Existing technical constraints and invariants verified during Stage 5B.2C.4.
- Explicit identification of unresolved business decisions (**NOT DECIDED**).

### 1.3 Out of Scope (Stage 5B.2C.4A)
- Selecting or integrating a specific payment gateway SDK or provider.
- Modifying database schemas, migrations, backend routes, or frontend components.
- Defining cancellation penalty formulas or automated refund policies where marked **NOT DECIDED**.

---

## 2. Executive Summary of Approved Decisions

| Area | Approved Rule Summary | Status |
| :--- | :--- | :--- |
| **A. Online Guest Payments** | Customers booking via the public website must pay **100% of the booking total online**. **Pay at Property** and **online partial payments** are prohibited. | **APPROVED RULE** |
| **A. Online Confirmation vs. Paid State** | Public bookings are **automatically confirmed** when availability and validation pass, without manager approval. Confirmation does **not** mark the booking paid; the booking becomes **Paid** only upon verified gateway payment confirmation. | **APPROVED RULE** |
| **A. Online Retries & Auto-Cancel** | Failed online payment attempts allow customer retries while the booking stays **Confirmed – Unpaid**. Completely unpaid bookings are automatically cancelled **30 minutes after scheduled check-in**, releasing the room slot. | **APPROVED RULE** |
| **B. Offline / Reception Payments** | Offline/walk-in guests pay manually at the property (`cash`, `upi`, `card`, `bank_transfer`, `wallet`). Staff records payments in HotelHGrand; managers audit them. **Partial and multiple payments** are allowed offline. | **APPROVED RULE** |
| **C. Late Online Payment After Cancellation** | If the gateway verifies payment after the booking was auto-cancelled, **keep the booking cancelled**, preserve the verified gateway payment record, **flag it for staff investigation**, **notify the branch manager**, and **refund manually via staff**. | **APPROVED RULE** |
| **D. Offline Partially Paid No-Show** | Preserve payment records, **flag the booking for manager review**, and **notify the branch manager**. Never auto-cancel, auto-refund, or auto-forfeit partial payments without policy. | **APPROVED RULE** |
| **E. Refunds** | Refunds are handled **manually by authorized staff** using existing payment/refund workflows. **No automatic customer refunds** are permitted. | **APPROVED RULE** |

---

## 3. Online Booking Payment Workflow (**APPROVED RULE** + **EXISTING SYSTEM BEHAVIOR**)

### 3.1 Mandatory Rules for Public Website Bookings (`booking_source = 'online'`)
1. **Full Online Payment Required (**APPROVED RULE**):** Customers booking on the public website must pay the full booking amount online (`total_amount`).
2. **No Pay at Property (**APPROVED RULE**):** Public website checkout must not offer a "Pay at Property" or "Pay Later on Arrival" completion option.
3. **No Partial Online Payment (**APPROVED RULE**):** Guests cannot submit partial payments or split deposits online. Online payment requests must validate for the exact full booking balance (`outstanding_balance`).
4. **Automatic Booking Confirmation (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** When public availability, pricing, occupancy, and guest validation succeed in `POST /api/public/bookings`, the backend automatically creates the booking with `status = 'confirmed'` and generates a branch-scoped dashboard notification (`guest_booking_confirmed`). No prior manager approval is required.
5. **Confirmation Does Not Imply Payment (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** Creating or confirming a booking must **never** auto-create a `Payment` record or mark `payment_status = 'paid'`. A newly confirmed guest booking enters the `Confirmed – Unpaid` state (`booking.status = 'confirmed'`, `payment_status = 'unpaid'`).
6. **Verified Payment Transition (**APPROVED RULE**):** A booking transitions to **Paid** (`payment_status = 'paid'`, `outstanding_balance == 0`) **only** after authoritative payment verification from the payment gateway (never solely from client-side redirects, callback parameters, or unverified UI claims).
7. **Booking-Scoped Access Security (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED FUTURE REQUIREMENT**):** Existing guest-token functionality (`X-Guest-Token`, stored in `sessionStorage` with an in-memory fallback and never placed in URLs, query parameters, or logs) currently supports booking-scoped guest booking retrieval and self-cancellation (`GET /api/public/bookings/<booking_reference>`, `PATCH /api/public/bookings/<booking_reference>/cancel`). Dedicated guest payment initiation and verification endpoints do **not** yet exist and are **PROPOSED FUTURE REQUIREMENTS**; when implemented, all public guest payment endpoints must preserve this `X-Guest-Token` header authorization boundary without exposing tokens in URLs or attaching staff JWT credentials.

### 3.2 Online Booking Payment Flow

```mermaid
flowchart TD
    A["Public Guest Selects Room and Dates"] --> B["Live Availability and Price > 0 Verified"]
    B --> C["POST /api/public/bookings Creates Confirmed Booking (status = confirmed)"]
    C --> D["Dashboard Notification Created (guest_booking_confirmed)"]
    C --> E["Booking State: Confirmed - Unpaid"]
    E --> F["Customer Initiates Full Online Payment (100% of total_amount)"]
    F --> G{"Gateway Payment Outcome?"}
    G -->|"Verified Success (Before Auto-Cancel)"| H["Payment Recorded as completed; Booking payment_status = paid"]
    H --> I["Customer Ready for Property Check-In"]
    G -->|"Verified Success (After Auto-Cancel Cutoff)"| J["Late Payment After Cancellation Workflow (Section 7)"]
    G -->|"Verified Failed"| K["Record Failed Attempt (status = failed); Allow Retry"]
    G -->|"Pending or Ambiguous Timeout"| N["Keep Booking Unpaid; Reconcile Prior Attempt with Gateway Before Retrying"]
    N -->|"Reconciled Outcome Known"| G
    N -->|"Unresolved at Cutoff"| L
    K --> L{"Before check_in_at + 30 min Cutoff?"}
    L -->|"Yes"| E
    L -->|"No (30-Min Grace Expired While Unpaid)"| M["Auto-Cancel Job Sets status = cancelled; Slot Released"]
```

---

## 4. Offline & Reception Booking Payment Workflow (**APPROVED RULE** + **EXISTING SYSTEM BEHAVIOR**)

### 4.1 Rules for Walk-In & Desk Bookings (`booking_source IN ('offline', 'walk_in')`)
1. **Manual On-Property Collection (**APPROVED RULE**):** Customers booking at reception or as walk-ins pay manually at the hotel property.
2. **Staff Recording & Manager Auditing (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** Authorized staff (`owner` or branch-scoped `branch_manager`) records each payment in HotelHGrand via the operations payment panel (`POST /api/payments`, `PATCH /api/payments/<id>/status`). Branch managers and owners review and audit payment ledgers via `GET /api/payments` and `GET /api/payments/summary`. Whether staff-entered payments require an additional manager-approval workflow beyond existing recording, authorization, monitoring, and audit controls remains **NOT DECIDED** (Section 12, Item 8).
3. **Accepted Offline Payment Methods (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** Reception bookings support the five system-validated payment methods defined in `backend/app/models/payment.py`:
   - `cash`
   - `upi`
   - `card`
   - `bank_transfer`
   - `wallet`
4. **Partial & Multiple Payments Permitted (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):**
   - Multiple payments may be recorded against a single offline/reception booking.
   - Each individual collection may cover part of or the entire remaining balance (`0 < amount <= outstanding_balance`).
   - Overpayment above `outstanding_balance` is rejected (`409 overpayment`).
   - The booking displays an accurate remaining balance (`booking_total - net_paid`) until `outstanding_balance == 0`.
5. **Pre-Settlement Lifecycle Rules (**EXISTING SYSTEM BEHAVIOR**):**
   - Booking balance calculations (`compute_booking_balance`) remain authoritative across all payment, settlement, and refund steps.
   - Staff cannot record new `completed` payments or complete `pending` payments against `cancelled` or `no_show` bookings under existing `DISALLOWED_BOOKING_PAYMENT_STATUSES` constraints.

### 4.2 Offline / Reception Payment Flow

```mermaid
flowchart TD
    A["Walk-In or Offline Booking Created at Desk"] --> B["Guest Pays Manually at Property"]
    B --> C["Staff Selects Method (cash, upi, card, bank_transfer, wallet)"]
    C --> D["Staff Records Payment Amount via POST /api/payments"]
    D --> E{"Amount <= Outstanding Balance?"}
    E -->|"No"| F["Rejected (409 overpayment); Staff Corrects Amount"]
    E -->|"Yes"| G["Payment Ledger Updated; compute_booking_balance Recalculates"]
    G --> H{"Outstanding Balance == 0?"}
    H -->|"Yes"| I["Booking Fully Paid (payment_status = paid)"]
    H -->|"No (Partial Paid > 0)"| J["Remaining Balance Shown as Outstanding"]
    J --> K{"Additional Payment Received?"}
    K -->|"Yes"| B
    K -->|"No and Guest Does Not Arrive"| L["Partially Paid No-Show Workflow (Section 8)"]
```

---

## 5. Online Payment Retry Workflow (**APPROVED RULE** + **PROPOSED FUTURE REQUIREMENT**)

1. **Failed Attempts Do Not Cancel Immediately (**APPROVED RULE**):** When an online payment attempt is verified by the gateway as failed (bank decline, gateway failure confirmation, or user cancellation prior to completion), the booking must **not** be cancelled automatically as a result of the failure.
2. **State During Retries (**APPROVED RULE**):** Between the initial booking confirmation and either a verified successful payment or the 30-minute post-check-in cutoff, the booking remains in **Confirmed – Unpaid** (`booking.status = 'confirmed'`, `payment_status = 'unpaid'`).
3. **Retry Deadline & Retry Count Policy (**APPROVED RULE** — Reconciled `2026-12-12`, Stage 5B.2C.4C.2):**
   - *(Historical 2026-12-11 note preserved)*: As of Stage 5B.2C.4A, no separate retry deadline or retry-count cap had been ratified beyond unpaid booking auto-cancellation (`NOT DECIDED`, Section 12, Item 7), and early Stage 5B.2C.4B left retry settings unconfigured pending formal approval.
   - *(Approved Policy, 2026-12-12)*: **Online payment retries are permitted until scheduled check-in + 30 minutes (`booking.check_in_at + 30 minutes`) with unlimited retry count (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None` treated as explicitly unlimited).** The retry deadline (`ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = 30`) is independently configured from `UNPAID_BOOKING_GRACE_MINUTES` (never derived from it), and no retry is permitted after the deadline.
4. **Ambiguous Network Timeouts & Duplicate-Charge Prevention (**PROPOSED FUTURE REQUIREMENT**):**
   - An ambiguous network timeout, dropped connection, or unknown gateway response must **not** be assumed to be a failed payment.
   - Before creating a new gateway payment attempt on retry, the backend must reconcile or verify the outcome of the previous payment attempt with the payment gateway under row locks (`Room -> Booking -> Payment`) to prevent duplicate successful charges.
   - A booking must **never** be marked `paid` based on client-side redirects, callback query parameters, or unverified client claims; authoritative gateway verification is mandatory.
5. **Pending Gateway Transactions (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED FUTURE REQUIREMENT**):**
   - A `pending` gateway transaction is **not** a successful payment (`completed`).
   - A `pending` transaction alone must **not** mark the booking `paid` and must **not** prevent the existing completely-unpaid cancellation rule (`cancel_expired_unpaid_bookings`) from cancelling the booking at `check_in_at + 30 minutes`.
   - If a `pending` or previously ambiguous gateway transaction subsequently settles as a **verified successful** payment, it must be processed according to its actual verified outcome and current booking state—including applying the **Late Online Payment After Cancellation** rules (Section 7) whenever the booking is already `cancelled`.
6. **Retry Preconditions & Ledger Visibility (**EXISTING SYSTEM BEHAVIOR** + **PROPOSED FUTURE REQUIREMENT**):**
   - Future retry endpoints (`X-Guest-Token`-scoped) must re-verify under booking row lock (`Room -> Booking -> Payment`) that `booking.status == 'confirmed'`, `outstanding_balance > 0`, and no prior attempt succeeded upon gateway reconciliation before creating another payment order.
   - Verified failed gateway attempts (`status = 'failed'`) remain excluded from `SUCCESSFUL_PAYMENT_STATUSES` and never reduce `outstanding_balance`, preserving an auditable history without distorting financial balances.

---

## 6. Unpaid Cancellation Lifecycle (30-Minute Check-In Grace) (**APPROVED RULE** + **EXISTING SYSTEM BEHAVIOR**)

1. **Trigger Condition (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** Any `confirmed` booking whose `paid_amount == 0` (and which has no `completed` or `partially_refunded` payment with `amount > 0`) becomes eligible for automatic cancellation once:
   - `current_utc_time >= check_in_at + 30 minutes` (`UNPAID_BOOKING_GRACE_MINUTES = 30`, executed by `cancel_expired_unpaid_bookings` / `flask cancel-expired-unpaid-bookings`).
   - Pending (`status = 'pending'`) or failed (`status = 'failed'`) gateway transactions do **not** contribute to `paid_amount` and therefore do **not** block automatic cancellation under this rule.
2. **Atomic Evaluation & Slot Release (**EXISTING SYSTEM BEHAVIOR**):**
   - Candidate expiry acquires locks in strict `Room -> Booking -> Payment` order so concurrent payment verifications, desk check-ins, or expiry runs serialize safely.
   - Cancelled bookings transition to `status = 'cancelled'` with an audit reason recording the 30-minute grace expiration.
   - Because `cancelled` bookings are excluded from overlapping availability checks, the room slot becomes immediately available for subsequent bookings. Room operational status (`available`, `occupied`, `maintenance`) is never overwritten by the job.
3. **Protection for Paid & Partially Paid Bookings (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):**
   - Online fully paid bookings (`paid_amount > 0`) are never touched by the auto-cancellation job.
   - Offline partially paid bookings (`paid_amount > 0` or any `completed` / `partially_refunded` payment) are explicitly skipped by `cancel_expired_unpaid_bookings` (`skipped_paid_count`).
4. **No Separate Booking-Creation Expiry Assumed (**APPROVED RULE** / **NOT DECIDED**):**
   - Online bookings created in advance remain `Confirmed – Unpaid` until either paid online or cancelled at `check_in_at + 30 minutes`; no deadline measured from booking creation has been approved, and any separate payment retry deadline or retry-count limit remains **NOT DECIDED** (Section 12, Item 7).

---

## 7. Late Online Payment After Cancellation (**APPROVED RULE** + **PROPOSED FUTURE REQUIREMENT**)

### 7.1 Scenario Definition
A customer initiates an online payment near the `check_in_at + 30 minutes` cutoff (or via an asynchronous gateway callback/webhook), and the payment gateway settles/verifies the charge **after** `cancel_expired_unpaid_bookings` (or an explicit cancellation) has already set `booking.status = 'cancelled'`.

### 7.2 Mandatory Business Rules (**APPROVED RULE**)
When a verified successful gateway payment arrives for a booking that is already `cancelled`:
1. **Keep Booking Cancelled:** The booking **must remain `cancelled`**. The system must **never** automatically reactivate or re-confirm a cancelled booking, because the room slot may already have been booked by another guest or removed from availability.
2. **Preserve Successful Payment Record:** The gateway payment transaction (`transaction_reference`, amount, timestamp, currency, gateway metadata) **must be preserved** cleanly in HotelHGrand so money received from the customer is never lost from financial records.
3. **Flag Payment for Staff Investigation:** The recorded late payment must be explicitly flagged as requiring staff investigation (unapplied / post-cancellation receipt).
4. **Notify Relevant Branch Manager:** The branch manager of the booking's `branch_id` (and owners viewing that branch) must receive an in-dashboard alert linking the cancelled booking and flagged payment.
5. **Manual Staff Refund / Resolution:** Authorized staff handles customer communication and refund manually. The system must **not** trigger an automatic gateway refund.

### 7.3 Late Online Payment Reconciliation Flow

```mermaid
flowchart TD
    A["Gateway Confirms Verified Payment"] --> B["Backend Locks Booking (Room -> Booking -> Payment)"]
    B --> C{"Is Booking Still confirmed?"}
    C -->|"Yes"| D["Record Payment as completed; Booking Becomes Paid"]
    C -->|"No (status == cancelled)"| E["Keep booking.status = cancelled (NEVER Reactivate)"]
    E --> F["Persist Verified Gateway Payment Record with Investigation Flag"]
    F --> G["Create Branch-Scoped Dashboard Alert for Branch Manager"]
    G --> H["Authorized Staff Reviews Cancelled Booking and Flagged Payment"]
    H --> I["Staff Executes Manual Refund / Resolution (No Auto-Refund)"]
```

### 7.4 Critical Implementation Constraint Note (**EXISTING SYSTEM BEHAVIOR** vs. **PROPOSED FUTURE REQUIREMENT**)
- Under **existing** `backend/app/routes/payments.py`, `DISALLOWED_BOOKING_PAYMENT_STATUSES = ("cancelled", "no_show")` rejects `POST /api/payments` and `PATCH /api/payments/<id>/status` (`-> completed`) with HTTP `409 invalid_booking_status` when `booking.status == 'cancelled'`.
- Therefore, implementing Section 7 in Stage 5B.2C.4B **cannot** reuse standard staff `create_payment` validation unmodified; it will require an explicit reconciliation design (and a business answer to **NOT DECIDED #5**) so late verified gateway payments are durably persisted and flagged without falsely marking cancelled bookings active or distorting normal revenue reports.

---

## 8. Offline Partial-Payment & No-Show Manager Review Workflow (**APPROVED RULE** + **PROPOSED FUTURE REQUIREMENT**)

### 8.1 Business Rules for Partially Paid Offline Bookings
1. **No Automatic Cancellation at 30 Minutes (**APPROVED RULE** / **EXISTING SYSTEM BEHAVIOR**):** Because `cancel_expired_unpaid_bookings` skips any booking with `paid_amount > 0`, a partially paid offline booking remains in `confirmed` status past `check_in_at + 30 minutes` until staff checks the guest in, marks `no_show`, or cancels it manually.
2. **Partially Paid No-Show Handling (**APPROVED RULE**):** When a partially paid booking (`0 < paid_amount < total_amount`) transitions to `no_show` (or is flagged after missed arrival):
   - **Preserve Payment Records:** All recorded `Payment` entries remain untouched and auditable.
   - **No Automatic Refund or Forfeiture:** The system must **never** automatically cancel, automatically refund, or automatically forfeit/write off the partial payment based on an assumed policy.
   - **Flag Booking for Manager Review (**PROPOSED FUTURE REQUIREMENT**):** The booking must carry a review/attention flag indicating an unresolved partial-payment no-show.
   - **Notify Relevant Branch Manager (**PROPOSED FUTURE REQUIREMENT**):** The branch manager scoped to the booking's `branch_id` must receive a dashboard notification prompting manual review and decision.
3. **Separate Deadline Question:** Whether offline partially paid bookings should automatically expire after a future secondary deadline remains **NOT DECIDED** (see Section 12, Item 4).

### 8.2 Offline Partially Paid No-Show Flow

```mermaid
flowchart TD
    A["Offline Booking Has Partial Payment (0 < net_paid < total_amount)"] --> B["30-Min Unpaid Auto-Cancel Job Evaluates Booking"]
    B --> C["Job Detects paid_amount > 0 and Skips Auto-Cancel"]
    C --> D["Staff Marks Booking no_show (or Missed Arrival Occurs)"]
    D --> E["Preserve All Partial Payment Records Intact"]
    E --> F["Flag Booking for Manager Review (No Auto-Refund / No Auto-Forfeit)"]
    F --> G["Notify Relevant Branch Manager in Dashboard"]
    G --> H["Branch Manager / Owner Audits Case and Executes Manual Outcome"]
```

---

## 9. Refund Responsibilities & Controls (**APPROVED RULE** + **EXISTING SYSTEM BEHAVIOR**)

1. **Manual Staff Execution Only (**APPROVED RULE**):** All customer refunds—whether for regular cancellations, post-cancellation late gateway payments, or settled disputes—are handled manually by authorized staff.
2. **No Automatic Customer Refunds (**APPROVED RULE**):** Automated background jobs, expiry workers, late-webhook handlers, and guest self-cancellation routes must **not** initiate automatic monetary refunds.
   - Consistent with this rule, `execute_locked_booking_cancellation(..., block_if_paid=True)` in **existing** `backend/app/services/booking_service.py` already blocks unauthenticated public self-cancellation once any payment exists, requiring staff intervention.
3. **Existing Refund Ledger Mechanics Preserved (**EXISTING SYSTEM BEHAVIOR**):**
   - Endpoint: `POST /api/payments/<payment_id>/refund`.
   - Permitted roles: `owner` (all branches) and `branch_manager` (own `branch_id` only).
   - Eligible payment states: `completed` and `partially_refunded`.
   - Cumulative refund invariant: `0 <= refunded_amount <= amount` (enforced by database check constraint `ck_payments_refunded_amount_range` and service validation).
   - Status transitions: partial refund transitions payment to `partially_refunded`; cumulative full refund transitions payment to terminal `refunded`.
   - Audit fields: requires positive refund amount within `refundable_amount`, records `refunded_at` and optional `refund_reason`.
   - Balance effect: `compute_booking_balance` computes `net_paid = sum(completed/partially_refunded amounts) - sum(refunded_amount)`, keeping outstanding balances and financial summaries exact.
4. **Refund Policy & Approval Thresholds Open:** Which bookings qualify for refunds, whether deductions apply, and whether an extra manager approval workflow beyond `owner`/`branch_manager` RBAC is required remain **NOT DECIDED** (Section 12, Items 2, 3, and 6).

---

## 10. Manager Notifications & Audit Requirements

### 10.1 Existing Notification & Audit Capabilities (**EXISTING SYSTEM BEHAVIOR**)
- **Dashboard Notifications (`DashboardNotification`):**
  - Currently supports `notification_type = 'guest_booking_confirmed'` (`ck_dashboard_notifications_type_valid`) with a 1-notification-per-booking uniqueness constraint (`uq_dashboard_notifications_booking_id`).
  - Automatically created inside `execute_locked_booking_creation` when a public booking is confirmed.
  - Endpoints (`backend/app/routes/notifications.py`) are restricted to `@roles_required("owner", "branch_manager")` and enforce branch isolation (`branch_manager` sees only their assigned `branch_id`; `owner` can view across branches or filter by `branch_id`).
- **Payment Audit & Summary Endpoints:**
  - `GET /api/payments` (filterable by `branch_id`, `booking_id`, `user_id`, `status`, date range).
  - `GET /api/payments/summary` (returns `completed_total`, `pending_total`, `failed_total`, `refunded_total`, `net_collected`, counts by status, and `by_method` breakdown).
  - `GET /api/bookings/<id>/payments` (returns booking payments plus authoritative `balance` summary).
  - Client-side printable booking payment receipt summary (`buildBookingReceiptSummary` in `frontend/src/utils/operations.ts`).

### 10.2 Required Future Notification & Audit Extensions (**PROPOSED FUTURE REQUIREMENT**)
To satisfy Approved Rules C and D in upcoming implementation stages, the dashboard notification and payment audit system must add:
1. **Late Online Payment After Cancellation Alert:** Notify the booking's `branch_id` manager (and owner) whenever a verified gateway payment arrives after the booking was already `cancelled`, surfacing booking reference, gateway transaction reference, received amount, and investigation flag.
2. **Partially Paid No-Show Review Alert:** Notify the booking's `branch_id` manager (and owner) when a partially paid booking (`paid_amount > 0` and `outstanding_balance > 0`) becomes `no_show`, surfacing total paid, remaining balance, and required manual review status.
3. **Schema Extensibility Requirement:** Because `dashboard_notifications` currently enforces `UniqueConstraint("booking_id")` and allows only `'guest_booking_confirmed'`, Stage 5B.2C.4B will need a migration expanding allowed `notification_type` values and changing the uniqueness constraint (for example, allowing one notification per `(booking_id, notification_type)` or payment-event reference) so a booking that already received `guest_booking_confirmed` can also emit subsequent payment/review alerts.

---

## 11. Existing System Constraints & Technical Invariants (**EXISTING SYSTEM BEHAVIOR**)

All upcoming payment implementation work must preserve the following verified invariants from Stage 5B.2C.4:

1. **Payment Ledger Constraints (`backend/app/models/payment.py`):**
   - `amount > 0` (`ck_payments_amount_positive`); zero or negative payments are impossible.
   - `0 <= refunded_amount <= amount` (`ck_payments_refunded_amount_range`).
   - `currency` defaults to `'INR'` (3-char uppercase ISO code).
   - `payment_method` restricted to `('card', 'upi', 'cash', 'bank_transfer', 'wallet')`.
   - `status` restricted to `('pending', 'completed', 'failed', 'refunded', 'partially_refunded')`.
   - `transaction_reference` is nullable and globally unique when non-null (`uq_payments_transaction_reference`).
2. **Allowed Payment Status Transitions (`backend/app/routes/payments.py`):**
   - `pending` -> `completed` or `failed`.
   - `completed` -> `partially_refunded` or `refunded` (via `/refund` only).
   - `partially_refunded` -> `partially_refunded` or `refunded` (via `/refund` only).
   - `failed` and `refunded` are strictly terminal.
3. **Authoritative Balance & Concurrency Locking (`backend/app/services/availability.py`):**
   - `compute_booking_balance(booking, payments)` computes `Decimal` values `(booking_total, paid_amount, refunded_amount, outstanding_balance)` cleanly from `Payment` rows.
   - All concurrent booking, expiry, payment, and refund mutations **must** acquire database row locks in strict `Room -> Booking -> Payment` (or `Booking -> Payment` when room is untouched) order to eliminate deadlocks and double-processing races.
4. **Booking Creation & Confirmation Purity (`backend/app/services/booking_service.py`):**
   - `execute_locked_booking_creation` never auto-creates `Payment` rows.
   - Confirming a booking (`status = 'confirmed'`) never marks `payment_status = 'paid'`.
5. **30-Minute Unpaid Expiry Integrity:**
   - `cancel_expired_unpaid_bookings` checks `check_in_at <= ref_utc - 30m` under `Room -> Booking -> Payment` locks and skips any booking with `paid_amount > 0` or any `completed`/`partially_refunded` payment. This safeguard must remain intact.
6. **Guest Token Isolation & Auth Boundary (`backend/app/auth/guest_tokens.py`, `backend/app/routes/payments.py`, `frontend/src/utils/guestTokenStorage.ts`):**
   - Public guest booking reads, cancellations, and future payment actions rely on signed booking-scoped `X-Guest-Token` headers. Tokens must never be exposed in URLs, query strings, logs, or rendered UI.
   - Existing `POST /api/payments` requires JWT authentication (`@authenticated_required` for `owner`, `branch_manager`, or authenticated `customer`) and cannot be invoked by unauthenticated website guests; Stage 5B.2C.4B will introduce dedicated `X-Guest-Token`-scoped payment endpoints for public guest checkout while preserving staff JWT payment APIs.
7. **Zero-Pricing Protection & Current Dev Inventory State:**
   - Room/category rates in `backend/seed_dev_inventory.py` remain unconfigured (`base_hourly_rate = None`, `base_full_day_rate = None`, `hourly_rate = None`, `full_day_rate = None`), never inventing placeholder prices or altering authoritative `BranchPricingRule` entries (see [HotelHGrand_Dev_Inventory_Seeder_Safety.md](HotelHGrand_Dev_Inventory_Seeder_Safety.md)).
   - Both frontend (`frontend/src/utils/availability.ts`) and backend (`compute_duration_and_pricing` + `execute_locked_booking_creation`) reject `NULL`, non-finite, zero (`0`), or negative rates (`pricing_not_configured`).
   - No online booking or payment attempt may ever proceed with a `₹0`, `NULL`, or negative price.

---

## 12. Unresolved Business Decisions (**NOT DECIDED**)

The following eight business decisions are **NOT DECIDED** as of Stage 5B.2C.4A. Engineering teams must treat each as an explicit prerequisite blocker for the corresponding implementation details rather than inventing defaults:

| # | Decision Area | Status | What Must Be Decided Before Implementation |
| :-: | :--- | :--- | :--- |
| **1** | **Payment Gateway / Provider Selection** | **NOT DECIDED** | Whether HotelHGrand will integrate **Razorpay** or another payment gateway/provider (determines SDK, order/webhook contracts, signature verification, and fee/settlement metadata). |
| **2** | **Detailed Cancellation & Refund Eligibility for Paid Bookings** | **NOT DECIDED** | Exact conditions under which a fully paid online or offline booking is eligible for a partial or full refund upon customer cancellation or early departure (e.g., cutoffs by hours/days prior to `check_in_at`). |
| **3** | **Cancellation Charges, Penalties, or Non-Refundable Amounts** | **NOT DECIDED** | Whether flat fees, percentage penalties, first-night/first-hour retention, or zero deductions apply to cancelled paid bookings. |
| **4** | **Separate Payment Deadline for Offline Partially Paid Bookings** | **NOT DECIDED** | Whether offline bookings that have a partial deposit require full balance settlement by a defined deadline (or automatically expire if unpaid by that deadline), or remain open for desk collection/no-show review indefinitely. |
| **5** | **Recording & Reconciling Late Verified Gateway Payments After Cancellation** | **NOT DECIDED** | Exact staff recording and financial-reconciliation procedure for a successful online gateway payment received after `booking.status == 'cancelled'` (e.g., whether to permit a flagged payment row linked directly to the cancelled booking, store it in a separate reconciliation/unapplied-receipt entity, and how it appears in `/api/payments/summary` totals before vs. after manual refund). |
| **6** | **Additional Manager Approval for Refunds** | **NOT DECIDED** | Whether refunds require an explicit two-step manager approval/maker-checker sign-off beyond existing `owner` / `branch_manager` endpoint authorization (`POST /api/payments/<id>/refund`). |
| **7** | **Separate Payment Retry Deadline or Retry-Count Limit** | **RESOLVED (`2026-12-12`, Stage 5B.2C.4C.2)** | *(Historical 2026-12-11 state preserved as previously NOT DECIDED.)* Superseded on `2026-12-12` by approved policy: online retries are allowed until `booking.check_in_at + 30 minutes` (independently configured via `ONLINE_PAYMENT_RETRY_DEADLINE_MINUTES = 30`, not derived from `UNPAID_BOOKING_GRACE_MINUTES`) with unlimited retry count (`ONLINE_PAYMENT_MAX_RETRY_COUNT = None`). |
| **8** | **Additional Manager Approval for Staff-Entered Payments** | **NOT DECIDED** | Whether staff-entered offline payments require any manager approval step beyond the existing recording, role/branch authorization, monitoring, and audit process. |

---

## 13. Implementation Implications & Stage Dependencies

This specification establishes the baseline for the next delivery stages without pre-empting **NOT DECIDED** items:

1. **Blocked Until NOT DECIDED #1 (Gateway Choice) & #5 (Post-Cancellation Reconciliation Rule):**
   - Implementing live payment-order creation, webhook verification, and late-payment reconciliation persistence in Stage 5B.2C.4B (Backend Payment Gateway Integration).
   - Implementing the customer-facing checkout/payment widget on the guest payment page in Stage 5B.2C.4C (replacing the Stage 5B.2C.3 temporary `Confirmed – Unpaid` handoff banner in `frontend/src/pages/GuestBookingPage.tsx`).
2. **Can Be Prepared Independently in Technical Architecture Design:**
   - Extending `dashboard_notifications` (migration + model + `GET/PATCH /api/notifications`) to allow multiple notification types per booking (for late-payment investigation and partially paid no-show review).
   - Adding booking/payment review flag fields or queries for branch managers in the Operations dashboard (`frontend/src/pages/OperationsPage.tsx`).
   - Enforcing server-side guardrails on online payment initiation so `outstanding_balance` is locked to `100%` of remaining `total_amount` with zero/negative price rejection preserved.
   - Designing idempotent payment-attempt reconciliation under `Room -> Booking -> Payment` locking so ambiguous timeouts never generate duplicate charges and `pending` rows never block the 30-minute unpaid cancellation job.
3. **Blocked Until NOT DECIDED #2, #3, #4, #6, #7, and #8:**
   - Automated cancellation fee calculators, self-service paid cancellation rules, secondary expiry cutoffs for partially paid offline bookings, retry deadlines or retry-attempt caps, and multi-stage approval workflows for refunds or staff-entered payments.

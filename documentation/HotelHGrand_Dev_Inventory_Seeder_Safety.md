# HotelHGrand — Development Inventory Seeder Safety Rules

## Purpose

`backend/seed_dev_inventory.py` is a strictly standalone, CLI-only development utility for verifying branch identity integrity and optionally seeding explicit variable room inventory in isolated local/development databases.

It is **never** imported or executed by normal Flask application startup (`backend/app/__init__.py`) or runtime CLI commands (`backend/app/cli.py`).

## Approved Branch & Data Safety Invariants

1. **Four Approved Branches Only**
   - `HGR-HYD-01` — `Hastinapuram` (`Hyderabad`, `Telangana`, `India`)
   - `HGR-HYD-02` — `Panjagutta` (`Hyderabad`, `Telangana`, `India`)
   - `HGR-HYD-03` — `Hayathnagar` (`Hyderabad`, `Telangana`, `India`)
   - `HGR-HYD-04` — `LB Nagar` (`Hyderabad`, `Telangana`, `India`)

2. **Variable Room Inventory Per Branch**
   - Hardcoded 40-room / `101–140` room creation and fixed AC/Non-AC split assumptions have been removed.
   - Running the seeder without `--inventory-file` creates **zero rooms** and reports each branch's actual variable room counts (`total_rooms`, `ac_rooms`, `non_ac_rooms`).
   - Additional rooms in a local dev database may only be created via an explicit `--inventory-file` JSON manifest keyed by approved branch code (`rooms`), and existing rooms are never modified or deleted.

3. **No Automatic Legacy Branch Repurposing or Renaming**
   - The script fails safely (`DevInventorySeedError`) with full dependency counts (`users`, `room_categories`, `rooms`, `bookings`, `payments`, `branch_pricing_rules`, `pricing_audit_logs`, `expenses`, `customer_feedbacks`, `dashboard_notifications`) if any legacy, unapproved, duplicate, renamed, or code/city-mismatched branch exists.
   - Existing branch primary-key IDs (`branches.id`) and historical `bookings` records are preserved untouched and are never relabeled before an approved database audit and ID mapping.

4. **No Invented Contact Data or Placeholder Pricing**
   - Missing branches are never populated with fabricated addresses, phone numbers, emails, room counts, or prices. If any approved branch is absent in an empty local dev database, verified branch contact metadata (`branches.<code>.phone`, etc.) must be supplied explicitly via `--inventory-file`, otherwise the script aborts safely.
   - Pricing fields are rejected in `--inventory-file` manifests. New fallback `Standard` categories and dev rooms keep `base_hourly_rate`, `base_full_day_rate`, `hourly_rate`, and `full_day_rate` as `NULL`, and authoritative `BranchPricingRule` records are never overwritten.

5. **Environment & Confirmation Safeguards**
   - Refuses `production`, `prod`, or `staging` environments, non-local database hosts, and database names containing `prod`.
   - Requires explicit `--confirm` to commit or `--dry-run` to inspect and roll back.

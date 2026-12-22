# GRiD UP — Special Event Interest Registration & Admin Team Formation System Report

## 1. Starting Commit SHA
`e8747601b3208f5f947b53062e263115e068de32` (branch `fix/telemetry-phase3-security`)

## 2. Final Commit SHA
No new commit created (per instructions: *"Do not commit, push or deploy."*). Working tree sits on `e8747601b3208f5f947b53062e263115e068de32`.

## 3. Working-Tree Status
- `M admin.html` (modified — Special Event Interest admin tab, overview, filters, config editor, planning groups, Discord generator)
- `M events.html` (modified — loads `js/event-interest.js?v=20261222v1`)
- `M events/details.html` (modified — `REGISTER INTEREST` button, live registration status card, loads `../js/event-interest.js?v=20261222v1`)
- `M script.js` (modified — `Register Interest` button on each upcoming Special Event card)
- `M package-lock.json` (pre-existing user modification — preserved untouched)
- `?? GRID_UP_PRINTIFY_STOREFRONT_REDESIGN_REPORT.md` (pre-existing untracked file — preserved untouched)
- `?? PRINTIFY_EMBEDDED_STORE_INTEGRATION_REPORT.md` (pre-existing untracked file — preserved untouched)
- `?? js/event-interest.js` (new)
- `?? tests/test_special_event_interest.js` (new)

## 4. Exact Files Modified and Created
### Created
- `js/event-interest.js` — Shared driver registration modal, trusted claimed-profile verification, event slot/car/window resolution, registration filtering/sorting, and Discord message generator (`window.GridUpEventInterest` / CommonJS export for Node tests).
- `tests/test_special_event_interest.js` — Unit, Discord formatter, and static security verification tests.
- `GRID_UP_SPECIAL_EVENT_INTEREST_SYSTEM_REPORT.md` — This implementation report.

### Modified
- `script.js` — Added **Register Interest** CTA button to upcoming Special Event cards in `#full-event-list`.
- `events.html` — Added `<script defer src="js/event-interest.js?v=20261222v1"></script>`.
- `events/details.html` — Added `REGISTER INTEREST` button (`#event-details-register-btn`), driver status indicator (`#event-details-reg-status`), and `../js/event-interest.js?v=20261222v1`.
- `admin.html` — Added **Special Event Interest** sidebar navigation button (`#tab-event-interest`) and `#section-event-interest` management workspace.

## 5. Database Migrations Created
Applied Supabase migration `special_event_interest_system` on project `mwkpstkxljrezoyqqyjs`:
- `public.event_interest_configs` (`event_id` PK, `enabled`, `locked`, `opens_at`, `closes_at`, `timezone`, `time_slots`, `eligible_cars`, `allow_alternative_slot`, `updated_by`, `updated_at`)
- `public.event_interest_registrations` (`id` UUID PK, `event_id`, `driver_id`, `driver_name`, `user_id`, `preferred_time_slot`, `alternative_time_slot`, `preferred_car`, `preferred_class`, `additional_notes` with 600-char check, `status` in `('Interested', 'Withdrawn', 'Under Review', 'Contacted', 'Team Assigned')`, `created_at`, `updated_at`, unique constraints `uq_event_interest_user (event_id, user_id)` and `uq_event_interest_driver (event_id, driver_id)`, and indexes on `event_id`, `user_id`, `driver_id`, `status`)
- `SECURITY DEFINER` helpers: `public.is_verified_driver_owner(p_uid, p_driver_id, p_driver_name)` and `public.is_event_interest_editable(p_event_id)`.

## 6. RLS Policies Implemented
- **`public.event_interest_configs`:**
  - `Public read event interest configs` (`SELECT`: `true`)
  - `Admin manage event interest configs` (`ALL`: `is_gridup_admin()`)
- **`public.event_interest_registrations`:**
  - `Driver or admin read event interest` (`SELECT`: `auth.uid()::text = user_id or is_gridup_admin()`)
  - `Verified driver insert own event interest` (`INSERT`: requires `auth.uid()::text = user_id`, `status = 'Interested'`, `is_verified_driver_owner(...)`, and `is_event_interest_editable(event_id)`)
  - `Verified driver update own event interest` (`UPDATE`: requires own `user_id`, `status in ('Interested', 'Withdrawn')`, `is_verified_driver_owner(...)`, and `is_event_interest_editable(event_id)`)
  - `Admin update any event interest` (`UPDATE`: `is_gridup_admin()`)
  - `Admin delete any event interest` (`DELETE`: `is_gridup_admin()`)

## 7. Registration Workflow Details
- **Eligibility:** Checks Supabase auth session and verifies claimed driver ownership against `public.drivers` (`linkedUid = uid` and `verified = true`) and `public.claims` (`owner_uid = uid` or `discordId = uid`, `status = 'verified'`). Unauthenticated users are directed to `login.html`; authenticated users without a claimed profile are directed to `drivers.html`.
- **Form:** Displays event name, circuit, date, duration, and timezone (`GMT / UTC` or configured timezone) with explicit notice that time slots are approximate preferences rather than confirmed race start times.
- **Eligible Cars & Time Slots:** Uses admin `event_interest_configs` when present, otherwise event `slots` / `cars` / `classes` from `public.events` / `assets/data/special_events.js`.
- **Submission, Edit & Withdrawal:** Requires explicit confirmation before saving (`upsert` on `event_id, user_id` prevents duplicates) and confirmation before withdrawing (`status = 'Withdrawn'`). Editing is blocked when `locked = true`, `enabled = false`, or outside `[opens_at, closes_at]`.

## 8. Admin Dashboard Implementation
Added **Special Event Interest** (`#section-event-interest`) to `admin.html`:
- **Event Overview Table:** Lists events with circuit, date, active interested count, registration status badge (`OPEN`, `LOCKED`, `CLOSED`, `DISABLED`), and closing date.
- **Detail Workspace:** Summary counts (total interested, awaiting review, breakdown by time slot and car/class), Event Registration Configuration editor, multi-criteria filtering (`time_slot`, `car/class`, `status`, `driver`), sorting (`date_desc`, `date_asc`, `driver_asc`, `car_asc`, `slot_asc`), inline status management, and **Team Formation Planning Groups** (grouped by time slot & car/class for planning only without altering official lineups).

## 9. Discord Message Generator Implementation
Implemented in `GridUpEventInterest.formatDiscordInterestMessage()` and wired into `admin.html`:
- Excludes `Withdrawn` registrations, `additional_notes`, and private user IDs.
- Groups active registrations by `preferred_time_slot` and then by `preferred_class || preferred_car`.
- Includes `TOTAL INTERESTED DRIVERS`, `ADDITIONAL INFORMATION` (`Flexible availability`, `Alternative time-slot preferences`, `Awaiting review` count).
- Supports **COPY DISCORD MESSAGE** (full event summary), **Copy Selected Time Slot**, **Copy Selected Car/Class**, live **Preview**, and `navigator.clipboard.writeText` with `textarea` + `execCommand('copy')` fallback.

## 10. Test Results
- `node --check js/event-interest.js` & `node --check script.js`: **Passed** (exit 0).
- `node tests/test_special_event_interest.js`: **ALL 5 SPECIAL EVENT INTEREST TEST SUITES PASSED** (synthetic fixtures for slots, eligible cars, open/lock windows, filtering/sorting, Discord formatting/exclusion, and static security checks).
- `python -m unittest discover -s tests -p "test_*.py" -q`: **Ran 69 tests in 7.046s, OK**.
- `node tests/run_all_tests.js`: **47 Passed, 4 Failed** (Suites 1–4 passed 100%, including Auth, Routes/Assets/HTML syntax across all 34 root HTML pages, and Security Rules; 1 pre-existing failure in Suite 5; 3 pre-existing legacy Firebase string/mock failures in Suite 6).

## 11. Security Test Results
- **Live PostgreSQL RLS Verification (synthetic rolled-back transaction on `mwkpstkxljrezoyqqyjs`):** **`RLS_SYNTHETIC_TESTS_PASSED`** — verified:
  - Unclaimed authenticated user (`00000000-0000-0000-0000-000000000999`) blocked from inserting.
  - Verified claimed driver (`3b52d492-e7ee-4302-9b0f-d86006f0c8cb`, `Matty Roberts`) allowed to insert own registration.
  - Non-admin user (`00000000-0000-0000-0000-000000000888`) read `0` rows of other drivers' registrations.
  - Anonymous (`anon`) read `0` rows.
- Static checks confirmed zero `service_role` keys in client files.

## 12. Outstanding Issues
- Changes are intentionally uncommitted/unpushed in the local working tree per Phase 10 instructions (*"Do not commit, push or deploy."*).
- Live end-to-end browser click-through with a non-admin claimed driver account should be performed once deployed or tested against a live session.

## 13. Preservation of Unrelated Functionality
- Authentication (`js/auth.js`), profile claiming, driver profiles, Special Events calendar data, Team Builder lineups, Telemetry (`telemetry.html`, `data-center.html`, `telemetry-app/`), and `package-lock.json` were preserved intact.

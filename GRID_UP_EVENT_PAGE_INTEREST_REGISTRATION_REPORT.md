# GRiD UP — Move Special Event Interest Registration onto Event Pages Report

## 1. Starting and Final Commit SHA
- **Starting Commit SHA:** `e8747601b3208f5f947b53062e263115e068de32` (`fix/telemetry-phase3-security`)
- **Final Commit SHA:** No new commit created (per instructions: *"Do not commit, push or deploy changes."*). HEAD remains `e8747601b3208f5f947b53062e263115e068de32`.

## 2. Files Changed
### Modified
- `js/event-interest.js` — Added `renderEventPageInterestSection()`, `initEventPageInterest()`, automatic static event-page detection (`detectStaticEventIdFromPath()`), inline event-page **Register Interest** section, confirmation card with **Manage My Interest** / **Edit Registration**, and admin-visibility note on optional comments.
- `events/details.html` — Removed `Open Driver Portal` registration link; wired `initEventPageInterest(id, data)` and `../js/event-interest.js?v=20261222v2`.
- `events/*.html` (all 27 static event pages: `992-endurance-cup.html`, `bathurst-1000.html`, `brickyard-400.html`, `britcar-24hr.html`, `chili-bowl.html`, `crandon-championship.html`, `ff1600-festival.html`, `firecracker-400.html`, `homestead-championship.html`, `imsa-classic-500.html`, `indy-500.html`, `indy-8h.html`, `knoxville-nationals.html`, `nurburgring-24h.html`, `petit-le-mans.html`, `portimao-1000.html`, `production-car-challenge.html`, `road-america-6h.html`, `scca-runoffs.html`, `sfl-mountain-showdown.html`, `southern-500.html`, `spa-24hr.html`, `suzuka-1000km.html`, `thruxton-4h.html`, `watkins-glen-6h.html`, `winter-derby.html`, `world-600.html`) — Removed `Open Driver Portal` registration links, added sidebar `REGISTER INTEREST` / status block, and loaded `../assets/data/special_events.js` + `../js/event-interest.js?v=20261222v2`.
- `portal.html` — Removed the redundant **Upcoming Event Sign-ups** (`#availability-grid`) section and `populateAvailability` / `toggleHourBlockState` / `saveFullAvailability` sign-up UI while preserving `EVENT_CAR_CATALOG`, `getEventDurationHours`, Team Builder, Lineups, Stints, Profile, and Telemetry.
- `tests/test_special_event_interest.js` — Extended checks to verify all 28 `events/*.html` pages and `portal.html` cleanup.

### Created
- `GRID_UP_EVENT_PAGE_INTEREST_REGISTRATION_REPORT.md` — This report.

### Preserved Untouched
- `M package-lock.json`
- `?? GRID_UP_PRINTIFY_STOREFRONT_REDESIGN_REPORT.md`
- `?? PRINTIFY_EMBEDDED_STORE_INTEGRATION_REPORT.md`
- `?? GRID_UP_SPECIAL_EVENT_INTEREST_SYSTEM_REPORT.md`

## 3. How Registration Now Works on Event Pages
1. Every Special Event page (`events/details.html?id=...` and all 27 static `events/<slug>.html` pages) automatically mounts a **Register Interest** section (`#gu-event-interest-section`) inside `.event-main` before `#results-anchor`.
2. The section explains that registering interest helps captains plan squads, time slots, and car lineups and does **not** guarantee an official team entry.
3. Clicking **REGISTER INTEREST** (either inline or in the sidebar) opens the registration modal directly on that event page — never redirecting to `portal.html`.
4. **Eligibility & Ownership:** `resolveVerifiedDriverForCurrentUser()` verifies the Supabase session and checks `public.drivers` (`linkedUid` + `verified = true`) and `public.claims` (`status = 'verified'`). Unauthenticated users are prompted to sign in; un-claimed users are directed to claim their driver profile.
5. **Existing Registration Management:** Returning registered drivers see a confirmation banner (`Interest successfully registered`, status, selected time slot, preferred car/class) and **MANAGE MY INTEREST** / **Edit Registration** buttons (plus **Withdraw Interest** inside the modal).

## 4. What Was Removed from the Driver Portal
- Removed the **Upcoming Event Sign-ups** (`#availability-grid`) HTML block in `portal.html`.
- Removed the `populateAvailability()` call in `showSelection()`.
- Removed `getStatusBadgeHtml`, `populateAvailability`, `toggleHourBlockState`, and `saveFullAvailability` (lines 7116–7462) from `portal.html`.
- Preserved `EVENT_CAR_CATALOG`, `getEventDurationHours`, team overview, lineups, stints, profile, account info, and telemetry features.

## 5. Supabase Tables and Security Policies Reused
Reused the existing `special_event_interest_system` tables and RLS policies without creating duplicate tables:
- `public.event_interest_configs` (public `SELECT`, admin `ALL`)
- `public.event_interest_registrations` (`SELECT` own `user_id` or `is_gridup_admin()`; `INSERT`/`UPDATE` restricted to verified claimed profile owner via `is_verified_driver_owner()` while `is_event_interest_editable()` is true; admin `UPDATE`/`DELETE` via `is_gridup_admin()`).

## 6. Admin Functionality Preserved
All **Special Event Interest** admin capabilities in `admin.html` (`#section-event-interest`) remain intact:
- Event overview table with registration counts and status badges.
- Filtering by time slot, car/class, status, driver search, and sorting.
- Active and withdrawn registration visibility and status updates.
- Per-event registration configuration editor and team-formation planning groups.

## 7. Discord Message Generation Test Results
- Verified via `node tests/test_special_event_interest.js` (synthetic fixtures):
  - Excludes `Withdrawn` registrations, `additional_notes`, and private `user_id` fields.
  - Groups active drivers by `preferred_time_slot` and `preferred_class || preferred_car`.
  - Supports full event copy and filtered time-slot copy.

## 8. Registration and Permission Test Results
- `node --check js/event-interest.js` & `node --check script.js`: **Passed** (exit 0).
- `node tests/test_special_event_interest.js`: **ALL 5 SPECIAL EVENT INTEREST TEST SUITES PASSED** (including verification of all 28 `events/*.html` files and `portal.html` cleanup).
- `python -m unittest discover -s tests -p "test_*.py" -q`: **Ran 69 tests in 4.741s, OK**.
- `node tests/run_all_tests.js`: **47 Passed, 4 Failed** (Suites 1–4 passed 100%, including `portal.html` gating and all 34 root HTML syntax checks; 1 pre-existing failure in Suite 5; 3 pre-existing legacy Firebase string/mock failures in Suite 6).
- **Previously verified Supabase PostgreSQL RLS test (synthetic rolled-back transaction):** `RLS_SYNTHETIC_TESTS_PASSED`. (Synthetic tests do not by themselves prove live production browser sessions.)

## 9. Remaining Limitations
- Changes remain uncommitted in the local working tree per instructions (*"Do not commit, push or deploy changes."*).
- Live interactive browser testing against production Supabase Auth with a non-admin claimed driver account should be performed after deployment.

## Verdict
**APPROVED WITH OBSERVATIONS** *(locally verified via automated unit tests, syntax checks, and synthetic RLS transaction; awaiting live browser click-through after deployment).*

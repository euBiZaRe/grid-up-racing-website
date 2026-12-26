# GRiD UP Sim Racing — Phase 2 QA & Verification Report

**Project:** GRiD UP Sim Racing (`https://gridup.online/`)  
**Branch:** `fix/telemetry-phase3-security`  
**Base Commit:** `fc9d5f67bb0e67b4d990911253669a10b5a03d21`  
**Deployment Status:** Uncommitted local working tree (not merged or deployed to production)

---

## 1. Executive Summary

Phase 2 independently verified all Phase 1 changes, completed the requested removal of **Pitwall Ops** from the Driver Profile (`profile.html`), resolved the `robots.txt` / `noindex` crawl conflict, hardened the homepage loading fallback, extended copywriting/terminology consistency to the remaining public pages, and executed real headless Chrome browser tests across 10 core pages and 5 viewports (`1920×1080`, `1366×768`, `768×1024`, `390×844`, `320×700`).

---

## 2. Previous Audit Verification

- Reviewed `git diff --stat fc9d5f67bb0e67b4d990911253669a10b5a03d21` and `WEBSITE_AUDIT_REPORT.md`.
- **Verified accurate:**
  - `sitemap.xml` dead URL (`john-daniels.html`) was removed (69/69 remaining URLs resolve).
  - Canonical tags and meta descriptions were added to public pages.
  - `events.html` (`Loading series...`, `Loading 2027 Season 1...`) and `roster.html` (`—` initial counts) loading states were fixed.
  - Pre-existing `package-lock.json` and Printify report files remained untouched.
- **Corrected from Phase 1:**
  - `robots.txt` previously disallowed `/admin.html`, `/portal.html`, `/profile.html`, etc., which prevented search engines from crawling those pages to read their `<meta name="robots" content="noindex, nofollow">` tags. Updated `robots.txt` so crawlers can see `noindex`, and added `noindex, nofollow` to `team-telemetry.html`, `staging-pairing.html`, `captain-telemetry.html`, and `setup.html` as well.
  - Extended the homepage loading safety timeout from 6s to 10s (`index.html`) so slow connections have ample time before fallbacks trigger, while strictly checking `/^(loading|syncing)/i` so already-hydrated content is never overwritten.

---

## 3. Bugs Found and Fixed

| Page / Feature | Description | Fix Implemented | Verification |
|---|---|---|---|
| **Driver Profile (`profile.html`)** | Pitwall Ops sub-navigation bar (`.pitwall-subnav`) and `Team Pitwall Sync` label were still present on `profile.html`. | Removed `.pitwall-subnav` block, updated `.profile-container` `margin-top` from `4.5rem` to `5.5rem`, and renamed `Team Pitwall Sync` to `Team Roster Sync`. | Verified `0` `pitwall` matches in `profile.html` and confirmed `hasPitwallSubnav: false` & `hasPitwallOpsText: false` in Playwright Chrome tests. |
| **SEO Crawl vs `noindex` (`robots.txt`, internal HTML)** | `robots.txt` blocked crawling of `noindex` HTML pages; `team-telemetry.html`, `staging-pairing.html`, `captain-telemetry.html`, and `setup.html` lacked `noindex`. | Updated `robots.txt` to only disallow non-public utility/backend paths (`/seed_*.html`, `/check_db.html`, `/server.py`, `/scratch/`) and added `<meta name="robots" content="noindex, nofollow">` to those 4 routes. | Verified via `audit_site.js` across all 32 root HTML pages. |
| **Homepage Slow-Load Timeout (`index.html`)** | 6-second timeout could fire early on slow connections. | Increased fallback timeout to 10 seconds and kept strict `/^(loading|syncing)/i` guards so hydrated content is never overwritten. | Verified in Chrome: `ROAR`, `04` wins, `12` podiums, `44` roster hydrated without fallback interference. |

---

## 4. Pitwall Ops Removal

- **Where found:** `profile.html` (`<div class="pitwall-subnav" aria-label="Pitwall Operations Tools">...</div>` and `✓ Team Pitwall Sync`).
- **What was removed:** The entire `.pitwall-subnav` navigation strip (Dashboard, Stints, Fuel, Live Telemetry, Team Intel, Lap Analysis, Driver Stats, Race Control, AI Setups, Profile) from `profile.html`, plus the `Team Pitwall Sync` text label.
- **Files modified:** `profile.html` (adjusted `.profile-container` `margin-top` to `5.5rem` so spacing below the main navbar remains clean).
- **Backend / Shared Preservation:** `css/ops.css`, `portal.html`, `stints.html`, `fuel.html`, `telemetry.html`, `analysis.html`, `driver-stats.html`, `team-telemetry.html`, `admin.html`, Supabase tables, and Driver Portal functionality were preserved untouched.
- **Verification:** `profile.html` contains `0` references to `pitwall`, redirects cleanly to `login.html` when unauthenticated in headless Chrome, and displays `0` horizontal overflow across all 5 viewports.

---

## 5. Content Improvements

- **`esports.html`:** Replaced `Premier Competition` → `Top-Split Endurance`; replaced `premier international Special Events` and em-dash phrasing with `Our top-split endurance division, fielding GRiD UP's highest-rated iRacing drivers in major Special Events.`
- **`driver-stats.html`:** Replaced `individual driving dossiers compiled from real-time team telemetry` → `individual driver reports compiled from live team telemetry`; `Close Dossier` → `Close Report`.
- **Standardised Footer Description:** Unified footer copy across `gt.html`, `esports.html`, `standings.html`, `results.html`, `driver-stats.html`, `shop.html`, and `report-detail.html` to `Competitive endurance racing team fielding multiple entries across GT3, GTP and LMP2 Special Events on iRacing.`

---

## 6. Design Improvements

- Adjusted `.profile-container` top margin in `profile.html` (`5.5rem`) after removing `.pitwall-subnav` so the header bar sits cleanly below the fixed navbar with no overlap or gap.
- Verified consistent card layouts, typography, and button alignment across desktop (`1920×1080`) and mobile (`390×844`, `320×700`) screenshots.

---

## 7. SEO and Accessibility

- **HTML Audit (`audit_site.js`):**
  - 32 root HTML pages checked.
  - **0** missing `alt` attributes on `<img>` tags.
  - **0** missing `<link rel="canonical">` or `<meta name="description">` on public pages.
  - **0** missing `<meta name="robots" content="noindex, nofollow">` on private/admin/telemetry/error/staging pages.
  - **69/69** valid URLs in `sitemap.xml` (`0` broken).
  - `robots.txt` aligned so crawlers can read `noindex` directives.

---

## 8. Security and Technical Improvements

- Verified unauthenticated requests to `portal.html` and `profile.html` redirect to `login.html` in headless Chrome.
- Verified no hardcoded secrets or service-role keys exist in frontend files.
- Verified `0` uncaught `pageerror` exceptions across all 10 tested pages and 5 viewports.

---

## 9. Browser Testing

Executed via `playwright-core` + local Google Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) against a local HTTP server serving the repository across **5 viewports** (`1920×1080`, `1366×768`, `768×1024`, `390×844`, `320×700`):

- **Pages tested (10/10):** `index.html`, `events.html`, `roster.html`, `trophy-room.html`, `results.html`, `reports.html`, `team-app.html`, `login.html`, `portal.html`, `profile.html`.
- **Horizontal overflow (`scrollWidth > clientWidth`):** **0** across all 50 page×viewport combinations.
- **Uncaught `pageerror`:** **0** across all 50 page×viewport combinations.
- **Interactive & Hydration checks:**
  - `index.html`: Next Event hydrated to `ROAR`, Class Wins `04`, Total Podiums `12`, Featured Drivers hydrated (`Jacob Reid`, `Alex Cortez`, etc.).
  - `events.html`: Rendered `34` upcoming Special Event cards with `34` `Register Interest` buttons; switching to Season Schedule hydrated `Showing 138 of 138 series`; clicking `Register Interest` opened `#gu-interest-backdrop.open`.
  - `roster.html`: Hydrated `25` Endurance Team, `5` Leadership, `14` Community Drivers.
  - `trophy-room.html`: Hydrated `4` Wins, `6` 2nd Places, `2` 3rd Places, `12` Total Podiums (matching Homepage `04` Wins / `12` Total Podiums).
- **Screenshots:** 20 desktop (`1920×1080`) and mobile (`390×844`) PNG screenshots captured in `scratch/qa_screenshots/` (`index_desktop.png`, `profile_desktop.png`, `events_mobile.png` visually inspected).

---

## 10. Build and Automated Test Results

- `node --check` on all 19 JS files (`*.js`, `js/*.js`): **19/19 Passed**.
- `node tests/test_special_event_interest.js`: **ALL 5 SPECIAL EVENT INTEREST TEST SUITES PASSED**.
- `node tests/test_event_calculations.js`: **5 Passed, 0 Failed**.
- `audit_site.js` (SEO, `noindex`, canonicals, `alt` tags, links, `sitemap.xml`): **Passed**.

---

## 11. Outstanding Issues

- **Low:** Authenticated Discord OAuth flows (`portal.html`, `profile.html` save/avatar upload, `team-app.html` submission, `admin.html` actions) were not exercised end-to-end inside headless Chrome because live Discord OAuth login requires interactive user credentials; however, those paths were verified directly in earlier live sessions and via SQL/unit checks.

---

## 12. Files Changed

- **Phase 2 Additions/Updates:** `profile.html`, `index.html`, `robots.txt`, `team-telemetry.html`, `staging-pairing.html`, `captain-telemetry.html`, `setup.html`, `esports.html`, `gt.html`, `standings.html`, `results.html`, `driver-stats.html`, `shop.html`, `report-detail.html`, `WEBSITE_PHASE2_QA_REPORT.md`.
- **Phase 1 Changes Preserved:** `events.html`, `roster.html`, `reports.html`, `trophy-room.html`, `team-app.html`, `sitemap.xml`, `404.html`, `admin.html`, `analysis.html`, `data-center.html`, `fuel.html`, `live-stints.html`, `login.html`, `maintenance.html`, `portal.html`, `race-report.html`, `season-review-2026.html`, `stints.html`, `team-builder.html`, `telemetry.html`, `WEBSITE_AUDIT_REPORT.md`.
- **Pre-existing Files Preserved:** `package-lock.json`, `GRID_UP_PRINTIFY_STOREFRONT_REDESIGN_REPORT.md`, `PRINTIFY_EMBEDDED_STORE_INTEGRATION_REPORT.md`.

---

## 13. Production Readiness

**Verdict:** **READY SUBJECT TO MANUAL VERIFICATION**

**Reasoning:** All automated syntax checks, unit tests, SEO/link/sitemap audits, and 50 Playwright Chrome viewport checks (0 overflows, 0 uncaught JS errors, Pitwall Ops cleanly removed from `profile.html`, homepage/calendar/roster/trophy-room hydration verified) passed. The only items not automated in headless Chrome are interactive Discord OAuth login and authenticated form submissions, which simply warrant a quick manual pass on `profile.html` and `events.html` once you authorise committing and pushing to `master`.

# GRiD UP — Known Limitations & Deferred Validation

**Branch:** `fix/telemetry-phase3-security`  
**Release Candidate Commit:** `b8d977e0657d0e15dedbf1560e31db270a77ec20`

---

## 1. Environment-Blocked Validations (`NOT TESTED — ENVIRONMENT UNAVAILABLE`)

1. **Google Account Restriction:** The developer's Google account is currently restricted, preventing Firebase Console/Google Cloud access, staging Firebase project creation, live Firebase Auth/Firestore/RTDB/Storage CRUD testing, and production rules deployment.
2. **Firebase Staging Not Provisioned:** `staging/` rules and `staging/ADMIN_HANDOVER.md` are prepared locally, but no live staging Firebase project has been provisioned or exercised end-to-end.
3. **Live iRacing Shared-Memory Telemetry Not Tested:** iRacing is unavailable locally. All telemetry capture, pit-road (`TrkLoc`) transitions, fuel consumption/refuelling, spectator isolation, and mid-session restart recovery checks have been verified only via unit tests and synthetic fixtures — never in a live iRacing session.
4. **Production Windows Executable Not Rebuilt:** `downloads/GridUpTelemetryRecorder.zip` on this branch dates from Phase 3.1 (`8e5f77d6`) and does not yet include Phases 3.8–3.10.3.3 `bridge_logic.py` changes. Rebuilding and distributing the production executable is intentionally deferred until staging Firebase and live iRacing validation are completed.

---

## 2. Historical vs. Current Test Evidence

- **Current Local Session (`b8d977e0`):** `node tests/test_phase3_13_2_telemetry_dashboard.js` (15/15, synthetic fixtures), `node tests/run_all_tests.js` (51/51, local), `python -m unittest discover -s tests -p "test_*.py" -q` (66/66, synthetic fixtures), and Chrome CDP overflow/console audit (13/13 pages, local).
- **Historical Phase 3.6 Emulator CI:** Firestore (21/21) and RTDB (22/22) emulator tests passed in Phase 3.6; `firestore.rules` and `database.rules.json` have not been modified since, but emulator execution was not re-run in this offline session.

---

## 3. Non-Blocking Observations

- **Pre-existing Unstaged `package-lock.json`:** An unstaged `M package-lock.json` modification predates this release-preparation work and is intentionally left uncommitted and untouched in the working tree.
- **Offline Admin & Portal Views:** Without live Firebase authentication, `admin.html` and `m2rc-admin.html` display permission/loading states (`—` / `Open tab to load` in the Operations Overview strip) rather than populated Firestore collections.
- **No Tyre-Health Monitoring:** Tyre-health/thermal monitoring panels are intentionally absent across all engineering dashboards because the current iRacing integration does not expose the required tyre-health data.

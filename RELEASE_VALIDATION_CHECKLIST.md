# GRiD UP — Release Validation Checklist

Every item below must be verified and signed off in order before merging `fix/telemetry-phase3-security` into `master` or distributing a production release. Future validation items are intentionally left `[ ]` (`PENDING`).

---

## 1. Local / Offline Validation

- [x] **Automated JavaScript & Python Suites** — Status: `VERIFIED` (15/15 dashboard, 51/51 master JS, 66/66 Python). Evidence: Latest local test output on `b8d977e0`. Dependencies: None. Criteria: 0 failures, 0 skipped assertions.
- [x] **Static Security & Secrets Review** — Status: `VERIFIED`. Evidence: Secrets scan (`AIzaSy` public keys only; 0 private keys/service accounts), `firestore.rules` & `database.rules.json` inspection. Dependencies: None. Criteria: Zero embedded admin/private credentials.
- [x] **Website Asset & Route Integrity** — Status: `VERIFIED`. Evidence: Suite 2 (5/5 across 33 root pages) + Chrome CDP (13/13 pages `ov1440: false`, `ov390: false`, `errors: []`). Dependencies: None. Criteria: Zero missing assets, zero syntax/runtime errors, zero horizontal overflow.
- [x] **Desktop & Mobile Visual Inspection** — Status: `VERIFIED`. Evidence: Chrome CDP screenshots across `1920`, `1440`, `1280`, `768`, `390`. Dependencies: None. Criteria: Clean responsive stacking and readable controls.
- [ ] **Production Build & Installer Verification** — Status: `PENDING`. Evidence Required: Clean `build_recorder.py` production build (`BUILD_MODE="production"`), SHA-256 checksum, and fresh Windows install smoke test. Dependencies: Staging & live iRacing sign-off. Criteria: Executable starts cleanly without console window and reports `BUILD_MODE: production`.

---

## 2. Firebase Staging Validation

- [ ] **Staging Project Identity & Provisioning** — Status: `PENDING`. Evidence Required: Isolated staging project ID, Web App config, and `staging_config.json`. Dependencies: Restored Google account access. Criteria: Zero production project IDs or production admin UIDs in staging.
- [ ] **Authentication & Discord/User Claims** — Status: `PENDING`. Evidence Required: Successful sign-in for staging admin, Driver A, Driver B, and solo driver. Dependencies: Staging Firebase Auth. Criteria: Unverified/non-admin users cannot elevate roles.
- [ ] **6-Digit PIN Pairing & Replacement Confirmation** — Status: `PENDING`. Evidence Required: Successful `/nonce` + `/pair` flow from `staging-pairing.html` and `MessageBoxW` approval/decline test. Dependencies: Staging Firebase + staging EXE. Criteria: PIN expires in ~2 min, rate-limits brute force, and preserves credentials on decline.
- [ ] **Team & Solo RTDB Isolation** — Status: `PENDING`. Evidence Required: Driver A reads/writes Team A; denied on Team B; solo driver isolated to own UID. Dependencies: `staging/database.rules.json` deployed. Criteria: All cross-team reads/writes return `PERMISSION_DENIED`.
- [ ] **Firestore CRUD & `race_logs` Ownership** — Status: `PENDING`. Evidence Required: Owner creates/reads own `race_logs`; denied modifying another driver's log; admin read/manage verified. Dependencies: `staging/firestore.rules` deployed. Criteria: Matches emulator security guarantees.
- [ ] **Storage Permissions & Setup Installer** — Status: `PENDING`. Evidence Required: Staging setup `.sto` download succeeds with SHA-256 verification; production bucket URLs rejected. Dependencies: `staging/storage.rules` deployed. Criteria: Only configured staging bucket accepted.
- [ ] **Upload Queue, Restart Recovery, Expiry & Error Handling** — Status: `PENDING`. Evidence Required: Simulated network drop queues `pending_uploads.json`, survives restart, refreshes expired token or handles revocation cleanly without data loss. Dependencies: Staging EXE + staging Firebase. Criteria: Zero lost sessions and clean status reporting.

---

## 3. Live iRacing Validation

- [ ] **Recorder Connection & Process Detection** — Status: `PENDING`. Evidence Required: Recorder started before and during iRacing detects `irsdk.IRSDK` connection and clean disconnect. Dependencies: Live iRacing session. Criteria: Accurate `connected` / `disconnected` state transitions.
- [ ] **Session, Driver, Car & Team Identity** — Status: `PENDING`. Evidence Required: SubSessionID, track, car, and driver/team routing match iRacing session info. Dependencies: Live iRacing. Criteria: Spectator telemetry never attributed to local driver's `race_logs`.
- [ ] **Practice & Race Transitions + Sampling** — Status: `PENDING`. Evidence Required: Separate session identities across Practice -> Qualifying -> Race; stale state cleared on transition. Dependencies: Live iRacing. Criteria: Zero stale lap/fuel carryover.
- [ ] **Pit Entry, Stall, Refuelling, Exit & Fuel/Lap Math** — Status: `PENDING`. Evidence Required: Recorded `fuel_used`, `fuel_added`, pit flags, and lap times compared against iRacing black box. Dependencies: Live iRacing pit stop. Criteria: No false refuelling on drive-throughs; accurate rolling averages.
- [ ] **Mid-Session Restart, Race Completion & Upload Recovery** — Status: `PENDING`. Evidence Required: Restart recorder mid-session, finish race, verify previous laps preserved and final `race_logs` payload intact. Dependencies: Live iRacing + staging/local-only EXE. Criteria: Zero duplicate or truncated-as-complete records.

---

## 4. Controlled Production Release

- [ ] **Security & Staging Sign-Off** — Status: `PENDING`. Evidence Required: Completed Sections 2 & 3 + fresh `firebase emulators:exec` run. Dependencies: Staging & live iRacing validation. Criteria: All security and data-integrity gates green.
- [ ] **Production Config & Rules Comparison** — Status: `PENDING`. Evidence Required: Diff check of `firestore.rules`, `database.rules.json`, `storage.rules` vs emulator-tested rules. Dependencies: Security sign-off. Criteria: No weakened rules or staging IDs in production files.
- [ ] **Backup, Rollback Plan & Rules Deployment** — Status: `PENDING`. Evidence Required: Exported pre-release production rules backup + documented rollback command. Dependencies: Google account access. Criteria: Rules deployed cleanly to production Firebase.
- [ ] **Merge to `master` & Release Notes** — Status: `PENDING`. Evidence Required: Clean merge/PR from `fix/telemetry-phase3-security` (excluding unstaged `package-lock.json`), GitHub Pages deploy check, release notes. Dependencies: Production rules deployed. Criteria: Production site healthy with zero console errors.
- [ ] **Production Executable Build, SHA-256 & Distribution** — Status: `PENDING`. Evidence Required: Fresh `GridUpTelemetryRecorder.zip` (`BUILD_MODE="production"`), recorded SHA-256, updated download link. Dependencies: Live iRacing & staging approval. Criteria: Verified end-to-end before public distribution.

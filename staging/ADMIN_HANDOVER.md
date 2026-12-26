# GRiD UP Telemetry — Staging Administrator Handover Package

**Target Environment:** Isolated Staging Firebase Project (`<STAGING_PROJECT_ID>`)  
**NEVER run these steps against production `grid-up`.**

---

## 1. Required Firebase Services (Console)
1. Create a new Firebase project `<STAGING_PROJECT_ID>` (must match `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` and must not be `grid-up`).
2. Register 1 Web App and copy its `firebaseConfig` (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`).
3. Enable **Authentication -> Email/Password** and add `127.0.0.1` (plus any staging Hosting domain) to Authorized Domains.
4. Create **Cloud Firestore** `(default)` in Native mode.
5. Create **Realtime Database** (note exact regional URL, e.g. `https://<STAGING_PROJECT_ID>-default-rtdb.europe-west1.firebasedatabase.app`).
6. Enable **Cloud Storage** (default bucket `<STAGING_PROJECT_ID>.firebasestorage.app`).

## 2. Create Staging Test Accounts (Authentication -> Users)
Create separate test accounts (never reuse production credentials) and record each UID:
- `<STAGING_ADMIN_UID>` (Staging Administrator)
- `<DRIVER_A_UID>` (Team Red Driver A)
- `<DRIVER_B_UID>` (Team Red Driver B)
- `<SOLO_UID>` (Optional Solo Driver)

## 3. Deploy Staging-Only Security Rules (CLI / Console)
> **IMPORTANT:** Never deploy from the repository root `firebase.json` (which points to production rules) and never run without explicitly targeting `<STAGING_PROJECT_ID>`.

1. Copy the `staging/` folder to a temporary directory outside the repository (or substitute placeholders in a temporary copy so committed files remain clean).
2. In the temporary copy, replace `<STAGING_ADMIN_UID>` in `firestore.rules`, `database.rules.json`, and `storage.rules` with the actual `<STAGING_ADMIN_UID>`.
3. In the temporary copy, replace `<STAGING_PROJECT_ID>` in `firestore.rules` and `database.rules.json` with the actual `<STAGING_PROJECT_ID>`.
4. Note that `staging/firebase.staging.json` specifies `firestore.rules`, `database.rules.json`, and `storage.rules` **relative to `staging/`**, so running from the parent directory with `--config staging/firebase.staging.json` resolves strictly to the staging rules files (never production root rules).
5. Verify the active CLI project is staging (**never** `grid-up`) and deploy explicitly:
   ```bash
   firebase use <STAGING_PROJECT_ID>
   firebase deploy --only firestore:rules,database,storage --config staging/firebase.staging.json --project <STAGING_PROJECT_ID>
   ```

## 4. Seed Required Firestore & RTDB Records (Console)

### Firestore `(default)`
- `/settings/admins` -> `{"uids": ["<STAGING_ADMIN_UID>"]}`
- `/users/<DRIVER_A_UID>` -> `{"driverName": "Staging Driver A", "email": "drivera@example.com"}`
- `/claims/Staging Driver A` -> `{"discordId": "<DRIVER_A_UID>", "status": "verified"}`
- `/users/<DRIVER_B_UID>` -> `{"driverName": "Staging Driver B", "email": "driverb@example.com"}`
- `/claims/Staging Driver B` -> `{"discordId": "<DRIVER_B_UID>", "status": "verified"}`
- `/team_rosters/team_red/members/<DRIVER_A_UID>` -> `{"uid": "<DRIVER_A_UID>", "teamId": "team_red", "role": "driver"}`
- `/team_rosters/team_red/members/<DRIVER_B_UID>` -> `{"uid": "<DRIVER_B_UID>", "teamId": "team_red", "role": "driver"}`
- *(Optional Solo)* `/users/<SOLO_UID>` -> `{"driverName": "Staging Solo", "email": "solo@example.com"}` and `/claims/Staging Solo` -> `{"discordId": "<SOLO_UID>", "status": "verified"}`

### Realtime Database
- `/teams/team_red/members/<DRIVER_A_UID>` -> `true`
- `/teams/team_red/members/<DRIVER_B_UID>` -> `true`

## 5. Staging Pairing & Executable Configuration (Tester)
1. Serve `staging-pairing.html` locally (`python -m http.server 8000 --bind 127.0.0.1`) and paste the staging Web App `firebaseConfig`.
2. Create `staging_config.json` beside `GridUpTelemetryRecorder_TEST.exe`:
   ```json
   {
     "projectId": "<STAGING_PROJECT_ID>",
     "rtdbUrl": "https://<STAGING_RTDB_HOST>",
     "storageBucket": "<STAGING_STORAGE_BUCKET>"
   }
   ```

## 6. Verification & Rollback
- **Verify Staging Connection & Production Isolation:**
  1. Launch `GridUpTelemetryRecorder_TEST.exe` with `staging_config.json` beside it and confirm `%LOCALAPPDATA%\GRiD UP Staging\telemetry_recorder.log` logs `[Env] Running in STAGING mode | Project: <STAGING_PROJECT_ID>`.
  2. Pair Driver A via `staging-pairing.html`; confirm `GET http://127.0.0.1:9099/status` returns `buildMode: "staging"` and `firebaseProject: "<STAGING_PROJECT_ID>"`.
  3. Confirm pairing from production `profile.html` (`grid-up`) is rejected with HTTP `403` (`PROJECT_MISMATCH`), and `%LOCALAPPDATA%\GRiD UP` is never modified by staging runs.
  4. Confirm Driver A can access `team_red` records and cannot access `team_blue` or self-promote.
- **Rollback:** In Firebase Console for `<STAGING_PROJECT_ID>`, restore previous rules versions under *Rules -> History* or delete the staging project entirely (`grid-up` production is never touched).

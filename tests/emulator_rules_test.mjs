import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { ref, get, set } from 'firebase/database';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const ADMIN_UID = 'B0t4f4nqqpZIQKpT8Ed97xka5gM2';
const DRIVER_A = 'uid-driver-a';
const DRIVER_B = 'uid-driver-b';
const DRIVER_C = 'uid-driver-c'; // other team
const UNVERIFIED = 'uid-unverified';

const validRaceLog = (uid, teamId = 'team_red', machineId = 'MID-A') => ({
  uid,
  machineId,
  session_info: { sid: 1001, trackName: 'Spa', teamId },
  car_setup: null,
  laps: [{ lap_num: 1, lap_time: 138.1 }],
  stints: [],
  events: [],
  summary: { total_laps: 1, fastest_lap: 138.1 },
});

async function run() {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-grid-up',
    firestore: {
      rules: fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8'),
    },
    database: {
      rules: fs.readFileSync(path.join(ROOT, 'database.rules.json'), 'utf8'),
    },
  });

  try {
    // Seed trusted Firestore & RTDB state bypassing rules
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const fsDb = ctx.firestore();
      await setDoc(doc(fsDb, 'users', DRIVER_A), { driverName: 'Driver A' });
      await setDoc(doc(fsDb, 'claims', 'Driver A'), { status: 'verified', discordId: DRIVER_A });
      await setDoc(doc(fsDb, 'users', DRIVER_B), { driverName: 'Driver B' });
      await setDoc(doc(fsDb, 'claims', 'Driver B'), { status: 'verified', discordId: DRIVER_B });
      await setDoc(doc(fsDb, 'users', DRIVER_C), { driverName: 'Driver C' });
      await setDoc(doc(fsDb, 'claims', 'Driver C'), { status: 'verified', discordId: DRIVER_C });
      await setDoc(doc(fsDb, 'team_rosters', 'team_red', 'members', DRIVER_A), { active: true });
      await setDoc(doc(fsDb, 'team_rosters', 'team_red', 'members', DRIVER_B), { active: true });
      await setDoc(doc(fsDb, 'team_rosters', 'team_blue', 'members', DRIVER_C), { active: true });

      const rtdb = ctx.database();
      await set(ref(rtdb, `teams/team_red/members/${DRIVER_A}`), true);
      await set(ref(rtdb, `teams/team_blue/members/${DRIVER_C}`), true);
      await set(ref(rtdb, 'driver_registry/MID-A'), { ownerUid: DRIVER_A, name: 'Driver A' });
      await set(ref(rtdb, 'driver_registry/MID-C'), { ownerUid: DRIVER_C, name: 'Driver C' });
      await set(ref(rtdb, 'teams/team_red/streams/keyA'), { uid: DRIVER_A, driverName: 'Driver A' });
      await set(ref(rtdb, 'teams/team_blue/streams/keyC'), { uid: DRIVER_C, driverName: 'Driver C' });
      await set(ref(rtdb, 'teams/solo/streams/soloA'), { uid: DRIVER_A, driverName: 'Driver A' });
      await set(ref(rtdb, 'teams/solo/streams/soloB'), { uid: DRIVER_B, driverName: 'Driver B' });
      await set(ref(rtdb, 'setup_jobs/MID-A/job1'), { uid: DRIVER_A, status: 'queued' });
    });

    const unauthCtx = testEnv.unauthenticatedContext();
    const ctxA = testEnv.authenticatedContext(DRIVER_A);
    const ctxB = testEnv.authenticatedContext(DRIVER_B);
    const ctxC = testEnv.authenticatedContext(DRIVER_C);
    const ctxUnv = testEnv.authenticatedContext(UNVERIFIED);
    const ctxAdmin = testEnv.authenticatedContext(ADMIN_UID);

    // --- FIRESTORE RACE_LOGS TESTS ---
    await assertFails(setDoc(doc(ctxUnv.firestore(), 'race_logs', '1001'), validRaceLog(UNVERIFIED, 'solo', 'MID-U')));
    await assertFails(setDoc(doc(ctxA.firestore(), 'race_logs', '1001'), validRaceLog(DRIVER_B, 'team_red', 'MID-A')));
    await assertFails(setDoc(doc(ctxA.firestore(), 'race_logs', '1001'), validRaceLog(DRIVER_A, 'team_blue', 'MID-A')));
    await assertFails(setDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { uid: DRIVER_A, unexpected: true }));

    // Driver A creates valid team_red log & solo log
    await assertSucceeds(setDoc(doc(ctxA.firestore(), 'race_logs', '1001'), validRaceLog(DRIVER_A, 'team_red', 'MID-A')));
    await assertSucceeds(setDoc(doc(ctxA.firestore(), 'race_logs', '1002'), validRaceLog(DRIVER_A, 'solo', 'MID-A')));

    // Reads: owner, teammate (same team_red), other team (blocked), solo (blocked for B), admin
    await assertSucceeds(getDoc(doc(ctxA.firestore(), 'race_logs', '1001')));
    await assertSucceeds(getDoc(doc(ctxB.firestore(), 'race_logs', '1001')));
    await assertFails(getDoc(doc(ctxC.firestore(), 'race_logs', '1001')));
    await assertFails(getDoc(doc(ctxB.firestore(), 'race_logs', '1002')));
    await assertSucceeds(getDoc(doc(ctxAdmin.firestore(), 'race_logs', '1001')));
    await assertSucceeds(getDoc(doc(ctxAdmin.firestore(), 'race_logs', '1002')));

    // Immutability: Driver A cannot modify uid or machineId
    await assertFails(updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { uid: DRIVER_B }));
    await assertFails(updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { machineId: 'MID-C' }));

    // --- RTDB TESTS ---
    await assertFails(get(ref(unauthCtx.database(), 'teams/team_red/streams')));
    await assertFails(set(ref(unauthCtx.database(), 'teams/team_red/streams/x'), { uid: 'x' }));

    await assertSucceeds(get(ref(ctxA.database(), 'teams/team_red/streams')));
    await assertFails(get(ref(ctxC.database(), 'teams/team_red/streams')));
    await assertFails(set(ref(ctxC.database(), 'teams/team_red/streams/keyC'), { uid: DRIVER_C }));

    // Solo driver isolation
    await assertSucceeds(get(ref(ctxA.database(), 'teams/solo/streams/soloA')));
    await assertFails(get(ref(ctxA.database(), 'teams/solo/streams/soloB')));

    // Driver registry & setup_jobs ownership
    await assertFails(set(ref(ctxB.database(), 'driver_registry/MID-A'), { ownerUid: DRIVER_B, name: 'Hijack' }));
    await assertSucceeds(get(ref(ctxA.database(), 'setup_jobs/MID-A')));
    await assertFails(get(ref(ctxB.database(), 'setup_jobs/MID-A')));

    // Admin access
    await assertSucceeds(get(ref(ctxAdmin.database(), 'teams/team_red/streams')));
    await assertSucceeds(get(ref(ctxAdmin.database(), 'teams/team_blue/streams')));

    console.log('ALL FIREBASE EMULATOR SECURITY TESTS PASSED');
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.error('Emulator security test failed:', err);
  process.exit(1);
});

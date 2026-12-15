import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { ref, get, set } from 'firebase/database';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const ADMIN_UID = 'B0t4f4nqqpZIQKpT8Ed97xka5gM2';
const DRIVER_A = 'uid-driver-a';
const DRIVER_B = 'uid-driver-b';
const DRIVER_C = 'uid-driver-c'; // team_blue
const UNVERIFIED = 'uid-unverified';

const validRaceLog = (uid, teamId = 'team_red', machineId = 'MID-001') => ({
  uid,
  machineId,
  session_info: { sid: 1001, trackName: 'Spa', teamId },
  car_setup: null,
  laps: [{ lap_num: 1, lap_time: 138.1 }],
  stints: [],
  events: [],
  summary: { total_laps: 1, fastest_lap: 138.1 },
});

let fsPassed = 0;
let fsTotal = 0;
let rtdbPassed = 0;
let rtdbTotal = 0;

async function checkFs(name, promise, shouldSucceed) {
  fsTotal++;
  if (shouldSucceed) {
    await assertSucceeds(promise);
  } else {
    await assertFails(promise);
  }
  fsPassed++;
  console.log(`  [FS PASS] ${name}`);
}

async function checkRtdb(name, promise, shouldSucceed) {
  rtdbTotal++;
  if (shouldSucceed) {
    await assertSucceeds(promise);
  } else {
    await assertFails(promise);
  }
  rtdbPassed++;
  console.log(`  [RTDB PASS] ${name}`);
}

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
      await set(ref(rtdb, 'driver_registry/MID-001'), { ownerUid: DRIVER_A, name: 'Driver A' });
      await set(ref(rtdb, 'driver_registry/MID-003'), { ownerUid: DRIVER_C, name: 'Driver C' });
      await set(ref(rtdb, 'teams/team_red/streams/keyA'), { uid: DRIVER_A, driverName: 'Driver A' });
      await set(ref(rtdb, 'teams/team_blue/streams/keyC'), { uid: DRIVER_C, driverName: 'Driver C' });
      await set(ref(rtdb, 'teams/team_red/laps_analysis/MID-001/best'), { lap_num: 1, lap_time: 138.1 });
      await set(ref(rtdb, 'teams/team_blue/laps_analysis/MID-003/best'), { lap_num: 1, lap_time: 139.0 });
      await set(ref(rtdb, 'teams/solo/streams/soloA'), { uid: DRIVER_A, driverName: 'Driver A' });
      await set(ref(rtdb, 'teams/solo/streams/soloB'), { uid: DRIVER_B, driverName: 'Driver B' });
      await set(ref(rtdb, 'setup_jobs/MID-001/job1'), { uid: DRIVER_A, status: 'queued' });
    });

    const unauthCtx = testEnv.unauthenticatedContext();
    const ctxA = testEnv.authenticatedContext(DRIVER_A);
    const ctxB = testEnv.authenticatedContext(DRIVER_B);
    const ctxC = testEnv.authenticatedContext(DRIVER_C);
    const ctxUnv = testEnv.authenticatedContext(UNVERIFIED);
    const ctxAdmin = testEnv.authenticatedContext(ADMIN_UID);

    console.log('--- STAGE 3: FIRESTORE SECURITY TESTS ---');
    // 1. Unauthenticated read/write denied
    await checkFs('Unauth cannot create race_logs', setDoc(doc(unauthCtx.firestore(), 'race_logs', '1001'), validRaceLog(DRIVER_A)), false);
    await checkFs('Unauth cannot read race_logs', getDoc(doc(unauthCtx.firestore(), 'race_logs', '1001')), false);

    // 2. Unverified driver cannot create or read race_logs
    await checkFs('Unverified cannot create race_logs', setDoc(doc(ctxUnv.firestore(), 'race_logs', '1001'), validRaceLog(UNVERIFIED, 'solo', 'MID-999')), false);

    // 3. Verified driver can create own permitted race_logs
    await checkFs('Verified driver creates own team_red race_log', setDoc(doc(ctxA.firestore(), 'race_logs', '1001'), validRaceLog(DRIVER_A, 'team_red', 'MID-001')), true);
    await checkFs('Verified driver creates own solo race_log', setDoc(doc(ctxA.firestore(), 'race_logs', '1002'), validRaceLog(DRIVER_A, 'solo', 'MID-001')), true);

    // 4. Driver cannot create using another UID or unapproved teamId or invalid schema
    await checkFs('Driver cannot forge another UID on create', setDoc(doc(ctxA.firestore(), 'race_logs', '1003'), validRaceLog(DRIVER_B, 'team_red', 'MID-001')), false);
    await checkFs('Driver cannot create under another teamId', setDoc(doc(ctxA.firestore(), 'race_logs', '1004'), validRaceLog(DRIVER_A, 'team_blue', 'MID-001')), false);
    await checkFs('Invalid schema rejected', setDoc(doc(ctxA.firestore(), 'race_logs', '1005'), { uid: DRIVER_A, unexpected: true }), false);

    // 5-7. Read restrictions: owner, team member, cross-team, solo, unverified
    await checkFs('Owner reads own race_log', getDoc(doc(ctxA.firestore(), 'race_logs', '1001')), true);
    await checkFs('Team member reads teammate team_red race_log', getDoc(doc(ctxB.firestore(), 'race_logs', '1001')), true);
    await checkFs('Cross-team driver denied team_red race_log', getDoc(doc(ctxC.firestore(), 'race_logs', '1001')), false);
    await checkFs('Other driver denied solo race_log', getDoc(doc(ctxB.firestore(), 'race_logs', '1002')), false);
    await checkFs('Unverified driver denied race_log read', getDoc(doc(ctxUnv.firestore(), 'race_logs', '1001')), false);

    // 8. Driver cannot add themselves to a team_roster
    await checkFs('Driver cannot self-add to team_rosters', setDoc(doc(ctxA.firestore(), 'team_rosters', 'team_blue', 'members', DRIVER_A), { active: true }), false);

    // 9-10. Immutability & teamId change blocked; valid owner update allowed
    await checkFs('Owner valid update allowed', updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { 'summary.total_laps': 2 }), true);
    await checkFs('Driver cannot mutate uid', updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { uid: DRIVER_B }), false);
    await checkFs('Driver cannot mutate machineId', updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { machineId: 'MID-003' }), false);
    await checkFs('Driver cannot change teamId to team_blue', updateDoc(doc(ctxA.firestore(), 'race_logs', '1001'), { 'session_info.teamId': 'team_blue' }), false);

    // 11-12. Non-admin delete denied; admin read/delete allowed
    await checkFs('Non-admin cannot delete race_log', deleteDoc(doc(ctxA.firestore(), 'race_logs', '1001')), false);
    await checkFs('Admin reads any race_log', getDoc(doc(ctxAdmin.firestore(), 'race_logs', '1002')), true);
    await checkFs('Admin deletes race_log', deleteDoc(doc(ctxAdmin.firestore(), 'race_logs', '1002')), true);

    console.log('--- STAGE 4: RTDB SECURITY TESTS ---');
    // 1. Unauthenticated access denied
    await checkRtdb('Unauth denied teams/team_red/streams read', get(ref(unauthCtx.database(), 'teams/team_red/streams')), false);
    await checkRtdb('Unauth denied teams/team_red/streams write', set(ref(unauthCtx.database(), 'teams/team_red/streams/x'), { uid: 'x' }), false);

    // 2-3. Team member access & cross-team stream denial
    await checkRtdb('Team member reads own team_red streams', get(ref(ctxA.database(), 'teams/team_red/streams')), true);
    await checkRtdb('Team member writes own team_red stream', set(ref(ctxA.database(), 'teams/team_red/streams/keyA'), { uid: DRIVER_A, driverName: 'Driver A' }), true);
    await checkRtdb('Cross-team driver denied reading team_red streams', get(ref(ctxC.database(), 'teams/team_red/streams')), false);
    await checkRtdb('Cross-team driver denied writing team_red streams', set(ref(ctxC.database(), 'teams/team_red/streams/keyC'), { uid: DRIVER_C }), false);

    // 4. Cross-team laps_analysis denied; owner allowed
    await checkRtdb('Team member reads own team_red laps_analysis', get(ref(ctxA.database(), 'teams/team_red/laps_analysis')), true);
    await checkRtdb('Team member writes own laps_analysis', set(ref(ctxA.database(), 'teams/team_red/laps_analysis/MID-001/best'), { lap_num: 2, lap_time: 137.5 }), true);
    await checkRtdb('Cross-team driver denied reading team_red laps_analysis', get(ref(ctxC.database(), 'teams/team_red/laps_analysis')), false);
    await checkRtdb('Cross-team driver denied writing team_red laps_analysis', set(ref(ctxC.database(), 'teams/team_red/laps_analysis/MID-003/best'), { lap_num: 1 }), false);

    // 5. Solo-driver isolation
    await checkRtdb('Solo driver reads own solo stream', get(ref(ctxA.database(), 'teams/solo/streams/soloA')), true);
    await checkRtdb('Solo driver denied reading other solo stream', get(ref(ctxA.database(), 'teams/solo/streams/soloB')), false);
    await checkRtdb('Solo driver denied reading parent teams/solo/streams', get(ref(ctxA.database(), 'teams/solo/streams')), false);

    // 6. driver_registry ownership
    await checkRtdb('Owner updates own driver_registry', set(ref(ctxA.database(), 'driver_registry/MID-001'), { ownerUid: DRIVER_A, name: 'Driver A Updated' }), true);
    await checkRtdb('Other user cannot hijack driver_registry', set(ref(ctxB.database(), 'driver_registry/MID-001'), { ownerUid: DRIVER_B, name: 'Hijack' }), false);

    // 7. setup_jobs ownership
    await checkRtdb('Owner reads own setup_jobs', get(ref(ctxA.database(), 'setup_jobs/MID-001')), true);
    await checkRtdb('Owner writes own setup_job', set(ref(ctxA.database(), 'setup_jobs/MID-001/job2'), { uid: DRIVER_A, status: 'queued' }), true);
    await checkRtdb('Other user denied reading setup_jobs', get(ref(ctxB.database(), 'setup_jobs/MID-001')), false);
    await checkRtdb('Other user denied writing setup_jobs', set(ref(ctxB.database(), 'setup_jobs/MID-001/job3'), { uid: DRIVER_B, status: 'queued' }), false);

    // 8. Team membership cannot be self-created/escalated
    await checkRtdb('Ordinary driver cannot self-add to RTDB team members', set(ref(ctxB.database(), `teams/team_red/members/${DRIVER_B}`), true), false);

    // 9. Admin access works
    await checkRtdb('Admin reads team_red streams', get(ref(ctxAdmin.database(), 'teams/team_red/streams')), true);
    await checkRtdb('Admin reads team_blue streams', get(ref(ctxAdmin.database(), 'teams/team_blue/streams')), true);

    console.log(`::notice::EMULATOR SUMMARY: Firestore ${fsPassed}/${fsTotal} passed | RTDB ${rtdbPassed}/${rtdbTotal} passed`);
    console.log(`EMULATOR SUMMARY: Firestore ${fsPassed}/${fsTotal} passed | RTDB ${rtdbPassed}/${rtdbTotal} passed`);
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.log(`::error::Emulator test failed: ${err && err.message ? err.message : String(err)}`);
  console.error('Emulator security test failed:', err);
  process.exit(1);
});

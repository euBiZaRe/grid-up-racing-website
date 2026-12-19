import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { ref as rtdbRef, get as rtdbGet, set as rtdbSet } from 'firebase/database';
import { ref as stgRef, uploadBytes, getBytes, deleteObject } from 'firebase/storage';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const STAGING_PROJECT_ID = 'gridup-staging';
const STAGING_ADMIN_UID = 'uid-staging-admin';
const PROD_ADMIN_UID = 'B0t4f4nqqpZIQKpT8Ed97xka5gM2';
const DRIVER_A = 'uid-driver-a';
const DRIVER_B = 'uid-driver-b';
const DRIVER_C = 'uid-driver-c'; // team_blue
const SOLO_DRIVER = 'uid-solo-driver';
const UNVERIFIED = 'uid-unverified';

const validRaceLog = (uid, teamId = 'team_red', machineId = 'MID-001') => ({
  uid,
  machineId,
  session_info: { sid: 2001, trackName: 'Spa', teamId },
  car_setup: null,
  laps: [{ lap_num: 1, lap_time: 138.1 }],
  stints: [],
  events: [],
  summary: { total_laps: 1, fastest_lap: 138.1 },
});

let fsPassed = 0, fsTotal = 0;
let rtdbPassed = 0, rtdbTotal = 0;
let stgPassed = 0, stgTotal = 0;

async function checkFs(name, promise, shouldSucceed) {
  fsTotal++;
  if (shouldSucceed) await assertSucceeds(promise);
  else await assertFails(promise);
  fsPassed++;
  console.log(`  [STAGING FS PASS] ${name}`);
}

async function checkRtdb(name, promise, shouldSucceed) {
  rtdbTotal++;
  if (shouldSucceed) await assertSucceeds(promise);
  else await assertFails(promise);
  rtdbPassed++;
  console.log(`  [STAGING RTDB PASS] ${name}`);
}

async function checkStorage(name, promise, shouldSucceed) {
  stgTotal++;
  if (shouldSucceed) await assertSucceeds(promise);
  else await assertFails(promise);
  stgPassed++;
  console.log(`  [STAGING STORAGE PASS] ${name}`);
}

async function run() {
  const fsRules = fs.readFileSync(path.join(ROOT, 'staging', 'firestore.rules'), 'utf8')
    .replaceAll('<STAGING_ADMIN_UID>', STAGING_ADMIN_UID)
    .replaceAll('<STAGING_PROJECT_ID>', STAGING_PROJECT_ID);
  const rtdbRules = fs.readFileSync(path.join(ROOT, 'staging', 'database.rules.json'), 'utf8')
    .replaceAll('<STAGING_ADMIN_UID>', STAGING_ADMIN_UID)
    .replaceAll('<STAGING_PROJECT_ID>', STAGING_PROJECT_ID);
  const stgRules = fs.readFileSync(path.join(ROOT, 'staging', 'storage.rules'), 'utf8')
    .replaceAll('<STAGING_ADMIN_UID>', STAGING_ADMIN_UID);

  const testEnv = await initializeTestEnvironment({
    projectId: `demo-${STAGING_PROJECT_ID}`,
    firestore: { rules: fsRules },
    database: { rules: rtdbRules },
    storage: { rules: stgRules },
  });

  try {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const fsDb = ctx.firestore();
      await setDoc(doc(fsDb, 'settings', 'admins'), { uids: [STAGING_ADMIN_UID] });
      await setDoc(doc(fsDb, 'users', DRIVER_A), { driverName: 'Driver A' });
      await setDoc(doc(fsDb, 'claims', 'Driver A'), { status: 'verified', discordId: DRIVER_A });
      await setDoc(doc(fsDb, 'users', DRIVER_B), { driverName: 'Driver B' });
      await setDoc(doc(fsDb, 'claims', 'Driver B'), { status: 'verified', discordId: DRIVER_B });
      await setDoc(doc(fsDb, 'users', DRIVER_C), { driverName: 'Driver C' });
      await setDoc(doc(fsDb, 'claims', 'Driver C'), { status: 'verified', discordId: DRIVER_C });
      await setDoc(doc(fsDb, 'users', SOLO_DRIVER), { driverName: 'Solo Driver' });
      await setDoc(doc(fsDb, 'claims', 'Solo Driver'), { status: 'verified', discordId: SOLO_DRIVER });
      await setDoc(doc(fsDb, 'team_rosters', 'team_red', 'members', DRIVER_A), { active: true });
      await setDoc(doc(fsDb, 'team_rosters', 'team_red', 'members', DRIVER_B), { active: true });
      await setDoc(doc(fsDb, 'team_rosters', 'team_blue', 'members', DRIVER_C), { active: true });

      const rtdb = ctx.database();
      await rtdbSet(rtdbRef(rtdb, `teams/team_red/members/${DRIVER_A}`), true);
      await rtdbSet(rtdbRef(rtdb, `teams/team_blue/members/${DRIVER_C}`), true);
      await rtdbSet(rtdbRef(rtdb, 'driver_registry/MID-001'), { ownerUid: DRIVER_A, name: 'Driver A' });
      await rtdbSet(rtdbRef(rtdb, 'driver_registry/MID-SOLO'), { ownerUid: SOLO_DRIVER, name: 'Solo Driver' });
      await rtdbSet(rtdbRef(rtdb, 'teams/team_red/streams/keyA'), { uid: DRIVER_A, driverName: 'Driver A' });
      await rtdbSet(rtdbRef(rtdb, 'teams/team_blue/streams/keyC'), { uid: DRIVER_C, driverName: 'Driver C' });
      await rtdbSet(rtdbRef(rtdb, 'teams/solo/streams/soloA'), { uid: SOLO_DRIVER, driverName: 'Solo Driver' });
      await rtdbSet(rtdbRef(rtdb, 'teams/solo/streams/soloB'), { uid: DRIVER_B, driverName: 'Driver B' });
    });

    const unauth = testEnv.unauthenticatedContext();
    const ctxA = testEnv.authenticatedContext(DRIVER_A);
    const ctxB = testEnv.authenticatedContext(DRIVER_B);
    const ctxC = testEnv.authenticatedContext(DRIVER_C);
    const ctxSolo = testEnv.authenticatedContext(SOLO_DRIVER);
    const ctxUnv = testEnv.authenticatedContext(UNVERIFIED);
    const ctxStageAdmin = testEnv.authenticatedContext(STAGING_ADMIN_UID);
    const ctxProdAdmin = testEnv.authenticatedContext(PROD_ADMIN_UID);

    // Firestore checks
    await checkFs('Unauth denied race_logs read', getDoc(doc(unauth.firestore(), 'race_logs', '2001')), false);
    await checkFs('Unverified denied race_logs create', setDoc(doc(ctxUnv.firestore(), 'race_logs', '2001'), validRaceLog(UNVERIFIED, 'solo', 'MID-999')), false);
    await checkFs('Driver A creates own team_red race_log', setDoc(doc(ctxA.firestore(), 'race_logs', '2001'), validRaceLog(DRIVER_A, 'team_red', 'MID-001')), true);
    await checkFs('Driver A reads own race_log', getDoc(doc(ctxA.firestore(), 'race_logs', '2001')), true);
    await checkFs('Driver B (team_red) reads teammate race_log', getDoc(doc(ctxB.firestore(), 'race_logs', '2001')), true);
    await checkFs('Driver C (team_blue) denied team_red race_log', getDoc(doc(ctxC.firestore(), 'race_logs', '2001')), false);
    await checkFs('Driver A cannot self-add to team_blue roster', setDoc(doc(ctxA.firestore(), 'team_rosters', 'team_blue', 'members', DRIVER_A), { active: true }), false);
    await checkFs('Driver B cannot self-add to team_blue roster', setDoc(doc(ctxB.firestore(), 'team_rosters', 'team_blue', 'members', DRIVER_B), { active: true }), false);
    await checkFs('Driver A cannot promote self in settings/admins', setDoc(doc(ctxA.firestore(), 'settings', 'admins'), { uids: [DRIVER_A] }), false);
    await checkFs('Driver A cannot set isAdmin on own user profile', updateDoc(doc(ctxA.firestore(), 'users', DRIVER_A), { isAdmin: true }), false);
    await checkFs('Staging admin can manage team_rosters', setDoc(doc(ctxStageAdmin.firestore(), 'team_rosters', 'team_red', 'members', DRIVER_C), { active: true }), true);
    await checkFs('Prod admin UID has NO admin power in staging', setDoc(doc(ctxProdAdmin.firestore(), 'team_rosters', 'team_red', 'members', UNVERIFIED), { active: true }), false);

    // Firestore setup_jobs Storage URL validation (7 required cases)
    const validSetupJob = (url) => ({
      uid: DRIVER_A,
      jobId: 'job_fs_1',
      status: 'queued',
      downloadUrl: url,
      fileName: 'Spa_v1.sto',
      checksum: 'a'.repeat(64),
    });
    await checkFs('FS setup_jobs accepts valid staging bucket URL', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_valid'), validSetupJob(`https://firebasestorage.googleapis.com/v0/b/${STAGING_PROJECT_ID}.firebasestorage.app/o/setups%2Fspa.sto?alt=media`)), true);
    await checkFs('FS setup_jobs accepts encoded staging object path', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_enc'), validSetupJob(`https://firebasestorage.googleapis.com/v0/b/${STAGING_PROJECT_ID}.firebasestorage.app/o/folder%2Fsub%2FSpa_v1.sto?alt=media&token=abc`)), true);
    await checkFs('FS setup_jobs rejects production grid-up bucket URL', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_prod'), validSetupJob('https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Fspa.sto')), false);
    await checkFs('FS setup_jobs rejects unrelated Firebase bucket URL', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_other'), validSetupJob('https://firebasestorage.googleapis.com/v0/b/other-project.firebasestorage.app/o/setups%2Fspa.sto')), false);
    await checkFs('FS setup_jobs rejects substring-spoofed staging bucket', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_spoof'), validSetupJob(`https://firebasestorage.googleapis.com/v0/b/evil-bucket/o/${STAGING_PROJECT_ID}.firebasestorage.app%2Fspa.sto`)), false);
    await checkFs('FS setup_jobs rejects malformed URL (port/fragment)', setDoc(doc(ctxA.firestore(), 'setup_jobs', 'job_fs_malformed'), validSetupJob(`https://firebasestorage.googleapis.com:8443/v0/b/${STAGING_PROJECT_ID}.firebasestorage.app/o/spa.sto#frag`)), false);
    await checkFs('FS setup_jobs rejects unauthorised driver modifying setup job', updateDoc(doc(ctxB.firestore(), 'setup_jobs', 'job_fs_valid'), { fileName: 'Hijacked.sto' }), false);

    // RTDB checks
    await checkRtdb('Unauth denied RTDB stream read', rtdbGet(rtdbRef(unauth.database(), 'teams/team_red/streams')), false);
    await checkRtdb('Driver A reads team_red streams', rtdbGet(rtdbRef(ctxA.database(), 'teams/team_red/streams')), true);
    await checkRtdb('Driver C denied team_red streams', rtdbGet(rtdbRef(ctxC.database(), 'teams/team_red/streams')), false);
    await checkRtdb('Driver B cannot self-add to RTDB team_red/members', rtdbSet(rtdbRef(ctxB.database(), `teams/team_red/members/${DRIVER_B}`), true), false);
    await checkRtdb('Staging admin adds Driver B to RTDB team_red/members', rtdbSet(rtdbRef(ctxStageAdmin.database(), `teams/team_red/members/${DRIVER_B}`), true), true);
    await checkRtdb('Prod admin UID denied RTDB admin write in staging', rtdbSet(rtdbRef(ctxProdAdmin.database(), `teams/team_red/members/${UNVERIFIED}`), true), false);
    await checkRtdb('Solo driver reads own solo stream', rtdbGet(rtdbRef(ctxSolo.database(), 'teams/solo/streams/soloA')), true);
    await checkRtdb('Solo driver denied other solo stream', rtdbGet(rtdbRef(ctxSolo.database(), 'teams/solo/streams/soloB')), false);
    await checkRtdb('Staging setup_jobs accepts staging bucket URL', rtdbSet(rtdbRef(ctxA.database(), 'setup_jobs/MID-001/job_ok'), {
      uid: DRIVER_A,
      downloadUrl: `https://firebasestorage.googleapis.com/v0/b/${STAGING_PROJECT_ID}.firebasestorage.app/o/setups%2Fspa.sto`,
    }), true);
    await checkRtdb('Staging setup_jobs REJECTS production grid-up bucket URL', rtdbSet(rtdbRef(ctxA.database(), 'setup_jobs/MID-001/job_prod'), {
      uid: DRIVER_A,
      downloadUrl: 'https://firebasestorage.googleapis.com/v0/b/grid-up.firebasestorage.app/o/setups%2Fspa.sto',
    }), false);

    // Storage checks
    const stoBytes = new Uint8Array([1, 2, 3, 4]);
    await checkStorage('Unauth denied setup upload', uploadBytes(stgRef(unauth.storage(), 'setups/spa.sto'), stoBytes), false);
    await checkStorage('Driver A uploads .sto to /setups', uploadBytes(stgRef(ctxA.storage(), 'setups/spa.sto'), stoBytes), true);
    await checkStorage('Driver A reads .sto from /setups', getBytes(stgRef(ctxA.storage(), 'setups/spa.sto')), true);
    await checkStorage('Driver A denied deleting /setups/.sto', deleteObject(stgRef(ctxA.storage(), 'setups/spa.sto')), false);
    await checkStorage('Driver A denied uploading to /reports', uploadBytes(stgRef(ctxA.storage(), 'reports/r.png'), stoBytes, { contentType: 'image/png' }), false);
    await checkStorage('Staging admin uploads image to /reports', uploadBytes(stgRef(ctxStageAdmin.storage(), 'reports/r.png'), stoBytes, { contentType: 'image/png' }), true);

    console.log(`::notice::STAGING EMULATOR SUMMARY: FS ${fsPassed}/${fsTotal} | RTDB ${rtdbPassed}/${rtdbTotal} | Storage ${stgPassed}/${stgTotal}`);
    console.log(`STAGING EMULATOR SUMMARY: FS ${fsPassed}/${fsTotal} | RTDB ${rtdbPassed}/${rtdbTotal} | Storage ${stgPassed}/${stgTotal}`);
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.log(`::error::Staging emulator test failed: ${err && err.message ? err.message : String(err)}`);
  console.error('Staging emulator security test failed:', err);
  process.exit(1);
});

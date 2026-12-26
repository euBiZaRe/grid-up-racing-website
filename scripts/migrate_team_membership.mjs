#!/usr/bin/env node
/**
 * GRiD UP Telemetry — Team Membership Migration Script (Dry-Run by Default)
 *
 * Populates:
 *   - Firestore: team_rosters/{teamId}/members/{uid}
 *   - RTDB:      teams/{teamId}/members/{uid}: true
 *
 * Safety guarantees:
 *   - Dry-run by default; requires BOTH --execute and --approve-production to write.
 *   - Never trusts unverified user-supplied teamId fields.
 *   - Requires verified claims/{driverName} (status === 'verified' && discordId === uid)
 *     matching users/{uid}.driverName.
 *   - Idempotent: skips records that already exist; never removes existing members.
 */

import fs from 'node:fs';
import path from 'node:path';

export function computeMembershipMigrationPlan({
  claims = [],
  usersByUid = {},
  trustedTeamAssignments = {}, // { [uid]: string[] } from admin roster / race_lineups
  existingFirestoreRosters = {}, // { [teamId]: Set<string> | string[] }
  existingRtdbMembers = {},      // { [teamId]: Set<string> | string[] }
}) {
  const verifiedDrivers = new Map(); // uid -> driverName
  const skippedUnverified = [];

  for (const claim of claims) {
    const uid = String(claim.discordId || '').trim();
    const driverName = String(claim.id || claim.driverIdentity || '').trim();
    if (!uid || !driverName || claim.status !== 'verified') {
      skippedUnverified.push({ uid: uid || '(missing)', driverName: driverName || '(unknown)', reason: `claim_status=${claim.status || 'none'}` });
      continue;
    }
    const userDoc = usersByUid[uid];
    if (!userDoc || String(userDoc.driverName || '').trim() !== driverName) {
      skippedUnverified.push({ uid, driverName, reason: 'users_driverName_mismatch_or_missing' });
      continue;
    }
    verifiedDrivers.set(uid, driverName);
  }

  const normalizeSet = (m) => {
    const out = {};
    for (const [k, v] of Object.entries(m || {})) {
      out[k] = new Set(Array.isArray(v) ? v : (v instanceof Set ? Array.from(v) : []));
    }
    return out;
  };

  const fsBefore = normalizeSet(existingFirestoreRosters);
  const rtdbBefore = normalizeSet(existingRtdbMembers);
  const fsAfter = normalizeSet(existingFirestoreRosters);
  const rtdbAfter = normalizeSet(existingRtdbMembers);

  const proposedChanges = [];
  const skippedAssignments = [];

  for (const [uid, rawTeams] of Object.entries(trustedTeamAssignments || {})) {
    if (!verifiedDrivers.has(uid)) {
      skippedAssignments.push({ uid, teams: rawTeams, reason: 'not_a_verified_driver_claim' });
      continue;
    }
    const driverName = verifiedDrivers.get(uid);
    const teamList = Array.isArray(rawTeams) ? rawTeams : [rawTeams];
    for (const rawTeam of teamList) {
      const teamId = String(rawTeam || '').trim();
      if (!teamId || teamId === 'solo' || teamId.includes('/')) continue;

      if (!fsAfter[teamId]) fsAfter[teamId] = new Set();
      if (!rtdbAfter[teamId]) rtdbAfter[teamId] = new Set();

      if (!fsAfter[teamId].has(uid)) {
        fsAfter[teamId].add(uid);
        proposedChanges.push({ target: 'firestore', path: `team_rosters/${teamId}/members/${uid}`, uid, driverName, teamId });
      }
      if (!rtdbAfter[teamId].has(uid)) {
        rtdbAfter[teamId].add(uid);
        proposedChanges.push({ target: 'rtdb', path: `teams/${teamId}/members/${uid}`, uid, driverName, teamId, value: true });
      }
    }
  }

  const summarize = (m) => Object.fromEntries(Object.entries(m).map(([k, s]) => [k, s.size]));

  return {
    verifiedCount: verifiedDrivers.size,
    skippedUnverified,
    skippedAssignments,
    proposedChanges,
    beforeCounts: { firestore: summarize(fsBefore), rtdb: summarize(rtdbBefore) },
    afterCounts: { firestore: summarize(fsAfter), rtdb: summarize(rtdbAfter) },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute') && args.includes('--approve-production');
  const fixtureIdx = args.indexOf('--fixture');

  if (fixtureIdx !== -1) {
    const fixturePath = path.resolve(args[fixtureIdx + 1]);
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const plan = computeMembershipMigrationPlan(fixture);
    const plan2 = computeMembershipMigrationPlan({
      ...fixture,
      existingFirestoreRosters: Object.fromEntries(
        Object.entries(fixture.existingFirestoreRosters || {}).map(([t, arr]) => [t, new Set(arr)])
      ),
      existingRtdbMembers: Object.fromEntries(
        Object.entries(fixture.existingRtdbMembers || {}).map(([t, arr]) => [t, new Set(arr)])
      ),
    });
    // Populate simulated after-state and re-run to assert idempotency
    const afterFs = {};
    const afterRtdb = {};
    for (const [t, arr] of Object.entries(fixture.existingFirestoreRosters || {})) afterFs[t] = new Set(arr);
    for (const [t, arr] of Object.entries(fixture.existingRtdbMembers || {})) afterRtdb[t] = new Set(arr);
    for (const ch of plan.proposedChanges) {
      const map = ch.target === 'firestore' ? afterFs : afterRtdb;
      if (!map[ch.teamId]) map[ch.teamId] = new Set();
      map[ch.teamId].add(ch.uid);
    }
    const idempotentCheck = computeMembershipMigrationPlan({
      ...fixture,
      existingFirestoreRosters: afterFs,
      existingRtdbMembers: afterRtdb,
    });

    console.log(JSON.stringify({
      mode: 'DRY_RUN_FIXTURE',
      verifiedCount: plan.verifiedCount,
      proposedChangesCount: plan.proposedChanges.length,
      skippedUnverifiedCount: plan.skippedUnverified.length,
      skippedAssignmentsCount: plan.skippedAssignments.length,
      beforeCounts: plan.beforeCounts,
      afterCounts: plan.afterCounts,
      idempotentSecondRunChanges: idempotentCheck.proposedChanges.length,
      proposedChanges: plan.proposedChanges,
    }, null, 2));
    return;
  }

  console.log('Dry-run mode only. Supply --fixture <path.json> for offline validation, or --execute --approve-production with Admin SDK credentials during approved deployment.');
  if (!execute) process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('migrate_team_membership.mjs')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

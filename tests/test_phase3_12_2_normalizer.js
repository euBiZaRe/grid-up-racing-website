const assert = require('assert');
const { normalizeRaceLog, downsampleSeries } = require('../js/telemetry-normalizer');

// 1. Valid v1 record: non-null legacy fuel is NOT confirmed valid
{
    const rawV1 = {
        uid: 'u1',
        session_info: { sid: 'v1_s', sessionType: 'Race', trackName: 'Monza', driverName: 'Matty' },
        laps: [
            { lap_num: 1, lap_time: 108.5, fuel_level: 48.0, fuel_used: 2.5, car_setup: { setupName: 'MonzaV1.sto' } },
            { lap_num: 2, lap_time: 107.9, fuel_level: 45.5, fuel_used: 2.5 },
        ],
    };
    const snapshotBefore = JSON.stringify(rawV1);
    const norm = normalizeRaceLog(rawV1);
    assert.strictEqual(JSON.stringify(rawV1), snapshotBefore, 'Source v1 object must not be mutated');
    assert.strictEqual(norm.quality.schemaVersion, 1);
    assert.strictEqual(norm.quality.isLegacyV1, true);
    assert.strictEqual(norm.laps[0].fuelValid, false);
    assert.strictEqual(norm.laps[0].fuelValidityStatus, 'unknown_legacy');
    assert.strictEqual(norm.laps[0].fuelUsed, null);
    assert.strictEqual(norm.laps[0].legacyFuelUsed, 2.5);
    assert.strictEqual(norm.laps[0].paceEligible, true);
    assert.strictEqual(norm.laps[0].cleanLapEligible, false, 'v1 unknown pit/caution must not be clean');
    assert.strictEqual(norm.laps[0].fuelEligible, false);
    assert.strictEqual(norm.summary.confirmedFuelUsed, null);
    assert.strictEqual(norm.summary.legacyFuelUsed, 5.0);
    assert.strictEqual(norm.setups.order.length, 1);
}

// 2. Valid v2 record with pit, caution, partial refuel, null fuel, and multiple setups
{
    const rawV2 = {
        uid: 'u2',
        session_info: {
            schemaVersion: 2, sid: 'v2_s', subsessionId: 99123, sessionNum: 0,
            sessionType: 'Race', trackName: 'Spa', carName: 'Ferrari 296 GT3',
            driverName: 'Matty', teamId: 'gridUp_blue', recordingInstanceId: 'abc123def0',
        },
        car_setup: {
            activeSetupId: 's2',
            setups: {
                s1: { setupName: 'Qual.sto', isModified: false, capturedAt: 1000, rawYaml: 'a: 1' },
                s2: { setupName: 'Race.sto', isModified: true, capturedAt: 2000 },
            },
        },
        laps: [
            { lap_num: 1, lap_time: 138.0, fuel_level: 80.0, fuel_used: 3.0, fuel_added: 0.0, fuel_valid: true, is_pit_lap: false, is_caution_lap: false, setup_id: 's1' },
            { lap_num: 2, lap_time: 137.5, fuel_level: 77.0, fuel_used: 3.0, fuel_added: 0.0, fuel_valid: true, is_pit_lap: false, is_caution_lap: false, setup_id: 's2' },
            { lap_num: 3, lap_time: 165.0, fuel_level: 105.0, fuel_used: 0.0, fuel_added: 30.0, fuel_valid: true, fuel_used_is_partial: true, is_pit_lap: true, is_caution_lap: false, setup_id: 's2' },
            { lap_num: 4, lap_time: 155.0, fuel_level: null, fuel_used: 0.0, fuel_added: 0.0, fuel_valid: false, is_pit_lap: false, is_caution_lap: true, setup_id: 'missing_ref' },
        ],
        stints: [{ stint_num: 1, driver: 'Matty', start_lap: 1, end_lap: 3, total_laps: 3, avg_lap_time: 146.8, best_lap_time: 137.5, fuel_used: 6.0, fuel_added: 30.0, duration_secs: 440, reason_ended: 'Pit Stop' }],
        events: [{ lap_num: 4, type: 'overtake', description: 'P3 -> P2', timestamp: 1700000000 }],
        summary: { upload_completeness: 'partial', laps_truncated: true, total_laps_local: 1200, events_truncated: true, total_events_local: 600, setup_yaml_omitted_cloud: true },
    };
    const snapshot = JSON.stringify(rawV2);
    const norm = normalizeRaceLog(rawV2);
    assert.strictEqual(JSON.stringify(rawV2), snapshot, 'Source v2 object must not be mutated');

    assert.strictEqual(norm.quality.isPartial, true);
    assert.strictEqual(norm.quality.lapsTruncated, true);
    assert.strictEqual(norm.quality.totalLapsLocal, 1200);
    assert.strictEqual(norm.quality.eventsTruncated, true);
    assert.strictEqual(norm.quality.setupYamlOmitted, true);
    assert.strictEqual(norm.quality.missingSetupRefCount, 1);
    assert.strictEqual(norm.quality.invalidFuelLapCount, 1);
    assert.strictEqual(norm.quality.partialFuelLapCount, 1);

    // Lap 2 setup change detected
    assert.strictEqual(norm.laps[1].setupChanged, true);
    // Lap 3 partial refuel: paceEligible=true, cleanLapEligible=false, fuelEligible=false
    assert.strictEqual(norm.laps[2].paceEligible, true);
    assert.strictEqual(norm.laps[2].cleanLapEligible, false);
    assert.strictEqual(norm.laps[2].fuelEligible, false);
    assert.strictEqual(norm.laps[2].fuelAdded, 30.0);
    // Lap 4 null fuel & caution: fuelLevel must be null (never 0), paceEligible=true, cleanLapEligible=false, fuelEligible=false
    assert.strictEqual(norm.laps[3].fuelLevel, null);
    assert.strictEqual(norm.laps[3].fuelUsed, null);
    assert.strictEqual(norm.laps[3].paceEligible, true);
    assert.strictEqual(norm.laps[3].cleanLapEligible, false);
    assert.strictEqual(norm.laps[3].fuelEligible, false);

    // Confirmed fuel averages exclude lap 3 (partial) and lap 4 (invalid)
    assert.strictEqual(norm.summary.bestCleanLap, 137.5);
    assert.strictEqual(norm.summary.avgCleanPace, 137.75);
    assert.strictEqual(norm.summary.confirmedFuelUsed, 6.0);
    assert.strictEqual(norm.summary.confirmedAvgFuelPerLap, 3.0);
    assert.strictEqual(norm.summary.totalFuelAdded, 30.0);
}

// 3. Missing session_info, malformed laps/stints/events, empty race log
{
    const malformed = normalizeRaceLog({
        session_info: null,
        laps: [null, 'bad', { lap_num: 1, lap_time: null, fuel_level: null }],
        stints: [null, 42],
        events: [null, []],
    });
    assert.strictEqual(malformed.meta.trackName, 'Unknown Track');
    assert.strictEqual(malformed.quality.malformedLapCount, 2);
    assert.strictEqual(malformed.quality.malformedStintCount, 2);
    assert.strictEqual(malformed.quality.malformedEventCount, 2);
    assert.strictEqual(malformed.laps[0].fuelLevel, null);
    assert.strictEqual(malformed.summary.bestCleanLap, null);

    const empty = normalizeRaceLog({});
    assert.strictEqual(empty.laps.length, 0);
    assert.strictEqual(empty.summary.confirmedFuelUsed, null);
}

// 4. 5,000-lap endurance normalization & downsampling
{
    const bigLaps = Array.from({ length: 5000 }, (_, i) => ({
        lap_num: i + 1,
        lap_time: 138.0 + (i % 5) * 0.1,
        fuel_level: 80.0 - (i % 25) * 2.5,
        fuel_used: 2.5,
        fuel_added: 0.0,
        fuel_valid: true,
        is_pit_lap: false,
        is_caution_lap: false,
    }));
    const t0 = Date.now();
    const bigNorm = normalizeRaceLog({ session_info: { schemaVersion: 2, sid: '5k' }, laps: bigLaps });
    const elapsedMs = Date.now() - t0;
    assert.strictEqual(bigNorm.laps.length, 5000);
    assert.strictEqual(downsampleSeries(bigNorm.laps, 400).length, 400);
    console.log(`PHASE 3.12.2 NORMALIZER TESTS PASSED (5000-lap normalize: ${elapsedMs} ms)`);
}

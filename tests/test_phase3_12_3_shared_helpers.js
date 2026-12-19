const assert = require('assert');
const {
    formatLapTime,
    formatDuration,
    assessLiveFuel,
    assessStreamFreshness,
} = require('../js/telemetry-normalizer');

// 1. Formatting
assert.strictEqual(formatLapTime(null), '--:--.---');
assert.strictEqual(formatLapTime(0), '--:--.---');
assert.strictEqual(formatLapTime(-1), '--:--.---');
assert.strictEqual(formatLapTime(NaN), '--:--.---');
assert.strictEqual(formatLapTime(Infinity), '--:--.---');
assert.strictEqual(formatLapTime(138.25), '2:18.250');
assert.strictEqual(formatDuration(null), '--');
assert.strictEqual(formatDuration(-5), '--');
assert.strictEqual(formatDuration(3665), '1h 1m 5s');

// 2. Live fuel: missing fuel_data_valid=false must NOT become 0.0 or invent 3.15 / 95.0 / 2700
const missingFuel = assessLiveFuel({ fuel: 0, fuel_data_valid: false, fuel_per_lap: 0, avg_lap_time: 0 }, {}, 5);
assert.strictEqual(missingFuel.fuelValid, false);
assert.strictEqual(missingFuel.fuelLevel, null);
assert.strictEqual(missingFuel.fuelPerLap, null);
assert.strictEqual(missingFuel.avgLapTime, null);
assert.strictEqual(missingFuel.lapsRemaining, null);
assert.strictEqual(missingFuel.sessionTimeRemain, null);

// 3. Valid live fuel
const validFuel = assessLiveFuel({
    fuel: 60.0, fuel_data_valid: true, fuel_capacity: 115.0,
    fuel_avg_5: 3.0, avg_lap_time: 120.0, session_time_remain: 1800,
}, {}, 5);
assert.strictEqual(validFuel.fuelValid, true);
assert.strictEqual(validFuel.fuelLevel, 60.0);
assert.strictEqual(validFuel.fuelPerLap, 3.0);
assert.strictEqual(validFuel.lapsRemaining, 20.0);
assert.strictEqual(validFuel.timeRemainingSec, 2400.0);
assert.strictEqual(validFuel.sessionTimeRemain, 1800);

// 4. Stream freshness exact boundaries (0, 15, 15.001, 45, 45.001) + missing, invalid, future, ms
const nowMs = 1700000100000;
assert.strictEqual(assessStreamFreshness({ timestamp: nowMs / 1000 }, nowMs).status, 'LIVE');
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs - 15000) / 1000 }, nowMs).status, 'LIVE');
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs - 15001) / 1000 }, nowMs).status, 'STALE');
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs - 45000) / 1000 }, nowMs).status, 'STALE');
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs - 45001) / 1000 }, nowMs).status, 'OFFLINE');
assert.strictEqual(assessStreamFreshness({ timestamp: nowMs - 10000 }, nowMs).status, 'LIVE'); // ms timestamp

// Missing, invalid, and future timestamps must NEVER be LIVE
assert.strictEqual(assessStreamFreshness({}, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: null }, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: 'bad' }, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: 0 }, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: -100 }, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs + 100) / 1000 }, nowMs).isFresh, false);
assert.strictEqual(assessStreamFreshness({ timestamp: (nowMs + 10000) / 1000 }, nowMs).status, 'UNKNOWN');

console.log('PHASE 3.12.3 SHARED HELPERS TESTS PASSED');

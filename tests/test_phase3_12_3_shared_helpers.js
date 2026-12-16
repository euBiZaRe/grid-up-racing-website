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
assert.strictEqual(formatLapTime(138.25), '2:18.250');
assert.strictEqual(formatDuration(null), '--');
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

// 4. Stream freshness
const now = 1700000100000;
assert.strictEqual(assessStreamFreshness({ timestamp: 1700000095 }, now).status, 'LIVE');
assert.strictEqual(assessStreamFreshness({ timestamp: 1700000075 }, now).status, 'STALE');
assert.strictEqual(assessStreamFreshness({ timestamp: 1700000000 }, now).status, 'OFFLINE');
assert.strictEqual(assessStreamFreshness({}, now).status, 'UNKNOWN');

console.log('PHASE 3.12.3 SHARED HELPERS TESTS PASSED');

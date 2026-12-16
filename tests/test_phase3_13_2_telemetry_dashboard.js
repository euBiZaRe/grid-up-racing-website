'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const normalizer = require('../js/telemetry-normalizer');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        console.log(`  [PASS] ${name}`);
        passed++;
    } catch (err) {
        console.error(`  [FAIL] ${name}: ${err.message}`);
        failed++;
    }
}

console.log('--- Phase 3.13.2 Live Engineering Dashboard Tests ---');

// 1. Pit state classification (TrkLoc enum & surface === 2 bug fix)
test('classifyPitState treats surface=2 (approaching_pits) as approachingPits, NOT inPit', () => {
    const res = normalizer.classifyPitState({ surface: 2 }, { lap_had_pit: false });
    assert.strictEqual(res.code, 'APPROACHING_PITS');
    assert.strictEqual(res.approachingPits, true);
    assert.strictEqual(res.inPit, false);
});

test('classifyPitState handles TrkLoc enum values -1, 0, 1, 3 and explicit inPit', () => {
    assert.strictEqual(normalizer.classifyPitState({ surface: -1 }).code, 'NOT_IN_WORLD');
    const off = normalizer.classifyPitState({ surface: 0 });
    assert.strictEqual(off.code, 'OFF_TRACK');
    assert.strictEqual(off.offTrack, true);
    assert.strictEqual(off.inPit, false);

    const stall = normalizer.classifyPitState({ surface: 1 });
    assert.strictEqual(stall.code, 'IN_PIT_STALL');
    assert.strictEqual(stall.inPit, true);

    const lane = normalizer.classifyPitState({ surface: 3, inPit: true });
    assert.strictEqual(lane.code, 'PIT_LANE');
    assert.strictEqual(lane.inPit, true);

    const track = normalizer.classifyPitState({ surface: 3 });
    assert.strictEqual(track.code, 'ON_TRACK');
    assert.strictEqual(track.inPit, false);

    const unk = normalizer.classifyPitState({});
    assert.strictEqual(unk.code, 'UNKNOWN');
    assert.strictEqual(unk.inPit, false);
});

// 2. Simulator flags decoding
test('decodeSimulatorFlags decodes bitmasks and string/array flags', () => {
    const bitRes = normalizer.decodeSimulatorFlags(0x0008 | 0x4000, 0x100000);
    assert.strictEqual(bitRes.hasCaution, true);
    assert.strictEqual(bitRes.hasRepair, true);
    assert.strictEqual(bitRes.hasPenalty, false);
    assert.ok(bitRes.flags.some(f => f.code === 'YELLOW'));
    assert.ok(bitRes.flags.some(f => f.code === 'CAUTION'));
    assert.ok(bitRes.flags.some(f => f.code === 'REPAIR'));

    const strRes = normalizer.decodeSimulatorFlags('blue, black', ['FURLED']);
    assert.strictEqual(strRes.hasBlue, true);
    assert.strictEqual(strRes.hasPenalty, true);

    const emptyRes = normalizer.decodeSimulatorFlags(0, null);
    assert.strictEqual(emptyRes.flags.length, 0);
});

// 3. Fuel & freshness boundaries
test('assessStreamFreshness enforces mutually exclusive LIVE/STALE/OFFLINE boundaries', () => {
    const now = 1790000000000;
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 }, now).status, 'LIVE');
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 - 15 }, now).status, 'LIVE');
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 - 15.001 }, now).status, 'STALE');
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 - 45 }, now).status, 'STALE');
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 - 45.001 }, now).status, 'OFFLINE');
    assert.strictEqual(normalizer.assessStreamFreshness({ timestamp: now / 1000 + 5 }, now).status, 'UNKNOWN');
    assert.strictEqual(normalizer.assessStreamFreshness({}, now).status, 'UNKNOWN');
});

// 4. telemetry.html engineering dashboard structure & constraints
const htmlPath = path.join(__dirname, '..', 'telemetry.html');
const html = fs.readFileSync(htmlPath, 'utf8');

test('telemetry.html loads tokens.css, core.css, and normalizer v3', () => {
    assert.ok(html.includes('css/tokens.css'), 'missing tokens.css');
    assert.ok(html.includes('css/core.css'), 'missing core.css');
    assert.ok(html.includes('js/telemetry-normalizer.js?v=20261216v3'), 'missing normalizer v3');
});

test('telemetry.html contains ZERO tyre monitoring panels or tyre fields', () => {
    assert.strictEqual(html.includes('Chassis & Tyre Telemetry'), false, 'tyre panel heading must be removed');
    assert.strictEqual(html.includes('health.tyres'), false, 'health.tyres must be removed');
    assert.strictEqual(html.includes('lfPress'), false, 'lfPress must be removed');
    assert.strictEqual(html.includes('rfPress'), false, 'rfPress must be removed');
    assert.strictEqual(html.includes('lrPress'), false, 'lrPress must be removed');
    assert.strictEqual(html.includes('rrPress'), false, 'rrPress must be removed');
});

test('telemetry.html includes Engine Monitoring, Fuel 3/5/10 averages & sparkline, and Team Strip', () => {
    assert.ok(html.includes('engine-monitoring-panel'), 'missing engine monitoring panel');
    assert.ok(html.includes('eng-water-'), 'missing water temp element');
    assert.ok(html.includes('eng-oilt-'), 'missing oil temp element');
    assert.ok(html.includes('eng-oilp-'), 'missing oil press element');
    assert.ok(html.includes('tel-fuel-avg3'), 'missing 3-lap fuel avg');
    assert.ok(html.includes('tel-fuel-avg5'), 'missing 5-lap fuel avg');
    assert.ok(html.includes('tel-fuel-avg10'), 'missing 10-lap fuel avg');
    assert.ok(html.includes('tel-fuel-quality'), 'missing fuel quality indicator');
    assert.ok(html.includes('tel-fuel-sparkline'), 'missing fuel sparkline');
    assert.ok(html.includes('team-drivers-strip'), 'missing team drivers comparison strip');
});

test('telemetry.html fixes surface===2 pit bug and uses rAF coalescing + targeted DOM updates', () => {
    assert.strictEqual(html.includes('d.surface === 2 || d.surface === 1'), false, 'legacy surface===2 pit bug still present');
    assert.ok(html.includes('classifyPitState'), 'missing classifyPitState usage');
    assert.ok(html.includes('decodeSimulatorFlags'), 'missing decodeSimulatorFlags usage');
    assert.ok(html.includes('scheduleRender'), 'missing rAF scheduleRender coalescing');
    assert.ok(html.includes('renderedCardSignature'), 'missing targeted DOM card signature');
    assert.ok(html.includes('pagehide'), 'missing pagehide listener cleanup');
});

console.log(`\nPhase 3.13.2 Summary: ${passed} Passed, ${failed} Failed`);
if (failed > 0) process.exit(1);

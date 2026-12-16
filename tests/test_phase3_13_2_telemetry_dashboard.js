'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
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

console.log('--- Phase 3.13.2.2 Behavioural Engineering Dashboard Tests ---');

// 1. Fuel Integrity & Fuel History
test('assessLiveFuel rejects invalid fuel_data_valid and never invents burn/laps/time', () => {
    const res = normalizer.assessLiveFuel({
        fuel: 42.5,
        fuel_capacity: 100,
        fuel_per_lap: 3.1,
        fuel_per_hour: 115,
        avg_lap_time: 95,
        fuel_data_valid: false,
    });
    assert.strictEqual(res.fuelValid, false);
    assert.strictEqual(res.fuelLevel, null);
    assert.strictEqual(res.fuelPerLap, null);
    assert.strictEqual(res.fuelPerHour, null);
    assert.strictEqual(res.lapsRemaining, null);
    assert.strictEqual(res.timeRemainingSec, null);
});

test('assessLiveFuel handles null/zero fuel, invalid consumption, and missing lap time', () => {
    const nullFuel = normalizer.assessLiveFuel({ fuel: null, fuel_per_lap: 3.0, avg_lap_time: 92 });
    assert.strictEqual(nullFuel.fuelValid, false);
    assert.strictEqual(nullFuel.lapsRemaining, null);

    const zeroFuel = normalizer.assessLiveFuel({ fuel: 0, fuel_per_lap: 3.0, avg_lap_time: 92 });
    assert.strictEqual(zeroFuel.fuelValid, true);
    assert.strictEqual(zeroFuel.fuelLevel, 0);
    assert.strictEqual(zeroFuel.lapsRemaining, null);

    const noBurn = normalizer.assessLiveFuel({ fuel: 50, fuel_per_lap: 0, avg_lap_time: 92 });
    assert.strictEqual(noBurn.fuelPerLap, null);
    assert.strictEqual(noBurn.lapsRemaining, null);
    assert.strictEqual(noBurn.timeRemainingSec, null);

    const noLapTime = normalizer.assessLiveFuel({ fuel: 30, fuel_per_lap: 3.0 });
    assert.strictEqual(noLapTime.lapsRemaining, 10);
    assert.strictEqual(noLapTime.fuelPerHour, null);
    assert.strictEqual(noLapTime.timeRemainingSec, null);
});

test('assessLiveFuel uses fuel_per_hour_sdk and rolling averages when valid', () => {
    const res = normalizer.assessLiveFuel({
        fuel: 45,
        fuel_capacity: 110,
        fuel_per_lap: 3.5,
        fuel_avg_3: 3.0,
        fuel_per_hour_sdk: 120,
        avg_lap_time: 90,
        fuel_data_valid: true,
    }, {}, 3);
    assert.strictEqual(res.fuelValid, true);
    assert.strictEqual(res.fuelPerLap, 3.0);
    assert.strictEqual(res.fuelPerHour, 120);
    assert.strictEqual(res.lapsRemaining, 15);
    assert.strictEqual(res.timeRemainingSec, 1350);
});

test('sanitizeFuelHistory rejects malformed, non-finite, insufficient, and remaining-fuel (entry.fuel) fields', () => {
    assert.strictEqual(normalizer.sanitizeFuelHistory(null).valid, false);
    assert.strictEqual(normalizer.sanitizeFuelHistory([]).valid, false);
    assert.strictEqual(normalizer.sanitizeFuelHistory([3.1]).valid, false);
    assert.strictEqual(normalizer.sanitizeFuelHistory([NaN, -1, 0, Infinity, 'bad']).valid, false);
    assert.strictEqual(normalizer.sanitizeFuelHistory([{ fuel: 45.2 }, { fuel: 42.1 }]).valid, false);

    const mixed = normalizer.sanitizeFuelHistory([
        { lap: 5, fuel_used: 3.1 },
        { lap: 3, fuel_used: 3.3 },
        { lap: 4, fuel: 40.0 }, // ignored because it is remaining fuel, not fuel_used
        { lap: 4, fuel_used: 3.2 },
    ]);
    assert.strictEqual(mixed.valid, true);
    assert.deepStrictEqual(mixed.values, [3.3, 3.2, 3.1]);
});

// 2. Simulator Flags
test('decodeSimulatorFlags maps all bridge_logic tokens and deduplicates against bitmasks', () => {
    const tokens = normalizer.decodeSimulatorFlags(0, ['meatball', 'black', 'dq', 'black_white', 'blue', 'yellow']);
    assert.strictEqual(tokens.hasRepair, true);
    assert.strictEqual(tokens.hasPenalty, true);
    assert.strictEqual(tokens.hasBlue, true);
    assert.strictEqual(tokens.hasCaution, true);
    assert.ok(tokens.flags.some(f => f.code === 'REPAIR'));
    assert.ok(tokens.flags.some(f => f.code === 'BLACK'));
    assert.ok(tokens.flags.some(f => f.code === 'DISQUALIFY'));
    assert.ok(tokens.flags.some(f => f.code === 'FURLED'));

    // Equivalent bitmask + string tokens must not duplicate, while distinct flags are preserved
    const dedup = normalizer.decodeSimulatorFlags(0x00100000 | 0x00004000, ['meatball', 'yellow']);
    assert.strictEqual(dedup.flags.filter(f => f.code === 'REPAIR').length, 1);
    assert.ok(dedup.flags.some(f => f.code === 'CAUTION'));
    assert.ok(dedup.flags.some(f => f.code === 'YELLOW'));

    // Unknown token stays clearly labelled as unknown
    const unk = normalizer.decodeSimulatorFlags(0, ['mystery_flag']);
    assert.strictEqual(unk.flags.length, 1);
    assert.strictEqual(unk.flags[0].tone, 'info');
    assert.ok(unk.flags[0].label.startsWith('Unknown:'));
});

// 3. Pit Classification
test('classifyPitState handles TrkLoc enum, approaching_pits (2), spectating, and missing values', () => {
    assert.strictEqual(normalizer.classifyPitState({ surface: 2 }).inPit, false);
    assert.strictEqual(normalizer.classifyPitState({ surface: 2 }).approachingPits, true);
    assert.strictEqual(normalizer.classifyPitState({ surface: 1 }).inPit, true);
    assert.strictEqual(normalizer.classifyPitState({ surface: 3, inPit: true }).inPit, true);
    assert.strictEqual(normalizer.classifyPitState({ surface: 0 }).offTrack, true);
    assert.strictEqual(normalizer.classifyPitState({ surface: -1 }).code, 'NOT_IN_WORLD');
    assert.strictEqual(normalizer.classifyPitState({}, { isSpectating: true, lap_had_pit: true }).isSpectating, true);
});

// 4. Behavioural Execution of telemetry.html Runtime (Lifecycle, Rendering, Fuel, Engine)
function makeFakeEl(id) {
    return {
        id: id || '',
        innerHTML: '',
        innerText: '',
        textContent: '',
        value: 'gridUp_sim',
        checked: false,
        disabled: false,
        href: '',
        className: '',
        classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
        style: {},
        children: [],
        addEventListener() {},
        querySelector() { return null; },
        closest() { return null; },
        scrollIntoView() {},
        scrollTo() {},
        setAttribute() {},
        appendChild() {},
        getBoundingClientRect: () => ({ width: 300, height: 100 }),
        getContext: () => ({
            clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
            stroke() {}, fillRect() {}, arc() {}, fill() {}, fillText() {}, scale() {},
            save() {}, restore() {}, translate() {}, setLineDash() {}, createLinearGradient: () => ({ addColorStop() {} }),
        }),
    };
}

function createTelemetryHarness() {
    const htmlPath = path.join(__dirname, '..', 'telemetry.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    // Extract the main inline dashboard script (largest <script> block)
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    const pagehideScript = scripts.find(s => s.includes('pagehide')) || '';
    const mainScript = scripts.reduce((a, b) => (b.length > a.length ? b : a), '');

    const elements = new Map();
    const getEl = (id) => {
        if (id === 'telemetry-layout-container') {
            const tc = elements.get('telemetry-content');
            if (!tc || !tc.innerHTML.includes('telemetry-layout-container')) return null;
        }
        if (!elements.has(id)) {
            const el = makeFakeEl(id);
            if (id === 'drivers-container') {
                el.querySelector = (sel) => (sel === '.telemetry-driver-card' && el.innerHTML.includes('telemetry-driver-card')) ? makeFakeEl('card') : null;
            }
            elements.set(id, el);
        }
        return elements.get(id);
    };

    const listenersByPath = new Map();
    let offCount = 0;
    let rafCounter = 1;
    const rafQueue = new Map();
    const cancelledRafs = new Set();
    let intervalCounter = 1;
    const clearedIntervals = new Set();
    const eventHandlers = {};

    const fakeDocument = {
        readyState: 'complete',
        body: makeFakeEl('body'),
        getElementById: (id) => getEl(id),
        createElement: (tag) => {
            const el = makeFakeEl(tag);
            el.querySelector = () => makeFakeEl('card');
            return el;
        },
        createElementNS: () => makeFakeEl('svg'),
        addEventListener: (ev, fn) => { eventHandlers[ev] = fn; },
    };

    const fakeFirebaseApp = {
        name: 'telemetry',
        database: () => ({
            ref: (dbPath) => ({
                on: (ev, cb) => {
                    listenersByPath.set(dbPath, cb);
                },
                once: (ev, cb) => {
                    cb({ val: () => null });
                },
                off: () => { offCount++; },
            }),
        }),
    };

    const sandbox = {
        console: { log() {}, warn() {}, error: (...a) => console.error('[VM]', ...a) },
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        JSON,
        Date,
        CSS: { escape: (s) => s },
        encodeURIComponent,
        GridUpTelemetryNormalizer: normalizer,
        lucide: { createIcons() {} },
        localStorage: { getItem: () => null, setItem() {} },
        document: fakeDocument,
        firebase: {
            apps: [fakeFirebaseApp],
            database: () => fakeFirebaseApp.database(),
        },
        requestAnimationFrame: (cb) => {
            const id = rafCounter++;
            rafQueue.set(id, cb);
            return id;
        },
        cancelAnimationFrame: (id) => {
            cancelledRafs.add(id);
            rafQueue.delete(id);
        },
        setInterval: () => intervalCounter++,
        clearInterval: (id) => { clearedIntervals.add(id); },
        setTimeout,
        clearTimeout,
        fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    };
    sandbox.window = sandbox;
    sandbox.window.addEventListener = (ev, fn) => { eventHandlers[ev] = fn; };

    vm.runInNewContext(pagehideScript + '\n' + mainScript, sandbox);
    sandbox.setupFirebaseListeners('gridUp_sim');

    return {
        sandbox,
        getEl,
        listenersByPath,
        getOffCount: () => offCount,
        rafQueue,
        cancelledRafs,
        clearedIntervals,
        eventHandlers,
        flushRaf() {
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb();
        },
    };
}

test('telemetry.html runtime: neutral engine state, invalid fuel suppression, and populated multi-driver state', () => {
    const h = createTelemetryHarness();
    const nowSec = Math.floor(Date.now() / 1000);

    // Trigger stream for team gridUp_sim with 2 drivers: one valid, one invalid fuel
    const streamsCb = h.listenersByPath.get('teams/gridUp_sim/streams');
    assert.ok(typeof streamsCb === 'function', 'streams listener should be registered');

    streamsCb({
        val: () => ({
            m1: {
                timestamp: nowSec,
                is_live: true,
                session: { sid: 101, trackName: 'Spa', trackId: 47 },
                telemetry: {
                    timestamp: nowSec,
                    speed: 65,
                    gear: 4,
                    rpm: 7200,
                    lap: 5,
                    carNum: '64',
                    fuel: 42.0,
                    fuel_capacity: 100,
                    fuel_per_lap: 3.0,
                    fuel_avg_3: 2.95,
                    fuel_avg_5: 3.02,
                    fuel_avg_10: 3.05,
                    fuel_data_valid: false, // INVALID FUEL
                    fuel_history: [3.1, 3.0, 2.9],
                    session_flags: 0x0008,
                    target_flags: ['meatball', 'yellow'],
                    health: { waterTemp: 130, oilTemp: 140, oilPress: 0.4 },
                    playerIdx: 0,
                    drivers: {
                        0: { carIdx: 0, name: 'Driver A', carNum: '64', surface: 2, pos: 1, classPos: 1, lap: 5, progress: 0.4, isPlayer: true },
                    },
                },
            },
            m2: {
                timestamp: nowSec,
                is_live: true,
                session: { sid: 101, trackName: 'Spa', trackId: 47 },
                telemetry: {
                    timestamp: nowSec,
                    speed: 55,
                    gear: 3,
                    rpm: 6500,
                    lap: 4,
                    carNum: '65',
                    fuel: 60.0,
                    fuel_data_valid: true,
                    playerIdx: 1,
                    drivers: {
                        1: { carIdx: 1, name: 'Driver B', carNum: '65', surface: 1, pos: 2, classPos: 2, lap: 4, progress: 0.2, isPlayer: true },
                    },
                },
            },
        }),
    });

    h.flushRaf();

    // Verify invalid fuel does NOT fall back to 3.2 L/lap or 90s lap time
    assert.strictEqual(h.getEl('tel-fuel-burn-rate').textContent, '--');
    assert.strictEqual(h.getEl('tel-fuel-lapsrem-val').textContent, '--');
    assert.strictEqual(h.getEl('tel-fuel-timerem-val').textContent, '--:--');
    assert.strictEqual(h.getEl('tel-fuel-quality').textContent, 'UNVERIFIED');

    // Verify Engine monitoring produces no danger/warn classes even at extreme temps
    const driversHtml = h.getEl('drivers-container').innerHTML;
    assert.strictEqual(driversHtml.includes('is-danger'), false);
    assert.strictEqual(driversHtml.includes('is-warn'), false);

    // Verify Team Strip rendered both drivers and Standings fixed surface===2 (APP, not PIT)
    assert.ok(h.getEl('team-drivers-strip').innerHTML.includes('#64'));
    assert.ok(h.getEl('team-drivers-strip').innerHTML.includes('#65'));
    assert.ok(h.getEl('standings-body').innerHTML.includes('pit-badge-app'));

    // Verify duplicate flags suppressed while distinct flags preserved
    const flagsHtml = h.getEl('cmd-flags-bar').innerHTML;
    assert.strictEqual((flagsHtml.match(/Yellow Flag/g) || []).length, 1);
    assert.ok(flagsHtml.includes('Meatball / Repair'));
});

test('telemetry.html runtime: team switch cancels pending rAF, rejects old-team callbacks, and pagehide cleanup is idempotent', () => {
    const h = createTelemetryHarness();
    const oldStreamsCb = h.listenersByPath.get('teams/gridUp_sim/streams');

    // Queue a pending rAF render on old team, then switch team
    const baseRafCount = h.rafQueue.size;
    oldStreamsCb({ val: () => ({ mOld: { timestamp: Math.floor(Date.now() / 1000), is_live: true, telemetry: {} } }) });
    assert.strictEqual(h.rafQueue.size, baseRafCount + 1);

    h.sandbox.setupFirebaseListeners('gridUp_red');
    assert.ok(h.cancelledRafs.size >= 1, 'pendingRenderFrame must be cancelled on team switch');

    // Old-team callback firing after team switch must be ignored
    const afterSwitchRafCount = h.rafQueue.size;
    oldStreamsCb({ val: () => ({ mOld: { timestamp: Math.floor(Date.now() / 1000), is_live: true, telemetry: {} } }) });
    assert.strictEqual(h.rafQueue.size, afterSwitchRafCount, 'stale team callback must not schedule render');

    // Trigger pagehide cleanup twice (idempotent)
    h.eventHandlers.pagehide();
    const offAfterFirst = h.getOffCount();
    const cancelledAfterFirst = h.cancelledRafs.size;
    h.eventHandlers.pagehide();
    assert.ok(offAfterFirst >= 2, 'RTDB listeners detached on pagehide');
    assert.strictEqual(h.getOffCount(), offAfterFirst, 'repeated cleanup must be idempotent');
    assert.ok(cancelledAfterFirst >= 2, 'traceAnimFrame and trackMapAnimFrame cancelled on pagehide');
    assert.ok(h.clearedIntervals.size >= 1, 'presenceCheckInterval cleared on pagehide');
});

test('telemetry.html runtime: valid fuel strategy, stale stream suppression, spectating, and 5Hz canvas preservation', () => {
    const h = createTelemetryHarness();
    const nowSec = Math.floor(Date.now() / 1000);
    const streamsCb = h.listenersByPath.get('teams/gridUp_sim/streams');

    // Valid fuel + spectating driver
    streamsCb({
        val: () => ({
            mSpec: {
                timestamp: nowSec,
                is_live: true,
                session: { sid: 202, trackName: 'Monza', trackId: 12 },
                telemetry: {
                    timestamp: nowSec,
                    speed: 70,
                    gear: 5,
                    rpm: 7800,
                    lap: 10,
                    carNum: '88',
                    isSpectating: true,
                    spectatingCarNum: '88',
                    spectatingDriverName: 'Alex Spec',
                    fuel: 45.0,
                    fuel_capacity: 100,
                    fuel_per_lap: 3.0,
                    fuel_avg_3: 3.0,
                    fuel_avg_5: 3.0,
                    fuel_avg_10: 3.0,
                    fuel_per_hour_sdk: 120,
                    avg_lap_time: 90,
                    fuel_data_valid: true,
                    fuel_history: [3.1, 3.0, 2.9],
                    playerIdx: 0,
                    drivers: {
                        0: { carIdx: 0, name: 'Alex Spec', carNum: '88', surface: 3, pos: 1, classPos: 1, lap: 10, progress: 0.5, isPlayer: false },
                    },
                },
            },
        }),
    });
    h.flushRaf();

    assert.strictEqual(h.getEl('tel-fuel-burn-rate').textContent, '3.00L');
    assert.strictEqual(h.getEl('tel-fuel-lapsrem-val').textContent, '15.0');
    assert.strictEqual(h.getEl('tel-fuel-quality').textContent, 'MEASURED');
    assert.ok(h.getEl('tel-fuel-sparkline').innerHTML.includes('<svg'));
    assert.ok(h.getEl('drivers-container').innerHTML.includes('Spectating'));

    // Stale stream (30s old): must suppress live fuel strategy numbers
    streamsCb({
        val: () => ({
            mSpec: {
                timestamp: nowSec - 30,
                is_live: true,
                session: { sid: 202, trackName: 'Monza', trackId: 12 },
                telemetry: {
                    timestamp: nowSec - 30,
                    fuel: 45.0,
                    fuel_capacity: 100,
                    fuel_per_lap: 3.0,
                    fuel_data_valid: true,
                },
            },
        }),
    });
    h.flushRaf();
    assert.strictEqual(h.getEl('tel-fuel-quality').textContent, 'STALE');
    assert.strictEqual(h.getEl('tel-fuel-lapsrem-val').textContent, '--');
});

test('fuel.html eliminates idle SAFE TO FINISH / 58m defaults and suppresses invalid/stale strategy outputs', () => {
    const fuelHtml = fs.readFileSync(path.join(__dirname, '..', 'fuel.html'), 'utf8');
    assert.ok(fuelHtml.includes('FUEL DATA UNAVAILABLE'), 'fuel.html default status must be FUEL DATA UNAVAILABLE');
    assert.strictEqual(fuelHtml.includes('~58m (32 Laps)'), false, 'fuel.html must not contain hardcoded ~58m (32 Laps)');
    assert.ok(fuelHtml.includes('renderUnavailableFuelState'), 'fuel.html must define renderUnavailableFuelState');
    assert.ok(fuelHtml.includes('assessStreamFreshness'), 'fuel.html must check stream freshness');
});

test('data-center.html removes all tyre-health/thermal UI and uses Engine Monitoring + classifyPitState', () => {
    const dcHtml = fs.readFileSync(path.join(__dirname, '..', 'data-center.html'), 'utf8');
    assert.strictEqual(dcHtml.includes('TYRE & BRAKE THERMAL CENTRE'), false, 'tyre panel heading must be removed');
    assert.strictEqual(dcHtml.includes('Tyre & Brake Thermal Centre'), false, 'stale tyre comment must be removed');
    assert.strictEqual(dcHtml.includes('tyre-card-'), false, 'tyre cards must be removed');
    assert.strictEqual(dcHtml.includes('health.tyres'), false, 'health.tyres must be removed');
    assert.strictEqual(dcHtml.includes('renderTyreThermal'), false, 'renderTyreThermal must be removed');
    assert.ok(dcHtml.includes('css/tokens.css'), 'data-center.html must link css/tokens.css');
    assert.ok(dcHtml.includes('dc-engine-panel'), 'data-center.html must include dc-engine-panel');
    assert.ok(dcHtml.includes('engine-oil-press'), 'data-center.html must include engine-oil-press');
    assert.ok(dcHtml.includes('dc-flags-strip'), 'data-center.html must include dc-flags-strip');
    assert.ok(dcHtml.includes('classifyPitState'), 'data-center.html must use classifyPitState');
});

test('fuel.html behavioural verification: manual validation, zero fuel, invalid/stale/offline, and stream recovery', () => {
    const fuelHtml = fs.readFileSync(path.join(__dirname, '..', 'fuel.html'), 'utf8');
    const scriptMatch = fuelHtml.match(/<!-- SCRIPT ENGINE -->[\s\S]*?<script>([\s\S]*?)<\/script>\s*<\/body>/);
    assert.ok(scriptMatch, 'fuel.html inline script must be present');

    // Strip firebase/DOM boot if any, expose renderAll/renderManualMode/state setters
    let code = scriptMatch[1].replace(/\/\/ Boot[\s\S]*$/m, '');

    const elements = new Map();
    const getEl = (id) => {
        if (!elements.has(id)) {
            elements.set(id, {
                id,
                textContent: '',
                innerHTML: '',
                value: '',
                className: '',
                style: {},
                dataset: {},
                width: 300,
                height: 150,
                parentElement: { clientWidth: 300, clientHeight: 150 },
                getBoundingClientRect: () => ({ width: 300, height: 150 }),
                getContext: () => ({
                    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
                    fillRect() {}, fillText() {}, arc() {}, fill() {}, closePath() {},
                    setLineDash() {}, scale() {},
                    createLinearGradient: () => ({ addColorStop() {} }),
                }),
                classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
                addEventListener() {},
                querySelectorAll() { return []; },
                querySelector() { return null; },
                appendChild() {},
            });
        }
        return elements.get(id);
    };

    const normalizer = require(path.join(__dirname, '..', 'js', 'telemetry-normalizer.js'));
    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        URL,
        URLSearchParams,
        document: {
            getElementById: getEl,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
        },
        window: {
            location: { search: '', pathname: '/fuel.html', href: 'https://gridup.online/fuel.html', toString: () => 'https://gridup.online/fuel.html' },
            history: { replaceState() {} },
            GridUpTelemetryNormalizer: normalizer,
            addEventListener() {},
        },
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async () => ({ ok: true, json: async () => ({}) }),
        requestAnimationFrame: (fn) => fn(),
        setTimeout,
        clearTimeout,
    };
    ctx.window.document = ctx.document;
    ctx.location = ctx.window.location;
    ctx.history = ctx.window.history;
    vm.createContext(ctx);
    vm.runInContext(
        code + `\n;this.__fuelTest = { setStreams: (s, d) => { currentStreams = s; currentDrivers = d || {}; }, setManual: (v) => { isManualMode = v; }, renderAll, renderManualMode };`,
        ctx
    );

    const api = ctx.__fuelTest;

    // 1. Idle / no stream
    api.setManual(false);
    api.setStreams({}, {});
    api.renderAll();
    assert.strictEqual(getEl('strategy-status-title').textContent, 'FUEL DATA UNAVAILABLE');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');

    // 2. Invalid live fuel
    const nowSec = Math.floor(Date.now() / 1000);
    api.setStreams(
        { m1: { timestamp: nowSec, driver: 'Driver A', telemetry: { timestamp: nowSec, fuel: 0, fuel_capacity: 100, fuel_data_valid: false, drivers: { 0: { carNum: '7', name: 'Driver A', isPlayer: true } } } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');
    assert.strictEqual(getEl('strategy-status-title').textContent, 'UNVERIFIED FUEL DATA');

    // 3. Stale stream (30s old)
    api.setStreams(
        { m1: { timestamp: nowSec - 30, driver: 'Driver A', telemetry: { timestamp: nowSec - 30, fuel: 40, fuel_capacity: 100, fuel_per_lap: 3.0, fuel_data_valid: true } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('strategy-status-title').textContent, 'STALE TELEMETRY STREAM');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');

    // 4. Offline stream (60s old)
    api.setStreams(
        { m1: { timestamp: nowSec - 60, driver: 'Driver A', telemetry: { timestamp: nowSec - 60, fuel: 40, fuel_capacity: 100, fuel_per_lap: 3.0, fuel_data_valid: true } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('strategy-status-title').textContent, 'STREAM OFFLINE');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');

    // 5. Missing fuel_per_lap must not fabricate 3.2 L/lap burn
    api.setStreams(
        { m1: { timestamp: nowSec, driver: 'Driver A', telemetry: { timestamp: nowSec, fuel: 40, fuel_capacity: 100, fuel_per_lap: null, fuel_data_valid: true, avg_lap_time: 90, drivers: { 0: { carNum: '7', name: 'Driver A', isPlayer: true } } } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('hero-fuel-per-lap').textContent, '--');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');

    // 6. Zero measured fuel (valid): fuelLevel is 0.0 L, lapsRemaining is null ('--') per assessLiveFuel
    api.setStreams(
        { m1: { timestamp: nowSec, driver: 'Driver A', telemetry: { timestamp: nowSec, fuel: 0, fuel_capacity: 100, fuel_per_lap: 3.0, fuel_data_valid: true, avg_lap_time: 90, session_time_remain: 600, drivers: { 0: { carNum: '7', name: 'Driver A', isPlayer: true } } } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('hero-fuel-rem').textContent, '0.0 L');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');

    // 7. Stream recovery after offline interruption
    api.setStreams(
        { m1: { timestamp: nowSec, driver: 'Driver A', telemetry: { timestamp: nowSec, fuel: 45, fuel_capacity: 100, fuel_per_lap: 3.0, fuel_data_valid: true, avg_lap_time: 90, session_time_remain: 600, drivers: { 0: { carNum: '7', name: 'Driver A', isPlayer: true } } } } },
        { m1: { status: 'online', lastActive: Date.now() } }
    );
    api.renderAll();
    assert.strictEqual(getEl('hero-fuel-rem').textContent, '45.0 L');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '15.0');

    // 8. Valid manual mode with 0 fuel remaining (must NOT fall back to 42.5)
    api.setManual(true);
    getEl('manual-race-mins').value = '45';
    getEl('manual-lap-time').value = '90';
    getEl('manual-fuel-current').value = '0';
    getEl('manual-fuel-burn').value = '3.0';
    getEl('manual-tank-cap').value = '100';
    api.renderManualMode();
    assert.strictEqual(getEl('hero-fuel-rem').textContent, '0.0 L');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '0.0');

    // 9. Invalid manual inputs (empty / negative / NaN) must render INVALID MANUAL INPUT
    getEl('manual-fuel-current').value = '';
    api.renderManualMode();
    assert.strictEqual(getEl('strategy-status-title').textContent, 'INVALID MANUAL INPUT');
    assert.strictEqual(getEl('hero-fuel-rem').textContent, '--');

    getEl('manual-fuel-current').value = '-5';
    api.renderManualMode();
    assert.strictEqual(getEl('strategy-status-title').textContent, 'INVALID MANUAL INPUT');
    assert.strictEqual(getEl('hero-laps-rem').textContent, '--');
});

test('data-center.html renderEngineAndFlags renders 0 bar oil pressure and masks null/NaN/negative', () => {
    const dcHtml = fs.readFileSync(path.join(__dirname, '..', 'data-center.html'), 'utf8');
    const fnMatch = dcHtml.match(/function renderEngineAndFlags\(tel, targetDriver\) \{[\s\S]*?\n        \}/);
    assert.ok(fnMatch, 'renderEngineAndFlags must exist in data-center.html');

    const els = new Map();
    const getEl = (id) => {
        if (!els.has(id)) els.set(id, { textContent: '', innerHTML: '', className: '' });
        return els.get(id);
    };
    const normalizer = require(path.join(__dirname, '..', 'js', 'telemetry-normalizer.js'));
    const ctx = {
        useImperial: false,
        document: { getElementById: getEl },
        window: { GridUpTelemetryNormalizer: normalizer },
        escapeHtml: (s) => String(s),
    };
    vm.createContext(ctx);
    vm.runInContext(fnMatch[0], ctx);

    ctx.renderEngineAndFlags({ health: { waterTemp: 85, oilTemp: 95, oilPress: 0 } }, {});
    assert.strictEqual(getEl('engine-water-temp').textContent, '85°C');
    assert.strictEqual(getEl('engine-oil-temp').textContent, '95°C');
    assert.strictEqual(getEl('engine-oil-press').textContent, '0.0 bar');

    ctx.useImperial = true;
    ctx.renderEngineAndFlags({ health: { waterTemp: null, oilTemp: NaN, oilPress: 0 } }, {});
    assert.strictEqual(getEl('engine-water-temp').textContent, '--');
    assert.strictEqual(getEl('engine-oil-temp').textContent, '--');
    assert.strictEqual(getEl('engine-oil-press').textContent, '0.0 PSI');

    ctx.renderEngineAndFlags({ health: { waterTemp: -1, oilTemp: undefined, oilPress: -0.5 } }, {});
    assert.strictEqual(getEl('engine-water-temp').textContent, '--');
    assert.strictEqual(getEl('engine-oil-press').textContent, '--');
});

test('Phase 3.13.3.5 admin.html, m2rc-admin.html, and css/admin.css enforce GRiD UP design tokens without cyan gradients', () => {
    const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
    const m2rcHtml = fs.readFileSync(path.join(__dirname, '..', 'm2rc-admin.html'), 'utf8');
    const adminCss = fs.readFileSync(path.join(__dirname, '..', 'css', 'admin.css'), 'utf8');

    assert.strictEqual(adminHtml.includes('--primary: #00d2ff'), false, 'admin.html must not override --primary with cyan');
    assert.strictEqual(adminHtml.includes('linear-gradient(135deg, #00d2ff'), false, 'admin.html must not define cyan --primary-gradient');
    assert.ok(adminHtml.includes('css/admin.css?v=20261216v1'), 'admin.html must load updated css/admin.css');
    assert.ok(m2rcHtml.includes('css/admin.css?v=20261216v1'), 'm2rc-admin.html must load updated css/admin.css');

    assert.ok(adminCss.includes('body.admin-page .modal-glass'), 'css/admin.css must harmonise .modal-glass');
    assert.ok(adminCss.includes('body.admin-page .tb-driver-card'), 'css/admin.css must harmonise Team Builder cards');
    assert.ok(adminCss.includes('body.admin-page .tb-bottom-bar'), 'css/admin.css must harmonise Team Builder bottom bar');
    assert.ok(adminCss.includes('body.admin-page .btn-primary'), 'css/admin.css must harmonise .btn-primary');
});

test('Phase 3.13.3.5.1 admin overview, responsive split grids, sticky summary bar, and M2RC UX contracts', () => {
    const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
    const m2rcHtml = fs.readFileSync(path.join(__dirname, '..', 'm2rc-admin.html'), 'utf8');
    const adminCss = fs.readFileSync(path.join(__dirname, '..', 'css', 'admin.css'), 'utf8');

    assert.ok(adminHtml.includes('id="admin-ops-overview"'), 'admin.html must include Operations Overview strip');
    assert.ok(adminHtml.includes('id="admin-section-desc"'), 'admin.html must include section context description');
    assert.ok(adminHtml.includes('window.updateAdminOverview'), 'admin.html must expose updateAdminOverview');
    assert.ok(adminHtml.includes('class="admin-split-2col"'), 'admin.html must use responsive admin-split-2col');
    assert.ok(adminHtml.includes('admin-avail-toolbar'), 'admin.html must use responsive admin-avail-toolbar');
    assert.strictEqual(adminHtml.includes('0 0 20px rgba(0,207,255'), false, 'admin.html must not contain cyan event button glow');
    assert.strictEqual(adminHtml.includes("btnHistory.style.background = '#00cfff'"), false, 'admin.html Race Results history button must not use cyan #00cfff');

    assert.ok(adminCss.includes('.admin-ops-overview'), 'css/admin.css must style .admin-ops-overview');
    assert.ok(adminCss.includes('.admin-split-2col'), 'css/admin.css must style .admin-split-2col');
    assert.ok(adminCss.includes('.tb-sticky-summary-bar'), 'css/admin.css must style .tb-sticky-summary-bar');
    assert.ok(m2rcHtml.includes('m2rc-admin-actions'), 'm2rc-admin.html must include responsive .m2rc-admin-actions');
});

test('Website testing readiness: analysis.html defers firebase-database-compat.js and staging-pairing.html defines icon', () => {
    const analysisHtml = fs.readFileSync(path.join(__dirname, '..', 'analysis.html'), 'utf8');
    const stagingHtml = fs.readFileSync(path.join(__dirname, '..', 'staging-pairing.html'), 'utf8');
    assert.ok(
        analysisHtml.includes('<script defer src="https://www.gstatic.com/firebasejs/9.6.10/firebase-database-compat.js"'),
        'analysis.html must defer firebase-database-compat.js so it loads after firebase-app-compat.js'
    );
    assert.ok(stagingHtml.includes('assets/G_2.png'), 'staging-pairing.html must define favicon to prevent 404');
});

console.log(`\nPhase 3.13.2.2 Summary: ${passed} Passed, ${failed} Failed`);
if (failed > 0) process.exit(1);

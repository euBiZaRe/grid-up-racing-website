const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { normalizeRaceLog } = require('../js/telemetry-normalizer');

const htmlPath = path.join(__dirname, '..', 'race-report.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
const reportScript = scripts[scripts.length - 1];

async function runDashboardWithDoc(docData) {
    const elements = {};
    function makeEl(id) {
        if (!elements[id]) {
            elements[id] = {
                id, textContent: '', innerHTML: '', title: '', value: 'lap_asc', disabled: false,
                dataset: {}, style: { display: 'none' }, classList: { add() {}, remove() {}, toggle() {} },
                children: [], addEventListener() {}, appendChild(c) { this.children.push(c); }, getContext() { return {}; }
            };
        }
        return elements[id];
    }
    let domListener = null;
    const context = {
        console, Math, Date, Array, Object, String, Number, Boolean, Map, encodeURIComponent,
        URLSearchParams: class { get() { return 'elig_test'; } },
        window: { location: { search: '?id=elig_test', href: '' }, GridUpTelemetryNormalizer: { normalizeRaceLog, downsampleSeries: x => x } },
        document: {
            addEventListener(ev, fn) { if (ev === 'DOMContentLoaded') domListener = fn; },
            querySelectorAll() { return []; },
            getElementById(id) { return makeEl(id); },
            createElement(tag) { return { tag, className: '', textContent: '', innerHTML: '', title: '', style: {}, children: [], appendChild(c) { this.children.push(c); } }; },
            createDocumentFragment() { return { children: [], appendChild(c) { this.children.push(c); } }; }
        },
        db: { collection() { return { doc() { return { async get() { return { exists: true, data: () => docData }; } }; } }; } },
        Chart: function () { return { destroy() {} }; },
        escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        lucide: { createIcons() {} },
        setTimeout,
    };
    vm.createContext(context);
    vm.runInContext(reportScript, context);
    await domListener();
    return elements;
}

(async () => {
    // 1 & 2. v1 lap with valid lap time and unknown fuel validity -> pace-eligible, excluded from confirmed fuel, dashboard shows best/avg pace
    const v1Doc = {
        session_info: { sid: 'v1_pace', sessionType: 'Race', trackName: 'Spa', driverName: 'Matty' },
        laps: [
            { lap_num: 1, lap_time: 140.0, fuel_level: 50.0, fuel_used: 3.0 },
            { lap_num: 2, lap_time: 138.0, fuel_level: 47.0, fuel_used: 3.0 },
        ],
    };
    const v1Norm = normalizeRaceLog(v1Doc);
    assert.strictEqual(v1Norm.laps[0].paceEligible, true);
    assert.strictEqual(v1Norm.laps[0].fuelEligible, false);
    assert.strictEqual(v1Norm.summary.bestEligibleLap, 138.0);
    assert.strictEqual(v1Norm.summary.avgEligiblePace, 139.0);
    assert.strictEqual(v1Norm.summary.confirmedFuelUsed, null);
    const v1Dom = await runDashboardWithDoc(v1Doc);
    assert.strictEqual(v1Dom['stat-best-lap'].textContent, '2:18.000');
    assert.strictEqual(v1Dom['stat-avg-lap'].textContent, '2:19.000');
    assert.strictEqual(v1Dom['stat-fuel'].textContent, '6 L (v1?)');

    // 3 & 4. v1 lap with valid lap time and known pit/caution status -> excluded from clean pace, paceEligible stays true
    const v1FlagsNorm = normalizeRaceLog({
        session_info: { sid: 'v1_flags', sessionType: 'Race' },
        laps: [
            { lap_num: 1, lap_time: 150.0, is_pit_lap: true, is_caution_lap: false },
            { lap_num: 2, lap_time: 160.0, is_pit_lap: false, is_caution_lap: true },
            { lap_num: 3, lap_time: 138.0, is_pit_lap: false, is_caution_lap: false },
        ],
    });
    assert.strictEqual(v1FlagsNorm.laps[0].paceEligible, true);
    assert.strictEqual(v1FlagsNorm.laps[0].cleanLapEligible, false);
    assert.strictEqual(v1FlagsNorm.laps[1].paceEligible, true);
    assert.strictEqual(v1FlagsNorm.laps[1].cleanLapEligible, false);
    assert.strictEqual(v1FlagsNorm.laps[2].cleanLapEligible, true);
    assert.strictEqual(v1FlagsNorm.summary.bestCleanLap, 138.0);

    // 5 & 6 & 7 & 8. v2 lap with fuel_valid: false qualifies for pace; null fuel stays null; invalid lap_time excluded even with valid fuel; incidentFreeKnown=false
    const v2Doc = {
        session_info: { schemaVersion: 2, sid: 'v2_mix', sessionType: 'Race', trackName: 'Spa' },
        laps: [
            { lap_num: 1, lap_time: 138.0, fuel_level: null, fuel_used: 0.0, fuel_valid: false, is_pit_lap: false, is_caution_lap: false },
            { lap_num: 2, lap_time: -1.0, fuel_level: 70.0, fuel_used: 3.1, fuel_valid: true, is_pit_lap: false, is_caution_lap: false },
            { lap_num: 3, lap_time: 139.0, fuel_level: 67.0, fuel_used: 3.0, fuel_valid: true, is_pit_lap: false, is_caution_lap: false },
        ],
    };
    const v2Norm = normalizeRaceLog(v2Doc);
    assert.strictEqual(v2Norm.laps[0].paceEligible, true);
    assert.strictEqual(v2Norm.laps[0].cleanLapEligible, true, 'Missing fuel must not disqualify clean pace');
    assert.strictEqual(v2Norm.laps[0].fuelEligible, false);
    assert.strictEqual(v2Norm.laps[0].fuelLevel, null, 'Null fuel must remain null');
    assert.strictEqual(v2Norm.laps[0].incidentFreeKnown, false, 'Missing per-lap incident data must not claim incident-free');
    assert.strictEqual(v2Norm.laps[1].paceEligible, false, 'Invalid lap_time excluded even when fuel_valid=true');
    assert.strictEqual(v2Norm.summary.bestCleanLap, 138.0);
    assert.strictEqual(v2Norm.summary.avgCleanPace, 138.5);
    assert.strictEqual(v2Norm.summary.confirmedAvgFuelPerLap, 3.05);

    const v2Dom = await runDashboardWithDoc(v2Doc);
    assert.strictEqual(v2Dom['stat-best-lap'].textContent, '2:18.000');
    assert.strictEqual(v2Dom['stat-avg-lap'].textContent, '2:18.500');
    assert(v2Dom['stat-fuel-sub'].textContent.includes('3.05 L/lap'));
    const lapRowsHtml = v2Dom['laps-table-body'].children[0].children.map(r => r.innerHTML).join('\n');
    assert(lapRowsHtml.includes('INVALID FUEL'));
    assert(lapRowsHtml.includes('NO TIME'));

    console.log('PHASE 3.12.2.1 ELIGIBILITY REGRESSION TESTS PASSED (9/9)');
})();

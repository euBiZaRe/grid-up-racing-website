const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const htmlPath = path.join(__dirname, '..', 'race-report.html');
const normPath = path.join(__dirname, '..', 'js', 'telemetry-normalizer.js');
const html = fs.readFileSync(htmlPath, 'utf8');
const normModule = require(normPath);
const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
const reportScript = scripts[scripts.length - 1];
assert(reportScript && reportScript.includes('incomplete-record-banner'), 'Expected race-report.html inline script');

async function renderReportWithDoc(docData) {
    const elements = {};
    function makeEl(id) {
        if (!elements[id]) {
            elements[id] = {
                id,
                textContent: '',
                innerHTML: '',
                title: '',
                value: 'lap_asc',
                disabled: false,
                dataset: {},
                style: { display: 'none' },
                classList: { add() {}, remove() {}, toggle() {} },
                children: [],
                addEventListener() {},
                appendChild(child) { this.children.push(child); },
                getContext() { return {}; }
            };
        }
        return elements[id];
    }
    const ids = [
        'incomplete-record-banner', 'legacy-schema-banner', 'report-title', 'report-track-txt', 'report-date-txt',
        'report-type-badge', 'report-completeness-badge', 'meta-car', 'meta-driver', 'meta-team',
        'stat-total-laps', 'stat-best-lap', 'stat-avg-lap', 'stat-fuel', 'stat-fuel-added',
        'stat-best-sub', 'stat-avg-sub', 'stat-laps-sub', 'stat-fuel-sub', 'stat-completeness-sub',
        'fuel-estimate-pill', 'pace-chart-note', 'lap-page-txt', 'lap-prev-btn', 'lap-next-btn',
        'stints-timeline-bar', 'stints-table-body', 'laps-table-body', 'events-table-body',
        'refuel-table-body', 'setups-table-body', 'quality-summary-grid', 'diagnostic-details', 'diagnostic-pre',
        'lapChartCanvas', 'fuelChartCanvas'
    ];
    ids.forEach(makeEl);

    let domListener = null;
    const context = {
        console,
        Math,
        Date,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Map,
        encodeURIComponent,
        URLSearchParams: class { get() { return 'test_session_1'; } },
        window: { location: { search: '?id=test_session_1', href: '' }, GridUpTelemetryNormalizer: normModule },
        document: {
            addEventListener(ev, fn) { if (ev === 'DOMContentLoaded') domListener = fn; },
            querySelectorAll() { return []; },
            getElementById(id) { return makeEl(id); },
            createElement(tag) {
                return { tag, className: '', textContent: '', innerHTML: '', title: '', style: {}, children: [], appendChild(c) { this.children.push(c); } };
            },
            createDocumentFragment() {
                return { children: [], appendChild(c) { this.children.push(c); } };
            }
        },
        db: {
            collection() {
                return {
                    doc() {
                        return {
                            async get() { return { exists: true, data: () => docData }; }
                        };
                    }
                };
            }
        },
        Chart: function () { return { destroy() {} }; },
        escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        lucide: { createIcons() {} },
        setTimeout,
    };
    vm.createContext(context);
    vm.runInContext(reportScript, context);
    assert(typeof domListener === 'function', 'DOMContentLoaded handler must register');
    await domListener();
    return elements;
}

(async () => {
    // 1. Legacy schema v1
    const v1 = await renderReportWithDoc({
        session_info: { sid: 'v1_1', sessionType: 'Race', trackName: 'Monza', date: '2026-01-01' },
        laps: [{ lap_num: 1, lap_time: 108.5, fuel_level: 45.0, fuel_used: 2.5, position: 3 }],
        summary: { total_laps: 1, fastest_lap: 108.5, avg_lap_time: 108.5, fuel_used: 2.5 }
    });
    assert.strictEqual(v1['incomplete-record-banner'].style.display, 'none');
    assert.strictEqual(v1['stat-total-laps'].textContent, 1);

    // 2. Schema v2 with null fuel & invalid fuel_valid
    const nullFuel = await renderReportWithDoc({
        session_info: { schemaVersion: 2, sid: 'v2_null', sessionType: 'Practice', trackName: 'Spa', date: '2026-02-01' },
        laps: [{ lap_num: 1, lap_time: 138.0, fuel_level: null, fuel_used: 0.0, fuel_valid: false, setup_id: 'missing_id' }],
        stints: [],
        events: [],
        summary: { total_laps: 1, fastest_lap: 138.0, avg_lap_time: 138.0, fuel_used: null }
    });
    assert.strictEqual(nullFuel['stat-fuel'].textContent, 'N/A');
    const rowHtml = nullFuel['laps-table-body'].children[0].children[0].innerHTML;
    assert(rowHtml.includes('N/A'), 'Null/invalid fuel must render as N/A');

    // 3. Partial / truncated cloud record shows clear warning
    const partial = await renderReportWithDoc({
        session_info: { schemaVersion: 2, sid: 'v2_part', sessionType: 'Race', trackName: 'Spa', date: '2026-02-01' },
        laps: [{ lap_num: 1001, lap_time: 138.0, fuel_level: 50.0, fuel_used: 2.8, fuel_valid: true }],
        summary: {
            total_laps: 2500, total_laps_local: 2500, laps_truncated: true,
            events_truncated: true, total_events_local: 700,
            setup_yaml_omitted_cloud: true, upload_completeness: 'partial'
        }
    });
    assert.strictEqual(partial['incomplete-record-banner'].style.display, 'block');
    assert(partial['report-type-badge'].textContent.includes('Partial Cloud Record'));

    // 4. Malformed / missing session_info & non-array fields fail safely without crash
    const malformed = await renderReportWithDoc({
        session_info: null,
        laps: [null, { lap_num: 1, lap_time: 140.0 }],
        stints: 'invalid',
        events: [null, { lap_num: 1, type: null, description: 'Safe' }],
        summary: null
    });
    assert.strictEqual(malformed['report-title'].textContent, 'Session Telemetry Report');

    // 5. Large 5000-lap endurance rendering benchmark
    const bigLaps = Array.from({ length: 5000 }, (_, i) => ({
        lap_num: i + 1, lap_time: 138.0, fuel_level: 50.0, fuel_used: 2.8, fuel_valid: true, position: 1
    }));
    const t0 = Date.now();
    const big = await renderReportWithDoc({
        session_info: { schemaVersion: 2, sid: 'big_5k', sessionType: 'Race', trackName: 'Le Mans', date: '2026-06-01' },
        laps: bigLaps,
        summary: { total_laps: 5000, fastest_lap: 138.0, avg_lap_time: 138.0, fuel_used: 14000 }
    });
    const renderMs = Date.now() - t0;
    assert.strictEqual(big['stat-total-laps'].textContent, 5000);
    assert.strictEqual(big['laps-table-body'].children[0].children.length, 50, 'Paginated page size must cap DOM rows at 50');
    console.log(`ALL WEBSITE INTEGRITY CHECKS PASSED (5000-lap paginated render: ${renderMs} ms)`);
})();

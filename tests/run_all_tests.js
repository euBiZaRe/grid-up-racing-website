/**
 * Master Test Runner for GRiD UP Web Platform
 * Executes all automated test suites and outputs overall results.
 */
console.log('========================================================');
console.log('  GRiD UP AUTOMATED TESTING SUITE - MASTER EXECUTION    ');
console.log('========================================================\n');

const { execFileSync } = require('child_process');
const path = require('path');
const suite1 = require('./test_auth_and_permissions');
const suite2 = require('./test_routes_and_links');
const suite3 = require('./test_security_rules');
const suite4 = require('./test_event_calculations');
const suite5 = require('./test_iracing_results_importer');

const telemetrySuites = [
    { name: 'Phase 3.13.2 Live Engineering Dashboard', file: 'test_phase3_13_2_telemetry_dashboard.js' },
    { name: 'Phase 3.12.3 Shared Helpers & Freshness Boundaries', file: 'test_phase3_12_3_shared_helpers.js' },
    { name: 'Phase 3.12.2 Telemetry Normaliser', file: 'test_phase3_12_2_normalizer.js' },
    { name: 'Phase 3.12.2.1 Pace & Fuel Eligibility', file: 'test_phase3_12_2_1_eligibility.js' },
    { name: 'Phase 3.11 Website Telemetry Integrity', file: 'test_phase3_11_website_integrity.js' },
];
let suite6Passed = 0;
let suite6Failed = 0;
console.log('--- TEST SUITE 6: TELEMETRY NORMALISER, ELIGIBILITY & PLATFORM INTEGRITY ---');
for (const ts of telemetrySuites) {
    try {
        execFileSync(process.execPath, [path.join(__dirname, ts.file)], { stdio: 'pipe' });
        console.log(`  [PASS] ${ts.name}`);
        suite6Passed++;
    } catch (err) {
        console.error(`  [FAIL] ${ts.name}: ${err.message}`);
        suite6Failed++;
    }
}
console.log(`\nSuite 6 Summary: ${suite6Passed} Passed, ${suite6Failed} Failed\n`);

const totalPassed = suite1.passedTests + suite2.passedTests + suite3.passedTests + suite4.passedTests + suite5.passedTests + suite6Passed;
const totalFailed = suite1.failedTests + suite2.failedTests + suite3.failedTests + suite4.failedTests + suite5.failedTests + suite6Failed;
const totalTests = totalPassed + totalFailed;

console.log('========================================================');
console.log('                 FINAL TEST RESULTS                     ');
console.log('========================================================');
console.log(`  Total Test Suites  : 6`);
console.log(`  Total Tests Run    : ${totalTests}`);
console.log(`  Passed             : ${totalPassed}`);
console.log(`  Failed             : ${totalFailed}`);
console.log(`  Success Rate       : ${((totalPassed / totalTests) * 100).toFixed(1)}%`);
console.log('========================================================\n');

if (totalFailed > 0) {
    process.exit(1);
} else {
    process.exit(0);
}

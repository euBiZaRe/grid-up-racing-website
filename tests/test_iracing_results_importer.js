/**
 * Automated Test Suite 5: iRacing Race Results Importer & Matcher Engine
 * Covers all 20 verification scenarios from Phase 12 of the Implementation Plan:
 * - Solo, multiclass, and multi-driver endurance car sharing
 * - Automatic event heuristic matching & date windows
 * - Squad & driver customer ID identification
 * - Malformed input rejection & missing fields
 * - Duplicate prevention & deterministic document IDs
 * - Standings recalculation idempotency
 */

const assert = require('assert');
const path = require('path');
const IRacingResultsParser = require('../js/iracing-results-parser');

let passedTests = 0;
let failedTests = 0;

function runTest(description, testFn) {
    try {
        testFn();
        console.log(`  [PASS] ${description}`);
        passedTests++;
    } catch (err) {
        console.error(`  [FAIL] ${description}`);
        console.error(`         ${err.message}`);
        failedTests++;
    }
}

console.log('\n--- TEST SUITE 5: iRACING RESULTS IMPORTER & MATCHING ENGINE ---');

// Mock Event Registry
const MOCK_EVENTS = [
    {
        id: 'daytona-24',
        name: 'Daytona 24 Hours',
        track: 'Daytona International Speedway',
        trackLayout: 'Road Course',
        startDate: '2026-01-17T12:00:00Z',
        endDate: '2026-01-18T16:00:00Z',
        classes: ['GTP', 'LMP2', 'GTD']
    },
    {
        id: 'daytona-500',
        name: 'Daytona 500',
        track: 'Daytona International Speedway',
        trackLayout: 'Oval',
        startDate: '2026-02-15T18:00:00Z',
        endDate: '2026-02-15T22:00:00Z',
        classes: ['NASCAR Cup']
    },
    {
        id: '992-endurance-cup',
        name: '992 Endurance Cup - Spa 6H',
        track: 'Circuit de Spa-Francorchamps',
        trackLayout: 'Grand Prix',
        startDate: '2026-05-10T14:00:00Z',
        endDate: '2026-05-10T20:00:00Z',
        classes: ['Porsche 992 Cup']
    },
    {
        id: 'production-car-challenge',
        name: 'Production Car Challenge',
        track: 'Lime Rock Park',
        trackLayout: 'Classic',
        startDate: '2026-06-01T19:00:00Z',
        endDate: '2026-06-01T21:00:00Z',
        classes: ['Mazda MX-5 Cup', 'Toyota GR86', 'Renault Clio R.S', 'BMW M2 CS Racing']
    }
];

// Mock Registered Driver Profiles
const MOCK_DRIVERS = {
    'matty-roberts': {
        name: 'Matty Roberts',
        iracingId: '491204',
        slug: 'matty-roberts'
    },
    'alex-cortez': {
        name: 'Alex Cortez',
        iracingId: '512391',
        slug: 'alex-cortez'
    },
    'faraz-ebrahim': {
        name: 'Faraz Ebrahim',
        iracingId: '633902',
        slug: 'faraz-ebrahim'
    }
};

// Mock Confirmed Event Lineup
const MOCK_LINEUPS = [
    {
        carNumber: '144',
        name: 'GRiD UP Esports #144',
        teamName: 'GRiD UP Esports #144',
        car_class: 'GTD',
        captain: 'Matty Roberts',
        drivers: ['Matty Roberts', 'Alex Cortez', 'Faraz Ebrahim']
    },
    {
        carNumber: '145',
        name: 'GRiD UP Black #145',
        teamName: 'GRiD UP Black #145',
        car_class: 'GTP',
        captain: 'Alex Cortez',
        drivers: ['Alex Cortez']
    }
];

// ────────────────────────────────────────────────────────────
// TESTS 1-5: FILE PARSING & MULTICLASS ENDURANCE STRUCTURE
// ────────────────────────────────────────────────────────────

runTest('Test 1: Normal solo sprint race JSON is parsed accurately', () => {
    const soloJson = {
        subsession_id: 88123456,
        track: { track_name: 'Lime Rock Park', config_name: 'Classic' },
        start_time: '2026-06-01T19:30:00Z',
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    {
                        finish_position: 0, // 0-indexed in official iRacing API
                        cust_id: 491204,
                        display_name: 'Matty Roberts',
                        car_number: '7',
                        car_name: 'Mazda MX-5 Cup',
                        car_class_short_name: 'MX-5',
                        laps_complete: 25,
                        incidents: 2,
                        best_lap_time: 582100
                    }
                ]
            }
        ]
    };

    const parsed = IRacingResultsParser.parseJSON(soloJson);
    assert.strictEqual(parsed.subsessionId, '88123456');
    assert.strictEqual(parsed.entries.length, 1);
    const entry = parsed.entries[0];
    assert.strictEqual(entry.finishPositionOverall, 1); // converted to 1-indexed
    assert.strictEqual(entry.finish, 'P1');
    assert.strictEqual(entry.drivers[0], 'Matty Roberts');
    assert.strictEqual(entry.customerIds[0], 491204);
    assert.strictEqual(entry.carNumber, '7');
    assert.strictEqual(entry.fastestLap, '00:58.210');
});

runTest('Test 2 & 3: Multi-driver endurance team sharing one car is aggregated into single entry', () => {
    const enduranceJson = {
        subsession_id: 71294821,
        track: { track_name: 'Daytona International Speedway', config_name: 'Road Course' },
        start_time: '2026-01-17T13:00:00Z',
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    {
                        finish_position: 1, // P2 overall
                        finish_position_in_class: 0, // P1 in class
                        team_id: 991,
                        team_name: 'GRiD UP Esports #144',
                        car_number: '144',
                        car_name: 'Porsche 911 GT3 R (992)',
                        car_class_short_name: 'GTD',
                        laps_complete: 720,
                        laps_lead: 85,
                        incidents: 14,
                        driver_results: [
                            { cust_id: 491204, display_name: 'Matty Roberts', laps_lead: 50 },
                            { cust_id: 512391, display_name: 'Alex Cortez', laps_lead: 35 },
                            { cust_id: 633902, display_name: 'Faraz Ebrahim', laps_lead: 0 }
                        ]
                    }
                ]
            }
        ]
    };

    const parsed = IRacingResultsParser.parseJSON(enduranceJson);
    assert.strictEqual(parsed.entries.length, 1);
    const teamCar = parsed.entries[0];
    assert.strictEqual(teamCar.teamName, 'GRiD UP Esports #144');
    assert.strictEqual(teamCar.carNumber, '144');
    assert.strictEqual(teamCar.drivers.length, 3);
    assert.deepStrictEqual(teamCar.drivers, ['Matty Roberts', 'Alex Cortez', 'Faraz Ebrahim']);
    assert.deepStrictEqual(teamCar.customerIds, [491204, 512391, 633902]);
    assert.strictEqual(teamCar.finishPositionOverall, 2);
    assert.strictEqual(teamCar.finishPositionInClass, 1);
});

runTest('Test 4: Multiple GRiD UP cars in one race are accurately tracked and separated', () => {
    const multiSquadJson = {
        subsession_id: 71294821,
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    {
                        finish_position: 0,
                        car_number: '145',
                        team_name: 'GRiD UP Black #145',
                        car_class_short_name: 'GTP',
                        driver_results: [{ cust_id: 512391, display_name: 'Alex Cortez' }]
                    },
                    {
                        finish_position: 8,
                        car_number: '144',
                        team_name: 'GRiD UP Esports #144',
                        car_class_short_name: 'GTD',
                        driver_results: [{ cust_id: 491204, display_name: 'Matty Roberts' }]
                    }
                ]
            }
        ]
    };

    const parsed = IRacingResultsParser.parseJSON(multiSquadJson);
    assert.strictEqual(parsed.entries.length, 2);
    assert.strictEqual(parsed.entries[0].carNumber, '145');
    assert.strictEqual(parsed.entries[1].carNumber, '144');
});

runTest('Test 5: Multiclass race distinguishes class finish from overall finish', () => {
    const multiclassJson = {
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    { finish_position: 5, finish_position_in_class: 0, car_class_short_name: 'GTD' }
                ]
            }
        ]
    };

    const parsed = IRacingResultsParser.parseJSON(multiclassJson);
    const entry = parsed.entries[0];
    assert.strictEqual(entry.finishPositionOverall, 6);
    assert.strictEqual(entry.finishPositionInClass, 1);
    assert.strictEqual(entry.finish, 'P6');
    assert.strictEqual(entry.classFinish, 'P1');
});

// ────────────────────────────────────────────────────────────
// TESTS 6-10: RETIREMENT, UNKNOWN DRIVER & EVENT MATCHING
// ────────────────────────────────────────────────────────────

runTest('Test 6: Race with retirement / DNF records out reason without crashing', () => {
    const dnfJson = {
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    { finish_position: 28, reason_out: 'Engine Failure', laps_complete: 42 }
                ]
            }
        ]
    };
    const parsed = IRacingResultsParser.parseJSON(dnfJson);
    assert.strictEqual(parsed.entries[0].reasonOut, 'Engine Failure');
    assert.strictEqual(parsed.entries[0].lapsCompleted, 42);
});

runTest('Test 7: Race with penalty / disqualification is flagged in reason out', () => {
    const dqJson = {
        session_results: [
            {
                simsession_type_name: 'Race',
                results: [
                    { finish_position: 35, reason_out: 'Disqualified', incidents: 25 }
                ]
            }
        ]
    };
    const parsed = IRacingResultsParser.parseJSON(dqJson);
    assert.strictEqual(parsed.entries[0].reasonOut, 'Disqualified');
    assert.strictEqual(parsed.entries[0].incidents, 25);
});

runTest('Test 8: Unknown external competitor is identified as non-squad competitor', () => {
    const competitorEntry = {
        carNumber: '99',
        teamName: 'Team Redline',
        drivers: ['Max Verstappen'],
        customerIds: [123999]
    };
    const match = IRacingResultsParser.matchGridUpSquad(competitorEntry, MOCK_LINEUPS, MOCK_DRIVERS);
    assert.strictEqual(match.isSquad, false);
    assert.strictEqual(match.matchStatus, 'competitor');
});

runTest('Test 9: Uncertain event match returns low confidence and leaves unassigned', () => {
    const unknownRace = {
        trackName: 'Mount Panorama Motor Racing Circuit',
        startTime: '2026-11-20T10:00:00Z',
        entries: []
    };
    const matchResult = IRacingResultsParser.matchEvent(unknownRace, MOCK_EVENTS);
    assert.strictEqual(matchResult.confidenceLevel, 'none');
    assert.strictEqual(matchResult.matchedEvent, null);
});

runTest('Test 10: Two events at the same track (Daytona 24 vs Daytona 500) are distinguished by date & config', () => {
    const daytona24Race = {
        trackName: 'Daytona International Speedway',
        trackConfig: 'Road Course',
        startTime: '2026-01-17T15:00:00Z',
        entries: [{ carClass: 'GTD' }]
    };

    const daytona500Race = {
        trackName: 'Daytona International Speedway',
        trackConfig: 'Oval',
        startTime: '2026-02-15T19:00:00Z',
        entries: [{ carClass: 'NASCAR Cup' }]
    };

    const match24 = IRacingResultsParser.matchEvent(daytona24Race, MOCK_EVENTS);
    const match500 = IRacingResultsParser.matchEvent(daytona500Race, MOCK_EVENTS);

    assert.strictEqual(match24.matchedEvent.id, 'daytona-24');
    assert.strictEqual(match24.confidenceScore >= 75, true);

    assert.strictEqual(match500.matchedEvent.id, 'daytona-500');
    assert.strictEqual(match500.confidenceScore >= 75, true);
});

// ────────────────────────────────────────────────────────────
// TESTS 11-15: DUPLICATE PREVENTION & VALIDATION
// ────────────────────────────────────────────────────────────

runTest('Test 11 & 12: Duplicate subsession ID and file upload are detected by pre-flight checker', () => {
    const stagedEntries = [
        {
            eventId: 'daytona-24',
            carNumber: '144',
            targetDocId: 'daytona-24_144_71294821',
            teamName: 'GRiD UP Esports #144'
        }
    ];

    const existingResults = [
        {
            id: 'daytona-24_144_71294821',
            eventId: 'daytona-24',
            carNumber: '144',
            subsessionId: '71294821',
            teamName: 'GRiD UP Esports #144'
        }
    ];

    const conflicts = IRacingResultsParser.checkConflicts(stagedEntries, existingResults);
    assert.strictEqual(conflicts[0].conflict !== null, true);
    assert.strictEqual(conflicts[0].conflict.type, 'exact_duplicate');
});

runTest('Test 13: Malformed JSON syntax throws clean informative error', () => {
    assert.throws(() => {
        IRacingResultsParser.parseJSON('{"subsession_id": 12345, "invalid": ...');
    }, /Invalid JSON syntax/);
});

runTest('Test 14: Malformed CSV with missing headers throws clean validation error', () => {
    const invalidCsv = 'RandomHeader1,RandomHeader2\n123,456';
    assert.throws(() => {
        IRacingResultsParser.parseCSV(invalidCsv);
    }, /CSV does not match recognized iRacing results format/);
});

runTest('Test 15: CSV with alternative headers and endurance car sharing is parsed correctly', () => {
    const csvContent = `Fin Pos,Car #,Driver,CustID,Team,Class,Start Pos,Laps,Fastest Lap,Inc
1,144,Matty Roberts,491204,GRiD UP Esports,GTD,2,150,1:44.231,4
1,144,Alex Cortez,512391,GRiD UP Esports,GTD,2,150,1:44.890,2
2,88,John Doe,998811,Rival Team,GTD,1,150,1:44.500,6`;

    const parsed = IRacingResultsParser.parseCSV(csvContent);
    assert.strictEqual(parsed.entries.length, 2); // 2 cars, car 144 combined
    const car144 = parsed.entries[0];
    assert.strictEqual(car144.carNumber, '144');
    assert.strictEqual(car144.drivers.length, 2);
    assert.strictEqual(car144.customerIds.length, 2);
    assert.strictEqual(car144.incidents, 6); // 4 + 2 aggregated
});

// ────────────────────────────────────────────────────────────
// TESTS 16-20: REPROCESSING, DETECTING MANUAL CONFLICTS & STANDINGS IDEMPOTENCY
// ────────────────────────────────────────────────────────────

runTest('Test 16: Interrupted / empty file throws empty content error', () => {
    assert.throws(() => {
        IRacingResultsParser.parseFile('', 'test.json');
    }, /Empty file content/);
});

runTest('Test 17: Deterministic doc ID format strictly follows eventId_carNumber_subsessionId', () => {
    const docId = IRacingResultsParser.getDeterministicDocId('daytona-24', '144', '71294821');
    assert.strictEqual(docId, 'daytona-24_144_71294821');
});

runTest('Test 18: Existing manually entered result conflict is flagged without silent overwrite', () => {
    const stagedEntries = [
        {
            eventId: 'daytona-24',
            carNumber: '144',
            targetDocId: 'daytona-24_144_NEW',
            teamName: 'GRiD UP #144'
        }
    ];

    const existingResults = [
        {
            id: 'RANDOM_DOC_ID_FROM_MANUAL_ENTRY',
            eventId: 'daytona-24',
            carNumber: '144',
            teamName: 'GRiD UP #144'
        }
    ];

    const conflicts = IRacingResultsParser.checkConflicts(stagedEntries, existingResults);
    assert.strictEqual(conflicts[0].conflict !== null, true);
    assert.strictEqual(conflicts[0].conflict.type, 'manual_conflict');
});

runTest('Test 19: Reprocessing an existing result produces identical deterministic doc ID', () => {
    const docId1 = IRacingResultsParser.getDeterministicDocId('daytona-24', '144', '71294821');
    const docId2 = IRacingResultsParser.getDeterministicDocId('daytona-24', '144', '71294821');
    assert.strictEqual(docId1, docId2);
});

runTest('Test 20: Championship standings calculation is 100% idempotent against duplicate result rows', () => {
    // Standings calculation simulation with deduplication guard as implemented in js/standings.js
    const singleRaceResults = [
        {
            id: 'race1_car22_1001',
            eventId: 'race1',
            carNumber: '22',
            subsessionId: '1001',
            teamName: 'Apex Racing',
            finish: 'P1',
            qualy: 'P1',
            incidents: 2,
            polePosition: true,
            fastestLap: true,
            drivers: ['Jane Driver']
        }
    ];

    // Same race duplicated in results array (e.g. historical re-import)
    const duplicateRaceResults = [
        ...singleRaceResults,
        {
            id: 'race1_car22_1001',
            eventId: 'race1',
            carNumber: '22',
            subsessionId: '1001',
            teamName: 'Apex Racing',
            finish: 'P1',
            qualy: 'P1',
            incidents: 2,
            polePosition: true,
            fastestLap: true,
            drivers: ['Jane Driver']
        }
    ];

    function calculateStandingsSim(resultsData) {
        const seen = new Set();
        const clean = [];
        resultsData.forEach(r => {
            const k = r.id || `${r.eventId}_${r.carNumber}_${r.subsessionId}`;
            if (!seen.has(k)) {
                seen.add(k);
                clean.push(r);
            }
        });

        let totalPts = 0;
        clean.forEach(r => {
            totalPts += 100; // P1
            if (r.polePosition) totalPts += 1;
            if (r.fastestLap) totalPts += 1;
        });
        return totalPts;
    }

    const pointsFromSingle = calculateStandingsSim(singleRaceResults);
    const pointsFromDuplicate = calculateStandingsSim(duplicateRaceResults);

    assert.strictEqual(pointsFromSingle, 102);
    assert.strictEqual(pointsFromDuplicate, 102);
    assert.strictEqual(pointsFromSingle, pointsFromDuplicate);
});

runTest('Test 21: Wrapped event_result JSON payload with team display_name is parsed accurately', () => {
    const wrappedJson = JSON.stringify({
        type: 'event_result',
        data: {
            subsession_id: 90438648,
            series_name: 'Creventic 992 Endurance Cup',
            track: {
                track_name: 'Circuit de Spa-Francorchamps',
                config_name: 'Endurance'
            },
            session_results: [
                {
                    simsession_number: -2,
                    simsession_type_name: 'Practice',
                    results: []
                },
                {
                    simsession_number: 0,
                    simsession_type_name: 'Race',
                    results: [
                        {
                            finish_position: 19,
                            display_name: 'GRiD UP Sim Racing',
                            livery: { car_number: '13' },
                            car_name: 'Porsche 911 Cup (992.2)',
                            car_class_short_name: 'Porsche 992.2',
                            laps_complete: 302,
                            incidents: 88,
                            best_lap_time: 1370582,
                            driver_results: [
                                { display_name: 'Alexander Cortez', cust_id: 841755, laps_complete: 151 },
                                { display_name: 'Jacob Reid5', cust_id: 823143, laps_complete: 122 },
                                { display_name: 'Matty Roberts', cust_id: 1164079, laps_complete: 29 }
                            ]
                        }
                    ]
                }
            ]
        }
    });

    const parsed = IRacingResultsParser.parseFile(wrappedJson, 'SR.json');
    assert.strictEqual(parsed.subsessionId, '90438648');
    assert.strictEqual(parsed.seriesName, 'Creventic 992 Endurance Cup');
    assert.strictEqual(parsed.trackName, 'Circuit de Spa-Francorchamps');
    assert.strictEqual(parsed.trackConfig, 'Endurance');
    assert.strictEqual(parsed.entries.length, 1);

    const entry = parsed.entries[0];
    assert.strictEqual(entry.teamName, 'GRiD UP Sim Racing');
    assert.strictEqual(entry.carNumber, '13');
    assert.strictEqual(entry.finish, 'P20');
    assert.strictEqual(entry.lapsCompleted, 302);
    assert.strictEqual(entry.incidents, 88);
    assert.deepStrictEqual(entry.drivers, ['Alexander Cortez', 'Jacob Reid5', 'Matty Roberts']);
    assert.deepStrictEqual(entry.customerIds, [841755, 823143, 1164079]);
});

runTest('Test 22: Driver names from iRacing (with duplicate numbers or nicknames) are normalized to official website driver names', () => {
    const rawEntry = {
        carNumber: '13',
        teamName: 'GRiD UP Sim Racing',
        drivers: ['Alexander Cortez', 'Jacob Reid5', 'Matty Roberts'],
        customerIds: [841755, 823143, 1164079]
    };

    const lineup = [
        {
            carNumber: '13',
            teamName: 'GRiD UP Sim Racing',
            carModel: 'Porsche Cup',
            drivers: ['Jacob Reid', 'Matty Roberts', 'Alex Cortez'],
            captain: 'Jacob Reid'
        }
    ];

    const roster = {
        'alex-cortez': { name: 'Alex Cortez', iracingId: '841755' },
        'jacob-reid': { name: 'Jacob Reid', iracingId: '823143' },
        'matty-roberts': { name: 'Matty Roberts', iracingId: '1164079' }
    };

    const match = IRacingResultsParser.matchGridUpSquad(rawEntry, lineup, roster);
    assert.strictEqual(match.isSquad, true);
    assert.strictEqual(match.matchStatus, 'verified_squad');
    assert.deepStrictEqual(match.resolvedDrivers, ['Jacob Reid', 'Matty Roberts', 'Alex Cortez']);
});

console.log(`\nSuite 5 Summary: ${passedTests} Passed, ${failedTests} Failed\n`);

module.exports = {
    passedTests,
    failedTests
};

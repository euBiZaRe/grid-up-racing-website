#!/usr/bin/env node
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = { window: {} };
const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'iracing-results-parser.js'), 'utf8');
vm.runInNewContext(src, ctx);

const parser = ctx.window.IRacingResultsParser;
assert(parser, 'IRacingResultsParser should be exposed on window');

// Test multiclass JSON (0-indexed positions: overall P47, in-class qualy P2, overall P18, in-class finish P3)
const jsonSample = {
  subsession_id: 99999,
  track: { track_name: 'Virginia International Raceway' },
  session_results: [
    {
      simsession_number: 0,
      simsession_type_name: 'Race',
      results: [
        {
          team_name: 'GRiD UP Esports',
          car_name: 'Global Mazda MX-5 Cup',
          car_class_short_name: 'MX-5',
          finish_position: 17,
          finish_position_in_class: 2,
          starting_position: 46,
          starting_position_in_class: 1,
          driver_results: [{ display_name: 'Alex Cortez', cust_id: 111 }]
        }
      ]
    }
  ]
};

const parsedJson = parser.parseJSON(jsonSample);
assert.strictEqual(parsedJson.entries[0].finish, 'P3', 'JSON finish must use in-class finish position');
assert.strictEqual(parsedJson.entries[0].qualy, 'P2', 'JSON qualy must use in-class starting position');
assert.strictEqual(parsedJson.entries[0].finishPositionOverall, 18);
assert.strictEqual(parsedJson.entries[0].startingPosition, 47);

// Test multiclass CSV without explicit class start pos (derives in-class qualy from overall start pos per class)
const csvSample = [
  'Fin Pos,Class Pos,Car #,Driver,CustId,Team,Car,Class,Start Pos,Laps,Inc',
  '1,1,10,Fast GT3,1,Other GT3,BMW M4 GT3,GT3,1,50,0',
  '10,2,20,Slow MX5,2,Other MX5,Mazda MX-5,MX-5,30,45,0',
  '18,3,41,Alex Cortez,3,GRiD UP Esports,Global Mazda MX-5 Cup,MX-5,47,44,2'
].join('\n');

const parsedCsv = parser.parseCSV(csvSample);
const mx5 = parsedCsv.entries.find(e => e.teamName === 'GRiD UP Esports');
assert(mx5, 'GRiD UP Esports entry should be parsed from CSV');
assert.strictEqual(mx5.finish, 'P3', 'CSV finish must use Class Pos');
assert.strictEqual(mx5.qualy, 'P2', 'CSV qualy must rank in-class starting position (2nd in MX-5, not P47 overall)');

console.log('test_iracing_class_positions.js: all assertions passed');

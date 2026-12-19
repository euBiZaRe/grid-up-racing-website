/**
 * GRiD UP Sim Racing — Automated iRacing Results Parser & Matcher Engine
 * Supports official iRacing JSON subsession results and CSV exports.
 * Provides heuristic event matching, squad/driver identification, and deterministic Firestore doc ID generation.
 * Compatible with Browser and Node.js environments.
 */

(function (global) {
    'use strict';

    const IRacingResultsParser = {
        VERSION: '1.0.0',

        // ════════════════════════════════════════════════════════════
        // 1. FORMATTING & PARSING UTILITIES
        // ════════════════════════════════════════════════════════════

        /**
         * Formats raw lap time into MM:SS.mmm
         * Supports:
         * - iRacing ten-thousandths of a second (e.g. 1042310 -> 104.231s -> "01:44.231")
         * - Milliseconds (e.g. 104231 -> "01:44.231")
         * - Float seconds (e.g. 104.231 -> "01:44.231")
         * - Existing formatted strings
         */
        formatLapTime(raw) {
            if (raw === null || raw === undefined || raw === '' || raw <= 0) return '-';
            if (typeof raw === 'string') {
                const trimmed = raw.trim();
                if (trimmed.includes(':')) return trimmed;
                raw = parseFloat(trimmed);
                if (isNaN(raw) || raw <= 0) return '-';
            }

            let totalSeconds = raw;
            // iRacing subsession JSON exports lap times in 1/10,000th of a second
            // e.g. 58.21s = 582100, 104.231s = 1042310
            if (raw >= 100000) {
                totalSeconds = raw / 10000;
            } else if (raw >= 1000) {
                // Milliseconds (e.g. 58210 ms = 58.21s)
                totalSeconds = raw / 1000;
            }
            // If raw < 1000, it is already in seconds (e.g. 58.210)

            const minutes = Math.floor(totalSeconds / 60);
            const seconds = totalSeconds % 60;
            const wholeSecs = Math.floor(seconds);
            const millis = Math.round((seconds - wholeSecs) * 1000);

            const mm = String(minutes).padStart(2, '0');
            const ss = String(wholeSecs).padStart(2, '0');
            const mmm = String(millis).padStart(3, '0').slice(0, 3);

            return `${mm}:${ss}.${mmm}`;
        },

        /**
         * Formats position with 'P' prefix
         */
        formatPosition(pos) {
            if (pos === null || pos === undefined || pos === '') return '-';
            const num = parseInt(String(pos).replace(/[^0-9]/g, ''), 10);
            return isNaN(num) ? String(pos) : `P${num}`;
        },

        /**
         * Parses integer safely
         */
        parseIntSafe(val, defaultVal = 0) {
            if (val === null || val === undefined) return defaultVal;
            const n = parseInt(String(val).replace(/[^0-9-]/g, ''), 10);
            return isNaN(n) ? defaultVal : n;
        },

        /**
         * Parses date string into Date or null
         */
        parseDateSafe(val) {
            if (!val) return null;
            const d = new Date(val);
            return isNaN(d.getTime()) ? null : d;
        },

        /**
         * Sanitizes string for Firestore doc IDs
         */
        sanitizeDocId(str) {
            return String(str || '')
                .trim()
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_|_$/g, '');
        },

        // ════════════════════════════════════════════════════════════
        // 2. CSV FILE PARSER
        // ════════════════════════════════════════════════════════════

        /**
         * Splits CSV line taking quotes and escaped quotes into account
         */
        parseCSVLine(line, delimiter = ',') {
            const result = [];
            let current = '';
            let inQuotes = false;

            for (let i = 0; i < line.length; i++) {
                const char = line[i];
                if (char === '"') {
                    if (inQuotes && line[i + 1] === '"') {
                        current += '"';
                        i++;
                    } else {
                        inQuotes = !inQuotes;
                    }
                } else if (char === delimiter && !inQuotes) {
                    result.push(current.trim());
                    current = '';
                } else {
                    current += char;
                }
            }
            result.push(current.trim());
            return result;
        },

        /**
         * Header aliases lookup table for iRacing CSV variations
         */
        HEADER_ALIASES: {
            finish: ['fin pos', 'fin', 'pos', 'position', 'finish', 'finish pos', 'finishing position'],
            classFinish: ['class pos', 'class position', 'pos in class', 'fin pos in class', 'class finish', 'pic'],
            carNumber: ['car #', 'car no', 'car number', 'carno', 'number', 'car_num', '#', 'car num'],
            driver: ['driver', 'driver name', 'name', 'display name', 'display_name', 'driver(s)'],
            custId: ['custid', 'customer id', 'cust id', 'iracing id', 'cust_id', 'customer_id', 'custid#'],
            team: ['team', 'team name', 'team_name', 'entry name', 'team/club'],
            car: ['car', 'vehicle', 'car name', 'car model', 'car_name'],
            carClass: ['class', 'car class', 'car_class', 'category'],
            qualy: ['start pos', 'start', 'grid', 'qualy', 'qualifying', 'qual pos', 'starting position'],
            classQualy: ['class start pos', 'class start', 'start pos in class', 'starting position in class', 'class grid'],
            laps: ['laps', 'laps comp', 'laps completed', 'completed laps', 'lap'],
            fastestLap: ['fastest lap', 'best lap', 'fastest lap time', 'best lap time', 'fastest', 'best'],
            averageLap: ['avg lap', 'average lap', 'avg lap time', 'average'],
            incidents: ['inc', 'incidents', 'incident', 'incident count', 'x', 'inc.'],
            points: ['pts', 'points', 'champ pts', 'championship points', 'score'],
            interval: ['interval', 'gap', 'behind', 'diff'],
            status: ['status', 'reason out', 'out reason', 'result status', 'finish status'],
            subsessionId: ['subsession id', 'subsession', 'subsession_id', 'race id', 'session id']
        },

        matchHeader(colName) {
            const clean = colName.toLowerCase().trim().replace(/[\r\n\t]/g, '');
            for (const [canonical, aliases] of Object.entries(this.HEADER_ALIASES)) {
                if (aliases.includes(clean)) return canonical;
            }
            return null;
        },

        /**
         * Parses iRacing CSV text into structured race object
         */
        parseCSV(csvText) {
            if (!csvText || typeof csvText !== 'string') {
                throw new Error("Invalid or empty CSV content.");
            }

            // Remove Byte Order Mark (BOM) if present
            const cleanText = csvText.replace(/^\uFEFF/, '').trim();
            const rawLines = cleanText.split(/\r?\n/).filter(l => l.trim().length > 0);
            if (rawLines.length < 2) {
                throw new Error("CSV contains insufficient lines (header + data required).");
            }

            // Parse metadata headers if top rows contain key/value pairs (some exports have title/subsession at top)
            let headerLineIndex = 0;
            const metadata = {
                source: 'iracing_export_csv',
                subsessionId: null,
                trackName: null,
                trackConfig: null,
                startTime: null
            };

            for (let i = 0; i < Math.min(5, rawLines.length); i++) {
                const lineLower = rawLines[i].toLowerCase();
                if (lineLower.includes('fin pos') || lineLower.includes('position') || (lineLower.includes('driver') && lineLower.includes('car'))) {
                    headerLineIndex = i;
                    break;
                }
                // Check for metadata line like "Subsession ID: 71294821" or "Event: Daytona 24"
                const metaMatch = rawLines[i].match(/(subsession\s*id|track|date|time)[:=]\s*([^\r\n,]+)/i);
                if (metaMatch) {
                    const key = metaMatch[1].toLowerCase().replace(/\s+/g, '');
                    const val = metaMatch[2].trim();
                    if (key.includes('subsession')) metadata.subsessionId = val;
                    if (key.includes('track')) metadata.trackName = val;
                }
            }

            const headerRow = this.parseCSVLine(rawLines[headerLineIndex]);
            const headerMap = {};
            headerRow.forEach((col, idx) => {
                const mapped = this.matchHeader(col);
                if (mapped) headerMap[mapped] = idx;
            });

            if (headerMap.finish === undefined && headerMap.driver === undefined && headerMap.carNumber === undefined) {
                throw new Error("CSV does not match recognized iRacing results format. Missing 'Fin Pos' or 'Driver' headers.");
            }

            const rawEntries = [];
            // Group multi-driver team entries sharing carNumber in endurance races
            const carGroups = new Map();

            for (let i = headerLineIndex + 1; i < rawLines.length; i++) {
                const row = this.parseCSVLine(rawLines[i]);
                if (row.length === 0 || row.every(cell => cell === '')) continue;

                const getVal = (field) => (headerMap[field] !== undefined && row[headerMap[field]] !== undefined) ? row[headerMap[field]] : '';

                const finishStr = getVal('finish');
                const finishPos = this.parseIntSafe(finishStr, null);
                const classPos = this.parseIntSafe(getVal('classFinish'), finishPos);
                const carNum = String(getVal('carNumber') || '').replace(/[^a-zA-Z0-9#]/g, '');
                const driverName = getVal('driver');
                const custIdVal = this.parseIntSafe(getVal('custId'), null);
                const teamName = getVal('team') || (carNum ? `Car #${carNum}` : driverName);
                const carModel = getVal('car');
                const carClass = getVal('carClass');
                const qualy = getVal('qualy');
                const classQualy = getVal('classQualy');
                const startPosOverall = this.parseIntSafe(qualy, null);
                const startPosClass = this.parseIntSafe(classQualy, null);
                const laps = this.parseIntSafe(getVal('laps'), 0);
                const incidents = this.parseIntSafe(getVal('incidents'), 0);
                const fastestLap = getVal('fastestLap');
                const avgLap = getVal('averageLap');
                const champPts = this.parseIntSafe(getVal('points'), 0);
                const status = getVal('status') || 'Running';

                if (!driverName && !teamName && finishPos === null) continue;

                // Group by car number if endurance car with multiple rows
                const groupKey = carNum ? `car_${carNum}` : (teamName ? `team_${teamName}` : `driver_${driverName}`);

                if (!carGroups.has(groupKey)) {
                    const effectiveFinish = classPos || finishPos;
                    const effectiveStart = startPosClass || startPosOverall;
                    carGroups.set(groupKey, {
                        finishPositionOverall: finishPos,
                        finishPositionInClass: classPos,
                        startingPosition: startPosOverall,
                        startingPositionInClass: startPosClass,
                        finish: effectiveFinish ? `P${effectiveFinish}` : finishStr,
                        classFinish: classPos ? `P${classPos}` : '',
                        carNumber: carNum,
                        teamName: teamName || driverName,
                        car: carModel || 'Race Car',
                        carClass: carClass || 'All',
                        qualy: effectiveStart ? `P${effectiveStart}` : (qualy ? (qualy.startsWith('P') ? qualy : `P${qualy}`) : '-'),
                        lapsCompleted: laps,
                        incidents: incidents,
                        fastestLap: this.formatLapTime(fastestLap),
                        averageLap: this.formatLapTime(avgLap),
                        reasonOut: status,
                        drivers: driverName ? [driverName] : [],
                        customerIds: custIdVal ? [custIdVal] : []
                    });
                } else {
                    // Subsequent driver sharing this car in endurance race
                    const existing = carGroups.get(groupKey);
                    if (driverName && !existing.drivers.includes(driverName)) {
                        existing.drivers.push(driverName);
                    }
                    if (custIdVal && !existing.customerIds.includes(custIdVal)) {
                        existing.customerIds.push(custIdVal);
                    }
                    // Aggregate or preserve best statistics
                    existing.lapsCompleted = Math.max(existing.lapsCompleted, laps);
                    existing.incidents += incidents;
                }
            }

            const entries = Array.from(carGroups.values());
            // Derive in-class qualifying position if CSV only provided overall start pos
            const csvClassGroups = new Map();
            entries.forEach(e => {
                const cls = e.carClass || 'All';
                if (!csvClassGroups.has(cls)) csvClassGroups.set(cls, []);
                csvClassGroups.get(cls).push(e);
            });
            csvClassGroups.forEach(group => {
                const ranked = group.filter(e => e.startingPosition !== null).sort((a, b) => a.startingPosition - b.startingPosition);
                ranked.forEach((e, idx) => {
                    if (e.startingPositionInClass === null) {
                        e.startingPositionInClass = idx + 1;
                        e.qualy = `P${e.startingPositionInClass}`;
                    }
                });
            });
            // Sort by finishing position
            entries.sort((a, b) => (a.finishPositionOverall || 999) - (b.finishPositionOverall || 999));

            return {
                source: 'iracing_export_csv',
                subsessionId: metadata.subsessionId,
                sessionId: null,
                startTime: metadata.startTime,
                trackName: metadata.trackName,
                trackConfig: metadata.trackConfig,
                seriesName: null,
                split: 1,
                sof: 0,
                entries
            };
        },

        // ════════════════════════════════════════════════════════════
        // 3. JSON FILE PARSER (Official iRacing Subsession Results)
        // ════════════════════════════════════════════════════════════

        /**
         * Parses official iRacing JSON subsession results export
         */
        parseJSON(jsonContent) {
            let data = jsonContent;
            if (typeof jsonContent === 'string') {
                try {
                    data = JSON.parse(jsonContent);
                } catch (e) {
                    throw new Error("Invalid JSON syntax: " + e.message);
                }
            }

            if (!data || typeof data !== 'object') {
                throw new Error("JSON results payload is empty or invalid.");
            }

            // Handle wrapped iRacing JSON responses e.g. { type: "event_result", data: { ... } }
            if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
                data = data.data;
            }

            // Extract session metadata
            const subsessionId = data.subsession_id ? String(data.subsession_id) : (data.subsessionId ? String(data.subsessionId) : null);
            const sessionId = data.session_id ? String(data.session_id) : null;
            const startTime = data.start_time || data.startTime || null;
            const seriesName = data.series_name || data.seriesName || (data.event_name || data.eventName || null);

            let trackName = null;
            let trackConfig = null;
            if (data.track && typeof data.track === 'object') {
                trackName = data.track.track_name || data.track.name || null;
                trackConfig = data.track.config_name || data.track.config || null;
            } else if (typeof data.track_name === 'string') {
                trackName = data.track_name;
                trackConfig = data.config_name || null;
            }

            const split = data.split || 1;
            const sof = data.event_strength_of_field || data.strength_of_field || data.sof || 0;
            const discipline = (data.track && data.track.category) || data.category || data.discipline || 'Sports Car';
            const eventType = data.event_type_name || data.event_type || 'Race';
            const seasonYear = data.season_year || (startTime ? new Date(startTime).getUTCFullYear() : new Date().getUTCFullYear());
            const seasonQuarter = data.season_quarter || null;

            // Locate race session results
            let sessionResultsArray = null;
            if (Array.isArray(data.session_results)) {
                // Find session of type Race (simsession_type_name === 'Race' or simsession_type === 6)
                const raceSession = data.session_results.find(s => 
                    (s.simsession_type_name && s.simsession_type_name.toLowerCase() === 'race') ||
                    (s.simsession_name && s.simsession_name.toLowerCase().includes('race')) ||
                    s.simsession_type === 6
                );
                sessionResultsArray = raceSession ? raceSession.results : (data.session_results[data.session_results.length - 1] ? data.session_results[data.session_results.length - 1].results : null);
            } else if (Array.isArray(data.results)) {
                sessionResultsArray = data.results;
            } else if (Array.isArray(data.driver_results)) {
                sessionResultsArray = data.driver_results;
            } else if (Array.isArray(data)) {
                sessionResultsArray = data;
            }

            if (!sessionResultsArray || !Array.isArray(sessionResultsArray)) {
                throw new Error("Could not find race session results in iRacing JSON structure (missing session_results or results).");
            }

            // Detect whether finish_position is 0-indexed (official iRacing subsession JSON is 0-indexed: 0 = 1st place)
            const minFinishPos = sessionResultsArray.reduce((acc, r) => {
                const p = r.finish_position !== undefined ? r.finish_position : (r.finishPosition !== undefined ? r.finishPosition : null);
                return p !== null && p < acc ? p : acc;
            }, 9999);
            const isZeroIndexed = minFinishPos === 0 || sessionResultsArray.some(r => r.finish_position !== undefined);

            const classFastestLaps = {};
            const classParticipantCounts = {};
            sessionResultsArray.forEach(r => {
                const cls = r.car_class_short_name || r.car_class_name || r.carClassName || (r.car_class && r.car_class.short_name) || 'All';
                classParticipantCounts[cls] = (classParticipantCounts[cls] || 0) + 1;
                const checkLap = (rawVal) => {
                    const n = Number(rawVal);
                    if (Number.isFinite(n) && n > 0 && (!classFastestLaps[cls] || n < classFastestLaps[cls])) {
                        classFastestLaps[cls] = n;
                    }
                };
                checkLap(r.best_lap_time ?? r.bestLapTime ?? r.fastest_lap);
                if (Array.isArray(r.driver_results)) {
                    r.driver_results.forEach(d => checkLap(d.best_lap_time ?? d.bestLapTime ?? d.fastest_lap));
                }
            });

            const entries = [];

            sessionResultsArray.forEach((r, idx) => {
                // Finish positions
                const rawFinish = r.finish_position !== undefined ? r.finish_position : (r.finishPosition !== undefined ? r.finishPosition : idx);
                const rawClassFinish = r.finish_position_in_class !== undefined ? r.finish_position_in_class : (r.finishPositionInClass !== undefined ? r.finishPositionInClass : rawFinish);

                const finishPos = isZeroIndexed ? (rawFinish + 1) : rawFinish;
                const classPos = isZeroIndexed ? (rawClassFinish + 1) : rawClassFinish;

                // Starting positions
                const rawStart = r.starting_position !== undefined ? r.starting_position : (r.start_position !== undefined ? r.start_position : null);
                const startPos = rawStart !== null ? (isZeroIndexed ? rawStart + 1 : rawStart) : null;
                const rawClassStart = r.starting_position_in_class !== undefined ? r.starting_position_in_class : (r.startingPositionInClass !== undefined ? r.startingPositionInClass : null);
                const classStartPos = rawClassStart !== null ? (isZeroIndexed ? rawClassStart + 1 : rawClassStart) : null;

                // Car info
                const carModel = r.car_name || r.carName || (r.car && r.car.name ? r.car.name : 'Race Car');
                const carClass = r.car_class_short_name || r.car_class_name || r.carClassName || (r.car_class && r.car_class.short_name) || 'All';
                const carClassId = r.car_class_id || r.carClassId || (r.car_class && r.car_class.id) || null;
                let carNum = '';
                if (r.livery && r.livery.car_number !== undefined) {
                    carNum = String(r.livery.car_number);
                } else if (r.car_number !== undefined) {
                    carNum = String(r.car_number);
                } else if (r.carNumber !== undefined) {
                    carNum = String(r.carNumber);
                }

                // Drivers & Team identification
                let teamName = r.team_name || r.teamName || null;
                const isTeamEntry = Array.isArray(r.driver_results) && r.driver_results.length > 0;
                const teamId = r.team_id || r.teamId || (isTeamEntry ? (r.cust_id || r.custId || null) : null);
                const drivers = [];
                const customerIds = [];
                const driverPerformances = [];

                const extractDriverPerf = (d, fallbackRow) => {
                    const name = d.display_name || d.driver_name || d.name || '';
                    const cId = d.cust_id || d.custId || d.customerId || '';
                    const dLaps = Number(d.laps_complete ?? d.laps_completed ?? d.laps ?? 0) || 0;
                    const dInc = Number(d.incidents ?? d.incident_count ?? 0) || 0;
                    const dBestRaw = Number(d.best_lap_time ?? d.bestLapTime ?? d.fastest_lap ?? 0) || 0;
                    const dAvgRaw = Number(d.average_lap ?? d.avg_lap_time ?? 0) || 0;
                    const oldIR = Number(d.oldi_rating ?? d.old_irating ?? d.oldIRating ?? 0) || 0;
                    const newIR = Number(d.newi_rating ?? d.new_irating ?? d.newIRating ?? 0) || 0;
                    const dReason = d.reason_out || d.status || fallbackRow.reason_out || fallbackRow.status || 'Running';
                    const dRawStart = d.starting_position !== undefined ? d.starting_position : (d.start_position !== undefined ? d.start_position : null);
                    const dStartPos = dRawStart !== null ? (isZeroIndexed ? dRawStart + 1 : dRawStart) : startPos;
                    const lowerReason = String(dReason).toLowerCase();

                    return {
                        custId: cId ? String(cId) : '',
                        displayName: name,
                        lapsComplete: dLaps,
                        incidents: dInc,
                        bestLapTimeRaw: dBestRaw > 0 ? dBestRaw : 0,
                        bestLap: this.formatLapTime(dBestRaw),
                        avgLapTimeRaw: dAvgRaw > 0 ? dAvgRaw : 0,
                        averageLap: this.formatLapTime(dAvgRaw),
                        oldIRating: oldIR > 0 ? oldIR : 0,
                        newIRating: newIR > 0 ? newIR : 0,
                        iRatingDelta: (oldIR > 0 && newIR > 0) ? (newIR - oldIR) : null,
                        reasonOut: dReason,
                        zeroLapDriver: dLaps <= 0,
                        disconnectedOrRetired: lowerReason !== 'running' && lowerReason !== 'finished',
                        startingPosition: dStartPos,
                        teamFinishOverall: finishPos,
                        teamFinishInClass: classPos
                    };
                };

                if (isTeamEntry) {
                    // Multi-driver team endurance structure
                    // Official iRacing team exports store the team name in r.display_name
                    if (!teamName && r.display_name) {
                        teamName = r.display_name;
                    }
                    r.driver_results.forEach(d => {
                        const name = d.display_name || d.name;
                        if (name && !drivers.includes(name)) drivers.push(name);
                        const cId = d.cust_id || d.custId || d.customerId;
                        if (cId && !customerIds.includes(cId)) customerIds.push(cId);
                        driverPerformances.push(extractDriverPerf(d, r));
                    });
                } else {
                    // Solo sprint entry
                    const name = r.display_name || r.driver_name || r.name;
                    if (name) drivers.push(name);
                    const cId = r.cust_id || r.custId || r.customerId;
                    if (cId) customerIds.push(cId);
                    driverPerformances.push(extractDriverPerf(r, r));
                }

                if (!teamName) {
                    teamName = drivers.length > 0 ? drivers.join(' / ') : (carNum ? `Car #${carNum}` : `Entry ${idx + 1}`);
                }

                const lapsCompleted = r.laps_complete !== undefined ? r.laps_complete : (r.laps_completed !== undefined ? r.laps_completed : (r.laps || 0));
                const lapsLead = r.laps_lead || r.lapsLead || 0;
                const incidents = r.incidents !== undefined ? r.incidents : (r.incident_count || 0);
                const bestLapRaw = r.best_lap_time || r.bestLapTime || r.fastest_lap;
                const avgLapRaw = r.average_lap || r.avg_lap_time;
                const status = r.reason_out || r.status || 'Running';
                const champPts = r.champ_points || r.points || 0;

                entries.push({
                    finishPositionOverall: finishPos,
                    finishPositionInClass: classPos,
                    finish: `P${classPos}`,
                    classFinish: `P${classPos}`,
                    startingPosition: startPos,
                    startingPositionInClass: classStartPos,
                    qualy: classStartPos !== null ? `P${classStartPos}` : (startPos !== null ? `P${startPos}` : '-'),
                    carNumber: carNum,
                    teamName,
                    teamId: teamId ? String(teamId) : null,
                    car: carModel,
                    carClass,
                    carClassId,
                    classFastestLapRaw: classFastestLaps[carClass] || 0,
                    classFieldSize: classParticipantCounts[carClass] || sessionResultsArray.length,
                    lapsCompleted,
                    lapsLead,
                    incidents,
                    fastestLap: this.formatLapTime(bestLapRaw),
                    averageLap: this.formatLapTime(avgLapRaw),
                    reasonOut: status,
                    drivers,
                    customerIds,
                    driverPerformances
                });
            });

            // Derive in-class qualifying position when JSON omits starting_position_in_class
            const jsonClassGroups = new Map();
            entries.forEach(e => {
                const cls = e.carClass || 'All';
                if (!jsonClassGroups.has(cls)) jsonClassGroups.set(cls, []);
                jsonClassGroups.get(cls).push(e);
            });
            jsonClassGroups.forEach(group => {
                const ranked = group.filter(e => e.startingPosition !== null).sort((a, b) => a.startingPosition - b.startingPosition);
                ranked.forEach((e, idx) => {
                    if (e.startingPositionInClass === null) {
                        e.startingPositionInClass = idx + 1;
                        e.qualy = `P${e.startingPositionInClass}`;
                    }
                });
            });

            // Sort by overall finish
            entries.sort((a, b) => a.finishPositionOverall - b.finishPositionOverall);

            return {
                source: 'iracing_export_json',
                subsessionId,
                sessionId,
                startTime,
                trackName,
                trackConfig,
                seriesName,
                discipline,
                eventType,
                seasonYear,
                seasonQuarter,
                numParticipants: sessionResultsArray.length,
                classFastestLaps,
                classParticipantCounts,
                split,
                sof,
                entries
            };
        },

        /**
         * Universal file parser (routes to JSON or CSV based on contents/extension)
         */
        parseFile(content, fileName = '') {
            if (!content) throw new Error("Empty file content received.");
            const trimmed = content.trim();

            if (fileName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
                return this.parseJSON(trimmed);
            } else if (fileName.endsWith('.csv') || trimmed.includes(',') || trimmed.includes(';')) {
                return this.parseCSV(trimmed);
            }
            // Fallback attempt: try JSON first, then CSV
            try {
                return this.parseJSON(trimmed);
            } catch (_) {
                return this.parseCSV(trimmed);
            }
        },

        // ════════════════════════════════════════════════════════════
        // 4. AUTOMATIC EVENT MATCHING ENGINE
        // ════════════════════════════════════════════════════════════

        /**
         * Normalizes string for token matching (lowercased, punctuation stripped)
         */
        tokenize(str) {
            if (!str) return [];
            return String(str)
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter(t => t.length > 1 && !['the', 'and', 'for', 'international', 'speedway', 'circuit', 'raceway', 'course'].includes(t));
        },

        /**
         * Computes Jaccard token similarity (0.0 to 1.0)
         */
        tokenSimilarity(strA, strB) {
            const tokensA = new Set(this.tokenize(strA));
            const tokensB = new Set(this.tokenize(strB));
            if (tokensA.size === 0 || tokensB.size === 0) return 0;

            let intersection = 0;
            tokensA.forEach(t => { if (tokensB.has(t)) intersection++; });
            const union = new Set([...tokensA, ...tokensB]).size;
            return union === 0 ? 0 : (intersection / union);
        },

        /**
         * Matches parsed race results to the best candidate in GRiD UP events collection.
         * Priority:
         * 1. Exact subsessionId match (if stored)
         * 2. Track & layout name similarity
         * 3. Date window match (startDate <= raceDate <= endDate or ±3 days)
         * 4. Series/Event name match
         * 5. Car classes match
         */
        matchEvent(parsedRace, allEvents = []) {
            if (!allEvents || allEvents.length === 0) {
                return {
                    matchedEvent: null,
                    confidenceScore: 0,
                    confidenceLevel: 'none',
                    reasons: ['No events available in database'],
                    candidates: []
                };
            }

            const raceSubsession = parsedRace.subsessionId ? String(parsedRace.subsessionId) : null;
            const raceDate = this.parseDateSafe(parsedRace.startTime);
            const raceTrack = parsedRace.trackName || '';
            const raceConfig = parsedRace.trackConfig || '';
            const raceSeries = parsedRace.seriesName || '';
            const raceClasses = new Set(parsedRace.entries.map(e => (e.carClass || '').toUpperCase()).filter(Boolean));

            const scoredCandidates = allEvents.map(evt => {
                let score = 0;
                const reasons = [];

                // 1. Direct SubsessionId match (highest precedence, 100%)
                if (raceSubsession && (evt.subsessionId === raceSubsession || evt.lastSubsessionId === raceSubsession)) {
                    score += 100;
                    reasons.push(`Direct Subsession ID match (${raceSubsession})`);
                    return { event: evt, score: 100, reasons };
                }

                // 2. Track matching (up to 40 points)
                const eventTrack = evt.track || evt.trackName || '';
                const eventLayout = evt.trackLayout || evt.layout || '';
                const trackSim = this.tokenSimilarity(raceTrack, eventTrack);
                if (trackSim > 0.4) {
                    const trackPts = Math.round(trackSim * 35);
                    score += trackPts;
                    reasons.push(`Track similarity: ${(trackSim * 100).toFixed(0)}%`);

                    // Bonus for layout matching
                    if (raceConfig && eventLayout && this.tokenSimilarity(raceConfig, eventLayout) > 0.3) {
                        score += 5;
                        reasons.push('Track layout matches');
                    }
                }

                // 3. Date Window matching (up to 35 points)
                if (raceDate) {
                    const evtStart = this.parseDateSafe(evt.startDate || evt.date);
                    const evtEnd = this.parseDateSafe(evt.endDate || evt.date);

                    if (evtStart && evtEnd) {
                        const startMs = evtStart.getTime() - (24 * 3600 * 1000); // 1-day buffer before
                        const endMs = evtEnd.getTime() + (24 * 3600 * 1000);     // 1-day buffer after
                        const raceMs = raceDate.getTime();

                        if (raceMs >= startMs && raceMs <= endMs) {
                            score += 35;
                            reasons.push('Race date falls directly within scheduled event window');
                        } else {
                            const diffDays = Math.abs(raceMs - evtStart.getTime()) / (1000 * 3600 * 24);
                            if (diffDays <= 3) {
                                score += 20;
                                reasons.push(`Race date within ${Math.round(diffDays)} days of scheduled start`);
                            } else if (diffDays <= 7) {
                                score += 10;
                                reasons.push('Race date within 1 week of scheduled start');
                            }
                        }
                    } else if (evtStart) {
                        const diffDays = Math.abs(raceDate.getTime() - evtStart.getTime()) / (1000 * 3600 * 24);
                        if (diffDays <= 3) {
                            score += 25;
                            reasons.push('Race date matches event date (±3 days)');
                        }
                    }
                }

                // 4. Series / Event Name similarity (up to 20 points)
                const eventName = evt.name || evt.title || '';
                const nameSim = Math.max(
                    this.tokenSimilarity(raceSeries, eventName),
                    this.tokenSimilarity(parsedRace.trackName, eventName)
                );
                if (nameSim > 0.25) {
                    const namePts = Math.min(20, Math.round(nameSim * 25));
                    score += namePts;
                    reasons.push(`Event title similarity: ${(nameSim * 100).toFixed(0)}%`);
                }

                // 5. Car Class overlap (up to 10 points)
                const eventClasses = Array.isArray(evt.classes) ? evt.classes : (evt.classes ? [evt.classes] : []);
                const upperEventClasses = eventClasses.map(c => String(c).toUpperCase());
                let classMatches = 0;
                raceClasses.forEach(rc => {
                    if (upperEventClasses.some(ec => ec.includes(rc) || rc.includes(ec))) {
                        classMatches++;
                    }
                });
                if (classMatches > 0) {
                    score += Math.min(10, classMatches * 5);
                    reasons.push(`Matched car classes (${classMatches})`);
                }

                // Normalize max score to 100
                const normalizedScore = Math.min(100, Math.max(0, score));
                return {
                    event: evt,
                    score: normalizedScore,
                    reasons
                };
            });

            // Sort candidates descending by score
            scoredCandidates.sort((a, b) => b.score - a.score);

            const topCandidate = scoredCandidates[0];
            const confidenceScore = topCandidate ? topCandidate.score : 0;
            let confidenceLevel = 'none';

            if (confidenceScore >= 75) {
                confidenceLevel = 'high';
            } else if (confidenceScore >= 50) {
                confidenceLevel = 'medium';
            } else if (confidenceScore > 0) {
                confidenceLevel = 'low';
            }

            return {
                matchedEvent: confidenceScore >= 50 ? topCandidate.event : null,
                confidenceScore,
                confidenceLevel,
                topCandidate: topCandidate ? topCandidate.event : null,
                reasons: topCandidate ? topCandidate.reasons : [],
                candidates: scoredCandidates.slice(0, 5)
            };
        },

        // ════════════════════════════════════════════════════════════
        // 5. AUTOMATIC TEAM & SQUAD MATCHING ENGINE
        // ════════════════════════════════════════════════════════════

        /**
         * Cleans iRacing duplicate name suffix digits and trailing whitespace
         * e.g. "Jacob Reid5" -> "Jacob Reid", "John Doe2" -> "John Doe"
         */
        cleanDriverName(name) {
            if (!name) return '';
            return String(name).replace(/(?<=[a-zA-Z])\s*\d+$/, '').trim();
        },

        /**
         * Matches an entry to registered GRiD UP squads and driver profiles
         * @param {Object} entry - Single race result entry
         * @param {Array} lineupTeams - Confirmed lineups from race_lineups/{eventId}
         * @param {Object|Array} registeredDrivers - Registered driver profiles from drivers collection
         */
        matchGridUpSquad(entry, lineupTeams = [], registeredDrivers = {}) {
            // Prepare driver lookup maps
            const idToDriverMap = new Map();
            const nameToDriverMap = new Map();

            const driversList = Array.isArray(registeredDrivers) 
                ? registeredDrivers 
                : Object.entries(registeredDrivers).map(([slug, data]) => ({ slug, ...data }));

            driversList.forEach(d => {
                const irId = d.iracingId || (d.iracing && d.iracing.customerId) || (d.iracing && d.iracing.id);
                if (irId) idToDriverMap.set(String(irId).trim(), d);
                if (d.name) nameToDriverMap.set(d.name.toLowerCase().trim(), d);
                if (d.driverName) nameToDriverMap.set(d.driverName.toLowerCase().trim(), d);
            });

            // 1. Check if carNumber matches a confirmed lineup in race_lineups/{eventId}
            const entryCarNum = String(entry.carNumber || '').replace(/[^0-9]/g, '');
            let matchedLineup = null;

            if (entryCarNum && Array.isArray(lineupTeams)) {
                matchedLineup = lineupTeams.find(t => {
                    const lNum = String(t.carNumber || t.number || '').replace(/[^0-9]/g, '');
                    return lNum && lNum === entryCarNum;
                });
            }

            // Extract confirmed lineup drivers list if available
            const lineupDriversList = (matchedLineup && Array.isArray(matchedLineup.drivers)) 
                ? matchedLineup.drivers.map(d => typeof d === 'string' ? d.trim() : (d.name || '')).filter(Boolean)
                : [];

            // 2. Identify matched GRiD UP squad members & resolve canonical website names
            const matchedDrivers = [];
            const unknownDrivers = [];

            const resolvedDrivers = entry.drivers.map((dName, idx) => {
                const custId = entry.customerIds && entry.customerIds[idx] ? String(entry.customerIds[idx]).trim() : null;
                const cleanedDName = this.cleanDriverName(dName);
                let matched = null;
                let resolvedCanonicalName = null;

                // Priority 1: Match by iRacing Customer ID (Highest fidelity)
                if (custId && idToDriverMap.has(custId)) {
                    matched = idToDriverMap.get(custId);
                    if (matched && (matched.name || matched.driverName)) {
                        resolvedCanonicalName = matched.name || matched.driverName;
                    }
                }

                // Priority 2: Match against confirmed event lineup drivers
                if (!resolvedCanonicalName && lineupDriversList.length > 0) {
                    const exact = lineupDriversList.find(l => l.toLowerCase() === cleanedDName.toLowerCase() || l.toLowerCase() === dName.toLowerCase());
                    if (exact) {
                        resolvedCanonicalName = exact;
                    } else {
                        // Fuzzy nickname / surname match (e.g. "Alexander Cortez" matches "Alex Cortez")
                        const fuzzy = lineupDriversList.find(l => {
                            const lParts = l.trim().toLowerCase().split(/\s+/);
                            const rParts = cleanedDName.trim().toLowerCase().split(/\s+/);
                            if (lParts.length > 1 && rParts.length > 1) {
                                const lSurname = lParts[lParts.length - 1];
                                const rSurname = rParts[rParts.length - 1];
                                if (lSurname === rSurname) {
                                    const lFirst = lParts[0];
                                    const rFirst = rParts[0];
                                    if (lFirst.startsWith(rFirst) || rFirst.startsWith(lFirst)) return true;
                                }
                            }
                            return false;
                        });
                        if (fuzzy) resolvedCanonicalName = fuzzy;
                    }
                }

                // Priority 3: Match by registered driver name (exact or cleaned)
                if (!matched) {
                    if (cleanedDName && nameToDriverMap.has(cleanedDName.toLowerCase())) {
                        matched = nameToDriverMap.get(cleanedDName.toLowerCase());
                    } else if (dName && nameToDriverMap.has(dName.toLowerCase().trim())) {
                        matched = nameToDriverMap.get(dName.toLowerCase().trim());
                    }
                }

                if (!resolvedCanonicalName && matched) {
                    resolvedCanonicalName = matched.name || matched.driverName;
                }

                // Priority 4: Fuzzy roster search (same surname + compatible given name in registered drivers)
                if (!resolvedCanonicalName) {
                    for (const prof of driversList) {
                        const pName = (prof.name || prof.driverName || '').trim();
                        if (!pName) continue;
                        const pParts = pName.toLowerCase().split(/\s+/);
                        const rParts = cleanedDName.toLowerCase().split(/\s+/);
                        if (pParts.length > 1 && rParts.length > 1 && pParts[pParts.length - 1] === rParts[rParts.length - 1]) {
                            if (pParts[0].startsWith(rParts[0]) || rParts[0].startsWith(pParts[0])) {
                                resolvedCanonicalName = pName;
                                matched = prof;
                                break;
                            }
                        }
                    }
                }

                // Fallback: cleaned driver name (stripping trailing iRacing duplicate digits like "Jacob Reid5" -> "Jacob Reid")
                const finalDriverName = resolvedCanonicalName || cleanedDName || dName;

                if (matched || (resolvedCanonicalName && lineupDriversList.includes(resolvedCanonicalName))) {
                    matchedDrivers.push({
                        name: finalDriverName,
                        originalName: dName,
                        custId,
                        profile: matched,
                        isMember: true
                    });
                } else {
                    unknownDrivers.push({
                        name: finalDriverName,
                        originalName: dName,
                        custId,
                        isMember: false
                    });
                }

                return finalDriverName;
            });

            // Preserve lineup order if all resolved drivers are in the confirmed lineup (e.g. Captain first)
            if (lineupDriversList.length > 0 && resolvedDrivers.every(d => lineupDriversList.includes(d))) {
                resolvedDrivers.sort((a, b) => lineupDriversList.indexOf(a) - lineupDriversList.indexOf(b));
            }

            // 3. Fallback team name keyword check
            const teamLower = (entry.teamName || '').toLowerCase();
            const hasGridUpName = teamLower.includes('grid up') || teamLower.includes('gridup');

            // 4. Determine squad match status
            let matchStatus = 'competitor';
            let matchConfidence = 0;
            const reasons = [];

            if (matchedLineup) {
                matchStatus = 'verified_squad';
                matchConfidence = 95;
                reasons.push(`Matched registered lineup car #${entryCarNum} (${matchedLineup.teamName || matchedLineup.name})`);
                if (matchedDrivers.length > 0) {
                    matchConfidence = 100;
                    reasons.push(`${matchedDrivers.length} verified team driver(s) in lineup`);
                }
            } else if (matchedDrivers.length > 0) {
                if (hasGridUpName) {
                    matchStatus = 'verified_squad';
                    matchConfidence = 90;
                    reasons.push(`Team name "${entry.teamName}" and ${matchedDrivers.length} verified member(s)`);
                } else {
                    matchStatus = 'potential_squad';
                    matchConfidence = 70;
                    reasons.push(`${matchedDrivers.length} registered GRiD UP driver(s) driving car #${entry.carNumber || 'N/A'}`);
                }
            } else if (hasGridUpName) {
                matchStatus = 'potential_squad';
                matchConfidence = 60;
                reasons.push(`Entry team name contains "GRiD UP", but driver IDs are unverified`);
            }

            // Resolved team display name (prioritize lineup name)
            const resolvedTeamName = matchedLineup 
                ? (matchedLineup.teamName || matchedLineup.name || entry.teamName) 
                : entry.teamName;

            return {
                isSquad: matchStatus !== 'competitor',
                matchStatus,
                matchConfidence,
                reasons,
                matchedLineup,
                matchedDrivers,
                unknownDrivers,
                resolvedTeamName,
                resolvedDrivers
            };
        },

        // ════════════════════════════════════════════════════════════
        // 6. DETERMINISTIC FIRESTORE DOCUMENT ID & STAGING
        // ════════════════════════════════════════════════════════════

        /**
         * Generates deterministic Firestore document ID:
         * Format: {eventId}_{carNumber}_{subsessionId}
         * Eliminates duplicate records and duplicate championship points upon re-import.
         */
        getDeterministicDocId(eventId, carNumber, subsessionId, fallbackName = '') {
            const cleanEvent = this.sanitizeDocId(eventId) || 'event';
            const cleanCar = this.sanitizeDocId(carNumber);
            const cleanSubsession = this.sanitizeDocId(subsessionId);

            if (cleanCar && cleanSubsession) {
                return `${cleanEvent}_${cleanCar}_${cleanSubsession}`;
            } else if (cleanSubsession) {
                const cleanName = this.sanitizeDocId(fallbackName) || 'team';
                return `${cleanEvent}_${cleanName}_${cleanSubsession}`;
            } else if (cleanCar) {
                return `${cleanEvent}_${cleanCar}`;
            }
            return `${cleanEvent}_${this.sanitizeDocId(fallbackName) || 'result'}`;
        },

        /**
         * Pre-flight conflict checker against existing Firestore results
         * Detects existing results and prevents duplicate imports or conflicting manual entries
         */
        checkConflicts(stagedEntries, existingResults = []) {
            const existingIdMap = new Map();
            const existingCarMap = new Map();

            existingResults.forEach(res => {
                if (res.id) existingIdMap.set(res.id, res);
                const carNum = res.carNumber || (res.teamName ? res.teamName.match(/#(\d+)/)?.[1] : null);
                if (res.eventId && carNum) {
                    existingCarMap.set(`${res.eventId}_${carNum}`, res);
                }
            });

            return stagedEntries.map(entry => {
                const docId = entry.targetDocId;
                const carKey = `${entry.eventId}_${entry.carNumber}`;

                let conflict = null;
                if (existingIdMap.has(docId)) {
                    conflict = {
                        type: 'exact_duplicate',
                        message: 'This exact race result has already been imported. Importing will safely update/merge it.',
                        existing: existingIdMap.get(docId)
                    };
                } else if (existingCarMap.has(carKey)) {
                    conflict = {
                        type: 'manual_conflict',
                        message: `A result for Car #${entry.carNumber} in this event already exists. Review to confirm replacement or merge.`,
                        existing: existingCarMap.get(carKey)
                    };
                }

                return {
                    ...entry,
                    conflict
                };
            });
        }
    };

    // Export for Node.js (CommonJS) and Browser
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = IRacingResultsParser;
    }
    if (typeof window !== 'undefined') {
        window.IRacingResultsParser = IRacingResultsParser;
    }

})(typeof globalThis !== 'undefined' ? globalThis : this);

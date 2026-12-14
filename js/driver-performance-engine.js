/**
 * GRiD UP — Driver Performance Rating (DPR) & Analytics Engine
 * ---------------------------------------------------------------------------
 * Scoring Version: dpr-v1.0
 * Computes individual driver ratings (0–100), confidence-adjusted season
 * standings, team comparisons, and traceable event-by-event history from
 * imported iRacing subsession JSON data.
 *
 * Weights:
 *   - Individual Pace:       30%
 *   - Consistency (Est.):    15%  (estimated from best vs. average lap)
 *   - Incident Management:   20%
 *   - Team Race Performance: 20%  (shared team finish contribution)
 *   - iRating Progression:   15%
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.DriverPerformanceEngine = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const DPR_CONFIG = {
        scoringVersion: 'dpr-v1.0',
        confidenceK: 5,
        weights: {
            pace: 0.30,
            consistency: 0.15,
            incidents: 0.20,
            team: 0.20,
            irating: 0.15
        }
    };

    function clamp(val, min, max) {
        return Math.max(min, Math.min(max, val));
    }

    function round1(val) {
        return Math.round(val * 10) / 10;
    }

    function round2(val) {
        return Math.round(val * 100) / 100;
    }

    /**
     * Format iRacing 1/10000th-second integer lap time into M:SS.mmm.
     */
    function formatLapTimeRaw(raw) {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) return '-';
        const totalSec = n / 10000;
        const mins = Math.floor(totalSec / 60);
        const secs = (totalSec % 60).toFixed(3).padStart(6, '0');
        return mins > 0 ? `${mins}:${secs}` : `${secs}s`;
    }

    /**
     * Determine confidence label from eligible event appearances (n).
     */
    function getConfidenceLabel(n) {
        if (n <= 0) return 'No eligible events';
        if (n <= 2) return 'Insufficient data';
        if (n <= 5) return 'Developing';
        if (n <= 10) return 'Moderate';
        if (n <= 20) return 'High';
        return 'Very high';
    }

    function getConfidenceTier(n) {
        if (n <= 2) return 'low';
        if (n <= 5) return 'developing';
        if (n <= 10) return 'moderate';
        if (n <= 20) return 'high';
        return 'very-high';
    }

    /**
     * A. Individual Pace (0–100) — compares driver best lap to class fastest lap
     * within the exact same car class and event. Never compares across classes.
     */
    function scorePace(driverBestRaw, classFastestRaw) {
        const dBest = Number(driverBestRaw);
        const cBest = Number(classFastestRaw);
        if (!Number.isFinite(dBest) || dBest <= 0 || !Number.isFinite(cBest) || cBest <= 0) {
            return null;
        }
        const gapPct = Math.max(0, ((dBest - cBest) / cBest) * 100);
        // 0% gap = 100, 1% = 88, 3% = 64, 5% = 40, >=8.3% = 0
        return round1(clamp(100 - gapPct * 12, 0, 100));
    }

    /**
     * B. Estimated Consistency (0–100) — uses best vs. average lap spread,
     * adjusting baseline tolerance for stint length (pit stops / fuel / traffic).
     * Explicitly an estimate because lap-by-lap timing is unavailable in JSON.
     */
    function scoreEstimatedConsistency(driverBestRaw, driverAvgRaw, lapsComplete) {
        const dBest = Number(driverBestRaw);
        const dAvg = Number(driverAvgRaw);
        const laps = Math.max(0, Number(lapsComplete) || 0);
        if (!Number.isFinite(dBest) || dBest <= 0 || !Number.isFinite(dAvg) || dAvg <= 0 || laps <= 0) {
            return null;
        }
        if (dAvg < dBest) return null; // invalid telemetry

        const spreadPct = ((dAvg - dBest) / dBest) * 100;
        // Longer stints include pit-in/out laps & traffic; allow ~1.2% + up to 2.2% stint allowance
        const expectedTolerancePct = 1.2 + Math.min(2.2, laps * 0.045);
        const excessPct = Math.max(0, spreadPct - expectedTolerancePct);
        return round1(clamp(96 - excessPct * 7.5, 15, 100));
    }

    /**
     * C. Incident Management (0–100) — based on Incidents per 100 laps,
     * with small-sample shrinkage for short stints (< 10 laps).
     */
    function scoreIncidents(incidents, lapsComplete) {
        const laps = Math.max(0, Number(lapsComplete) || 0);
        const inc = Math.max(0, Number(incidents) || 0);
        if (laps <= 0) return null;

        const incPer100 = (inc / laps) * 100;
        // 0 inc/100 => 100; 10 inc/100 => 76; 25 inc/100 => 40; 42+ => 0
        const rawScore = clamp(100 - incPer100 * 2.4, 0, 100);

        // Protect tiny samples (e.g. 2-lap stint with 1 offtrack) by blending toward 72
        const sampleWeight = Math.min(1, laps / 12);
        return round1(sampleWeight * rawScore + (1 - sampleWeight) * 72);
    }

    /**
     * D. Team Race Performance (0–100) — shared team contribution from class finish & field size.
     */
    function scoreTeamPerformance(classFinishPos, classFieldSize) {
        const pos = Number(classFinishPos);
        const field = Number(classFieldSize);
        if (!Number.isFinite(pos) || pos <= 0) return null;
        if (!Number.isFinite(field) || field <= 1) {
            return pos === 1 ? 90 : 65;
        }
        const boundedPos = clamp(pos, 1, field);
        const pct = (field - boundedPos) / (field - 1);
        return round1(25 + pct * 75);
    }

    /**
     * E. iRating Progression (0–100) — accounts for starting iRating vs SoF.
     */
    function scoreIRatingProgression(oldIR, newIR, sof) {
        const oldVal = Number(oldIR);
        const newVal = Number(newIR);
        if (!Number.isFinite(oldVal) || oldVal <= 0 || !Number.isFinite(newVal) || newVal <= 0) {
            return null;
        }
        const delta = newVal - oldVal;
        const sofFactor = clamp((Number(sof) || oldVal) / Math.max(1200, oldVal), 0.75, 1.35);
        const adjustedDelta = delta >= 0 ? delta * sofFactor : delta / sofFactor;
        // Neutral 65; +100 iR ~ 87; -100 iR ~ 43
        return round1(clamp(65 + adjustedDelta * 0.22, 15, 100));
    }

    /**
     * Compute event-level DPR breakdown for one driver performance record.
     */
    function computeEventDriverScore(driverPerf, eventCtx, config) {
        const cfg = config || DPR_CONFIG;
        const laps = Math.max(0, Number(driverPerf.lapsComplete) || 0);
        if (laps <= 0) {
            return {
                eligible: false,
                zeroLap: true,
                pace: null,
                consistency: null,
                incidents: null,
                team: null,
                irating: null,
                eventDpr: null,
                incPer100Laps: null
            };
        }

        const pace = scorePace(driverPerf.bestLapTimeRaw, eventCtx.classFastestLapRaw);
        const consistency = scoreEstimatedConsistency(driverPerf.bestLapTimeRaw, driverPerf.avgLapTimeRaw, laps);
        const incidents = scoreIncidents(driverPerf.incidents, laps);
        const team = scoreTeamPerformance(
            driverPerf.teamFinishInClass || eventCtx.finishPositionInClass || eventCtx.finishPositionOverall,
            eventCtx.classFieldSize || eventCtx.numParticipants
        );
        const irating = scoreIRatingProgression(driverPerf.oldIRating, driverPerf.newIRating, eventCtx.sof);

        const parts = [
            { val: pace, w: cfg.weights.pace },
            { val: consistency, w: cfg.weights.consistency },
            { val: incidents, w: cfg.weights.incidents },
            { val: team, w: cfg.weights.team },
            { val: irating, w: cfg.weights.irating }
        ].filter(p => p.val !== null);

        const totalWeight = parts.reduce((acc, p) => acc + p.w, 0);
        const eventDpr = totalWeight > 0
            ? round1(parts.reduce((acc, p) => acc + p.val * (p.w / totalWeight), 0))
            : null;

        return {
            eligible: eventDpr !== null,
            zeroLap: false,
            pace,
            consistency,
            incidents,
            team,
            irating,
            eventDpr,
            incPer100Laps: round2(((Number(driverPerf.incidents) || 0) / laps) * 100)
        };
    }

    function avgNullable(arr) {
        const valid = arr.filter(v => v !== null && v !== undefined && Number.isFinite(v));
        if (valid.length === 0) return null;
        return round1(valid.reduce((a, b) => a + b, 0) / valid.length);
    }

    /**
     * Build complete season leaderboard, driver profiles, and team comparison stats
     * from an array of event analytics records (`driver_analytics_events`).
     */
    function buildAnalyticsSnapshot(eventRecords, options = {}) {
        const cfg = {
            ...DPR_CONFIG,
            confidenceK: Number.isFinite(Number(options.confidenceK)) ? Number(options.confidenceK) : DPR_CONFIG.confidenceK
        };

        const seasonFilter = options.season && options.season !== 'all' ? String(options.season) : null;
        const disciplineFilter = options.discipline && options.discipline !== 'all' ? String(options.discipline).toLowerCase() : null;
        const classFilter = options.carClass && options.carClass !== 'all' ? String(options.carClass).toLowerCase() : null;

        // Sort chronologically so iRating / DPR progression charts are ordered
        const sortedEvents = [...(eventRecords || [])].sort((a, b) => {
            const da = new Date(a.eventDate || a.startTime || 0).getTime();
            const db = new Date(b.eventDate || b.startTime || 0).getTime();
            return da - db;
        });

        const seasonsSet = new Set();
        const disciplinesSet = new Set();
        const classesSet = new Set();
        const teamsSet = new Set();

        const filteredEvents = [];
        sortedEvents.forEach(ev => {
            const evSeason = String(ev.season || (ev.eventDate ? new Date(ev.eventDate).getFullYear() : '') || '2026');
            const evDisc = String(ev.discipline || 'Sports Car');
            const evClass = String(ev.carClass || 'All');
            const evTeam = String(ev.teamName || 'GRiD UP');

            seasonsSet.add(evSeason);
            disciplinesSet.add(evDisc);
            classesSet.add(evClass);
            teamsSet.add(evTeam);

            if (seasonFilter && evSeason !== seasonFilter) return;
            if (disciplineFilter && evDisc.toLowerCase() !== disciplineFilter) return;
            if (classFilter && evClass.toLowerCase() !== classFilter) return;
            filteredEvents.push({ ...ev, season: evSeason, discipline: evDisc, carClass: evClass, teamName: evTeam });
        });

        const driverMap = new Map();
        const teamMap = new Map();
        const seenEventIds = new Set();
        let totalLaps = 0;
        let totalIncidents = 0;

        filteredEvents.forEach(ev => {
            const eventKey = ev.subsessionId || ev.eventId || ev.id;
            if (eventKey) seenEventIds.add(String(eventKey));

            const teamName = ev.teamName || 'GRiD UP';
            if (!teamMap.has(teamName)) {
                teamMap.set(teamName, {
                    teamName,
                    teamId: ev.teamId || null,
                    driversSet: new Set(),
                    events: [],
                    finishes: [],
                    classFinishes: [],
                    totalLaps: 0,
                    totalIncidents: 0
                });
            }
            const teamStat = teamMap.get(teamName);
            const teamFinishClass = Number(ev.finishPositionInClass) || null;
            const teamFinishOverall = Number(ev.finishPositionOverall) || null;
            teamStat.events.push({
                eventId: ev.eventId || '',
                eventName: ev.eventName || ev.seriesName || 'Event',
                subsessionId: ev.subsessionId || '',
                date: ev.eventDate || ev.startTime || '',
                car: ev.car || '',
                carClass: ev.carClass || '',
                finishOverall: teamFinishOverall,
                finishInClass: teamFinishClass
            });
            if (teamFinishClass) teamStat.classFinishes.push(teamFinishClass);
            if (teamFinishOverall) teamStat.finishes.push(teamFinishOverall);

            const perfs = Array.isArray(ev.driverPerformances) ? ev.driverPerformances : [];
            perfs.forEach(dp => {
                // Permanent identifier: cust_id first, fallback to normalized name only if missing
                const custIdStr = dp.custId ? String(dp.custId).trim() : '';
                const driverKey = custIdStr ? `cid:${custIdStr}` : `name:${String(dp.displayName || 'Unknown').trim().toLowerCase()}`;

                if (!driverMap.has(driverKey)) {
                    driverMap.set(driverKey, {
                        key: driverKey,
                        custId: custIdStr || 'Unavailable',
                        displayName: dp.displayName || 'Unknown Driver',
                        currentTeam: teamName,
                        teamHistory: [],
                        disciplines: new Set(),
                        carClasses: new Set(),
                        appearances: [],
                        zeroLapAppearances: [],
                        totalLaps: 0,
                        totalIncidents: 0,
                        bestLapRaw: null,
                        bestLapFormatted: '-',
                        avgLapRaws: [],
                        startingIRating: null,
                        currentIRating: null,
                        totalIRatingDelta: 0,
                        teamFinishes: []
                    });
                }

                const drv = driverMap.get(driverKey);
                // Always update latest display name & current GRiD UP team while preserving cust_id identity
                if (dp.displayName) drv.displayName = dp.displayName;
                drv.currentTeam = teamName;
                if (!drv.teamHistory.includes(teamName)) drv.teamHistory.push(teamName);
                drv.disciplines.add(ev.discipline);
                drv.carClasses.add(ev.carClass);

                teamStat.driversSet.add(driverKey);

                const laps = Math.max(0, Number(dp.lapsComplete) || 0);
                const inc = Math.max(0, Number(dp.incidents) || 0);
                drv.totalLaps += laps;
                drv.totalIncidents += inc;
                totalLaps += laps;
                totalIncidents += inc;
                teamStat.totalLaps += laps;
                teamStat.totalIncidents += inc;

                if (dp.oldIRating > 0 && drv.startingIRating === null) {
                    drv.startingIRating = dp.oldIRating;
                }
                if (dp.newIRating > 0) {
                    drv.currentIRating = dp.newIRating;
                }
                if (Number.isFinite(dp.iRatingDelta)) {
                    drv.totalIRatingDelta += dp.iRatingDelta;
                }

                const scored = computeEventDriverScore(dp, ev, cfg);
                const appearanceRecord = {
                    docId: ev.id || '',
                    subsessionId: ev.subsessionId || '',
                    eventId: ev.eventId || '',
                    eventName: ev.eventName || ev.seriesName || 'Event',
                    seriesName: ev.seriesName || '',
                    trackName: ev.trackName || '',
                    trackConfig: ev.trackConfig || '',
                    eventDate: ev.eventDate || ev.startTime || '',
                    season: ev.season,
                    discipline: ev.discipline,
                    car: ev.car || '',
                    carClass: ev.carClass || '',
                    teamName,
                    teamId: ev.teamId || null,
                    sof: Number(ev.sof) || 0,
                    numParticipants: Number(ev.numParticipants) || 0,
                    classFieldSize: Number(ev.classFieldSize) || Number(ev.numParticipants) || 0,
                    startingPosition: dp.startingPosition || ev.startingPosition || null,
                    sharedTeamFinishOverall: teamFinishOverall,
                    sharedTeamFinishInClass: teamFinishClass,
                    lapsComplete: laps,
                    incidents: inc,
                    bestLapRaw: dp.bestLapTimeRaw > 0 ? dp.bestLapTimeRaw : null,
                    bestLap: dp.bestLap || formatLapTimeRaw(dp.bestLapTimeRaw),
                    avgLapRaw: dp.avgLapTimeRaw > 0 ? dp.avgLapTimeRaw : null,
                    avgLap: dp.averageLap || formatLapTimeRaw(dp.avgLapTimeRaw),
                    oldIRating: dp.oldIRating > 0 ? dp.oldIRating : null,
                    newIRating: dp.newIRating > 0 ? dp.newIRating : null,
                    iRatingDelta: Number.isFinite(dp.iRatingDelta) ? dp.iRatingDelta : null,
                    reasonOut: dp.reasonOut || ev.reasonOut || 'Running',
                    scored
                };

                if (scored.zeroLap) {
                    drv.zeroLapAppearances.push(appearanceRecord);
                } else {
                    drv.appearances.push(appearanceRecord);
                    if (teamFinishClass) drv.teamFinishes.push(teamFinishClass);
                    if (dp.bestLapTimeRaw > 0 && (drv.bestLapRaw === null || dp.bestLapTimeRaw < drv.bestLapRaw)) {
                        drv.bestLapRaw = dp.bestLapTimeRaw;
                        drv.bestLapFormatted = formatLapTimeRaw(dp.bestLapTimeRaw);
                    }
                    if (dp.avgLapTimeRaw > 0) drv.avgLapRaws.push(dp.avgLapTimeRaw);
                }
            });
        });

        // First pass: compute raw DPR per eligible driver to derive GRiD UP Team Average DPR
        const driverProfiles = [];
        const rawDprs = [];

        driverMap.forEach(drv => {
            const eligibleApps = drv.appearances.filter(a => a.scored.eligible);
            const n = eligibleApps.length;

            // Normalize across disciplines by averaging within each discipline first so multi-discipline drivers don't gain volume advantage
            const byDisc = new Map();
            eligibleApps.forEach(a => {
                if (!byDisc.has(a.discipline)) byDisc.set(a.discipline, []);
                byDisc.get(a.discipline).push(a);
            });

            const discPace = [];
            const discCons = [];
            const discInc = [];
            const discTeam = [];
            const discIr = [];
            const discRawDpr = [];

            byDisc.forEach(list => {
                const p = avgNullable(list.map(x => x.scored.pace));
                const c = avgNullable(list.map(x => x.scored.consistency));
                const i = avgNullable(list.map(x => x.scored.incidents));
                const t = avgNullable(list.map(x => x.scored.team));
                const r = avgNullable(list.map(x => x.scored.irating));
                const d = avgNullable(list.map(x => x.scored.eventDpr));
                if (p !== null) discPace.push(p);
                if (c !== null) discCons.push(c);
                if (i !== null) discInc.push(i);
                if (t !== null) discTeam.push(t);
                if (r !== null) discIr.push(r);
                if (d !== null) discRawDpr.push(d);
            });

            const paceScore = avgNullable(discPace);
            const consistencyScore = avgNullable(discCons);
            const incidentScore = avgNullable(discInc);
            const teamScore = avgNullable(discTeam);
            const iratingScore = avgNullable(discIr);
            const rawDpr = avgNullable(discRawDpr);

            if (rawDpr !== null) rawDprs.push(rawDpr);

            // Compute previous DPR (excluding latest eligible event) for trend delta
            let prevRawDpr = null;
            if (n >= 2) {
                prevRawDpr = avgNullable(eligibleApps.slice(0, -1).map(x => x.scored.eventDpr));
            }

            const avgTeamFinish = drv.teamFinishes.length > 0
                ? round1(drv.teamFinishes.reduce((a, b) => a + b, 0) / drv.teamFinishes.length)
                : null;
            const bestTeamFinish = drv.teamFinishes.length > 0
                ? Math.min(...drv.teamFinishes)
                : null;
            const incPer100Laps = drv.totalLaps > 0
                ? round2((drv.totalIncidents / drv.totalLaps) * 100)
                : null;
            const avgLapFormatted = drv.avgLapRaws.length > 0
                ? formatLapTimeRaw(drv.avgLapRaws.reduce((a, b) => a + b, 0) / drv.avgLapRaws.length)
                : '-';

            driverProfiles.push({
                custId: drv.custId,
                displayName: drv.displayName,
                currentTeam: drv.currentTeam,
                teamHistory: drv.teamHistory,
                disciplines: Array.from(drv.disciplines),
                carClasses: Array.from(drv.carClasses),
                eventsEntered: n,
                zeroLapCount: drv.zeroLapAppearances.length,
                confidenceLabel: getConfidenceLabel(n),
                confidenceTier: getConfidenceTier(n),
                paceScore,
                consistencyScore,
                incidentScore,
                teamScore,
                iratingScore,
                rawDpr,
                prevRawDpr,
                adjustedDpr: rawDpr,
                dprDelta: null,
                totalLaps: drv.totalLaps,
                totalIncidents: drv.totalIncidents,
                incPer100Laps,
                avgTeamFinish,
                bestTeamFinish,
                bestLap: drv.bestLapFormatted,
                avgLap: avgLapFormatted,
                startingIRating: drv.startingIRating,
                currentIRating: drv.currentIRating,
                totalIRatingDelta: drv.startingIRating && drv.currentIRating
                    ? (drv.currentIRating - drv.startingIRating)
                    : (drv.totalIRatingDelta || null),
                appearances: drv.appearances,
                zeroLapAppearances: drv.zeroLapAppearances,
                scoringVersion: cfg.scoringVersion
            });
        });

        const teamAverageDpr = rawDprs.length > 0
            ? round1(rawDprs.reduce((a, b) => a + b, 0) / rawDprs.length)
            : 60.0;

        // Second pass: apply confidence shrinkage Adjusted DPR = (n/(n+k))*Raw + (k/(n+k))*TeamAvg
        const k = cfg.confidenceK;
        driverProfiles.forEach(p => {
            const n = p.eventsEntered;
            if (p.rawDpr !== null && n > 0) {
                p.adjustedDpr = round1((n / (n + k)) * p.rawDpr + (k / (n + k)) * teamAverageDpr);
                if (p.prevRawDpr !== null && n >= 2) {
                    const prevN = n - 1;
                    const prevAdj = round1((prevN / (prevN + k)) * p.prevRawDpr + (k / (prevN + k)) * teamAverageDpr);
                    p.dprDelta = round1(p.adjustedDpr - prevAdj);
                }
            } else {
                p.adjustedDpr = null;
            }
        });

        // Rank eligible drivers descending by adjustedDpr
        driverProfiles.sort((a, b) => {
            if (a.adjustedDpr === null && b.adjustedDpr === null) return b.totalLaps - a.totalLaps;
            if (a.adjustedDpr === null) return 1;
            if (b.adjustedDpr === null) return -1;
            if (b.adjustedDpr !== a.adjustedDpr) return b.adjustedDpr - a.adjustedDpr;
            return b.eventsEntered - a.eventsEntered;
        });

        driverProfiles.forEach((p, idx) => {
            p.rank = p.adjustedDpr !== null ? idx + 1 : null;
        });

        // Build individual team comparison stats
        const teamStats = [];
        teamMap.forEach(t => {
            const teamDrivers = driverProfiles.filter(d => d.currentTeam === t.teamName || d.teamHistory.includes(t.teamName));
            const teamAvgDpr = avgNullable(teamDrivers.map(d => d.adjustedDpr));
            const avgClassFinish = t.classFinishes.length > 0
                ? round1(t.classFinishes.reduce((a, b) => a + b, 0) / t.classFinishes.length)
                : null;
            const bestClassFinish = t.classFinishes.length > 0
                ? Math.min(...t.classFinishes)
                : null;

            teamStats.push({
                teamName: t.teamName,
                teamId: t.teamId,
                driverCount: t.driversSet.size,
                eventsEntered: t.events.length,
                finishes: t.classFinishes,
                avgFinish: avgClassFinish,
                bestFinish: bestClassFinish,
                totalLaps: t.totalLaps,
                totalIncidents: t.totalIncidents,
                avgDriverDpr: teamAvgDpr,
                events: t.events
            });
        });

        teamStats.sort((a, b) => {
            if (a.avgDriverDpr === null && b.avgDriverDpr === null) return b.eventsEntered - a.eventsEntered;
            if (a.avgDriverDpr === null) return 1;
            if (b.avgDriverDpr === null) return -1;
            return b.avgDriverDpr - a.avgDriverDpr;
        });

        return {
            scoringVersion: cfg.scoringVersion,
            confidenceK: k,
            teamAverageDpr,
            summary: {
                totalDrivers: driverProfiles.length,
                totalEventsAnalysed: seenEventIds.size,
                totalLaps,
                totalIncidents
            },
            filters: {
                seasons: Array.from(seasonsSet).sort().reverse(),
                disciplines: Array.from(disciplinesSet).sort(),
                carClasses: Array.from(classesSet).sort(),
                teams: Array.from(teamsSet).sort()
            },
            drivers: driverProfiles,
            teams: teamStats
        };
    }

    return {
        DPR_CONFIG,
        formatLapTimeRaw,
        getConfidenceLabel,
        scorePace,
        scoreEstimatedConsistency,
        scoreIncidents,
        scoreTeamPerformance,
        scoreIRatingProgression,
        computeEventDriverScore,
        buildAnalyticsSnapshot
    };
}));

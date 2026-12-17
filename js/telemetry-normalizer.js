(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.GridUpTelemetryNormalizer = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    function toFiniteNumber(val) {
        if (val === null || val === undefined || val === '') return null;
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
    }

    function clonePlainObject(obj) {
        if (!obj || typeof obj !== 'object') return null;
        return { ...obj };
    }

    function normalizeRaceLog(rawDoc) {
        const doc = (rawDoc && typeof rawDoc === 'object' && !Array.isArray(rawDoc)) ? rawDoc : {};
        const rawInfo = (doc.session_info && typeof doc.session_info === 'object' && !Array.isArray(doc.session_info)) ? doc.session_info : {};
        const rawSummary = (doc.summary && typeof doc.summary === 'object' && !Array.isArray(doc.summary)) ? doc.summary : {};

        const detectedVersion = toFiniteNumber(rawInfo.schemaVersion);
        const schemaVersion = (detectedVersion !== null && detectedVersion >= 2) ? Math.floor(detectedVersion) : 1;
        const isLegacyV1 = schemaVersion < 2;

        const meta = {
            uid: typeof doc.uid === 'string' ? doc.uid : '',
            machineId: typeof doc.machineId === 'string' ? doc.machineId : '',
            sid: rawInfo.sid !== undefined && rawInfo.sid !== null ? String(rawInfo.sid) : '',
            subsessionId: toFiniteNumber(rawInfo.subsessionId),
            sessionNum: toFiniteNumber(rawInfo.sessionNum),
            sessionType: (typeof rawInfo.sessionType === 'string' && rawInfo.sessionType.trim()) ? rawInfo.sessionType.trim() : 'Session',
            trackId: toFiniteNumber(rawInfo.trackId),
            trackName: (typeof rawInfo.trackName === 'string' && rawInfo.trackName.trim()) ? rawInfo.trackName.trim() : 'Unknown Track',
            carName: (typeof rawInfo.carName === 'string' && rawInfo.carName.trim()) ? rawInfo.carName.trim() : 'Unknown Car',
            driverName: (typeof rawInfo.driverName === 'string' && rawInfo.driverName.trim()) ? rawInfo.driverName.trim() : 'Unknown Driver',
            driverAttributionSource: 'configured_local_driver',
            teamId: (typeof rawInfo.teamId === 'string' && rawInfo.teamId.trim()) ? rawInfo.teamId.trim() : 'solo',
            date: (typeof rawInfo.date === 'string' && rawInfo.date.trim()) ? rawInfo.date.trim() : '--',
            recordingInstanceId: (typeof rawInfo.recordingInstanceId === 'string' && rawInfo.recordingInstanceId.trim()) ? rawInfo.recordingInstanceId.trim() : null,
            schemaVersion,
            isLegacyV1,
        };

        // Normalize Setup Registry without mutating rawDoc
        const setupsById = {};
        const setupOrder = [];
        let activeSetupId = null;

        if (!isLegacyV1 && doc.car_setup && typeof doc.car_setup === 'object' && doc.car_setup.setups && typeof doc.car_setup.setups === 'object') {
            activeSetupId = typeof doc.car_setup.activeSetupId === 'string' ? doc.car_setup.activeSetupId : null;
            for (const [id, entry] of Object.entries(doc.car_setup.setups)) {
                if (!entry || typeof entry !== 'object') continue;
                setupsById[id] = {
                    setupId: id,
                    setupName: entry.setupName || 'iRacing Garage Setup',
                    isModified: Boolean(entry.isModified),
                    capturedAt: toFiniteNumber(entry.capturedAt),
                    hasRawYaml: Boolean(entry.rawYaml),
                    source: 'v2_registry',
                };
                setupOrder.push(id);
            }
        } else if (doc.car_setup && typeof doc.car_setup === 'object' && !doc.car_setup.setups) {
            const legId = 'legacy_root';
            setupsById[legId] = {
                setupId: legId,
                setupName: doc.car_setup.setupName || 'iRacing Garage Setup',
                isModified: Boolean(doc.car_setup.isModified),
                capturedAt: toFiniteNumber(doc.car_setup.capturedAt),
                hasRawYaml: Boolean(doc.car_setup.rawYaml || doc.car_setup.garageYaml),
                source: 'v1_embedded',
            };
            setupOrder.push(legId);
            activeSetupId = legId;
        }

        // Normalize Laps
        const rawLaps = Array.isArray(doc.laps) ? doc.laps : [];
        const laps = [];
        let malformedLapCount = 0;
        let invalidFuelLapCount = 0;
        let partialFuelLapCount = 0;
        let missingSetupRefCount = 0;
        let prevSetupId = null;
        let legacyCounter = 1;

        for (let i = 0; i < rawLaps.length; i++) {
            const raw = rawLaps[i];
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                malformedLapCount++;
                continue;
            }
            const lapNum = toFiniteNumber(raw.lap_num);
            if (lapNum === null) {
                malformedLapCount++;
                continue;
            }
            const rawTime = toFiniteNumber(raw.lap_time);
            const lapTime = (rawTime !== null && rawTime > 0) ? rawTime : null;
            const fuelLevel = toFiniteNumber(raw.fuel_level);
            const rawFuelUsed = toFiniteNumber(raw.fuel_used);
            const rawFuelAdded = toFiniteNumber(raw.fuel_added);
            const fuelAdded = (rawFuelAdded !== null && rawFuelAdded > 0) ? rawFuelAdded : 0;

            let fuelValid = false;
            let fuelValidityStatus = 'unknown_legacy';
            let fuelUsed = null;
            let legacyFuelUsed = null;
            let fuelUsedIsPartial = false;

            if (!isLegacyV1) {
                fuelUsedIsPartial = Boolean(raw.fuel_used_is_partial);
                if (raw.fuel_valid === true) {
                    fuelValid = true;
                    fuelValidityStatus = 'confirmed';
                    fuelUsed = (rawFuelUsed !== null && rawFuelUsed >= 0) ? rawFuelUsed : null;
                } else if (raw.fuel_valid === false) {
                    fuelValid = false;
                    fuelValidityStatus = 'invalid';
                    invalidFuelLapCount++;
                } else {
                    fuelValid = false;
                    fuelValidityStatus = 'unknown';
                    invalidFuelLapCount++;
                }
                if (fuelUsedIsPartial) partialFuelLapCount++;
            } else {
                // Legacy v1: never treat non-null fuel as confirmed valid
                fuelValid = false;
                fuelValidityStatus = 'unknown_legacy';
                legacyFuelUsed = (rawFuelUsed !== null && rawFuelUsed >= 0) ? rawFuelUsed : null;
            }

            const hasExplicitPit = typeof raw.is_pit_lap === 'boolean';
            const hasExplicitCaution = typeof raw.is_caution_lap === 'boolean';
            const isPitLap = hasExplicitPit ? raw.is_pit_lap : false;
            const isCautionLap = hasExplicitCaution ? raw.is_caution_lap : false;
            const classificationKnown = !isLegacyV1 || (hasExplicitPit && hasExplicitCaution);

            // Separate analytical eligibility
            const paceEligible = lapTime !== null && lapTime > 0;
            const cleanLapEligible = paceEligible && classificationKnown && !isPitLap && !isCautionLap;
            const fuelEligible = !isLegacyV1 && fuelValid && !fuelUsedIsPartial && fuelUsed !== null && fuelUsed > 0;
            const stintEligible = true;
            const incidentFreeKnown = false; // Per-lap incident flags are not captured on laps[]

            let setupId = typeof raw.setup_id === 'string' && raw.setup_id ? raw.setup_id : null;
            let setupName = (typeof raw.setup_name === 'string' && raw.setup_name) ? raw.setup_name : '';
            if (!setupId && raw.car_setup && typeof raw.car_setup === 'object') {
                setupName = setupName || raw.car_setup.setupName || 'iRacing Garage Setup';
                setupId = `legacy_lap_${legacyCounter++}`;
                if (!setupsById[setupId]) {
                    setupsById[setupId] = {
                        setupId,
                        setupName,
                        isModified: Boolean(raw.setup_modified || raw.car_setup.isModified),
                        capturedAt: toFiniteNumber(raw.car_setup.capturedAt),
                        hasRawYaml: Boolean(raw.car_setup.rawYaml || raw.car_setup.garageYaml),
                        source: 'v1_lap_embedded',
                    };
                    setupOrder.push(setupId);
                }
            } else if (setupId) {
                if (setupsById[setupId]) {
                    setupName = setupsById[setupId].setupName || setupName;
                } else {
                    missingSetupRefCount++;
                }
            }

            const setupChanged = Boolean(setupId && prevSetupId && setupId !== prevSetupId);
            if (setupId) prevSetupId = setupId;

            const posRaw = toFiniteNumber(raw.position);
            laps.push({
                lapNum,
                lapTime,
                fuelLevel,
                fuelUsed,
                legacyFuelUsed,
                fuelAdded,
                fuelValid,
                fuelValidityStatus,
                fuelUsedIsPartial,
                isPitLap,
                isCautionLap,
                classificationKnown,
                paceEligible,
                cleanLapEligible,
                fuelEligible,
                stintEligible,
                incidentFreeKnown,
                position: (posRaw !== null && posRaw > 0) ? Math.floor(posRaw) : null,
                trackTemp: toFiniteNumber(raw.track_temp),
                airTemp: toFiniteNumber(raw.air_temp),
                tyres: clonePlainObject(raw.tyres),
                setupId,
                setupName: setupName || null,
                setupModified: Boolean(raw.setup_modified),
                setupChanged,
                timestamp: toFiniteNumber(raw.timestamp),
            });
        }

        // Normalize Stints
        const rawStints = Array.isArray(doc.stints) ? doc.stints : [];
        const stints = [];
        let malformedStintCount = 0;
        for (let i = 0; i < rawStints.length; i++) {
            const s = rawStints[i];
            if (!s || typeof s !== 'object' || Array.isArray(s)) {
                malformedStintCount++;
                continue;
            }
            stints.push({
                stintNum: toFiniteNumber(s.stint_num) ?? (stints.length + 1),
                driver: (typeof s.driver === 'string' && s.driver.trim()) ? s.driver.trim() : meta.driverName,
                driverAttributionNote: 'Configured local driver name',
                startLap: toFiniteNumber(s.start_lap),
                endLap: toFiniteNumber(s.end_lap),
                totalLaps: toFiniteNumber(s.total_laps) ?? 0,
                avgLapTime: toFiniteNumber(s.avg_lap_time),
                bestLapTime: toFiniteNumber(s.best_lap_time),
                fuelUsed: isLegacyV1 ? null : toFiniteNumber(s.fuel_used),
                legacyFuelUsed: isLegacyV1 ? toFiniteNumber(s.fuel_used) : null,
                fuelAdded: toFiniteNumber(s.fuel_added),
                durationSecs: toFiniteNumber(s.duration_secs),
                reasonEnded: (typeof s.reason_ended === 'string' && s.reason_ended.trim()) ? s.reason_ended.trim() : 'Completed',
            });
        }

        // Normalize Events
        const rawEvents = Array.isArray(doc.events) ? doc.events : [];
        const events = [];
        let malformedEventCount = 0;
        for (let i = 0; i < rawEvents.length; i++) {
            const e = rawEvents[i];
            if (!e || typeof e !== 'object' || Array.isArray(e)) {
                malformedEventCount++;
                continue;
            }
            events.push({
                lapNum: toFiniteNumber(e.lap_num),
                type: (typeof e.type === 'string' && e.type.trim()) ? e.type.trim().toLowerCase() : 'event',
                description: typeof e.description === 'string' ? e.description : '',
                timestamp: toFiniteNumber(e.timestamp),
                metadata: clonePlainObject(e.metadata),
            });
        }

        // Completeness & Quality
        const lapsTruncated = Boolean(rawSummary.laps_truncated);
        const eventsTruncated = Boolean(rawSummary.events_truncated);
        const setupYamlOmitted = Boolean(rawSummary.setup_yaml_omitted_cloud);
        const isPartial = (rawSummary.upload_completeness === 'partial') || lapsTruncated || eventsTruncated || setupYamlOmitted;
        const uploadCompleteness = (typeof rawSummary.upload_completeness === 'string' && rawSummary.upload_completeness)
            ? rawSummary.upload_completeness
            : (isPartial ? 'partial' : 'complete');

        const quality = {
            uploadCompleteness,
            isPartial,
            lapsTruncated,
            totalLapsLocal: toFiniteNumber(rawSummary.total_laps_local) ?? toFiniteNumber(rawSummary.total_laps) ?? laps.length,
            shownLaps: laps.length,
            eventsTruncated,
            totalEventsLocal: toFiniteNumber(rawSummary.total_events_local) ?? events.length,
            shownEvents: events.length,
            setupYamlOmitted,
            schemaVersion,
            isLegacyV1,
            invalidFuelLapCount,
            partialFuelLapCount,
            missingSetupRefCount,
            malformedLapCount,
            malformedStintCount,
            malformedEventCount,
        };

        // Summary calculations (strictly separating pace, clean pace, and confirmed fuel)
        const paceLaps = laps.filter(l => l.paceEligible);
        const cleanLaps = laps.filter(l => l.cleanLapEligible);
        const fuelLaps = laps.filter(l => l.fuelEligible);
        const confirmedFuelAll = laps.filter(l => !isLegacyV1 && l.fuelValid && l.fuelUsed !== null);

        const bestEligibleLap = paceLaps.length > 0 ? Math.min(...paceLaps.map(l => l.lapTime)) : null;
        const avgEligiblePace = paceLaps.length > 0 ? Number((paceLaps.reduce((a, b) => a + b.lapTime, 0) / paceLaps.length).toFixed(3)) : null;
        const bestCleanLap = cleanLaps.length > 0 ? Math.min(...cleanLaps.map(l => l.lapTime)) : null;
        const avgCleanPace = cleanLaps.length > 0 ? Number((cleanLaps.reduce((a, b) => a + b.lapTime, 0) / cleanLaps.length).toFixed(3)) : null;

        const confirmedFuelUsed = (!isLegacyV1 && confirmedFuelAll.length > 0)
            ? Number(confirmedFuelAll.reduce((a, b) => a + b.fuelUsed, 0).toFixed(2))
            : null;
        const legacyFuelUsedList = isLegacyV1 ? laps.map(l => l.legacyFuelUsed).filter(v => v !== null) : [];
        const legacyFuelUsed = isLegacyV1
            ? (legacyFuelUsedList.length > 0 ? Number(legacyFuelUsedList.reduce((a, b) => a + b, 0).toFixed(2)) : toFiniteNumber(rawSummary.fuel_used))
            : null;
        const totalFuelAdded = Number(laps.reduce((a, b) => a + b.fuelAdded, 0).toFixed(2));
        const confirmedAvgFuelPerLap = fuelLaps.length > 0
            ? Number((fuelLaps.reduce((a, b) => a + b.fuelUsed, 0) / fuelLaps.length).toFixed(3))
            : null;

        let lastValidFuelLevel = null;
        for (let i = laps.length - 1; i >= 0; i--) {
            if (!isLegacyV1 && laps[i].fuelValid && laps[i].fuelLevel !== null) {
                lastValidFuelLevel = laps[i].fuelLevel;
                break;
            }
        }
        const estimatedLapsRemaining = (confirmedAvgFuelPerLap !== null && confirmedAvgFuelPerLap > 0.1 && lastValidFuelLevel !== null && lastValidFuelLevel > 0 && fuelLaps.length >= 2)
            ? Number((lastValidFuelLevel / confirmedAvgFuelPerLap).toFixed(1))
            : null;

        const summary = {
            totalRecordedLaps: laps.length,
            totalLapsLocal: quality.totalLapsLocal,
            paceEligibleCount: paceLaps.length,
            cleanLapCount: cleanLaps.length,
            fuelEligibleCount: fuelLaps.length,
            bestEligibleLap,
            avgEligiblePace,
            bestCleanLap,
            avgCleanPace,
            confirmedFuelUsed,
            legacyFuelUsed,
            totalFuelAdded,
            confirmedAvgFuelPerLap,
            lastValidFuelLevel,
            estimatedLapsRemaining,
            pitLapCount: laps.filter(l => l.isPitLap).length,
            cautionLapCount: laps.filter(l => l.isCautionLap).length,
            refuelLapCount: laps.filter(l => l.fuelAdded > 0).length,
        };

        return {
            meta,
            quality,
            summary,
            laps,
            stints,
            events,
            setups: {
                activeSetupId,
                byId: setupsById,
                order: setupOrder,
            },
        };
    }

    function downsampleSeries(items, maxPoints) {
        if (!Array.isArray(items) || maxPoints <= 0 || items.length <= maxPoints) return items || [];
        const step = items.length / maxPoints;
        const out = [];
        for (let i = 0; i < maxPoints; i++) {
            const idx = Math.min(items.length - 1, Math.floor(i * step));
            out.push(items[idx]);
        }
        return out;
    }

    function formatLapTime(secs) {
        const val = toFiniteNumber(secs);
        if (val === null || val <= 0) return '--:--.---';
        const m = Math.floor(val / 60);
        const s = Math.floor(val % 60);
        const ms = Math.floor((val % 1) * 1000);
        return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
    }

    function formatDuration(secs) {
        const val = toFiniteNumber(secs);
        if (val === null || val < 0) return '--';
        const h = Math.floor(val / 3600);
        const m = Math.floor((val % 3600) / 60);
        const s = Math.floor(val % 60);
        return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
    }

    function assessLiveFuel(tel, session, averagingWindow) {
        const t = (tel && typeof tel === 'object') ? tel : {};
        const s = (session && typeof session === 'object') ? session : {};
        const rawFuel = toFiniteNumber(t.fuel ?? s.fuel_level);
        const fuelValid = (t.fuel_data_valid !== false) && rawFuel !== null && rawFuel >= 0;
        const fuelLevel = fuelValid ? rawFuel : null;
        const fuelCapacity = toFiniteNumber(t.fuel_capacity ?? s.fuel_capacity);

        let fuelPerLap = toFiniteNumber(t.fuel_per_lap);
        if (averagingWindow === 3 && toFiniteNumber(t.fuel_avg_3) > 0.1) fuelPerLap = toFiniteNumber(t.fuel_avg_3);
        else if (averagingWindow === 10 && toFiniteNumber(t.fuel_avg_10) > 0.1) fuelPerLap = toFiniteNumber(t.fuel_avg_10);
        else if (toFiniteNumber(t.fuel_avg_5) > 0.1) fuelPerLap = toFiniteNumber(t.fuel_avg_5);
        if (fuelPerLap !== null && fuelPerLap <= 0.1) fuelPerLap = null;

        const rawAvgLap = toFiniteNumber(t.avg_lap_time);
        const avgLapTime = (rawAvgLap !== null && rawAvgLap > 15) ? rawAvgLap : null;
        const rawFph = toFiniteNumber(t.fuel_per_hour ?? t.fuel_per_hour_sdk);
        const fuelPerHour = fuelValid
            ? ((rawFph !== null && rawFph > 0.5)
                ? rawFph
                : (fuelPerLap !== null && avgLapTime !== null ? Number(((fuelPerLap / avgLapTime) * 3600).toFixed(2)) : null))
            : null;
        if (!fuelValid) {
            fuelPerLap = null;
        }

        const lapsRemaining = (fuelValid && fuelLevel !== null && fuelLevel > 0 && fuelPerLap !== null && fuelPerLap > 0.1)
            ? Number((fuelLevel / fuelPerLap).toFixed(1))
            : null;
        const timeRemainingSec = (fuelValid && fuelLevel !== null && fuelLevel > 0)
            ? (fuelPerHour !== null ? Number(((fuelLevel / fuelPerHour) * 3600).toFixed(1)) : (lapsRemaining !== null && avgLapTime !== null ? Number((lapsRemaining * avgLapTime).toFixed(1)) : null))
            : null;
        const rawSessRem = toFiniteNumber(t.session_time_remain ?? s.session_time_remain);
        const sessionTimeRemain = (rawSessRem !== null && rawSessRem >= 0) ? rawSessRem : null;

        return {
            fuelValid,
            fuelLevel,
            fuelCapacity,
            fuelPerLap,
            avgLapTime,
            fuelPerHour,
            lapsRemaining,
            timeRemainingSec,
            sessionTimeRemain,
        };
    }

    /**
     * Evaluates live stream freshness using the recorder-originated `stream.timestamp`
     * (Unix epoch seconds or ms) against server-offset-adjusted `nowMs` (`Date.now() + serverTimeOffset`).
     */
    function assessStreamFreshness(stream, nowMs) {
        const now = toFiniteNumber(nowMs) ?? Date.now();
        const rawTs = toFiniteNumber(stream && stream.timestamp);
        if (rawTs === null || rawTs <= 0) {
            return { isFresh: false, isStale: true, ageSecs: null, status: 'UNKNOWN', label: 'No timestamp' };
        }
        const tsMs = rawTs < 1e12 ? rawTs * 1000 : rawTs;
        const ageSecs = (now - tsMs) / 1000;
        if (!Number.isFinite(ageSecs) || ageSecs < 0) {
            return { isFresh: false, isStale: true, ageSecs: null, status: 'UNKNOWN', label: 'Invalid future timestamp' };
        }
        const displaySecs = Math.floor(ageSecs);
        if (ageSecs <= 15) {
            return { isFresh: true, isStale: false, ageSecs, status: 'LIVE', label: `Live (${displaySecs}s ago)` };
        }
        if (ageSecs <= 45) {
            return { isFresh: false, isStale: true, ageSecs, status: 'STALE', label: `Stale (${displaySecs}s ago)` };
        }
        return { isFresh: false, isStale: true, ageSecs, status: 'OFFLINE', label: `Offline (${displaySecs}s ago)` };
    }

    /**
     * Classifies a driver's pit/track location state from iRacing TrkLoc `surface`
     * (-1=not_in_world, 0=off_track, 1=in_pit_stall, 2=aproaching_pits, 3=on_track)
     * and explicit `inPit` / `in_pit` flags without conflating approaching_pits (2) with in-pit.
     */
    function classifyPitState(driverObj, telObj) {
        const d = (driverObj && typeof driverObj === 'object') ? driverObj : {};
        const t = (telObj && typeof telObj === 'object') ? telObj : {};
        const rawSurface = toFiniteNumber(d.surface);
        const explicitInPit = d.inPit === true || d.in_pit === true;
        const lapHadPit = Boolean(t.lap_had_pit);
        const isSpectating = Boolean(t.isSpectating);

        let code = 'UNKNOWN';
        let label = 'Unknown';
        let inPit = false;
        let approachingPits = false;
        let offTrack = false;

        if (rawSurface === 1) {
            code = 'IN_PIT_STALL';
            label = 'In Pit Stall';
            inPit = true;
        } else if (explicitInPit) {
            code = 'PIT_LANE';
            label = 'Pit Lane';
            inPit = true;
        } else if (rawSurface === 2) {
            code = 'APPROACHING_PITS';
            label = 'Approaching Pits';
            approachingPits = true;
        } else if (rawSurface === 0) {
            code = 'OFF_TRACK';
            label = 'Off Track';
            offTrack = true;
        } else if (rawSurface === -1) {
            code = 'NOT_IN_WORLD';
            label = 'Out of Car';
        } else if (rawSurface === 3) {
            code = 'ON_TRACK';
            label = 'On Track';
        }

        return {
            code,
            label,
            inPit,
            approachingPits,
            offTrack,
            lapHadPit,
            isSpectating,
        };
    }

    const IRACING_FLAG_DEFS = [
        { mask: 0x0001, code: 'CHECKERED', label: 'Checkered', tone: 'info' },
        { mask: 0x0002, code: 'WHITE', label: 'White Flag', tone: 'info' },
        { mask: 0x0004, code: 'GREEN', label: 'Green Flag', tone: 'ok' },
        { mask: 0x0008, code: 'YELLOW', label: 'Yellow Flag', tone: 'warn' },
        { mask: 0x0010, code: 'RED', label: 'Red Flag', tone: 'danger' },
        { mask: 0x0020, code: 'BLUE', label: 'Blue Flag', tone: 'info' },
        { mask: 0x0040, code: 'DEBRIS', label: 'Debris', tone: 'warn' },
        { mask: 0x0080, code: 'CROSSED', label: 'Crossed', tone: 'warn' },
        { mask: 0x0100, code: 'YELLOW_WAVING', label: 'Yellow Waving', tone: 'warn' },
        { mask: 0x4000, code: 'CAUTION', label: 'Full Course Yellow', tone: 'warn' },
        { mask: 0x8000, code: 'CAUTION_WAVING', label: 'FCY Waving', tone: 'warn' },
        { mask: 0x010000, code: 'BLACK', label: 'Black Flag', tone: 'danger' },
        { mask: 0x020000, code: 'DISQUALIFY', label: 'Disqualified', tone: 'danger' },
        { mask: 0x080000, code: 'FURLED', label: 'Furled Black', tone: 'warn' },
        { mask: 0x100000, code: 'REPAIR', label: 'Meatball / Repair', tone: 'danger' },
    ];

    const BRIDGE_FLAG_ALIASES = {
        MEATBALL: 'REPAIR',
        DQ: 'DISQUALIFY',
        BLACK_WHITE: 'FURLED',
        BLACK_AND_WHITE: 'FURLED',
    };

    /**
     * Decodes iRacing session and target flag bitmasks or string/array flag lists.
     * Deduplicates equivalent flags across sources while preserving distinct active flags.
     */
    function decodeSimulatorFlags(sessionFlags, targetFlags) {
        const flags = [];
        const seenCodes = new Set();

        function addFlag(code, label, tone, source) {
            if (seenCodes.has(code)) return;
            seenCodes.add(code);
            flags.push({ code, label, tone, source });
        }

        function parseInput(val, source) {
            if (val === null || val === undefined || val === '' || val === 0) return;
            if (typeof val === 'number' && Number.isFinite(val)) {
                for (const def of IRACING_FLAG_DEFS) {
                    if ((val & def.mask) !== 0) {
                        addFlag(def.code, def.label, def.tone, source);
                    }
                }
                return;
            }
            const items = Array.isArray(val)
                ? val
                : String(val).split(/[,|]+/).map(s => s.trim()).filter(Boolean);
            for (const rawItem of items) {
                if (typeof rawItem !== 'string' && typeof rawItem !== 'number') continue;
                const trimmed = String(rawItem).trim();
                const upper = trimmed.toUpperCase().replace(/[\s-]+/g, '_');
                if (!upper || upper === 'NONE' || upper === 'CLEAR') continue;
                const aliased = BRIDGE_FLAG_ALIASES[upper] || upper;
                const matched = IRACING_FLAG_DEFS.find(
                    d => d.code === aliased || d.label.toUpperCase().replace(/[\s-]+/g, '_') === aliased
                );
                if (matched) {
                    addFlag(matched.code, matched.label, matched.tone, source);
                } else {
                    addFlag(`UNKNOWN_${upper}`, `Unknown: ${trimmed}`, 'info', source);
                }
            }
        }

        parseInput(sessionFlags, 'session');
        parseInput(targetFlags, 'target');

        const codes = new Set(flags.map(f => f.code));
        return {
            flags,
            hasCaution: codes.has('YELLOW') || codes.has('YELLOW_WAVING') || codes.has('CAUTION') || codes.has('CAUTION_WAVING'),
            hasPenalty: codes.has('BLACK') || codes.has('DISQUALIFY') || codes.has('FURLED'),
            hasBlue: codes.has('BLUE'),
            hasRepair: codes.has('REPAIR'),
        };
    }

    /**
     * Validates per-lap fuel consumption history without mixing remaining-fuel fields (`entry.fuel`).
     * Preserves chronological order when lap numbers are present.
     */
    function sanitizeFuelHistory(fuelHistory) {
        if (!Array.isArray(fuelHistory) || fuelHistory.length === 0) {
            return { valid: false, values: [] };
        }
        const entries = [];
        for (let i = 0; i < fuelHistory.length; i++) {
            const item = fuelHistory[i];
            if (typeof item === 'number') {
                if (Number.isFinite(item) && item > 0 && item <= 50) {
                    entries.push({ idx: i, lap: null, val: item });
                }
            } else if (item && typeof item === 'object' && !Array.isArray(item)) {
                const used = toFiniteNumber(item.fuel_used);
                if (used !== null && used > 0 && used <= 50) {
                    const lap = toFiniteNumber(item.lap);
                    entries.push({ idx: i, lap, val: used });
                }
            }
        }
        if (entries.length < 2) {
            return { valid: false, values: [] };
        }
        const allHaveLap = entries.every(e => e.lap !== null);
        if (allHaveLap) {
            entries.sort((a, b) => (a.lap - b.lap) || (a.idx - b.idx));
        }
        return {
            valid: true,
            values: entries.map(e => e.val).slice(-20),
        };
    }

    return {
        normalizeRaceLog,
        downsampleSeries,
        formatLapTime,
        formatDuration,
        assessLiveFuel,
        assessStreamFreshness,
        classifyPitState,
        decodeSimulatorFlags,
        sanitizeFuelHistory,
    };
});

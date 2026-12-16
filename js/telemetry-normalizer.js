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

    return {
        normalizeRaceLog,
        downsampleSeries,
    };
});

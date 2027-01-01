(function (root) {
    'use strict';

    const DEFAULT_APPROX_SLOTS = Object.freeze([
        'Friday 7:00 AM GMT',
        'Friday 5:00 PM GMT',
        'Saturday 12:00 AM GMT',
        'Saturday 1:00 PM GMT',
        'Flexible / Any time'
    ]);

    const REGISTRATION_STATUSES = Object.freeze([
        'Interested',
        'Under Review',
        'Contacted',
        'Team Assigned',
        'Withdrawn'
    ]);

    function escHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function normalizeSlotList(rawSlots) {
        if (!Array.isArray(rawSlots)) return [];
        return rawSlots
            .map(s => String(s ?? '').trim())
            .filter(Boolean);
    }

    function resolveEventTimeSlots(eventData, config) {
        const cfg = config && typeof config === 'object' ? config : null;
        const ev = eventData && typeof eventData === 'object' ? eventData : {};
        const cfgSlots = cfg ? normalizeSlotList(cfg.time_slots) : [];
        const evSlots = normalizeSlotList(ev.slots);

        let slots;
        let isApproximate = false;
        if (cfgSlots.length > 0) {
            slots = cfgSlots;
            isApproximate = slots.some(s => /daytime|evening|flexible|any time/i.test(s));
        } else if (evSlots.length > 0) {
            slots = evSlots.slice();
            if (!slots.some(s => /flexible/i.test(s))) {
                slots.push('Flexible / Any time');
            }
            isApproximate = false;
        } else {
            slots = DEFAULT_APPROX_SLOTS.slice();
            isApproximate = true;
        }

        const timezone = (cfg && cfg.timezone) ? String(cfg.timezone).trim() : (ev.timezone ? String(ev.timezone).trim() : 'GMT / UTC');
        const allowAlternative = cfg && typeof cfg.allow_alternative_slot === 'boolean' ? cfg.allow_alternative_slot : true;

        return { slots, timezone, isApproximate, allowAlternative };
    }

    function parseSlotUtcDate(slotStr, eventData) {
        const s = String(slotStr ?? '').trim();
        if (!s || /flexible|any time/i.test(s)) return null;

        const timeMatch = s.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)?\s*(?:GMT|UTC)\b/i);
        if (!timeMatch) return null;

        let hours = parseInt(timeMatch[1], 10);
        const mins = parseInt(timeMatch[2], 10);
        const ampm = timeMatch[3] ? timeMatch[3].toUpperCase() : '';
        if (Number.isNaN(hours) || Number.isNaN(mins) || mins < 0 || mins > 59) return null;
        if (ampm) {
            if (hours < 1 || hours > 12) return null;
            if (ampm === 'AM' && hours === 12) hours = 0;
            else if (ampm === 'PM' && hours < 12) hours += 12;
        } else if (hours > 23) {
            return null;
        }

        let refDate = null;
        const ev = eventData && typeof eventData === 'object' ? eventData : {};
        if (ev.startDate) {
            const parsed = typeof ev.startDate.toDate === 'function'
                ? ev.startDate.toDate()
                : (ev.startDate.seconds ? new Date(ev.startDate.seconds * 1000) : new Date(ev.startDate));
            if (parsed instanceof Date && !Number.isNaN(parsed.getTime())) refDate = parsed;
        } else if (ev.date) {
            const cleanDate = String(ev.date).replace(/[–—-]\s*\d{1,2}/g, '');
            const parsed = new Date(cleanDate);
            if (!Number.isNaN(parsed.getTime())) refDate = parsed;
        }
        if (!refDate) refDate = new Date();

        const dayMatch = s.match(/\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/i);
        const derived = new Date(refDate.getTime());
        if (dayMatch) {
            const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
            const targetIdx = days.indexOf(dayMatch[1].toLowerCase());
            const refIdx = derived.getUTCDay();
            let diff = targetIdx - refIdx;
            if (ev.startDate || ev.date) {
                if (diff < -3) diff += 7;
                if (diff > 3) diff -= 7;
            } else if (diff < 0) {
                diff += 7;
            }
            derived.setUTCDate(derived.getUTCDate() + diff);
        }
        derived.setUTCHours(hours, mins, 0, 0);
        return derived;
    }

    function formatSlotWithLocalTime(slotStr, eventData) {
        const s = String(slotStr ?? '').trim();
        if (!s || /flexible|any time/i.test(s)) return s;
        // Skip if slot already includes a parenthetical local/alt time
        if (/\([^)]*(?:AM|PM|:\d{2})[^)]*\)/i.test(s)) return s;

        const utcDate = parseSlotUtcDate(s, eventData);
        if (!utcDate) return s;

        try {
            const localStr = new Intl.DateTimeFormat([], {
                weekday: 'short',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short'
            }).format(utcDate);
            return `${s} (Your time: ${localStr})`;
        } catch (_) {
            return s;
        }
    }

    const CLASS_CAR_MODELS = Object.freeze({
        'GTP': [
            'Acura ARX-06 GTP',
            'Aston Martin Valkyrie AMR-LMH',
            'BMW M Hybrid V8',
            'Cadillac V-Series.R GTP',
            'Ferrari 499P',
            'Porsche 963 GTP'
        ],
        'LMP2': ['Dallara P217'],
        'LMP3': ['Ligier JS P320'],
        'GT3': [
            'Aston Martin Vantage GT3 EVO',
            'Audi R8 LMS EVO II GT3',
            'BMW M4 GT3 EVO',
            'Chevrolet Corvette Z06 GT3.R',
            'Ferrari 296 GT3',
            'Ford Mustang GT3',
            'Lamborghini Temerario GT3',
            'McLaren 720S GT3 EVO',
            'Mercedes-AMG GT3 2020',
            'Porsche 911 GT3 R (992)'
        ],
        'GTD': [
            'Aston Martin Vantage GT3 EVO',
            'Audi R8 LMS EVO II GT3',
            'BMW M4 GT3 EVO',
            'Chevrolet Corvette Z06 GT3.R',
            'Ferrari 296 GT3',
            'Ford Mustang GT3',
            'Lamborghini Temerario GT3',
            'McLaren 720S GT3 EVO',
            'Mercedes-AMG GT3 2020',
            'Porsche 911 GT3 R (992)'
        ],
        'GT4': [
            'Aston Martin Vantage GT4',
            'BMW M4 G82 GT4',
            'Ford Mustang GT4',
            'McLaren 570S GT4',
            'Mercedes-AMG GT4',
            'Porsche 718 Cayman GT4 Clubsport MR'
        ],
        'GTE': [
            'BMW M8 GTE',
            'Chevrolet Corvette C8.R GTE',
            'Ferrari 488 GTE',
            'Porsche 911 RSR'
        ],
        'TCR': [
            'Audi RS 3 LMS TCR',
            'Honda Civic Type R TCR',
            'Hyundai Elantra N TCR',
            'Hyundai Veloster N TCR'
        ],
        'PORSCHE CUP': ['Porsche 911 GT3 Cup (992)'],
        'BMW M2': ['BMW M2 CS Racing'],
        'SUPERCARS': [
            'Supercars Chevrolet Camaro Gen 3',
            'Supercars Ford Mustang Gen 3'
        ]
    });

    function normalizeClassKey(raw) {
        const s = String(raw ?? '').trim();
        if (!s) return '';
        const up = s.toUpperCase().replace(/\s+CLASS$/i, '').trim();
        if (up === 'SUPERCAR' || up === 'SUPERCARS') return 'SUPERCARS';
        if (up === 'PCUP' || up === 'PORSCHE CUP') return 'PORSCHE CUP';
        if (up === 'BMW M2' || up === 'M2') return 'BMW M2';
        if (CLASS_CAR_MODELS[up]) return up;
        return s;
    }

    function inferCarClassFromLabel(label) {
        const s = String(label ?? '').trim();
        if (!s) return '';
        const up = s.toUpperCase();
        for (const [cls, models] of Object.entries(CLASS_CAR_MODELS)) {
            if (up === cls || up === `${cls} CLASS`) return cls;
            if (models.some(m => m.toUpperCase() === up)) return cls;
        }
        if (/\bGTP\b|499P|963|V-SERIES|ARX-06|HYBRID V8|VALKYRIE|AMR-LMH/i.test(s)) return 'GTP';
        if (/\bLMP2\b|P217/i.test(s)) return 'LMP2';
        if (/\bLMP3\b|JS P320/i.test(s)) return 'LMP3';
        if (/\bGT3\b/i.test(s)) return 'GT3';
        if (/\bGT4\b/i.test(s)) return 'GT4';
        if (/\bGTE\b|RSR|C8\.R|M8 GTE|488 GTE/i.test(s)) return 'GTE';
        if (/\bTCR\b/i.test(s)) return 'TCR';
        if (/PORSCHE.*CUP|992.*CUP/i.test(s)) return 'PORSCHE CUP';
        if (/M2 CS/i.test(s)) return 'BMW M2';
        return s;
    }

    function resolveEventClassOptions(eventData, config) {
        const rawCars = resolveEventCars(eventData, config);
        const groups = new Map();

        function ensureGroup(clsName) {
            const key = normalizeClassKey(clsName);
            if (!key) return null;
            if (!groups.has(key)) groups.set(key, []);
            return groups.get(key);
        }

        function addModel(clsName, modelLabel) {
            const list = ensureGroup(clsName);
            if (!list) return;
            const clean = String(modelLabel ?? '').trim();
            if (clean && !list.includes(clean)) list.push(clean);
        }

        rawCars.forEach(item => {
            const label = String(item.label || '').trim();
            if (!label || /^\d[\d\-+]*\s*DRIVERS?\b/i.test(label) || /^TEAM EVENT$/i.test(label)) return;

            // Handle combined strings like "GTP + LMP2 + GT3"
            if (/\s\+\s/.test(label)) {
                label.split(/\s\+\s/).forEach(part => {
                    const cls = normalizeClassKey(part);
                    const models = CLASS_CAR_MODELS[cls];
                    if (models && models.length) {
                        models.forEach(m => addModel(cls, m));
                    } else {
                        ensureGroup(cls);
                    }
                });
                return;
            }

            const rawCls = String(item.carClass || '').trim();
            const inferredCls = inferCarClassFromLabel(label);
            const cls = rawCls && rawCls.toLowerCase() !== label.toLowerCase()
                ? normalizeClassKey(rawCls)
                : normalizeClassKey(inferredCls);

            const isGenericClassEntry = label.toUpperCase().replace(/\s+CLASS$/i, '').trim() === cls;
            if (isGenericClassEntry && CLASS_CAR_MODELS[cls]) {
                CLASS_CAR_MODELS[cls].forEach(m => addModel(cls, m));
            } else if (!isGenericClassEntry) {
                addModel(cls, label);
            } else {
                ensureGroup(cls);
            }
        });

        return Array.from(groups.entries()).map(([carClass, cars]) => ({
            carClass,
            cars
        }));
    }

    function resolveEventCars(eventData, config) {
        const cfg = config && typeof config === 'object' ? config : null;
        const ev = eventData && typeof eventData === 'object' ? eventData : {};
        const out = [];
        const seen = new Set();

        function pushCar(label, carClass) {
            const cleanLabel = String(label ?? '').trim();
            if (!cleanLabel) return;
            const cleanClass = String(carClass ?? cleanLabel).trim();
            const key = `${cleanLabel.toLowerCase()}||${cleanClass.toLowerCase()}`;
            if (seen.has(key)) return;
            seen.add(key);
            out.push({ label: cleanLabel, carClass: cleanClass });
        }

        if (cfg && Array.isArray(cfg.eligible_cars) && cfg.eligible_cars.length > 0) {
            cfg.eligible_cars.forEach(item => {
                if (typeof item === 'string') {
                    pushCar(item, item);
                } else if (item && typeof item === 'object') {
                    pushCar(item.label || item.car || item.name || item.className, item.carClass || item.className || item.class || item.label);
                }
            });
            return out;
        }

        if (Array.isArray(ev.cars) && ev.cars.length > 0) {
            ev.cars.forEach(item => {
                if (typeof item === 'string') {
                    pushCar(item, item);
                } else if (item && typeof item === 'object') {
                    pushCar(item.name || item.model || item.label, item.class || item.carClass || item.className || item.name);
                }
            });
            if (out.length > 0) return out;
        }

        if (Array.isArray(ev.classes) && ev.classes.length > 0) {
            ev.classes.forEach(c => pushCar(c, c));
        } else if (typeof ev.classes === 'string' && ev.classes.trim()) {
            ev.classes.split(',').forEach(c => pushCar(c.trim(), c.trim()));
        }

        return out;
    }

    function isConfigOpen(config, nowInput) {
        if (!config || typeof config !== 'object') {
            return { open: true, reason: '' };
        }
        const nowMs = nowInput instanceof Date ? nowInput.getTime() : (typeof nowInput === 'number' ? nowInput : Date.now());
        if (config.enabled === false) {
            return { open: false, reason: 'Interest registration is currently disabled for this event.' };
        }
        if (config.locked === true) {
            return { open: false, reason: 'Registrations have been locked by Team Admins for team formation.' };
        }
        if (config.opens_at) {
            const opensMs = Date.parse(config.opens_at);
            if (!Number.isNaN(opensMs) && nowMs < opensMs) {
                return { open: false, reason: `Registration opens on ${new Date(opensMs).toUTCString()}.` };
            }
        }
        if (config.closes_at) {
            const closesMs = Date.parse(config.closes_at);
            if (!Number.isNaN(closesMs) && nowMs > closesMs) {
                return { open: false, reason: `Registration closed on ${new Date(closesMs).toUTCString()}.` };
            }
        }
        return { open: true, reason: '' };
    }

    function isActiveRegistration(reg) {
        if (!reg || typeof reg !== 'object') return false;
        return String(reg.status || 'Interested').trim() !== 'Withdrawn';
    }

    function filterAndSortRegistrations(registrations, options) {
        const list = Array.isArray(registrations) ? registrations.slice() : [];
        const opts = options && typeof options === 'object' ? options : {};
        const carFilter = String(opts.carClass || '').trim().toLowerCase();
        const slotFilter = String(opts.timeSlot || '').trim().toLowerCase();
        const driverQuery = String(opts.driverQuery || '').trim().toLowerCase();
        const statusFilter = String(opts.status || '').trim();
        const sortBy = String(opts.sortBy || 'date_desc');

        const filtered = list.filter(reg => {
            if (!reg || typeof reg !== 'object') return false;
            const status = String(reg.status || 'Interested');
            if (statusFilter === 'ALL_ACTIVE') {
                if (status === 'Withdrawn') return false;
            } else if (statusFilter && statusFilter !== 'ALL') {
                if (status !== statusFilter) return false;
            }

            if (carFilter) {
                const rc = String(reg.preferred_class || '').toLowerCase();
                const rcar = String(reg.preferred_car || '').toLowerCase();
                if (rc !== carFilter && rcar !== carFilter) return false;
            }

            if (slotFilter) {
                const rs = String(reg.preferred_time_slot || '').toLowerCase();
                if (rs !== slotFilter) return false;
            }

            if (driverQuery) {
                const dn = String(reg.driver_name || '').toLowerCase();
                if (!dn.includes(driverQuery)) return false;
            }

            return true;
        });

        filtered.sort((a, b) => {
            if (sortBy === 'driver_asc') {
                return String(a.driver_name || '').localeCompare(String(b.driver_name || ''));
            }
            if (sortBy === 'car_asc') {
                const ca = String(a.preferred_class || a.preferred_car || '');
                const cb = String(b.preferred_class || b.preferred_car || '');
                return ca.localeCompare(cb) || String(a.driver_name || '').localeCompare(String(b.driver_name || ''));
            }
            if (sortBy === 'slot_asc') {
                return String(a.preferred_time_slot || '').localeCompare(String(b.preferred_time_slot || '')) ||
                    String(a.driver_name || '').localeCompare(String(b.driver_name || ''));
            }
            const ta = Date.parse(a.created_at || a.updated_at || 0) || 0;
            const tb = Date.parse(b.created_at || b.updated_at || 0) || 0;
            return sortBy === 'date_asc' ? ta - tb : tb - ta;
        });

        return filtered;
    }

    function formatDiscordInterestMessage(params) {
        const p = params && typeof params === 'object' ? params : {};
        const ev = p.event && typeof p.event === 'object' ? p.event : {};
        const allRegs = Array.isArray(p.registrations) ? p.registrations : [];
        const filterTimeSlot = String(p.filterTimeSlot || '').trim();
        const filterCarClass = String(p.filterCarClass || '').trim();

        const activeRegs = allRegs.filter(r => {
            if (!isActiveRegistration(r)) return false;
            if (filterTimeSlot && String(r.preferred_time_slot || '').trim() !== filterTimeSlot) return false;
            if (filterCarClass) {
                const cls = String(r.preferred_class || r.preferred_car || '').trim();
                const car = String(r.preferred_car || '').trim();
                if (cls !== filterCarClass && car !== filterCarClass) return false;
            }
            return true;
        });

        const eventName = String(ev.name || ev.id || 'Special Event').trim();
        const circuit = String(ev.track || ev.circuit || 'TBA').trim();
        const eventDate = String(ev.date || 'TBA').trim();

        const lines = [
            'GRiD UP — SPECIAL EVENT INTEREST',
            '',
            `Event: ${eventName}`,
            `Circuit: ${circuit}`,
            `Date: ${eventDate}`
        ];
        if (filterTimeSlot) lines.push(`Filtered Time Slot: ${filterTimeSlot}`);
        if (filterCarClass) lines.push(`Filtered Car / Class: ${filterCarClass}`);
        lines.push('', `TOTAL INTERESTED DRIVERS: ${activeRegs.length}`);

        if (activeRegs.length === 0) {
            lines.push('', '━━━━━━━━━━━━━━━━━━', '', 'No active interest registrations match the current selection.');
            return lines.join('\n');
        }

        const slotMap = new Map();
        const flexibleDrivers = [];
        const altPrefs = [];
        let awaitingReviewCount = 0;

        activeRegs.forEach(reg => {
            const slot = String(reg.preferred_time_slot || 'Unspecified').trim();
            const carGroup = String(reg.preferred_class || reg.preferred_car || 'Unspecified').trim();
            const carLabel = String(reg.preferred_car || '').trim();
            const driverName = String(reg.driver_name || 'Unknown Driver').trim();
            const status = String(reg.status || 'Interested').trim();
            const altSlot = String(reg.alternative_time_slot || '').trim();

            if (/flexible|any time/i.test(slot)) {
                flexibleDrivers.push(driverName);
            }
            if (altSlot && altSlot !== slot) {
                altPrefs.push(`${driverName} (${altSlot})`);
            }
            if (status === 'Interested' || status === 'Under Review') {
                awaitingReviewCount += 1;
            }

            if (!slotMap.has(slot)) slotMap.set(slot, new Map());
            const carMap = slotMap.get(slot);
            if (!carMap.has(carGroup)) carMap.set(carGroup, []);
            const displayEntry = (carLabel && carLabel !== carGroup) ? `${driverName} (${carLabel})` : driverName;
            carMap.get(carGroup).push(displayEntry);
        });

        slotMap.forEach((carMap, slotName) => {
            lines.push('', '━━━━━━━━━━━━━━━━━━', '', `TIME SLOT: ${slotName}`);
            carMap.forEach((drivers, carName) => {
                lines.push('', carName);
                drivers.slice().sort((a, b) => a.localeCompare(b)).forEach(d => {
                    lines.push(`• ${d}`);
                });
            });
        });

        lines.push('', '━━━━━━━━━━━━━━━━━━', '', 'ADDITIONAL INFORMATION', '');
        lines.push(`• Flexible availability: ${flexibleDrivers.length ? flexibleDrivers.join(', ') : 'None'}`);
        if (altPrefs.length > 0) {
            lines.push(`• Alternative time-slot preferences: ${altPrefs.join(', ')}`);
        }
        lines.push(`• Awaiting review: ${awaitingReviewCount}`);

        return lines.join('\n');
    }

    async function copyTextWithFallback(text) {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {
                // Fall through to execCommand fallback
            }
        }
        if (typeof document !== 'undefined') {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            let ok = false;
            try {
                ok = document.execCommand('copy');
            } catch (_) {
                ok = false;
            }
            document.body.removeChild(ta);
            return ok;
        }
        return false;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Browser UI & Supabase Integration
    // ──────────────────────────────────────────────────────────────────────────
    function getSupabaseClient() {
        return (typeof window !== 'undefined' && window.gridupSupabase) ? window.gridupSupabase : null;
    }

    async function resolveVerifiedDriverForCurrentUser() {
        const sb = getSupabaseClient();
        if (!sb) return { authenticated: false, claimed: false, user: null, driver: null };

        let user = null;
        try {
            const { data: sessData } = await sb.auth.getSession();
            if (sessData && sessData.session && sessData.session.user) {
                user = sessData.session.user;
            } else {
                const { data } = await sb.auth.getUser();
                user = data && data.user ? data.user : null;
            }
        } catch (_) {
            user = null;
        }

        if (!user && typeof window !== 'undefined' && window.auth && window.auth.currentUser) {
            user = { id: window.auth.currentUser.uid, email: window.auth.currentUser.email };
        }
        if (!user || !user.id) {
            return { authenticated: false, claimed: false, user: null, driver: null };
        }

        const uid = String(user.id);

        // Trusted backend verification against public.drivers & public.claims
        const [driversRes, claimsRes] = await Promise.all([
            sb.from('drivers').select('id, data').eq('data->>linkedUid', uid).limit(5),
            sb.from('claims').select('id, owner_uid, data').or(`owner_uid.eq.${uid},data->>discordId.eq.${uid}`).limit(5)
        ]);

        const verifiedDriverRow = (driversRes.data || []).find(r => r && r.data && r.data.verified === true);
        const verifiedClaimRow = (claimsRes.data || []).find(r => r && r.data && r.data.status === 'verified');

        if (verifiedDriverRow) {
            return {
                authenticated: true,
                claimed: true,
                user,
                driver: {
                    driverId: verifiedDriverRow.id,
                    driverName: verifiedDriverRow.data.name || (verifiedClaimRow ? verifiedClaimRow.id : 'Driver'),
                    userId: uid
                }
            };
        }

        if (verifiedClaimRow) {
            const driverName = verifiedClaimRow.data.driverName || verifiedClaimRow.id;
            const driverId = verifiedClaimRow.data.driverDocId || driverName;
            return {
                authenticated: true,
                claimed: true,
                user,
                driver: {
                    driverId,
                    driverName,
                    userId: uid
                }
            };
        }

        return { authenticated: true, claimed: false, user, driver: null };
    }

    function ensureModalStyles() {
        if (typeof document === 'undefined' || document.getElementById('gu-interest-modal-styles')) return;
        const style = document.createElement('style');
        style.id = 'gu-interest-modal-styles';
        style.textContent = `
            .gu-interest-backdrop {
                position: fixed;
                inset: 0;
                z-index: 10050;
                background: rgba(6, 7, 11, 0.82);
                backdrop-filter: blur(4px);
                display: none;
                align-items: center;
                justify-content: center;
                padding: 16px;
            }
            .gu-interest-backdrop.open { display: flex; }
            .gu-interest-modal {
                width: 100%;
                max-width: 580px;
                max-height: 90vh;
                overflow-y: auto;
                background: #101118;
                border: 1px solid rgba(168, 85, 247, 0.35);
                border-radius: 12px;
                padding: 1.5rem;
                color: #f8fafc;
                font-family: var(--font-body, 'Inter', sans-serif);
                box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
            }
            .gu-interest-header {
                display: flex;
                justify-content: space-between;
                align-items: flex-start;
                gap: 1rem;
                padding-bottom: 1rem;
                border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                margin-bottom: 1rem;
            }
            .gu-interest-kicker {
                font-family: var(--font-mono, 'JetBrains Mono', monospace);
                font-size: 0.68rem;
                font-weight: 700;
                letter-spacing: 0.08em;
                text-transform: uppercase;
                color: #c084fc;
                margin-bottom: 0.25rem;
            }
            .gu-interest-title {
                margin: 0;
                font-family: var(--font-display, 'Barlow Condensed', sans-serif);
                font-size: 1.55rem;
                font-weight: 800;
                letter-spacing: 0.02em;
                text-transform: uppercase;
                color: #ffffff;
            }
            .gu-interest-close {
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.14);
                color: #cbd5e1;
                width: 34px;
                height: 34px;
                border-radius: 8px;
                cursor: pointer;
                font-size: 1.15rem;
                line-height: 1;
                flex-shrink: 0;
            }
            .gu-interest-close:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
            .gu-interest-meta {
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 0.65rem;
                background: rgba(255, 255, 255, 0.03);
                border: 1px solid rgba(255, 255, 255, 0.07);
                border-radius: 8px;
                padding: 0.75rem 0.9rem;
                margin-bottom: 1rem;
                font-size: 0.8rem;
            }
            .gu-interest-meta span {
                display: block;
                font-size: 0.66rem;
                text-transform: uppercase;
                letter-spacing: 0.06em;
                color: #94a3b8;
                font-weight: 700;
            }
            .gu-interest-meta strong { color: #f8fafc; font-weight: 700; }
            .gu-interest-field { margin-bottom: 0.95rem; }
            .gu-interest-label {
                display: block;
                font-size: 0.74rem;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.05em;
                color: #cbd5e1;
                margin-bottom: 0.35rem;
            }
            .gu-interest-input, .gu-interest-select, .gu-interest-textarea {
                width: 100%;
                box-sizing: border-box;
                background: #090a0f;
                border: 1px solid rgba(255, 255, 255, 0.16);
                border-radius: 8px;
                padding: 0.6rem 0.75rem;
                color: #ffffff;
                font-size: 0.88rem;
                font-family: inherit;
            }
            .gu-interest-input:focus, .gu-interest-select:focus, .gu-interest-textarea:focus {
                outline: none;
                border-color: #a855f7;
            }
            .gu-interest-help {
                font-size: 0.74rem;
                color: #94a3b8;
                margin-top: 0.3rem;
                line-height: 1.4;
            }
            .gu-interest-banner {
                padding: 0.75rem 0.9rem;
                border-radius: 8px;
                font-size: 0.82rem;
                line-height: 1.45;
                margin-bottom: 1rem;
            }
            .gu-interest-banner--warn {
                background: rgba(245, 158, 11, 0.12);
                border: 1px solid rgba(245, 158, 11, 0.35);
                color: #fcd34d;
            }
            .gu-interest-banner--info {
                background: rgba(168, 85, 247, 0.12);
                border: 1px solid rgba(168, 85, 247, 0.35);
                color: #e9d5ff;
            }
            .gu-interest-banner--ok {
                background: rgba(16, 185, 129, 0.12);
                border: 1px solid rgba(16, 185, 129, 0.35);
                color: #6ee7b7;
            }
            .gu-interest-banner--err {
                background: rgba(239, 68, 68, 0.12);
                border: 1px solid rgba(239, 68, 68, 0.35);
                color: #fca5a5;
            }
            .gu-interest-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 0.65rem;
                justify-content: flex-end;
                margin-top: 1.15rem;
            }
            .gu-interest-btn {
                padding: 0.6rem 1.05rem;
                border-radius: 8px;
                font-size: 0.8rem;
                font-weight: 700;
                letter-spacing: 0.04em;
                text-transform: uppercase;
                cursor: pointer;
                border: 1px solid transparent;
                text-decoration: none;
                display: inline-flex;
                align-items: center;
                gap: 0.4rem;
            }
            .gu-interest-btn--primary { background: #9333ea; color: #fff; border-color: #a855f7; }
            .gu-interest-btn--primary:hover { background: #7e22ce; }
            .gu-interest-btn--outline { background: transparent; color: #e2e8f0; border-color: rgba(255, 255, 255, 0.2); }
            .gu-interest-btn--outline:hover { background: rgba(255, 255, 255, 0.07); }
            .gu-interest-btn--danger { background: rgba(239, 68, 68, 0.14); color: #fca5a5; border-color: rgba(239, 68, 68, 0.4); }
            .gu-interest-btn--danger:hover { background: rgba(239, 68, 68, 0.24); }
            .gu-interest-confirm-box {
                background: rgba(168, 85, 247, 0.1);
                border: 1px solid rgba(168, 85, 247, 0.4);
                border-radius: 8px;
                padding: 0.85rem 1rem;
                margin-top: 0.9rem;
                font-size: 0.82rem;
            }
            @media (max-width: 520px) {
                .gu-interest-meta { grid-template-columns: 1fr; }
                .gu-interest-modal { padding: 1.1rem; }
            }
        `;
        document.head.appendChild(style);
    }

    function ensureModalDom() {
        ensureModalStyles();
        let backdrop = document.getElementById('gu-interest-backdrop');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.id = 'gu-interest-backdrop';
            backdrop.className = 'gu-interest-backdrop';
            backdrop.setAttribute('role', 'dialog');
            backdrop.setAttribute('aria-modal', 'true');
            backdrop.innerHTML = `<div class="gu-interest-modal" id="gu-interest-modal-body"></div>`;
            backdrop.addEventListener('click', e => {
                if (e.target === backdrop) closeModal();
            });
            document.body.appendChild(backdrop);
        }
        return backdrop;
    }

    function closeModal() {
        const backdrop = document.getElementById('gu-interest-backdrop');
        if (backdrop) backdrop.classList.remove('open');
    }

    function findEventById(eventId) {
        if (typeof window === 'undefined') return null;
        if (Array.isArray(window.__SPECIAL_EVENTS_DATA__)) {
            const match = window.__SPECIAL_EVENTS_DATA__.find(e => e && e.id === eventId);
            if (match) return match;
        }
        return null;
    }

    async function loadEventAndConfig(eventId) {
        const sb = getSupabaseClient();
        let eventData = findEventById(eventId);
        let configData = null;
        if (sb) {
            const [evRes, cfgRes] = await Promise.all([
                sb.from('events').select('id, data').eq('id', eventId).maybeSingle(),
                sb.from('event_interest_configs').select('*').eq('event_id', eventId).maybeSingle()
            ]);
            if (evRes && evRes.data && evRes.data.data) {
                eventData = Object.assign({ id: eventId }, evRes.data.data, eventData || {});
                // Prefer DB fields if populated
                Object.assign(eventData, evRes.data.data);
            }
            if (cfgRes && cfgRes.data) {
                configData = cfgRes.data;
            }
        }
        if (!eventData) eventData = { id: eventId, name: eventId };
        return { eventData, configData };
    }

    async function openModal(eventId, passedEventObj) {
        if (typeof document === 'undefined') return;
        const backdrop = ensureModalDom();
        const modalBody = document.getElementById('gu-interest-modal-body');
        backdrop.classList.add('open');

        modalBody.innerHTML = `
            <div class="gu-interest-header">
                <div>
                    <div class="gu-interest-kicker">Special Event Interest</div>
                    <h2 class="gu-interest-title">Loading Event...</h2>
                </div>
                <button type="button" class="gu-interest-close" aria-label="Close" onclick="window.GridUpEventInterest.closeModal()">&times;</button>
            </div>
            <p style="color:#94a3b8; font-size:0.85rem;">Verifying your driver profile and loading event configuration...</p>
        `;

        try {
            const [{ eventData, configData }, authInfo] = await Promise.all([
                loadEventAndConfig(eventId),
                resolveVerifiedDriverForCurrentUser()
            ]);

            const ev = Object.assign({}, eventData || {}, passedEventObj || {});
            const eventName = ev.name || eventId;
            const circuit = ev.track || ev.circuit || 'TBA';
            const dateStr = ev.date || 'TBA';
            const durationStr = ev.distance || ev.duration || ev.length || 'Special Event';

            const headerHtml = `
                <div class="gu-interest-header">
                    <div>
                        <div class="gu-interest-kicker">Special Event Interest Registration</div>
                        <h2 class="gu-interest-title">${escHtml(eventName)}</h2>
                    </div>
                    <button type="button" class="gu-interest-close" aria-label="Close" onclick="window.GridUpEventInterest.closeModal()">&times;</button>
                </div>
                <div class="gu-interest-meta">
                    <div><span>Circuit</span><strong>${escHtml(circuit)}</strong></div>
                    <div><span>Event Date</span><strong>${escHtml(dateStr)}</strong></div>
                    <div><span>Duration / Format</span><strong>${escHtml(durationStr)}</strong></div>
                    <div><span>Driver Profile</span><strong>${authInfo.claimed ? escHtml(authInfo.driver.driverName) : (authInfo.authenticated ? 'Unclaimed' : 'Not Signed In')}</strong></div>
                </div>
            `;

            if (!authInfo.authenticated) {
                const prefix = window.location.pathname.includes('/events/') ? '../' : '';
                modalBody.innerHTML = `
                    ${headerHtml}
                    <div class="gu-interest-banner gu-interest-banner--info">
                        Sign in with your GRiD UP Discord account to register interest for <strong>${escHtml(eventName)}</strong>.
                    </div>
                    <div class="gu-interest-actions">
                        <button type="button" class="gu-interest-btn gu-interest-btn--outline" onclick="window.GridUpEventInterest.closeModal()">Cancel</button>
                        <a href="${prefix}login.html" class="gu-interest-btn gu-interest-btn--primary">Sign In to Continue</a>
                    </div>
                `;
                return;
            }

            if (!authInfo.claimed || !authInfo.driver) {
                const prefix = window.location.pathname.includes('/events/') ? '../' : '';
                modalBody.innerHTML = `
                    ${headerHtml}
                    <div class="gu-interest-banner gu-interest-banner--warn">
                        <strong>Claimed Driver Profile Required:</strong> Only drivers with a verified claimed GRiD UP profile can register interest for Special Events. Please claim your driver profile first.
                    </div>
                    <div class="gu-interest-actions">
                        <button type="button" class="gu-interest-btn gu-interest-btn--outline" onclick="window.GridUpEventInterest.closeModal()">Close</button>
                        <a href="${prefix}drivers.html" class="gu-interest-btn gu-interest-btn--primary">Claim Driver Profile</a>
                    </div>
                `;
                return;
            }

            const sb = getSupabaseClient();
            const { data: existingRow } = await sb
                .from('event_interest_registrations')
                .select('*')
                .eq('event_id', eventId)
                .eq('user_id', authInfo.driver.userId)
                .maybeSingle();

            const slotInfo = resolveEventTimeSlots(ev, configData);
            const classGroups = resolveEventClassOptions(ev, configData);
            const openCheck = isConfigOpen(configData);

            const statusLabel = existingRow ? existingRow.status : null;
            const statusBanner = existingRow
                ? `<div class="gu-interest-banner ${existingRow.status === 'Withdrawn' ? 'gu-interest-banner--warn' : 'gu-interest-banner--ok'}">
                    Current Registration Status: <strong>${escHtml(existingRow.status)}</strong>
                    ${existingRow.updated_at ? ` &bull; Updated ${escHtml(new Date(existingRow.updated_at).toLocaleString())}` : ''}
                   </div>`
                : '';

            const lockBanner = !openCheck.open
                ? `<div class="gu-interest-banner gu-interest-banner--warn"><strong>Editing Unavailable:</strong> ${escHtml(openCheck.reason)}</div>`
                : '';

            const selectedSlot = existingRow ? existingRow.preferred_time_slot : '';
            const selectedAltSlot = existingRow ? (existingRow.alternative_time_slot || '') : '';
            const isCustomSlot = Boolean(selectedSlot && !slotInfo.slots.includes(selectedSlot));
            const isCustomAltSlot = Boolean(selectedAltSlot && !slotInfo.slots.includes(selectedAltSlot));
            const selectedCar = existingRow ? (existingRow.preferred_car || '') : '';
            let selectedClass = existingRow ? normalizeClassKey(existingRow.preferred_class || '') : '';
            if (selectedClass && !classGroups.some(g => g.carClass === selectedClass)) {
                selectedClass = '';
            }
            if (!selectedClass && selectedCar) {
                const matchedGroup = classGroups.find(g =>
                    g.carClass.toLowerCase() === selectedCar.toLowerCase() ||
                    g.cars.some(c => c.toLowerCase() === selectedCar.toLowerCase())
                );
                if (matchedGroup) selectedClass = matchedGroup.carClass;
            }
            if (!selectedClass && classGroups.length === 1) {
                selectedClass = classGroups[0].carClass;
            }
            const existingNotes = existingRow ? (existingRow.additional_notes || '') : '';

            const slotOptsHtml = ['<option value="">Select preferred time slot...</option>']
                .concat(slotInfo.slots.map(s => `<option value="${escHtml(s)}" ${selectedSlot === s ? 'selected' : ''}>${escHtml(formatSlotWithLocalTime(s, ev))}</option>`))
                .concat([`<option value="__OTHER__" ${isCustomSlot ? 'selected' : ''}>Other (specify time slot)...</option>`])
                .join('');

            const altSlotOptsHtml = ['<option value="">None / No alternative needed</option>']
                .concat(slotInfo.slots.map(s => `<option value="${escHtml(s)}" ${selectedAltSlot === s ? 'selected' : ''}>${escHtml(formatSlotWithLocalTime(s, ev))}</option>`))
                .concat([`<option value="__OTHER__" ${isCustomAltSlot ? 'selected' : ''}>Other (specify time slot)...</option>`])
                .join('');

            const classOptsHtml = ['<option value="">Select preferred class...</option>']
                .concat(classGroups.map(g => `<option value="${escHtml(g.carClass)}" ${selectedClass === g.carClass ? 'selected' : ''}>${escHtml(g.carClass)}${g.cars.length === 1 ? ` (${escHtml(g.cars[0])})` : ''}</option>`))
                .join('');

            const disabledAttr = !openCheck.open ? 'disabled' : '';

            modalBody.innerHTML = `
                ${headerHtml}
                ${statusBanner}
                ${lockBanner}
                <div id="gu-interest-feedback"></div>
                <form id="gu-interest-form">
                    <div class="gu-interest-field">
                        <label class="gu-interest-label" for="gu-int-slot">Preferred Time Slot (${escHtml(slotInfo.timezone)})</label>
                        <select id="gu-int-slot" class="gu-interest-select" required ${disabledAttr}>${slotOptsHtml}</select>
                        <input type="text" id="gu-int-slot-other" class="gu-interest-input" maxlength="80" placeholder="Enter your preferred time slot (e.g. Sunday 9:00 AM GMT)" value="${escHtml(isCustomSlot ? selectedSlot : '')}" style="display: ${isCustomSlot ? 'block' : 'none'}; margin-top: 0.5rem;" ${disabledAttr}>
                        <div class="gu-interest-help">Approximate availability preference only — not a confirmed race start time. Event schedule timezone: <strong>${escHtml(slotInfo.timezone)}</strong>.</div>
                    </div>
                    ${slotInfo.allowAlternative ? `
                    <div class="gu-interest-field">
                        <label class="gu-interest-label" for="gu-int-alt-slot">Alternative Time Slot (Optional)</label>
                        <select id="gu-int-alt-slot" class="gu-interest-select" ${disabledAttr}>${altSlotOptsHtml}</select>
                        <input type="text" id="gu-int-alt-slot-other" class="gu-interest-input" maxlength="80" placeholder="Enter alternative time slot..." value="${escHtml(isCustomAltSlot ? selectedAltSlot : '')}" style="display: ${isCustomAltSlot ? 'block' : 'none'}; margin-top: 0.5rem;" ${disabledAttr}>
                    </div>` : ''}
                    <div class="gu-interest-field">
                        <label class="gu-interest-label" for="gu-int-class">Preferred Class</label>
                        <select id="gu-int-class" class="gu-interest-select" required ${disabledAttr}>${classOptsHtml}</select>
                        <div class="gu-interest-help">Only classes eligible for ${escHtml(eventName)} are listed.</div>
                    </div>
                    <div class="gu-interest-field" id="gu-int-car-wrap" style="display: none;">
                        <label class="gu-interest-label" for="gu-int-car">Preferred Car</label>
                        <select id="gu-int-car" class="gu-interest-select" ${disabledAttr}></select>
                        <div class="gu-interest-help">Select the specific car you would like to drive in this class.</div>
                    </div>
                    <div class="gu-interest-field">
                        <label class="gu-interest-label" for="gu-int-notes">Anything else we should know? (Optional)</label>
                        <textarea id="gu-int-notes" class="gu-interest-textarea" rows="3" maxlength="600" placeholder="Availability details, teammate pairing requests, stint preferences..." ${disabledAttr}>${escHtml(existingNotes)}</textarea>
                        <div class="gu-interest-help">Max 600 characters. Optional — visible to GRiD UP Team Admins for team planning (private from other drivers).</div>
                    </div>
                    <div id="gu-interest-confirm-area"></div>
                    <div class="gu-interest-actions">
                        <button type="button" class="gu-interest-btn gu-interest-btn--outline" onclick="window.GridUpEventInterest.closeModal()">Close</button>
                        ${(existingRow && existingRow.status !== 'Withdrawn' && openCheck.open) ? `<button type="button" id="gu-int-withdraw-btn" class="gu-interest-btn gu-interest-btn--danger">Withdraw Interest</button>` : ''}
                        ${openCheck.open ? `<button type="submit" id="gu-int-submit-btn" class="gu-interest-btn gu-interest-btn--primary">${existingRow ? 'Review & Update' : 'Review & Submit'}</button>` : ''}
                    </div>
                </form>
            `;

            const form = document.getElementById('gu-interest-form');
            const feedbackEl = document.getElementById('gu-interest-feedback');
            const confirmArea = document.getElementById('gu-interest-confirm-area');

            if (form && openCheck.open) {
                const slotSelectEl = document.getElementById('gu-int-slot');
                const slotOtherEl = document.getElementById('gu-int-slot-other');
                if (slotSelectEl && slotOtherEl) {
                    slotSelectEl.addEventListener('change', () => {
                        const show = slotSelectEl.value === '__OTHER__';
                        slotOtherEl.style.display = show ? 'block' : 'none';
                        if (show) slotOtherEl.focus();
                    });
                }
                const altSelectEl = document.getElementById('gu-int-alt-slot');
                const altOtherEl = document.getElementById('gu-int-alt-slot-other');
                if (altSelectEl && altOtherEl) {
                    altSelectEl.addEventListener('change', () => {
                        const show = altSelectEl.value === '__OTHER__';
                        altOtherEl.style.display = show ? 'block' : 'none';
                        if (show) altOtherEl.focus();
                    });
                }

                const classSelectEl = document.getElementById('gu-int-class');
                const carWrapEl = document.getElementById('gu-int-car-wrap');
                const carSelectEl = document.getElementById('gu-int-car');

                function syncCarDropdown(clsVal, preselectCar) {
                    if (!carWrapEl || !carSelectEl) return;
                    const group = classGroups.find(g => g.carClass === clsVal);
                    if (group && group.cars.length > 1) {
                        const anyLabel = `Any ${group.carClass}`;
                        const opts = ['<option value="">Select preferred car...</option>']
                            .concat(group.cars.map(c => `<option value="${escHtml(c)}" ${preselectCar === c ? 'selected' : ''}>${escHtml(c)}</option>`))
                            .concat([`<option value="${escHtml(anyLabel)}" ${preselectCar === anyLabel ? 'selected' : ''}>${escHtml(anyLabel)} (No Car Preference)</option>`]);
                        carSelectEl.innerHTML = opts.join('');
                        carSelectEl.required = true;
                        carWrapEl.style.display = 'block';
                    } else {
                        carSelectEl.innerHTML = '';
                        carSelectEl.required = false;
                        carWrapEl.style.display = 'none';
                    }
                }

                if (classSelectEl) {
                    syncCarDropdown(classSelectEl.value, selectedCar);
                    classSelectEl.addEventListener('change', () => {
                        syncCarDropdown(classSelectEl.value, '');
                    });
                }

                form.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const rawSlotVal = slotSelectEl ? slotSelectEl.value.trim() : '';
                    const slotVal = rawSlotVal === '__OTHER__'
                        ? (slotOtherEl ? slotOtherEl.value.trim().slice(0, 80) : '')
                        : rawSlotVal;
                    const rawAltVal = altSelectEl ? altSelectEl.value.trim() : '';
                    const altVal = rawAltVal === '__OTHER__'
                        ? (altOtherEl ? altOtherEl.value.trim().slice(0, 80) : '')
                        : rawAltVal;
                    const carClassVal = classSelectEl ? classSelectEl.value.trim() : '';
                    const selectedGroup = classGroups.find(g => g.carClass === carClassVal);
                    let carVal = '';
                    if (selectedGroup && selectedGroup.cars.length > 1) {
                        carVal = carSelectEl ? carSelectEl.value.trim() : '';
                    } else if (selectedGroup && selectedGroup.cars.length === 1) {
                        carVal = selectedGroup.cars[0];
                    } else {
                        carVal = carClassVal;
                    }
                    const notesVal = document.getElementById('gu-int-notes').value.trim().slice(0, 600);

                    if (rawSlotVal === '__OTHER__' && !slotVal) {
                        feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--err">Please enter your custom preferred time slot.</div>`;
                        if (slotOtherEl) slotOtherEl.focus();
                        return;
                    }
                    if (rawAltVal === '__OTHER__' && !altVal) {
                        feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--err">Please enter your custom alternative time slot, or select None.</div>`;
                        if (altOtherEl) altOtherEl.focus();
                        return;
                    }
                    if (!slotVal || !carClassVal || !carVal) {
                        feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--err">Please select a preferred time slot, class, and car.</div>`;
                        return;
                    }

                    feedbackEl.innerHTML = '';
                    confirmArea.innerHTML = `
                        <div class="gu-interest-confirm-box">
                            <div style="font-weight:700; color:#e9d5ff; margin-bottom:0.4rem;">Confirm Your Interest Registration</div>
                            <div style="color:#cbd5e1; line-height:1.5;">
                                <strong>Event:</strong> ${escHtml(eventName)}<br>
                                <strong>Time Slot:</strong> ${escHtml(formatSlotWithLocalTime(slotVal, ev))}${altVal ? ` (Alt: ${escHtml(formatSlotWithLocalTime(altVal, ev))})` : ''}<br>
                                <strong>Car / Class:</strong> ${escHtml(carVal)} (${escHtml(carClassVal)})
                            </div>
                            <div class="gu-interest-actions" style="margin-top:0.75rem;">
                                <button type="button" class="gu-interest-btn gu-interest-btn--outline" id="gu-int-cancel-confirm">Edit</button>
                                <button type="button" class="gu-interest-btn gu-interest-btn--primary" id="gu-int-final-save">Confirm &amp; Save</button>
                            </div>
                        </div>
                    `;

                    document.getElementById('gu-int-cancel-confirm').onclick = () => {
                        confirmArea.innerHTML = '';
                    };
                    document.getElementById('gu-int-final-save').onclick = async () => {
                        const btn = document.getElementById('gu-int-final-save');
                        btn.disabled = true;
                        btn.textContent = 'Saving...';
                        try {
                            const payload = {
                                event_id: eventId,
                                driver_id: authInfo.driver.driverId,
                                driver_name: authInfo.driver.driverName,
                                user_id: authInfo.driver.userId,
                                preferred_time_slot: slotVal,
                                alternative_time_slot: altVal || null,
                                preferred_car: carVal,
                                preferred_class: carClassVal,
                                additional_notes: notesVal || null,
                                status: 'Interested',
                                updated_at: new Date().toISOString()
                            };
                            const { error } = await sb
                                .from('event_interest_registrations')
                                .upsert(payload, { onConflict: 'event_id,user_id' });
                            if (error) throw error;

                            confirmArea.innerHTML = '';
                            feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--ok">Interest saved for <strong>${escHtml(eventName)}</strong>! You can update or withdraw your registration anytime while registration is open.</div>`;
                            refreshDetailsSidebarStatus(eventId);
                            renderEventPageInterestSection(eventId, ev);
                        } catch (err) {
                            feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--err">Could not save registration: ${escHtml(err.message || 'Permission or validation error')}</div>`;
                            btn.disabled = false;
                            btn.textContent = 'Confirm & Save';
                        }
                    };
                });
            }

            const withdrawBtn = document.getElementById('gu-int-withdraw-btn');
            if (withdrawBtn) {
                withdrawBtn.addEventListener('click', () => {
                    confirmArea.innerHTML = `
                        <div class="gu-interest-confirm-box" style="border-color: rgba(239, 68, 68, 0.45); background: rgba(239, 68, 68, 0.1);">
                            <div style="font-weight:700; color:#fca5a5; margin-bottom:0.35rem;">Withdraw Interest?</div>
                            <div style="color:#e2e8f0;">Are you sure you want to withdraw your interest from <strong>${escHtml(eventName)}</strong>? You can re-register later while registration remains open.</div>
                            <div class="gu-interest-actions" style="margin-top:0.75rem;">
                                <button type="button" class="gu-interest-btn gu-interest-btn--outline" id="gu-int-cancel-wd">Keep Registration</button>
                                <button type="button" class="gu-interest-btn gu-interest-btn--danger" id="gu-int-confirm-wd">Confirm Withdraw</button>
                            </div>
                        </div>
                    `;
                    document.getElementById('gu-int-cancel-wd').onclick = () => { confirmArea.innerHTML = ''; };
                    document.getElementById('gu-int-confirm-wd').onclick = async () => {
                        const btn = document.getElementById('gu-int-confirm-wd');
                        btn.disabled = true;
                        btn.textContent = 'Withdrawing...';
                        try {
                            const { error } = await sb
                                .from('event_interest_registrations')
                                .update({ status: 'Withdrawn', updated_at: new Date().toISOString() })
                                .eq('event_id', eventId)
                                .eq('user_id', authInfo.driver.userId);
                            if (error) throw error;
                            confirmArea.innerHTML = '';
                            feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--warn">Your interest in <strong>${escHtml(eventName)}</strong> has been withdrawn.</div>`;
                            refreshDetailsSidebarStatus(eventId);
                            renderEventPageInterestSection(eventId, ev);
                        } catch (err) {
                            feedbackEl.innerHTML = `<div class="gu-interest-banner gu-interest-banner--err">Could not withdraw: ${escHtml(err.message)}</div>`;
                            btn.disabled = false;
                            btn.textContent = 'Confirm Withdraw';
                        }
                    };
                });
            }
        } catch (err) {
            modalBody.innerHTML = `
                <div class="gu-interest-header">
                    <div><div class="gu-interest-kicker">Error</div><h2 class="gu-interest-title">Unable to Load Registration</h2></div>
                    <button type="button" class="gu-interest-close" aria-label="Close" onclick="window.GridUpEventInterest.closeModal()">&times;</button>
                </div>
                <div class="gu-interest-banner gu-interest-banner--err">${escHtml(err.message || 'Unexpected error')}</div>
            `;
        }
    }

    async function refreshDetailsSidebarStatus(eventId) {
        if (typeof document === 'undefined') return;
        const statusEl = document.getElementById('event-details-reg-status');
        const regBtn = document.getElementById('event-details-register-btn');
        if (!statusEl && !regBtn) return;
        try {
            const authInfo = await resolveVerifiedDriverForCurrentUser();
            if (!authInfo.authenticated || !authInfo.claimed || !authInfo.driver) {
                if (statusEl) statusEl.style.display = 'none';
                if (regBtn) regBtn.textContent = 'REGISTER INTEREST';
                return;
            }
            const sb = getSupabaseClient();
            const { data } = await sb
                .from('event_interest_registrations')
                .select('status, preferred_time_slot, preferred_car')
                .eq('event_id', eventId)
                .eq('user_id', authInfo.driver.userId)
                .maybeSingle();
            if (data && data.status !== 'Withdrawn') {
                if (statusEl) {
                    statusEl.style.display = 'block';
                    statusEl.innerHTML = `<strong>Interest Registered (${escHtml(data.status)})</strong><br><span style="color:#94a3b8; font-size:0.78rem;">${escHtml(data.preferred_time_slot)} &bull; ${escHtml(data.preferred_car)}</span>`;
                }
                if (regBtn) regBtn.textContent = 'MANAGE MY INTEREST';
            } else {
                if (statusEl) statusEl.style.display = 'none';
                if (regBtn) regBtn.textContent = 'REGISTER INTEREST';
            }
        } catch (_) {
            if (statusEl) statusEl.style.display = 'none';
            if (regBtn) regBtn.textContent = 'REGISTER INTEREST';
        }
    }

    function detectStaticEventIdFromPath() {
        if (typeof window === 'undefined' || !window.location) return null;
        const path = String(window.location.pathname || '');
        const m = path.match(/\/events\/([a-z0-9-]+?)(?:\.html)?$/i);
        if (!m || !m[1] || m[1].toLowerCase() === 'details') return null;
        return m[1];
    }

    async function renderEventPageInterestSection(eventId, passedEventObj) {
        if (typeof document === 'undefined' || !eventId) return;
        ensureModalStyles();

        const mainEl = document.querySelector('.event-main');
        if (!mainEl) return;

        let section = document.getElementById('gu-event-interest-section');
        if (!section) {
            section = document.createElement('section');
            section.id = 'gu-event-interest-section';
            section.className = 'event-section';
            const resultsAnchor = document.getElementById('results-anchor');
            if (resultsAnchor && resultsAnchor.parentNode === mainEl) {
                mainEl.insertBefore(section, resultsAnchor);
            } else {
                mainEl.appendChild(section);
            }
        }

        section.innerHTML = `
            <h2>Register Interest</h2>
            <div class="glass sidebar-card" style="padding: 1.35rem 1.5rem; border: 1px solid rgba(168, 85, 247, 0.28);">
                <p style="margin: 0 0 0.75rem 0; color: #cbd5e1; font-size: 0.92rem; line-height: 1.5;">
                    Register your interest directly on this event page so GRiD UP captains can plan squads, preferred time slots, and car lineups.
                </p>
                <p style="margin: 0 0 1rem 0; color: #94a3b8; font-size: 0.8rem; line-height: 1.45;">
                    <strong>Note:</strong> Registering interest is for team-planning purposes only and does not guarantee an official team entry.
                </p>
                <div id="gu-page-interest-state" style="color: #94a3b8; font-size: 0.84rem;">Checking registration status...</div>
            </div>
        `;

        // Also update sidebar button if on a static event page
        const sidebarRegBtn = document.getElementById('event-details-register-btn');
        if (sidebarRegBtn) {
            sidebarRegBtn.onclick = () => openModal(eventId, passedEventObj);
        }

        const stateEl = document.getElementById('gu-page-interest-state');
        try {
            const [{ eventData, configData }, authInfo] = await Promise.all([
                loadEventAndConfig(eventId),
                resolveVerifiedDriverForCurrentUser()
            ]);
            const ev = Object.assign({}, eventData || {}, passedEventObj || {});
            const openCheck = isConfigOpen(configData);

            if (!authInfo.authenticated) {
                stateEl.innerHTML = `
                    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.85rem;">
                        <span style="color:#cbd5e1;">Sign in with Discord to register your interest for <strong>${escHtml(ev.name || eventId)}</strong>.</span>
                        <button type="button" id="gu-page-reg-btn" class="gu-btn gu-btn--primary">REGISTER INTEREST</button>
                    </div>
                `;
                document.getElementById('gu-page-reg-btn').onclick = () => openModal(eventId, ev);
                return;
            }

            if (!authInfo.claimed || !authInfo.driver) {
                stateEl.innerHTML = `
                    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.85rem;">
                        <span style="color:#fcd34d;">A verified claimed GRiD UP driver profile is required before registering interest.</span>
                        <button type="button" id="gu-page-reg-btn" class="gu-btn gu-btn--primary">REGISTER INTEREST</button>
                    </div>
                `;
                document.getElementById('gu-page-reg-btn').onclick = () => openModal(eventId, ev);
                return;
            }

            const sb = getSupabaseClient();
            const { data: existingRow } = await sb
                .from('event_interest_registrations')
                .select('*')
                .eq('event_id', eventId)
                .eq('user_id', authInfo.driver.userId)
                .maybeSingle();

            if (existingRow && existingRow.status !== 'Withdrawn') {
                const carDisp = (existingRow.preferred_class && existingRow.preferred_class !== existingRow.preferred_car)
                    ? `${existingRow.preferred_car} (${existingRow.preferred_class})`
                    : existingRow.preferred_car;
                stateEl.innerHTML = `
                    <div style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 8px; padding: 0.9rem 1rem; margin-bottom: 0.9rem;">
                        <div style="color: #6ee7b7; font-weight: 800; font-size: 0.88rem; margin-bottom: 0.4rem;">
                            &#10003; Interest successfully registered &bull; Status: ${escHtml(existingRow.status)}
                        </div>
                        <div style="color: #e2e8f0; font-size: 0.84rem; line-height: 1.55;">
                            <strong>Selected Time Slot:</strong> ${escHtml(formatSlotWithLocalTime(existingRow.preferred_time_slot, ev))}${existingRow.alternative_time_slot ? ` <span style="color:#94a3b8;">(Alt: ${escHtml(formatSlotWithLocalTime(existingRow.alternative_time_slot, ev))})</span>` : ''}<br>
                            <strong>Preferred Car / Class:</strong> ${escHtml(carDisp)}
                        </div>
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:0.6rem; align-items:center;">
                        <button type="button" id="gu-page-manage-btn" class="gu-btn gu-btn--primary">MANAGE MY INTEREST</button>
                        ${openCheck.open ? `<button type="button" id="gu-page-edit-btn" class="gu-btn gu-btn--outline">Edit Registration</button><button type="button" id="gu-page-withdraw-btn" class="gu-btn gu-btn--danger" style="padding:0.55rem 0.9rem;">Withdraw</button>` : `<span style="color:#fcd34d; font-size:0.78rem;">${escHtml(openCheck.reason)}</span>`}
                    </div>
                `;
                document.getElementById('gu-page-manage-btn').onclick = () => openModal(eventId, ev);
                const editBtn = document.getElementById('gu-page-edit-btn');
                if (editBtn) editBtn.onclick = () => openModal(eventId, ev);
                const wdBtn = document.getElementById('gu-page-withdraw-btn');
                if (wdBtn) {
                    wdBtn.onclick = async () => {
                        if (!confirm(`Withdraw your interest from ${ev.name || eventId}?`)) return;
                        wdBtn.disabled = true;
                        wdBtn.textContent = 'Withdrawing...';
                        try {
                            const { error } = await sb
                                .from('event_interest_registrations')
                                .update({ status: 'Withdrawn', updated_at: new Date().toISOString() })
                                .eq('event_id', eventId)
                                .eq('user_id', authInfo.driver.userId);
                            if (error) throw error;
                            await renderEventPageInterestSection(eventId, ev);
                            await refreshDetailsSidebarStatus(eventId);
                        } catch (err) {
                            alert('Could not withdraw registration: ' + (err.message || err));
                            wdBtn.disabled = false;
                            wdBtn.textContent = 'Withdraw';
                        }
                    };
                }
                if (sidebarRegBtn) sidebarRegBtn.textContent = 'MANAGE MY INTEREST';
            } else {
                const withdrawnNote = existingRow && existingRow.status === 'Withdrawn'
                    ? `<div style="color:#fcd34d; font-size:0.82rem; margin-bottom:0.75rem;">You previously withdrew your interest for this event. You can re-register below while registration is open.</div>`
                    : '';
                const closedNote = !openCheck.open
                    ? `<div style="color:#fcd34d; font-size:0.82rem; margin-bottom:0.75rem;"><strong>Registration Closed:</strong> ${escHtml(openCheck.reason)}</div>`
                    : '';
                stateEl.innerHTML = `
                    ${withdrawnNote}
                    ${closedNote}
                    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.85rem;">
                        <span style="color:#cbd5e1;">Signed in as <strong>${escHtml(authInfo.driver.driverName)}</strong></span>
                        ${openCheck.open ? `<button type="button" id="gu-page-reg-btn" class="gu-btn gu-btn--primary">REGISTER INTEREST</button>` : ''}
                    </div>
                `;
                const regBtn = document.getElementById('gu-page-reg-btn');
                if (regBtn) regBtn.onclick = () => openModal(eventId, ev);
                if (sidebarRegBtn) sidebarRegBtn.textContent = 'REGISTER INTEREST';
            }
        } catch (err) {
            stateEl.innerHTML = `
                <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.85rem;">
                    <span style="color:#cbd5e1;">Register your interest for <strong>${escHtml(eventId)}</strong> directly on this page.</span>
                    <button type="button" id="gu-page-reg-btn" class="gu-btn gu-btn--primary">REGISTER INTEREST</button>
                </div>
            `;
            document.getElementById('gu-page-reg-btn').onclick = () => openModal(eventId, passedEventObj);
        }
    }

    let _lastEventPageContext = null;
    let _authListenerAttached = false;

    function initEventPageInterest(eventId, passedEventObj) {
        const resolvedId = eventId || detectStaticEventIdFromPath();
        if (!resolvedId) return;
        _lastEventPageContext = { eventId: resolvedId, passedEventObj };
        renderEventPageInterestSection(resolvedId, passedEventObj);
        refreshDetailsSidebarStatus(resolvedId);

        if (!_authListenerAttached) {
            const sb = getSupabaseClient();
            if (sb && sb.auth && typeof sb.auth.onAuthStateChange === 'function') {
                _authListenerAttached = true;
                sb.auth.onAuthStateChange(() => {
                    if (_lastEventPageContext) {
                        renderEventPageInterestSection(_lastEventPageContext.eventId, _lastEventPageContext.passedEventObj);
                        refreshDetailsSidebarStatus(_lastEventPageContext.eventId);
                    }
                });
            }
        }
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', () => {
            const staticId = detectStaticEventIdFromPath();
            if (staticId) {
                initEventPageInterest(staticId);
            }
        });
    }

    const api = {
        DEFAULT_APPROX_SLOTS,
        CLASS_CAR_MODELS,
        REGISTRATION_STATUSES,
        resolveEventTimeSlots,
        formatSlotWithLocalTime,
        resolveEventCars,
        resolveEventClassOptions,
        isConfigOpen,
        isActiveRegistration,
        filterAndSortRegistrations,
        formatDiscordInterestMessage,
        copyTextWithFallback,
        resolveVerifiedDriverForCurrentUser,
        openModal,
        closeModal,
        refreshDetailsSidebarStatus,
        renderEventPageInterestSection,
        initEventPageInterest
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.GridUpEventInterest = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);

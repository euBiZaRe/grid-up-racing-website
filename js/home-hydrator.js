/**
 * GRiD UP Sim Racing — Homepage Live Data Hydrator
 * Synchronises Official Results, Season Metrics, Featured Drivers,
 * and Latest Race Reports cleanly from Firestore & driver_stats_2.json.
 */
(function () {
    'use strict';

    const esc = (str) => {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    };

    const ENDURANCE_DRIVERS_SET = new Set([
        'adam jones', 'alex cortez', 'alexander cortez', 'andrew fabian', 'andrew gould',
        'anthony savignano', 'aron lotthammer', 'aten-wa theba', 'bill mcclain', 'bret weyand',
        'chandler english', 'connor deasey', 'daniel tamminga', 'david shreve', 'eric gentry',
        'faraz ebrahim', 'gabe wilmoth', 'harrison holliday', 'hector hernandez', 'jacob reid',
        'jason hayden', 'jens van der wilt', 'johnathan shampine', 'keith todd', 'kevin miller',
        'landen hendershot', 'levi wolfe', 'logan manus', 'mark prince', 'marko skrnjug',
        'martyn cook', 'matthew graham', 'matty roberts', 'ric wishon', 'stephen smalley',
        'tanner hupp', 'terry cantwell', 'xavier williams'
    ]);

    const DRIVER_ALIASES = {
        'alexander cortez': 'Alex Cortez'
    };

    const EVENT_TITLE_MAP = {
        'suzuka-1000km': 'Suzuka 1000km',
        'road-america-6h': 'Road America 6 Hour',
        'watkins-glen-6h': 'Watkins Glen 6 Hour',
        'petit-le-mans': 'Petit Le Mans',
        'daytona-24': '24 Hours of Daytona',
        'nurburgring-24h': '24h Nürburgring',
        'spa-24hr': '24 Hours of Spa',
        'sebring-12hr': '12 Hours of Sebring',
        'bathurst-12': 'Bathurst 12 Hour',
        'bathurst-1000': 'Bathurst 1000',
        'indy-500': 'Indy 500',
        'indy-8h': '8 Hours of Indianapolis',
        'iracing-roar': 'iRacing Roar Before the 24',
        '992-endurance-cup': '992 Endurance Cup',
        'production-car-challenge': 'Production Car Challenge'
    };

    function formatEventTitle(rawName, evId) {
        const key = String(evId || '').toLowerCase().trim();
        if (EVENT_TITLE_MAP[key]) return EVENT_TITLE_MAP[key];
        const raw = String(rawName || '').trim();
        if (!raw) return key.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        const slugCheck = raw.toLowerCase().replace(/\s+/g, '-');
        if (EVENT_TITLE_MAP[slugCheck]) return EVENT_TITLE_MAP[slugCheck];
        if (raw === raw.toLowerCase()) {
            return raw.replace(/\b\w/g, c => c.toUpperCase()).replace(/\b(\d+)h\b/gi, '$1 Hour');
        }
        return raw;
    }
    const DRIVER_ROLES = {
        'adam jones': 'Team Owner',
        'andrew fabian': 'Endurance Co-Owner',
        'matty roberts': 'Endurance Captain',
        'martyn cook': 'Team Admin',
        'alex cortez': 'Endurance Driver',
        'jacob reid': 'Endurance Driver'
    };

    // Baseline official 2026 podiums (immediately rendered before Firestore returns, replaced on live sync)
    const FALLBACK_RESULTS = [
        { pos: 1, event: 'Petit Le Mans', date: 'Sep 2026', carClass: 'LMP2', car: 'Dallara P217', drivers: 'Chandler English, Andrew Gould, Bret Weyand', note: 'Pole P1', href: 'events/petit-le-mans.html' },
        { pos: 2, event: 'Petit Le Mans', date: 'Sep 2026', carClass: 'GTP', car: 'Porsche 963 GTP', drivers: 'Terry Cantwell, Faraz Ebrahim', note: 'Qualy P8', href: 'events/petit-le-mans.html' },
        { pos: 2, event: 'Suzuka 1000km', date: 'Sep 2026', carClass: 'GT3', car: 'Ferrari 296 GT3', drivers: 'Matty Roberts, Faraz Ebrahim, Terry Cantwell', note: 'Split 1', href: 'events/suzuka-1000km.html' },
        { pos: 1, event: 'Road America 6 Hour', date: 'Jul 2026', carClass: 'GTP', car: 'Porsche 963 GTP', drivers: 'Faraz Ebrahim, Anthony Savignano', note: 'Class Win', href: 'events/road-america-6h.html' },
        { pos: 3, event: 'Watkins Glen 6 Hour', date: 'Jun 2026', carClass: 'GT3', car: 'Porsche 911 GT3 R', drivers: 'Terry Cantwell, Gabe Wilmoth', note: 'Qualy P7', href: 'events/watkins-glen-6h.html' },
        { pos: 1, event: 'Indy 500', date: 'May 2026', carClass: 'Formula', car: 'Dallara IR18', drivers: 'Alex Cortez', note: 'Special Event', href: 'events/indy-500.html' },
        { pos: 2, event: '24h Nürburgring', date: 'May 2026', carClass: 'GT3', car: 'Aston Martin Vantage GT3 EVO', drivers: 'Alex Cortez, Connor Deasey, Jacob Reid, Logan Wilt', note: 'Qualy P6', href: 'events/nurburgring-24h.html' },
        { pos: 2, event: '24 Hours of Daytona', date: 'Jan 2026', carClass: 'LMP2', car: 'Dallara P217', drivers: 'A. Fabian, M. Cook, J. Reid, A. Cortez, H. Hernandez', note: 'Split 3 · 3,018 SOF', href: 'events/past/daytona-24.html' }
    ];

    let activeResults = FALLBACK_RESULTS.slice();
    let currentFilter = 'RECENT';

    function parsePos(val) {
        if (val === null || val === undefined) return null;
        const s = String(val).trim().toUpperCase();
        if (s === 'P1' || s === '1' || s === '1ST' || s === 'FIRST') return 1;
        if (s === 'P2' || s === '2' || s === '2ND' || s === 'SECOND') return 2;
        if (s === 'P3' || s === '3' || s === '3RD' || s === 'THIRD') return 3;
        return null;
    }

    function resolveTimestampMs(raw) {
        if (!raw) return 0;
        if (typeof raw === 'number' && !isNaN(raw)) return raw;
        if (typeof raw.toMillis === 'function') return raw.toMillis();
        if (typeof raw.toDate === 'function') return raw.toDate().getTime();
        if (typeof raw.seconds === 'number') return raw.seconds * 1000;
        if (raw.__type === 'timestamp' && raw.iso) {
            const ms = Date.parse(raw.iso);
            return isNaN(ms) ? 0 : ms;
        }
        const ms = Date.parse(String(raw));
        return isNaN(ms) ? 0 : ms;
    }

    function formatShortDate(raw) {
        if (!raw) return '';
        let d = null;
        if (typeof raw.toDate === 'function') d = raw.toDate();
        else if (typeof raw.seconds === 'number') d = new Date(raw.seconds * 1000);
        else if (raw.__type === 'timestamp' && raw.iso) d = new Date(raw.iso);
        else d = new Date(raw);
        if (!d || isNaN(d.getTime())) return String(raw);
        return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
    }

    function updateMetricsFromResults(rows) {
        const p1 = rows.filter(r => r.pos === 1).length;
        const p2 = rows.filter(r => r.pos === 2).length;
        const p3 = rows.filter(r => r.pos === 3).length;
        const total = rows.length;

        const elWins = document.getElementById('metric-wins');
        const elPodiums = document.getElementById('metric-podiums');
        const elBreakdown = document.getElementById('metric-podium-breakdown');
        const elSummary = document.getElementById('home-results-summary');

        if (elWins) elWins.textContent = String(p1).padStart(2, '0');
        if (elPodiums) elPodiums.textContent = String(total).padStart(2, '0');
        if (elBreakdown) elBreakdown.textContent = `${p1} P1 · ${p2} P2 · ${p3} P3`;
        if (elSummary) elSummary.textContent = `${total} Official Podiums (${p1} Wins, ${p2} P2, ${p3} P3)`;

        const counts = { RECENT: Math.min(5, total), P1: p1, P2: p2, P3: p3, ALL: total };
        document.querySelectorAll('.filter-tab-btn[data-results-filter]').forEach(btn => {
            const key = btn.getAttribute('data-results-filter');
            const labelMap = {
                RECENT: 'Recent',
                P1: `P1 Wins (${counts.P1})`,
                P2: `P2 (${counts.P2})`,
                P3: `P3 (${counts.P3})`,
                ALL: `All (${counts.ALL})`
            };
            if (labelMap[key]) btn.textContent = labelMap[key];
        });
    }

    function renderResultsRows() {
        const container = document.getElementById('home-results-rows');
        if (!container) return;

        let filtered = activeResults;
        if (currentFilter === 'RECENT') filtered = activeResults.slice(0, 5);
        else if (currentFilter === 'P1') filtered = activeResults.filter(r => r.pos === 1);
        else if (currentFilter === 'P2') filtered = activeResults.filter(r => r.pos === 2);
        else if (currentFilter === 'P3') filtered = activeResults.filter(r => r.pos === 3);

        if (filtered.length === 0) {
            container.innerHTML = `<div style="padding: 2rem; text-align: center; color: var(--ink-muted); font-size: 0.85rem;">No results recorded for this filter.</div>`;
            return;
        }

        container.innerHTML = filtered.map(r => {
            const cls = r.pos === 1 ? 'p1-card' : (r.pos === 2 ? 'p2-card' : 'p3-card');
            const tagCls = r.pos === 1 ? 'pos-tag--p1' : (r.pos === 2 ? 'pos-tag--p2' : 'pos-tag--p3');
            const href = r.href || 'results.html';
            return `
                <div class="timing-row ${cls}">
                    <div class="timing-col-pos">
                        <span class="pos-tag ${tagCls}">P${r.pos}</span>
                    </div>
                    <div class="timing-col-event">
                        <div class="timing-event-name">${esc(r.event)}</div>
                        <div class="timing-event-date">${esc(r.date)}</div>
                    </div>
                    <div class="timing-col-car">
                        <div class="timing-car-model">${esc(r.car)}</div>
                        <div class="timing-class-tag">${esc(r.carClass)}</div>
                    </div>
                    <div class="timing-col-drivers">
                        <div class="timing-drivers">${esc(r.drivers)}</div>
                    </div>
                    <div class="timing-col-note">
                        <div class="timing-note">${esc(r.note || 'Official')}</div>
                    </div>
                    <div class="timing-col-action">
                        <a href="${esc(href)}" class="timing-link">Details &rarr;</a>
                    </div>
                </div>
            `;
        }).join('');
    }

    window.setHomeResultsFilter = function (filter) {
        currentFilter = filter || 'RECENT';
        document.querySelectorAll('.filter-tab-btn[data-results-filter]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-results-filter') === currentFilter);
        });
        renderResultsRows();
    };

    function syncLiveResultsFromFirestore(db) {
        if (!db || typeof db.collection !== 'function') return;
        try {
            Promise.all([
                db.collection('events').get().catch(() => null),
                db.collection('event_results').get()
            ]).then(([evSnap, snap]) => {
                if (!snap || snap.empty) return;
                const evMeta = {};
                if (evSnap) {
                    evSnap.forEach(doc => {
                        const ed = doc.data();
                        evMeta[doc.id.toLowerCase()] = {
                            title: ed.title || ed.name || '',
                            date: ed.date || '',
                            startDate: ed.startDate || ''
                        };
                    });
                }
                const parsed = [];
                snap.forEach(doc => {
                    const d = doc.data();
                    const team = (d.teamName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                    const evId = (d.eventId || '').toLowerCase();
                    if (!team.includes('gridup') || evId.startsWith('gtc-')) return;
                    const pos = parsePos(d.finishPosition || d.position || d.finish);
                    if (!pos) return;
                    const baseEid = evId.replace(/-26$|-25$/, '');
                    const meta = evMeta[evId] || evMeta[baseEid] || evMeta[baseEid + 'r'] || evMeta[baseEid.replace(/h$/, '')] || {};
                    const ts = resolveTimestampMs(meta.startDate)
                        || resolveTimestampMs(d.eventDate)
                        || resolveTimestampMs(d.date)
                        || resolveTimestampMs(meta.date)
                        || resolveTimestampMs(d.timestamp)
                        || resolveTimestampMs(d.createdAt)
                        || 0;
                    const driversList = Array.isArray(d.drivers)
                        ? d.drivers.map(x => (typeof x === 'string' ? x : (x.name || ''))).filter(Boolean).join(', ')
                        : (d.drivers || d.driverName || 'GRiD UP Squad');
                    const qualy = d.qualifyingPosition || d.startPosition || d.qualy;
                    const note = qualy ? `Qualy P${String(qualy).replace(/^P/i, '')}` : (d.sof ? `${Number(d.sof).toLocaleString()} SOF` : 'Official');
                    let carName = (d.carName || d.carModel || d.car || 'Competition Entry').trim();
                    if (carName.toLowerCase() === 'ferarri 296 gt3') carName = 'Ferrari 296 GT3';
                    parsed.push({
                        pos,
                        ts,
                        event: formatEventTitle(meta.title || d.eventName || d.event, evId),
                        date: formatShortDate(meta.startDate || d.eventDate || d.date || meta.date || d.timestamp || d.createdAt),
                        carClass: d.carClass || d.car_class || d.series || 'Endurance',
                        car: carName,
                        drivers: driversList,
                        note,
                        href: 'results.html'
                    });
                });
                if (parsed.length > 0) {
                    parsed.sort((a, b) => (b.ts || 0) - (a.ts || 0));
                    activeResults = parsed;
                    updateMetricsFromResults(activeResults);
                    renderResultsRows();
                }
            }).catch(() => {});
        } catch (_) {}
    }

    function slugifyDriver(name) {
        return String(name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    }

    function getInitials(name) {
        const parts = String(name || '').trim().split(/\s+/);
        if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
        return (parts[0] || 'GU').slice(0, 2).toUpperCase();
    }

    function getLicClass(sr) {
        const c = String(sr || '').trim().charAt(0).toUpperCase();
        if (c === 'P') return 'lic-p';
        if (c === 'A') return 'lic-a';
        if (c === 'B') return 'lic-b';
        return 'lic-c';
    }

    async function hydrateFeaturedDrivers() {
        const grid = document.getElementById('home-featured-drivers');
        try {
            const res = await fetch('driver_stats_2.json');
            if (!res.ok) return;
            const stats = await res.json();
            const entries = Object.keys(stats || {}).map(name => {
                const sc = stats[name]['Sports Car'] || stats[name]['Road'] || {};
                const ir = typeof sc.irating === 'number' ? sc.irating : 0;
                const sr = sc.sr || '';
                return { name, ir, sr, isEndurance: ENDURANCE_DRIVERS_SET.has(name.toLowerCase()) };
            });

            if (!grid) return;
            const seenDrivers = new Set();
            const topEndurance = entries
                .filter(e => e.isEndurance && e.ir > 0)
                .sort((a, b) => b.ir - a.ir)
                .filter(e => {
                    const canon = (DRIVER_ALIASES[e.name.toLowerCase()] || e.name).toLowerCase();
                    const sig = `${e.ir}_${e.sr}`;
                    if (seenDrivers.has(canon) || seenDrivers.has(sig)) return false;
                    seenDrivers.add(canon);
                    seenDrivers.add(sig);
                    return true;
                })
                .slice(0, 4);

            if (topEndurance.length === 0) return;

            grid.innerHTML = topEndurance.map(d => {
                const role = DRIVER_ROLES[d.name.toLowerCase()] || 'Endurance Squad';
                const slug = slugifyDriver(d.name);
                return `
                    <a href="drivers/${esc(slug)}.html" class="driver-spotlight-row">
                        <div class="driver-spotlight-top">
                            <span class="driver-monogram">${esc(getInitials(d.name))}</span>
                            ${d.sr ? `<span class="driver-lic-tag ${getLicClass(d.sr)}">${esc(d.sr)}</span>` : ''}
                        </div>
                        <div>
                            <div class="driver-spotlight-name">${esc(d.name)}</div>
                            <div class="driver-spotlight-role">${esc(role)}</div>
                        </div>
                        <div class="driver-spotlight-stat">
                            <span class="driver-ir-lbl">Sports Car iR</span>
                            <span class="driver-ir-num">${d.ir.toLocaleString()}</span>
                        </div>
                    </a>
                `;
            }).join('');
        } catch (_) {}
    }

    function hydrateActiveRosterCount(db) {
        const metricDrivers = document.getElementById('metric-drivers');
        if (!metricDrivers || !db || typeof db.collection !== 'function') return;
        try {
            db.collection('drivers').get().then(snap => {
                if (!snap || snap.empty) return;
                let activeCount = 0;
                snap.forEach(doc => {
                    const d = doc.data();
                    if (d && d.active !== false) activeCount++;
                });
                if (activeCount > 0) {
                    metricDrivers.textContent = String(activeCount);
                }
            }).catch(() => {});
        } catch (_) {}
    }

    function hydrateLatestReports(db) {
        const grid = document.getElementById('home-reports-grid');
        if (!grid || !db || typeof db.collection !== 'function') return;
        try {
            db.collection('reports').orderBy('date', 'desc').limit(3).get().then(snap => {
                if (!snap || snap.empty) return;
                const items = [`
                    <a href="season-review-2026.html" class="report-article">
                        <div class="report-meta">
                            <span class="report-category">Season Review</span>
                            <span>Dec 2026</span>
                        </div>
                        <h3 class="report-title">GRiD UP: A Season to Remember &mdash; Our End-of-Season Review</h3>
                        <p class="report-excerpt">Recapping THE Production Car Challenge at VIR, 12 Special Event podiums, and our $1,345 Drive for Wishes fundraiser.</p>
                        <span class="report-read-link">Read Feature &rarr;</span>
                    </a>
                `];
                snap.forEach(doc => {
                    if (items.length >= 3) return;
                    const d = doc.data();
                    const slug = d.slug || doc.id;
                    const dateStr = formatShortDate(d.date);
                    const typeLabel = (d.type === 'news') ? 'Team News' : 'Race Report';
                    items.push(`
                        <a href="report-detail.html?id=${encodeURIComponent(slug)}" class="report-article">
                            <div class="report-meta">
                                <span class="report-category">${esc(typeLabel)}</span>
                                <span>${esc(dateStr)}</span>
                            </div>
                            <h3 class="report-title">${esc(d.title || 'Race Report')}</h3>
                            <p class="report-excerpt">${esc(d.summary || 'Read the full debrief, race strategy breakdown, and team summary.')}</p>
                            <span class="report-read-link">Read Report &rarr;</span>
                        </a>
                    `);
                });
                if (items.length > 0) {
                    grid.innerHTML = items.join('');
                }
            }).catch(() => {});
        } catch (_) {}
    }

    function syncNextEventMetric() {
        const target = document.getElementById('metric-next-event');
        const targetDate = document.getElementById('metric-next-date');
        const srcName = document.getElementById('hero-event-name');
        const srcDate = document.getElementById('hero-event-date-text');
        if (!target || !srcName) return;
        const copy = () => {
            const n = (srcName.textContent || '').trim();
            if (n) target.textContent = n;
            if (targetDate && srcDate) {
                const dt = (srcDate.textContent || '').trim();
                if (dt) targetDate.textContent = dt;
            }
        };
        copy();
        const obs = new MutationObserver(copy);
        obs.observe(srcName, { childList: true, characterData: true, subtree: true });
        if (srcDate) obs.observe(srcDate, { childList: true, characterData: true, subtree: true });
    }

    document.addEventListener('DOMContentLoaded', () => {
        updateMetricsFromResults(activeResults);
        renderResultsRows();
        hydrateFeaturedDrivers();
        syncNextEventMetric();

        const tryDb = () => {
            const dbInstance = (typeof window.db !== 'undefined' && window.db) || (typeof db !== 'undefined' ? db : null);
            if (dbInstance) {
                syncLiveResultsFromFirestore(dbInstance);
                hydrateActiveRosterCount(dbInstance);
                hydrateLatestReports(dbInstance);
                return true;
            }
            return false;
        };

        if (!tryDb()) {
            window.addEventListener('gridup:db-ready', () => tryDb(), { once: true });
            let tries = 0;
            const timer = setInterval(() => {
                if (tryDb() || ++tries > 15) clearInterval(timer);
            }, 300);
        }
    });
})();

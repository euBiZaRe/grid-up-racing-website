/**
 * GRiD UP — /driver-data Controller
 * Handles auth gating, Firestore loading (driver_analytics_events + optional
 * admin backfill from event_results), sorting/filtering, SVG progression charts,
 * driver profile modal, and team comparison cards.
 */
(function () {
    'use strict';

    const gateEl = document.getElementById('dd-auth-gate');
    const appEl = document.getElementById('dd-app');
    const gateMsgEl = document.getElementById('dd-gate-msg');
    const gateActionsEl = document.getElementById('dd-gate-actions');

    let RAW_EVENT_DOCS = [];
    let CURRENT_SNAPSHOT = null;
    let IS_ADMIN_USER = false;
    let SORT_KEY = 'adjustedDpr';
    let SORT_DIR = 'desc';

    function esc(str) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function fmtScore(val) {
        return (val !== null && val !== undefined && Number.isFinite(val)) ? val.toFixed(1) : 'N/A';
    }

    function getTeamAccent(name) {
        const lower = String(name || '').toLowerCase();
        if (lower.includes('red')) return '#E23B36';
        if (lower.includes('blue')) return '#3B82F6';
        if (lower.includes('green')) return '#36A875';
        if (lower.includes('black')) return '#94A3B8';
        if (lower.includes('white')) return '#E2E8F0';
        if (lower.includes('gold')) return '#D4B46B';
        return '#A66BDB';
    }

    function showGate(title, message, showLoginBtn) {
        if (appEl) appEl.style.display = 'none';
        if (gateEl) gateEl.style.display = 'block';
        const t = document.getElementById('dd-gate-title');
        if (t) t.textContent = title;
        if (gateMsgEl) gateMsgEl.textContent = message;
        if (gateActionsEl) {
            gateActionsEl.innerHTML = showLoginBtn
                ? `<a href="../login.html?redirect=${encodeURIComponent('/driver-data/')}" class="gu-btn gu-btn--primary">Sign In with Driver Portal</a>`
                : `<a href="../index.html" class="gu-btn gu-btn--secondary">Return Home</a>`;
        }
    }

    async function verifyAccessAndBoot(user) {
        if (!user) {
            showGate('Authentication Required', 'This private driver analytics platform is restricted to verified GRiD UP drivers and team administrators.', true);
            return;
        }

        const db = window.db;
        if (!db) {
            showGate('Database Unavailable', 'Firestore connection is not initialized.', false);
            return;
        }

        let isAdmin = false;
        let isVerified = false;
        try {
            if (typeof window.checkIsAdmin === 'function') {
                isAdmin = await window.checkIsAdmin(user);
            }
            if (!isAdmin) {
                const userDoc = await db.collection('users').doc(user.uid).get();
                if (userDoc.exists) {
                    const u = userDoc.data();
                    if (u.driverName || u.iracingId || u.iracingCustomerId) {
                        isVerified = true;
                    }
                }
            }
        } catch (err) {
            console.warn('Driver-data auth check warning:', err);
        }

        if (!isAdmin && !isVerified) {
            showGate('Access Restricted', 'Your account is signed in, but only verified GRiD UP drivers and admins can view internal performance telemetry.', false);
            return;
        }

        IS_ADMIN_USER = isAdmin;
        if (gateEl) gateEl.style.display = 'none';
        if (appEl) appEl.style.display = 'block';

        const backfillBtn = document.getElementById('dd-backfill-btn');
        if (backfillBtn) {
            backfillBtn.style.display = isAdmin ? 'inline-flex' : 'none';
        }

        await loadAnalyticsFromFirestore();
    }

    async function loadAnalyticsFromFirestore() {
        const db = window.db;
        const tbody = document.getElementById('dd-leaderboard-body');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;padding:2.5rem;color:var(--ink-muted);">Loading driver analytics from Firestore...</td></tr>';
        }

        try {
            const snap = await db.collection('driver_analytics_events').get();
            const docs = [];
            snap.forEach(doc => docs.push({ id: doc.id, ...doc.data() }));
            RAW_EVENT_DOCS = docs;
            recomputeAndRender();
        } catch (err) {
            console.error('Failed to load driver_analytics_events:', err);
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:2rem;color:#f87171;">Failed to load analytics: ${esc(err.message)}</td></tr>`;
            }
        }
    }

    /**
     * Admin-only backfill: converts legacy event_results docs that do not yet
     * have a driver_analytics_events entry so historical races appear cleanly
     * without inventing missing fields (like iRating deltas or individual laps).
     */
    window.backfillAnalyticsFromEventResults = async function () {
        if (!IS_ADMIN_USER || !window.db) return;
        const btn = document.getElementById('dd-backfill-btn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Syncing...';
        }
        try {
            const db = window.db;
            const [resSnap, existingSnap] = await Promise.all([
                db.collection('event_results').get(),
                db.collection('driver_analytics_events').get()
            ]);
            const existingIds = new Set();
            existingSnap.forEach(d => existingIds.add(d.id));

            let added = 0;
            let batch = db.batch();
            let ops = 0;

            for (const doc of resSnap.docs) {
                if (existingIds.has(doc.id)) continue;
                const d = doc.data();
                const drivers = Array.isArray(d.drivers) ? d.drivers : [];
                const cIds = Array.isArray(d.customerIds) ? d.customerIds : [];
                if (drivers.length === 0) continue;

                const perfs = drivers.map((name, i) => ({
                    custId: cIds[i] ? String(cIds[i]) : '',
                    displayName: String(name || 'Unknown'),
                    lapsComplete: Number(d.lapsCompleted) || 0,
                    incidents: Number(d.incidents) || 0,
                    bestLapTimeRaw: 0,
                    bestLap: d.fastestLap || '-',
                    avgLapTimeRaw: 0,
                    averageLap: d.averageLap || '-',
                    oldIRating: 0,
                    newIRating: 0,
                    iRatingDelta: null,
                    reasonOut: d.reasonOut || 'Running',
                    zeroLapDriver: (Number(d.lapsCompleted) || 0) <= 0,
                    disconnectedOrRetired: false,
                    startingPosition: d.startingPosition || null,
                    teamFinishOverall: d.finishPositionOverall || null,
                    teamFinishInClass: d.finishPositionInClass || null
                }));

                const evDate = d.timestamp && d.timestamp.toDate ? d.timestamp.toDate().toISOString() : new Date().toISOString();
                batch.set(db.collection('driver_analytics_events').doc(doc.id), {
                    eventId: d.eventId || '',
                    eventName: d.eventName || d.eventId || 'Legacy Event',
                    seriesName: '',
                    trackName: '',
                    trackConfig: '',
                    eventDate: evDate,
                    eventType: 'Race',
                    discipline: 'Sports Car',
                    season: String(new Date(evDate).getUTCFullYear()),
                    subsessionId: d.subsessionId || null,
                    sessionId: d.sessionId || null,
                    teamName: d.teamName || 'GRiD UP',
                    teamId: null,
                    carNumber: d.carNumber || '',
                    car: d.car || 'Race Car',
                    carClass: d.carClass || 'All',
                    carClassId: null,
                    sof: Number(d.sof) || 0,
                    numParticipants: 0,
                    classFieldSize: 0,
                    classFastestLapRaw: 0,
                    finishPositionOverall: d.finishPositionOverall || null,
                    finishPositionInClass: d.finishPositionInClass || null,
                    startingPosition: d.startingPosition || null,
                    driverPerformances: perfs,
                    scoringVersion: 'dpr-v1.0',
                    backfilledFromEventResults: true
                }, { merge: true });
                added++;
                ops++;
                if (ops >= 400) {
                    await batch.commit();
                    batch = db.batch();
                    ops = 0;
                }
            }
            if (ops > 0) await batch.commit();
            await loadAnalyticsFromFirestore();
            alert(`Backfill complete. Added ${added} legacy event record(s). Re-import original iRacing JSON files for full driver-level lap times and iRating deltas.`);
        } catch (err) {
            console.error('Backfill failed:', err);
            alert('Backfill failed: ' + err.message);
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Sync Legacy Results';
            }
        }
    };

    function populateFilterSelects(filters) {
        const fill = (id, items, allLabel) => {
            const el = document.getElementById(id);
            if (!el) return;
            const prev = el.value;
            el.innerHTML = `<option value="all">${allLabel}</option>` +
                items.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
            if (items.includes(prev) || prev === 'all') el.value = prev;
        };
        fill('dd-filter-season', filters.seasons, 'All Seasons');
        fill('dd-filter-team', filters.teams, 'All GRiD UP Teams');
        fill('dd-filter-discipline', filters.disciplines, 'All Disciplines');
        fill('dd-filter-class', filters.carClasses, 'All Car Classes');
    }

    function recomputeAndRender() {
        const season = document.getElementById('dd-filter-season')?.value || 'all';
        const discipline = document.getElementById('dd-filter-discipline')?.value || 'all';
        const carClass = document.getElementById('dd-filter-class')?.value || 'all';
        const confK = Number(document.getElementById('dd-config-k')?.value || 5);

        CURRENT_SNAPSHOT = window.DriverPerformanceEngine.buildAnalyticsSnapshot(RAW_EVENT_DOCS, {
            season,
            discipline,
            carClass,
            confidenceK: confK
        });

        populateFilterSelects(CURRENT_SNAPSHOT.filters);
        renderHeaderKPIs(CURRENT_SNAPSHOT, season);
        renderLeaderboard();
        renderTeamComparison(CURRENT_SNAPSHOT.teams);
    }

    function renderHeaderKPIs(snap, season) {
        const set = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };
        set('dd-kpi-drivers', snap.summary.totalDrivers);
        set('dd-kpi-events', snap.summary.totalEventsAnalysed);
        set('dd-kpi-laps', snap.summary.totalLaps.toLocaleString());
        set('dd-kpi-incidents', snap.summary.totalIncidents.toLocaleString());
        set('dd-kpi-team-avg', `${snap.teamAverageDpr.toFixed(1)}`);
        set('dd-season-pill', season === 'all' ? 'All Seasons' : `Season ${season}`);
        set('dd-version-pill', `${snap.scoringVersion} · k=${snap.confidenceK}`);
    }

    function renderLeaderboard() {
        const tbody = document.getElementById('dd-leaderboard-body');
        if (!tbody || !CURRENT_SNAPSHOT) return;

        const search = (document.getElementById('dd-search')?.value || '').trim().toLowerCase();
        const teamFilter = document.getElementById('dd-filter-team')?.value || 'all';

        let rows = CURRENT_SNAPSHOT.drivers.filter(d => {
            if (teamFilter !== 'all' && d.currentTeam !== teamFilter && !d.teamHistory.includes(teamFilter)) {
                return false;
            }
            if (search) {
                const matchName = d.displayName.toLowerCase().includes(search);
                const matchId = String(d.custId).toLowerCase().includes(search);
                const matchTeam = d.currentTeam.toLowerCase().includes(search);
                if (!matchName && !matchId && !matchTeam) return false;
            }
            return true;
        });

        rows.sort((a, b) => {
            const av = a[SORT_KEY];
            const bv = b[SORT_KEY];
            if (typeof av === 'string' || typeof bv === 'string') {
                return SORT_DIR === 'asc'
                    ? String(av || '').localeCompare(String(bv || ''))
                    : String(bv || '').localeCompare(String(av || ''));
            }
            const na = av === null || av === undefined ? -9999 : av;
            const nb = bv === null || bv === undefined ? -9999 : bv;
            return SORT_DIR === 'asc' ? na - nb : nb - na;
        });

        document.querySelectorAll('.dd-table th[data-sort]').forEach(th => {
            th.classList.toggle('is-sorted', th.dataset.sort === SORT_KEY);
        });

        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;padding:2.5rem;color:var(--ink-muted);">
                ${RAW_EVENT_DOCS.length === 0
                    ? 'No imported race JSON analytics recorded yet. Import an iRacing JSON result in Admin to populate driver statistics.'
                    : 'No drivers match your current filters.'}
            </td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map(d => {
            const deltaHtml = d.dprDelta === null
                ? '<span class="dd-delta dd-delta--flat">—</span>'
                : d.dprDelta > 0
                    ? `<span class="dd-delta dd-delta--up">+${d.dprDelta.toFixed(1)}</span>`
                    : d.dprDelta < 0
                        ? `<span class="dd-delta dd-delta--down">${d.dprDelta.toFixed(1)}</span>`
                        : '<span class="dd-delta dd-delta--flat">0.0</span>';

            return `
                <tr>
                    <td><span class="dd-rank ${d.rank && d.rank <= 3 ? 'dd-rank--top' : ''}">${d.rank ? '#' + d.rank : '—'}</span></td>
                    <td>
                        <button type="button" class="dd-driver-btn" data-driver-key="${esc(d.custId)}::${esc(d.displayName)}">
                            <strong>${esc(d.displayName)}</strong>
                            <span class="dd-cust-id">ID: ${esc(d.custId)}</span>
                        </button>
                    </td>
                    <td>
                        <span style="border-left:3px solid ${getTeamAccent(d.currentTeam)}; padding-left:0.5rem; font-weight:600;">${esc(d.currentTeam)}</span>
                    </td>
                    <td>
                        <span class="dd-dpr-badge">${fmtScore(d.adjustedDpr)}</span>
                        ${deltaHtml}
                    </td>
                    <td>${fmtScore(d.paceScore)}</td>
                    <td title="Estimated from best vs. average lap">${fmtScore(d.consistencyScore)}</td>
                    <td>${fmtScore(d.incidentScore)}</td>
                    <td>${fmtScore(d.teamScore)}</td>
                    <td>${fmtScore(d.iratingScore)}</td>
                    <td><strong>${d.eventsEntered}</strong>${d.zeroLapCount > 0 ? ` <span class="dd-cust-id">(+${d.zeroLapCount} 0-lap)</span>` : ''}</td>
                    <td><span class="dd-conf-pill dd-conf--${esc(d.confidenceTier)}">${esc(d.confidenceLabel)}</span></td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('.dd-driver-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const [cid, name] = btn.dataset.driverKey.split('::');
                const found = CURRENT_SNAPSHOT.drivers.find(x => String(x.custId) === cid && x.displayName === name);
                if (found) openDriverProfile(found);
            });
        });
    }

    function renderTeamComparison(teams) {
        const grid = document.getElementById('dd-teams-grid');
        if (!grid) return;

        if (!teams || teams.length === 0) {
            grid.innerHTML = '<p style="color:var(--ink-muted);grid-column:1/-1;text-align:center;padding:1.5rem;">No team statistics available yet.</p>';
            return;
        }

        grid.innerHTML = teams.map(t => {
            const finishesStr = t.finishes.length > 0
                ? t.finishes.slice(-6).map(p => `P${p}`).join(', ')
                : 'N/A';
            return `
                <div class="dd-team-card" style="--team-color:${getTeamAccent(t.teamName)};">
                    <div class="dd-team-card-head">
                        <h3 class="dd-team-card-name">${esc(t.teamName)}</h3>
                        <span class="dd-pill dd-pill--accent">Avg DPR ${fmtScore(t.avgDriverDpr)}</span>
                    </div>
                    <div class="dd-team-metrics">
                        <div class="dd-team-stat"><span>Drivers</span><strong>${t.driverCount}</strong></div>
                        <div class="dd-team-stat"><span>Events Entered</span><strong>${t.eventsEntered}</strong></div>
                        <div class="dd-team-stat"><span>Avg Team Finish</span><strong>${t.avgFinish !== null ? 'P' + t.avgFinish : 'N/A'}</strong></div>
                        <div class="dd-team-stat"><span>Best Team Finish</span><strong>${t.bestFinish !== null ? 'P' + t.bestFinish : 'N/A'}</strong></div>
                        <div class="dd-team-stat"><span>Total Laps</span><strong>${t.totalLaps.toLocaleString()}</strong></div>
                        <div class="dd-team-stat"><span>Total Incidents</span><strong>${t.totalIncidents}</strong></div>
                    </div>
                    <div style="margin-top:0.75rem;font-size:0.74rem;color:var(--ink-secondary);">
                        Recent Class Finishes: <strong style="color:var(--ink-primary);">${esc(finishesStr)}</strong>
                    </div>
                </div>
            `;
        }).join('');
    }

    function buildSvgLineChart(points, color, labelFormatter) {
        const valid = points.filter(p => p.y !== null && Number.isFinite(p.y));
        if (valid.length < 2) {
            return `<p style="font-size:0.78rem;color:var(--ink-muted);margin:0.5rem 0;">Need at least 2 events to plot progression.</p>`;
        }
        const W = 440;
        const H = 130;
        const pad = 18;
        const ys = valid.map(p => p.y);
        let minY = Math.min(...ys);
        let maxY = Math.max(...ys);
        if (minY === maxY) { minY -= 5; maxY += 5; }

        const coords = valid.map((p, i) => {
            const x = pad + (i / (valid.length - 1)) * (W - pad * 2);
            const y = H - pad - ((p.y - minY) / (maxY - minY)) * (H - pad * 2);
            return { x, y, raw: p };
        });

        const pathD = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
        const circles = coords.map(c =>
            `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" fill="${color}"><title>${esc(c.raw.label)}: ${esc(labelFormatter(c.raw.y))}</title></circle>`
        ).join('');

        return `
            <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:130px;display:block;">
                <line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="rgba(255,255,255,0.1)" />
                <path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.2" />
                ${circles}
            </svg>
        `;
    }

    function openDriverProfile(d) {
        const modal = document.getElementById('dd-profile-modal');
        const body = document.getElementById('dd-profile-body');
        if (!modal || !body) return;

        const barRow = (label, val, note) => `
            <div class="dd-bar-row">
                <div class="dd-bar-head">
                    <span>${esc(label)}${note ? ` <small style="color:var(--ink-muted);">(${esc(note)})</small>` : ''}</span>
                    <strong>${fmtScore(val)}</strong>
                </div>
                <div class="dd-bar-track">
                    <div class="dd-bar-fill" style="width:${val !== null ? Math.min(100, Math.max(0, val)) : 0}%;"></div>
                </div>
            </div>
        `;

        const dprChart = buildSvgLineChart(
            d.appearances.map(a => ({ label: a.eventName, y: a.scored.eventDpr })),
            '#A66BDB',
            v => `${v.toFixed(1)} DPR`
        );
        const irChart = buildSvgLineChart(
            d.appearances.map(a => ({ label: a.eventName, y: a.newIRating })),
            '#38BDF8',
            v => `${Math.round(v)} iR`
        );

        const allApps = [...d.appearances, ...d.zeroLapAppearances].sort((a, b) => new Date(b.eventDate || 0) - new Date(a.eventDate || 0));

        body.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;padding-right:2.5rem;">
                <div>
                    <span class="dd-eyebrow">Driver Telemetry Profile · cust_id ${esc(d.custId)}</span>
                    <h2 class="dd-title" style="font-size:2.1rem;">${esc(d.displayName)}</h2>
                    <div style="margin-top:0.35rem;display:flex;gap:0.5rem;flex-wrap:wrap;">
                        <span class="dd-pill dd-pill--accent">Current Team: ${esc(d.currentTeam)}</span>
                        <span class="dd-pill">Season Rank: ${d.rank ? '#' + d.rank : 'Unranked'}</span>
                        <span class="dd-conf-pill dd-conf--${esc(d.confidenceTier)}">${esc(d.confidenceLabel)}</span>
                    </div>
                </div>
                <div style="text-align:right;">
                    <span class="dd-kpi-label">Adjusted Overall DPR</span>
                    <div class="dd-dpr-badge" style="font-size:2rem;padding:0.35rem 0.9rem;">${fmtScore(d.adjustedDpr)}</div>
                    <div class="dd-cust-id" style="margin-top:0.25rem;">Raw DPR: ${fmtScore(d.rawDpr)} · ${esc(d.scoringVersion)}</div>
                </div>
            </div>

            <div class="dd-profile-grid">
                <div class="dd-subbox">
                    <h4>DPR Category Breakdown</h4>
                    ${barRow('Individual Pace', d.paceScore, '30%')}
                    ${barRow('Consistency', d.consistencyScore, '15% · Estimated')}
                    ${barRow('Incident Management', d.incidentScore, '20%')}
                    ${barRow('Team Race Performance', d.teamScore, '20% · Shared')}
                    ${barRow('iRating Progression', d.iratingScore, '15%')}
                </div>

                <div class="dd-subbox">
                    <h4>Season Statistics (Individual vs. Shared Team)</h4>
                    <div class="dd-stats-2col">
                        <div class="dd-stat-line"><span>Eligible Events</span><strong>${d.eventsEntered}</strong></div>
                        <div class="dd-stat-line"><span>Zero-Lap / DNS</span><strong>${d.zeroLapCount}</strong></div>
                        <div class="dd-stat-line"><span>Total Laps</span><strong>${d.totalLaps.toLocaleString()}</strong></div>
                        <div class="dd-stat-line"><span>Total Incidents</span><strong>${d.totalIncidents}</strong></div>
                        <div class="dd-stat-line"><span>Incidents / 100 Laps</span><strong>${d.incPer100Laps !== null ? d.incPer100Laps : 'N/A'}</strong></div>
                        <div class="dd-stat-line"><span>Best Lap (Ind.)</span><strong>${esc(d.bestLap)}</strong></div>
                        <div class="dd-stat-line"><span>Avg Lap (Ind.)</span><strong>${esc(d.avgLap)}</strong></div>
                        <div class="dd-stat-line"><span>Avg Team Finish (Shared)</span><strong>${d.avgTeamFinish !== null ? 'P' + d.avgTeamFinish : 'N/A'}</strong></div>
                        <div class="dd-stat-line"><span>Best Team Finish (Shared)</span><strong>${d.bestTeamFinish !== null ? 'P' + d.bestTeamFinish : 'N/A'}</strong></div>
                        <div class="dd-stat-line"><span>Starting iRating</span><strong>${d.startingIRating ? d.startingIRating.toLocaleString() : 'N/A'}</strong></div>
                        <div class="dd-stat-line"><span>Current iRating</span><strong>${d.currentIRating ? d.currentIRating.toLocaleString() : 'N/A'}</strong></div>
                        <div class="dd-stat-line"><span>Total iRating Change</span><strong>${d.totalIRatingDelta !== null ? (d.totalIRatingDelta >= 0 ? '+' : '') + d.totalIRatingDelta : 'N/A'}</strong></div>
                    </div>
                    <div style="margin-top:0.7rem;font-size:0.75rem;color:var(--ink-secondary);">
                        Team History: <strong style="color:var(--ink-primary);">${esc(d.teamHistory.join(' → '))}</strong>
                    </div>
                </div>

                <div class="dd-subbox">
                    <h4>Event DPR Progression</h4>
                    ${dprChart}
                </div>

                <div class="dd-subbox">
                    <h4>iRating Progression</h4>
                    ${irChart}
                </div>
            </div>

            <div class="dd-subbox" style="margin-top:1rem;">
                <h4>Event-by-Event Performance &amp; Incident History</h4>
                <div class="dd-table-wrap">
                    <table class="dd-table" style="font-size:0.78rem;">
                        <thead>
                            <tr>
                                <th>Event / Track</th>
                                <th>GRiD UP Team</th>
                                <th>Car / Class</th>
                                <th>Shared Team Finish</th>
                                <th>Laps</th>
                                <th>Inc (Per 100)</th>
                                <th>Best / Avg Lap</th>
                                <th>iRating</th>
                                <th>Event DPR</th>
                                <th>Status</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${allApps.map(a => `
                                <tr>
                                    <td><strong>${esc(a.eventName)}</strong><br><span class="dd-cust-id">${esc(a.trackName || a.discipline)}</span></td>
                                    <td>${esc(a.teamName)}</td>
                                    <td>${esc(a.car)}<br><span class="dd-cust-id">${esc(a.carClass)}</span></td>
                                    <td>${a.sharedTeamFinishInClass ? `P${a.sharedTeamFinishInClass} Class` : 'N/A'}${a.sharedTeamFinishOverall ? ` <span class="dd-cust-id">(P${a.sharedTeamFinishOverall} OA)</span>` : ''}</td>
                                    <td>${a.lapsComplete}</td>
                                    <td>${a.incidents}${a.scored.incPer100Laps !== null ? ` <span class="dd-cust-id">(${a.scored.incPer100Laps})</span>` : ''}</td>
                                    <td>${esc(a.bestLap)} / ${esc(a.avgLap)}</td>
                                    <td>${a.newIRating ? `${a.newIRating} (${a.iRatingDelta >= 0 ? '+' : ''}${a.iRatingDelta})` : 'N/A'}</td>
                                    <td><strong>${a.scored.zeroLap ? 'Excluded (0 Laps)' : fmtScore(a.scored.eventDpr)}</strong></td>
                                    <td>${esc(a.reasonOut)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        `;

        modal.classList.add('is-open');
    }

    window.closeDriverProfileModal = function () {
        const modal = document.getElementById('dd-profile-modal');
        if (modal) modal.classList.remove('is-open');
    };

    document.addEventListener('DOMContentLoaded', () => {
        ['dd-filter-season', 'dd-filter-discipline', 'dd-filter-class', 'dd-config-k'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', recomputeAndRender);
        });
        document.getElementById('dd-filter-team')?.addEventListener('change', renderLeaderboard);
        document.getElementById('dd-search')?.addEventListener('input', renderLeaderboard);

        document.querySelectorAll('.dd-table th[data-sort]').forEach(th => {
            th.addEventListener('click', () => {
                const key = th.dataset.sort;
                if (SORT_KEY === key) {
                    SORT_DIR = SORT_DIR === 'desc' ? 'asc' : 'desc';
                } else {
                    SORT_KEY = key;
                    SORT_DIR = (key === 'displayName' || key === 'currentTeam') ? 'asc' : 'desc';
                }
                renderLeaderboard();
            });
        });

        // Auth state check
        const authObj = window.auth || (typeof firebase !== 'undefined' ? firebase.auth() : null);
        if (authObj && typeof authObj.onAuthStateChanged === 'function') {
            authObj.onAuthStateChanged(user => {
                verifyAccessAndBoot(user);
            });
        } else {
            showGate('Authentication Unavailable', 'Firebase Authentication is not initialized.', false);
        }
    });
})();

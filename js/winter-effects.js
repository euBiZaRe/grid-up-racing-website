/* ==========================================================================
   GRiD UP — Winter Edition Seasonal Visual Controller
   Shared snowfall canvas, header icicles, and footer snow accumulation.
   ========================================================================== */
(function (global) {
    'use strict';

    if (global.__GRIDUP_WINTER_INITIALIZED__) return;
    global.__GRIDUP_WINTER_INITIALIZED__ = true;

    const STORAGE_KEY = 'gridup_winter_enabled';
    const PATH = (global.location && global.location.pathname) ? global.location.pathname.toLowerCase() : '';

    // Never render on OBS overlays or explicitly opted-out pages
    function isPageExcluded() {
        if (PATH.includes('/overlays/')) return true;
        if (document.body && document.body.dataset && document.body.dataset.winterDisable === 'true') return true;
        return false;
    }

    function isReducedMotion() {
        return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function isEnabled() {
        if (isPageExcluded()) return false;
        if (global.GRIDUP_WINTER_CONFIG && global.GRIDUP_WINTER_CONFIG.enabled === false) return false;
        try {
            if (global.localStorage && global.localStorage.getItem(STORAGE_KEY) === 'false') return false;
        } catch (_) {}
        return true;
    }

    const state = {
        canvas: null,
        ctx: null,
        flakes: [],
        rafId: null,
        lastTs: 0,
        width: 0,
        height: 0,
        dpr: 1,
        listenersAttached: false,
        pageshowAttached: false,
        headerObserver: null,
        resizeTimer: null,
    };

    function getTargetFlakeCount(viewportWidth) {
        const isEngineering = /telemetry|data-center|fuel|analysis|race-report|stints|setup/.test(PATH);
        let base;
        if (viewportWidth >= 1024) {
            base = isEngineering ? 36 : 52;
        } else if (viewportWidth >= 640) {
            base = isEngineering ? 24 : 32;
        } else {
            base = isEngineering ? 13 : 17;
        }

        // Adapt gently on lower-powered devices
        const cores = (global.navigator && global.navigator.hardwareConcurrency) || 8;
        const mem = (global.navigator && global.navigator.deviceMemory) || 8;
        if (cores <= 4 || mem <= 4) {
            base = Math.max(10, Math.round(base * 0.72));
        }
        return base;
    }

    function createFlake(w, h, randomY) {
        const colors = ['rgba(248, 250, 252,', 'rgba(226, 232, 240,', 'rgba(241, 245, 249,'];
        const isCrystal = Math.random() < 0.65;
        const r = isCrystal ? (5.0 + Math.random() * 4.0) : (2.2 + Math.random() * 1.4);
        return {
            x: Math.random() * w,
            y: randomY ? Math.random() * h : -14 - Math.random() * 20,
            r,
            isCrystal,
            rot: Math.random() * Math.PI * 2,
            rotSpeed: (-0.45 + Math.random() * 0.9),
            vy: isCrystal ? (24 + Math.random() * 26) : (18 + Math.random() * 20),
            vx: -7 + Math.random() * 14,
            swayAmp: 8 + Math.random() * 14,
            swayFreq: 0.4 + Math.random() * 0.7,
            phase: Math.random() * Math.PI * 2,
            alpha: isCrystal ? (0.55 + Math.random() * 0.30) : (0.32 + Math.random() * 0.30),
            colorPrefix: colors[Math.floor(Math.random() * colors.length)],
        };
    }

    function syncCanvasSize() {
        if (!state.canvas) return;
        const w = global.innerWidth || document.documentElement.clientWidth || 1280;
        const h = global.innerHeight || document.documentElement.clientHeight || 720;
        const dpr = Math.min(global.devicePixelRatio || 1, 1.5);
        state.width = w;
        state.height = h;
        state.dpr = dpr;
        state.canvas.width = Math.round(w * dpr);
        state.canvas.height = Math.round(h * dpr);
        if (state.ctx) {
            state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        const targetCount = getTargetFlakeCount(w);
        while (state.flakes.length < targetCount) {
            state.flakes.push(createFlake(w, h, true));
        }
        if (state.flakes.length > targetCount) {
            state.flakes.length = targetCount;
        }
    }

    function drawFlakesFrame(dt, tSec, animate) {
        const ctx = state.ctx;
        const w = state.width;
        const h = state.height;
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);

        for (let i = 0; i < state.flakes.length; i++) {
            const f = state.flakes[i];
            if (animate) {
                const sway = Math.sin(tSec * f.swayFreq + f.phase) * f.swayAmp * dt;
                f.x += f.vx * dt + sway;
                f.y += f.vy * dt;

                if (f.y > h + 12) {
                    f.y = -12;
                    f.x = Math.random() * w;
                }
                if (f.x < -14) f.x = w + 14;
                else if (f.x > w + 14) f.x = -14;
                if (f.isCrystal) f.rot += f.rotSpeed * dt;
            }

            const colorStr = `${f.colorPrefix}${f.alpha.toFixed(2)})`;
            if (f.isCrystal) {
                ctx.save();
                ctx.translate(f.x, f.y);
                ctx.rotate(f.rot);
                ctx.strokeStyle = colorStr;
                ctx.lineWidth = 1.2;
                ctx.lineCap = 'round';
                const arm = f.r;
                const branchDist = arm * 0.56;
                const branchLen = arm * 0.34;
                for (let k = 0; k < 6; k++) {
                    ctx.save();
                    ctx.rotate((k * Math.PI) / 3);
                    ctx.beginPath();
                    ctx.moveTo(0, 0);
                    ctx.lineTo(0, -arm);
                    // Delicate 45-deg dendritic side branches on each snowflake arm
                    ctx.moveTo(0, -branchDist);
                    ctx.lineTo(-branchLen * 0.7, -branchDist - branchLen * 0.7);
                    ctx.moveTo(0, -branchDist);
                    ctx.lineTo(branchLen * 0.7, -branchDist - branchLen * 0.7);
                    ctx.stroke();
                    ctx.restore();
                }
                ctx.restore();
            } else {
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                ctx.fillStyle = colorStr;
                ctx.fill();
            }
        }
    }

    function stepSnow(ts) {
        if (!state.canvas || !state.ctx || !isEnabled() || isReducedMotion() || document.hidden) {
            state.rafId = null;
            return;
        }

        const dt = state.lastTs ? Math.min(0.05, Math.max(0.001, (ts - state.lastTs) / 1000)) : 0.016;
        state.lastTs = ts;
        drawFlakesFrame(dt, ts / 1000, true);
        state.rafId = global.requestAnimationFrame(stepSnow);
    }

    function startSnowLoop() {
        if (!state.canvas || !isEnabled() || document.hidden) return;
        if (isReducedMotion()) {
            stopSnowLoop();
            drawFlakesFrame(0, 0, false);
            return;
        }
        if (state.rafId !== null) return;
        state.lastTs = 0;
        state.rafId = global.requestAnimationFrame(stepSnow);
    }

    function stopSnowLoop() {
        if (state.rafId !== null && typeof global.cancelAnimationFrame === 'function') {
            global.cancelAnimationFrame(state.rafId);
        }
        state.rafId = null;
    }

    function ensureSnowCanvas() {
        if (document.querySelector('.gu-winter-snow-canvas')) {
            state.canvas = document.querySelector('.gu-winter-snow-canvas');
            state.ctx = state.canvas.getContext('2d');
            syncCanvasSize();
            return;
        }
        const canvas = document.createElement('canvas');
        canvas.className = 'gu-winter-snow-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.setAttribute('role', 'presentation');
        document.body.appendChild(canvas);
        state.canvas = canvas;
        state.ctx = canvas.getContext('2d');
        syncCanvasSize();
    }

    function buildIciclesSvg() {
        // Irregular translucent crystalline icicles with subtle cool highlights
        return `
            <svg viewBox="0 0 1440 18" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <defs>
                    <linearGradient id="gu-icicle-grad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#f8fafc" stop-opacity="0.78"/>
                        <stop offset="45%" stop-color="#e2e8f0" stop-opacity="0.52"/>
                        <stop offset="100%" stop-color="#cbd5e1" stop-opacity="0.14"/>
                    </linearGradient>
                </defs>
                <path fill="url(#gu-icicle-grad)" d="
                    M0,0 L1440,0 L1440,2
                    L1424,2 L1419,11 L1414,2
                    L1388,2 L1384,7 L1380,2
                    L1336,2 L1331,15 L1325,2
                    L1288,2 L1284,8 L1280,2
                    L1232,2 L1228,12 L1224,2
                    L1175,2 L1171,6 L1167,2
                    L1118,2 L1113,16 L1107,2
                    L1064,2 L1060,9 L1056,2
                    L1002,2 L998,13 L993,2
                    L946,2 L942,6 L938,2
                    L884,2 L879,15 L873,2
                    L824,2 L820,8 L816,2
                    L762,2 L758,12 L753,2
                    L702,2 L698,7 L694,2
                    L638,2 L633,17 L627,2
                    L578,2 L574,9 L570,2
                    L512,2 L508,13 L503,2
                    L448,2 L444,6 L440,2
                    L386,2 L381,15 L375,2
                    L328,2 L324,8 L320,2
                    L264,2 L260,12 L255,2
                    L198,2 L194,7 L190,2
                    L136,2 L131,14 L126,2
                    L74,2 L70,8 L66,2
                    L24,2 L20,10 L16,2
                    L0,2 Z
                "/>
            </svg>
        `;
    }

    function buildFooterSnowSvg() {
        // Subtle uneven snow layer with soft drifts resting on the upper footer edge
        return `
            <svg viewBox="0 0 1440 18" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <defs>
                    <linearGradient id="gu-footer-snow-grad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#f8fafc" stop-opacity="0.92"/>
                        <stop offset="65%" stop-color="#e2e8f0" stop-opacity="0.72"/>
                        <stop offset="100%" stop-color="#94a3b8" stop-opacity="0.22"/>
                    </linearGradient>
                </defs>
                <path fill="url(#gu-footer-snow-grad)" d="
                    M0,18 L0,11
                    C60,7 120,13 190,10
                    C270,6 340,14 420,9
                    C510,4 585,12 670,11
                    C750,10 815,5 900,9
                    C980,13 1055,6 1140,10
                    C1230,14 1320,7 1390,10
                    C1415,11 1430,10 1440,9
                    L1440,18 Z
                "/>
                <path fill="rgba(255,255,255,0.65)" d="
                    M0,13
                    C70,9 135,14 210,11
                    C295,8 355,14 435,10
                    C520,6 600,13 685,12
                    C770,11 830,7 915,10
                    C995,13 1070,8 1155,11
                    C1245,14 1335,9 1440,11
                    L1440,13
                    C1335,11 1245,16 1155,13
                    C1070,10 995,15 915,12
                    C830,9 770,13 685,14
                    C600,15 520,8 435,12
                    C355,16 295,10 210,13
                    C135,16 70,11 0,15 Z
                "/>
            </svg>
        `;
    }

    function applyHeaderIcicles() {
        const navbar = document.querySelector('nav#navbar');
        const selectors = [
            'header.telemetry-top-bar',
            'header.dc-superbar',
            'header.fuel-nav-bar',
            'header.stints-top-bar',
            'header.admin-hero-header',
            'header.m2rc-admin-header',
            'header.dd-topbar',
            'header.topbar',
        ];

        let targets = [];
        if (navbar) {
            targets.push(navbar);
        } else {
            for (const sel of selectors) {
                const found = document.querySelectorAll(sel);
                if (found.length) {
                    found.forEach(el => targets.push(el));
                }
            }
        }
        // Fallback for standalone pages without any of the standard headers
        if (targets.length === 0) {
            const fallbackHeader = document.querySelector('header.page-header, header.stats-hero, header');
            if (fallbackHeader) targets.push(fallbackHeader);
        }

        targets.forEach(headerEl => {
            if (!headerEl || headerEl.querySelector(':scope > .gu-winter-header-icicles')) return;
            const computedPos = global.getComputedStyle ? global.getComputedStyle(headerEl).position : '';
            if (computedPos === 'static') {
                headerEl.style.position = 'relative';
            }
            const wrap = document.createElement('div');
            wrap.className = 'gu-winter-header-icicles';
            wrap.setAttribute('aria-hidden', 'true');
            wrap.setAttribute('role', 'presentation');
            wrap.innerHTML = buildIciclesSvg();
            headerEl.appendChild(wrap);
        });
        return targets.length;
    }

    function applyFooterSnow() {
        const footers = document.querySelectorAll('footer.gu-footer, footer.mockup-footer, footer');
        footers.forEach(footerEl => {
            if (!footerEl || footerEl.querySelector(':scope > .gu-winter-footer-snow')) return;
            footerEl.classList.add('gu-winter-has-footer-snow');
            const snowEl = document.createElement('div');
            snowEl.className = 'gu-winter-footer-snow';
            snowEl.setAttribute('aria-hidden', 'true');
            snowEl.setAttribute('role', 'presentation');
            snowEl.innerHTML = buildFooterSnowSvg();
            footerEl.appendChild(snowEl);
        });
    }

    function handleVisibilityChange() {
        if (document.hidden) {
            stopSnowLoop();
        } else {
            startSnowLoop();
        }
    }

    function handleResize() {
        if (state.resizeTimer) clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => {
            syncCanvasSize();
        }, 120);
    }

    function disconnectHeaderObserver() {
        if (state.headerObserver) {
            state.headerObserver.disconnect();
            state.headerObserver = null;
        }
    }

    function observeAsyncHeader() {
        disconnectHeaderObserver();
        const rootEl = document.getElementById('root');
        if (!rootEl || typeof global.MutationObserver !== 'function') return;
        const obs = new global.MutationObserver(() => {
            if (rootEl.querySelector('header.topbar, header')) {
                disconnectHeaderObserver();
                if (global.GridUpWinter && typeof global.GridUpWinter.refresh === 'function') {
                    global.GridUpWinter.refresh();
                }
            }
        });
        state.headerObserver = obs;
        obs.observe(rootEl, { childList: true, subtree: true });
    }

    function handlePageShow(ev) {
        if (ev && ev.persisted) {
            init();
        }
    }

    function attachListeners() {
        if (!state.pageshowAttached) {
            state.pageshowAttached = true;
            global.addEventListener('pageshow', handlePageShow);
        }
        if (state.listenersAttached) return;
        state.listenersAttached = true;
        document.addEventListener('visibilitychange', handleVisibilityChange);
        global.addEventListener('resize', handleResize, { passive: true });
        global.addEventListener('pagehide', destroy);
    }

    function init() {
        if (!isEnabled()) {
            document.documentElement.dataset.winterEffects = 'off';
            return;
        }
        document.documentElement.dataset.winterEffects = 'on';
        ensureSnowCanvas();
        const icicleTargets = applyHeaderIcicles();
        applyFooterSnow();
        if (icicleTargets === 0) {
            observeAsyncHeader();
        } else {
            disconnectHeaderObserver();
        }
        attachListeners();
        startSnowLoop();
    }

    function destroy() {
        stopSnowLoop();
        disconnectHeaderObserver();
        if (state.resizeTimer) {
            clearTimeout(state.resizeTimer);
            state.resizeTimer = null;
        }
        if (state.listenersAttached) {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            global.removeEventListener('resize', handleResize);
            global.removeEventListener('pagehide', destroy);
            state.listenersAttached = false;
        }
        if (state.canvas && state.canvas.parentNode) {
            state.canvas.parentNode.removeChild(state.canvas);
        }
        state.canvas = null;
        state.ctx = null;
        state.flakes = [];
    }

    global.GridUpWinter = {
        isEnabled,
        enable() {
            try { global.localStorage && global.localStorage.setItem(STORAGE_KEY, 'true'); } catch (_) {}
            init();
        },
        disable() {
            try { global.localStorage && global.localStorage.setItem(STORAGE_KEY, 'false'); } catch (_) {}
            document.documentElement.dataset.winterEffects = 'off';
            destroy();
        },
        toggle() {
            if (document.documentElement.dataset.winterEffects === 'on') this.disable();
            else this.enable();
        },
        refresh() {
            if (!isEnabled()) return;
            applyHeaderIcicles();
            applyFooterSnow();
            syncCanvasSize();
        },
        destroy,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})(window);

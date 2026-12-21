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
            rotSpeed: (-0.8 + Math.random() * 1.6),
            vy: isCrystal ? (55 + Math.random() * 45) : (40 + Math.random() * 35),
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
        if (!state.canvas || !state.ctx || !isEnabled() || document.hidden) {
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
        // Organic curved crystalline icicles with frost rim, 3D ice-blue/white gradient, and specular highlights
        // Deterministic layout across 1440px width: [centerX, halfWidth, length]
        const specs = [
            [22, 5.5, 14], [46, 4.0, 9], [84, 7.0, 22], [108, 4.2, 11], [142, 6.2, 17],
            [186, 4.5, 10], [218, 7.5, 24], [244, 5.0, 13], [286, 4.0, 8], [322, 6.5, 19],
            [364, 4.8, 12], [404, 7.8, 25], [430, 5.2, 14], [468, 4.0, 9], [506, 6.4, 18],
            [548, 4.6, 11], [588, 7.4, 23], [614, 4.8, 12], [656, 4.2, 9], [696, 8.0, 26],
            [724, 5.0, 13], [764, 4.4, 10], [802, 6.8, 20], [832, 4.6, 11], [872, 7.6, 24],
            [900, 4.8, 12], [942, 4.0, 8], [980, 6.6, 19], [1012, 4.5, 11], [1052, 7.5, 25],
            [1080, 5.2, 14], [1120, 4.2, 9], [1158, 6.5, 18], [1196, 4.6, 11], [1234, 7.6, 24],
            [1262, 5.0, 13], [1302, 4.2, 9], [1340, 6.8, 21], [1372, 4.6, 11], [1412, 6.2, 17]
        ];

        const iciclePaths = specs.map(([cx, hw, len]) => {
            const topY = 2.4;
            const lx = cx - hw;
            const rx = cx + hw;
            const tipY = topY + len;
            // Subtle organic neck/ripple using cubic Beziers + rounded droplet tip
            const midY1 = topY + len * 0.34;
            const midY2 = topY + len * 0.72;
            const w1 = hw * 0.58;
            const w2 = hw * 0.24;
            return `M${(lx - 2.2).toFixed(1)},0 L${(rx + 2.2).toFixed(1)},0 ` +
                `Q${(rx + 0.5).toFixed(1)},${topY.toFixed(1)} ${rx.toFixed(1)},${(topY + 1.2).toFixed(1)} ` +
                `C${(cx + w1 * 1.15).toFixed(1)},${midY1.toFixed(1)} ${(cx + w2 * 1.1).toFixed(1)},${midY2.toFixed(1)} ${(cx + 0.9).toFixed(1)},${(tipY - 1.4).toFixed(1)} ` +
                `Q${cx.toFixed(1)},${(tipY + 0.8).toFixed(1)} ${(cx - 0.9).toFixed(1)},${(tipY - 1.4).toFixed(1)} ` +
                `C${(cx - w2 * 1.1).toFixed(1)},${midY2.toFixed(1)} ${(cx - w1 * 1.15).toFixed(1)},${midY1.toFixed(1)} ${lx.toFixed(1)},${(topY + 1.2).toFixed(1)} ` +
                `Q${(lx - 0.5).toFixed(1)},${topY.toFixed(1)} ${(lx - 2.2).toFixed(1)},0 Z`;
        }).join(' ');

        const highlightPaths = specs
            .filter(([, , len]) => len >= 14)
            .map(([cx, hw, len]) => {
                const hx = cx - hw * 0.28;
                const y1 = 3.2;
                const y2 = 2.4 + len * 0.76;
                const dropR = len >= 22 ? `<circle cx="${cx.toFixed(1)}" cy="${(2.4 + len - 0.6).toFixed(1)}" r="1.05" fill="rgba(255,255,255,0.75)"/>` : '';
                return `<path d="M${hx.toFixed(1)},${y1.toFixed(1)} Q${(hx + hw * 0.12).toFixed(1)},${((y1 + y2) / 2).toFixed(1)} ${(cx - 0.2).toFixed(1)},${y2.toFixed(1)}" stroke="rgba(255,255,255,0.68)" stroke-width="${(hw * 0.22).toFixed(2)}" stroke-linecap="round" fill="none"/>${dropR}`;
            }).join('');

        return `
            <svg viewBox="0 0 1440 30" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <defs>
                    <linearGradient id="gu-icicle-grad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.90"/>
                        <stop offset="28%" stop-color="#e0f2fe" stop-opacity="0.72"/>
                        <stop offset="68%" stop-color="#bae6fd" stop-opacity="0.46"/>
                        <stop offset="100%" stop-color="#e2e8f0" stop-opacity="0.20"/>
                    </linearGradient>
                    <linearGradient id="gu-icicle-rim" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.88"/>
                        <stop offset="100%" stop-color="#e0f2fe" stop-opacity="0.25"/>
                    </linearGradient>
                </defs>
                <path fill="url(#gu-icicle-rim)" d="M0,0 L1440,0 L1440,2.8 C1260,3.8 1080,1.9 900,3.1 C720,4.0 540,2.0 360,3.2 C180,4.1 80,2.2 0,3.0 Z"/>
                <path fill="url(#gu-icicle-grad)" stroke="rgba(224,242,254,0.45)" stroke-width="0.45" d="${iciclePaths}"/>
                ${highlightPaths}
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

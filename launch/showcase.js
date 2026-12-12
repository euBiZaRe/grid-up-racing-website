/**
 * GRiD UP — Secret Livery Showcase Engine
 * Three.js WebGL Studio Stage + GSAP ScrollTrigger + 2.5D Interactive Tilt
 */
(function () {
    'use strict';

    const cfg = window.GRIDUP_LIVERY_CONFIG;
    if (!cfg) return;

    const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const carsList = Array.isArray(cfg.cars) ? cfg.cars : [];
    let activeCarId = carsList.length ? carsList[0].id : 'ferrari-296';

    function getCarById(carId) {
        return carsList.find(c => c.id === carId) || {
            id: 'ferrari-296',
            name: 'Ferrari 296 GT3',
            shortName: 'Ferrari 296',
            chassisLabel: 'Ferrari 296 GT3 · #64 GTD PRO',
            has360: true
        };
    }

    function getCarImageUrls(carId, entry) {
        if (carId === 'ferrari-296') {
            return {
                webp: entry.turntableFrames
                    ? `../assets/liveries/360/${entry.id}/${entry.turntableFrames[0]}.webp`
                    : entry.imageWebp,
                fallback: entry.imageFallback
            };
        }
        const carUrl = `../assets/liveries/cars/${carId}/${entry.id}.webp`;
        return { webp: carUrl, fallback: carUrl };
    }

    function renderCarSwitcherHtml() {
        if (!carsList.length) return '';
        return `
            <div class="car-switcher" role="group" aria-label="Switch car model">
                <span class="car-switcher-label">Chassis</span>
                ${carsList.map(car => `
                    <button type="button" class="car-pill${car.id === activeCarId ? ' is-active' : ''}" data-car-id="${car.id}">${car.shortName}</button>
                `).join('')}
            </div>
        `;
    }

    const allChapters = [
        { id: 'intro', sequence: 'INTRO', teamName: 'GRiD UP LAUNCH', accent: '#A66BDB', accentRgb: '166, 107, 219' },
        cfg.original,
        ...cfg.teams,
        { id: 'finale', sequence: 'FINALE', teamName: 'ONE TEAM', accent: '#A66BDB', accentRgb: '166, 107, 219' }
    ];

    /* ----------------------------------------------------------------------
       1. RENDER DYNAMIC LIVERY SECTIONS & FINAL FLEET LINEUP
       ---------------------------------------------------------------------- */
    const teamRoot = document.getElementById('team-liveries-root');
    if (teamRoot) {
        teamRoot.innerHTML = cfg.teams.map((team, index) => {
            const flipped = index % 2 === 1 ? ' is-flipped' : '';
            return `
                <section class="livery-section${flipped}" id="livery-${team.id}" data-chapter="${team.sequence}" data-label="${team.teamName}" data-accent="${team.accent}" data-rgb="${team.accentRgb}" style="--team-accent: ${team.accent}; --team-rgb: ${team.accentRgb};">
                    <div class="sc-container">
                        <div class="livery-grid">
                            <div class="livery-copy js-reveal-copy">
                                <div class="livery-seq-row">
                                    <span class="livery-seq-bar"></span>
                                    <span>${team.eyebrow}</span>
                                </div>
                                <h2 class="livery-title">${team.teamName}</h2>
                                <p class="livery-subtitle">${team.tagline}</p>
                                <p class="livery-desc">${team.description}</p>
                                <div class="livery-spec-strip">
                                    <span class="spec-chip">${team.chassis}</span>
                                    <span class="spec-swatch"><span class="spec-swatch-dot"></span>${team.accent}</span>
                                </div>
                            </div>
                            <div class="livery-stage-wrap js-reveal-car">
                                <div class="livery-stage" data-tilt-stage${team.turntableFrames ? ` data-turntable-team="${team.id}" data-turntable-frames='${JSON.stringify(team.turntableFrames)}'` : ''}>
                                    <div class="livery-floor-glow"></div>
                                    <picture class="livery-car-picture">
                                        <source srcset="${team.turntableFrames ? `../assets/liveries/360/${team.id}/${team.turntableFrames[0]}.webp` : team.imageWebp}" type="image/webp">
                                        <img src="${team.turntableFrames ? `../assets/liveries/360/${team.id}/${team.turntableFrames[0]}.webp` : team.imageFallback}" alt="${team.imageAlt}" class="livery-car-img" loading="lazy" decoding="async" width="1400" height="788" draggable="false">
                                    </picture>
                                </div>
                                <div class="stage-controls${team.turntableFrames ? ' has-turntable' : ''}">
                                    ${team.turntableFrames ? `
                                        <div class="turntable-nav">
                                            <button type="button" class="turntable-btn" data-spin="-1" aria-label="Rotate left">&#9664;</button>
                                            <span class="turntable-angle-pill" data-angle-label>360&deg; &middot; FRONT RIGHT</span>
                                            <button type="button" class="turntable-btn" data-spin="1" aria-label="Rotate right">&#9654;</button>
                                        </div>
                                        <div class="stage-right-actions">
                                            <span class="stage-hint">Drag to spin 360&deg;</span>
                                            <button type="button" class="stage-inspect-btn" aria-pressed="false">Inspect Detail</button>
                                        </div>
                                    ` : `
                                        <span class="stage-hint">Move pointer to tilt</span>
                                        <button type="button" class="stage-inspect-btn" aria-pressed="false">Inspect Detail</button>
                                    `}
                                </div>
                                ${renderCarSwitcherHtml()}
                            </div>
                        </div>
                    </div>
                </section>
            `;
        }).join('');
    }

    // Inject Car Switcher into Original & Finale sections
    const origStageWrap = document.querySelector('#livery-original .livery-stage-wrap');
    if (origStageWrap && carsList.length && !origStageWrap.querySelector('.car-switcher')) {
        origStageWrap.insertAdjacentHTML('beforeend', renderCarSwitcherHtml());
    }
    const finaleHeader = document.querySelector('#finale .finale-header');
    if (finaleHeader && carsList.length && !finaleHeader.querySelector('.car-switcher')) {
        finaleHeader.insertAdjacentHTML('beforeend', `<div style="display:flex;justify-content:center;margin-top:0.5rem;">${renderCarSwitcherHtml()}</div>`);
    }

    // Build Final Lineup Grid (Original + Teams)
    const lineupEntries = [cfg.original, ...cfg.teams];
    const lineupGrid = document.getElementById('finale-lineup-grid');
    const spotlightImg = document.getElementById('finale-spotlight-img');
    const spotlightWebp = document.getElementById('finale-spotlight-webp');
    const spotlightLabel = document.getElementById('finale-spotlight-label');
    const spotlightBox = document.getElementById('finale-spotlight');
    let activeSpotlightId = lineupEntries[0].id;

    function setFinaleSpotlight(entry) {
        if (!entry) return;
        activeSpotlightId = entry.id;
        const urls = getCarImageUrls(activeCarId, entry);
        const car = getCarById(activeCarId);
        if (spotlightWebp) spotlightWebp.srcset = urls.webp;
        if (spotlightImg) {
            spotlightImg.src = urls.fallback;
            spotlightImg.alt = `${car.name} — ${entry.teamName}`;
        }
        if (spotlightLabel) {
            spotlightLabel.textContent = `${entry.sequence} — ${entry.teamName} · ${car.shortName}`;
            spotlightLabel.style.color = entry.accent;
        }
        if (spotlightBox) {
            spotlightBox.style.setProperty('--sc-accent', entry.accent);
            spotlightBox.style.setProperty('--sc-accent-rgb', entry.accentRgb);
        }
        document.querySelectorAll('.finale-card').forEach(btn => {
            btn.classList.toggle('is-selected', btn.dataset.entryId === entry.id);
        });
    }

    if (lineupGrid) {
        lineupGrid.innerHTML = lineupEntries.map((entry, idx) => {
            const urls = getCarImageUrls(activeCarId, entry);
            return `
            <button type="button" class="finale-card${idx === 0 ? ' is-selected' : ''}" data-entry-id="${entry.id}" style="--card-accent: ${entry.accent};">
                <picture>
                    <source srcset="${urls.webp}" type="image/webp">
                    <img src="${urls.fallback}" alt="${entry.imageAlt}" loading="lazy" decoding="async">
                </picture>
                <div class="finale-card-seq">${entry.sequence}</div>
                <div class="finale-card-name">${entry.teamName}</div>
            </button>
        `;
        }).join('');

        lineupGrid.querySelectorAll('.finale-card').forEach(btn => {
            btn.addEventListener('click', () => {
                const match = lineupEntries.find(e => e.id === btn.dataset.entryId);
                if (match) setFinaleSpotlight(match);
            });
        });
        setFinaleSpotlight(lineupEntries[0]);
    }

    function setActiveCar(carId) {
        const car = getCarById(carId);
        activeCarId = car.id;

        document.querySelectorAll('.car-pill').forEach(pill => {
            pill.classList.toggle('is-active', pill.dataset.carId === activeCarId);
        });

        lineupEntries.forEach(entry => {
            const sec = document.getElementById(`livery-${entry.id}`);
            if (!sec) return;
            const urls = getCarImageUrls(activeCarId, entry);
            const chip = sec.querySelector('.spec-chip');
            if (chip) chip.textContent = car.chassisLabel;

            const stage = sec.querySelector('[data-tilt-stage]');
            const sourceEl = sec.querySelector('.livery-car-picture source');
            const imgEl = sec.querySelector('.livery-car-picture img');
            if (sourceEl) sourceEl.srcset = urls.webp;
            if (imgEl) {
                imgEl.src = urls.fallback;
                imgEl.alt = `${car.name} — ${entry.teamName}`;
            }

            if (stage) {
                const use360 = Boolean(entry.turntableFrames && car.has360);
                stage.dataset.turntableActive = use360 ? 'true' : 'false';
                const nav = sec.querySelector('.turntable-nav');
                const hint = sec.querySelector('.stage-hint');
                if (nav) nav.style.display = use360 ? 'inline-flex' : 'none';
                if (hint) hint.textContent = use360 ? 'Drag to spin 360°' : 'Move pointer to tilt';
                const angleLabel = sec.querySelector('[data-angle-label]');
                if (use360 && angleLabel) {
                    angleLabel.textContent = '360° · FRONT RIGHT';
                }
            }
        });

        if (lineupGrid) {
            lineupEntries.forEach(entry => {
                const card = lineupGrid.querySelector(`.finale-card[data-entry-id="${entry.id}"]`);
                if (!card) return;
                const urls = getCarImageUrls(activeCarId, entry);
                const srcEl = card.querySelector('source');
                const imgEl = card.querySelector('img');
                if (srcEl) srcEl.srcset = urls.webp;
                if (imgEl) {
                    imgEl.src = urls.fallback;
                    imgEl.alt = `${car.name} — ${entry.teamName}`;
                }
            });
        }

        const spotEntry = lineupEntries.find(e => e.id === activeSpotlightId) || lineupEntries[0];
        setFinaleSpotlight(spotEntry);
    }

    document.addEventListener('click', (e) => {
        const pill = e.target.closest('.car-pill');
        if (pill && pill.dataset.carId) {
            setActiveCar(pill.dataset.carId);
        }
    });

    // Chapter Rail Dots
    const rail = document.getElementById('chapter-rail');
    const sections = Array.from(document.querySelectorAll('[data-chapter]'));
    if (rail && sections.length) {
        rail.innerHTML = sections.map((sec, i) => `
            <button type="button" class="chapter-dot${i === 0 ? ' is-active' : ''}" data-target="#${sec.id}" aria-label="Jump to ${sec.dataset.label || sec.dataset.chapter}"></button>
        `).join('');
        rail.querySelectorAll('.chapter-dot').forEach(dot => {
            dot.addEventListener('click', () => {
                const target = document.querySelector(dot.dataset.target);
                if (target) target.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
            });
        });
    }

    const scrollCue = document.getElementById('hero-scroll-cue');
    if (scrollCue) {
        scrollCue.addEventListener('click', () => {
            const orig = document.getElementById('livery-original');
            if (orig) orig.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
        });
    }

    /* ----------------------------------------------------------------------
       2. INTERACTIVE 360° TURNTABLE, 2.5D PERSPECTIVE TILT & INSPECT ZOOM
       ---------------------------------------------------------------------- */
    const ANGLE_LABELS = {
        'front-right': 'FRONT RIGHT',
        'right': 'RIGHT PROFILE',
        'rear-right': 'REAR RIGHT',
        'rear': 'REAR',
        'rear-left': 'REAR LEFT',
        'left': 'LEFT PROFILE',
        'front-left': 'FRONT LEFT',
        'front': 'FRONT'
    };

    document.querySelectorAll('[data-tilt-stage]').forEach(stage => {
        const wrap = stage.closest('.livery-stage-wrap');
        const inspectBtn = wrap ? wrap.querySelector('.stage-inspect-btn') : null;
        const teamId = stage.dataset.turntableTeam;
        const frames = stage.dataset.turntableFrames ? JSON.parse(stage.dataset.turntableFrames) : null;

        if (inspectBtn) {
            inspectBtn.addEventListener('click', () => {
                const zoomed = stage.classList.toggle('is-zoomed');
                inspectBtn.classList.toggle('is-active', zoomed);
                inspectBtn.setAttribute('aria-pressed', zoomed ? 'true' : 'false');
                inspectBtn.textContent = zoomed ? 'Reset View' : 'Inspect Detail';
            });
        }

        // 360° Drag-to-Spin Turntable
        if (teamId && frames && frames.length > 1) {
            const pic = stage.querySelector('.livery-car-picture');
            const sourceEl = pic ? pic.querySelector('source') : null;
            const imgEl = pic ? pic.querySelector('img') : null;
            const angleLabel = wrap ? wrap.querySelector('[data-angle-label]') : null;
            let frameIdx = 0;
            let preloaded = false;

            function preloadFrames() {
                if (preloaded) return;
                preloaded = true;
                frames.forEach(slug => {
                    const pre = new Image();
                    pre.src = `../assets/liveries/360/${teamId}/${slug}.webp`;
                });
            }

            function setFrame(nextIdx) {
                frameIdx = ((nextIdx % frames.length) + frames.length) % frames.length;
                const slug = frames[frameIdx];
                const url = `../assets/liveries/360/${teamId}/${slug}.webp`;
                if (sourceEl) sourceEl.srcset = url;
                if (imgEl) imgEl.src = url;
                if (angleLabel) {
                    angleLabel.textContent = `360° · ${ANGLE_LABELS[slug] || slug.toUpperCase()}`;
                }
            }

            if (wrap) {
                wrap.querySelectorAll('[data-spin]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        preloadFrames();
                        setFrame(frameIdx + parseInt(btn.dataset.spin, 10));
                    });
                });
            }

            let dragging = false;
            let startX = 0;
            let accumX = 0;
            const STEP_PX = 38;

            stage.addEventListener('pointerenter', preloadFrames, { once: true });
            stage.addEventListener('pointerdown', (e) => {
                if (stage.dataset.turntableActive === 'false') return;
                if (e.button !== undefined && e.button !== 0) return;
                preloadFrames();
                dragging = true;
                startX = e.clientX;
                accumX = 0;
                stage.classList.add('is-dragging');
                try { stage.setPointerCapture(e.pointerId); } catch (_) {}
            });

            stage.addEventListener('pointermove', (e) => {
                if (stage.dataset.turntableActive === 'false') {
                    if (!prefersReducedMotion && e.pointerType !== 'touch') {
                        const rect = stage.getBoundingClientRect();
                        const nx = (e.clientX - rect.left) / rect.width - 0.5;
                        const ny = (e.clientY - rect.top) / rect.height - 0.5;
                        stage.style.transform = `rotateX(${(-ny * 5).toFixed(2)}deg) rotateY(${(nx * 9).toFixed(2)}deg)`;
                    }
                    return;
                }
                if (!dragging) return;
                const dx = e.clientX - startX;
                startX = e.clientX;
                accumX += dx;
                if (Math.abs(accumX) >= STEP_PX) {
                    const steps = Math.trunc(accumX / STEP_PX);
                    accumX -= steps * STEP_PX;
                    setFrame(frameIdx - steps);
                }
            });

            const stopDrag = (e) => {
                if (!dragging) return;
                dragging = false;
                stage.classList.remove('is-dragging');
                try { stage.releasePointerCapture(e.pointerId); } catch (_) {}
            };
            stage.addEventListener('pointerup', stopDrag);
            stage.addEventListener('pointercancel', stopDrag);
            return;
        }

        if (prefersReducedMotion) return;

        stage.addEventListener('pointermove', (e) => {
            if (e.pointerType === 'touch') return;
            const rect = stage.getBoundingClientRect();
            const nx = (e.clientX - rect.left) / rect.width - 0.5;
            const ny = (e.clientY - rect.top) / rect.height - 0.5;
            const rotY = nx * 9;
            const rotX = -ny * 5;
            stage.style.transform = `rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
        });

        stage.addEventListener('pointerleave', () => {
            stage.style.transform = 'rotateX(0deg) rotateY(0deg)';
        });
    });

    /* ----------------------------------------------------------------------
       3. ACTIVE CHAPTER & ACCENT THEME SYNC
       ---------------------------------------------------------------------- */
    const hudPill = document.getElementById('launch-chapter-pill');
    const progressBar = document.getElementById('scroll-progress-bar');
    let targetWebGLColor = { r: 166 / 255, g: 107 / 255, b: 219 / 255 };

    function setActiveChapter(sec) {
        if (!sec) return;
        const accent = sec.dataset.accent || '#A66BDB';
        const rgb = sec.dataset.rgb || '166, 107, 219';
        const chapter = sec.dataset.chapter || '';
        const label = sec.dataset.label || '';

        document.documentElement.style.setProperty('--sc-accent', accent);
        document.documentElement.style.setProperty('--sc-accent-rgb', rgb);

        if (hudPill) {
            hudPill.textContent = `${chapter} // ${label}`;
        }

        const parts = rgb.split(',').map(n => parseInt(n.trim(), 10) / 255);
        if (parts.length === 3 && parts.every(n => !isNaN(n))) {
            targetWebGLColor = { r: parts[0], g: parts[1], b: parts[2] };
        }

        if (rail) {
            rail.querySelectorAll('.chapter-dot').forEach(dot => {
                dot.classList.toggle('is-active', dot.dataset.target === `#${sec.id}`);
            });
        }
    }

    function updateProgressBar() {
        if (!progressBar) return;
        const scrollTop = window.scrollY || document.documentElement.scrollTop;
        const docH = document.documentElement.scrollHeight - window.innerHeight;
        const pct = docH > 0 ? Math.min(100, Math.max(0, (scrollTop / docH) * 100)) : 0;
        progressBar.style.width = `${pct.toFixed(2)}%`;
    }

    window.addEventListener('scroll', updateProgressBar, { passive: true });
    updateProgressBar();

    // IntersectionObserver fallback so chapter state always updates even without GSAP
    if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) setActiveChapter(entry.target);
            });
        }, { threshold: 0.45 });
        sections.forEach(s => io.observe(s));
    }

    /* ----------------------------------------------------------------------
       4. THREE.JS 3D STUDIO STAGE (HORIZON GRID + SPOTLIGHT PARTICLES)
       ---------------------------------------------------------------------- */
    function initThreeStudio() {
        const canvas = document.getElementById('studio-webgl');
        if (!canvas || typeof window.THREE === 'undefined') return;

        const THREE = window.THREE;
        let renderer;
        try {
            renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
        } catch (_) {
            return;
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(window.innerWidth, window.innerHeight);

        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x07080c, 0.045);

        const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 100);
        camera.position.set(0, 2.2, 9.5);
        camera.lookAt(0, 0.5, 0);

        // Subtle motorsport studio floor grid
        const gridColor = new THREE.Color(0xa66bdb);
        const grid = new THREE.GridHelper(48, 36, 0x2a2f42, 0x131622);
        grid.position.y = -1.6;
        grid.material.transparent = true;
        grid.material.opacity = 0.42;
        scene.add(grid);

        // 3D Floating Studio Particles
        const pCount = prefersReducedMotion ? 40 : 140;
        const pGeo = new THREE.BufferGeometry();
        const positions = new Float32Array(pCount * 3);
        for (let i = 0; i < pCount; i++) {
            positions[i * 3] = (Math.random() - 0.5) * 24;
            positions[i * 3 + 1] = Math.random() * 8 - 1.2;
            positions[i * 3 + 2] = (Math.random() - 0.5) * 18;
        }
        pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const pMat = new THREE.PointsMaterial({
            color: gridColor,
            size: 0.055,
            transparent: true,
            opacity: 0.55
        });
        const particles = new THREE.Points(pGeo, pMat);
        scene.add(particles);

        const currentColor = new THREE.Color(0xa66bdb);
        let pointerX = 0;
        let pointerY = 0;

        window.addEventListener('pointermove', (e) => {
            pointerX = (e.clientX / window.innerWidth - 0.5) * 0.6;
            pointerY = (e.clientY / window.innerHeight - 0.5) * 0.3;
        }, { passive: true });

        window.addEventListener('resize', () => {
            camera.aspect = window.innerWidth / window.innerHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(window.innerWidth, window.innerHeight);
        });

        const clock = new THREE.Clock();
        function animate() {
            requestAnimationFrame(animate);
            const t = clock.getElapsedTime();

            currentColor.r += (targetWebGLColor.r - currentColor.r) * 0.05;
            currentColor.g += (targetWebGLColor.g - currentColor.g) * 0.05;
            currentColor.b += (targetWebGLColor.b - currentColor.b) * 0.05;
            pMat.color.copy(currentColor);

            if (!prefersReducedMotion) {
                particles.rotation.y = t * 0.025;
                camera.position.x += (pointerX - camera.position.x) * 0.04;
                camera.position.y += ((2.2 - pointerY) - camera.position.y) * 0.04;
                camera.lookAt(0, 0.4, 0);
            }
            renderer.render(scene, camera);
        }
        animate();
    }
    initThreeStudio();

    /* ----------------------------------------------------------------------
       5. GSAP + SCROLLTRIGGER CHOREOGRAPHY
       ---------------------------------------------------------------------- */
    function initScrollAnimations() {
        if (prefersReducedMotion || typeof window.gsap === 'undefined') return;
        const gsap = window.gsap;
        if (typeof window.ScrollTrigger !== 'undefined') {
            gsap.registerPlugin(window.ScrollTrigger);
        }

        // Intro entrance
        gsap.from('.js-intro-stagger', {
            y: 28,
            opacity: 0,
            duration: 0.9,
            stagger: 0.14,
            ease: 'power3.out',
            clearProps: 'transform,opacity'
        });

        if (typeof window.ScrollTrigger === 'undefined') return;

        // Reveal each livery section smoothly (never leave sections at/above current scroll hidden)
        document.querySelectorAll('.livery-section').forEach(section => {
            const copy = section.querySelector('.js-reveal-copy');
            const car = section.querySelector('.js-reveal-car');
            const isFlipped = section.classList.contains('is-flipped');
            const rect = section.getBoundingClientRect();
            const alreadyInOrAboveView = rect.top < window.innerHeight * 0.92;

            if (alreadyInOrAboveView) {
                setActiveChapter(section);
                return;
            }

            if (copy) {
                gsap.from(copy.children, {
                    y: 24,
                    opacity: 0,
                    duration: 0.7,
                    stagger: 0.08,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity',
                    scrollTrigger: {
                        trigger: section,
                        start: 'top 85%',
                        once: true
                    }
                });
            }

            if (car) {
                gsap.from(car, {
                    x: section.classList.contains('livery-section--original') ? 0 : (isFlipped ? -48 : 48),
                    y: section.classList.contains('livery-section--original') ? 30 : 14,
                    opacity: 0,
                    scale: 0.97,
                    duration: 0.9,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity',
                    scrollTrigger: {
                        trigger: section,
                        start: 'top 85%',
                        once: true
                    }
                });
            }
        });

        // Finale reveal
        const finaleEl = document.querySelector('.finale-section');
        if (finaleEl && finaleEl.getBoundingClientRect().top >= window.innerHeight * 0.92) {
            gsap.from('.js-finale-stagger', {
                y: 24,
                opacity: 0,
                duration: 0.8,
                stagger: 0.1,
                ease: 'power3.out',
                clearProps: 'transform,opacity',
                scrollTrigger: {
                    trigger: '.finale-section',
                    start: 'top 85%',
                    once: true
                }
            });
        }

        if (typeof window.ScrollTrigger !== 'undefined') {
            window.ScrollTrigger.refresh();
        }
    }

    function scrollToInitialTarget() {
        const params = new URLSearchParams(window.location.search);
        const chapterParam = params.get('chapter') || params.get('section');
        const targetSelector = chapterParam
            ? '#' + chapterParam.replace(/^#/, '')
            : window.location.hash;

        if (!targetSelector || targetSelector === '#') return;
        const targetEl = document.querySelector(targetSelector);
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
    }

    function bootScrollExperience() {
        scrollToInitialTarget();
        initScrollAnimations();
        if (window.ScrollTrigger) {
            window.ScrollTrigger.refresh();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootScrollExperience);
    } else {
        bootScrollExperience();
    }
})();

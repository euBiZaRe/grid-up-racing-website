import os
import re

ROOT_DIR = r"f:\Grid Up\Website"
EVENTS_DIR = os.path.join(ROOT_DIR, "events")

# Files to convert
TARGETS = [
    "firecracker-400.html",
    "spa-24hr.html",
    "brickyard-400.html",
    "road-america-6h.html",
    "suzuka-1000km.html",
    "petit-le-mans.html",
    "bathurst-1000.html",
    "indy-8h.html"
]

def extract_stat(content, label):
    pattern = rf"<li><strong>{label}:?</strong>\s*(.*?)</li>"
    match = re.search(pattern, content, re.IGNORECASE)
    return match.group(1).strip() if match else "TBD"

def convert_page(filename):
    filepath = os.path.join(EVENTS_DIR, filename)
    if not os.path.exists(filepath):
        print(f"File not found: {filename}")
        return
    
    with open(filepath, "r", encoding="utf-8") as f:
        content = f.read()

    # Skip if already converted
    if 'class="event-grid"' in content:
        print(f"Skipping {filename} (already converted)")
        return

    # Extract info
    title_match = re.search(r"<title>(.*?) \| GRiD UP Sim Racing</title>", content)
    title = title_match.group(1) if title_match else filename.replace(".html", "").replace("-", " ").title()
    
    date_match = re.search(r'<p class="reveal">(.*?) \| (.*?)</p>', content)
    track = date_match.group(1).strip() if date_match else "iRacing"
    date_str = date_match.group(2).strip() if date_match else "2026"
    
    classes = extract_stat(content, "Car Class")
    if classes == "TBD":
         classes = extract_stat(content, "Car Classes")
         
    duration = extract_stat(content, "Duration")
    
    # Overview (try to find a paragraph that isn't stats)
    overview = f"Join GRiD UP Sim Racing for the {title} at {track}. High-stakes competition on the iRacing platform."
    
    # Extract existing lineup content
    lineup_match = re.search(r'<!-- LINEUP_START -->(.*?)<!-- LINEUP_END -->', content, re.DOTALL)
    lineup_content = lineup_match.group(1).strip() if lineup_match else """
                        <div class="lineup-item">
                            <span style="color: var(--primary); font-weight: 600;">GRiD UP Sim Racing</span><br>
                            <span style="font-size: 0.9rem; color: var(--text-muted);">TBD</span>
                        </div>"""

    # New structure
    new_template = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{title} | GRiD UP Sim Racing</title>
    <link rel="stylesheet" href="../style.css">
</head>
<body class="event-detail-page">
    <nav id="navbar" class="scrolled">
        <div class="container nav-content">
            <div class="nav-identity">
                <a href="../index.html" class="logo-brand">
                    <img src="../assets/G_2.png" decoding="async" width="36" height="36" alt="GRiD UP" class="brand-crest-img" style="height: 36px; width: auto; vertical-align: middle;">
                    <div class="brand-text-wrap">
                        <div class="brand-title"><span class="brand-white">GRID</span> <span class="brand-purple">UP</span></div>
                        <div class="brand-sub">SIM RACING</div>
                    </div>
                </a>
                
                <div class="nav-squad-status">
                    <span class="status-beacon-dot"></span>
                    <span class="status-beacon-text">iRACING SPECIAL EVENTS // ACTIVE</span>
                </div>
            </div>

            <div class="menu-toggle" aria-label="Toggle navigation">
                <span></span>
                <span></span>
                <span></span>
            </div>

            <!-- Precision Broadcast Navbar Links -->
            <ul class="nav-links">
                <li><a href="../index.html">HOME</a></li>
                <li><a href="../events.html" class="active">CALENDAR</a></li>
                <li><a href="../roster.html">DRIVERS</a></li>
                <li><a href="../trophy-room.html">TROPHY ROOM</a></li>
                <li><a href="../reports.html">REPORTS</a></li>
                <li><a href="../team-app.html">APPLY</a></li>
            </ul>

            <div class="nav-actions">
                <a href="../login.html" id="login-link" class="btn-nav-login" title="Driver Portal">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                    <span>DRIVER LOGIN</span>
                </a>
                <a href="../results.html" class="btn-nav-join" title="Official Results">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path><path d="M4 22h16"></path><path d="M10 14.66V17c0 .55-.45 1-1 1H7v2h10v-2h-2c-.55 0-1-.45-1-1v-2.34c3.27-.64 5-3.08 5-6.66V4H5v4c0 3.58 1.73 6.02 5 6.66z"></path></svg>
                    <span>RECENT RESULTS</span>
                </a>
            </div>
        </div>
    </nav>

    <header class="hero hero-small">
        <img src="../assets/hero.png" alt="{title}" class="hero-img" style="opacity: 0.3;">
        <div class="hero-overlay"></div>
        <div class="hero-content">
            <h1 class="glow-text">{title}</h1>
            <p style="color: var(--primary); font-weight: 600; text-transform: uppercase; letter-spacing: 2px;">{date_str}</p>
        </div>
    </header>

    <main class="container event-details">
        <a href="../index.html" class="back-btn">← Back to Home</a>
        
        <div class="event-grid">
            <div class="event-main">
                <section class="event-section">
                    <h2>Event Overview</h2>
                    <p>{overview}</p>
                </section>

                <section class="event-section">
                    <h2>Track Information</h2>
                    <div class="glass sidebar-card">
                        <h3>{track}</h3>
                        <p>Experience the thrill of racing at one of iRacing's premier venues. Precision, consistency, and strategy are key to success at {track}.</p>
                    </div>
                </section>
            </div>

            <aside class="event-sidebar">
                <div class="glass sidebar-card">
                    <h3>Race Format</h3>
                    <ul style="list-style: none; margin-top: 1rem;">
                        <li style="margin-bottom: 0.5rem;"><strong style="color: var(--primary);">Type:</strong> Team Event</li>
                        <li style="margin-bottom: 0.5rem;"><strong style="color: var(--primary);">Distance:</strong> {duration}</li>
                        <li style="margin-bottom: 0.5rem;"><strong style="color: var(--primary);">Classes:</strong> {classes}</li>
                    </ul>
                </div>

                <div class="glass sidebar-card">
                    <h3>Confirmed Lineup</h3>
                    <div id="confirmed-lineup">
                        <!-- LINEUP_START -->
                        {lineup_content}
                        <!-- LINEUP_END -->
                    </div>
                </div>

                <div class="glass sidebar-card" style="border-color: var(--secondary);">
                    <h3>Join the Team</h3>
                    <p style="margin-bottom: 1.5rem;">Interested in racing this event with GRiD UP? Join our Discord to register.</p>
                    <a href="https://discord.gg/gridup" class="btn" style="width: 100%; text-align: center;">Join Discord</a>
                </div>
            </aside>
        </div>
    </main>

    <section id="upcoming" class="section reveal">
        <div class="container">
            <h2 style="color: var(--primary); margin-bottom: 2rem; text-align: center;">Upcoming Races</h2>
            
            <div class="carousel-wrapper">
                <div class="carousel-nav">
                    <button class="carousel-btn prev-btn">←</button>
                    <button class="carousel-btn next-btn">→</button>
                </div>
                <div class="upcoming-races-container">
                    <div class="carousel-track">
                        <a href="imsa-classic-500.html" class="race-tile tile-blue">
                            <h3>IMSA CLASSIC 500</h3>
                            <div class="race-meta">Laguna Seca | April 10-11</div>
                        </a>
                        <a href="nurburgring-24h.html" class="race-tile tile-pink">
                            <h3>NÜRBURGRING 24H</h3>
                            <div class="race-meta">Nürburgring | May 1-3</div>
                        </a>
                        <a href="indy-500.html" class="race-tile tile-green">
                            <h3>INDY 500</h3>
                            <div class="race-meta">Indianapolis | May 5-18</div>
                        </a>
                        <a href="world-600.html" class="race-tile tile-blue">
                            <h3>WORLD 600</h3>
                            <div class="race-meta">Charlotte | May 20-25</div>
                        </a>
                        <a href="thruxton-4h.html" class="race-tile tile-pink">
                            <h3>4 HOURS AT THRUXTON</h3>
                            <div class="race-meta">Thruxton | May 29-31</div>
                        </a>
                        <a href="watkins-glen-6h.html" class="race-tile tile-green">
                            <h3>WATKINS GLEN 6H</h3>
                            <div class="race-meta">Watkins Glen | June 19-21</div>
                        </a>
                        <a href="firecracker-400.html" class="race-tile tile-blue">
                            <h3>FIRECRACKER 400</h3>
                            <div class="race-meta">Daytona | June 30 - July 6</div>
                        </a>
                        <a href="spa-24hr.html" class="race-tile tile-pink">
                            <h3>SPA 24HR</h3>
                            <div class="race-meta">Spa | July 10-12</div>
                        </a>
                        <a href="brickyard-400.html" class="race-tile tile-green">
                            <h3>BRICKYARD 400</h3>
                            <div class="race-meta">Indianapolis | July 22-27</div>
                        </a>
                        <a href="road-america-6h.html" class="race-tile tile-blue">
                            <h3>ROAD AMERICA 6H</h3>
                            <div class="race-meta">Road America | July 24-26</div>
                        </a>
                        <a href="suzuka-1000km.html" class="race-tile tile-pink">
                            <h3>SUZUKA 1000KM</h3>
                            <div class="race-meta">Suzuka | Sept 10-15</div>
                        </a>
                        <a href="petit-le-mans.html" class="race-tile tile-green">
                            <h3>PETIT LE MANS</h3>
                            <div class="race-meta">Road Atlanta | Sept 25-27</div>
                        </a>
                        <a href="bathurst-1000.html" class="race-tile tile-blue">
                            <h3>BATHURST 1000</h3>
                            <div class="race-meta">Mount Panorama | Oct 2-4</div>
                        </a>
                        <a href="indy-8h.html" class="race-tile tile-pink">
                            <h3>INDY 8H</h3>
                            <div class="race-meta">Indianapolis | Oct 16-18</div>
                        </a>
                    </div>
                </div>
            </div>

            <div style="text-align: center; margin-top: 2rem;">
                <a href="../events.html" class="btn btn-outline" style="padding: 0.6rem 1.2rem; font-size: 0.9rem;">View All Events</a>
            </div>
        </div>
    </section>

    <footer>
        <p>&copy; 2026 GRiD UP Sim Racing. Not affiliated with iRacing.com</p>
    </footer>

    <script src="https://www.gstatic.com/firebasejs/9.6.10/firebase-app-compat.js"></script>
    <script src="https://www.gstatic.com/firebasejs/9.6.10/firebase-auth-compat.js"></script>
    <script src="https://www.gstatic.com/firebasejs/9.6.10/firebase-firestore-compat.js"></script>
    <script src="../script.js"></script>
    <script src="../js/auth.js"></script>
    <script>
        window.addEventListener('load', () => {{
            if (typeof loadRaceLineup === 'function') {{
                loadRaceLineup('{filename.replace(".html", "")}');
            }}
        }});
    </script>
</body>
</html>"""

    with open(filepath, "w", encoding="utf-8") as f:
        f.write(new_template)
    print(f"Standardized {filename}")

if __name__ == "__main__":
    for t in TARGETS:
        convert_page(t)

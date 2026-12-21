// A small push-gossip simulation drawn behind the page.
// Every node that hears a message for the first time forwards it to FANOUT
// peers: mostly nearby ones, sometimes a long-range one (a small world).
// A few nodes are crashed and drop everything. The numbers shown are real.
//
// The first message leaves from the logo. Wherever a message passes, the
// halftone portrait lights up for a moment, as if it were part of the network.
// The logo and the photo send messages when clicked; Space sends one too.

(() => {
    const FANOUT = 3;
    const LONG_LINK = 0.03;      // chance a forward goes to a random far peer
    const CRASHED = 0.02;        // share of nodes that are down
    const SPEED = 0.32;          // px per ms on the wire
    const PROCESSING = [25, 70]; // ms a node takes before forwarding
    const SWELL = 2.6;           // px of vertical swell
    const TRAIL = 700;           // ms a delivered packet's trace stays visible
    const FLASH = 1600;          // ms a portrait dot takes to cool back to paper

    const canvas = document.getElementById('field');
    const ctx = canvas.getContext('2d');
    const statusEl = document.getElementById('status');
    const detailEl = document.getElementById('detail');
    const readout = document.querySelector('.readout');
    const button = document.getElementById('broadcast');
    const mark = document.querySelector('.mark');
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

    // Colours come from the stylesheet so the canvas always matches the page.
    const COLOR = {};
    function readColors() {
        const css = getComputedStyle(document.documentElement);
        COLOR.rest = css.getPropertyValue('--wash-rgb').trim();
        COLOR.paper = css.getPropertyValue('--paper-rgb').trim();
        COLOR.accent = css.getPropertyValue('--accent-rgb').trim();
    }

    let W = 0, H = 0, dpr = 1, spacing = 36;
    let nodes = [];
    let grid = new Map();
    let masks = [];
    let packets = [];
    const messages = new Map();
    let latest = null;           // the message the readout talks about
    let nextId = 1;
    let frame = 0;
    let ring = null;             // the ring that leaves the logo or the photo when it sends

    const fmt = new Intl.NumberFormat('en');
    const rand = (a, b) => a + Math.random() * (b - a);
    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    // --- Network ----------------------------------------------------------

    function build() {
        readColors();
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        spacing = W < 640 ? 30 : 36;
        const cols = Math.ceil(W / spacing) + 1;
        const rows = Math.ceil(H / spacing) + 1;
        grid = new Map();
        nodes = [];

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const n = {
                    id: nodes.length,
                    x: (c + 0.5) * spacing + rand(-0.3, 0.3) * spacing,
                    y: (r + 0.5) * spacing + rand(-0.3, 0.3) * spacing,
                    down: Math.random() < CRASHED,
                    heard: -1,          // when the latest message arrived, -1 if never
                    seen: new Set(),    // ids of messages this node already has
                    peers: [],
                    dy: 0,
                };
                nodes.push(n);
                grid.set(`${c},${r}`, n);
            }
        }

        // Peers: everyone within ~1.7 lattice steps.
        const reach = spacing * 1.7;
        for (const n of nodes) {
            for (const m of around(n.x, n.y, 2)) {
                if (m !== n && Math.hypot(m.x - n.x, m.y - n.y) < reach) n.peers.push(m);
            }
        }

        packets = [];
        messages.clear();
        latest = null;
        measureMasks();
        describeIdle();
    }

    function* around(x, y, span) {
        const c = Math.floor(x / spacing), r = Math.floor(y / spacing);
        for (let dc = -span; dc <= span; dc++) {
            for (let dr = -span; dr <= span; dr++) {
                const m = grid.get(`${c + dc},${r + dr}`);
                if (m) yield m;
            }
        }
    }

    function measureMasks() {
        masks = [...document.querySelectorAll('[data-mask]')].map((el) => {
            const b = el.getBoundingClientRect();
            return { x0: b.left - 14, y0: b.top - 14, x1: b.right + 14, y1: b.bottom + 14 };
        });
        layoutPortrait();
    }

    // --- Gossip -----------------------------------------------------------

    function send(from, to, at, msg, hop) {
        const d = Math.hypot(to.x - from.x, to.y - from.y);
        // Far peers sit behind a fast overlay link, so their latency does not grow with distance.
        const long = d > spacing * 2;
        const delay = long ? rand(260, 420) : d / SPEED * rand(0.85, 1.25);
        packets.push({ a: from, b: to, t0: at, t1: at + delay, msg, hop, long });
        msg.pending++;
        msg.sent++;
    }

    function receive(n, at, msg, hop) {
        if (n.down || n.seen.has(msg.id)) return;
        n.seen.add(msg.id);
        n.heard = at;
        msg.reached++;
        msg.last = Math.max(msg.last, at);
        msg.depth = Math.max(msg.depth, hop);

        const out = at + rand(...PROCESSING);
        const candidates = n.peers.slice();
        for (let i = 0; i < FANOUT; i++) {
            let peer;
            if (Math.random() < LONG_LINK || candidates.length === 0) {
                peer = nodes[(Math.random() * nodes.length) | 0];
            } else {
                peer = candidates.splice((Math.random() * candidates.length) | 0, 1)[0];
            }
            if (peer !== n) send(n, peer, out, msg, hop + 1);
        }
    }

    // Messages can overlap: a new click does not cancel the one still spreading.
    function broadcast(origin) {
        if (!nodes.length) return;
        if (!origin || origin.down) {
            const alive = nodes.filter((n) => !n.down);
            origin = alive[(Math.random() * alive.length) | 0];
        }
        const now = performance.now();
        forgetOldMessages(now);
        const msg = {
            id: nextId++, start: now, last: now, reached: 0, depth: 0, sent: 0, pending: 0,
            alive: nodes.filter((n) => !n.down).length,
        };
        messages.set(msg.id, msg);
        latest = msg;
        receive(origin, now, msg, 0);
        wake();
    }

    function forgetOldMessages(now) {
        for (const [id, m] of messages) {
            if (m.finished && now - m.last > 15000 && m !== latest) {
                messages.delete(id);
                for (const n of nodes) n.seen.delete(id);
            }
        }
    }

    function step(now) {
        for (const p of packets) {
            if (p.done || p.t1 > now) continue;
            p.done = true;
            p.msg.pending--;
            receive(p.b, p.t1, p.msg, p.hop);
        }
        packets = packets.filter((p) => !p.done || now - p.t1 < TRAIL);

        for (const m of messages.values()) {
            if (!m.finished && m.pending === 0) {
                m.finished = true;
                if (m === latest) describe(m);
            }
        }
        if (latest && !latest.finished && now - (latest.told || 0) > 120) {
            latest.told = now;
            describe(latest);
        }
    }

    // --- Readout --------------------------------------------------------------

    // One short line, always visible; the detail opens on hover, focus or tap.
    const AGAIN = 'Click anywhere, or press Space, to send another.';

    function say(short, detail) {
        statusEl.textContent = short;
        detailEl.textContent = detail;
    }

    function describeIdle() {
        const down = nodes.filter((n) => n.down).length;
        say(`A gossip network of ${fmt.format(nodes.length)} nodes.`,
            `${down} of them are down (crossed out). Click anywhere, or press Space, to broadcast.`);
    }

    function describe(m) {
        const down = nodes.length - m.alive;
        // While gossiping, screen readers wait for the result instead of hearing every count.
        statusEl.setAttribute('aria-busy', String(!m.finished));
        if (!m.finished) {
            say(`Gossiping: ${m.reached === 1 ? '1 node has' : `${fmt.format(m.reached)} nodes have`} it.`,
                `Out of ${fmt.format(m.alive)} live nodes; ${down} are down. ${AGAIN}`);
            return;
        }
        const secs = ((m.last - m.start) / 1000).toFixed(1);
        const who = m.reached === m.alive ? 'every live node' : `${fmt.format(m.reached)} nodes`;
        say(`Reached ${who} in ${secs} s.`,
            `${fmt.format(m.reached)} of ${fmt.format(m.alive)} live nodes, in ${m.depth} hops and ` +
            `${fmt.format(m.sent)} messages. ${down} crossed-out nodes are down. ${AGAIN}`);
    }

    // --- Portrait ---------------------------------------------------------------

    // The photo is redrawn as a dot screen. Each dot listens to the node beneath it:
    // when a message arrives there, the dot lights up and cools back to paper.
    const portrait = { figure: document.querySelector('.portrait'), dots: [], ready: false };

    function preparePortrait() {
        const { figure } = portrait;
        const img = figure && figure.querySelector('img');
        if (!img) return;
        const paint = () => {
            const size = figure.clientWidth || 112;
            const cells = Math.round(size / 3.7);
            const sample = document.createElement('canvas');
            sample.width = sample.height = cells;
            const sc = sample.getContext('2d');
            sc.drawImage(img, 0, 8, 132, 132, 0, 0, cells, cells);  // crop to favour the face
            const px = sc.getImageData(0, 0, cells, cells).data;
            const step = size / cells;
            portrait.size = size;
            portrait.dots = [];
            for (let y = 0; y < cells; y++) {
                for (let x = 0; x < cells; x++) {
                    const i = (y * cells + x) * 4;
                    const lum = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
                    const r = (step / 2) * Math.sqrt(clamp01((lum - 0.18) / 0.62)) * 0.92;
                    if (r < 0.45) continue;
                    portrait.dots.push({ x: x * step + step / 2, y: y * step + step / 2, r, flashAt: -1e9 });
                }
            }
            const out = document.createElement('canvas');
            out.width = out.height = Math.round(size * dpr);
            portrait.ctx = out.getContext('2d');
            portrait.ctx.scale(dpr, dpr);
            figure.querySelector('canvas')?.remove();
            figure.appendChild(out);
            figure.classList.add('halftone');
            portrait.ready = true;
            portrait.lit = true;
            layoutPortrait();
            drawPortrait(performance.now());
        };
        if (img.complete) paint(); else img.addEventListener('load', paint, { once: true });
    }

    function layoutPortrait() {
        if (!portrait.ready || !nodes.length) return;
        const b = portrait.figure.getBoundingClientRect();
        for (const d of portrait.dots) {
            const x = b.left + d.x, y = b.top + d.y;
            let best = null, bestD = Infinity;
            for (const n of around(x, y, 1)) {
                const dist = Math.hypot(n.x - x, n.y - y);
                if (!n.down && dist < bestD) { best = n; bestD = dist; }
            }
            d.node = best;
            d.lag = bestD / SPEED;   // the last few pixels from the node to the dot
        }
    }

    // Redraws only while some dot is lit, so a quiet page costs nothing here.
    function drawPortrait(now) {
        if (!portrait.ready) return;
        let lit = false;
        for (const d of portrait.dots) {
            const n = d.node;
            if (n && n.heard >= 0 && n.heard + d.lag > d.flashAt + 400) d.flashAt = n.heard + d.lag;
            if (now >= d.flashAt && now - d.flashAt < FLASH) lit = true;
        }
        if (!lit && !portrait.lit) return;
        portrait.lit = lit;
        const o = portrait.ctx;
        o.clearRect(0, 0, portrait.size, portrait.size);
        for (const d of portrait.dots) {
            const glow = now < d.flashAt ? 1 : clamp01((now - d.flashAt) / FLASH);
            o.fillStyle = `rgb(${mix(COLOR.accent, COLOR.paper, glow)})`;
            o.beginPath();
            o.arc(d.x, d.y, d.r, 0, Math.PI * 2);
            o.fill();
        }
    }

    // --- Drawing ----------------------------------------------------------------

    function swell(n, t) {
        if (reduceMotion.matches) return 0;
        return SWELL * (Math.sin(n.x * 0.006 + n.y * 0.004 - t * 0.0009) +
            0.5 * Math.sin(n.x * 0.013 - n.y * 0.002 - t * 0.0014));
    }

    function draw(now) {
        ctx.clearRect(0, 0, W, H);
        for (const n of nodes) n.dy = swell(n, now);

        // Messages on the wire: a short accent-coloured streak; after arrival, a fading trace.
        ctx.lineCap = 'round';
        for (const p of packets) {
            if (now < p.t0) continue;
            const ax = p.a.x, ay = p.a.y + p.a.dy, bx = p.b.x, by = p.b.y + p.b.dy;
            if (p.long) {
                // Overlay hops: a hairline that comes and goes, no streak.
                const life = p.done ? 1 - (now - p.t1) / TRAIL : Math.min(1, (now - p.t0) / 200);
                line(ax, ay, bx, by, `rgba(${COLOR.paper}, ${0.09 * life})`, 1);
            } else if (!p.done) {
                const len = Math.hypot(bx - ax, by - ay) || 1;
                const k = (now - p.t0) / (p.t1 - p.t0);
                const k0 = Math.max(0, k - 16 / len);
                line(ax + (bx - ax) * k0, ay + (by - ay) * k0, ax + (bx - ax) * k, ay + (by - ay) * k, `rgba(${COLOR.accent}, .9)`, 1.4);
            } else {
                line(ax, ay, bx, by, `rgba(${COLOR.paper}, ${0.22 * (1 - (now - p.t1) / TRAIL)})`, 1);
            }
        }

        // Nodes: resting "+", crashed "×", informed dot that cools from the accent colour to paper.
        for (const n of nodes) {
            const x = n.x, y = n.y + n.dy;
            if (n.down) {
                ctx.strokeStyle = `rgba(${COLOR.rest}, 0.55)`;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x - 2.5, y - 2.5); ctx.lineTo(x + 2.5, y + 2.5);
                ctx.moveTo(x + 2.5, y - 2.5); ctx.lineTo(x - 2.5, y + 2.5);
                ctx.stroke();
            } else if (n.heard >= 0 && now >= n.heard) {
                const age = Math.min(1, (now - n.heard) / 1400);
                ctx.fillStyle = age < 1
                    ? `rgba(${mix(COLOR.accent, COLOR.paper, age)}, ${1 - 0.3 * age})`
                    : `rgba(${COLOR.paper}, 0.7)`;
                ctx.beginPath();
                ctx.arc(x, y, 3.4 - 1.8 * age, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.strokeStyle = `rgba(${COLOR.rest}, 0.45)`;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x - 2.5, y); ctx.lineTo(x + 2.5, y);
                ctx.moveTo(x, y - 2.5); ctx.lineTo(x, y + 2.5);
                ctx.stroke();
            }
        }

        // The logo or photo sending: one ring that widens and fades.
        if (ring) {
            const k = Math.max(0, (now - ring.t) / 900);
            if (k >= 1) {
                ring = null;
            } else {
                ctx.strokeStyle = `rgba(${COLOR.accent}, ${0.6 * (1 - k)})`;
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.arc(ring.x, ring.y, ring.from + ring.grow * (1 - (1 - k) ** 2), 0, Math.PI * 2);
                ctx.stroke();
            }
        }
    }

    function line(x0, y0, x1, y1, style, width) {
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
    }

    // Let the type sit on a quieter patch: erase most of what was drawn under it.
    function quietUnderText() {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0, 0, 0, .78)';
        for (const m of masks) ctx.fillRect(m.x0, m.y0, m.x1 - m.x0, m.y1 - m.y0);
        ctx.restore();
    }

    function mix(a, b, t) {
        const pa = a.split(',').map(Number), pb = b.split(',').map(Number);
        return pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(',');
    }

    // --- Loop -------------------------------------------------------------------

    function tick(now) {
        frame = 0;
        step(now);
        draw(now);
        quietUnderText();
        drawPortrait(now);
        const busy = packets.length || (latest && now - latest.last < FLASH + 600) || ring;
        // With reduced motion there is no swell, so only animate while something is happening.
        if (!reduceMotion.matches || busy) wake();
    }

    function wake() {
        if (!frame) frame = requestAnimationFrame(tick);
    }

    function nearest(x, y) {
        let best = null, bestD = Infinity;
        for (const n of nodes) {
            const d = (n.x - x) ** 2 + (n.y + n.dy - y) ** 2;
            if (d < bestD && !n.down) { best = n; bestD = d; }
        }
        return best;
    }

    // --- Input ------------------------------------------------------------------

    canvas.addEventListener('pointerdown', (e) => {
        readout.classList.remove('open');
        broadcast(nearest(e.clientX, e.clientY));
    });

    // On touch screens there is no hover: a tap on the readout opens and closes the detail.
    readout.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        readout.classList.toggle('open');
    });
    // The readout grows when it opens; keep the field quiet underneath it.
    readout.addEventListener('transitionend', measureMasks);
    button.addEventListener('click', () => broadcast(null));

    // The logo is the source: it pulses, a ring opens, and the message starts there.
    function sendFromLogo() {
        if (!mark) return broadcast(null);
        const b = mark.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        mark.classList.remove('pulse');
        void mark.getBoundingClientRect();  // restart the CSS animation
        mark.classList.add('pulse');
        ring = { x, y, t: performance.now(), from: 18, grow: 70 };
        broadcast(nearest(x, y));
    }

    // The photo sends too: it lights up all at once, and the wave leaves from your face.
    function sendFromPhoto() {
        const figure = portrait.figure;
        if (!figure) return broadcast(null);
        const b = figure.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        const now = performance.now();
        for (const d of portrait.dots) d.flashAt = now;
        portrait.lit = true;
        ring = { x, y, t: now, from: b.width * 0.55, grow: 90 };
        broadcast(nearest(x, y));
    }

    if (portrait.figure) {
        portrait.figure.addEventListener('click', (e) => {
            sendFromPhoto();
            if (e.detail) portrait.figure.blur();
        });
        portrait.figure.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sendFromPhoto(); }
        });
    }

    // Space sends one from a random node, unless a link or button has the focus.
    document.addEventListener('keydown', (e) => {
        if (e.key !== ' ' || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
        const el = document.activeElement;
        if (el && el !== document.body && el !== document.documentElement) return;
        e.preventDefault();
        broadcast(null);
    });

    if (mark) {
        mark.addEventListener('click', (e) => {
            sendFromLogo();
            if (e.detail) mark.blur();   // a mouse click should not leave a focus ring behind
        });
        mark.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sendFromLogo(); }
        });
    }

    let resizeTimer;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { build(); preparePortrait(); wake(); }, 150);
    });
    window.addEventListener('scroll', measureMasks, { passive: true });
    reduceMotion.addEventListener('change', wake);

    build();
    preparePortrait();
    // Re-measure once the web font has settled the text boxes.
    document.fonts && document.fonts.ready.then(measureMasks);

    // For whoever opens the developer tools.
    window.gossip = () => { broadcast(null); return 'Sent. Watch the page.'; };
    console.log(
        '%cHi, fellow dev 👋%c\n\nThe dots behind this page run a real push-gossip protocol: each node ' +
        'forwards a message to 3 peers, about 2 in 100 are crashed, and a few links jump far.\n' +
        'Read it at /assets/js/field.js, or type gossip() here to send one.\n\nMario, https://github.com/mariocao',
        'font: 600 16px system-ui, sans-serif; color: #e6dc72;',
        'font: 13px system-ui, sans-serif; line-height: 1.5;',
    );

    // One broadcast on arrival, from the logo. Skipped when the visitor prefers reduced motion.
    if (!reduceMotion.matches) setTimeout(sendFromLogo, 900);
    wake();
})();

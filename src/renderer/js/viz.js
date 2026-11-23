// Canvas drawing: SoundCloud's waveform used as a seek bar, plus the audio visualizer.

import { cssVar } from './theme.js';
import { Dynamics } from './dynamics.js';

/**
 * Canvas sizes are measured once per resize, not once per frame. getBoundingClientRect()
 * inside a 60 fps loop forces a synchronous layout of the whole document every frame,
 * which is what made the rail and the settings dialog stutter while a track played.
 * A hidden canvas reports 0, which callers use to skip it without touching layout.
 */
const sizes = new WeakMap();
const onResized = new WeakMap();

const sizeObserver = new ResizeObserver((entries) => {
    for (const e of entries) {
        const box = e.contentBoxSize?.[0];
        sizes.set(e.target, box
            ? { width: box.inlineSize, height: box.blockSize }
            : { width: e.contentRect.width, height: e.contentRect.height });
        onResized.get(e.target)?.();
    }
});

export function observeCanvas(canvas, cb) {
    if (!canvas || sizes.has(canvas)) return;
    if (cb) onResized.set(canvas, cb);
    // seed synchronously: the observer only reports from the next layout onwards
    const r = canvas.getBoundingClientRect();
    sizes.set(canvas, { width: r.width, height: r.height });
    sizeObserver.observe(canvas);
}

function cssSize(canvas) {
    return sizes.get(canvas) || { width: 0, height: 0 };
}

function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = cssSize(canvas);
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    return { ctx: canvas.getContext('2d'), w, h, dpr };
}


function hexToRgb(hex) {
    const h = String(hex || '').replace('#', '').trim();
    const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(v.slice(0, 6), 16);
    return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [128, 128, 128];
}

/** Accent colour at an arbitrary alpha - gradients must fade to transparent, not black. */
function rgba(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

const rgbToHex = (c) =>
    '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/**
 * The colour the music visuals draw in. Follows the desktop palette by default, or the
 * current cover art when one has been extracted, easing between the two so track
 * changes glide instead of snapping.
 */
export class Accent {
    constructor() {
        this.artwork = null;    // {primary, secondary} or null to follow the theme
        this.cur = null;
        this.lastStep = 0;
    }

    setArtwork(pair) {
        this.artwork = pair || null;
    }

    step(now = performance.now()) {
        if (now - this.lastStep < 8) return;   // once per frame even with several loops
        this.lastStep = now;
        const target = [
            hexToRgb(this.artwork?.primary || cssVar('--primary')),
            hexToRgb(this.artwork?.secondary || cssVar('--tertiary')),
        ];
        if (!this.cur) {
            this.cur = target;
            return;
        }
        for (let i = 0; i < 2; i++)
            for (let c = 0; c < 3; c++)
                this.cur[i][c] += (target[i][c] - this.cur[i][c]) * 0.07;
    }

    get primary() {
        this.step();
        return rgbToHex(this.cur[0]);
    }

    get secondary() {
        this.step();
        return rgbToHex(this.cur[1]);
    }
}

/** Draws SoundCloud's peak data as a two-tone bar chart. */
export class Waveform {
    constructor(canvas, accent = null) {
        this.canvas = canvas;
        this.accent = accent;
        observeCanvas(canvas, () => { this.dirty = true; });
        this.samples = null;
        this.progress = 0;
        this.hover = null;
        this.dirty = true;
        this._loop = this._loop.bind(this);
        this.running = false;
    }

    setSamples(data) {
        // data is {width, height, samples: number[]}
        this.samples = data?.samples?.length ? data : null;
        this.peak = this.samples ? Math.max(1, ...this.samples.samples) : 1;
        this.dirty = true;
    }

    setProgress(p) {
        const next = Math.max(0, Math.min(1, p || 0));
        if (Math.abs(next - this.progress) > 0.0004) {
            this.progress = next;
            this.dirty = true;
        }
    }

    setHover(p) {
        this.hover = p;
        this.dirty = true;
    }

    start() {
        if (this.running) return;
        this.running = true;
        requestAnimationFrame(this._loop);
    }

    stop() {
        this.running = false;
    }

    _loop() {
        if (!this.running) return;
        if (this.dirty) {
            this.draw();
            this.dirty = false;
        }
        requestAnimationFrame(this._loop);
    }

    draw() {
        const { ctx, w, h, dpr } = fitCanvas(this.canvas);
        ctx.clearRect(0, 0, w, h);

        const played = this.accent ? this.accent.primary : cssVar('--primary');
        const rest = cssVar('--outline-variant');
        const hoverCol = cssVar('--on-surface-variant');

        const barW = Math.max(2 * dpr, Math.round(3 * dpr));
        const gap = Math.max(1 * dpr, Math.round(1.5 * dpr));
        const step = barW + gap;
        const count = Math.max(1, Math.floor(w / step));
        const mid = h / 2;
        const radius = barW / 2;

        for (let i = 0; i < count; i++) {
            let amp;
            if (this.samples) {
                // resample the (usually 1800 point) peak list down to the bars we draw
                const from = Math.floor((i / count) * this.samples.samples.length);
                const to = Math.max(from + 1, Math.floor(((i + 1) / count) * this.samples.samples.length));
                let max = 0;
                for (let j = from; j < to; j++) max = Math.max(max, this.samples.samples[j]);
                amp = max / this.peak;
            } else {
                // no peaks yet: a calm placeholder rather than an empty bar
                amp = 0.22 + 0.12 * Math.sin(i * 0.35);
            }

            const barH = Math.max(2 * dpr, amp * (h * 0.88));
            const x = i * step;
            const frac = (i + 0.5) / count;

            let colour = frac <= this.progress ? played : rest;
            if (this.hover !== null && frac <= this.hover && frac > this.progress) colour = hoverCol;

            ctx.fillStyle = colour;
            ctx.globalAlpha = frac <= this.progress ? 1 : 0.55;
            ctx.beginPath();
            ctx.roundRect(x, mid - barH / 2, barW, barH, radius);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }
}

/** How much the top of the spectrum is lifted to offset music's natural roll-off. */
const TILT = 1.25;

/** Frequency bars / oscilloscope driven by an AnalyserNode. */
export class Visualizer {
    /**
     * @param targets [{ canvas, variant, active }] - 'mini' is a compact bar row, 'full'
     *        is the wide mirrored spectrum shown behind the now-playing panel. `active`
     *        is an optional predicate: a target whose panel is off screen is skipped.
     */
    constructor(targets, getAnalyser, getStyle, accent = null) {
        this.targets = targets.filter((t) => t?.canvas);
        for (const t of this.targets) observeCanvas(t.canvas);
        this.getAnalyser = getAnalyser;
        this.getStyle = getStyle;
        this.accent = accent;
        this.running = false;
        this.freq = null;
        this.time = null;
        this.state = new WeakMap();
        this.idleCleared = false;
        this._loop = this._loop.bind(this);

        // One set of dynamics for the whole frame: every canvas shows the same music,
        // so beat detection runs once and all of them read the result.
        this.dyn = new Dynamics();
    }

    accentPrimary() {
        return this.accent ? this.accent.primary : cssVar('--primary');
    }

    accentSecondary() {
        return this.accent ? this.accent.secondary : cssVar('--tertiary');
    }

    stateFor(canvas, bars) {
        let st = this.state.get(canvas);
        if (!st || st.bars !== bars) {
            st = {
                bars,
                level: new Float32Array(bars),
                // per-band running maximum, so quiet high bands still reach full height
                peak: new Float32Array(bars).fill(0.15),
                cap: new Float32Array(bars),
                capVel: new Float32Array(bars),
                ring: new Float32Array(bars),
                pts: new Float32Array(bars * 2),   // reused so the halo allocates nothing
                wave: new Float32Array(bars),      // the oscilloscope's drawn trace
                hist: null,                        // ~70 ms of samples, scrolling
                waveGain: 1,

                phase: 0,
                ripples: [],
                globalPeak: 0.15,
                seenBeat: 0,
            };
            this.state.set(canvas, st);
        }
        return st;
    }

    start() {
        if (this.running) return;
        this.running = true;
        requestAnimationFrame(this._loop);
    }

    stop() {
        this.running = false;
        this.clearAll();
    }

    clearAll() {
        for (const { canvas } of this.targets) {
            const ctx = canvas.getContext('2d');
            ctx?.clearRect(0, 0, canvas.width, canvas.height);
        }
    }

    _loop() {
        if (!this.running) return;
        requestAnimationFrame(this._loop);

        const analyser = this.getAnalyser();
        const style = this.getStyle();

        if (!analyser || style === 'off') {
            if (!this.idleCleared) {
                this.clearAll();
                this.idleCleared = true;
            }
            this.dyn.idle();
            return;
        }
        this.idleCleared = false;
        this.accent?.step();

        const n = analyser.frequencyBinCount;
        if (!this.freq || this.freq.length !== n) {
            this.freq = new Uint8Array(n);
            this.time = new Uint8Array(n);
        }
        // The spectrum is always read: even the oscilloscope derives its intensity
        // (drive, bass kicks) from the frequency data.
        analyser.getByteFrequencyData(this.freq);
        if (style === 'wave') analyser.getByteTimeDomainData(this.time);
        this.dyn.update(this.freq, performance.now());

        for (const { canvas, variant, active } of this.targets) {
            // The now-playing panel keeps its full-size layout while it is slid off
            // screen, so without this the wide spectrum and the halo kept drawing - the
            // most expensive canvases in the app - for a panel nobody could see.
            if (active && !active()) continue;
            if (!canvas.isConnected || !cssSize(canvas).width) continue;
            if (variant === 'radial') {
                if (style === 'radial') this._drawRadial(canvas);
                continue;
            }
            // the wide bottom strip steps aside while the halo is on screen
            if (variant === 'full' && style === 'radial') continue;
            if (style === 'wave') this._drawWave(canvas, variant);
            else this._drawBars(canvas, variant);
        }
    }

    /**
     * Band energies, log-spaced so the bars span the audible range evenly instead of
     * bunching everything musical into the leftmost few.
     */
    _bands(bars) {
        const nBins = this.freq.length;
        const minBin = 1;
        // Stop around 10 kHz: the codec rolls off above that, so mapping bars up to the
        // Nyquist limit left the right-hand third permanently empty.
        const maxBin = Math.max(minBin + 1, Math.floor(nBins * 0.42));
        const out = new Float32Array(bars);
        for (let i = 0; i < bars; i++) {
            const from = Math.floor(minBin * (maxBin / minBin) ** (i / bars));
            const to = Math.max(from + 1, Math.floor(minBin * (maxBin / minBin) ** ((i + 1) / bars)));
            let sum = 0;
            let count = 0;
            for (let j = from; j < to && j < nBins; j++) { sum += this.freq[j]; count++; }
            // Music rolls off towards the top, by roughly the amount this tilt puts
            // back. Lifting the high bands here rather than levelling each band against
            // its own history is what lets the spectrum keep its shape: bass stays
            // taller than treble, and a hit still moves the picture.
            out[i] = (sum / Math.max(1, count)) / 255 * (1 + TILT * (i / bars));
        }
        return out;
    }

    /**
     * Band energies, log-spaced so the bars span the audible range evenly instead of
     * bunching everything musical into the leftmost few.
     */
    _bands(bars) {
        const nBins = this.freq.length;
        const minBin = 1;
        // Stop around 10 kHz: the codec rolls off above that, so mapping bars up to the
        // Nyquist limit left the right-hand third permanently empty.
        const maxBin = Math.max(minBin + 1, Math.floor(nBins * 0.42));
        const out = new Float32Array(bars);
        for (let i = 0; i < bars; i++) {
            const from = Math.floor(minBin * (maxBin / minBin) ** (i / bars));
            const to = Math.max(from + 1, Math.floor(minBin * (maxBin / minBin) ** ((i + 1) / bars)));
            let sum = 0;
            let count = 0;
            for (let j = from; j < to && j < nBins; j++) { sum += this.freq[j]; count++; }
            // Music rolls off towards the top, by roughly the amount this tilt puts
            // back. Lifting the high bands here rather than levelling each band against
            // its own history is what lets the spectrum keep its shape: bass stays
            // taller than treble, and a hit still moves the picture.
            out[i] = (sum / Math.max(1, count)) / 255 * (1 + TILT * (i / bars));
        }
        return out;
    }

    /**
     * Per-band levels. The reference follows a slow envelope rather than an instantaneous
     * maximum, so a hit that jumps above it lands over 1 - that headroom is what stops
     * loud passages from flattening against the ceiling.
     *
     * `perBand` picks how much each band is normalised against its own history versus a
     * single global envelope. At 1 every band eventually reaches full height, which is
     * what makes the bar spectrum span the whole width; but it also erases the shape of
     * the spectrum, which would leave the halo a featureless circle. Rounder visuals
     * therefore mix in the global reference and keep their relief.
     */
    _levels(raw, st, perBand = 0.15, attack = 0.45, release = 0.09) {
        const n = raw.length;
        let maxRaw = 0;
        for (let i = 0; i < n; i++) if (raw[i] > maxRaw) maxRaw = raw[i];
        st.globalPeak += (maxRaw - st.globalPeak) * (maxRaw > st.globalPeak ? 0.05 : 0.004);
        // Clamped both ways: a quiet track still fills the panel, and a loud one is not
        // squashed back down into it. Unclamped, this is what pinned every bar to the
        // top and left the picture standing still.
        const globalRef = Math.min(1.05, Math.max(0.5, st.globalPeak));

        for (let i = 0; i < n; i++) {
            const v = raw[i];
            st.peak[i] += (v - st.peak[i]) * (v > st.peak[i] ? 0.055 : 0.0035);
            const ref = perBand * Math.max(st.peak[i], 0.2) + (1 - perBand) * globalRef;
            const norm = v / ref;
            // soft knee above 1 so peaks stay distinguishable instead of clipping flat
            const shaped = norm <= 1 ? norm : 1 + (1 - Math.exp(-(norm - 1) * 0.8)) * 0.42;
            const k = shaped > st.level[i] ? attack : release;   // snap up, fall back slowly
            st.level[i] += (shaped - st.level[i]) * k;
        }
    }

    _drawBars(canvas, variant = 'mini') {
        const { ctx, w, h, dpr } = fitCanvas(canvas);
        ctx.clearRect(0, 0, w, h);

        const full = variant === 'full';
        const bars = full
            ? Math.max(16, Math.min(96, Math.floor(w / (9 * dpr))))
            : Math.max(8, Math.min(28, Math.floor(w / (5 * dpr))));
        const st = this.stateFor(canvas, bars);
        const raw = this._bands(bars);
        const dyn = this.dyn;
        this._levels(raw, st);

        // Baseline sits below centre on the full view so the mirror has room.
        const baseline = full ? h * 0.72 : h;
        const upHeight = full ? baseline * 0.94 : h;
        // Ordinary playing sits well under the ceiling; the remaining room is what loud
        // passages push into, instead of everything pinning to the top.
        const HEADROOM = 0.78;
        const barW = w / bars;
        const inner = Math.max(2 * dpr, barW * (full ? 0.52 : 0.55));
        const radius = inner / 2;

        // every detected kick lifts the whole row for a moment on top of whatever the
        // individual bands are doing, which is what makes a steady beat readable
        const punch = 1 + dyn.kick * 0.12;
        const height = (i) =>
            Math.max(2 * dpr, Math.min(1, st.level[i] * dyn.gate * HEADROOM * punch) * upHeight);
        const barX = (i) => i * barW + (barW - inner) / 2;

        const primary = this.accentPrimary();
        const secondary = this.accentSecondary();
        const [sx, sy] = this.dyn.shake((full ? 9 : 3) * dpr);

        ctx.save();
        ctx.translate(sx, sy);

        // The light the bars stand in. A radial gradient rather than a rectangle: a
        // rectangle of tinted background leaves visible edges where it stops, which is
        // the band that showed up across the panel.
        if (full) {
            // radius small enough that the gradient has reached zero by the canvas edge
            const r = Math.min(w * 0.45, h * 1.5);
            const floor = ctx.createRadialGradient(w / 2, baseline, 0, w / 2, baseline, r);
            floor.addColorStop(0, rgba(primary, 0.14 + dyn.kick * 0.16));
            floor.addColorStop(0.4, rgba(primary, 0.05 + dyn.kick * 0.08));
            floor.addColorStop(1, rgba(primary, 0));
            ctx.fillStyle = floor;
            ctx.fillRect(0, 0, w, h);
        }

        // One path for the whole row. Filling bar by bar meant a separate shadowed
        // raster per bar - by far the most expensive thing the visualiser did.
        ctx.beginPath();
        for (let i = 0; i < bars; i++) {
            const barH = height(i);
            ctx.roundRect(barX(i), baseline - barH, inner, barH, radius);
        }

        const grad = ctx.createLinearGradient(0, baseline, 0, baseline - upHeight);
        grad.addColorStop(0, primary);
        // on a hit the second colour floods down the bars instead of only tipping them
        grad.addColorStop(Math.max(0.12, 0.55 - dyn.kick * 0.3), primary);
        grad.addColorStop(1, secondary);
        ctx.fillStyle = grad;
        ctx.fill();

        // Bloom. Not a blur: `ctx.filter` costs about 7 ms a frame on a canvas this
        // wide, and a shadow under every bar - what this replaces - was worse. A single
        // additive radial gradient over the row reads as light spilling off the bars and
        // costs one fill, and because it is driven by `kick` it breathes with the beat.
        if (full && dyn.kick > 0.01) {
            const r = Math.min(w * 0.4, h * 1.3);
            const glow = ctx.createRadialGradient(w / 2, baseline, 0, w / 2, baseline, r);
            glow.addColorStop(0, rgba(secondary, 0.06 + dyn.kick * 0.16));
            glow.addColorStop(0.45, rgba(primary, 0.03 + dyn.kick * 0.09));
            glow.addColorStop(1, rgba(primary, 0));
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        if (!full) {
            ctx.restore();
            return;
        }

        // Mirrored reflection, fading into the floor instead of stopping flat.
        const mirrorH = h - baseline;
        const fade = ctx.createLinearGradient(0, baseline, 0, h);
        fade.addColorStop(0, rgba(primary, 0.34 + dyn.kick * 0.16));
        fade.addColorStop(1, rgba(primary, 0));
        ctx.beginPath();
        for (let i = 0; i < bars; i++) {
            const refl = Math.max(1.5 * dpr, (height(i) / upHeight) * mirrorH * 0.9);
            ctx.roundRect(barX(i), baseline, inner, refl, radius);
        }
        ctx.fillStyle = fade;
        ctx.fill();

        // Peak caps falling under gravity - the classic touch that makes it read as an
        // instrument rather than a bar chart.
        const capH = Math.max(2 * dpr, 3 * dpr);
        let caps = false;
        ctx.beginPath();
        for (let i = 0; i < bars; i++) {
            const barH = height(i);
            if (barH >= st.cap[i]) {
                st.cap[i] = barH;
                st.capVel[i] = 0;
            } else {
                st.capVel[i] += 0.55 * dpr;
                st.cap[i] = Math.max(0, st.cap[i] - st.capVel[i]);
            }
            if (st.cap[i] < 3 * dpr) continue;
            ctx.roundRect(barX(i), baseline - st.cap[i] - capH, inner, capH, capH / 2);
            caps = true;
        }
        if (caps) {
            ctx.globalAlpha = 0.75;
            ctx.fillStyle = cssVar('--on-surface');
            ctx.fill();
            ctx.globalAlpha = 1;
        }

        // A light runs along the floor on each hit, brightest in the middle.
        if (dyn.kick > 0.02) {
            const flash = ctx.createLinearGradient(0, 0, w, 0);
            const peak = Math.min(0.7, dyn.kick * 0.5);
            flash.addColorStop(0, rgba(secondary, 0));
            flash.addColorStop(0.5, rgba(secondary, peak));
            flash.addColorStop(1, rgba(secondary, 0));
            ctx.fillStyle = flash;
            ctx.fillRect(0, baseline - dpr, w, 2 * dpr);
        }

        ctx.restore();
    }

    /**
     * "Halo": wavy rings around the artwork. Each direction is driven by a different
     * frequency band, so the outline ripples unevenly, and every detected beat sends a
     * ring spreading outwards.
     */
    _drawRadial(canvas) {
        const { ctx, w, h, dpr } = fitCanvas(canvas);
        ctx.clearRect(0, 0, w, h);

        const N = 84;                       // angular resolution
        const st = this.stateFor(canvas, N);
        const raw = this._bands(N);
        const dyn = this.dyn;
        // The halo is read as a shape rather than as a chart, so each direction is
        // levelled against its own history: that is what gives the outline its relief.
        // Slower attack and release than the bars, so it flows instead of flickering.
        this._levels(raw, st, 0.85, 0.22, 0.05);

        // Smooth around the circle so the outline flows and the seam where the highest
        // band meets the lowest does not show as a kink.
        const l = st.level;
        const ring = st.ring;
        for (let i = 0; i < N; i++) {
            ring[i] = dyn.gate * (
                l[(i - 2 + N) % N] + 2 * l[(i - 1 + N) % N] + 3 * l[i]
                + 2 * l[(i + 1) % N] + l[(i + 2) % N]
            ) / 9;
        }

        const unit = Math.min(w, h);
        // Everything below scales with how hard the track is hitting: the halo swells,
        // the waves get deeper, the drift speeds up, and kicks knock the whole thing.
        const [sx, sy] = this.dyn.shake(unit * 0.02);
        const cx = w / 2 + sx;
        const cy = h / 2 + sy;
        const artR = unit * 0.286;          // the artwork's own half-size
        const pulse = 1 + dyn.drive * 0.04 + dyn.kick * 0.055;
        const baseR = artR * 1.04 * pulse;  // start just outside it
        // The canvas is 175% of the artwork and its mask fades out past ~0.4 of the box;
        // anything drawn beyond that lands on the title underneath. Cap the waves so the
        // halo stays a halo however hard the track hits.
        const outerLimit = unit * 0.47;
        const amp = Math.min(
            unit * 0.078 * (1 + dyn.drive * 0.45 + dyn.kick * 0.5),
            Math.max(unit * 0.02, (outerLimit - baseR) / 2.4),
        );
        st.phase += 0.0022 * (1 + dyn.drive * 1.2 + dyn.kick * 0.8);

        const primary = this.accentPrimary();
        const tertiary = this.accentSecondary();

        /**
         * Closed wavy path; `spin` lets each ring drift at its own rate. Points land in
         * a buffer that lives with the canvas, and each one is passed as the control
         * point between the midpoints of its neighbours, which is what rounds the
         * outline off instead of leaving 84 visible corners.
         */
        const pts = st.pts;
        const wavePath = (radius, gain, offset, spin) => {
            for (let i = 0; i < N; i++) {
                const ang = (i / N) * Math.PI * 2 + st.phase * spin;
                const r = radius + ring[(i + offset) % N] * gain;
                pts[i * 2] = cx + Math.cos(ang) * r;
                pts[i * 2 + 1] = cy + Math.sin(ang) * r;
            }
            ctx.beginPath();
            ctx.moveTo((pts[(N - 1) * 2] + pts[0]) / 2, (pts[(N - 1) * 2 + 1] + pts[1]) / 2);
            for (let i = 0; i < N; i++) {
                const a = i * 2;
                const b = ((i + 1) % N) * 2;
                ctx.quadraticCurveTo(pts[a], pts[a + 1],
                    (pts[a] + pts[b]) / 2, (pts[a + 1] + pts[b + 1]) / 2);
            }
            ctx.closePath();
        };

        /** The band around the cover, with the artwork itself punched out of it. */
        const bandPath = () => {
            wavePath(baseR, amp, 0, 1);
            ctx.arc(cx, cy, artR * 0.995, 0, Math.PI * 2, true);
        };

        // Filled band hugging the artwork: wavy outside, cut out around the cover so it
        // reads as a ring rather than a blurred disc.
        ctx.save();
        ctx.globalAlpha = Math.min(0.62, 0.34 + dyn.drive * 0.1 + dyn.kick * 0.14);
        const grad = ctx.createRadialGradient(cx, cy, artR, cx, cy, baseR + amp * 1.4);
        grad.addColorStop(0, primary);
        grad.addColorStop(1, tertiary);
        ctx.fillStyle = grad;
        bandPath();
        ctx.fill('evenodd');

        // An iridescent sweep drifting round the band, so it is never a flat colour.
        const sheen = ctx.createConicGradient(st.phase * 3, cx, cy);
        sheen.addColorStop(0, rgba(tertiary, 0));
        sheen.addColorStop(0.3, rgba(tertiary, 0.34));
        sheen.addColorStop(0.55, rgba(primary, 0));
        sheen.addColorStop(1, rgba(primary, 0));
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = sheen;
        ctx.fill('evenodd');

        ctx.restore();

        // Bloom, as light rather than as a blur: one additive radial gradient centred on
        // the cover, swelling with each hit. The four shadowBlur passes this replaces
        // cost several milliseconds a frame between them.
        if (dyn.kick > 0.01 || dyn.drive > 0.05) {
            const halo = ctx.createRadialGradient(cx, cy, artR * 0.9, cx, cy, baseR + amp * 3);
            halo.addColorStop(0, rgba(primary, 0.05 + dyn.kick * 0.12));
            halo.addColorStop(0.5, rgba(tertiary, 0.04 + dyn.kick * 0.09));
            halo.addColorStop(1, rgba(primary, 0));
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        // Outer outlines: thin, so the wave shape stays legible.
        const rings = [
            { r: baseR + amp * 0.9, gain: amp * 1.6, off: 21, spin: -1.4, a: 0.45, lw: 2.0, c: primary },
            { r: baseR + amp * 1.7, gain: amp * 1.9, off: 42, spin: 2.1, a: 0.26, lw: 1.6, c: tertiary },
            { r: baseR + amp * 2.3, gain: amp * 2.1, off: 63, spin: -0.8, a: 0.14, lw: 1.3, c: primary },
        ];
        ctx.save();
        ctx.lineJoin = 'round';
        for (const rg of rings) {
            ctx.globalAlpha = Math.min(0.85, rg.a * (1 + dyn.drive * 0.45 + dyn.kick * 0.5));
            ctx.strokeStyle = rg.c;
            ctx.lineWidth = rg.lw * (1 + dyn.kick * 0.35) * dpr;
            wavePath(rg.r, rg.gain, rg.off, rg.spin);
            ctx.stroke();
        }
        ctx.restore();

        // ---- one ring spreading outwards per detected beat; harder hits throw out a
        // second, brighter, thicker and faster
        if (dyn.beats !== st.seenBeat) {
            st.seenBeat = dyn.beats;
            const strength = Math.min(1, dyn.kick / 1.3);
            st.ripples.push({
                r: baseR,
                a: 0.32 + strength * 0.5,
                w: 1 + strength * 3.2,
                v: 2.0 + strength * 3.4,
                c: primary,
            });
            if (strength > 0.62) {
                st.ripples.push({
                    r: baseR * 0.84,
                    a: 0.26 + strength * 0.34,
                    w: 1 + strength * 2,
                    v: 1.5 + strength * 2.6,
                    c: tertiary,
                });
            }
        }

        const maxR = outerLimit * 1.12;
        ctx.save();
        for (const rp of st.ripples) {
            rp.r += rp.v * dpr;
            rp.a *= 0.972;
            ctx.strokeStyle = rp.c;
            ctx.globalAlpha = rp.a;
            ctx.lineWidth = rp.w * rp.a * 2 * dpr;
            ctx.beginPath();
            ctx.arc(cx, cy, rp.r, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.restore();
        st.ripples = st.ripples.filter((rp) => rp.a > 0.02 && rp.r < maxR);
    }

    /**
     * Oscilloscope. Three things keep it from being a flickering hairline:
     *
     * - a trigger, as on a real scope: drawing always starts at a rising zero crossing,
     *   so the shape sits still instead of sliding sideways every frame;
     * - auto-gain against its own recent peak, so the trace fills the panel whatever the
     *   volume slider says, rather than collapsing to a flat line at low volume;
     * - each point eased towards its new value, which gives the wave some weight.
     */
    _drawWave(canvas, variant = 'mini') {
        const { ctx, w, h, dpr } = fitCanvas(canvas);
        ctx.clearRect(0, 0, w, h);
        const full = variant === 'full';
        const dyn = this.dyn;
        const mid = h / 2;
        const n = this.time.length;

        // Points across the width. Fewer than the buffer holds on purpose: a long, lazy
        // wave reads better than every wiggle the codec produced.
        const N = full ? 320 : 96;
        const st = this.stateFor(canvas, N);

        // A single analyser window is 1024 samples - about 23 ms, which at bass
        // frequencies is one cycle. Keeping a scrolling history of the samples instead
        // gives the trace three times the span, so it reads as a wave travelling across
        // the panel rather than one lonely hump that twitches in place.
        const HIST = 3072;
        if (!st.hist || st.hist.length !== HIST) st.hist = new Float32Array(HIST);
        const fresh = Math.min(n, Math.round(n * 0.7));   // roughly one frame of audio
        st.hist.copyWithin(0, fresh);
        for (let i = 0; i < fresh; i++)
            st.hist[HIST - fresh + i] = (this.time[n - fresh + i] - 128) / 128;

        // Each point is the mean of its window, not a single sample: point-sampling a
        // broadband signal aliases everything above a few hundred Hz into noise, which
        // is what turned the trace into a flat furry band.
        const step = HIST / N;
        const half = Math.max(1, Math.round(step * 0.75));
        for (let i = 0; i < N; i++) {
            const c = Math.floor(i * step);
            let sum = 0;
            let count = 0;
            for (let j = Math.max(0, c - half); j < Math.min(HIST, c + half); j++) {
                sum += st.hist[j];
                count++;
            }
            const v = sum / Math.max(1, count);
            // light easing only: the history already scrolls smoothly, so this is a
            // polish pass rather than the thing holding the trace together
            st.wave[i] += (v - st.wave[i]) * 0.55;
        }

        // Normalise what will actually be drawn, after the easing rather than before it:
        // smoothing across frames eats most of the amplitude, so a gain computed from
        // the raw samples leaves the trace hugging the centre line.
        let peak = 0;
        for (let i = 0; i < N; i++) {
            const d = Math.abs(st.wave[i]);
            if (d > peak) peak = d;
        }
        const want = peak > 0.004 ? Math.min(14, 0.92 / peak) : st.waveGain;
        st.waveGain += (want - st.waveGain) * (want < st.waveGain ? 0.1 : 0.02);

        const amp = mid * 0.92 * (1 + dyn.kick * 0.12);

        const primary = this.accentPrimary();
        const secondary = this.accentSecondary();
        const grad = ctx.createLinearGradient(0, 0, w, 0);
        grad.addColorStop(0, primary);
        grad.addColorStop(0.5, secondary);
        grad.addColorStop(1, primary);

        const [sx, sy] = this.dyn.shake((full ? 6 : 2) * dpr);
        const xOf = (i) => (i / (N - 1)) * w;
        const yOf = (i) => mid + st.wave[i] * st.waveGain * amp;

        ctx.save();
        ctx.translate(sx, sy);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        // Body under the trace, filled down to the centre line. Closing it against its
        // own mirror instead - the obvious way to give a symmetric trace some weight -
        // turns the wave into an envelope: the two edges pinch together wherever the
        // signal crosses zero, and the shape of the wave itself disappears.
        if (full) {
            ctx.beginPath();
            ctx.moveTo(0, mid);
            for (let i = 0; i < N; i++) ctx.lineTo(xOf(i), yOf(i));
            ctx.lineTo(w, mid);
            ctx.closePath();

            const body = ctx.createLinearGradient(0, 0, 0, h);
            body.addColorStop(0, rgba(secondary, 0.30 + dyn.kick * 0.2));
            body.addColorStop(0.5, rgba(primary, 0.12 + dyn.kick * 0.12));
            body.addColorStop(1, rgba(secondary, 0.30 + dyn.kick * 0.2));
            ctx.fillStyle = body;
            ctx.fill();

            // Halation along the edge: one wide faint stroke of the shape we already
            // have, instead of a blur pass over the whole canvas. Only while a hit is
            // lit - a wide additive stroke across a canvas this size is the most
            // expensive thing here, and as a constant it is barely visible anyway.
            if (dyn.kick > 0.02) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                ctx.globalAlpha = 0.06 + dyn.kick * 0.16;
                ctx.strokeStyle = grad;
                ctx.lineWidth = (3 + dyn.kick * 7) * dpr;
                ctx.stroke();
                ctx.restore();
            }
        }

        ctx.beginPath();
        for (let i = 0; i < N; i++) (i ? ctx.lineTo(xOf(i), yOf(i)) : ctx.moveTo(xOf(i), yOf(i)));
        ctx.strokeStyle = grad;
        ctx.lineWidth = (2.2 + dyn.drive * 0.6 + dyn.kick * 1.8) * dpr;
        ctx.stroke();

        if (full) {
            ctx.beginPath();
            for (let i = 0; i < N; i++) {
                const y = mid - st.wave[i] * st.waveGain * amp;
                (i ? ctx.lineTo(xOf(i), y) : ctx.moveTo(xOf(i), y));
            }
            ctx.globalAlpha = 0.22;
            ctx.lineWidth = (1.2 + dyn.kick * 1) * dpr;
            ctx.stroke();
        }
        ctx.restore();
    }
}

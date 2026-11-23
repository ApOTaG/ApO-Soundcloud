// How hard the music is hitting, measured once per frame and shared by every canvas.
//
// Kept apart from the drawing so it can be measured against real decoded audio offline
// instead of being tuned by eye against a playing track.

/**
 * Kick and bass line. With fftSize 2048 a bin is ~23 Hz, so bins 1-7 cover roughly
 * 30-170 Hz, below anything the ear reads as melody.
 */
export const BASS_FROM = 1;
export const BASS_TO = 8;

/**
 * Defaults measured against real tracks rather than guessed: see the numbers in the
 * README. `k`/`delta` set how far above the quiet-between-hits floor a transient has to
 * reach before it counts as a beat.
 */
export const DEFAULTS = {
    k: 4,
    delta: 0.08,
    refractory: 110,      // ms; 110 caps us at 545 bpm, past any real drum pattern
    decay: 0.88,          // per frame, so a hit reads as a ~150 ms jolt
    floorUp: 0.012,       // the floor climbs out of quiet passages slowly ...
    floorDown: 0.22,      // ... and drops into them quickly
};

export class Dynamics {
    constructor(opts = {}) {
        Object.assign(this, DEFAULTS, opts);
        this.prevBass = new Float32Array(BASS_TO);
        this.reset();
    }

    reset() {
        this.loud = 0;
        this.bass = 0;
        this.gate = 0;
        this.drive = 0;         // slow swell: how loud the track is right now
        this.kick = 0;          // per-beat impulse, decays over ~150 ms
        this.beats = 0;         // detected onsets, so drawings can spot new ones
        this.lastBeat = 0;
        this.shakeMag = 0;
        this.shakeAngle = 0;
        this.loudPeak = 0.15;   // slow envelope the swell is measured against
        this.fluxFloor = 0.02;  // the quiet-between-hits level an onset has to clear
        this.t = 0;
        this.prevBass.fill(0);
    }

    /** Nothing is playing: let the effects settle rather than freeze mid-jolt. */
    idle() {
        this.kick = 0;
        this.shakeMag = 0;
        this.drive = 0;
    }

    /**
     * @param freq byte spectrum straight from the AnalyserNode
     * @param now  milliseconds; the refractory gap between beats is measured with it
     */
    update(freq, now) {
        const n = freq.length;

        let sum = 0;
        for (let i = 0; i < n; i++) sum += freq[i];
        const loud = sum / n / 255;

        // Spectral flux: how much low-end energy *appeared* since the last frame.
        // Comparing the bass with its own slow average - the obvious approach - reacts
        // for the first bar of a track and then goes quiet, because on a steady beat the
        // average climbs up to the kicks themselves. Flux cannot drift that way: it
        // falls back towards zero between hits however relentless the beat is.
        let bass = 0;
        let flux = 0;
        const to = Math.min(n, BASS_TO);
        for (let i = BASS_FROM; i < to; i++) {
            const v = freq[i] / 255;
            bass += v;
            flux += Math.max(0, v - this.prevBass[i]);
            this.prevBass[i] = v;
        }
        bass /= Math.max(1, to - BASS_FROM);

        // What an onset has to clear. Not the mean of recent flux - measured against real
        // tracks, the peaks drag the mean up with them and almost nothing qualifies.
        // This follows the *floor* instead, so a hit stands well clear of it however busy
        // the track is, while a constant rumble never qualifies at all.
        this.fluxFloor += (flux - this.fluxFloor)
            * (flux > this.fluxFloor ? this.floorUp : this.floorDown);
        const threshold = this.fluxFloor * this.k + this.delta;

        if (loud > 0.02 && flux > threshold && now - this.lastBeat > this.refractory) {
            const strength = Math.min(1.3, flux / threshold - 1);
            this.kick = Math.min(1.6, Math.max(this.kick, 0.3 + strength));
            this.beats++;
            this.lastBeat = now;
            this.shakeAngle = Math.random() * Math.PI * 2;
        }
        this.kick *= this.decay;
        if (this.kick < 0.01) this.kick = 0;

        // `drive` is the calm breathing for passages with no beat in them. Measuring it
        // against a slowly-decaying loudness envelope keeps it scale-independent - a
        // quiet track still moves, a loud one does not sit pinned at the ceiling - and
        // the envelope is slow enough that it tracks the arrangement rather than
        // following the music down into every gap.
        this.loudPeak += (loud - this.loudPeak) * (loud > this.loudPeak ? 0.02 : 0.0015);
        const power = Math.min(1.15, loud / Math.max(this.loudPeak, 0.06));
        this.drive += (power * 1.2 - this.drive) * 0.07;
        this.shakeMag = Math.max(this.shakeMag * 0.86, this.kick * 0.85);
        this.gate = Math.min(1, loud / 0.06);
        this.loud = loud;
        this.bass = bass;
        this.t += 1;
    }

    /** Screen-space kick offset, scaled by how much the caller wants to move. */
    shake(amount) {
        const m = this.shakeMag * amount;
        if (m < 0.02) return [0, 0];
        const osc = Math.sin(this.t * 0.85);
        return [Math.cos(this.shakeAngle) * m * osc, Math.sin(this.shakeAngle) * m * osc];
    }
}

// Audio engine: queue, playback, and the bridge to MPRIS.
//
// Two delivery paths exist. Progressive MP3 is played straight from SoundCloud's CDN
// (it sends Access-Control-Allow-Origin: *). HLS has no CORS headers, so the main
// process proxies it under csc://media and hls.js feeds it through MSE.

import { artwork, artistOf, durationOf } from './util.js';

const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

let Hls = null;
async function loadHls() {
    if (Hls !== null) return Hls;
    try {
        const mod = await import('csc://app/vendor/hls.js/dist/hls.light.min.mjs');
        Hls = mod.default || mod.Hls || null;
    } catch (e) {
        console.error('[player] hls.js failed to load', e);
        Hls = false;
    }
    return Hls;
}

export class Player extends EventTarget {
    constructor(audio, settings) {
        super();
        this.audio = audio;
        this.settings = settings;

        this.queue = [];
        this.order = [];        // indices into queue, in the order they will play
        this.orderPos = -1;
        this.context = null;    // where the queue came from, shown in the UI
        this.repeat = 'None';   // 'None' | 'Playlist' | 'Track'
        this.shuffle = false;
        this.loading = false;
        this.lastError = null;
        // tracks SoundCloud will not hand us a clear stream for; remembered so lists can
        // grey them out and the queue can walk past them
        this.unplayable = new Set(settings.unplayableTracks || []);
        this._lastGoodId = null;   // whatever is genuinely on the audio element

        this.hls = null;
        this.audioCtx = null;
        this.analyser = null;
        this.sourceNode = null;
        this.gainNode = null;

        // What the slider shows (0..1). The element's own volume is this scaled by the
        // user's ceiling, so "full" never means "full digital scale".
        this.volume = clamp01(settings.volume ?? 0.8);
        this.audio.crossOrigin = 'anonymous';
        this._applyVolume();
        this._wire();
    }

    // ---------------------------------------------------------------- events

    emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    _wire() {
        const a = this.audio;
        a.addEventListener('play', () => this.emit('state'));
        a.addEventListener('pause', () => this.emit('state'));
        a.addEventListener('timeupdate', () => this.emit('time'));
        a.addEventListener('durationchange', () => this.emit('time'));
        a.addEventListener('ended', () => this._onEnded());
        a.addEventListener('waiting', () => this.emit('buffering', true));
        a.addEventListener('playing', () => { this.emit('buffering', false); this.emit('state'); });
        a.addEventListener('error', () => {
            // Detaching a source (removeAttribute('src') + load(), which hls.js also does
            // when it lets go of the element) re-runs resource selection with nothing to
            // select and fires a spurious "The element has no supported sources".
            if (!a.src || this._detaching) return;
            // Real HLS failures arrive on hls.js's own error channel, with detail.
            if (this.hls) return;
            this.lastError = a.error?.message || 'Playback error';
            this.emit('error', this.lastError);
        });
    }

    // ---------------------------------------------------------------- web audio

    /** Created lazily: an untainted media element is required, so only build the graph
     *  when the visualizer is actually wanted. */
    ensureAnalyser() {
        if (this.analyser || !this.settings.showVisualizer) return this.analyser;
        try {
            this.audioCtx = new AudioContext();
            this.sourceNode = this.audioCtx.createMediaElementSource(this.audio);
            this.analyser = this.audioCtx.createAnalyser();
            // 2048 puts an FFT bin at ~23 Hz, so the kick drum spans several bins
            // instead of one, and light smoothing leaves the transients the beat
            // detector reads. The visuals do their own smoothing on top.
            this.analyser.fftSize = 2048;
            this.analyser.smoothingTimeConstant = 0.4;
            // The default window (-100..-30 dB) is built for speech: measured against
            // real tracks, the bottom of the spectrum sits at 255 for most of a song.
            // Everything downstream then has nothing to work with - bars pinned to the
            // ceiling, and a beat detector reading zero change between frames because
            // the bins it watches are already clipped. -90..-5 leaves the loudest music
            // room above the top of the picture.
            this.analyser.minDecibels = -90;
            this.analyser.maxDecibels = -5;
            this.sourceNode.connect(this.analyser);
            this.analyser.connect(this.audioCtx.destination);
        } catch (e) {
            console.error('[player] web audio unavailable', e);
            this.analyser = null;
        }
        return this.analyser;
    }

    resumeContext() {
        if (this.audioCtx?.state === 'suspended') this.audioCtx.resume().catch(() => {});
    }

    // ---------------------------------------------------------------- queue

    get current() {
        const idx = this.order[this.orderPos];
        return idx === undefined ? null : this.queue[idx];
    }

    get playing() {
        return !this.audio.paused && !this.audio.ended;
    }

    _rebuildOrder(keepCurrent = true) {
        const currentIdx = keepCurrent ? this.order[this.orderPos] : undefined;
        const all = this.queue.map((_, i) => i);
        if (this.shuffle) {
            for (let i = all.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [all[i], all[j]] = [all[j], all[i]];
            }
            if (currentIdx !== undefined) {
                // keep playing what is playing; reshuffle only what comes after
                const at = all.indexOf(currentIdx);
                if (at > -1) all.splice(at, 1);
                all.unshift(currentIdx);
            }
        }
        this.order = all;
        this.orderPos = currentIdx === undefined ? -1 : all.indexOf(currentIdx);
    }

    setQueue(tracks, startIndex = 0, context = null) {
        this.queue = tracks.filter((t) => t && t.id && !t.policy?.includes?.('BLOCK'));
        this.context = context;
        this.shuffle ? this._rebuildOrder(false) : (this.order = this.queue.map((_, i) => i));
        if (this.shuffle && startIndex >= 0) {
            const at = this.order.indexOf(startIndex);
            if (at > 0) { this.order.splice(at, 1); this.order.unshift(startIndex); }
            this.orderPos = 0;
        } else {
            this.orderPos = Math.max(0, Math.min(startIndex, this.order.length - 1));
        }
        this.emit('queue');
        return this.loadCurrent(true);
    }

    enqueue(tracks, next = false) {
        const start = this.queue.length;
        this.queue.push(...tracks);
        const added = tracks.map((_, i) => start + i);
        if (next) this.order.splice(this.orderPos + 1, 0, ...added);
        else this.order.push(...added);
        this.emit('queue');
    }

    removeAt(orderPos) {
        if (orderPos === this.orderPos) return this.next();
        this.order.splice(orderPos, 1);
        if (orderPos < this.orderPos) this.orderPos--;
        this.emit('queue');
    }

    clearQueue() {
        const cur = this.current;
        this.queue = cur ? [cur] : [];
        this.order = cur ? [0] : [];
        this.orderPos = cur ? 0 : -1;
        this.emit('queue');
    }

    // ---------------------------------------------------------------- loading

    /**
     * @param autoplay start playing once the source is attached
     * @param auto     the queue advanced by itself, so walking past a dead track is
     *                 preferable to stopping on it
     */
    async loadCurrent(autoplay = true, { auto = false } = {}) {
        const track = this.current;
        if (!track) return;

        const restoreId = this._lastGoodId;
        let handedOff = false;
        this.loading = true;
        this.lastError = null;
        this.emit('track');
        this.emit('state');

        try {
            const info = await window.csc.media.streamUrl(track);
            if (!info.ok) {
                const err = new Error(info.error);
                err.drm = !!info.drm;
                throw err;
            }
            if (this.current?.id !== track.id) return;   // user skipped while we resolved

            this._teardownHls();
            this.ensureAnalyser();

            if (info.protocol === 'hls') {
                const H = await loadHls();
                if (H && H.isSupported()) {
                    this.hls = new H({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
                    this.hls.loadSource(info.playable);
                    this.hls.attachMedia(this.audio);
                    this.hls.on(H.Events.ERROR, (_e, data) => {
                        if (!data.fatal) return;
                        this.lastError = `HLS: ${data.details}`;
                        this.emit('error', this.lastError);
                    });
                } else {
                    // Chromium cannot demux an m3u8 on its own; setting it as src only
                    // yields "the element has no supported sources".
                    throw new Error('hls.js is unavailable, so HLS cannot be played. '
                        + 'Run npm install, or switch Quality to Compatible in Settings.');
                }
            } else {
                this.audio.src = info.playable;
            }

            this.streamInfo = info;
            this._lastGoodId = track.id;
            this.unplayable.delete(track.id);
            if (autoplay) await this.play();
            if (info.snipped) this.emit('snipped', track);
        } catch (e) {
            this.lastError = e.message;
            // a DRM track gets its own event: the UI greys it out and says so once,
            // rather than repeating a generic error toast on every click
            if (e.drm) {
                this.unplayable.add(track.id);
                this.emit('unplayable', track);
            } else {
                this.emit('error', e.message);
            }

            // Nothing was detached yet, so whatever was playing still is. The queue
            // advancing on its own should walk past the dead track; a deliberate click
            // should put the selection back rather than strand the UI on a track that
            // never started.
            if (auto) {
                handedOff = this._skipPastDead();
            } else {
                // by id, because setQueue may have rebuilt order/queue under us
                const back = this.order.findIndex((qi) => this.queue[qi]?.id === restoreId);
                if (back >= 0 && back !== this.orderPos && this.playing) {
                    this.orderPos = back;
                    this.emit('track');
                }
            }
        } finally {
            if (!handedOff) {
                this.loading = false;
                this.emit('state');
            }
        }
    }

    /** Step to the next track not already known to be dead. True if it took over. */
    _skipPastDead() {
        for (let pos = this.orderPos + 1; pos < this.order.length; pos++) {
            if (this.unplayable.has(this.queue[this.order[pos]]?.id)) continue;
            this.orderPos = pos;
            this.loading = false;
            this.loadCurrent(true, { auto: true });
            return true;
        }
        return false;
    }

    _teardownHls() {
        this._detaching = true;
        if (this.hls) {
            try { this.hls.destroy(); } catch { /* already gone */ }
            this.hls = null;
        }
        this.audio.removeAttribute('src');
        try { this.audio.load(); } catch { /* ignore */ }
        // the error this queues lands a task later, after the next src is already set
        clearTimeout(this._detachTimer);
        this._detachTimer = setTimeout(() => { this._detaching = false; }, 0);
    }

    // ---------------------------------------------------------------- transport

    async play() {
        this.resumeContext();
        try {
            await this.audio.play();
        } catch (e) {
            if (e.name !== 'AbortError') this.emit('error', e.message);
        }
        this.emit('state');
    }

    pause() {
        this.audio.pause();
        this.emit('state');
    }

    toggle() {
        if (!this.current) return;
        this.playing ? this.pause() : this.play();
    }

    stop() {
        this.pause();
        this._teardownHls();
        this._lastGoodId = null;
        this.orderPos = -1;
        this.emit('track');
        this.emit('state');
    }

    async next({ user = false } = {}) {
        if (!this.order.length) return;
        if (this.repeat === 'Track' && !user) {
            this.audio.currentTime = 0;
            return this.play();
        }
        if (this.orderPos < this.order.length - 1) {
            this.orderPos++;
            return this.loadCurrent(true, { auto: !user });
        }
        if (this.repeat === 'Playlist') {
            if (this.shuffle) this._rebuildOrder(false);
            this.orderPos = 0;
            return this.loadCurrent(true, { auto: !user });
        }
        this.emit('queue-exhausted');
    }

    async previous() {
        // a second press within three seconds goes back a track, otherwise restart
        if (this.audio.currentTime > 3) {
            this.audio.currentTime = 0;
            return;
        }
        if (this.orderPos > 0) {
            this.orderPos--;
            return this.loadCurrent(true);
        }
        this.audio.currentTime = 0;
    }

    async playAt(orderPos) {
        if (orderPos < 0 || orderPos >= this.order.length) return;
        this.orderPos = orderPos;
        return this.loadCurrent(true);
    }

    seek(seconds) {
        const d = this.duration;
        if (!Number.isFinite(d) || d <= 0) return;
        this.audio.currentTime = Math.max(0, Math.min(seconds, d - 0.25));
        window.csc.player.seeked(this.audio.currentTime);
        this.emit('time');
    }

    seekFraction(f) {
        this.seek(f * this.duration);
    }

    get position() { return this.audio.currentTime || 0; }

    get duration() {
        const d = this.audio.duration;
        if (Number.isFinite(d) && d > 0) return d;
        return durationOf(this.current);
    }

    /** The ceiling the slider's 100% maps to, so hardtekk at full tilt stays survivable. */
    get maxVolume() {
        const m = this.settings.maxVolume;
        return Number.isFinite(m) ? Math.max(0.05, Math.min(1, m)) : 0.5;
    }

    /**
     * `audio.volume` is linear amplitude, so a slider that maps straight onto it spends
     * its whole lower half sounding almost as loud as the top. Square it for a roughly
     * perceptual taper, then scale by the ceiling.
     */
    _applyVolume() {
        const v = clamp01(this.volume);
        this.audio.volume = v * v * this.maxVolume;
    }

    /** @param v 0..1 as the user sees it, not the element's raw gain. */
    setVolume(v) {
        this.volume = clamp01(v);
        this._applyVolume();
        this.audio.muted = false;
        this.emit('volume');
    }

    /** Re-apply after the ceiling changed in Settings; the slider does not move. */
    refreshVolume() {
        this._applyVolume();
        this.emit('volume');
    }

    toggleMute() {
        this.audio.muted = !this.audio.muted;
        this.emit('volume');
    }

    toggleShuffle() {
        this.shuffle = !this.shuffle;
        this._rebuildOrder(true);
        this.emit('queue');
        this.emit('state');
        return this.shuffle;
    }

    cycleRepeat() {
        this.repeat = { None: 'Playlist', Playlist: 'Track', Track: 'None' }[this.repeat];
        this.emit('state');
        return this.repeat;
    }

    _onEnded() {
        if (this.repeat === 'Track') {
            this.audio.currentTime = 0;
            this.play();
            return;
        }
        this.next();
    }

    // ---------------------------------------------------------------- reporting

    /** Snapshot handed to the main process for MPRIS and notifications. */
    snapshot() {
        const t = this.current;
        return {
            track: t ? {
                id: t.id,
                title: t.title || 'Unknown',
                artist: artistOf(t),
                album: t.publisher_metadata?.album_title || '',
                artwork: artwork(t, 't500x500'),
                permalink: t.permalink_url || '',
                duration: this.duration,
            } : null,
            playing: this.playing,
            position: this.position,
            volume: this.audio.muted ? 0 : this.volume,
            shuffle: this.shuffle,
            repeat: this.repeat,
        };
    }
}

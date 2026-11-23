'use strict';
// Discord Rich Presence over the local IPC socket.
//
// The protocol is small enough not to warrant a dependency: frames are
// [op: uint32 LE][length: uint32 LE][json], op 0 is the handshake and op 1 carries
// commands. Everything here is best-effort - Discord not running must never affect
// playback, so all failures degrade to "no presence" and retry quietly.

const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

const RECONNECT_MS = 20000;

/** Discord exposes discord-ipc-0..9 in whichever runtime dir applies. */
function candidateSockets() {
    const bases = [
        process.env.XDG_RUNTIME_DIR,
        process.env.TMPDIR,
        process.env.TMP,
        process.env.TEMP,
        '/tmp',
    ].filter(Boolean);

    const dirs = [];
    for (const base of bases) {
        dirs.push(base);
        // Flatpak and Snap installs nest their socket
        dirs.push(path.join(base, 'app', 'com.discordapp.Discord'));
        dirs.push(path.join(base, 'snap.discord'));
    }

    const out = [];
    for (const dir of dirs) {
        for (let i = 0; i < 10; i++) {
            const p = path.join(dir, `discord-ipc-${i}`);
            if (!out.includes(p)) out.push(p);
        }
    }
    return out;
}

class DiscordRpc extends EventEmitter {
    constructor() {
        super();
        this.socket = null;
        this.connected = false;
        this.clientId = null;
        this.buffer = Buffer.alloc(0);
        this.retryTimer = null;
        this.pending = null;     // activity waiting for the connection to come up
        this.lastSent = null;
        this.enabled = false;
        // set when Discord rejects the client id; retrying that forever is pointless
        this.fatal = false;
    }

    start(clientId) {
        this.enabled = true;
        if (this.clientId !== clientId) {
            this.clientId = clientId;
            this.lastSent = null;
            this.fatal = false;      // a new id deserves a fresh attempt
            this._disconnect();
        }
        if (!this.clientId) return;
        this._connect();
    }

    stop() {
        this.enabled = false;
        this.fatal = false;
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this._disconnect();
        this.lastSent = null;
    }

    _disconnect() {
        if (this.socket) {
            this.socket.removeAllListeners();
            try { this.socket.destroy(); } catch { /* already gone */ }
        }
        this.socket = null;
        this.connected = false;
        this.buffer = Buffer.alloc(0);
    }

    _scheduleRetry() {
        if (!this.enabled || this.retryTimer || this.fatal) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this._connect();
        }, RECONNECT_MS);
    }

    _connect() {
        if (!this.enabled || !this.clientId || this.socket) return;

        const socketPath = candidateSockets().find((p) => {
            try {
                return fs.statSync(p).isSocket();
            } catch {
                return false;
            }
        });
        if (!socketPath) {
            this._scheduleRetry();       // Discord is not running yet
            return;
        }

        const sock = net.createConnection(socketPath);
        this.socket = sock;

        sock.on('connect', () => {
            this._send(OP_HANDSHAKE, { v: 1, client_id: String(this.clientId) });
        });
        sock.on('data', (chunk) => this._onData(chunk));
        sock.on('error', () => {
            this._disconnect();
            this._scheduleRetry();
        });
        sock.on('close', () => {
            const was = this.connected;
            this._disconnect();
            if (was) this.emit('disconnected');
            this._scheduleRetry();
        });
    }

    _onData(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length >= 8) {
            const op = this.buffer.readUInt32LE(0);
            const len = this.buffer.readUInt32LE(4);
            if (this.buffer.length < 8 + len) break;
            const body = this.buffer.subarray(8, 8 + len).toString('utf8');
            this.buffer = this.buffer.subarray(8 + len);

            let msg = null;
            try { msg = JSON.parse(body); } catch { /* ignore malformed frame */ }

            if (op === OP_PING) {
                this._send(OP_PONG, msg ?? {});
                continue;
            }
            if (op === OP_CLOSE) {
                // Discord reports a bad client id here rather than as an ERROR frame,
                // so surface it instead of silently retrying forever.
                if (msg?.message) {
                    if (msg.code === 4000) this.fatal = true;
                    this.emit('rpc-error', msg.message);
                }
                this._disconnect();
                this._scheduleRetry();
                continue;
            }
            if (msg?.cmd === 'DISPATCH' && msg.evt === 'READY') {
                this.connected = true;
                this.emit('connected', msg.data?.user);
                if (this.pending) this._push(this.pending);
                continue;
            }
            if (msg?.evt === 'ERROR') {
                this.emit('rpc-error', msg.data?.message || 'unknown error');
            }
        }
    }

    _send(op, payload) {
        if (!this.socket) return;
        try {
            const json = Buffer.from(JSON.stringify(payload), 'utf8');
            const header = Buffer.alloc(8);
            header.writeUInt32LE(op, 0);
            header.writeUInt32LE(json.length, 4);
            this.socket.write(Buffer.concat([header, json]));
        } catch {
            this._disconnect();
            this._scheduleRetry();
        }
    }

    _push(activity) {
        this._send(OP_FRAME, {
            cmd: 'SET_ACTIVITY',
            args: { pid: process.pid, activity: activity || undefined },
            nonce: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        });
    }

    /** @param activity a Discord activity object, or null to clear the presence. */
    setActivity(activity) {
        this.pending = activity;
        if (!this.enabled) return;
        const signature = JSON.stringify(activity);
        if (signature === this.lastSent) return;   // avoid pointless traffic
        this.lastSent = signature;
        if (this.connected) this._push(activity);
        else this._connect();
    }
}

/**
 * Build the presence for the current player state.
 * `type: 2` is LISTENING, which renders as "Listening to <app name>" with a progress
 * bar when timestamps are supplied.
 */
function buildActivity(state, { showButtons = true } = {}) {
    const track = state?.track;
    if (!track) return null;

    const clamp = (s, min, max) => {
        const text = String(s || '').trim();
        if (text.length < min) return text.padEnd(min, ' ');   // Discord rejects <2 chars
        return text.length > max ? `${text.slice(0, max - 1)}…` : text;
    };

    const activity = {
        type: 2,
        details: clamp(track.title || 'Unknown track', 2, 128),
        state: clamp(track.artist || 'Unknown artist', 2, 128),
        assets: {
            large_image: track.artwork || 'icon',
            large_text: clamp(track.album || track.artist || 'SoundCloud', 2, 128),
            small_image: state.playing ? 'play' : 'pause',
            small_text: state.playing ? 'Playing' : 'Paused',
        },
        instance: false,
    };

    // A progress bar only appears while actually playing; paused presences that keep
    // timestamps would show a bar racing ahead of the music.
    if (state.playing && Number.isFinite(track.duration) && track.duration > 0) {
        const now = Date.now();
        const position = Math.max(0, Math.min(state.position || 0, track.duration));
        // Rounded to whole seconds: during normal playback the computed start stays put,
        // so the de-duplication in setActivity suppresses a push every single tick and
        // only a real seek produces a new frame.
        const second = 1000;
        activity.timestamps = {
            start: Math.round((now - position * 1000) / second) * second,
            end: Math.round((now + (track.duration - position) * 1000) / second) * second,
        };
    }

    if (showButtons && /^https?:\/\//.test(track.permalink || '')) {
        activity.buttons = [{ label: 'Open on SoundCloud', url: track.permalink }];
    }

    return activity;
}

module.exports = { DiscordRpc, buildActivity };

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.homedir(), '.config', 'caelestia-soundcloud');
const FILE = path.join(DIR, 'settings.json');

const DEFAULTS = {
    // appearance
    themeSource: 'caelestia',   // 'caelestia' follows the desktop scheme, 'custom' does not
    customAccent: '#c2c1ff',
    forceDark: null,            // null = follow the scheme's own mode
    transparency: true,
    opacity: 0.86,
    roundingScale: 1.0,         // multiplies Caelestia's rounding tokens
    animationScale: 1.0,        // multiplies Caelestia's durations, 0 disables motion
    fontSans: 'Rubik',
    showVisualizer: true,
    visualizerStyle: 'bars',           // 'bars' | 'wave' | 'radial' | 'off'
    visualizerColorSource: 'artwork',  // 'artwork' tints the visuals from the cover
    compactRows: false,

    // playback
    audioQuality: 'best',       // 'best' | 'compatible'
    volume: 0.8,
    maxVolume: 0.5,             // ceiling the volume slider's 100% maps to
    unplayableTracks: [],       // ids SoundCloud only serves DRM-protected
    crossfade: 0,               // seconds, 0 disables
    normalizeVolume: false,
    autoplayRelated: true,      // queue SoundCloud's related tracks when the queue empties
    scrobbleHistory: true,

    // integration
    mpris: true,
    tray: true,
    closeToTray: true,       // closing the window keeps playback alive in the tray
    startHidden: false,
    preventSleep: true,      // block system suspend while something is playing
    discordRpc: false,       // needs an Application ID from the Discord developer portal
    discordAppId: '',
    discordButtons: true,
    notifyOnTrackChange: true,
    preferredBrowser: 'brave',
    minimizeToStart: false,

    // internal
    token: null,
    windowBounds: null,
};

function load() {
    try {
        const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        return { ...DEFAULTS, ...raw };
    } catch {
        return { ...DEFAULTS };
    }
}

let state = load();
let timer = null;

function flush() {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    // the file holds a SoundCloud session token, so keep it owner-only
    fs.writeFileSync(FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
    try {
        fs.chmodSync(FILE, 0o600);
        fs.chmodSync(DIR, 0o700);
    } catch { /* best effort */ }
}

function get() {
    return state;
}

function set(patch) {
    state = { ...state, ...patch };
    clearTimeout(timer);
    timer = setTimeout(flush, 300);   // settings UI writes on every slider tick
    return state;
}

module.exports = { get, set, flush, DEFAULTS, FILE, DIR };

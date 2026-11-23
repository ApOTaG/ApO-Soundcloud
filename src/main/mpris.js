'use strict';
// Publishes the player on D-Bus so Caelestia's bar widget, its lyrics module and the
// hardware media keys all see the current track.

let Player;
try {
    Player = require('mpris-service');
} catch {
    Player = null;
}

const IDENTITY = 'ApOSoundCloud';

class Mpris {
    constructor(onCommand) {
        this.onCommand = onCommand;
        this.player = null;
        this.enabled = false;
        this.lastPosition = 0;
    }

    start() {
        if (this.player || !Player) return;
        try {
            this.player = Player({
                name: 'caelestia_soundcloud',
                identity: IDENTITY,
                supportedInterfaces: ['player'],
                supportedUriSchemes: ['https'],
                supportedMimeTypes: ['audio/mpeg', 'audio/mp4'],
            });
        } catch (e) {
            console.error('[mpris] unavailable:', e.message);
            this.player = null;
            return;
        }

        this.player.canQuit = true;
        this.player.canRaise = true;
        this.player.canSeek = true;
        this.player.canControl = true;
        this.player.canPause = true;
        this.player.canPlay = true;
        this.player.canGoNext = true;
        this.player.canGoPrevious = true;
        this.player.rate = 1.0;
        this.player.minimumRate = 1.0;
        this.player.maximumRate = 1.0;

        const send = (cmd, arg) => this.onCommand?.(cmd, arg);
        this.player.on('play', () => send('play'));
        this.player.on('pause', () => send('pause'));
        this.player.on('playpause', () => send('playpause'));
        this.player.on('stop', () => send('stop'));
        this.player.on('next', () => send('next'));
        this.player.on('previous', () => send('previous'));
        this.player.on('raise', () => send('raise'));
        this.player.on('quit', () => send('quit'));
        this.player.on('shuffle', (v) => send('shuffle', v));
        this.player.on('loopStatus', (v) => send('loop', v));
        this.player.on('volume', (v) => send('volume', v));
        // positions on the bus are in microseconds
        this.player.on('seek', (delta) => send('seek', (this.lastPosition + delta / 1e6)));
        this.player.on('position', (e) => send('setPosition', e.position / 1e6));

        this.enabled = true;
    }

    stop() {
        if (!this.player) return;
        try {
            this.player.playbackStatus = 'Stopped';
        } catch { /* bus may already be gone */ }
        this.player = null;
        this.enabled = false;
    }

    update(state) {
        if (!this.player) return;
        const { track, playing, position, volume, shuffle, repeat } = state;
        try {
            if (track) {
                this.player.metadata = {
                    'mpris:trackid': this.player.objectPath(`track/${String(track.id).replace(/\D/g, '') || '0'}`),
                    'mpris:length': Math.round((track.duration || 0) * 1e6),
                    'mpris:artUrl': track.artwork || '',
                    'xesam:title': track.title || 'Unknown',
                    'xesam:artist': [track.artist || 'Unknown'],
                    'xesam:album': track.album || '',
                    'xesam:url': track.permalink || '',
                };
            }
            this.player.playbackStatus = playing ? 'Playing' : 'Paused';
            if (typeof volume === 'number') this.player.volume = volume;
            if (typeof shuffle === 'boolean') this.player.shuffle = shuffle;
            if (repeat) this.player.loopStatus = repeat;   // 'None' | 'Track' | 'Playlist'
            if (typeof position === 'number') {
                this.lastPosition = position;
                this.player.getPosition = () => Math.round(position * 1e6);
            }
        } catch (e) {
            console.error('[mpris] update failed:', e.message);
        }
    }

    seeked(position) {
        if (!this.player) return;
        this.lastPosition = position;
        try {
            this.player.seeked(Math.round(position * 1e6));
        } catch { /* ignore */ }
    }
}

module.exports = { Mpris, available: !!Player };

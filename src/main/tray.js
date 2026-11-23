'use strict';
// System tray entry. Caelestia's bar hosts org.kde.StatusNotifierWatcher, so the item
// and its menu appear there.

const { Tray, Menu, nativeImage } = require('electron');
const path = require('path');

const ICON = path.join(__dirname, '..', '..', 'assets', 'tray.png');

const REPEAT_LABEL = { None: 'Off', Playlist: 'All', Track: 'One track' };

class AppTray {
    /**
     * @param handlers { onCommand(cmd, arg), onShow(), onHide(), onQuit(), isVisible() }
     */
    constructor(handlers) {
        this.h = handlers;
        this.tray = null;
        this.state = {};
        this.signature = null;
    }

    start() {
        if (this.tray) return true;
        try {
            const image = nativeImage.createFromPath(ICON);
            this.tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
        } catch (e) {
            console.error('[tray] unavailable:', e.message);
            this.tray = null;
            return false;
        }
        this.tray.setToolTip('ApOSoundCloud');
        // A plain click toggles the window; the menu covers everything else.
        this.tray.on('click', () => this.h.onToggleWindow?.());
        this.rebuild(true);
        return true;
    }

    stop() {
        this.tray?.destroy();
        this.tray = null;
        this.signature = null;
    }

    update(state) {
        this.state = state || {};
        this.rebuild();
    }

    /** Only rebuild when something the menu actually shows has changed. */
    _signature() {
        const s = this.state;
        return [
            s.track?.id, s.track?.title, s.playing, s.shuffle, s.repeat, s.liked,
            this.h.isVisible?.(),
        ].join('|');
    }

    rebuild(force = false) {
        if (!this.tray) return;
        const sig = this._signature();
        if (!force && sig === this.signature) return;
        this.signature = sig;

        const s = this.state;
        const t = s.track;
        const cmd = (c, arg) => () => this.h.onCommand?.(c, arg);

        const items = [];

        if (t) {
            items.push({ label: trim(t.title, 48), enabled: false });
            if (t.artist) items.push({ label: `   ${trim(t.artist, 46)}`, enabled: false });
        } else {
            items.push({ label: 'Nothing playing', enabled: false });
        }
        items.push({ type: 'separator' });

        items.push({
            label: s.playing ? 'Pause' : 'Play',
            enabled: !!t,
            accelerator: 'Space',
            click: cmd('playpause'),
        });
        items.push({ label: 'Previous', enabled: !!t, click: cmd('previous') });
        items.push({ label: 'Next', enabled: !!t, click: cmd('next') });
        items.push({ type: 'separator' });

        items.push({
            label: 'Liked',
            type: 'checkbox',
            checked: !!s.liked,
            enabled: !!t,
            click: cmd('like'),
        });
        items.push({
            label: 'Shuffle',
            type: 'checkbox',
            checked: !!s.shuffle,
            click: cmd('shuffle-toggle'),
        });
        items.push({
            label: `Repeat: ${REPEAT_LABEL[s.repeat] || 'Off'}`,
            submenu: [
                { label: 'Off', type: 'radio', checked: s.repeat === 'None', click: cmd('loop', 'None') },
                { label: 'All', type: 'radio', checked: s.repeat === 'Playlist', click: cmd('loop', 'Playlist') },
                { label: 'One track', type: 'radio', checked: s.repeat === 'Track', click: cmd('loop', 'Track') },
            ],
        });
        items.push({ type: 'separator' });

        items.push({ label: 'Open on SoundCloud', enabled: !!t?.permalink, click: cmd('open-track') });
        items.push({ label: 'Copy link', enabled: !!t?.permalink, click: cmd('copy-link') });
        items.push({ type: 'separator' });

        items.push({
            label: 'Go to',
            submenu: [
                { label: 'Home', click: cmd('navigate', 'home') },
                { label: 'Likes', click: cmd('navigate', 'likes') },
                { label: 'Playlists', click: cmd('navigate', 'playlists') },
                { label: 'History', click: cmd('navigate', 'history') },
                { type: 'separator' },
                { label: 'Settings', click: cmd('navigate', 'settings') },
            ],
        });
        items.push({
            label: this.h.isVisible?.() ? 'Hide window' : 'Show window',
            click: () => this.h.onToggleWindow?.(),
        });
        items.push({ type: 'separator' });
        items.push({ label: 'Quit', accelerator: 'Ctrl+Q', click: () => this.h.onQuit?.() });

        this.tray.setContextMenu(Menu.buildFromTemplate(items));
        this.tray.setToolTip(t ? `${t.title}\n${t.artist}` : 'ApOSoundCloud');
    }
}

function trim(text, max) {
    const s = String(text || '');
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

module.exports = { AppTray };

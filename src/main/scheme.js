'use strict';
// Follows Caelestia's live Material You palette. When the user changes wallpaper,
// caelestia rewrites this file and the app recolours with the rest of the desktop.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const SCHEME_PATH = path.join(os.homedir(), '.local/state/caelestia/scheme.json');

// Used when Caelestia isn't installed or the file is unreadable.
const FALLBACK = {
    name: 'fallback', flavour: 'dark', mode: 'dark', variant: 'tonalspot',
    colours: {
        background: '131317', onBackground: 'e5e1e7', surface: '131317',
        surfaceContainerLowest: '0e0e12', surfaceContainerLow: '1c1b1f',
        surfaceContainer: '201f23', surfaceContainerHigh: '2a292e',
        surfaceContainerHighest: '353438', onSurface: 'e5e1e7',
        surfaceVariant: '47464f', onSurfaceVariant: 'c8c5d1',
        outline: '918f9a', outlineVariant: '47464f',
        primary: 'c2c1ff', onPrimary: '2a2a60', primaryContainer: '7171ac', onPrimaryContainer: 'ffffff',
        secondary: 'c6c4e0', onSecondary: '2e2e44', secondaryContainer: '45455c', onSecondaryContainer: 'b4b2ce',
        tertiary: 'f5b2e0', onTertiary: '4e1e44', tertiaryContainer: 'bb7da9', onTertiaryContainer: '000000',
        error: 'ffb4ab', onError: '690005', errorContainer: '93000a', onErrorContainer: 'ffdad6',
        inverseSurface: 'e5e1e7', inverseOnSurface: '313034', inversePrimary: '595992',
        shadow: '000000', scrim: '000000',
    },
};

class SchemeWatcher extends EventEmitter {
    constructor() {
        super();
        this.current = this.read();
        this.watcher = null;
        this.debounce = null;
    }

    read() {
        try {
            const parsed = JSON.parse(fs.readFileSync(SCHEME_PATH, 'utf8'));
            if (parsed && parsed.colours) return parsed;
        } catch { /* fall through */ }
        return FALLBACK;
    }

    start() {
        const dir = path.dirname(SCHEME_PATH);
        if (!fs.existsSync(dir)) return;
        try {
            // watch the directory: caelestia replaces the file atomically, which would
            // break a watcher bound to the old inode
            this.watcher = fs.watch(dir, (_event, filename) => {
                if (filename && filename !== path.basename(SCHEME_PATH)) return;
                clearTimeout(this.debounce);
                this.debounce = setTimeout(() => {
                    const next = this.read();
                    if (JSON.stringify(next) !== JSON.stringify(this.current)) {
                        this.current = next;
                        this.emit('change', next);
                    }
                }, 120);
            });
        } catch { /* watching is a nicety, not a requirement */ }
    }

    stop() {
        clearTimeout(this.debounce);
        this.watcher?.close();
        this.watcher = null;
    }
}

module.exports = { SchemeWatcher, SCHEME_PATH, FALLBACK };

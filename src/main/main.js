'use strict';

const {
    app, BrowserWindow, ipcMain, shell, protocol, Notification, clipboard, powerSaveBlocker,
} = require('electron');
const path = require('path');
const fs = require('fs');

const settings = require('./settings');
const { SchemeWatcher } = require('./scheme');
const { SoundCloud } = require('./sc-api');
const cookies = require('./cookies');
const datadome = require('./datadome');
const { Mpris } = require('./mpris');
const { AppTray } = require('./tray');
const { DiscordRpc, buildActivity } = require('./discord');

const RENDERER = path.join(__dirname, '..', 'renderer');

// Chromium publishes its own MPRIS interface for any playing <audio>, which would show
// up in Caelestia's bar as a second, half-working player next to ours.
app.commandLine.appendSwitch('disable-features', 'MediaSessionService');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

// Hosts the media proxy is allowed to reach: progressive MP3 comes from sndcdn.com,
// HLS playlists and their segments from soundcloud.cloud.
const MEDIA_HOST = /^https:\/\/[a-z0-9.-]+\.(sndcdn\.com|soundcloud\.cloud)\//i;

const sc = new SoundCloud();

/** Re-read the browser cookie jar (session token + DataDome) for the preferred browser. */
function browserJar() {
    const prefer = settings.get().preferredBrowser || 'brave';
    try {
        const results = cookies.findTokens({ prefer });
        return results.find((r) => r.token) || results.find((r) => r.datadome) || {};
    } catch {
        return {};
    }
}
sc.refreshCookies = async () => browserJar();

/**
 * A 403 from a write endpoint is DataDome, not SoundCloud saying no. Load soundcloud.com
 * in our own session and take the client id its tag sends; if even that is not enough
 * the renderer gets `captcha` back and we show the challenge (see api:call).
 */
sc.ddClientId = () => datadome.id();
sc.solveChallenge = async () => {
    try {
        return await datadome.ensureId({
            token: settings.get().token,
            datadome: browserJar().datadome,
            force: !!datadome.id(),   // the one we were using is evidently stale
        });
    } catch {
        return null;
    }
};
const schemeWatcher = new SchemeWatcher();
let win = null;
let mpris = null;
let tray = null;
let quitting = false;
let sleepBlockerId = null;
let lastPlayerState = {};
const discord = new DiscordRpc();
let discordUser = null;

// A private scheme lets us serve the UI from a real origin (so Web Audio and fetch
// behave) and proxy HLS, which SoundCloud's CDN serves without CORS headers.
protocol.registerSchemesAsPrivileged([{
    scheme: 'csc',
    privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        bypassCSP: false,
    },
}]);

const b64url = {
    encode: (s) => Buffer.from(s, 'utf8').toString('base64url'),
    decode: (s) => Buffer.from(s, 'base64url').toString('utf8'),
};

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
};

// Fontconfig exposes these variable fonts as static named instances, and Chromium then
// ignores custom axes - so `font-variation-settings: 'FILL' 1` silently does nothing and
// every icon renders outlined. Loading the .ttf directly through @font-face restores the
// axes. Only these specific files are reachable.
const SYSTEM_FONTS = {
    'material-symbols-rounded.ttf': [
        '/usr/share/fonts/TTF/MaterialSymbolsRounded[FILL,GRAD,opsz,wght].ttf',
        '/usr/share/fonts/material-symbols/MaterialSymbolsRounded[FILL,GRAD,opsz,wght].ttf',
    ],
    'rubik.ttf': [
        '/usr/share/fonts/TTF/Rubik%5Bwght%5D.ttf',
        '/usr/share/fonts/TTF/Rubik[wght].ttf',
    ],
    'rubik-italic.ttf': [
        '/usr/share/fonts/TTF/Rubik-Italic%5Bwght%5D.ttf',
        '/usr/share/fonts/TTF/Rubik-Italic[wght].ttf',
    ],
};

function resolveSystemFont(name) {
    for (const candidate of SYSTEM_FONTS[name] || [])
        if (fs.existsSync(candidate)) return candidate;
    return null;
}

async function handleMedia(url) {
    const target = b64url.decode(url.pathname.replace(/^\//, ''));
    if (!MEDIA_HOST.test(target))
        return new Response('Blocked', { status: 403 });

    const upstream = await fetch(target, { headers: { 'User-Agent': UA } });
    const type = upstream.headers.get('content-type') || '';
    const isPlaylist = /mpegurl/i.test(type) || /\.m3u8(\?|$)/.test(target);

    if (isPlaylist) {
        // Segment URLs inside the playlist are absolute and equally CORS-less,
        // so point them back through this proxy too.
        const body = (await upstream.text())
            .split('\n')
            .map((line) => {
                const t = line.trim();
                if (!t) return line;
                if (t.startsWith('#')) {
                    return line.replace(/URI="(https:\/\/[^"]+)"/g,
                        (_m, u) => `URI="csc://media/${b64url.encode(u)}"`);
                }
                return t.startsWith('http') ? `csc://media/${b64url.encode(t)}` : line;
            })
            .join('\n');
        return new Response(body, {
            status: upstream.status,
            headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' },
        });
    }

    return new Response(upstream.body, {
        status: upstream.status,
        headers: {
            'content-type': type || 'application/octet-stream',
            'access-control-allow-origin': '*',
        },
    });
}

const VENDOR_ROOT = path.join(__dirname, '..', '..', 'node_modules');

function handleApp(url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';

    if (rel.startsWith('/font/')) {
        const file = resolveSystemFont(path.basename(rel));
        if (!file) return new Response('Font not installed', { status: 404 });
        return new Response(fs.readFileSync(file), { headers: { 'content-type': 'font/ttf' } });
    }

    // /vendor/* maps into node_modules but is served from the app origin, so the
    // renderer's CSP does not have to allow a second origin just for hls.js.
    const root = rel.startsWith('/vendor/') ? VENDOR_ROOT : RENDERER;
    if (rel.startsWith('/vendor/')) rel = rel.slice('/vendor'.length);

    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root)) return new Response('Forbidden', { status: 403 });
    if (!fs.existsSync(file)) return new Response('Not found', { status: 404 });
    return new Response(fs.readFileSync(file), {
        headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' },
    });
}

function registerProtocol() {
    protocol.handle('csc', async (request) => {
        const url = new URL(request.url);
        try {
            if (url.host === 'media') return await handleMedia(url);
            if (url.host === 'app') return handleApp(url);
            return new Response('Not found', { status: 404 });
        } catch (e) {
            return new Response(String(e.message), { status: 502 });
        }
    });
}

function createWindow() {
    const cfg = settings.get();
    const bounds = cfg.windowBounds || { width: 1240, height: 820 };

    win = new BrowserWindow({
        ...bounds,
        minWidth: 900,
        minHeight: 600,
        frame: false,
        transparent: !!cfg.transparency,
        backgroundColor: cfg.transparency ? '#00000000' : '#131317',
        show: false,
        autoHideMenuBar: true,
        title: 'ApOSoundCloud',
        icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            backgroundThrottling: false,
        },
    });

    const query = [];
    if (process.env.CSC_DEMO === '1') query.push('demo=1');
    win.loadURL(`csc://app/index.html${query.length ? '?' + query.join('&') : ''}`);
    win.once('ready-to-show', () => {
        if (!settings.get().startHidden) win.show();
    });

    const saveBounds = () => {
        if (win && !win.isDestroyed() && !win.isMaximized())
            settings.set({ windowBounds: win.getBounds() });
    };
    win.on('resized', saveBounds);
    win.on('moved', saveBounds);
    win.on('closed', () => { win = null; });

    win.on('close', (e) => {
        saveBounds();
        // Closing the window is "put it away", not "stop the music" - unless the tray
        // is unavailable, in which case hiding would strand the app with no way back.
        if (!quitting && settings.get().closeToTray && tray?.tray) {
            e.preventDefault();
            win.hide();
            tray.rebuild(true);
        }
    });
    win.on('show', () => tray?.rebuild(true));
    win.on('hide', () => tray?.rebuild(true));

    // external links belong in the user's real browser, never in this window
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith('csc://app/')) {
            e.preventDefault();
            if (/^https?:/.test(url)) shell.openExternal(url);
        }
    });
}

function send(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function setupMpris() {
    const cfg = settings.get();
    if (!cfg.mpris) {
        mpris?.stop();
        mpris = null;
        return;
    }
    if (mpris) return;
    mpris = new Mpris((cmd, arg) => {
        if (cmd === 'raise') { showWindow(); return; }
        if (cmd === 'quit') { app.quit(); return; }
        send('player:command', { cmd, arg });
    });
    mpris.start();
}

function showWindow() {
    if (!win) { createWindow(); return; }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}

function toggleWindow() {
    if (win && win.isVisible() && !win.isMinimized()) win.hide();
    else showWindow();
}

function setupTray() {
    const cfg = settings.get();
    if (!cfg.tray) {
        tray?.stop();
        tray = null;
        return;
    }
    if (tray) return;
    tray = new AppTray({
        isVisible: () => !!win && win.isVisible() && !win.isMinimized(),
        onToggleWindow: toggleWindow,
        onQuit: () => { quitting = true; app.quit(); },
        onCommand: (cmd, arg) => {
            const track = lastPlayerState?.track;
            if (cmd === 'open-track') {
                if (track?.permalink) shell.openExternal(track.permalink);
                return;
            }
            if (cmd === 'copy-link') {
                if (track?.permalink) clipboard.writeText(track.permalink);
                return;
            }
            if (cmd === 'navigate') {
                showWindow();
                send('tray:navigate', arg);
                return;
            }
            send('player:command', { cmd, arg });
        },
    });
    tray.start();
    tray.update(lastPlayerState);
}

function setupDiscord() {
    const cfg = settings.get();
    if (!cfg.discordRpc || !String(cfg.discordAppId || '').trim()) {
        discord.stop();
        discordUser = null;
        return;
    }
    discord.start(String(cfg.discordAppId).trim());
    pushDiscord();
}

function pushDiscord() {
    if (!settings.get().discordRpc) return;
    discord.setActivity(buildActivity(lastPlayerState, {
        showButtons: settings.get().discordButtons,
    }));
}

/** Keep the machine awake while audio is actually playing. */
function updateSleepBlocker(playing) {
    const want = playing && settings.get().preventSleep;
    if (want && sleepBlockerId === null) {
        sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if (!want && sleepBlockerId !== null) {
        try { powerSaveBlocker.stop(sleepBlockerId); } catch { /* already stopped */ }
        sleepBlockerId = null;
    }
}

// ------------------------------------------------------------------ IPC

// Only these SoundCloud methods are reachable from the renderer.
const API_METHODS = new Set([
    'getMe', 'stream', 'likes', 'playlists', 'albums', 'likedPlaylists', 'following',
    'history', 'mixedSelections', 'search', 'playlist', 'user', 'userTracks',
    'resolve', 'hydrateTracks', 'nextPage', 'setLike', 'waveform', 'likedIds',
]);

function registerIpc() {
    ipcMain.handle('app:bootstrap', async () => {
        const cfg = settings.get();
        let me = null;
        if (cfg.token) {
            try {
                sc.setToken(cfg.token);
                sc.setBrowserCookies(browserJar());
                me = await sc.getMe();
                sc.me = me;
            } catch {
                me = null;   // stale token; the UI will offer to re-import
            }
        }
        if (!me && process.env.CSC_DEMO === '1') {
            me = { id: 0, username: 'demo', permalink: 'demo', followers_count: 0, avatar_url: null };
        }
        return {
            settings: cfg,
            scheme: schemeWatcher.current,
            me,
            version: app.getVersion(),
            mprisAvailable: !!mpris?.enabled,
        };
    });

    ipcMain.handle('settings:get', () => settings.get());
    ipcMain.handle('settings:set', (_e, patch) => {
        const next = settings.set(patch);
        if ('mpris' in patch) setupMpris();
        if ('tray' in patch) setupTray();
        if ('discordRpc' in patch || 'discordAppId' in patch || 'discordButtons' in patch) setupDiscord();
        if ('preventSleep' in patch) updateSleepBlocker(!!lastPlayerState.playing);
        return next;
    });

    ipcMain.handle('scheme:get', () => schemeWatcher.current);

    // ---- auth
    ipcMain.handle('auth:openLogin', async () => {
        await shell.openExternal('https://soundcloud.com/signin');
        return true;
    });

    ipcMain.handle('auth:listProfiles', () => cookies.listProfiles().map((p) => ({ label: p.label, kind: p.kind })));

    ipcMain.handle('auth:import', async () => {
        const prefer = settings.get().preferredBrowser || 'brave';
        let results;
        try {
            results = cookies.findTokens({ prefer });
        } catch (e) {
            return { ok: false, error: e.message, results: [] };
        }
        const report = results.map((r) => ({ label: r.label, found: !!r.token, error: r.error }));
        for (const r of results) {
            if (!r.token) continue;
            try {
                sc.setBrowserCookies(r);
                const me = await sc.verify(r.token);
                settings.set({ token: r.token });
                datadome.seed({ token: r.token, datadome: r.datadome }).catch(() => {});
                return { ok: true, me, from: r.label, results: report };
            } catch (e) {
                r.error = `token rejected (${e.status || e.message})`;
            }
        }
        return {
            ok: false,
            error: results.length
                ? 'No working session found in any browser profile.'
                : 'No browser profiles found.',
            results: report,
        };
    });

    ipcMain.handle('auth:setToken', async (_e, token) => {
        try {
            const me = await sc.verify(String(token || '').trim());
            settings.set({ token: String(token).trim() });
            datadome.seed({ token: String(token).trim() }).catch(() => {});
            return { ok: true, me };
        } catch (e) {
            return { ok: false, error: e.status === 401 ? 'Token rejected by SoundCloud.' : e.message };
        }
    });

    ipcMain.handle('auth:logout', () => {
        sc.setToken(null);
        settings.set({ token: null });
        return true;
    });

    // ---- api
    const apiFailure = (e) => ({
        ok: false,
        status: e.status || 0,
        captcha: !!e.captcha,
        error: e.captcha
            ? 'SoundCloud\u2019s bot check refused this, even after verifying. '
                + 'Try again in a moment.'
            : e.message,
    });

    ipcMain.handle('api:call', async (_e, { method, args = [] }) => {
        if (!API_METHODS.has(method)) throw new Error(`Method not allowed: ${method}`);
        try {
            return { ok: true, data: await sc[method](...args) };
        } catch (e) {
            if (!e.captcha || !win || win.isDestroyed()) return apiFailure(e);

            // Everything automatic has been tried inside sc.request(). Put SoundCloud's
            // own page up inside our window and let its DataDome tag sort it out; the
            // call the user asked for is retried until it goes through.
            let data;
            let done = false;
            const cleared = await datadome.showInline(win, {
                verify: async () => {
                    try {
                        data = await sc[method](...args);
                        done = true;
                        return true;
                    } catch {
                        return false;
                    }
                },
            }).catch(() => false);
            if (done || cleared) return { ok: true, data };
            return apiFailure(e);
        }
    });

    ipcMain.handle('media:streamUrl', async (_e, track) => {
        try {
            const info = await sc.streamUrl(track, settings.get().audioQuality);
            // HLS has no CORS headers, so it has to go through our proxy; progressive
            // MP3 does, and playing it directly avoids buffering it twice.
            const playable = info.protocol === 'hls'
                ? `csc://media/${b64url.encode(info.url)}`
                : info.url;
            return { ok: true, ...info, playable };
        } catch (e) {
            // `drm` lets the renderer grey the track out for good rather than
            // showing the same toast every time it is clicked
            return { ok: false, error: e.message, drm: !!e.drm };
        }
    });

    // ---- window chrome
    ipcMain.handle('win:minimize', () => win?.minimize());
    ipcMain.handle('win:maximize', () => {
        if (!win) return false;
        if (win.isMaximized()) win.unmaximize(); else win.maximize();
        return win.isMaximized();
    });
    ipcMain.handle('win:close', () => win?.close());
    ipcMain.handle('win:quit', () => { quitting = true; app.quit(); });
    ipcMain.handle('discord:status', () => ({
        enabled: !!settings.get().discordRpc,
        connected: discord.connected,
        user: discordUser,
    }));
    ipcMain.handle('shell:openExternal', (_e, url) => {
        if (/^https?:/.test(url)) shell.openExternal(url);
    });

    // ---- player -> MPRIS + notifications
    ipcMain.on('player:state', (_e, state) => {
        const prevId = lastPlayerState?.track?.id;
        lastPlayerState = state;
        mpris?.update(state);
        tray?.update(state);
        updateSleepBlocker(!!state.playing);
        pushDiscord();

        if (state.track && state.track.id !== prevId && settings.get().notifyOnTrackChange && state.playing) {
            try {
                new Notification({
                    title: state.track.title || 'Unknown track',
                    body: state.track.artist || '',
                    icon: state.track.artworkFile || undefined,
                    silent: true,
                }).show();
            } catch { /* no notification daemon */ }
        }
    });
    ipcMain.on('player:seeked', (_e, position) => mpris?.seeked(position));
}

// ------------------------------------------------------------------ lifecycle

if (!app.requestSingleInstanceLock()) {
    // Another instance owns the lock and has been raised instead. Say so: a silent exit
    // is indistinguishable from the app being broken, which is exactly how it looks when
    // the lock is left behind by a process that was killed rather than closed.
    console.log('ApOSoundCloud is already running - raising that window instead.');
    app.quit();
} else {
    app.on('second-instance', () => showWindow());

    app.whenReady().then(() => {
        // Every SoundCloud request goes through our own persistent session: it is where
        // the DataDome client id is harvested from a real page, and where its cookies
        // live. Sessions only exist once the app is ready.
        sc.setFetch(datadome.fetcher(), { sessionCookies: true });
        sc.pageFetch = (url, opts) => datadome.fetchInPage(url, opts);

        registerProtocol();
        registerIpc();
        setupMpris();
        setupTray();
        discord.on('connected', (user) => {
            discordUser = user ? `${user.username}` : 'ok';
            send('discord:status', { connected: true, user: discordUser });
        });
        discord.on('disconnected', () => {
            discordUser = null;
            send('discord:status', { connected: false });
        });
        discord.on('rpc-error', (message) => send('discord:status', { connected: false, error: message }));
        setupDiscord();

        schemeWatcher.start();
        schemeWatcher.on('change', (scheme) => send('scheme:changed', scheme));

        const cfg = settings.get();
        if (cfg.token) {
            sc.setToken(cfg.token);
            const jar = browserJar();
            sc.setBrowserCookies(jar);
            // hand the session the signed-in identity (and any cookie the user's own
            // browser already earned) without opening a window for it
            datadome.seed({ token: cfg.token, datadome: jar.datadome }).catch(() => {});
        }

        createWindow();

        // Fetch the DataDome client id in the background, well after the UI is up: the
        // first write of the session otherwise pays ~4 s for it, and a like should feel
        // instant. The page it loads is thrown away as soon as the header is seen.
        if (cfg.token) {
            setTimeout(() => {
                datadome.ensureId({ token: cfg.token, datadome: browserJar().datadome })
                    .catch(() => { /* the first write will try again */ });
            }, 8000);
        }

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });

    // With the tray enabled the app deliberately outlives its window.
    app.on('window-all-closed', () => {
        if (!settings.get().tray || !settings.get().closeToTray) app.quit();
    });
    app.on('before-quit', () => {
        quitting = true;
        schemeWatcher.stop();
        mpris?.stop();
        tray?.stop();
        discord.stop();
        updateSleepBlocker(false);
        settings.flush();
    });
}

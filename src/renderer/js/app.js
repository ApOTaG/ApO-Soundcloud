// Bootstraps the renderer and wires the shell, player and views together.

import { $, h, icon, clear, artwork, artistOf, fmtTime, debounce, toast, unwrap } from './util.js';
import { applyScheme } from './theme.js';
import { Player } from './player.js';
import { Waveform, Visualizer, Accent } from './viz.js';
import { paletteFromArtwork } from './palette.js';
import { bindSlider } from './controls.js';
import { VIEWS, hydratePlaylist } from './views.js';
import { renderSettings } from './settings-ui.js';
import { renderLogin } from './login.js';

const DESTINATIONS = [
    ['home', 'home', 'Home'],
    ['likes', 'favorite', 'Likes'],
    ['playlists', 'library_music', 'Playlists'],
    ['history', 'history', 'History'],
];

const app = {
    settings: null,
    me: null,
    player: null,
    liked: new Set(),
    route: { view: 'home', params: {} },
    navigate,
    playPlaylist,
};

let waveform = null;
let visualizer = null;
let scrubbing = false;
const accent = new Accent();
let reportTimer = null;

// ---------------------------------------------------------------- boot

async function main() {
    const boot = await window.csc.bootstrap();
    app.settings = boot.settings;
    app.me = boot.me;
    applyScheme(boot.scheme, boot.settings);

    window.csc.scheme.onChange((scheme) => applyScheme(scheme, app.settings));

    if (!app.me) {
        renderLogin($('#login-host'), (me) => {
            app.me = me;
            clear($('#login-host'));
            start();
        });
        return;
    }
    start();
}

function start() {
    app.player = new Player($('#audio'), app.settings);
    buildRail();
    wirePlaybar();
    wireChrome();
    wireKeyboard();
    wirePlayerEvents();
    wireMpris();
    wireDialogScroll();

    applyVizMode();
    waveform = new Waveform($('#wave-canvas'), accent);
    waveform.start();

    // The now-playing panel keeps its full-size layout while it is slid off screen, so
    // its two canvases - by far the most expensive ones - only draw while it is open.
    const npPanel = $('#nowplaying');
    const npOpen = () => npPanel.classList.contains('open');
    visualizer = new Visualizer(
        [
            { canvas: $('#viz-mini'), variant: 'mini' },
            { canvas: $('#viz-full'), variant: 'full', active: npOpen },
            { canvas: $('#viz-radial'), variant: 'radial', active: npOpen },
        ],
        () => app.player.analyser,
        () => (app.settings.showVisualizer ? app.settings.visualizerStyle : 'off'),
        accent,
    );
    visualizer.start();

    // backgroundThrottling is off so playback stays smooth, which also means rAF keeps
    // firing at full rate when the window is hidden to the tray. Nothing to draw for.
    document.addEventListener('visibilitychange', () => setCanvasesIdle(document.hidden));

    refreshLiked();
    navigate('home');
}

/** SoundCloud does not mark tracks as liked in list responses, so keep our own set. */
async function refreshLiked() {
    try {
        const ids = await unwrap(window.csc.api.likedIds());
        app.liked = new Set(ids);
        markLikedRows();
        renderPlaybar();
    } catch (e) {
        console.warn('[likes] could not load liked ids', e.message);
    }
}

/**
 * Optimistically toggle a like: flip the UI first, roll back if SoundCloud refuses.
 */
app.toggleLike = async (track) => {
    const id = track.id;
    const next = !app.liked.has(id);
    next ? app.liked.add(id) : app.liked.delete(id);
    markLikedRows();
    renderPlaybar();
    try {
        await unwrap(window.csc.api.setLike(id, next));
        toast(next ? 'Added to Likes' : 'Removed from Likes',
            { icon: next ? 'favorite' : 'heart_minus' });
    } catch (e) {
        next ? app.liked.delete(id) : app.liked.add(id);
        markLikedRows();
        renderPlaybar();
        // a bot check, not a refusal: worth saying so, since retrying usually works
        if (e.captcha) toast(e.message, { icon: 'shield_person', ms: 7000 });
        else toast(`Failed: ${e.message}`, { icon: 'error', ms: 4500 });
    }
};

/** Grey out tracks SoundCloud refuses to serve us a clear stream for. */
function markUnavailableRows() {
    const dead = app.player?.unplayable;
    if (!dead) return;
    for (const row of document.querySelectorAll('.track[data-track-id]')) {
        const on = dead.has(Number(row.dataset.trackId));
        row.classList.toggle('unavailable', on);
        if (on) row.title = 'SoundCloud only serves this track DRM-protected';
    }
}

function markLikedRows() {
    for (const row of document.querySelectorAll('.track[data-track-id]')) {
        const btn = row.querySelector('.actions .like');
        if (!btn) continue;
        const on = app.liked.has(Number(row.dataset.trackId));
        btn.classList.toggle('on', on);
        btn.querySelector('.icon')?.classList.toggle('fill', on);
    }
}

// ---------------------------------------------------------------- rail

function buildRail() {
    const rail = clear($('#rail'));

    for (const [view, ic, label] of DESTINATIONS) {
        rail.append(h('button.rail-item', {
            dataset: { view },
            onclick: () => navigate(view),
        }, h('div.pill', {}, icon(ic)), h('span.label', {}, label)));
    }

    rail.append(h('div.spacer'));
    rail.append(h('button.rail-item', {
        onclick: openSettings,
    }, h('div.pill', {}, icon('settings')), h('span.label', {}, 'Settings')));

    if (app.me) {
        rail.append(h('img.avatar', {
            src: artwork(app.me, 't120x120'),
            title: app.me.username,
            onclick: () => navigate('user', { id: app.me.id }),
        }));
    }
}

function markRail(view) {
    for (const el of document.querySelectorAll('.rail-item[data-view]'))
        el.classList.toggle('on', el.dataset.view === view);
}

// ---------------------------------------------------------------- routing

let navToken = 0;

// Pages behind the current one, newest last: {view, params, scroll}.
const hist = [];
let firstRender = true;

/**
 * @param opts.push   false for a refresh or a re-render, which should not become a
 *                    separate step in the history
 * @param opts.scroll offset to restore once the page has rendered (used by Back)
 */
async function navigate(view, params = {}, { push = true, scroll = 0 } = {}) {
    const fn = VIEWS[view];
    if (!fn) return;
    const token = ++navToken;

    const host = $('#view');
    // Typing in the search box re-navigates on every keystroke, and switching result
    // tabs is the same page with another filter; those replace each other instead of
    // stacking, so one press of Back leaves search altogether.
    const sameSearch = view === 'search' && app.route.view === 'search';
    const samePage = view === app.route.view
        && JSON.stringify(params) === JSON.stringify(app.route.params);
    if (push && !firstRender && !sameSearch && !samePage)
        hist.push({ view: app.route.view, params: app.route.params, scroll: host.scrollTop });
    firstRender = false;

    app.route = { view, params };
    markRail(view);
    markBack();

    clear(host);
    host.scrollTop = 0;
    host.classList.remove('view-enter');
    void host.offsetWidth;            // restart the entry animation
    host.classList.add('view-enter');

    const inner = h('div');
    host.append(inner);
    await fn(app, params, inner);
    if (token !== navToken) return;   // a newer navigation won

    markLikedRows();
    markPlayingRows();
    markUnavailableRows();
    if (scroll) host.scrollTop = scroll;
}

function goBack() {
    const prev = hist.pop();
    if (!prev) return;
    // the search box is part of the page state, so it travels back with it
    const input = $('#search-input');
    if (prev.view === 'search') input.value = prev.params.q || '';
    else if (app.route.view === 'search') input.value = '';
    $('#search-clear').hidden = !input.value;
    navigate(prev.view, prev.params, { push: false, scroll: prev.scroll });
}

function markBack() {
    $('#btn-back').disabled = !hist.length;
}

async function playPlaylist(pl) {
    try {
        const full = await unwrap(window.csc.api.playlist(pl.id));
        const tracks = await hydratePlaylist(full);
        if (!tracks.length) return toast('This playlist has no playable tracks', { icon: 'error' });
        app.player.setQueue(tracks, 0, full.title);
    } catch (e) {
        toast(e.message, { icon: 'error' });
    }
}

// ---------------------------------------------------------------- window chrome

function wireChrome() {
    $('#win-min').onclick = () => window.csc.win.minimize();
    $('#win-max').onclick = () => window.csc.win.maximize();
    $('#win-close').onclick = () => window.csc.win.close();
    $('#btn-back').onclick = goBack;
    $('#btn-refresh').onclick = () => navigate(app.route.view, app.route.params, { push: false });

    const input = $('#search-input');
    const clearBtn = $('#search-clear');
    const run = debounce((q) => {
        if (q.trim()) navigate('search', { q, kind: app.route.params.kind || 'tracks' });
    }, 420);

    input.addEventListener('input', () => {
        clearBtn.hidden = !input.value;
        run(input.value);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') navigate('search', { q: input.value });
        if (e.key === 'Escape') { input.value = ''; clearBtn.hidden = true; input.blur(); }
    });
    clearBtn.onclick = () => { input.value = ''; clearBtn.hidden = true; input.focus(); };

    // the back/forward buttons on a mouse arrive as ordinary mouse events in Chromium
    document.addEventListener('mouseup', (e) => {
        if (e.button === 3) { e.preventDefault(); goBack(); }
    });

    // settings dialog + scrim
    $('#settings-close').onclick = closeOverlays;
    $('#scrim').onclick = closeOverlays;

    // now playing
    $('#pb-expand').onclick = toggleNowPlaying;
    $('#pb-art').onclick = toggleNowPlaying;
    $('#np-close').onclick = () => $('#nowplaying').classList.remove('open');
    $('#np-like').onclick = () => $('#pb-like').click();
    $('#np-queue').onclick = () => $('#pb-queue').click();
    $('#np-open').onclick = () => {
        const t = app.player.current;
        if (t?.permalink_url) window.csc.openExternal(t.permalink_url);
    };

    // queue drawer
    $('#pb-queue').onclick = () => {
        const q = $('#queue');
        q.classList.toggle('open');
        if (q.classList.contains('open')) renderQueue();
    };
    $('#queue-close').onclick = () => $('#queue').classList.remove('open');
    $('#queue-clear').onclick = () => { app.player.clearQueue(); renderQueue(); };
}

// Row hover transitions fire for every row that slides under a stationary cursor; mute
// them while the list is actually moving.
let scrollIdle = null;
function wireDialogScroll() {
    const body = $('#settings-body');
    body.addEventListener('scroll', () => {
        body.classList.add('scrolling');
        clearTimeout(scrollIdle);
        scrollIdle = setTimeout(() => body.classList.remove('scrolling'), 120);
    }, { passive: true });
}

function openSettings() {
    renderSettings(app, $('#settings-body'));
    $('#settings-dialog').classList.add('open');
    $('#scrim').classList.add('open');
    setCanvasesIdle(true);
}

function closeOverlays() {
    $('#settings-dialog').classList.remove('open');
    $('#scrim').classList.remove('open');
    setCanvasesIdle(false);
}

/**
 * The scrim blurs everything behind it, so every visualiser frame forces the compositor
 * to re-blur the whole window. Nothing back there is legible anyway - park the canvases
 * while a dialog is open and the dialog stays responsive.
 */
function setCanvasesIdle(idle) {
    if (idle || document.hidden) {
        visualizer?.stop();
        waveform?.stop();
    } else {
        visualizer?.start();
        if (waveform) { waveform.dirty = true; waveform.start(); }
    }
}

function toggleNowPlaying() {
    if (!app.player.current) return;
    $('#nowplaying').classList.toggle('open');
}

/** Only one full-size visualiser should be in the layout at a time. */
function applyVizMode() {
    document.documentElement.dataset.viz =
        app.settings.showVisualizer ? app.settings.visualizerStyle : 'off';
}

/**
 * Tint the visuals from the cover art. Falls back to the desktop palette when the
 * setting is off or the artwork carries no usable hue (black and white covers).
 */
async function applyTrackAccent(track) {
    if (app.settings.visualizerColorSource !== 'artwork') {
        accent.setArtwork(null);
        return;
    }
    const url = artwork(track, 't500x500');
    if (!url) {
        accent.setArtwork(null);
        return;
    }
    const pair = await paletteFromArtwork(url);
    // a newer track may have started while the artwork was decoding
    if (app.player.current?.id === track?.id) accent.setArtwork(pair);
}

app.onSettingsChanged = (patch) => {
    // settings.set() hands back a fresh object, so the player would keep reading a stale one
    if (app.player) app.player.settings = app.settings;
    if ('maxVolume' in patch) app.player?.refreshVolume();
    if ('visualizerStyle' in patch || 'showVisualizer' in patch) applyVizMode();
    if ('visualizerColorSource' in patch) applyTrackAccent(app.player.current);
    if ('showVisualizer' in patch || 'visualizerStyle' in patch) {
        if (app.settings.showVisualizer) app.player.ensureAnalyser();
        else visualizer.stop(), visualizer.start();
    }
    if ('compactRows' in patch) navigate(app.route.view, app.route.params, { push: false });
};

// ---------------------------------------------------------------- playbar

function wirePlaybar() {
    const p = app.player;

    $('#pb-play').onclick = () => p.toggle();
    $('#pb-next').onclick = () => p.next({ user: true });
    $('#pb-prev').onclick = () => p.previous();
    $('#pb-shuffle').onclick = () => p.toggleShuffle();
    $('#pb-repeat').onclick = () => p.cycleRepeat();
    $('#pb-mute').onclick = () => p.toggleMute();

    $('#pb-like').onclick = () => {
        const t = p.current;
        if (t) app.toggleLike(t);
    };

    const vol = bindSlider($('#vol-slider'), {
        value: app.player.volume,
        onInput: (v) => p.setVolume(v),
        // writing settings on every pointermove would hit the disk queue continuously
        onChange: () => report(),
    });
    app._volSlider = vol;

    // waveform seeking: click to jump, or press and drag to scrub. The seek itself is
    // committed on release so an HLS stream is not re-buffered on every pointer sample.
    const wave = $('#pb-wave');
    const hover = $('#wave-hover');
    const fractionAt = (e) => {
        const r = wave.getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    };
    const previewAt = (f) => {
        hover.style.left = `${f * 100}%`;
        waveform.setHover(f);
        waveform.setProgress(f);
        $('#pb-time').textContent = fmtTime(f * p.duration);
    };

    wave.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !p.current) return;
        e.preventDefault();
        scrubbing = true;
        wave.classList.add('scrubbing');
        wave.setPointerCapture(e.pointerId);
        previewAt(fractionAt(e));
    });
    wave.addEventListener('pointermove', (e) => {
        const f = fractionAt(e);
        if (scrubbing) return previewAt(f);
        hover.style.left = `${f * 100}%`;
        waveform.setHover(f);
    });
    const endScrub = (e, commit) => {
        if (!scrubbing) return;
        scrubbing = false;
        wave.classList.remove('scrubbing');
        try { wave.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        if (commit) p.seekFraction(fractionAt(e));
        renderTime();
    };
    wave.addEventListener('pointerup', (e) => endScrub(e, true));
    wave.addEventListener('pointercancel', (e) => endScrub(e, false));
    wave.addEventListener('pointerleave', () => { if (!scrubbing) waveform.setHover(null); });
}

function renderPlaybar() {
    const p = app.player;
    const t = p.current;

    $('#pb-play-icon').textContent = p.loading ? 'hourglass_empty' : (p.playing ? 'pause' : 'play_arrow');
    $('#pb-title').textContent = t ? (t.title || 'Untitled') : 'Nothing playing';
    $('#pb-artist').textContent = t ? artistOf(t) : '';

    const art = artwork(t, 't120x120');
    const artBox = $('#pb-art');
    const artImg = $('#pb-art-img');
    if (art) {
        artImg.src = art;
        artBox.classList.remove('no-art');
    } else {
        artImg.removeAttribute('src');
        artBox.classList.add('no-art');
    }
    artImg.onerror = () => artBox.classList.add('no-art');

    $('#pb-shuffle').classList.toggle('on', p.shuffle);
    $('#pb-repeat').classList.toggle('on', p.repeat !== 'None');
    $('#pb-repeat').querySelector('.icon').textContent = p.repeat === 'Track' ? 'repeat_one' : 'repeat';

    const isLiked = !!t && app.liked.has(t.id);
    $('#pb-like').querySelector('.icon').classList.toggle('fill', isLiked);
    $('#pb-like').classList.toggle('on', isLiked);
    $('#pb-like').disabled = !t;

    const muted = p.audio.muted || p.volume === 0;
    $('#pb-mute').querySelector('.icon').textContent =
        muted ? 'volume_off' : (p.volume < 0.5 ? 'volume_down' : 'volume_up');

    // now playing panel
    $('#np-title').textContent = t ? (t.title || 'Untitled') : '—';
    $('#np-artist').textContent = t ? artistOf(t) : '';
    const big = artwork(t, 't500x500');
    if (big) {
        $('#np-art').src = big;
        $('#np-backdrop').style.backgroundImage = `url("${big}")`;
    }
    $('#np-art').classList.toggle('paused', !p.playing);
    $('#nowplaying').classList.toggle('playing', p.playing);
    $('#np-context').textContent = p.context ? `Playing from ${p.context}` : '';
    $('#np-like').classList.toggle('on', isLiked);
    $('#np-like').querySelector('.icon').classList.toggle('fill', isLiked);
}

/** Cheap partial update: dragging the volume slider must not repaint the whole bar. */
function renderVolume() {
    const p = app.player;
    const muted = p.audio.muted || p.volume === 0;
    $('#pb-mute').querySelector('.icon').textContent =
        muted ? 'volume_off' : (p.volume < 0.5 ? 'volume_down' : 'volume_up');
}

function renderTime() {
    if (scrubbing) return;   // the pointer owns the position until it is released
    const p = app.player;
    const d = p.duration;
    $('#pb-time').textContent = fmtTime(p.position);
    $('#pb-dur').textContent = fmtTime(d);
    waveform.setProgress(d > 0 ? p.position / d : 0);
}

// ---------------------------------------------------------------- queue

function renderQueue() {
    const list = clear($('#queue-list'));
    const p = app.player;
    if (!p.order.length) {
        list.append(h('div.empty', {}, icon('queue_music'), h('div', {}, 'Queue is empty')));
        return;
    }
    p.order.forEach((trackIdx, pos) => {
        const t = p.queue[trackIdx];
        if (!t) return;
        const dead = p.unplayable.has(t.id);
        list.append(h('div.track', {
            class: [pos === p.orderPos ? 'playing' : '', dead ? 'unavailable' : ''].filter(Boolean).join(' '),
            onclick: () => { if (!dead) { p.playAt(pos); renderQueue(); } },
        },
            h('div.art', {}, h('img', { src: artwork(t, 't50x50'), alt: '', loading: 'lazy' })),
            h('div.meta', {},
                h('span.title.ellipsis', {}, t.title || 'Untitled'),
                h('span.sub.ellipsis', {}, artistOf(t))),
            h('div.actions', {},
                h('button.ibtn.sm', {
                    onclick: (e) => { e.stopPropagation(); p.removeAt(pos); renderQueue(); },
                }, icon('close', 'sm'))),
        ));
    });
}

// ---------------------------------------------------------------- player events

function wirePlayerEvents() {
    const p = app.player;

    p.addEventListener('track', async () => {
        renderPlaybar();
        markPlayingRows();
        renderQueue();
        waveform.setSamples(null);
        applyTrackAccent(p.current);
        report();

        const t = p.current;
        if (!t?.waveform_url) return;
        try {
            const data = await unwrap(window.csc.api.waveform(t.waveform_url));
            if (p.current?.id === t.id) waveform.setSamples(data);
        } catch { /* the seek bar falls back to a placeholder */ }
    });

    p.addEventListener('state', () => {
        renderPlaybar();
        markPlayingRows();
        report();
        if (p.playing) p.resumeContext();
    });

    p.addEventListener('time', renderTime);
    p.addEventListener('volume', () => {
        renderVolume();
        app._volSlider?.set(p.audio.muted ? 0 : p.volume);
        reportThrottled();
        persistVolume();
    });
    p.addEventListener('queue', () => { renderQueue(); report(); });
    p.addEventListener('unplayable', (e) => {
        markUnavailableRows();
        renderQueue();
        persistUnplayable();
        const name = e.detail?.title ? `“${e.detail.title}”` : 'That track';
        toast(`${name} is DRM-protected on SoundCloud and cannot play here`,
            { icon: 'lock', ms: 7000 });
    });
    p.addEventListener('error', (e) => {
        // a full sentence (DRM, missing hls.js) explains itself and needs longer on screen
        const msg = String(e.detail || 'Playback error');
        const long = msg.length > 60;
        toast(long ? msg : `Error: ${msg}`, { icon: 'error', ms: long ? 9000 : 5000 });
    });
    p.addEventListener('snipped', () => toast('Only a 30 second preview is available', { icon: 'info' }));

    p.addEventListener('queue-exhausted', async () => {
        if (!app.settings.autoplayRelated) return;
        const last = p.queue[p.order[p.order.length - 1]];
        if (!last) return;
        try {
            const related = await unwrap(window.csc.api.search(artistOf(last), 'tracks', 20));
            const fresh = (related.collection || [])
                .filter((t) => t?.id && !p.queue.some((q) => q.id === t.id))
                .slice(0, 10);
            if (!fresh.length) return;
            p.enqueue(fresh);
            p.next();
            toast('Continuing with similar tracks', { icon: 'auto_mode' });
        } catch { /* nothing to continue with */ }
    });

    // keep MPRIS position roughly in sync without spamming the bus
    reportTimer = setInterval(() => { if (p.playing) report(); }, 1000);
}

/** Keep row highlighting in sync without re-rendering the whole list. */
function markPlayingRows() {
    const id = app.player.current?.id;
    const playing = app.player.playing;
    for (const row of document.querySelectorAll('.track[data-track-id]')) {
        const isCurrent = id !== undefined && row.dataset.trackId === String(id);
        row.classList.toggle('playing', isCurrent);
        row.querySelector('.eq')?.classList.toggle('paused', !playing);
        const overlayIcon = row.querySelector('.overlay .icon');
        if (overlayIcon) overlayIcon.textContent = isCurrent && playing ? 'pause' : 'play_arrow';
    }
}

function report() {
    const snapshot = app.player.snapshot();
    // the tray shows a "Liked" checkbox, and only the renderer knows the set
    snapshot.liked = !!(snapshot.track && app.liked.has(snapshot.track.id));
    window.csc.player.report(snapshot);
}

/** Remember dead tracks across restarts so lists are greyed out from the first paint. */
const persistUnplayable = debounce(() => {
    window.csc.settings.set({ unplayableTracks: [...app.player.unplayable].slice(-500) });
}, 400);

const persistVolume = debounce(() => {
    window.csc.settings.set({ volume: app.player.volume });
}, 500);

let reportPending = null;
/** Coalesce bursts of state changes into one D-Bus update per frame budget. */
function reportThrottled() {
    if (reportPending) return;
    reportPending = setTimeout(() => {
        reportPending = null;
        report();
    }, 200);
}

// ---------------------------------------------------------------- MPRIS commands

function wireMpris() {
    window.csc.player.onTrayNavigate((target) => {
        if (target === 'settings') openSettings();
        else navigate(target);
    });

    window.csc.player.onCommand(({ cmd, arg }) => {
        const p = app.player;
        switch (cmd) {
            case 'play': p.play(); break;
            case 'pause': p.pause(); break;
            case 'playpause': p.toggle(); break;
            case 'stop': p.stop(); break;
            case 'next': p.next({ user: true }); break;
            case 'previous': p.previous(); break;
            case 'seek': p.seek(arg); break;
            case 'setPosition': p.seek(arg); break;
            // volume set from outside (the bar's media widget, media keys) is a real
            // user action and is remembered like any other
            case 'volume': p.setVolume(arg); break;
            case 'shuffle': if (arg !== p.shuffle) p.toggleShuffle(); break;
            case 'shuffle-toggle': p.toggleShuffle(); break;
            case 'loop': p.repeat = arg; p.emit('state'); break;
            case 'like': if (p.current) app.toggleLike(p.current); break;
            default: break;
        }
    });
}

// ---------------------------------------------------------------- keyboard

function wireKeyboard() {
    document.addEventListener('keydown', (e) => {
        const typing = e.target.tagName === 'INPUT' || e.target.isContentEditable;
        const p = app.player;

        if (e.key === 'Escape') {
            closeOverlays();
            $('#nowplaying').classList.remove('open');
            $('#queue').classList.remove('open');
            return;
        }
        if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
        if (e.ctrlKey && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            $('#search-input').focus();
            $('#search-input').select();
            return;
        }
        if (e.ctrlKey && e.key === ',') { e.preventDefault(); openSettings(); return; }
        if (e.ctrlKey && e.key.toLowerCase() === 'q') { e.preventDefault(); window.csc.win.quit(); return; }
        if (typing) return;

        if (e.key === ' ') { e.preventDefault(); p.toggle(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); e.ctrlKey ? p.next({ user: true }) : p.seek(p.position + 5); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); e.ctrlKey ? p.previous() : p.seek(p.position - 5); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); p.setVolume(p.volume + 0.05); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); p.setVolume(p.volume - 0.05); }
        else if (e.key.toLowerCase() === 's') p.toggleShuffle();
        else if (e.key.toLowerCase() === 'r') p.cycleRepeat();
        else if (e.key.toLowerCase() === 'm') p.toggleMute();
        else if (e.key.toLowerCase() === 'q') $('#pb-queue').click();
    });
}

window.addEventListener('beforeunload', () => clearInterval(reportTimer));

main().catch((e) => {
    console.error(e);
    document.body.append(h('pre', { style: { padding: '24px', color: 'red' } }, String(e.stack || e)));
});

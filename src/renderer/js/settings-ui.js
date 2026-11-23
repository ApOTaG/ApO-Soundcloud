// The settings dialog.

import { h, icon, clear, artwork, toast } from './util.js';
import { slider, toggle, segmented, textField } from './controls.js';
import { applyScheme, schemeName } from './theme.js';

const ACCENTS = [
    '#c2c1ff', '#a8c7fa', '#7fd1c1', '#a6d78a', '#ffd68a',
    '#ffb59b', '#ff9ecb', '#d0bcff', '#89ddff', '#f28b82',
];

function row(name, desc, control, opts = {}) {
    return h('div.setting', { class: opts.column ? 'column' : '' },
        h('div.text', {}, h('span.name', {}, name), desc ? h('span.desc', {}, desc) : null),
        h('div.control', {}, control),
    );
}

function group(title, ...rows) {
    return h('div.settings-group', {},
        h('h3', {}, title),
        h('div.items', {}, rows.filter(Boolean)),
    );
}

export function renderSettings(app, host) {
    clear(host);
    const s = app.settings;

    // Persist and re-theme on every change; settings.js debounces the disk write.
    const update = async (patch, { rerender = false } = {}) => {
        app.settings = await window.csc.settings.set(patch);
        applyScheme(null, app.settings);
        app.onSettingsChanged?.(patch);
        if (rerender) renderSettings(app, host);
    };

    // A dragging slider fires dozens of events a second. Awaiting an IPC round trip on
    // each one is what makes the dialog feel stuck, so paint from the local copy
    // immediately and let the main process catch up in the background.
    let queued = {};
    let queueTimer = null;
    const preview = (patch) => {
        Object.assign(app.settings, patch);
        applyScheme(null, app.settings);
        Object.assign(queued, patch);
        clearTimeout(queueTimer);
        queueTimer = setTimeout(() => {
            const flush = queued;
            queued = {};
            window.csc.settings.set(flush);
            app.onSettingsChanged?.(flush);
        }, 150);
    };

    const pct = (v) => `${Math.round(v * 100)}%`;

    // ---------------------------------------------------------- appearance
    const opacityCtl = slider({
        min: 0.4, max: 1, value: s.opacity,
        onInput: (v) => { valueOpacity.textContent = pct(v); preview({ opacity: v }); },
    });
    const valueOpacity = h('span.value', {}, pct(s.opacity));

    const roundCtl = slider({
        min: 0, max: 2, value: s.roundingScale,
        onInput: (v) => { valueRound.textContent = `${v.toFixed(2)}x`; preview({ roundingScale: v }); },
    });
    const valueRound = h('span.value', {}, `${(s.roundingScale ?? 1).toFixed(2)}x`);

    const animCtl = slider({
        min: 0, max: 2.5, value: s.animationScale,
        onInput: (v) => { valueAnim.textContent = v < 0.02 ? 'off' : `${v.toFixed(2)}x`; preview({ animationScale: v }); },
    });
    const valueAnim = h('span.value', {}, s.animationScale < 0.02 ? 'off' : `${(s.animationScale ?? 1).toFixed(2)}x`);

    const swatches = h('div.swatches', {}, ACCENTS.map((c) =>
        h('div.swatch', {
            class: s.customAccent?.toLowerCase() === c ? 'on' : '',
            style: { background: c },
            onclick: () => update({ customAccent: c, themeSource: 'custom' }, { rerender: true }),
        })));

    host.append(
        group('Appearance',
            row('Colour source',
                'Caelestia reads ~/.local/state/caelestia/scheme.json, so the app recolours with your wallpaper.',
                segmented([['caelestia', 'Caelestia'], ['custom', 'Custom']], s.themeSource,
                    (v) => update({ themeSource: v }, { rerender: true }))),
            s.themeSource === 'custom'
                ? row('Accent', 'Surfaces still come from the Caelestia scheme.', swatches, { column: false })
                : null,
            row('Window transparency', 'Needs a restart so Hyprland can blur behind it.',
                toggle(s.transparency, (v) => {
                    update({ transparency: v });
                    toast('Restart the app to apply', { icon: 'restart_alt' });
                })),
            row('Background opacity', null, [opacityCtl.el, valueOpacity]),
            row('Corner rounding', "Multiplier on Caelestia's tokens (1x matches the shell).", [roundCtl.el, valueRound]),
            row('Animation speed', 'Multiplier on the durations. 0 disables motion entirely.',
                [animCtl.el, valueAnim]),
            row('Font', null,
                segmented([['Rubik', 'Rubik'], ['Noto Sans', 'Noto Sans'], ['JetBrainsMono NF', 'JetBrains']],
                    s.fontSans, (v) => update({ fontSans: v }))),
            row('Compact rows', 'Fits more tracks on screen.',
                toggle(s.compactRows, (v) => update({ compactRows: v }))),
            row('Visualiser',
                'Halo draws waves around the cover art in the full-screen player.',
                segmented(
                    [['bars', 'Bars'], ['wave', 'Wave'], ['radial', 'Halo'], ['off', 'Off']],
                    s.visualizerStyle,
                    (v) => update({ visualizerStyle: v, showVisualizer: v !== 'off' }))),
            row('Visualiser colour',
                'From artwork retints the visualiser and seek bar for every track. Black and white covers keep the theme palette.',
                segmented([['artwork', 'From artwork'], ['theme', 'From theme']], s.visualizerColorSource,
                    (v) => update({ visualizerColorSource: v }))),
        ),
    );

    // ---------------------------------------------------------- playback
    // amplitude -> dB, which is the only honest way to say how much quieter this is
    const db = (v) => (v >= 1 ? '0 dB' : `${(20 * Math.log10(Math.max(v, 0.0001))).toFixed(1)} dB`);
    const volCtl = slider({
        min: 0.1, max: 1, value: s.maxVolume ?? 0.5,
        onInput: (v) => { valueVol.textContent = db(v); preview({ maxVolume: v }); },
    });
    const valueVol = h('span.value', { style: { minWidth: '64px' } }, db(s.maxVolume ?? 0.5));

    host.append(
        group('Playback',
            row('Volume limit',
                'How loud the playbar slider is at 100%. The slider itself tapers by ear '
                + 'rather than linearly, so its lower half is genuinely quiet.',
                [volCtl.el, valueVol]),
            row('Quality',
                'Best is 160 kbit/s AAC over HLS. Compatible is plain 128 kbit/s MP3, no MSE involved.',
                segmented([['best', 'Best'], ['compatible', 'Compatible']], s.audioQuality,
                    (v) => { update({ audioQuality: v }); toast('Applies from the next track', { icon: 'graphic_eq' }); })),
            row('Continue with similar tracks',
                "When the queue runs out, pull in SoundCloud's recommendations.",
                toggle(s.autoplayRelated, (v) => update({ autoplayRelated: v }))),
        ),
    );

    // ---------------------------------------------------------- integration
    host.append(
        group('System integration',
            row('MPRIS', 'The media widget and lyrics in the Caelestia bar, plus media keys.',
                toggle(s.mpris, (v) => {
                    update({ mpris: v });
                    toast(v ? 'MPRIS enabled' : 'MPRIS disabled', { icon: 'settings_input_antenna' });
                })),
            row('Track change notifications', 'Through the Caelestia notification daemon.',
                toggle(s.notifyOnTrackChange, (v) => update({ notifyOnTrackChange: v }))),
            row('Tray icon', 'Control playback from the Caelestia bar.',
                toggle(s.tray, (v) => update({ tray: v }))),
            row('Close to tray',
                'The close button hides the window and playback continues. Quit from the tray menu or Ctrl+Q.',
                toggle(s.closeToTray, (v) => update({ closeToTray: v }))),
            row('Start hidden', 'No window on launch, just the tray icon.',
                toggle(s.startHidden, (v) => update({ startHidden: v }))),
            row('Keep the system awake', 'While something is playing.',
                toggle(s.preventSleep, (v) => update({ preventSleep: v }))),
            row('Discord Rich Presence',
                'Show what you are listening to in Discord, with cover art, a progress bar and a link to the track.',
                toggle(s.discordRpc, (v) => update({ discordRpc: v }, { rerender: true }))),
            s.discordRpc ? h('div.setting.column', {},
                h('div.text', {},
                    h('span.name', {}, 'Discord Application ID'),
                    h('span.desc', {},
                        'Discord renders the status as "Listening to <the application name>", so the ID has to '
                        + 'be your own. Go to discord.com/developers/applications → New Application → name it '
                        + 'ApOSoundCloud → copy the Application ID from General Information.'),
                ),
                h('div.row', { style: { gap: 'var(--s-s)', alignItems: 'center' } },
                    textField(s.discordAppId, {
                        placeholder: '1234567890123456789',
                        width: '280px',
                        onChange: (v) => update({ discordAppId: v }),
                    }),
                    h('button.btn.text', {
                        onclick: () => window.csc.openExternal('https://discord.com/developers/applications'),
                    }, 'Open portal'),
                    h('span.value', { id: 'discord-status', style: { minWidth: 'auto' } }, '…'),
                ),
            ) : null,
            s.discordRpc ? row('"Open on SoundCloud" button', 'Shown under the status in Discord.',
                toggle(s.discordButtons, (v) => update({ discordButtons: v }))) : null,
            row('Browser for sign-in', 'Where to read the SoundCloud session from.',
                segmented([['brave', 'Brave'], ['zen', 'Zen'], ['firefox', 'Firefox'], ['chrom', 'Chromium']],
                    s.preferredBrowser, (v) => update({ preferredBrowser: v }))),
        ),
    );

    if (s.discordRpc) {
        const paint = (st) => {
            const el = host.querySelector('#discord-status');
            if (!el) return;
            if (st?.connected) {
                el.textContent = st.user ? `connected: ${st.user}` : 'connected';
                el.style.color = 'var(--primary)';
            } else if (st?.error) {
                el.textContent = st.error;
                el.style.color = 'var(--error)';
            } else {
                el.textContent = s.discordAppId ? 'no connection to Discord' : 'Application ID required';
                el.style.color = 'var(--on-surface-variant)';
            }
        };
        window.csc.discord.status().then(paint);
        window.csc.discord.onStatus(paint);
    }

    // ---------------------------------------------------------- account
    const me = app.me;
    host.append(
        group('Account',
            h('div.setting', {},
                me ? h('img', {
                    src: artwork(me, 't120x120'), alt: '',
                    style: { width: '44px', height: '44px', borderRadius: '999px', objectFit: 'cover' },
                }) : icon('account_circle', 'lg'),
                h('div.text', {},
                    h('span.name', {}, me?.username || 'Not signed in'),
                    h('span.desc', {}, me ? `${me.followers_count ?? 0} followers · ${me.permalink || ''}` : '—'),
                ),
                h('div.control', {},
                    h('button.btn.tonal', {
                        onclick: async () => {
                            toast('Looking for a session in your browsers…', { icon: 'travel_explore' });
                            const res = await window.csc.auth.import();
                            if (res.ok) {
                                app.me = res.me;
                                toast(`Session refreshed from “${res.from}”`, { icon: 'check_circle' });
                                renderSettings(app, host);
                            } else {
                                toast(res.error, { icon: 'error', ms: 5000 });
                            }
                        },
                    }, icon('sync'), 'Refresh session'),
                    h('button.btn.danger', {
                        onclick: async () => {
                            await window.csc.auth.logout();
                            location.reload();
                        },
                    }, 'Sign out'),
                ),
            ),
        ),
    );

    // ---------------------------------------------------------- about
    host.append(
        group('About',
            row('Colour scheme', 'From caelestia-shell.', h('span.value', { style: { minWidth: 'auto' } }, schemeName())),
            row('Settings file', null,
                h('span.value', { class: 'mono', style: { minWidth: 'auto' } }, '~/.config/caelestia-soundcloud/settings.json')),
            row('Keyboard shortcuts',
                'Space play/pause · ←/→ seek 5s · Ctrl+←/→ track · Ctrl+F search · Ctrl+, settings · Ctrl+Q quit · Esc close',
                h('span')),
        ),
    );
}

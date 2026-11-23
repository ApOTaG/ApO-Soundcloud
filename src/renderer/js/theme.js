// Turns Caelestia's scheme.json plus the user's appearance settings into CSS variables.

const camelToKebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

const toHex = (rgb) => '#' + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');

/** Relative luminance, used only to decide between light and dark foregrounds. */
function luminance(hex) {
    const [r, g, b] = hexToRgb(hex).map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const readableOn = (hex) => (luminance(hex) > 0.45 ? '#101014' : '#ffffff');

function mix(a, b, t) {
    const ra = hexToRgb(a);
    const rb = hexToRgb(b);
    return toHex(ra.map((c, i) => c + (rb[i] - c) * t));
}

let lastScheme = null;
let lastSettings = null;

export function applyScheme(scheme, settings) {
    lastScheme = scheme || lastScheme;
    lastSettings = settings || lastSettings;
    if (!lastScheme || !lastSettings) return;

    varCache.clear();
    const root = document.documentElement;
    const colours = { ...lastScheme.colours };

    // A custom accent replaces the scheme's primary ramp but keeps its surfaces, so the
    // app still sits comfortably on the desktop's background.
    if (lastSettings.themeSource === 'custom' && lastSettings.customAccent) {
        const accent = lastSettings.customAccent;
        const dark = (lastScheme.mode || 'dark') === 'dark';
        colours.primary = accent.replace('#', '');
        colours.onPrimary = readableOn(accent).replace('#', '');
        colours.primaryContainer = mix(accent, dark ? '#000000' : '#ffffff', 0.35).replace('#', '');
        colours.onPrimaryContainer = readableOn(mix(accent, dark ? '#000000' : '#ffffff', 0.35)).replace('#', '');
        colours.secondaryContainer = mix(accent, '#' + colours.surfaceContainerHigh, 0.7).replace('#', '');
        colours.onSecondaryContainer = readableOn(mix(accent, '#' + colours.surfaceContainerHigh, 0.7)).replace('#', '');
        colours.tertiary = mix(accent, '#ff9ad5', 0.45).replace('#', '');
    }

    for (const [key, value] of Object.entries(colours)) {
        if (typeof value !== 'string') continue;
        root.style.setProperty(`--${camelToKebab(key)}`, value.startsWith('#') ? value : `#${value}`);
    }

    root.style.setProperty('--opacity', String(lastSettings.transparency ? lastSettings.opacity : 1));
    root.style.setProperty('--rounding-scale', String(lastSettings.roundingScale ?? 1));
    root.style.setProperty('--anim-scale', String(lastSettings.animationScale ?? 1));
    // Rubik is loaded as a real variable face; keep that in front of the system name.
    const sans = lastSettings.fontSans || 'Rubik';
    const stack = sans === 'Rubik'
        ? "'Rubik Var', 'Rubik', 'Noto Sans', system-ui, sans-serif"
        : `'${sans}', 'Noto Sans', system-ui, sans-serif`;
    root.style.setProperty('--font-sans', stack);

    root.dataset.transparency = lastSettings.transparency ? 'on' : 'off';
    root.dataset.motion = (lastSettings.animationScale ?? 1) === 0 ? 'off' : 'on';
    root.dataset.compact = lastSettings.compactRows ? 'on' : 'off';
    root.dataset.mode = lastScheme.mode || 'dark';
}

/**
 * Current value of a themed CSS variable, for canvas drawing.
 *
 * Cached: getComputedStyle() flushes pending style changes, so calling it from a 60 fps
 * canvas loop forced a full style recalculation on every frame - and the more of the DOM
 * was in flux (a dialog opening, rows re-rendering) the more that cost. The values only
 * change when applyScheme() rewrites them, so the cache is dropped there.
 */
const varCache = new Map();

export function cssVar(name) {
    let v = varCache.get(name);
    if (v === undefined) {
        v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888888';
        varCache.set(name, v);
    }
    return v;
}

export function schemeName() {
    return lastScheme ? `${lastScheme.name} · ${lastScheme.flavour} · ${lastScheme.variant}` : 'unknown';
}

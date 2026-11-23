// Small DOM and formatting helpers used across the renderer.

/** Terse element builder: h('div.card', {onclick}, child, child). */
export function h(spec, props = {}, ...children) {
    const [tag, ...classes] = spec.split('.');
    const el = document.createElement(tag || 'div');
    if (classes.length) el.className = classes.join(' ');

    for (const [k, v] of Object.entries(props || {})) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'style') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'html') el.innerHTML = v;
        else if (k in el && k !== 'list') el[k] = v;
        else el.setAttribute(k, v);
    }

    for (const c of children.flat(4)) {
        if (c === null || c === undefined || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

export const icon = (name, cls = '') => h(`span.icon${cls ? '.' + cls.split(' ').join('.') : ''}`, {}, name);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
}

/** Seconds -> "3:07" (or "1:03:07"). */
export function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec % 60);
    const m = Math.floor(sec / 60) % 60;
    const hr = Math.floor(sec / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return hr ? `${hr}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function fmtCount(n) {
    if (!n) return '0';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.0', '') + 'K';
    return String(n);
}

/**
 * SoundCloud serves several artwork sizes off one URL template.
 * size: 't50x50' | 't120x120' | 't500x500' | 'original'
 */
export function artwork(entity, size = 't500x500') {
    const raw = entity?.artwork_url || entity?.calculated_artwork_url
        || entity?.avatar_url || entity?.user?.avatar_url || entity?.tracks?.[0]?.artwork_url;
    if (!raw) return '';
    // ...-large.jpg -> ...-t500x500.jpg ($2 is the extension, not the old size)
    return raw.replace(/-(large|original|badge|tiny|small|crop|t\d+x\d+)\.(jpg|png)/, `-${size}.$2`);
}

export const artistOf = (t) => t?.user?.username || t?.publisher_metadata?.artist || 'Unknown artist';

/** api-v2 durations are milliseconds. */
export const durationOf = (t) => (t?.duration || t?.full_duration || 0) / 1000;

export function debounce(fn, ms) {
    let t = null;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
}

let toastHost = null;
export function toast(message, { icon: ic = 'info', ms = 3200 } = {}) {
    toastHost ||= document.getElementById('toasts');
    const el = h('div.toast', {}, icon(ic, 'sm'), h('span', {}, message));
    toastHost.append(el);
    setTimeout(() => {
        el.classList.add('leaving');
        el.addEventListener('animationend', () => el.remove(), { once: true });
    }, ms);
}

/** Unwrap the {ok, data} envelope the main process returns for API calls. */
export async function unwrap(promise) {
    const res = await promise;
    if (res && res.ok === false)
        throw Object.assign(new Error(res.error || 'Request failed'),
            { status: res.status, captcha: !!res.captcha });
    return res?.data !== undefined ? res.data : res;
}

// Interactive M3 controls: slider, switch, segmented button.

import { h } from './util.js';

/**
 * Wire pointer dragging onto a `.slider` element (created by `slider()` or present in
 * the HTML). Returns a handle with `set(value)` so external state can drive it.
 */
export function bindSlider(el, { min = 0, max = 1, value = 0, onInput, onChange } = {}) {
    const fill = el.querySelector('.fill');
    const knob = el.querySelector('.knob');
    let current = value;
    let dragging = false;

    // Pointer events can outpace the compositor; coalesce writes into one per frame.
    let frame = null;
    let pending = null;
    const render = (v) => {
        pending = v;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            const pct = ((pending - min) / (max - min)) * 100;
            fill.style.width = `${pct}%`;
            knob.style.left = `${pct}%`;
        });
    };

    const valueAt = (clientX) => {
        const rect = el.getBoundingClientRect();
        const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return min + f * (max - min);
    };

    const down = (e) => {
        dragging = true;
        el.classList.add('dragging');
        el.setPointerCapture(e.pointerId);
        current = valueAt(e.clientX);
        render(current);
        onInput?.(current);
    };
    const move = (e) => {
        if (!dragging) return;
        current = valueAt(e.clientX);
        render(current);
        onInput?.(current);
    };
    const up = (e) => {
        if (!dragging) return;
        dragging = false;
        el.classList.remove('dragging');
        try { el.releasePointerCapture(e.pointerId); } catch { /* already released */ }
        onChange?.(current);
    };

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const step = (max - min) / 25;
        current = Math.max(min, Math.min(max, current + (e.deltaY < 0 ? step : -step)));
        render(current);
        onInput?.(current);
        onChange?.(current);
    }, { passive: false });

    render(current);
    return {
        el,
        set(v) {
            if (dragging) return;   // never fight the user's finger
            current = v;
            render(v);
        },
        get value() { return current; },
    };
}

export function slider(opts) {
    const el = h('div.slider', {}, h('div.track', {}, h('div.fill')), h('div.knob'));
    const handle = bindSlider(el, opts);
    return { el, handle };
}

export function toggle(checked, onChange) {
    const el = h('button.switch', {
        role: 'switch',
        'aria-checked': String(!!checked),
        onclick: () => {
            const next = el.getAttribute('aria-checked') !== 'true';
            el.setAttribute('aria-checked', String(next));
            onChange(next);
        },
    });
    return el;
}

export function segmented(options, value, onChange) {
    const el = h('div.segmented', {}, options.map(([val, label]) =>
        h('button', {
            class: val === value ? 'on' : '',
            onclick: () => {
                [...el.children].forEach((c) => c.classList.remove('on'));
                el.children[options.findIndex(([v]) => v === val)].classList.add('on');
                onChange(val);
            },
        }, label)));
    return el;
}

/** Single-line text input styled like the rest of the settings controls. */
export function textField(value, { placeholder = '', onChange, width = '230px' } = {}) {
    const el = h('input.token-input', {
        type: 'text',
        value: value || '',
        placeholder,
        spellcheck: false,
        style: { width },
        oninput: () => onChange?.(el.value.trim()),
    });
    return el;
}

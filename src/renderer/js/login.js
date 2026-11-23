// First-run login.
//
// Deliberately no embedded webview: Google refuses OAuth inside one ("this browser or
// app may not be secure") and SoundCloud's anti-bot rejects Electron's user agent. The
// user signs in with the browser they already use, and we import the resulting session.

import { h, icon, clear } from './util.js';

export function renderLogin(host, onSuccess) {
    clear(host);

    const status = h('div.status', {});
    const setStatus = (text, kind = '') => {
        status.className = `status ${kind}`;
        clear(status);
        status.append(text instanceof Node ? text : document.createTextNode(text));
    };

    const stepOpen = step(1, 'Sign in to SoundCloud in your browser',
        'Your normal browser opens, already carrying your Google account. Signing in with Google works there.');
    const stepImport = step(2, 'Import the session here',
        'The app reads the oauth_token cookie from your browser profile. Your password is never involved.');

    const importBtn = h('button.btn', {
        onclick: async () => {
            importBtn.disabled = true;
            setStatus(h('span.row', { style: { gap: '8px' } },
                h('div.spinner', { style: { width: '16px', height: '16px', borderWidth: '2px' } }),
                'Looking for a session in your browser profiles…'));

            const res = await window.csc.auth.import();
            importBtn.disabled = false;

            if (res.ok) {
                stepOpen.classList.add('done');
                stepImport.classList.add('done');
                setStatus(`Done — signed in as ${res.me.username} (from “${res.from}”).`, 'ok');
                setTimeout(() => onSuccess(res.me), 600);
                return;
            }

            const details = (res.results || [])
                .map((r) => `${r.found ? '✓' : '✗'} ${r.label}${r.error ? ` — ${r.error}` : ''}`)
                .join('\n');
            setStatus(h('div', {},
                h('div', {}, res.error),
                details ? h('pre', {
                    class: 'mono',
                    style: {
                        margin: '10px 0 0', textAlign: 'left', fontSize: '11px',
                        whiteSpace: 'pre-wrap', opacity: '0.8',
                    },
                }, details) : null,
                h('div', { style: { marginTop: '10px' } },
                    'If you have only just signed in, quit the browser completely — it buffers new cookies in '
                    + 'memory and writes them out on exit — then try again.'),
            ), 'error');
            manual.hidden = false;
        },
    }, icon('download'), 'Find and sign in');

    // Escape hatch for locked keyrings or an unusual browser setup.
    const tokenField = h('input.token-input', {
        type: 'text',
        placeholder: 'oauth_token, e.g. 2-294273-…',
        spellcheck: false,
    });
    const manual = h('div', { hidden: true, style: { position: 'relative', width: 'min(520px, 100%)' } },
        h('div', {
            style: {
                fontSize: 'var(--t-body-s)', color: 'var(--on-surface-variant)',
                textAlign: 'left', lineHeight: '1.5', marginBottom: '8px',
            },
        },
            'Fallback: on soundcloud.com open DevTools (F12) → Application → Cookies → ',
            h('span.mono', {}, 'https://soundcloud.com'), ' → copy the value of ', h('span.mono', {}, 'oauth_token'), '.'),
        h('div.row', { style: { gap: '8px' } },
            tokenField,
            h('button.btn.tonal', {
                onclick: async () => {
                    const res = await window.csc.auth.setToken(tokenField.value);
                    if (res.ok) {
                        setStatus(`Done — signed in as ${res.me.username}.`, 'ok');
                        setTimeout(() => onSuccess(res.me), 600);
                    } else {
                        setStatus(res.error, 'error');
                    }
                },
            }, 'Sign in')),
    );

    host.append(h('div.login', {},
        h('div.glow'),
        h('div.mark', {}, icon('graphic_eq', 'xl')),
        h('h1', {}, 'ApOSoundCloud'),
        h('p', {}, 'Signing in happens in your real browser, which is why Google never calls this an '
            + '“insecure app” and SoundCloud never throws its “unknown error”.'),
        h('div.steps', {},
            stepOpen,
            h('div.row', { style: { justifyContent: 'center', gap: '10px' } },
                h('button.btn.tonal', {
                    onclick: () => {
                        window.csc.auth.openLogin();
                        stepOpen.classList.add('done');
                        setStatus('Sign in over there, then come back and press “Find and sign in”.');
                    },
                }, icon('open_in_new'), 'Open soundcloud.com'),
            ),
            stepImport,
            h('div.row', { style: { justifyContent: 'center', gap: '10px' } }, importBtn),
        ),
        status,
        manual,
        h('button.btn.text', {
            style: { position: 'relative' },
            onclick: () => { manual.hidden = !manual.hidden; },
        }, 'Enter a token manually'),
    ));
}

function step(n, name, desc) {
    return h('div.step', {},
        h('div.num', {}, String(n)),
        h('div.body', {}, h('div.name', {}, name), h('div.desc', {}, desc)),
    );
}

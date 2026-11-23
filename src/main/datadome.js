'use strict';
// SoundCloud puts DataDome in front of its write endpoints. Reads sail through, but a
// PUT or DELETE without a `datadome` cookie comes back 403 with a captcha URL, and that
// cookie is handed out by DataDome's client-side tag - fetching a page from Node never
// produces one, which is why "like" kept failing on a machine whose browser profile had
// no datadome cookie to borrow.
//
// We do have a real Chromium here, so earn the cookie ourselves: load soundcloud.com in
// a private, persistent Electron session, let the tag run, and send the writes from that
// same session. Because the requests go out through the session, DataDome's rotating
// Set-Cookie is stored automatically and survives restarts.

const { session, BrowserWindow, WebContentsView, net } = require('electron');

const PARTITION = 'persist:soundcloud';
const HOME = 'https://soundcloud.com/discover';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

let earning = null;    // in-flight attempt, so parallel writes share one window
let clientId = null;   // the DataDome client id the site's own tag sends
let inline = null;     // an in-flight inline challenge, so writes share one
let inlineView = null; // SoundCloud's page while it is shown inside the app window
let listening = false;

/**
 * SoundCloud runs DataDome with `sessionByHeader`, so what identifies a client is the
 * `x-datadome-clientid` header its tag attaches, not the `datadome` cookie. Measured
 * against the live API: the same PUT is 403 without that header and 200 with it. The
 * tag only exists on a real page, so watch what the page sends and keep the value.
 */
function listen(ses) {
    if (listening) return;
    listening = true;
    ses.webRequest.onBeforeSendHeaders(
        { urls: ['https://api-v2.soundcloud.com/*', 'https://graph.soundcloud.com/*'] },
        (details, callback) => {
            for (const [k, v] of Object.entries(details.requestHeaders)) {
                if (k.toLowerCase() === 'x-datadome-clientid' && v) clientId = v;
            }
            callback({ requestHeaders: details.requestHeaders });
        },
    );
}

/** The client id we hold, if any. */
function id() {
    return clientId;
}

/** The session every SoundCloud request goes through. Only valid after app ready. */
function scSession() {
    const s = session.fromPartition(PARTITION);
    s.setUserAgent(UA);
    listen(s);
    return s;
}

async function cookie() {
    try {
        const [c] = await scSession().cookies.get({ url: 'https://soundcloud.com', name: 'datadome' });
        return c?.value || null;
    } catch {
        return null;
    }
}

/** Put a cookie into the session, ignoring the ones SoundCloud will not accept. */
async function put(name, value) {
    if (!value) return;
    try {
        await scSession().cookies.set({
            url: 'https://soundcloud.com',
            name,
            value,
            domain: '.soundcloud.com',
            path: '/',
            secure: true,
            expirationDate: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
        });
    } catch { /* malformed value, nothing to do about it */ }
}

/**
 * The client id, fetched by loading a real SoundCloud page if we do not have one yet.
 * `force` throws away the one we hold, for when the API says it is no longer good.
 */
async function ensureId({ token = null, datadome: dd = null, force = false } = {}) {
    await seed({ token, datadome: dd });
    if (force) clientId = null;
    if (clientId) return clientId;
    await earn({ visible: false });
    return clientId;
}

/**
 * Line the session up to look like the signed-in browser it claims to be: the OAuth
 * session cookie, plus any datadome cookie the user's own browser already earned.
 */
async function seed({ token, datadome } = {}) {
    await put('oauth_token', token);
    if (datadome && !(await cookie())) await put('datadome', datadome);
}

/**
 * Load soundcloud.com in this session so DataDome's tag issues a cookie.
 * Hidden by default; `visible` shows the window so a captcha can be solved by hand.
 * Resolves with the cookie, or null if none appeared.
 */
function earn({ visible = false, timeoutMs = visible ? 180000 : 20000, parent = null } = {}) {
    if (earning) return earning;

    earning = (async () => {
        const win = new BrowserWindow({
            show: visible,
            parent: visible && parent && !parent.isDestroyed() ? parent : undefined,
            width: 520,
            height: 680,
            title: 'SoundCloud verification',
            autoHideMenuBar: true,
            webPreferences: {
                partition: PARTITION,
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
            },
        });
        try {
            win.loadURL(HOME, { userAgent: UA });
            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
                if (win.isDestroyed()) break;
                // The page's own calls to hooked endpoints carry the header, which
                // usually lands within a second of the document loading. Waiting for
                // the cookie instead returns far too early - we already have one, and
                // it is not what the API is checking.
                if (clientId) {
                    // Let the page settle before handing the id over. Used the instant
                    // it appears - while the document is still issuing its first
                    // requests - the API still answers 403; a moment later the same id
                    // is accepted, and keeps working.
                    await delay(1500);
                    return clientId;
                }
                await delay(200);
            }
            return clientId;
        } finally {
            if (!win.isDestroyed()) win.destroy();
        }
    })();

    earning.catch(() => null).then(() => { earning = null; });
    return earning;
}

/**
 * Run a request from inside a real soundcloud.com page.
 *
 * Last resort for a write DataDome will not let through from `net.fetch`: in the page
 * the request carries the site's own runtime - its DataDome tag, its exact header set,
 * its cookies as first-party - which is as close to "a person clicked like" as we can
 * get. The window is thrown away afterwards; a SoundCloud page is not cheap to keep.
 */
async function fetchInPage(url, { method = 'GET', headers = {} } = {}) {
    // If SoundCloud's page is already open inside the app, send it from there: that is
    // the page whose DataDome tag can put a challenge on screen and clear it.
    const live = inlineView && !inlineView.webContents.isDestroyed()
        ? inlineView.webContents
        : null;
    const win = live ? null : new BrowserWindow({
        show: false,
        webPreferences: {
            partition: PARTITION,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    const wc = live || win.webContents;
    try {
        if (win) {
            await win.loadURL(HOME, { userAgent: UA });
            await delay(1500);                 // let the page's own scripts settle
        }
        // fetch() refuses to set these; the page supplies them itself
        const safe = {};
        for (const [k, v] of Object.entries(headers))
            if (!/^(user-agent|origin|referer|cookie|host)$/i.test(k)) safe[k] = v;
        return await wc.executeJavaScript(`
            fetch(${JSON.stringify(String(url))}, {
                method: ${JSON.stringify(method)},
                credentials: 'include',
                headers: ${JSON.stringify(safe)},
            }).then(async (r) => ({ status: r.status, body: await r.text() }))
              .catch((e) => ({ status: 0, body: String(e && e.message) }))
        `);
    } catch (e) {
        return { status: 0, body: String(e && e.message) };
    } finally {
        if (win && !win.isDestroyed()) win.destroy();
    }
}

const BANNER_H = 34;

/**
 * Find DataDome's challenge in the page and leave nothing else visible.
 *
 * Runs in the page on every poll, and is written to be idempotent. Ancestors are hidden
 * by hiding each one's *other* children rather than by moving the challenge in the DOM:
 * re-parenting an iframe reloads it, which would throw away a half-solved captcha.
 * Returns the challenge's size, or null while there is nothing to show.
 */
const CROP_JS = `(() => {
    const el = document.querySelector(
        'iframe[src*="captcha-delivery.com"], iframe[src*="datadome"],'
        + ' [id*="captcha" i], [class*="captcha" i], [id*="datadome" i]');
    if (!el) return null;
    const hide = (n) => n.style.setProperty('display', 'none', 'important');
    let node = el;
    for (let up = 0; node && node.parentElement && up < 40; up++) {
        const parent = node.parentElement;
        for (const sib of parent.children)
            if (sib !== node && sib.id !== 'csc-verify-note') hide(sib);
        parent.style.setProperty('background', 'transparent', 'important');
        parent.style.setProperty('overflow', 'visible', 'important');
        node = parent;
    }
    // fixed rather than re-parented, for the same reason
    el.style.setProperty('position', 'fixed', 'important');
    el.style.setProperty('left', '0', 'important');
    el.style.setProperty('top', '${BANNER_H}px', 'important');   // room for the note
    el.style.setProperty('margin', '0', 'important');
    el.style.setProperty('z-index', '2147483646', 'important');

    if (!document.getElementById('csc-verify-note')) {
        const bar = document.createElement('div');
        bar.id = 'csc-verify-note';
        bar.textContent = 'SoundCloud asked to verify \u2014 this closes itself. Esc to cancel.';
        bar.style.cssText = 'position:fixed;inset:0 0 auto 0;z-index:2147483647;'
            + 'height:${BANNER_H}px;display:flex;align-items:center;justify-content:center;'
            + 'font:500 12px/1 system-ui,sans-serif;background:#1b1b1f;color:#e5e1e9';
        // in the body, not on <html>: elements outside the body are not rendered
        document.body.append(bar);
    }
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
})()`;

/**
 * Show SoundCloud's own page inside the app window and let its DataDome tag do the
 * talking.
 *
 * This is the shape other SoundCloud clients get for free: they *are* the web page, so
 * the tag lives in it and puts its challenge on screen where the user already is. We
 * only need that in the rare case where a write is refused even with a client id, so the
 * page is brought in as a view over the app's own window rather than a second window
 * that looks like a stray browser. While it is up, `fetchInPage` routes through it, which
 * is what lets the tag see the blocked request and answer for it.
 */
function showInline(parent, { verify, timeoutMs = 5 * 60 * 1000 } = {}) {
    if (!parent || parent.isDestroyed() || !verify) return Promise.resolve(false);
    if (inline) return inline;

    inline = (async () => {
        const view = new WebContentsView({
            webPreferences: {
                partition: PARTITION,
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
            },
        });
        inlineView = view;
        view.setBackgroundColor('#00000000');
        view.setBorderRadius(16);
        view.setVisible(false);            // nothing is shown unless a challenge appears
        parent.contentView.addChildView(view);
        view.setBounds({ x: 0, y: 0, width: 480, height: 600 });

        let cancelled = false;
        view.webContents.on('before-input-event', (_e, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape') cancelled = true;
        });

        /** Centre a panel of this size over the app window. */
        const place = (w, h) => {
            if (parent.isDestroyed()) return;
            const [cw, ch] = parent.getContentSize();
            const width = Math.min(w, cw - 48);
            const height = Math.min(h, ch - 48);
            view.setBounds({
                x: Math.round((cw - width) / 2),
                y: Math.round((ch - height) / 2),
                width,
                height,
            });
        };
        const onResize = () => {
            if (shown) place(shown.width, shown.height);
        };
        let shown = null;
        parent.on('resize', onResize);

        try {
            await view.webContents.loadURL(HOME, { userAgent: UA });
            // The page is only ever a host for the challenge, so strip it back before
            // anything can be seen: the tag runs just as happily on a blank one.
            await view.webContents.insertCSS(`
                html, body { background: transparent !important; }
                body { overflow: hidden !important; }
            `).catch(() => {});

            const deadline = Date.now() + timeoutMs;
            let blockedSince = 0;
            while (Date.now() < deadline) {
                await delay(1200);
                if (cancelled || parent.isDestroyed() || view.webContents.isDestroyed()) break;
                if (await verify().catch(() => false)) return true;
                if (!blockedSince) blockedSince = Date.now();

                // Look for the challenge and, once it is up, show that and nothing else.
                const box = await view.webContents.executeJavaScript(CROP_JS).catch(() => null);
                if (box) {
                    shown = { width: box.w + 4, height: box.h + BANNER_H };
                    place(shown.width, shown.height);
                    view.setVisible(true);
                } else if (!shown && Date.now() - blockedSince > 12000) {
                    // No challenge we recognise. Rather than leave the user with nothing
                    // to act on, show the page whole and let them work it out.
                    shown = { width: 520, height: 680 };
                    place(shown.width, shown.height);
                    view.setVisible(true);
                }
            }
            return false;
        } catch {
            return false;
        } finally {
            parent.off('resize', onResize);
            inlineView = null;
            try { parent.contentView.removeChildView(view); } catch { /* already gone */ }
            view.webContents.close();
        }
    })();

    inline.catch(() => false).then(() => { inline = null; });
    return inline;
}

/**
 * fetch() bound to the session, so cookies are sent, and DataDome's rotating cookie is
 * stored, without any of it being assembled by hand.
 */
function fetcher() {
    const s = scSession();
    return (url, opts = {}) => net.fetch(String(url), {
        ...opts,
        session: s,
        useSessionCookies: true,
        credentials: 'include',
    });
}

module.exports = {
    cookie, id, ensureId, earn, seed, fetcher, fetchInPage, showInline, PARTITION, UA,
};

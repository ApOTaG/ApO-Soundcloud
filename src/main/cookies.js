'use strict';
// Reads the SoundCloud oauth_token out of a real browser profile.
//
// The whole point of this module: SoundCloud's login (and especially "Sign in with
// Google") refuses to run inside an embedded webview, so we never show one. The user
// logs in with their normal browser and we lift the resulting session cookie.

const { execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();

// Chromium's Linux crypto: PBKDF2-HMAC-SHA1(password, "saltysalt", 1 iteration, 16 bytes),
// then AES-128-CBC with an IV of sixteen spaces.
const SALT = 'saltysalt';
const IV = Buffer.alloc(16, ' ');

function deriveKey(password) {
    return crypto.pbkdf2Sync(password, SALT, 1, 16, 'sha1');
}

function stripPkcs7(buf) {
    if (!buf.length) return buf;
    const pad = buf[buf.length - 1];
    if (pad > 0 && pad <= 16 && pad <= buf.length) {
        // only strip if every padding byte matches, otherwise it wasn't padding
        for (let i = buf.length - pad; i < buf.length; i++)
            if (buf[i] !== pad) return buf;
        return buf.subarray(0, buf.length - pad);
    }
    return buf;
}

// Chromium >= 130 prefixes the plaintext with sha256(host_key) to bind a cookie to its
// domain. Older builds don't. Detect rather than guess.
function stripDomainHash(buf, hostKey) {
    if (buf.length <= 32) return buf;
    const expect = crypto.createHash('sha256').update(hostKey).digest();
    return buf.subarray(0, 32).equals(expect) ? buf.subarray(32) : buf;
}

function decryptChromium(encHex, hostKey, key) {
    const buf = Buffer.from(encHex, 'hex');
    if (buf.length < 4) return null;
    const version = buf.subarray(0, 3).toString('ascii');
    if (version !== 'v10' && version !== 'v11') return null;
    try {
        const d = crypto.createDecipheriv('aes-128-cbc', key, IV);
        d.setAutoPadding(false);
        let out = Buffer.concat([d.update(buf.subarray(3)), d.final()]);
        out = stripDomainHash(stripPkcs7(out), hostKey);
        const s = out.toString('utf8');
        // a wrong key yields binary garbage; real cookie values are printable ASCII
        return /^[\x20-\x7e]*$/.test(s) ? s : null;
    } catch {
        return null;
    }
}

// Candidate master passwords, best first. Chromium falls back to the literal string
// "peanuts" when no keyring is available (--password-store=basic).
function chromiumSecrets(appName) {
    const out = [];
    const tries = [
        ['lookup', 'application', appName],
        ['lookup', 'xdg:schema', 'chrome_libsecret_os_crypt_password_v2', 'application', appName],
        ['lookup', 'xdg:schema', 'chrome_libsecret_os_crypt_password_v1', 'application', appName],
    ];
    for (const args of tries) {
        try {
            const v = execFileSync('secret-tool', args, {
                encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
            });
            if (v && v.length) out.push(v.replace(/\n$/, ''));
        } catch { /* keyring locked, absent, or no such entry */ }
    }
    out.push('peanuts');
    return [...new Set(out)];
}

// The browser holds a lock on its cookie DB, and it is usually in WAL mode, so read a
// snapshot of the whole DB rather than the live file.
function snapshot(dbPath) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csc-cookies-'));
    const dest = path.join(dir, 'db.sqlite');
    fs.copyFileSync(dbPath, dest);
    for (const suffix of ['-wal', '-shm', '-journal']) {
        if (fs.existsSync(dbPath + suffix))
            fs.copyFileSync(dbPath + suffix, dest + suffix);
    }
    return { dest, dir };
}

function sqlite(dbPath, sql) {
    const { dest, dir } = snapshot(dbPath);
    try {
        const out = execFileSync('sqlite3', ['-readonly', '-noheader', '-separator', '\x1f', dest, sql], {
            encoding: 'utf8', timeout: 15000, maxBuffer: 32 * 1024 * 1024,
        });
        return out.split('\n').filter(Boolean).map((l) => l.split('\x1f'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function globDirs(parent, filter = () => true) {
    try {
        return fs.readdirSync(parent, { withFileTypes: true })
            .filter((e) => e.isDirectory() && filter(e.name))
            .map((e) => path.join(parent, e.name));
    } catch {
        return [];
    }
}

// ---------------------------------------------------------------- Chromium family

function chromiumProfiles() {
    const roots = [
        [path.join(HOME, '.config/BraveSoftware/Brave-Browser'), 'brave', 'Brave'],
        [path.join(HOME, '.config/BraveSoftware/Brave-Browser-Beta'), 'brave', 'Brave Beta'],
        [path.join(HOME, '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'), 'brave', 'Brave (Flatpak)'],
        [path.join(HOME, '.config/google-chrome'), 'chrome', 'Chrome'],
        [path.join(HOME, '.config/chromium'), 'chromium', 'Chromium'],
        [path.join(HOME, '.config/vivaldi'), 'vivaldi', 'Vivaldi'],
        [path.join(HOME, '.config/microsoft-edge'), 'chrome', 'Edge'],
    ];
    const profiles = [];
    for (const [root, appName, label] of roots) {
        if (!fs.existsSync(root)) continue;
        const dirs = ['Default', ...globDirs(root, (n) => /^Profile \d+$/.test(n)).map((d) => path.basename(d))];
        for (const name of dirs) {
            const db = path.join(root, name, 'Cookies');
            if (fs.existsSync(db))
                profiles.push({ db, appName, kind: 'chromium', label: `${label} — ${name}` });
        }
    }
    return profiles;
}

function readChromium(profile) {
    const rows = sqlite(profile.db,
        "SELECT host_key, name, hex(encrypted_value), value FROM cookies " +
        "WHERE host_key LIKE '%soundcloud.com';");
    if (!rows.length) return {};

    // Try each candidate master password and keep the one that actually decrypts.
    let best = {};
    for (const secret of chromiumSecrets(profile.appName)) {
        const key = deriveKey(secret);
        const jar = {};
        for (const [hostKey, name, encHex, plain] of rows) {
            const value = plain || decryptChromium(encHex, hostKey, key);
            if (value) jar[name] = value;
        }
        if (Object.keys(jar).length > Object.keys(best).length) best = jar;
        if (best.oauth_token) break;
    }
    return best;
}

// ---------------------------------------------------------------- Firefox family
// Firefox stores cookies in plain sqlite, so there is nothing to decrypt.

function firefoxProfiles() {
    const roots = [
        [path.join(HOME, '.zen'), 'Zen'],
        [path.join(HOME, '.mozilla/firefox'), 'Firefox'],
        [path.join(HOME, '.librewolf'), 'LibreWolf'],
        [path.join(HOME, '.var/app/app.zen_browser.zen/.zen'), 'Zen (Flatpak)'],
        [path.join(HOME, '.var/app/org.mozilla.firefox/.mozilla/firefox'), 'Firefox (Flatpak)'],
    ];
    const profiles = [];
    for (const [root, label] of roots) {
        for (const dir of globDirs(root)) {
            const db = path.join(dir, 'cookies.sqlite');
            if (fs.existsSync(db))
                profiles.push({ db, kind: 'firefox', label: `${label} — ${path.basename(dir)}` });
        }
    }
    return profiles;
}

function readFirefox(profile) {
    const rows = sqlite(profile.db,
        "SELECT name, value FROM moz_cookies WHERE host LIKE '%soundcloud.com';");
    return Object.fromEntries(rows.map(([name, value]) => [name, value]));
}

// ---------------------------------------------------------------- public API

function listProfiles() {
    return [...chromiumProfiles(), ...firefoxProfiles()];
}

/**
 * Scan every browser profile we can find and return each oauth_token discovered.
 * Preferred browsers are tried first so the caller can just take the first hit.
 */
function findTokens({ prefer = 'brave' } = {}) {
    const profiles = listProfiles();
    const rank = (p) => {
        const l = p.label.toLowerCase();
        return l.includes(prefer.toLowerCase()) ? 0 : 1;
    };
    profiles.sort((a, b) => rank(a) - rank(b));

    const found = [];
    for (const p of profiles) {
        let jar = {};
        let error = null;
        try {
            jar = (p.kind === 'chromium' ? readChromium(p) : readFirefox(p)) || {};
        } catch (e) {
            error = e.message;
        }
        found.push({
            label: p.label,
            kind: p.kind,
            token: jar.oauth_token || null,
            // DataDome guards SoundCloud's write endpoints; its cookie has to come from
            // a browser that actually solved the challenge.
            datadome: jar.datadome || null,
            error,
        });
    }
    return found;
}

module.exports = { findTokens, listProfiles };

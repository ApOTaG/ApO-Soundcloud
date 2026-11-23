'use strict';
// Thin client for SoundCloud's internal api-v2, which is what soundcloud.com itself
// talks to. Every request runs in the main process, so there is no CORS to fight.

const API = 'https://api-v2.soundcloud.com';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const DRM_ERROR = 'SoundCloud offers this track only DRM-protected (Widevine/FairPlay), '
    + 'which this player cannot decrypt. Open it on soundcloud.com to listen.';

/** Carries a flag so the UI can mark the track unavailable instead of just toasting. */
class DrmError extends Error {
    constructor() {
        super(DRM_ERROR);
        this.drm = true;
    }
}

/** Sentinel for a retry that came back blocked again; see `softFail` in request(). */
const BLOCKED = Symbol('datadome-blocked');

class ApiError extends Error {
    constructor(status, body) {
        super(`SoundCloud API ${status}`);
        this.status = status;
        this.body = body;
    }
}

/**
 * A DataDome block answers with {"url": "https://geo.captcha-delivery.com/captcha/?..."}.
 * That page is the only way through: it validates the client id our cookie carries, and
 * a person has to work it.
 */
function challengeUrlOf(body) {
    if (!/captcha|datadome/i.test(body || '')) return null;
    try {
        const url = JSON.parse(body).url;
        return /^https:\/\/[a-z0-9.-]*captcha-delivery\.com\//i.test(url) ? url : null;
    } catch {
        return null;
    }
}

class SoundCloud {
    constructor() {
        this.token = null;
        this.clientId = null;
        this.clientIdFetchedAt = 0;
        this.me = null;
        // SoundCloud puts DataDome in front of its write endpoints. Reads sail through,
        // but a PUT/DELETE without a DataDome cookie that a real browser earned comes
        // back 403 with a captcha URL. We reuse the cookie from the same browser
        // profile the session token came from.
        this.cookieHeader = null;
        this.refreshCookies = null;   // set by the host, returns a fresh cookie jar
        // The host swaps these in: `fetch` bound to an Electron session (so DataDome's
        // rotating cookie is stored for us), and a hook that earns a fresh one.
        this.fetch = (...a) => globalThis.fetch(...a);
        this.sessionCookies = false;
        this.solveChallenge = null;
        this.ddClientId = null;       // returns the DataDome client id, see request()
        this.pageFetch = null;        // last resort for a blocked write, see request()
    }

    /** Route every request through the host's session-bound fetch. */
    setFetch(fn, { sessionCookies = false } = {}) {
        this.fetch = fn || ((...a) => globalThis.fetch(...a));
        this.sessionCookies = !!sessionCookies;
    }

    setBrowserCookies(jar) {
        const parts = [];
        if (jar?.datadome) parts.push(`datadome=${jar.datadome}`);
        if (jar?.oauth_token) parts.push(`oauth_token=${jar.oauth_token}`);
        this.cookieHeader = parts.length ? parts.join('; ') : null;
        return this.cookieHeader;
    }

    setToken(token) {
        this.token = token || null;
        this.me = null;
    }

    // The web player embeds a client_id in its JS bundles. It rotates every few months,
    // so scrape it rather than hardcoding one.
    async resolveClientId(force = false) {
        const fresh = Date.now() - this.clientIdFetchedAt < 12 * 60 * 60 * 1000;
        if (this.clientId && fresh && !force) return this.clientId;

        const html = await (await this.fetch('https://soundcloud.com/discover', {
            headers: { 'User-Agent': UA },
        })).text();

        const scripts = [...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)]
            .map((m) => m[1]);
        // the id lives in one of the last bundles, so walk from the end
        for (const url of scripts.reverse()) {
            const js = await (await this.fetch(url, { headers: { 'User-Agent': UA } })).text();
            const m = js.match(/[,{]client_id:"([a-zA-Z0-9]{32})"/);
            if (m) {
                this.clientId = m[1];
                this.clientIdFetchedAt = Date.now();
                return this.clientId;
            }
        }
        throw new Error('Could not find a client_id in the SoundCloud web bundles');
    }

    async request(pathOrUrl, { params = {}, method = 'GET', retry = true, retryCookies = true, softFail = false } = {}) {
        const clientId = await this.resolveClientId();
        const url = new URL(pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('app_locale', 'en');
        for (const [k, v] of Object.entries(params))
            if (v !== undefined && v !== null) url.searchParams.set(k, v);

        const headers = { 'User-Agent': UA, Accept: 'application/json' };
        if (this.token) headers.Authorization = `OAuth ${this.token}`;
        // SoundCloud identifies a client to DataDome by this header, not by a cookie.
        // Without it every write comes back 403 with a captcha; with it they go through.
        const ddId = this.ddClientId?.();
        if (ddId) headers['x-datadome-clientid'] = ddId;
        if (this.sessionCookies) {
            // the session owns the cookie jar; setting Cookie by hand would fight it
            headers.Origin = 'https://soundcloud.com';
            headers.Referer = 'https://soundcloud.com/';
        } else if (this.cookieHeader) {
            headers.Cookie = this.cookieHeader;
            headers.Origin = 'https://soundcloud.com';
            headers.Referer = 'https://soundcloud.com/';
        }

        const res = await this.fetch(url, { method, headers });
        if (res.status === 401 && retry) {
            // a rotated client_id looks like an auth failure; refresh once before giving up
            await this.resolveClientId(true);
            return this.request(pathOrUrl, { params, method, retry: false, retryCookies });
        }
        if (res.status === 403 && retryCookies) {
            const body = await res.clone().text().catch(() => '');
            if (/captcha|datadome/i.test(body)) {
                // DataDome. Fetch a fresh client id from a real page - that alone
                // clears this in the ordinary case - or fall back to the cookie the
                // user's own browser holds, then try the request once more.
                let recovered = false;
                if (this.solveChallenge) recovered = !!(await this.solveChallenge());
                if (!recovered && this.refreshCookies && !this.sessionCookies)
                    recovered = !!this.setBrowserCookies(await this.refreshCookies());
                if (recovered) {
                    const again = await this.request(pathOrUrl, {
                        params, method, retry, retryCookies: false, softFail: true,
                    });
                    if (again !== BLOCKED) return again;
                    // one more, a beat later: a freshly issued client id is sometimes
                    // refused for a moment before it starts being accepted
                    await new Promise((r) => setTimeout(r, 1500));
                    const third = await this.request(pathOrUrl, {
                        params, method, retry, retryCookies: false, softFail: true,
                    });
                    if (third !== BLOCKED) return third;
                }

                // Still blocked. Send it from inside a real soundcloud.com page, where
                // the site's own DataDome runtime signs the request for us.
                if (this.pageFetch) {
                    const page = await this.pageFetch(url.toString(), { method, headers })
                        .catch(() => null);
                    if (page && page.status >= 200 && page.status < 300) {
                        if (page.status === 204 || !page.body) return null;
                        try { return JSON.parse(page.body); } catch { return null; }
                    }
                }
            }
        }
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            // `softFail` lets the caller above tell "still blocked" from a real failure
            // without throwing, so it can simply try again
            if (softFail && res.status === 403 && /captcha|datadome/i.test(body)) return BLOCKED;
            const err = new ApiError(res.status, body);
            // the caller can show the challenge instead of just reporting 403
            if (res.status === 403) {
                err.challengeUrl = challengeUrlOf(body);
                err.captcha = !!err.challengeUrl || /captcha|datadome/i.test(body);
            }
            throw err;
        }
        if (res.status === 204) return null;
        return res.json();
    }

    /** Verify a token by asking who it belongs to. */
    async verify(token) {
        const prev = this.token;
        this.token = token;
        try {
            const me = await this.request('/me', { retry: true });
            this.me = me;
            return me;
        } catch (e) {
            this.token = prev;
            throw e;
        }
    }

    // ------------------------------------------------------------ library

    getMe() {
        return this.request('/me');
    }

    /** The "Following" feed on the home page. */
    stream(limit = 40) {
        return this.request('/stream', { params: { limit, offset: 0 } });
    }

    likes(userId, limit = 50) {
        return this.request(`/users/${userId}/track_likes`, { params: { limit, offset: 0 } });
    }

    playlists(userId, limit = 50) {
        return this.request(`/users/${userId}/playlists_without_albums`, { params: { limit, offset: 0 } });
    }

    albums(userId, limit = 50) {
        return this.request(`/users/${userId}/albums`, { params: { limit, offset: 0 } });
    }

    likedPlaylists(userId, limit = 50) {
        return this.request(`/users/${userId}/playlist_likes`, { params: { limit, offset: 0 } });
    }

    following(userId, limit = 50) {
        return this.request(`/users/${userId}/followings`, { params: { limit, offset: 0 } });
    }

    history(limit = 50) {
        return this.request('/me/play-history/tracks', { params: { limit, offset: 0 } });
    }

    /** Personalised mixes ("Your Weekly", "Daily Mix", …). */
    mixedSelections(limit = 10) {
        return this.request('/mixed-selections', { params: { limit } });
    }

    // ------------------------------------------------------------ browse

    search(q, kind = '', limit = 30) {
        const path = kind ? `/search/${kind}` : '/search';
        return this.request(path, { params: { q, limit, offset: 0 } });
    }

    playlist(id) {
        return this.request(`/playlists/${id}`);
    }

    user(id) {
        return this.request(`/users/${id}`);
    }

    userTracks(id, limit = 50) {
        return this.request(`/users/${id}/tracks`, { params: { limit, offset: 0 } });
    }

    resolve(url) {
        return this.request('/resolve', { params: { url } });
    }

    /** Playlists come back with most tracks as bare {id} stubs; fill them in. */
    async hydrateTracks(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += 50) {
            const chunk = ids.slice(i, i + 50);
            const batch = await this.request('/tracks', { params: { ids: chunk.join(',') } });
            out.push(...(batch || []));
        }
        // /tracks does not preserve request order
        const byId = new Map(out.map((t) => [t.id, t]));
        return ids.map((id) => byId.get(id)).filter(Boolean);
    }

    /** Follow a paginated collection one page further. */
    nextPage(next_href) {
        return this.request(next_href);
    }

    // ------------------------------------------------------------ playback

    /**
     * Turn a track into something an <audio> element can play.
     * `quality` is 'best' (highest bitrate, usually 160k AAC over HLS) or
     * 'compatible' (plain progressive MP3, no MSE involved).
     */
    async streamUrl(track, quality = 'best') {
        const transcodings = track?.media?.transcodings || [];
        if (!transcodings.length) throw new Error('Track has no playable transcodings');

        // SoundCloud is rolling out DRM: some uploads now only offer cbc-encrypted-hls
        // (FairPlay) and ctr-encrypted-hls (Widevine). Vanilla Electron ships no CDM, so
        // those playlists can never decode - drop them instead of handing MSE a stream
        // that fails with a bare "no supported sources".
        const encrypted = transcodings.filter((t) => /encrypted/i.test(t.format?.protocol || ''));
        const open = transcodings.filter((t) => !/encrypted/i.test(t.format?.protocol || ''));
        if (!open.length) throw new DrmError();

        // Observed presets, best sounding first. abr_sq is ~72k Opus.
        const PRESET_RANK = { aac_256k: 100, aac_160k: 90, mp3_1_0: 60, mp3_0_1: 60, aac_96k: 40, abr_sq: 30 };
        const rankPreset = (p = '') => {
            if (PRESET_RANK[p] !== undefined) return PRESET_RANK[p];
            if (p.startsWith('aac')) return 70;
            if (p.startsWith('mp3')) return 60;
            return 20;
        };

        const score = (t) => {
            const proto = t.format?.protocol;
            if (quality === 'compatible' && proto !== 'progressive') return -1000;
            let s = rankPreset(t.preset);
            // progressive needs no MSE, so break ties towards it
            if (proto === 'progressive') s += 5;
            if (t.snipped) s -= 500;   // 30 second preview, only if nothing else works
            return s;
        };

        const ordered = [...open].sort((a, b) => score(b) - score(a));
        let lastError = null;
        for (const t of ordered) {
            if (score(t) <= -1000) continue;
            try {
                const res = await this.request(t.url, {
                    params: { track_authorization: track.track_authorization },
                });
                if (res?.url) {
                    const proto = t.format?.protocol || 'progressive';
                    return {
                        url: res.url,
                        // every HLS flavour goes down the same path, so normalise the
                        // name and keep the original only for diagnostics
                        protocol: /hls/i.test(proto) ? 'hls' : 'progressive',
                        rawProtocol: proto,
                        mime: t.format?.mime_type || '',
                        preset: t.preset || '',
                        snipped: !!t.snipped,
                    };
                }
            } catch (e) {
                lastError = e;
            }
        }
        // A DRM-only track still lists its old mp3 transcodings, but resolving them 404s.
        if (encrypted.length) throw new DrmError();
        throw lastError || new Error('No transcoding could be resolved');
    }

    /** SoundCloud's waveform peaks, used to draw the seek bar. */
    async waveform(url) {
        if (!url) return null;
        const res = await this.fetch(url.replace(/\.png$/, '.json'), { headers: { 'User-Agent': UA } });
        if (!res.ok) return null;
        return res.json();
    }

    // ------------------------------------------------------------ writes

    async setLike(trackId, liked) {
        if (!this.me) this.me = await this.getMe();
        const path = `/users/${this.me.id}/track_likes/${trackId}`;
        return this.request(path, { method: liked ? 'PUT' : 'DELETE' });
    }

    /** Every track id the user has liked, used to show like state in lists. */
    async likedIds() {
        const ids = [];
        let res = await this.request('/me/track_likes/ids', { params: { limit: 5000 } });
        ids.push(...(res.collection || []));
        let guard = 0;
        while (res.next_href && guard++ < 10) {
            res = await this.request(res.next_href);
            ids.push(...(res.collection || []));
        }
        return ids;
    }
}

module.exports = { SoundCloud, ApiError, DrmError, DRM_ERROR };

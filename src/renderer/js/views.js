// The pages. Each view is `async (app, params) => Node`.

import { h, icon, clear, artwork, artistOf, fmtCount, unwrap, toast } from './util.js';
import {
    trackList, playlistCard, userCard, sectionTitle, empty, spinner, skeletonList, skeletonCards,
} from './components.js';

const api = () => window.csc.api;

// api-v2 wraps items differently per endpoint; flatten them all to plain tracks.
function tracksFrom(collection = []) {
    const out = [];
    for (const item of collection) {
        if (!item) continue;
        const t = item.track || (item.kind === 'track' ? item : null);
        if (t && t.id) out.push(t);
    }
    return out;
}

function playlistsFrom(collection = []) {
    return collection
        .map((i) => i?.playlist || (i?.kind === 'playlist' || i?.track_count !== undefined ? i : null))
        .filter((p) => p && p.id);
}

function trackCtx(app, tracks, context) {
    app.__lastTracks = tracks;
    return {
        isCurrent: (t) => app.player.current?.id === t.id,
        isPlaying: () => app.player.playing,
        isLiked: (t) => app.liked.has(t.id),
        onLike: (t) => app.toggleLike(t),
        isUnavailable: (t) => app.player.unplayable.has(t.id),
        onPlay: (index) => {
            const t = tracks[index];
            if (app.player.unplayable.has(t.id)) {
                toast('DRM-protected on SoundCloud, so it cannot play here', { icon: 'lock', ms: 4500 });
                return;
            }
            const cur = app.player.current;
            if (cur && cur.id === t.id) return app.player.toggle();
            app.player.setQueue(tracks, index, context);
        },
        onQueue: (track, next) => {
            app.player.enqueue([track], next);
            toast(next ? 'Playing next' : 'Added to queue', { icon: 'playlist_add' });
        },
        onOpenUser: (user) => user?.id && app.navigate('user', { id: user.id }),
    };
}

/** Wrap a list so failures render as a message instead of a blank page. */
async function guard(fn) {
    try {
        return await fn();
    } catch (e) {
        return empty('cloud_off', 'Could not load', e.message);
    }
}

// ---------------------------------------------------------------- home

export async function home(app, _params, host) {
    host.append(skeletonCards(6));
    const res = await guard(async () => {
        const [mixes, stream] = await Promise.all([
            unwrap(api().mixedSelections(6)).catch(() => null),
            unwrap(api().stream(50)).catch(() => null),
        ]);
        clear(host);
        const frag = document.createDocumentFragment();

        for (const sel of mixes?.collection || []) {
            const items = playlistsFrom(sel.items?.collection || []);
            if (!items.length) continue;
            frag.append(sectionTitle(sel.title || 'For you'));
            frag.append(h('div.cards', {}, items.slice(0, 12).map((pl) =>
                playlistCard(pl, {
                    onOpen: (p) => app.navigate('playlist', { id: p.id }),
                    onPlay: (p) => app.playPlaylist(p),
                }))));
        }

        const feed = tracksFrom(stream?.collection || []);
        if (feed.length) {
            frag.append(sectionTitle('From your feed', feed.length));
            frag.append(trackList(feed, trackCtx(app, feed, 'Your feed')));
        }

        if (!frag.childNodes.length)
            return empty('graphic_eq', 'Nothing here yet', 'Follow someone on SoundCloud and their posts will show up here.');

        host.append(frag);
        return null;
    });
    if (res) { clear(host); host.append(res); }
}

// ---------------------------------------------------------------- likes

export async function likes(app, _params, host) {
    host.append(skeletonList(10));
    const res = await guard(async () => {
        const data = await unwrap(api().likes(app.me.id, 200));
        const tracks = tracksFrom(data.collection);
        clear(host);
        if (!tracks.length) return empty('favorite', 'No likes yet', 'Tracks you like will show up here.');
        host.append(
            h('div.row', { style: { gap: 'var(--s-s)', margin: 'var(--s-s) 0 var(--s-m)' } },
                h('button.btn', { onclick: () => app.player.setQueue(tracks, 0, 'Likes') },
                    icon('play_arrow', 'fill'), 'Play'),
                h('button.btn.tonal', {
                    onclick: () => {
                        app.player.shuffle = true;
                        app.player.setQueue(tracks, Math.floor(Math.random() * tracks.length), 'Likes');
                    },
                }, icon('shuffle'), 'Shuffle'),
                h('div.grow'),
                h('span.muted', {}, `${tracks.length} tracks`),
            ),
            trackList(tracks, trackCtx(app, tracks, 'Likes')),
        );
        return null;
    });
    if (res) { clear(host); host.append(res); }
}

// ---------------------------------------------------------------- playlists

export async function playlists(app, _params, host) {
    host.append(skeletonCards(10));
    const res = await guard(async () => {
        const [own, albums, liked] = await Promise.all([
            unwrap(api().playlists(app.me.id, 100)).catch(() => ({ collection: [] })),
            unwrap(api().albums(app.me.id, 100)).catch(() => ({ collection: [] })),
            unwrap(api().likedPlaylists(app.me.id, 100)).catch(() => ({ collection: [] })),
        ]);
        clear(host);
        const frag = document.createDocumentFragment();
        const groups = [
            ['Your playlists', playlistsFrom(own.collection)],
            ['Albums', playlistsFrom(albums.collection)],
            ['Liked playlists', playlistsFrom(liked.collection)],
        ];
        for (const [title, items] of groups) {
            if (!items.length) continue;
            frag.append(sectionTitle(title, items.length));
            frag.append(h('div.cards', {}, items.map((pl) => playlistCard(pl, {
                onOpen: (p) => app.navigate('playlist', { id: p.id }),
                onPlay: (p) => app.playPlaylist(p),
            }))));
        }
        if (!frag.childNodes.length)
            return empty('library_music', 'No playlists', 'Your playlists and albums will show up here.');
        host.append(frag);
        return null;
    });
    if (res) { clear(host); host.append(res); }
}

// ---------------------------------------------------------------- history

export async function history(app, _params, host) {
    host.append(skeletonList(10));
    const res = await guard(async () => {
        const data = await unwrap(api().history(100));
        const tracks = tracksFrom(data.collection);
        clear(host);
        if (!tracks.length) return empty('history', 'No history', 'What you listen to will show up here.');
        host.append(sectionTitle('Recently played', tracks.length));
        host.append(trackList(tracks, trackCtx(app, tracks, 'History')));
        return null;
    });
    if (res) { clear(host); host.append(res); }
}

// ---------------------------------------------------------------- search

const SEARCH_TABS = [
    ['tracks', 'Tracks'],
    ['users', 'People'],
    ['playlists_without_albums', 'Playlists'],
    ['albums', 'Albums'],
];

export async function search(app, params, host) {
    const q = (params.q || '').trim();
    if (!q) {
        host.append(empty('search', 'What are you looking for?', 'Type a track, artist or playlist name.'));
        return;
    }

    const kind = params.kind || 'tracks';
    const tabs = h('div.segmented', { style: { margin: 'var(--s-s) 0 var(--s-m)' } },
        SEARCH_TABS.map(([k, label]) => h('button', {
            class: k === kind ? 'on' : '',
            onclick: () => app.navigate('search', { q, kind: k }),
        }, label)));

    const results = h('div');
    host.append(tabs, results);
    results.append(kind === 'tracks' ? skeletonList(8) : skeletonCards(8));

    try {
        const data = await unwrap(api().search(q, kind, 40));
        clear(results);
        const items = data.collection || [];
        if (!items.length) {
            results.append(empty('search_off', 'Nothing found', `No results for “${q}”.`));
            return;
        }
        if (kind === 'tracks') {
            const tracks = tracksFrom(items);
            results.append(trackList(tracks, trackCtx(app, tracks, `Search: ${q}`)));
        } else if (kind === 'users') {
            results.append(h('div.cards', {}, items.map((u) =>
                userCard(u, { onOpen: (x) => app.navigate('user', { id: x.id }) }))));
        } else {
            results.append(h('div.cards', {}, playlistsFrom(items).map((pl) =>
                playlistCard(pl, {
                    onOpen: (p) => app.navigate('playlist', { id: p.id }),
                    onPlay: (p) => app.playPlaylist(p),
                }))));
        }
    } catch (e) {
        clear(results);
        results.append(empty('cloud_off', 'Search failed', e.message));
    }
}

// ---------------------------------------------------------------- playlist detail

/** Playlists ship a few full tracks and the rest as bare ids. */
export async function hydratePlaylist(pl) {
    const entries = pl.tracks || [];
    const full = entries.filter((t) => t && t.title);
    const stubIds = entries.filter((t) => t && !t.title && t.id).map((t) => t.id);
    if (!stubIds.length) return full;
    const fetched = await unwrap(api().hydrateTracks(stubIds));
    const byId = new Map([...full, ...fetched].map((t) => [t.id, t]));
    return entries.map((t) => byId.get(t.id)).filter(Boolean);
}

export async function playlist(app, params, host) {
    host.append(spinner());
    try {
        const pl = await unwrap(api().playlist(params.id));
        const tracks = await hydratePlaylist(pl);
        clear(host);

        const isAlbum = pl.set_type === 'album' || pl.is_album;
        host.append(
            h('div.detail-head', {},
                h('img.art', { src: artwork(pl, 't500x500'), alt: '' }),
                h('div.info', {},
                    h('span.kind', {}, isAlbum ? 'Album' : 'Playlist'),
                    h('h1', {}, pl.title || 'Untitled'),
                    h('span.sub', {},
                        h('a', {
                            onclick: (e) => { e.preventDefault(); pl.user?.id && app.navigate('user', { id: pl.user.id }); },
                            href: '#',
                        }, pl.user?.username || 'Unknown'),
                        ` · ${tracks.length} tracks · ${fmtCount(pl.likes_count || 0)} likes`),
                    pl.description ? h('span.sub', { style: { maxWidth: '620px', lineHeight: '1.5' } },
                        pl.description.slice(0, 260)) : null,
                    h('div.buttons', {},
                        h('button.btn', {
                            onclick: () => app.player.setQueue(tracks, 0, pl.title),
                        }, icon('play_arrow', 'fill'), 'Play'),
                        h('button.btn.tonal', {
                            onclick: () => {
                                app.player.shuffle = true;
                                app.player.setQueue(tracks, Math.floor(Math.random() * tracks.length), pl.title);
                            },
                        }, icon('shuffle'), 'Shuffle'),
                        h('button.btn.outline', {
                            onclick: () => window.csc.openExternal(pl.permalink_url),
                        }, icon('open_in_new'), 'SoundCloud'),
                    ),
                ),
            ),
            trackList(tracks, trackCtx(app, tracks, pl.title)),
        );
    } catch (e) {
        clear(host);
        host.append(empty('cloud_off', 'Could not open playlist', e.message));
    }
}

// ---------------------------------------------------------------- user detail

export async function user(app, params, host) {
    host.append(spinner());
    try {
        const [u, tracksRes, playlistsRes] = await Promise.all([
            unwrap(api().user(params.id)),
            unwrap(api().userTracks(params.id, 60)).catch(() => ({ collection: [] })),
            unwrap(api().playlists(params.id, 30)).catch(() => ({ collection: [] })),
        ]);
        const tracks = tracksFrom(tracksRes.collection);
        const pls = playlistsFrom(playlistsRes.collection);
        clear(host);

        host.append(
            h('div.detail-head', {},
                h('img.art.round', { src: artwork(u, 't500x500'), alt: '' }),
                h('div.info', {},
                    h('span.kind', {}, 'Profile'),
                    h('h1', {}, u.username || 'Unknown'),
                    h('span.sub', {},
                        `${fmtCount(u.followers_count || 0)} followers · ${fmtCount(u.track_count || 0)} tracks`
                        + (u.city ? ` · ${u.city}` : '')),
                    u.description ? h('span.sub', { style: { maxWidth: '620px', lineHeight: '1.5' } },
                        u.description.slice(0, 240)) : null,
                    h('div.buttons', {},
                        tracks.length ? h('button.btn', {
                            onclick: () => app.player.setQueue(tracks, 0, u.username),
                        }, icon('play_arrow', 'fill'), 'Play') : null,
                        h('button.btn.outline', {
                            onclick: () => window.csc.openExternal(u.permalink_url),
                        }, icon('open_in_new'), 'SoundCloud'),
                    ),
                ),
            ),
        );

        if (pls.length) {
            host.append(sectionTitle('Playlists', pls.length));
            host.append(h('div.cards', {}, pls.map((pl) => playlistCard(pl, {
                onOpen: (p) => app.navigate('playlist', { id: p.id }),
                onPlay: (p) => app.playPlaylist(p),
            }))));
        }
        if (tracks.length) {
            host.append(sectionTitle('Tracks', tracks.length));
            host.append(trackList(tracks, trackCtx(app, tracks, u.username)));
        }
        if (!pls.length && !tracks.length)
            host.append(empty('person_off', 'Nothing here', 'This profile has no public tracks.'));
    } catch (e) {
        clear(host);
        host.append(empty('cloud_off', 'Could not open profile', e.message));
    }
}

export const VIEWS = { home, likes, playlists, history, search, playlist, user };

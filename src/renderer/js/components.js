// Reusable pieces of the track/playlist UI.

import { h, icon, artwork, artistOf, durationOf, fmtTime, fmtCount } from './util.js';

/**
 * One row in a track list.
 * `ctx` carries the callbacks the row needs:
 * { onPlay, onQueue, onOpenUser, onLike, isPlaying, isCurrent, isLiked }
 */
export function trackRow(track, index, ctx) {
    const playing = ctx.isCurrent?.(track) ?? false;
    const dead = ctx.isUnavailable?.(track) ?? false;

    const art = h('div.art', {},
        h('img', { src: artwork(track, 't120x120'), alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
        // shown while this row is the current track; hidden again on hover so the
        // play/pause affordance stays reachable
        h('div.eq-badge', {}, h('div.eq', {}, h('i'), h('i'), h('i'))),
        h('div.overlay', {}, icon('play_arrow', 'fill')),
    );

    const row = h('div.track', {
        class: [playing ? 'playing' : '', dead ? 'unavailable' : ''].filter(Boolean).join(' '),
        title: dead ? 'SoundCloud only serves this track DRM-protected' : '',
        dataset: { trackId: String(track.id) },
        ondblclick: () => ctx.onPlay?.(index),
        onclick: (e) => {
            if (e.target.closest('.actions')) return;
            ctx.onPlay?.(index);
        },
    },
        art,
        h('div.meta', {},
            h('span.title.ellipsis', {}, track.title || 'Untitled'),
            h('span.sub.ellipsis', {
                onclick: (e) => { e.stopPropagation(); ctx.onOpenUser?.(track.user); },
                style: { cursor: ctx.onOpenUser ? 'pointer' : 'default' },
            }, artistOf(track)),
        ),
        h('div.stats', {},
            h('span.dead-mark', {}, icon('lock', 'sm')),
            track.playback_count ? h('span.row', { style: { gap: '4px' } }, icon('play_arrow', 'sm'), fmtCount(track.playback_count)) : null,
            track.likes_count ? h('span.row', { style: { gap: '4px' } }, icon('favorite', 'sm'), fmtCount(track.likes_count)) : null,
            h('span.mono', {}, fmtTime(durationOf(track))),
        ),
        h('div.actions', {},
            h('button.ibtn.sm.like', {
                class: ctx.isLiked?.(track) ? 'on' : '',
                title: 'Like',
                onclick: (e) => { e.stopPropagation(); ctx.onLike?.(track); },
            }, icon('favorite', ctx.isLiked?.(track) ? 'sm fill' : 'sm')),
            h('button.ibtn.sm', {
                title: 'Play next',
                onclick: (e) => { e.stopPropagation(); ctx.onQueue?.(track, true); },
            }, icon('playlist_play', 'sm')),
            h('button.ibtn.sm', {
                title: 'Add to queue',
                onclick: (e) => { e.stopPropagation(); ctx.onQueue?.(track, false); },
            }, icon('playlist_add', 'sm')),
            h('button.ibtn.sm', {
                title: 'Open on SoundCloud',
                onclick: (e) => { e.stopPropagation(); window.csc.openExternal(track.permalink_url); },
            }, icon('open_in_new', 'sm')),
        ),
    );
    return row;
}

export function trackList(tracks, ctx) {
    return h('div.tracklist', {}, tracks.map((t, i) => trackRow(t, i, ctx)));
}

/** Square card used for playlists, albums and mixes. */
export function playlistCard(pl, { onOpen, onPlay } = {}) {
    const count = pl.track_count ?? pl.tracks?.length ?? 0;
    return h('div.card', { onclick: () => onOpen?.(pl) },
        h('div.art', {},
            h('img', { src: artwork(pl, 't500x500'), alt: '', loading: 'lazy' }),
            onPlay ? h('button.play', {
                onclick: (e) => { e.stopPropagation(); onPlay(pl); },
            }, icon('play_arrow', 'lg fill')) : null,
        ),
        h('span.name.ellipsis', {}, pl.title || pl.username || 'Untitled'),
        h('span.by.ellipsis', {}, pl.user?.username ? `${pl.user.username} · ${count} tracks` : `${count} tracks`),
    );
}

/** Round card used for users. */
export function userCard(user, { onOpen } = {}) {
    return h('div.card.round', { onclick: () => onOpen?.(user) },
        h('div.art', {}, h('img', { src: artwork(user, 't500x500'), alt: '', loading: 'lazy' })),
        h('span.name.ellipsis', { style: { textAlign: 'center' } }, user.username || 'Unknown'),
        h('span.by.ellipsis', { style: { textAlign: 'center' } }, `${fmtCount(user.followers_count || 0)} followers`),
    );
}

export function sectionTitle(text, count) {
    return h('h2.section-title', {}, text, count !== undefined ? h('span.count', {}, `${count}`) : null);
}

export function empty(iconName, title, subtitle) {
    return h('div.empty', {},
        icon(iconName),
        h('div', { style: { fontSize: 'var(--t-title)', fontWeight: '500' } }, title),
        subtitle ? h('div', {}, subtitle) : null,
    );
}

export function spinner() {
    return h('div.center-fill', {}, h('div.spinner'));
}

/** Shimmer placeholders shown while a view's data is in flight. */
export function skeletonList(n = 8) {
    return h('div.tracklist', {}, Array.from({ length: n }, () =>
        h('div.track', { style: { pointerEvents: 'none' } },
            h('div.art.skeleton'),
            h('div.meta', {},
                h('div.skeleton', { style: { height: '15px', width: `${45 + Math.random() * 30}%` } }),
                h('div.skeleton', { style: { height: '12px', width: `${25 + Math.random() * 20}%` } }),
            ),
        )));
}

export function skeletonCards(n = 8) {
    return h('div.cards', {}, Array.from({ length: n }, () =>
        h('div.card', { style: { pointerEvents: 'none' } },
            h('div.art.skeleton'),
            h('div.skeleton', { style: { height: '14px', width: '70%' } }),
            h('div.skeleton', { style: { height: '12px', width: '45%' } }),
        )));
}

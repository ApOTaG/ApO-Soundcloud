'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (method, ...args) => ipcRenderer.invoke('api:call', { method, args });

contextBridge.exposeInMainWorld('csc', {
    bootstrap: () => ipcRenderer.invoke('app:bootstrap'),

    settings: {
        get: () => ipcRenderer.invoke('settings:get'),
        set: (patch) => ipcRenderer.invoke('settings:set', patch),
    },

    scheme: {
        get: () => ipcRenderer.invoke('scheme:get'),
        onChange: (fn) => ipcRenderer.on('scheme:changed', (_e, s) => fn(s)),
    },

    auth: {
        openLogin: () => ipcRenderer.invoke('auth:openLogin'),
        listProfiles: () => ipcRenderer.invoke('auth:listProfiles'),
        import: () => ipcRenderer.invoke('auth:import'),
        setToken: (t) => ipcRenderer.invoke('auth:setToken', t),
        logout: () => ipcRenderer.invoke('auth:logout'),
    },

    api: {
        me: () => call('getMe'),
        stream: (limit) => call('stream', limit),
        likes: (userId, limit) => call('likes', userId, limit),
        playlists: (userId, limit) => call('playlists', userId, limit),
        albums: (userId, limit) => call('albums', userId, limit),
        likedPlaylists: (userId, limit) => call('likedPlaylists', userId, limit),
        following: (userId, limit) => call('following', userId, limit),
        history: (limit) => call('history', limit),
        mixedSelections: (limit) => call('mixedSelections', limit),
        search: (q, kind, limit) => call('search', q, kind, limit),
        playlist: (id) => call('playlist', id),
        user: (id) => call('user', id),
        userTracks: (id, limit) => call('userTracks', id, limit),
        resolve: (url) => call('resolve', url),
        hydrateTracks: (ids) => call('hydrateTracks', ids),
        nextPage: (href) => call('nextPage', href),
        setLike: (id, liked) => call('setLike', id, liked),
        likedIds: () => call('likedIds'),
        waveform: (url) => call('waveform', url),
    },

    media: {
        streamUrl: (track) => ipcRenderer.invoke('media:streamUrl', track),
    },

    player: {
        report: (state) => ipcRenderer.send('player:state', state),
        seeked: (pos) => ipcRenderer.send('player:seeked', pos),
        onCommand: (fn) => ipcRenderer.on('player:command', (_e, p) => fn(p)),
        onTrayNavigate: (fn) => ipcRenderer.on('tray:navigate', (_e, target) => fn(target)),
    },

    discord: {
        status: () => ipcRenderer.invoke('discord:status'),
        onStatus: (fn) => ipcRenderer.on('discord:status', (_e, s) => fn(s)),
    },

    win: {
        minimize: () => ipcRenderer.invoke('win:minimize'),
        maximize: () => ipcRenderer.invoke('win:maximize'),
        close: () => ipcRenderer.invoke('win:close'),
        quit: () => ipcRenderer.invoke('win:quit'),
    },

    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
});

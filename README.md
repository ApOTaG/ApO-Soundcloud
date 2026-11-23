# ApOSoundCloud

A SoundCloud desktop client for Linux, built to sit inside the
[Caelestia](https://github.com/caelestia-dots) desktop rather than next to it.

- **Login happens in your real browser.** No embedded webview, so Google's
  "this browser or app may not be secure" never appears and SoundCloud's anti-bot
  never throws its "unknown error". You sign in with Brave (or Zen/Firefox/Chromium)
  as usual, and the app imports the resulting session.
- **Colours follow the desktop.** The palette is read live from
  `~/.local/state/caelestia/scheme.json`. Change your wallpaper and the app recolours
  with everything else — no restart.
- **Motion matches the shell.** Rounding, spacing and easing curves were taken from the
  running `caelestia-shell` (`Caelestia.Config.Tokens`), including the Material 3
  Expressive spatial curves that overshoot slightly.
- **MPRIS.** The bar's media widget, the lyrics module and the hardware media keys all
  see the player.
- **Tray.** Closing the window puts the app in Caelestia's tray and keeps playing; the
  menu carries transport, like, shuffle, repeat and shortcuts into the library.

> **Unofficial.** ApOSoundCloud is not made, endorsed or supported by SoundCloud. It talks
> to the same private API soundcloud.com's own web player uses, which can change without
> notice, and some of what it does (see [Likes](#likes)) may not sit well with
> SoundCloud's Terms of Use. Use it with your own account, at your own risk.

## Requirements

Already present on a stock Caelestia/CachyOS install:

| Package | Why |
| --- | --- |
| `electron43` (or 42/41) | runtime — the launcher picks whichever is installed |
| `nodejs`, `npm` | to install two JS dependencies |
| `sqlite` | reading the browser cookie database |
| `libsecret` (`secret-tool`) | the keyring entry that decrypts Brave's cookies |
| `ttf-rubik`, `ttf-material-symbols-*` | Caelestia's own fonts, used by the UI |

## Install

```fish
git clone https://github.com/ApOTaG/ApO-Soundcloud.git ~/Projects/caelestia-soundcloud
cd ~/Projects/caelestia-soundcloud
npm install
./run.sh
```

To start it from the launcher, save this as
`~/.local/share/applications/caelestia-soundcloud.desktop`, with `Exec` pointing at your
clone:

```ini
[Desktop Entry]
Type=Application
Name=ApOSoundCloud
Exec=/home/you/Projects/caelestia-soundcloud/run.sh
Icon=/home/you/Projects/caelestia-soundcloud/assets/icon.png
StartupWMClass=caelestia-soundcloud
Categories=AudioVideo;Audio;Player;
```

## Signing in

1. Press **Open soundcloud.com**. Your normal browser opens; sign in there with
   Google as you always do.
2. Come back and press **Find and sign in**. The app scans your browser profiles for the
   `oauth_token` cookie on `soundcloud.com`, decrypts it, and checks it against the API.

If it finds nothing, quit the browser completely first — Chromium buffers new cookies in
memory and only flushes them to disk on exit. As a last resort, **Enter a token manually**
accepts the value copied from DevTools → Application → Cookies → `oauth_token`.

### How the import works

| Browser | Cookie store | Decryption |
| --- | --- | --- |
| Brave, Chrome, Chromium, Vivaldi, Edge | `Cookies` (SQLite) | AES-128-CBC; key is PBKDF2-SHA1 of the keyring secret (`secret-tool`), falling back to Chromium's literal `peanuts` password |
| Zen, Firefox, LibreWolf | `cookies.sqlite` | none — Firefox stores cookies in the clear |

Chromium ≥ 130 prefixes each decrypted value with a SHA-256 of the cookie's domain; the
importer detects and strips that rather than assuming either format.

The token is written to `~/.config/caelestia-soundcloud/settings.json`, mode `600`.

## Discord Rich Presence

Off by default because it needs an Application ID of your own — Discord renders the
status as *"Listening to ‹the application's name›"*, so the name has to come from an app
you created:

1. discord.com/developers/applications → **New Application** → name it `ApOSoundCloud`
2. copy the **Application ID** from *General Information*
3. paste it into *Settings → System integration → Discord Application ID*

The presence uses activity type `LISTENING`, so Discord shows a progress bar: timestamps
are derived from the track position and rounded to whole seconds, which keeps them stable
while playing and means only a real seek pushes a new frame. Cover art goes in as the
large asset, play/pause as the small one, and an optional button links back to the track.

The transport is the plain Discord IPC socket (`$XDG_RUNTIME_DIR/discord-ipc-0..9`,
including the Flatpak and Snap locations) — frames are `[op][length][json]`, so no
dependency is needed. Everything is best-effort: if Discord is not running the client
retries quietly every 20s and playback is never affected. A rejected Application ID
arrives as a close frame and is surfaced in the settings dialog verbatim (`Invalid Client
ID`) instead of being retried forever.

## Tray

Closing the window hides it and leaves playback running. The tray item lives in
Caelestia's bar (it hosts `org.kde.StatusNotifierWatcher`) and its menu offers:

- what is playing, play/pause, previous, next
- like the current track, shuffle, repeat mode
- open the track on SoundCloud, copy its link
- jump straight to Home / Likes / Playlists / History / Settings
- show or hide the window, and quit

A left click toggles the window. **Quit** in the menu, or `Ctrl+Q`, really quits.
Turn any of this off under *Settings → System integration*: `Tray icon`,
`Close to tray`, `Start hidden`.

While something is playing the app also holds a `prevent-app-suspension` power blocker,
so the machine will not suspend mid-track (`Keep the system awake`).

## Visualiser

Three styles, switched under *Settings → Appearance → Visualiser*:

- **Bars** — a log-spaced spectrum across the bottom of the now-playing panel, with
  falling peak caps and a dimmer mirrored reflection.
- **Wave** — an oscilloscope trace with a soft halo behind it.
- **Halo** — wavy rings around the cover art. Each direction is driven by a different
  frequency band, so the outline ripples unevenly, and bass transients send rings
  spreading outward.

Bands are lifted by a fixed tilt (music rolls off towards the top by roughly the amount
it puts back) and then measured against one slow, *clamped* global envelope. The clamp is
the point: unclamped, the reference chases whatever the track is doing and every bar ends
up at full height whatever the music does. Levelling each band against its own history
does the same thing more thoroughly — it erases the shape of the spectrum along with the
dynamics.

The halo is the exception, and levels each direction against its own history on purpose:
it is read as a shape rather than as a chart, and that per-band deviation is what gives
the outline its relief. It also eases in and out more slowly than the bars, so it flows
instead of flickering.

**Dynamics.** Because the reference is an envelope, a hit that jumps above it produces a
value over 1, and that headroom is what the visuals use instead of pinning to the ceiling:
bars normally sit around three quarters of the available height, so loud passages have
somewhere to go. Two signals are derived once per frame and shared by every canvas:
`drive`, a slow swell that follows absolute loudness, and `kick`, an impulse fired by each
detected beat that decays over about 150 ms. Together they drive the glow, the mirrored
reflection, the wave amplitude and drift speed, and the shake of the whole field; in the
halo each beat also throws out a ring, brighter, thicker and faster the harder it hit.

**Beat detection** lives in `src/renderer/js/dynamics.js`, apart from the drawing, so it
can be measured rather than eyeballed. It reads *spectral flux* in the bottom bins
(~30–170 Hz) — how much low-end energy appeared since the last frame — and calls a beat
when that clears a threshold, with a 110 ms refractory gap.

Two things had to be right, and both were found by measurement:

- **The analyser's dB window.** Chromium maps −100…−30 dB onto 0…255, which is built for
  speech: on real tracks the bottom of the spectrum sits at 255 for most of a song. The
  bars then have nothing left to show (measured: 67% of them pinned to the ceiling) and
  the detector reads no change at all between frames, because the bins it watches are
  already clipped. `minDecibels = -90`, `maxDecibels = -5` leaves the loudest music room
  above the top of the picture.
- **What the threshold follows.** Against the *mean* of recent flux, almost nothing ever
  qualifies — the peaks drag the mean up with them (measured: one onset per 30 seconds).
  It follows the flux *floor* instead, which drops into quiet passages quickly and climbs
  out of them slowly, so a hit stands clear of it however busy the track is while a
  constant rumble never qualifies. `k = 4`, `delta = 0.08` put both a slow track and a
  breakcore track at ~2.5 onsets a second, which is the beat rather than the texture.

Material with no beat in it leaves `kick` at zero and only the slow swell moves.

**Glow without blur.** Light comes from gradients, never from `ctx.filter: blur()` or
`shadowBlur`: a blur pass over the wide spectrum canvas measured ~7 ms per frame, and a
shadow under every bar — what the bars used to do — ~5.5 ms. The whole row is now one path
with one fill, lit by radial gradients that swell on each beat, which measures ~3.3 ms for
a richer picture. Gradients are radial rather than rectangular for a reason: a rectangle
of tinted background leaves a visible edge where it stops, which reads as a band across
the panel. The halo gets the same treatment plus a conic sheen drifting around the band,
and its waves are capped so they stay inside the area the CSS mask actually shows — past
that they land on the title underneath. Per-frame allocation is nil: the halo's points
live in a buffer that belongs to the canvas.

**The oscilloscope** keeps its own scrolling history of samples, because one analyser
window is 1024 samples — about 23 ms, one cycle at bass frequencies, which twitches in
place rather than travelling. Each drawn point is the mean of its window (point-sampling
a broadband signal aliases everything above a few hundred Hz into a furry band), the
trace is normalised *after* the per-frame easing rather than before it (easing eats most
of the amplitude, so a gain computed from raw samples leaves it hugging the centre line),
and the body is filled down to the centre line rather than against its own mirror —
mirroring pinches the two edges together at every zero crossing and turns the wave into
an envelope.

**Visualiser colour** defaults to *From artwork*: the dominant hues are read out of the
cover art (the CDN sends `Access-Control-Allow-Origin: *`, so the canvas stays readable)
and the visualiser and seek bar ease into them on every track change. Covers with no
usable hue — black and white art — keep the desktop palette.

> A `<canvas>` is a replaced element: given only `left`/`right` it keeps its intrinsic
> size instead of stretching, which is why both full-size visualiser canvases set an
> explicit `width`.

## Navigating back

Views are rendered into one host element, so there is no browser history to lean on: the
renderer keeps its own stack of `{view, params, scroll}`. **Back** (the arrow in the top
bar, `Alt+←`, or the side button on a mouse) pops it, restores the scroll offset once
the page has rendered, and puts the query back in the search box when the page it returns
to is a search.

A refresh, a re-render after a layout setting changes, and each keystroke in the search
box all replace the current entry instead of stacking a new one — otherwise typing a
query would bury the page you came from under a dozen steps.

## Likes

SoundCloud does not mark tracks as liked in list responses, so the app fetches
`/me/track_likes/ids` once and keeps its own set. Liked rows show a filled heart, and
toggling one updates the UI immediately, rolling back if the server refuses.

Write endpoints (`PUT`/`DELETE .../track_likes/:id`) sit behind DataDome bot protection:
reads pass, but a write it does not trust returns `403` with a captcha URL.

**What actually gets a write through is a header, not a cookie.** SoundCloud runs DataDome
with `sessionByHeader`, and its `ajaxListenerPath` lists `/users/*/track_likes/*` among the
endpoints its tag hooks: on a real page the tag attaches `x-datadome-clientid` to those
requests. Measured against the live API, the same `PUT` is `403` without that header and
`200` with it — no captcha involved either way. The tag only exists on a page, so the app
loads soundcloud.com in a hidden window in its own persistent session
(`persist:soundcloud`), watches what that page sends with `webRequest.onBeforeSendHeaders`,
keeps the client id, and attaches it to its own API calls. It is fetched in the background
a few seconds after startup, so the first like of a session does not wait the ~4 s a page
load costs; afterwards a like is a single request (~70 ms measured).

Requests go through that session rather than a bare `fetch`, so cookies are stored and
rotated the way a browser would; the `datadome` cookie from the user's own browser profile
is seeded into it when there is one. That cookie alone was never enough.

When a write is refused anyway, the client id is fetched again from a fresh page — which
is what a stale one needs — and the request retried, once more after a pause if the first
retry is still refused: a freshly issued client id is sometimes turned down for a second
or so before it starts being accepted. If that fails too, the request is sent from inside
a real soundcloud.com page (`datadome.fetchInPage`), where it carries the site's own
runtime and header set.

If even that is refused, SoundCloud's own page is brought up **inside the app window** as
a view over the UI (`datadome.showInline`), with a line across the top saying why it is
there; while it is up, page requests route through it, so the site's DataDome tag sees the
blocked write and can put its challenge on screen where the user already is. The view
polls the original call and closes itself the moment it goes through. Esc cancels.

This is the shape other SoundCloud clients get for free: they *are* the web page, so the
tag lives in it and never has to be given a credential by hand — and a second, stray
browser window never appears. We only need the page for the rare refusal, so it is not
kept alive the rest of the time.

What is deliberately **not** there is a window pointed at DataDome's own challenge URL.
An earlier version opened one and asked the user to solve it; solving it changed nothing,
because the missing piece was never the cookie that challenge hands back — it was the
header. A challenge that cannot help is worse than no challenge at all.

## Fonts

Material Symbols and Rubik are variable fonts, but fontconfig exposes them as static
named instances — referring to them by family name makes Chromium drop the `FILL` and
`wght` axes, and every icon renders outlined. The app therefore loads the `.ttf` files
directly through `@font-face` (served under `csc://app/font/`), which restores the axes.
If those files are missing the UI falls back to the system family and simply loses the
filled icon states.

## Keyboard

| Key | Action |
| --- | --- |
| `Space` | play / pause |
| `←` `→` | seek 5 s |
| `Ctrl+←` `Ctrl+→` | previous / next track |
| `↑` `↓` | volume |
| `S` / `R` / `M` / `Q` | shuffle / repeat / mute / queue |
| `Ctrl+F` | search |
| `Ctrl+,` | settings |
| `Ctrl+Q` | quit (the window's close button hides to tray) |
| `Esc` | close whatever is open |

## Hyprland

The window is transparent and draws its own rounded corners, so let the compositor blur
behind it and skip its own decoration:

```conf
windowrulev2 = opacity 1.0 override, class:^(caelestia-soundcloud)$
windowrulev2 = noborder, class:^(caelestia-soundcloud)$
windowrulev2 = rounding 0, class:^(caelestia-soundcloud)$
blurls = caelestia-soundcloud
```

Turn transparency off in the settings if you would rather have a solid window; that also
squares the corners so tiling looks right.

## Audio

Two delivery paths, chosen by the **Quality** setting:

- **Best** — AAC 160 kbit/s over HLS. SoundCloud's HLS host sends no CORS headers, so
  the main process proxies playlists and segments under `csc://media` and rewrites the
  segment URLs inside the playlist. `hls.js` then feeds it through MSE.
- **Compatible** — plain progressive MP3 (128 kbit/s) straight from the CDN, which does
  send `Access-Control-Allow-Origin: *`.

The visualizer needs an untainted media element, so its Web Audio graph is only built
when the visualizer is actually enabled.

**Volume limit.** The playbar slider is not the element's raw gain. `audio.volume` is
linear amplitude, so a straight mapping spends its whole lower half sounding nearly as
loud as the top; the slider is squared for a roughly perceptual taper and then scaled by
the **Volume limit** in Settings → Playback, which defaults to 0.5 (-6 dB). A hot master
at full tilt therefore cannot take your ears off. Set the limit to 0 dB for the old
behaviour.

### DRM tracks

SoundCloud has started serving some uploads only as `cbc-encrypted-hls` (FairPlay) and
`ctr-encrypted-hls` (Widevine). Their old `mp3_1_0` transcodings are still listed on the
track but resolving them returns 404, so there is no clear stream left. Electron ships no
Widevine CDM and cannot be told to load one (`--widevine-cdm-path` does not exist in the
upstream build), so those tracks are simply not playable here.

Encrypted transcodings are therefore filtered out before anything is handed to the audio
element, and such a track reports a plain "only offered DRM-protected" message instead of
the browser's cryptic *The element has no supported sources*. It is rare — about one
track in thirty in a typical Likes list. Open those on soundcloud.com.

## Naming and language

The UI is entirely in English; track, artist and playlist names are shown exactly as
SoundCloud returns them.

The window, tray, MPRIS identity and desktop entry all read **ApOSoundCloud**. The
internal identifiers deliberately still say `caelestia-soundcloud`: the config directory
(`~/.config/caelestia-soundcloud`, which holds the session token), the Wayland app id the
Hyprland rules match on, and the MPRIS bus name. Renaming those would drop the saved
session and break the window rules for no visible gain.

## Layout

```
src/main/      main process
  main.js        window, csc:// protocol, IPC, media proxy
  cookies.js     browser cookie extraction (the sign-in import)
  datadome.js    the hidden soundcloud.com page that lets likes through (see Likes)
  discord.js     Discord Rich Presence over the local IPC socket
  sc-api.js      api-v2 client, client_id scraping, stream resolution
  scheme.js      watches Caelestia's scheme.json
  mpris.js       D-Bus player
  tray.js        tray item and its menu
  settings.js    settings file
src/renderer/  UI (plain ES modules, no bundler)
  css/tokens.css  Caelestia's rounding/spacing/duration/easing tokens
  js/player.js    queue + playback engine
  js/viz.js       waveform seek bar and visualizer
  js/views.js     pages
```

## Development

```fish
# exercise the UI without a SoundCloud session
env CSC_DEMO=1 ./run.sh
```

## Caveats

`api-v2.soundcloud.com` is the endpoint soundcloud.com's own web player uses. It is not a
documented public API — SoundCloud closed API-key registration years ago — so it can
change without notice. The `client_id` is scraped from the web player's JS bundles on
startup and refreshed automatically when a request comes back `401`. This is a personal
client for your own account; keep it that way.

## License

[MIT](LICENSE) © 2026 ApOTaG

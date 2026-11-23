#!/usr/bin/env bash
# Launcher. Uses the system Electron so nothing has to be downloaded into node_modules.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

ELECTRON=""
for c in electron43 electron42 electron electron41; do
    if command -v "$c" >/dev/null 2>&1; then ELECTRON="$c"; break; fi
done
if [ -z "$ELECTRON" ]; then
    echo "No Electron found. Install one:  sudo pacman -S electron43" >&2
    exit 1
fi

# Wayland-native rendering, with an app id Hyprland can write window rules against.
exec "$ELECTRON" . \
    --ozone-platform-hint=auto \
    --enable-features=WaylandWindowDecorations \
    --class=caelestia-soundcloud \
    "$@"

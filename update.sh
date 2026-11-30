#!/usr/bin/env bash
# Installs or updates PokeIdle Market Value without touching any data.
#   bash update.sh                       # from an unzipped release folder (this script's folder)
#   bash update.sh pokeidle-market.zip   # straight from a release zip
#
# Code goes to   ~/.local/share/pokeidle-market/extension   <- "Load unpacked" this folder once per profile
#                ~/.local/share/pokeidle-market/pid_server.py (systemd user service, restarted if changed)
# Data stays in  ~/.local/share/pokeidle-market/market.db (+ each profile's IndexedDB cache): never touched.
# Every profile picks up the new version within ~1 minute and reloads the game tab by itself.
set -euo pipefail
APP="$HOME/.local/share/pokeidle-market"
SRC="$(cd "$(dirname "$0")" && pwd)"
TMP=""
if [[ "${1:-}" == *.zip ]]; then
  TMP="$(mktemp -d)"; unzip -q "$1" -d "$TMP"
  SRC="$(dirname "$(find "$TMP" -name manifest.json -path '*pokeidle-market*' | head -1)")"
fi
[[ -f "$SRC/manifest.json" ]] || { echo "manifest.json not found in $SRC"; exit 1; }
NEW=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['version'])" "$SRC/manifest.json")
OLD=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['version'])" "$APP/extension/manifest.json" 2>/dev/null || echo none)
mkdir -p "$APP/extension"

# 1) extension code: copy everything except the manifest, then the manifest last
#    (profiles reload when the manifest version changes, so they never see a half-copied folder)
( cd "$SRC" && find . -type f ! -name manifest.json ! -path './test/*' ! -path './server/*' ! -name '*.zip' -print0 ) |
  while IFS= read -r -d '' f; do mkdir -p "$APP/extension/$(dirname "$f")"; cp "$SRC/$f" "$APP/extension/$f.tmp" && mv "$APP/extension/$f.tmp" "$APP/extension/$f"; done
cp "$SRC/manifest.json" "$APP/extension/manifest.json.tmp" && mv "$APP/extension/manifest.json.tmp" "$APP/extension/manifest.json"

# 2) server code: replace and restart only if it changed (the database file is not touched)
if [[ -f "$SRC/server/pid_server.py" ]] && ! cmp -s "$SRC/server/pid_server.py" "$APP/pid_server.py" 2>/dev/null; then
  cp "$SRC/server/pid_server.py" "$APP/pid_server.py.tmp" && mv "$APP/pid_server.py.tmp" "$APP/pid_server.py"
  if systemctl --user is-enabled pokeidle-market.service >/dev/null 2>&1; then
    systemctl --user restart pokeidle-market.service && echo "server updated and restarted" || echo "restart the server by hand: python3 $APP/pid_server.py"
  else
    bash "$SRC/server/install.sh" || echo "could not install the service; run the server by hand: python3 $APP/pid_server.py"
  fi
fi
[[ -n "$TMP" ]] && rm -rf "$TMP"
echo "extension $OLD -> $NEW in $APP/extension"
[[ "$OLD" == none ]] && echo "first install: in each profile open vivaldi://extensions, Developer mode, Load unpacked -> $APP/extension"
echo "data untouched: $APP/market.db"

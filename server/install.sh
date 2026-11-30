#!/usr/bin/env bash
# Installs the shared database as a systemd *user* service (starts at login, restarts on failure).
# usage: bash install.sh            (uninstall: bash install.sh --remove)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/.local/share/pokeidle-market"
UNIT="$HOME/.config/systemd/user/pokeidle-market.service"
if [[ "${1:-}" == "--remove" ]]; then
  systemctl --user disable --now pokeidle-market.service || true
  rm -f "$UNIT"; systemctl --user daemon-reload
  echo "removed (the database in $APP is kept)"; exit 0
fi
mkdir -p "$APP" "$(dirname "$UNIT")"
[[ -f "$APP/pid_server.py" ]] && cmp -s "$DIR/pid_server.py" "$APP/pid_server.py" || cp "$DIR/pid_server.py" "$APP/pid_server.py"
cat > "$UNIT" <<UNITEOF
[Unit]
Description=PokeIdle Market Value shared database

[Service]
ExecStart=$(command -v python3) $APP/pid_server.py --db $APP/market.db --port 47321
Restart=on-failure

[Install]
WantedBy=default.target
UNITEOF
systemctl --user daemon-reload
systemctl --user enable --now pokeidle-market.service
sleep 1
curl -s http://127.0.0.1:47321/health && echo && echo "running: database at $APP/market.db"

#!/usr/bin/env bash
# One-time setup: keep PokeIdle Market Value updated from its private GitHub repo, automatically.
#
#   bash setup-autoupdate.sh git@github.com:OWNER/pokeidle-market.git
#
# - makes ~/.local/share/pokeidle-market/extension a git clone of the repo (same folder the profiles
#   already "Load unpacked" from, so nothing changes in Vivaldi)
# - installs a systemd user timer: every 10 min fetch + reset to origin/main; if the server script changed it is
#   copied and the service restarted. Profiles then reload themselves within ~1 min (version bump).
# - data is never touched: ~/.local/share/pokeidle-market/market.db is outside the clone.
#
# Private repo: create a read-only deploy key first (see the README section "Auto-update from GitHub").
set -euo pipefail
REPO="${1:?usage: bash setup-autoupdate.sh <git url of the repo>}"
APP="$HOME/.local/share/pokeidle-market"
EXT="$APP/extension"
mkdir -p "$APP"

# 1) the clone (keeps the old folder as a backup if it is not a clone yet)
if [[ -d "$EXT/.git" ]]; then
  git -C "$EXT" remote set-url origin "$REPO"
else
  [[ -d "$EXT" ]] && mv "$EXT" "$EXT.before-git.$(date +%s)"
  git clone --depth 20 --branch main "$REPO" "$EXT"
fi

# 2) the updater
cat > "$APP/pull-update.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APP="$HOME/.local/share/pokeidle-market"
EXT="$APP/extension"
BRANCH=main
before=$(git -C "$EXT" rev-parse HEAD)
# the folder only mirrors the repo: fetch the branch and move to it (no merge, no pull quirks)
git -C "$EXT" fetch --quiet --depth 20 origin "$BRANCH"
git -C "$EXT" checkout --quiet -B "$BRANCH" FETCH_HEAD
git -C "$EXT" reset --quiet --hard FETCH_HEAD
after=$(git -C "$EXT" rev-parse HEAD)
if [[ "$before" != "$after" ]]; then
  echo "updated $before -> $after ($(python3 -c "import json;print(json.load(open('$EXT/manifest.json'))['version'])"))"
fi
if [[ -f "$EXT/server/pid_server.py" ]] && ! cmp -s "$EXT/server/pid_server.py" "$APP/pid_server.py"; then
  cp "$EXT/server/pid_server.py" "$APP/pid_server.py.tmp" && mv "$APP/pid_server.py.tmp" "$APP/pid_server.py"
  systemctl --user restart pokeidle-market.service && echo "server restarted"
fi
EOF
chmod +x "$APP/pull-update.sh"

# 3) systemd user timer
U="$HOME/.config/systemd/user"
mkdir -p "$U"
cat > "$U/pokeidle-market-update.service" <<EOF
[Unit]
Description=PokeIdle Market Value: pull updates

[Service]
Type=oneshot
ExecStart=$APP/pull-update.sh
EOF
cat > "$U/pokeidle-market-update.timer" <<EOF
[Unit]
Description=PokeIdle Market Value: pull updates every 10 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now pokeidle-market-update.timer

# 4) server service (if not installed yet) and a first run
systemctl --user is-enabled pokeidle-market.service >/dev/null 2>&1 || bash "$EXT/server/install.sh"
"$APP/pull-update.sh"
echo
echo "done. Extension folder: $EXT"
echo "If a profile loaded the extension from another folder, Load unpacked this one instead (once)."
echo "Logs: journalctl --user -u pokeidle-market-update -n 20"

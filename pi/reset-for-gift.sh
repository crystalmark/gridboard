#!/usr/bin/env bash
# Put the display back to how it should be when it is unwrapped: no wifi, default settings, no custom views, and
# the setup screen waiting. Run on the Pi when you have finished trying it:
#     sudo /opt/gridboard/pi/reset-for-gift.sh               forget everything, including the rail logins
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-rail   keep the rail key and Network Rail login you typed in
# The display key (for Claude) is kept either way: it is the one printed for the card. The Pi then switches off.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
KEEP_RAIL=; [ "${1:-}" = "--keep-rail" ] && KEEP_RAIL=1
DATA=/var/lib/gridboard
RUN_AS=$(systemctl show -p User --value gridboard)
HOME_DIR=$(getent passwd "$RUN_AS" | cut -d: -f6)

echo "This will forget every wifi network, the display's settings and custom views$([ -n "$KEEP_RAIL" ] || echo ', and the rail logins'),"
echo "then switch the Pi off. If you are connected over wifi, this session will end."
read -r -p "Type yes to go ahead: " ANSWER
[ "$ANSWER" = yes ] || { echo "Nothing changed."; exit 1; }

systemctl stop gridboard
rm -f "$DATA/config.json" "$DATA/config.json.bak" "$DATA/setup.json" "$DATA"/*.tmp
rm -rf "$DATA/custom"
[ -n "$KEEP_RAIL" ] || rm -f "$DATA/secrets.json" "$DATA/secrets.json.bak" "$DATA/corpus.json"
# The browser's own memory of the last session, so it starts clean.
rm -rf "$HOME_DIR/.config/chromium" "$HOME_DIR/.cache/chromium"
# Shell history may hold things typed while trying it out.
rm -f "$HOME_DIR/.bash_history" /root/.bash_history

echo "Display key for the card: $(grep '^GRIDBOARD_KEY=' /etc/gridboard/env | cut -d= -f2)"
echo "Forgetting wifi and switching off in 5 seconds..."
# Detached, because forgetting the wifi cuts off whoever is running this over it.
nohup sh -c 'sleep 5; nmcli -t -f UUID,TYPE connection show | grep ":802-11-wireless$" | cut -d: -f1 | while read -r u; do nmcli connection delete uuid "$u"; done; sync; poweroff' >/dev/null 2>&1 &

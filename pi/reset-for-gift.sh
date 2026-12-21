#!/usr/bin/env bash
# Put the display back to how it should be when it is unwrapped: no wifi, default settings, no custom views, and
# the setup screen waiting. Run on the Pi when you have finished trying it:
#     sudo /opt/gridboard/pi/reset-for-gift.sh               forget everything, including the rail logins
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-rail   keep the rail key and Network Rail login you typed in
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-place  keep the station, place, postcode and steam watch now set,
#                                                            as this display's home (/etc/gridboard/home.json)
# The display key (for Claude) is kept either way: it is the one printed for the card. The Pi then switches off.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
KEEP_RAIL=; KEEP_PLACE=
for a in "$@"; do case "$a" in --keep-rail) KEEP_RAIL=1;; --keep-place) KEEP_PLACE=1;; *) echo "Unknown option $a"; exit 1;; esac; done
DATA=/var/lib/gridboard
RUN_AS=$(systemctl show -p User --value gridboard)
HOME_DIR=$(getent passwd "$RUN_AS" | cut -d: -f6)

echo "This will forget every wifi network, the display's settings and custom views$([ -n "$KEEP_RAIL" ] || echo ', and the rail logins'),"
echo "then switch the Pi off. If you are connected over wifi, this session will end."
read -r -p "Type yes to go ahead: " ANSWER
[ "$ANSWER" = yes ] || { echo "Nothing changed."; exit 1; }

systemctl stop gridboard
if [ -n "$KEEP_PLACE" ] && [ -f "$DATA/config.json" ]; then
  node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).config; require("fs").writeFileSync(process.argv[2], JSON.stringify({ station: c.station, place: c.place, postcode: c.postcode, steam: { site: c.steam.site } }, null, 1) + "\n");' "$DATA/config.json" /etc/gridboard/home.json
  chmod 644 /etc/gridboard/home.json; echo "Home kept: $(node -p 'JSON.parse(require("fs").readFileSync("/etc/gridboard/home.json", "utf8")).place.name')"
fi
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

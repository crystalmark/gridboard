#!/usr/bin/env bash
# Put the display back to how it should be when it is unwrapped: no wifi, default settings, no custom views, and
# the setup screen waiting. Run on the Pi when you have finished trying it:
#     sudo /opt/gridboard/pi/reset-for-gift.sh               forget everything, including the rail logins
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-rail   keep the rail key and Network Rail login you typed in
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-place  keep the station, place, postcode and steam watch now set,
#                                                            as this display's home (/etc/gridboard/home.json)
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-keys   keep the computers already allowed to log in (yours)
# The display key (for Claude) is kept either way: it is the one printed for the card. The Pi then switches off.
#
# It also closes the doors used while building it: every computer allowed to log in is forgotten (unless
# --keep-keys), and logging in over the network with a password is switched off. After that the only way in over the
# network is "Allow this computer" (ask Claude on the computer, tap Allow on the display), so try that once before
# running this. A keyboard plugged into the Pi still works.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
KEEP_RAIL=; KEEP_PLACE=; KEEP_KEYS=
for a in "$@"; do case "$a" in --keep-rail) KEEP_RAIL=1;; --keep-place) KEEP_PLACE=1;; --keep-keys) KEEP_KEYS=1;; *) echo "Unknown option $a"; exit 1;; esac; done
DATA=/var/lib/gridboard
RUN_AS=$(systemctl show -p User --value gridboard)
HOME_DIR=$(getent passwd "$RUN_AS" | cut -d: -f6)

echo "This will forget every wifi network, the display's settings and custom views$([ -n "$KEEP_RAIL" ] || echo ', and the rail logins'),"
echo "$([ -n "$KEEP_KEYS" ] && echo 'keep the computers allowed to log in' || echo 'forget every computer allowed to log in'), switch password login over the network off,"
echo "then switch the Pi off. If you are connected over wifi, this session will end."
[ -n "$KEEP_KEYS" ] || echo "Afterwards the only way in over the network is \"Allow this computer\" on the display. Have you tried it?"
read -r -p "Type yes to go ahead: " ANSWER
[ "$ANSWER" = yes ] || { echo "Nothing changed."; exit 1; }

systemctl stop gridboard
if [ -n "$KEEP_PLACE" ] && [ -f "$DATA/config.json" ]; then
  node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).config; require("fs").writeFileSync(process.argv[2], JSON.stringify({ station: c.station, place: c.place, postcode: c.postcode, steam: { site: c.steam.site } }, null, 1) + "\n");' "$DATA/config.json" /etc/gridboard/home.json
  chmod 644 /etc/gridboard/home.json; echo "Home kept: $(node -p 'JSON.parse(require("fs").readFileSync("/etc/gridboard/home.json", "utf8")).place.name')"
fi
rm -f "$DATA/config.json" "$DATA/config.json.bak" "$DATA/setup.json" "$DATA"/*.tmp
rm -rf "$DATA/custom"
# What it fetched and worked out while being tried: fetched again at the first start.
rm -f "$DATA/specials.json" "$DATA/schedules.json" "$DATA/vstp-example.json" "$DATA/restore-request" "$DATA"/*.bak.tmp
# Programs set aside by a restore or a reinstall, and the copy the installer was run from.
rm -rf /opt/gridboard-changed-* /opt/gridboard-original-before /opt/gridboard.new /opt/gridboard-original.new "$HOME_DIR/gridboard-src"
diff -rq /opt/gridboard /opt/gridboard-original >/dev/null 2>&1 || echo "NOTE: the program running is not the saved one, so \"Restore saved version\" would change it. If the running one is right, start the Pi again and run: sudo gridboard-restore --save"
# Keys for feeds added while trying it.
printf '# Keys for feeds added to this display, one NAME=value a line. Read in the program as process.env.NAME.\n' > /etc/gridboard/extra.env
chown "$RUN_AS": /etc/gridboard/extra.env; chmod 600 /etc/gridboard/extra.env
# The doors used while building it.
if [ -z "$KEEP_KEYS" ]; then rm -f "$HOME_DIR/.ssh/authorized_keys" "$HOME_DIR/.ssh/authorized_keys2" /root/.ssh/authorized_keys; fi
rm -f "$HOME_DIR/.ssh/known_hosts" "$HOME_DIR/.ssh/known_hosts.old"
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/gridboard.conf
if [ -z "$KEEP_RAIL" ]; then
  rm -f "$DATA/secrets.json" "$DATA/secrets.json.bak" "$DATA/corpus.json"
  # Logins put in the environment file by hand go too; the display key stays.
  sed -i -E 's/^(RAIL_API_KEY|NR_FEED_USER|NR_FEED_PASS)=.*/#\1=/' /etc/gridboard/env
fi
# The browser's own memory of the last session, so it starts clean.
rm -rf "$HOME_DIR/.config/chromium" "$HOME_DIR/.cache/chromium"
# Shell history may hold things typed while trying it out.
rm -f "$HOME_DIR/.bash_history" /root/.bash_history "$HOME_DIR/.node_repl_history" "$HOME_DIR/.lesshst" "$HOME_DIR/.viminfo" "$HOME_DIR/.wget-hsts" "$HOME_DIR/.python_history"

echo "Display key for the card: $(grep '^GRIDBOARD_KEY=' /etc/gridboard/env | cut -d= -f2)"
echo "Forgetting wifi and switching off in 5 seconds..."
# Detached, because forgetting the wifi cuts off whoever is running this over it.
nohup sh -c 'sleep 5; nmcli -t -f UUID,TYPE connection show | grep ":802-11-wireless$" | cut -d: -f1 | while read -r u; do nmcli connection delete uuid "$u"; done; sync; poweroff' >/dev/null 2>&1 &

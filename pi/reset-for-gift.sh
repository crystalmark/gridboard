#!/usr/bin/env bash
# Put the display back to how it should be when it is unwrapped: it asks for the new home's wifi, and nothing else.
# Run on the Pi when you have finished trying it:
#     sudo /opt/gridboard/pi/reset-for-gift.sh               ready to give to someone you trust with your rail logins
#     sudo /opt/gridboard/pi/reset-for-gift.sh --keep-keys   the same, and keep the computers allowed to log in (yours)
#
# Kept: the rail logins and other feeds' keys, the station, place, postcode and steam watch now set (they become this
# display's home, /etc/gridboard/home.json), and the display key for Claude. The wifi networks it knows are kept too,
# but it will not join one by itself: on the setup screen a known network says "saved" and is joined with a tap.
# Forgotten: the other settings, custom views, and what was left from trying it out. The Pi then switches off.
#
# To give it to someone who must not have your logins, use pi/factory-reset.sh instead.
#
# It also closes the doors used while building it: every computer allowed to log in is forgotten (unless
# --keep-keys), and logging in over the network with a password is switched off. After that the only way in over the
# network is "Allow this computer" (ask Claude on the computer, tap Allow on the display), so try that once before
# running this. A keyboard plugged into the Pi still works.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
KEEP_KEYS=
for a in "$@"; do case "$a" in --keep-keys) KEEP_KEYS=1;; *) echo "Unknown option $a"; exit 1;; esac; done
RUN_AS=$(systemctl show -p User --value gridboard)
HOME_DIR=$(getent passwd "${RUN_AS:?}" | cut -d: -f6)
[ -d "${HOME_DIR:?}" ] || { echo "No home folder for $RUN_AS. Nothing changed."; exit 1; }

echo "This will clear the display's settings and custom views, $([ -n "$KEEP_KEYS" ] && echo 'keep the computers allowed to log in' || echo 'forget every computer allowed to log in'),"
echo "and switch the Pi off. Next time it asks for the wifi and nothing else."
echo "Kept: YOUR RAIL LOGINS, its station and place, and the wifi networks it knows (joined again only by a tap)."
[ -n "$KEEP_KEYS" ] || echo "Afterwards the only way in over the network is \"Allow this computer\" on the display. Have you tried it?"
read -r -p "Type yes to go ahead: " ANSWER
[ "$ANSWER" = yes ] || { echo "Nothing changed."; exit 1; }

systemctl stop gridboard
cd /var/lib/gridboard
if [ -f config.json ]; then
  node -e 'const c = JSON.parse(require("fs").readFileSync("config.json", "utf8")).config; require("fs").writeFileSync("/etc/gridboard/home.json", JSON.stringify({ station: c.station, place: c.place, postcode: c.postcode, steam: { site: c.steam.site } }, null, 1) + "\n");'
  chmod 644 /etc/gridboard/home.json
fi
[ ! -f /etc/gridboard/home.json ] || echo "Its home: $(node -p 'const h = JSON.parse(require("fs").readFileSync("/etc/gridboard/home.json", "utf8")); `${h.station?.name || "no"} station, ${h.place?.name || "no place"}`')"
rm -f config.json config.json.bak setup.json setup.json.bak vstp-example.json restore-request
rm -rf /var/lib/gridboard/custom
touch wifi-only; chown "$RUN_AS": wifi-only # the setup screen stops after the wifi (server.js)
cd /
# Programs set aside by a restore or a reinstall, and the copy the installer was run from.
find /opt -mindepth 1 -maxdepth 1 -name 'gridboard-changed-*' -exec rm -r {} +
rm -rf /opt/gridboard-original-before /opt/gridboard.new /opt/gridboard-original.new "${HOME_DIR:?}/gridboard-src"
diff -rq /opt/gridboard /opt/gridboard-original >/dev/null 2>&1 || echo "NOTE: the program running is not the saved one, so \"Restore saved version\" would change it. If the running one is right, start the Pi again and run: sudo gridboard-restore --save"
# The doors used while building it.
if [ -z "$KEEP_KEYS" ]; then rm -f "${HOME_DIR:?}/.ssh/authorized_keys" "${HOME_DIR:?}/.ssh/authorized_keys2" /root/.ssh/authorized_keys; fi
rm -f "${HOME_DIR:?}/.ssh/known_hosts" "${HOME_DIR:?}/.ssh/known_hosts.old"
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/gridboard.conf
# The browser's own memory of the last session, so it starts clean.
rm -rf "${HOME_DIR:?}/.config/chromium" "${HOME_DIR:?}/.cache/chromium"
# Shell history may hold things typed while trying it out.
for f in .bash_history .node_repl_history .lesshst .viminfo .wget-hsts .python_history; do rm -f "${HOME_DIR:?}/$f" "/root/$f"; done

echo "Display key for the card: $(grep '^GRIDBOARD_KEY=' /etc/gridboard/env | cut -d= -f2)"
# Not joined by themselves any more, but kept. This does not drop the connection now in use.
nmcli -t -f UUID,TYPE connection show | { grep ':802-11-wireless$' || true; } | cut -d: -f1 | while read -r u; do nmcli connection modify uuid "$u" connection.autoconnect no; done
echo "Switching off in 5 seconds."
nohup sh -c 'sleep 5; sync; poweroff' >/dev/null 2>&1 &

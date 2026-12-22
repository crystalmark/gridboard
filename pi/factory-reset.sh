#!/usr/bin/env bash
# Forget everything: for giving the display to someone who must not have your logins. Run on the Pi:
#     sudo /opt/gridboard/pi/factory-reset.sh
# (To give it to someone you trust, with the trains working from the start, use pi/reset-for-gift.sh.)
#
# It removes the rail logins and every other feed's key, every wifi network and its password (also the copy Raspberry
# Pi Imager left on the card), the settings, home, custom views and changed programs, the computers allowed to log
# in, the login password, and the logs. It makes a new display key, so a computer that has the old one is shut out.
# The Pi switches off, and next time opens on the full setup: wifi, then the new owner's own rail logins.
#
# What it cannot do: a memory card keeps old data out of reach rather than wiping it, and special equipment may read
# it back. So for someone you do not trust, also make a new rail key and change the Network Rail password.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
[ $# = 0 ] || { sed -n '2,3s/^# *//p' "$0"; exit 1; }
RUN_AS=$(systemctl show -p User --value gridboard)
HOME_DIR=$(getent passwd "${RUN_AS:?}" | cut -d: -f6)
[ "$RUN_AS" != root ] && [ -d "${HOME_DIR:?}" ] || { echo "Cannot tell which user runs the display. Nothing changed."; exit 1; }

echo "FACTORY RESET. This erases the rail logins, all wifi networks, the settings, custom views, any changes made to"
echo "the program, and every computer's access, and it cannot be undone. The Pi then switches off."
read -r -p "Type erase to go ahead: " ANSWER
[ "$ANSWER" = erase ] || { echo "Nothing changed."; exit 1; }
cd /

systemctl stop gridboard gridboard-restore.path
# The program goes back to the one that was installed; every other copy of it goes.
if [ -d /opt/gridboard-original ]; then rm -rf /opt/gridboard; cp -a /opt/gridboard-original /opt/gridboard; fi
find /opt -mindepth 1 -maxdepth 1 -name 'gridboard-changed-*' -exec rm -r {} +
rm -rf /opt/gridboard-original-before /opt/gridboard.new /opt/gridboard-original.new "${HOME_DIR:?}/gridboard-src"

# Logins are written over first, then removed with everything else the display has saved.
find /var/lib/gridboard /etc/gridboard -type f \( -name 'secrets.json*' -o -name '*env' \) -exec shred -u {} +
find /var/lib/gridboard -mindepth 1 -delete
rm -f /etc/gridboard/home.json
KEY=$(node -e 'const c = require("crypto"), a = "abcdefghjkmnpqrstuvwxyz23456789"; console.log(Array.from({ length: 16 }, (_, i) => (i && i % 4 === 0 ? "-" : "") + a[c.randomInt(a.length)]).join(""))')
printf 'GRIDBOARD_KEY=%s\n' "$KEY" > /etc/gridboard/env
chown root:"$RUN_AS" /etc/gridboard/env; chmod 640 /etc/gridboard/env
printf '# Keys for feeds added to this display, one NAME=value a line. Read in the program as process.env.NAME.\n' > /etc/gridboard/extra.env
chown "$RUN_AS": /etc/gridboard/extra.env; chmod 600 /etc/gridboard/extra.env

# Ways in: allowed computers, and the login password (the display logs itself in without one).
rm -rf "${HOME_DIR:?}/.ssh" /root/.ssh
install -d -m 700 -o "$RUN_AS" -g "$(id -gn "$RUN_AS")" "$HOME_DIR/.ssh"
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/gridboard.conf
usermod -p '!' "$RUN_AS"; rm -f /etc/shadow-

# What Raspberry Pi Imager wrote on the card for the first start: the wifi password, the login password and a key.
# First-start setup has done its work, so it is switched off before its files are emptied.
if [ -d /etc/cloud ]; then touch /etc/cloud/cloud-init.disabled; fi
rm -rf /var/lib/cloud/instance /var/lib/cloud/instances /var/lib/cloud/seed
for f in /boot/firmware/user-data /boot/firmware/network-config; do
  if [ -f "$f" ]; then shred "$f"; echo "# Emptied by Gridboard's factory reset." > "$f"; fi
done
rm -f /boot/firmware/firstrun.sh /boot/firmware/custom.toml /boot/firmware/wpa_supplicant.conf /boot/firmware/userconf.txt

# The browser, the desktop's password store, histories and logs.
rm -rf "${HOME_DIR:?}/.config/chromium" "${HOME_DIR:?}/.cache" "${HOME_DIR:?}/.local/share/keyrings" "${HOME_DIR:?}/.npm" /root/.npm /root/.cache
for f in .bash_history .node_repl_history .python_history .lesshst .viminfo .wget-hsts .gitconfig .xsession-errors .xsession-errors.old; do rm -f "${HOME_DIR:?}/$f" "/root/$f"; done
find /var/log/journal /var/tmp -mindepth 1 -delete 2>/dev/null || true
find /var/log -maxdepth 1 -name 'cloud-init*' -delete
LEFT=$(find "$HOME_DIR" -type f -not -path '*/.*')
[ -z "$LEFT" ] || { echo "NOTE: these files are in the home folder and have been left there:"; echo "$LEFT"; }

echo
echo "New display key for the card: $KEY"
echo "Also do this on the websites, in case the card is ever read with special equipment:"
echo "  raildata.org.uk: make a new key.   publicdatafeeds.networkrail.co.uk: change the password."
echo "Forgetting the wifi and switching off in 5 seconds. A connection over wifi ends here."
# Detached, because forgetting the wifi cuts off whoever is running this over it.
nohup sh -c 'sleep 5
  nmcli -t -f UUID,TYPE connection show | grep ":802-11-wireless$" | cut -d: -f1 | while read -r u; do nmcli connection delete uuid "$u"; done
  find /etc/NetworkManager/system-connections -type f -exec shred -u {} +
  grep -l "wifis:" /etc/netplan/*.yaml | while read -r f; do shred -u "$f"; done
  find /var/lib/NetworkManager -type f \( -name "*.lease" -o -name seen-bssids -o -name timestamps \) -delete
  sync; fstrim -a; poweroff' >/dev/null 2>&1 &

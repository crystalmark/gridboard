#!/usr/bin/env bash
# One-off setup on the Pi (Raspberry Pi OS with desktop, Bookworm or later, logged in automatically to the desktop).
# Run from a copy of this repository on the Pi:   sudo pi/install.sh
# Safe to run again: it updates the code and keeps the settings, custom views, key and rail key.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
SRC=$(cd "$(dirname "$0")/.." && pwd)
RUN_AS=${SUDO_USER:-pi}
RUN_UID=$(id -u "$RUN_AS")
HOME_DIR=$(getent passwd "$RUN_AS" | cut -d: -f6)

apt-get update
apt-get install -y grim wlr-randr curl avahi-daemon ca-certificates gnupg
# The browser that shows the display (kiosk.sh). Raspberry Pi OS (Trixie) ships without one: it asks on first use.
command -v chromium >/dev/null || command -v chromium-browser >/dev/null || apt-get install -y chromium || apt-get install -y chromium-browser
# Node 22 or later (package.json). Raspberry Pi OS ships an older one, so it comes from NodeSource's signed apt
# repository, which brings npm with it. Needs the 64-bit Raspberry Pi OS.
node_ok() { command -v node >/dev/null && node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)'; }
if ! node_ok; then
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg
  echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update
  apt-get install -y nodejs
fi
node_ok || { echo "Node 22 or later is needed; this Pi has $(node -v 2>/dev/null || echo none)."; exit 1; }
command -v npm >/dev/null || apt-get install -y npm

mkdir -p /opt/gridboard /var/lib/gridboard /etc/gridboard
# Installing over a display whose owner has changed its program: their version is kept aside, never overwritten unseen.
if [ -d /opt/gridboard-original ] && ! diff -rq -x node_modules /opt/gridboard /opt/gridboard-original >/dev/null 2>&1; then
  KEPT=/opt/gridboard-changed-$(date +%Y%m%d-%H%M%S); cp -a /opt/gridboard "$KEPT"
  KEPT_NOTE="NOTE: this display's program had been changed since it was last saved. That version is kept in $KEPT."
fi
tar -C "$SRC" --exclude='.env*' --exclude=node_modules --exclude=var --exclude=.git --exclude=.claude -cf - . | tar -C /opt/gridboard -xf -
(cd /opt/gridboard && npm ci --omit=dev --no-audit --no-fund)
chown -R "$RUN_AS": /var/lib/gridboard
# The way back (pi/restore.sh): a copy of the program as installed is kept beside it. The running copy belongs to the
# login user, so a computer the owner has allowed in can change it without sudo; the display's own program cannot
# (ProtectSystem in its service).
chown -R "$RUN_AS": /opt/gridboard
rm -rf /opt/gridboard-original.new && cp -a /opt/gridboard /opt/gridboard-original.new && rm -rf /opt/gridboard-original && mv /opt/gridboard-original.new /opt/gridboard-original
install -m 755 "$SRC/pi/restore.sh" /usr/local/sbin/gridboard-restore
cp "$SRC/pi/gridboard-restore.service" "$SRC/pi/gridboard-restore.path" /etc/systemd/system/

if [ ! -f /etc/gridboard/env ]; then
  # The key Claude needs: three short words' worth of letters, easy to read off a card and type.
  # (Made by node: a pipe from /dev/urandom through head ends in a broken pipe, which stops this script.)
  KEY=$(node -e 'const c = require("crypto"), a = "abcdefghjkmnpqrstuvwxyz23456789"; console.log(Array.from({ length: 16 }, (_, i) => (i && i % 4 === 0 ? "-" : "") + a[c.randomInt(a.length)]).join(""))')
  printf 'GRIDBOARD_KEY=%s\n# Free key from raildata.org.uk (Live Departure Board). Without it the trains are samples.\n#RAIL_API_KEY=\n# Free Network Rail open-data account (Train Movements). Without it the train map is a sample.\n#NR_FEED_USER=\n#NR_FEED_PASS=\n' "$KEY" > /etc/gridboard/env
fi
chown root:"$RUN_AS" /etc/gridboard/env; chmod 640 /etc/gridboard/env
# Keys for feeds the owner adds later (see CLAUDE.md): a file of their own, which the login user may write.
[ -f /etc/gridboard/extra.env ] || printf '# Keys for feeds added to this display, one NAME=value a line. Read in the program as process.env.NAME.\n' > /etc/gridboard/extra.env
chown "$RUN_AS": /etc/gridboard/extra.env; chmod 600 /etc/gridboard/extra.env

# "Allow this computer": the owner's computer is let in over SSH by a tap on the display, never by a password.
install -d -m 700 -o "$RUN_AS" -g "$(id -gn "$RUN_AS")" "$HOME_DIR/.ssh"
systemctl enable --now ssh 2>/dev/null || true
if grep -qsE '^(ssh-|ecdsa-|sk-)' "$HOME_DIR/.ssh/authorized_keys"; then
  # Someone can already get in with a key, so logging in with a password is switched off.
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/gridboard.conf
  systemctl reload ssh 2>/dev/null || true
else
  SSH_NOTE="Password login over SSH is still ON: no computer has a key here yet. Allow one (ask Claude on it, then tap Allow on the display) and run this script again to switch passwords off. pi/reset-for-gift.sh switches them off in any case."
fi
sed "s/__USER__/$RUN_AS/; s/__UID__/$RUN_UID/; s|__HOME__|$HOME_DIR|" "$SRC/pi/gridboard.service" > /etc/systemd/system/gridboard.service
systemctl daemon-reload
systemctl enable gridboard
systemctl enable --now gridboard-restore.path
systemctl restart gridboard

# Let the display's own server join wifi networks (the setup screen), and nothing else on the system.
cat > /etc/polkit-1/rules.d/50-gridboard-wifi.rules <<RULES
polkit.addRule(function (action, subject) {
  if (subject.user == "$RUN_AS" && action.id.indexOf("org.freedesktop.NetworkManager.") == 0) return polkit.Result.YES;
});
RULES
raspi-config nonint do_wifi_country GB || true
rfkill unblock wifi || true

# Night dimming turns the panel's own backlight down: the display's user may set it (and nothing else in /sys).
usermod -aG video "$RUN_AS" || true
printf '%s\n' 'SUBSYSTEM=="backlight", ACTION=="add", RUN+="/bin/chgrp video /sys/class/backlight/%k/brightness", RUN+="/bin/chmod g+w /sys/class/backlight/%k/brightness"' > /etc/udev/rules.d/60-gridboard-backlight.rules
udevadm control --reload 2>/dev/null || true; udevadm trigger --subsystem-match=backlight --action=add 2>/dev/null || true

# The screen: never blank, the name gridboard.local on the network, and the kiosk at login.
raspi-config nonint do_blanking 1 || true
# The desktop's own on-screen keyboard stays off: the setup screen has one, and the two would cover each other.
raspi-config nonint do_squeekboard S3 || true
[ "$(hostname)" = gridboard ] || raspi-config nonint do_hostname gridboard || true
# Announce that name over IPv4 only. As wifi comes up the IPv6 address changes, the name is announced twice, and the
# Pi can take its own first announcement for another device and call itself gridboard-2 (seen on a mesh network).
# The IPv6 address is still given in answer: a Mac asks for it too, and waits five seconds each time if nobody replies.
AVAHI=/etc/avahi/avahi-daemon.conf
if [ -f "$AVAHI" ]; then
  sed -i -E 's/^#?use-ipv6=.*/use-ipv6=no/; s/^#?publish-aaaa-on-ipv4=.*/publish-aaaa-on-ipv4=yes/' "$AVAHI"
  systemctl restart avahi-daemon || true
fi
install -m 755 "$SRC/pi/kiosk.sh" /opt/gridboard/pi/kiosk.sh
sudo -u "$RUN_AS" mkdir -p "$HOME_DIR/.config/labwc"
AUTOSTART="$HOME_DIR/.config/labwc/autostart"
grep -qs gridboard "$AUTOSTART" || echo '/opt/gridboard/pi/kiosk.sh &' | sudo -u "$RUN_AS" tee -a "$AUTOSTART" >/dev/null

# The display is switched off at the wall, so as little as possible is written to the card, and nothing that matters
# is left half-written: system logs are kept in memory (lost at power-off), there is no swap file on the card, and the
# browser keeps its profile in memory (see kiosk.sh). The display's own files are saved whole (server/safe.js).
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=16M\n' > /etc/systemd/journald.conf.d/gridboard.conf
systemctl restart systemd-journald || true
if command -v dphys-swapfile >/dev/null; then dphys-swapfile swapoff || true; systemctl disable --now dphys-swapfile || true; fi
CMDLINE=/boot/firmware/cmdline.txt; [ -f "$CMDLINE" ] || CMDLINE=/boot/cmdline.txt
grep -qs 'fsck.repair=yes' "$CMDLINE" || echo "NOTE: $CMDLINE does not have fsck.repair=yes: add it so the card is checked and mended at every start."

echo
echo "Installed. Reboot to start the display:  sudo reboot"
[ -z "${SSH_NOTE:-}" ] || echo "$SSH_NOTE"
[ -z "${KEPT_NOTE:-}" ] || echo "$KEPT_NOTE"
echo "For the card that goes with the display:"
echo "  Display address: gridboard.local"
echo "  Display key:     $(grep '^GRIDBOARD_KEY=' /etc/gridboard/env | cut -d= -f2)"

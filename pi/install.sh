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
apt-get install -y nodejs npm grim wlr-randr curl avahi-daemon
node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' || { echo "Node 18 or later is needed; this Pi OS has $(node -v)."; exit 1; }

mkdir -p /opt/gridboard /var/lib/gridboard /etc/gridboard
tar -C "$SRC" --exclude=node_modules --exclude=var --exclude=.git --exclude=.claude -cf - . | tar -C /opt/gridboard -xf -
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
  KEY=$(tr -dc 'a-hjkmnp-z2-9' </dev/urandom | head -c 16 | sed 's/..../&-/g; s/-$//')
  printf 'GRIDBOARD_KEY=%s\n# Free key from raildata.org.uk (Live Departure Board). Without it the trains are samples.\n#RAIL_API_KEY=\n# Free Network Rail open-data account (Train Movements). Without it the train map is a sample.\n#NR_FEED_USER=\n#NR_FEED_PASS=\n' "$KEY" > /etc/gridboard/env
fi
chown root:"$RUN_AS" /etc/gridboard/env; chmod 640 /etc/gridboard/env

# "Allow this computer": the owner's computer is let in over SSH by a tap on the display, never by a password.
install -d -m 700 -o "$RUN_AS" -g "$(id -gn "$RUN_AS")" "$HOME_DIR/.ssh"
systemctl enable --now ssh 2>/dev/null || true
if grep -qsE '^(ssh-|ecdsa-|sk-)' "$HOME_DIR/.ssh/authorized_keys"; then
  # Someone can already get in with a key, so logging in with a password is switched off.
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/gridboard.conf
  systemctl reload ssh 2>/dev/null || true
else
  SSH_NOTE="Password login over SSH is still ON: no computer has a key here yet. Allow one (ask Claude on it, then tap Allow on the display) and run this script again to switch passwords off."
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

# The screen: never blank, the name gridboard.local on the network, and the kiosk at login.
raspi-config nonint do_blanking 1 || true
[ "$(hostname)" = gridboard ] || raspi-config nonint do_hostname gridboard || true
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
echo "For the card that goes with the display:"
echo "  Display address: gridboard.local"
echo "  Display key:     $(grep '^GRIDBOARD_KEY=' /etc/gridboard/env | cut -d= -f2)"

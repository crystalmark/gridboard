#!/usr/bin/env bash
# Started by the desktop at login: wait for the display's own server (which also turns the screen the way the
# settings say), then show it full screen. If the browser ever exits it is started again.
until curl -fs -o /dev/null http://localhost:3002/healthz; do sleep 1; done
BROWSER=$(command -v chromium || command -v chromium-browser)
# The browser's profile and cache live in memory, not on the card: nothing of the browser's is half-written when the
# power goes, and every switch-on starts from a clean one. The display keeps nothing in the browser.
PROFILE="${XDG_RUNTIME_DIR:-/tmp}/gridboard-chromium"
# The watchdog. A browser can stay running with nothing useful on it (a crashed or frozen page, an error page): the
# loop below never sees that. The display's program knows whether its own page is still reporting in, so when the
# program is up and the page has been silent for three minutes, the browser is closed and the loop starts it again.
# It only acts once the page has reported in at least once since switch-on, so it can never get in the way of a
# first start.
(
  seen=; quiet=0
  while sleep 30; do
    s=$(curl -fs --max-time 5 http://localhost:3002/healthz) || { quiet=0; continue; } # the program is down: systemd's job, not ours
    case "$s" in *'"on":true'*) seen=1; quiet=0;; *) quiet=$((quiet + 1));; esac
    if [ -n "$seen" ] && [ "$quiet" -ge 6 ]; then quiet=0; pkill -f -- "--user-data-dir=$PROFILE" || true; fi
  done
) &
# --password-store=basic: without it the desktop asks for a new "keyring" password on top of the display.
while true; do
  # A crash must not leave a "restore pages?" bubble on a screen with no keyboard.
  sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"Crashed"/"exit_type":"Normal"/' "$PROFILE/Default/Preferences" 2>/dev/null || true
  "$BROWSER" --user-data-dir="$PROFILE" --disk-cache-size=33554432 --kiosk --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble --disable-features=Translate \
    --password-store=basic \
    --overscroll-history-navigation=0 --disable-pinch --check-for-update-interval=31536000 --ozone-platform=wayland http://localhost:3002/
  sleep 2
done

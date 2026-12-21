#!/usr/bin/env bash
# Started by the desktop at login: wait for the display's own server (which also turns the screen the way the
# settings say), then show it full screen. If the browser ever exits it is started again.
until curl -fs -o /dev/null http://localhost:3002/healthz; do sleep 1; done
BROWSER=$(command -v chromium || command -v chromium-browser)
# The browser's profile and cache live in memory, not on the card: nothing of the browser's is half-written when the
# power goes, and every switch-on starts from a clean one. The display keeps nothing in the browser.
PROFILE="${XDG_RUNTIME_DIR:-/tmp}/gridboard-chromium"
while true; do
  # A crash must not leave a "restore pages?" bubble on a screen with no keyboard.
  sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"Crashed"/"exit_type":"Normal"/' "$PROFILE/Default/Preferences" 2>/dev/null || true
  "$BROWSER" --user-data-dir="$PROFILE" --disk-cache-size=33554432 --kiosk --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble --disable-features=Translate \
    --overscroll-history-navigation=0 --disable-pinch --check-for-update-interval=31536000 --ozone-platform=wayland http://localhost:3002/
  sleep 2
done

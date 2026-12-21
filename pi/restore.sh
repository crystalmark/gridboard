#!/usr/bin/env bash
# The way back. The display keeps a copy of its last saved program beside the one it runs, so a change that goes
# wrong is undone on the Pi itself: no repository, account or build is involved. Installed as gridboard-restore.
#
#   sudo gridboard-restore          put the last saved program back; the changed one is kept aside, not deleted
#   sudo gridboard-restore --save   the program running now is good: make it the saved one
#
# It also runs by itself: when the display's program will not start (gridboard.service, OnFailure), and when
# "Restore" is tapped on the display's settings sheet (gridboard-restore.path). Settings, custom views and keys are
# in /var/lib/gridboard and /etc/gridboard and are never touched.
set -euo pipefail
LIVE=${GRIDBOARD_LIVE:-/opt/gridboard}; SAVED=$LIVE-original; ASIDE=$LIVE-changed
DATA=${GRIDBOARD_DATA:-/var/lib/gridboard}
[ "$(id -u)" = 0 ] || [ -n "${GRIDBOARD_TEST:-}" ] || { echo "Run with sudo."; exit 1; }
rm -f "$DATA/restore-request"

if [ "${1:-}" = --save ]; then
  systemctl is-active --quiet gridboard || { echo "The display's program is not running, so it is not saved. Fix it, or put the saved one back: sudo gridboard-restore"; exit 1; }
  rm -rf "$SAVED.new" && cp -a "$LIVE" "$SAVED.new" && rm -rf "$SAVED" && mv "$SAVED.new" "$SAVED"
  echo "Saved. This is now the program the display goes back to."; exit 0
fi

[ -d "$SAVED" ] || { echo "No saved program at $SAVED."; exit 1; }
if diff -rq "$LIVE" "$SAVED" >/dev/null 2>&1; then
  echo "The program is already the saved one. Restarting it."
else
  rm -rf "$ASIDE" "$LIVE.new"
  cp -a "$SAVED" "$LIVE.new"
  chown -R --reference="$LIVE" "$LIVE.new" 2>/dev/null || true
  mv "$LIVE" "$ASIDE" && mv "$LIVE.new" "$LIVE"
  echo "The saved program is back. The changed one is kept in $ASIDE."
fi
systemctl reset-failed gridboard 2>/dev/null || true
systemctl restart gridboard

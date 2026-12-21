#!/usr/bin/env bash
# The way back. The display keeps a copy of its last saved program beside the one it runs, so a change that goes
# wrong is undone on the Pi itself: no repository, account or build is involved. Installed as gridboard-restore.
#
#   sudo gridboard-restore          put the last saved program back; the changed one is kept aside, not deleted
#   sudo gridboard-restore --save   the program running now is good: make it the saved one
#   sudo gridboard-restore --list   the changed programs that have been kept aside, newest first
#
# It also runs by itself: when the display's program will not start (gridboard.service, OnFailure), and when
# "Restore" is tapped on the display's settings sheet (gridboard-restore.path). Settings, custom views and keys are
# in /var/lib/gridboard and /etc/gridboard and are never touched.
#
# Nothing is thrown away on the spot: each changed program set aside is kept under its own date (the newest three),
# and --save keeps the saved program it replaces as <saved>-before.
set -euo pipefail
LIVE=${GRIDBOARD_LIVE:-/opt/gridboard}; SAVED=$LIVE-original
DATA=${GRIDBOARD_DATA:-/var/lib/gridboard}
[ "$(id -u)" = 0 ] || [ -n "${GRIDBOARD_TEST:-}" ] || { echo "Run with sudo."; exit 1; }
aside() { ls -1d "$LIVE"-changed-* 2>/dev/null | sort -r || true; }
service() { [ -n "${GRIDBOARD_TEST:-}" ] || systemctl "$@"; }

if [ "${1:-}" = --list ]; then
  [ -n "$(aside)" ] && aside || echo "No changed program has been set aside."
  exit 0
fi
rm -f "$DATA/restore-request"

if [ "${1:-}" = --save ]; then
  service is-active --quiet gridboard || { echo "The display's program is not running, so it is not saved. Fix it, or put the saved one back: sudo gridboard-restore"; exit 1; }
  rm -rf "$SAVED.new"; cp -a "$LIVE" "$SAVED.new"
  if [ -d "$SAVED" ]; then rm -rf "$SAVED-before"; mv "$SAVED" "$SAVED-before"; fi
  mv "$SAVED.new" "$SAVED"
  echo "Saved. This is now the program the display goes back to. (The one it replaces is kept in $SAVED-before.)"; exit 0
fi

[ -d "$SAVED" ] || { echo "No saved program at $SAVED."; exit 1; }
if diff -rq "$LIVE" "$SAVED" >/dev/null 2>&1; then
  echo "The program is already the saved one. Restarting it."
else
  KEPT="$LIVE-changed-$(date +%Y%m%d-%H%M%S)"
  rm -rf "$LIVE.new"; cp -a "$SAVED" "$LIVE.new" || { echo "NOT restored: the saved program could not be copied (is the card full?)."; exit 1; }
  chown -R --reference="$LIVE" "$LIVE.new" 2>/dev/null || true
  if ! mv "$LIVE" "$KEPT"; then rm -rf "$LIVE.new"; echo "NOT restored: the changed program could not be moved aside."; exit 1; fi
  if ! mv "$LIVE.new" "$LIVE"; then mv "$KEPT" "$LIVE"; echo "NOT restored: the saved program could not be put in place. The changed one is still running."; exit 1; fi
  aside | tail -n +4 | while read -r old; do rm -rf "$old"; done # the newest three are kept
  echo "The saved program is back. The changed one is kept in $KEPT: copy work from there rather than starting again."
fi
service reset-failed gridboard 2>/dev/null || true
service restart gridboard

#!/usr/bin/env bash
# Put the rail logins on the display from the Mac, instead of typing them on its screen. Nothing is shown or kept.
#   pi/send-logins.sh rail [user@host]   the Rail Data Marketplace key, from the clipboard (copy it first)
#   pi/send-logins.sh nr   [user@host]   the Network Rail login this Mac already uses (var/secrets.json)
# It goes over SSH to the display's own setup check, which tries the login before saving it. That check answers only
# the display's own page; whoever can log in to the Pi stands in for it here, by sending the mark that page carries.
set -euo pipefail
cd "$(dirname "$0")/.."
WHAT=${1:-}; TARGET=${2:-tim@gridboard.local}
send() { ssh "$TARGET" "curl -sS --max-time 40 -H 'sec-fetch-site: same-origin' -H 'content-type: application/json' --data-binary @- http://localhost:3002/api/setup/$WHAT"; }
case "$WHAT" in
  rail) REPLY_=$(pbpaste | node -e 'const t = require("fs").readFileSync(0, "utf8").trim(); if (/\s/.test(t) || t.length < 20 || t.length > 200) { console.error("The clipboard does not hold a key. Copy the Consumer key, then run this again."); process.exit(1); } process.stdout.write(JSON.stringify({ key: t }))' | send);;
  nr) REPLY_=$(node -e 'const s = JSON.parse(require("fs").readFileSync("var/secrets.json", "utf8")); if (!s.NR_FEED_USER || !s.NR_FEED_PASS) { console.error("No Network Rail login is saved on this Mac."); process.exit(1); } process.stdout.write(JSON.stringify({ user: s.NR_FEED_USER, pass: s.NR_FEED_PASS }))' | send);;
  *) sed -n '2,4s/^# *//p' "$0"; exit 1;;
esac
printf '%s' "$REPLY_" | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(r.message || r.error || "No answer."); process.exit(r.ok ? 0 : 1)'
if [ "$WHAT" = rail ]; then pbcopy </dev/null; echo "Clipboard cleared."; fi

#!/usr/bin/env bash
# From the development machine, while on the same network as the display: copy this repository to the Pi and
# (re)install it. Settings, custom views and keys on the Pi are kept.   pi/push.sh [user@host]
set -euo pipefail
cd "$(dirname "$0")/.."
TARGET=${1:-pi@gridboard.local}
npm test
COPYFILE_DISABLE=1 tar --exclude='.env*' --exclude=node_modules --exclude=var --exclude=.git --exclude=.claude -czf - . | ssh "$TARGET" 'rm -rf ~/gridboard-src && mkdir ~/gridboard-src && tar -C ~/gridboard-src -xzf - && sudo ~/gridboard-src/pi/install.sh'

// Saving a file so that pulling the plug cannot leave half of one. The display is switched off at the wall, so every
// file it keeps is written under another name, forced onto the card, and only then given its real name: after a power
// cut the file is either the old one or the new one, whole. A copy from the last good start is kept as well, for the
// rare card fault that damages a file anyway.
import { openSync, writeSync, fsyncSync, closeSync, renameSync, readFileSync, existsSync, copyFileSync } from 'node:fs';
import path from 'node:path';

export function writeSafe(file, data, mode = 0o644) {
  const tmp = file + '.tmp', fd = openSync(tmp, 'w', mode);
  try { writeSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
  try { const d = openSync(path.dirname(file), 'r'); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* not every system lets a folder be flushed */ }
}
// Reads a JSON file kept with a spare copy: the file itself, else the copy from the last good start, else null.
// A good read refreshes the copy.
export function readKept(file) {
  const spare = file + '.bak';
  for (const f of [file, spare]) {
    if (!existsSync(f)) continue;
    try {
      const v = JSON.parse(readFileSync(f, 'utf8'));
      if (f === file) try { copyFileSync(file, spare); } catch { /* no spare this time */ }
      else console.error(`${path.basename(file)} was unreadable: using the copy from the last good start`);
      return v;
    } catch { /* try the spare */ }
  }
  return null;
}

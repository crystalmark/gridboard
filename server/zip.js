// The Claude Desktop extension (extension/) packed as a zip, which is all a .mcpb file is, so the display can hand
// it to the owner's computer itself: http://<display>.local:3002/extension. Nothing secret is in it; the key is
// typed in when it is installed. Packed here so the Pi needs no build step or zip program.
import { readFileSync, readdirSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';

const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// files: [{ name: 'server/index.js', data: Buffer }]
export function zip(files) {
  const parts = [], central = []; let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), packed = deflateRawSync(f.data), crc = crc32(f.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12); // 1 January 1980: the same file every time
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(f.data.length, 22); head.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(0x0314, 4); dir.writeUInt16LE(20, 6); head.copy(dir, 8, 6, 30); // flags … name length
    dir.writeUInt32LE((0o100644 << 16) >>> 0, 38); dir.writeUInt32LE(at, 42);
    parts.push(head, name, packed); central.push(dir, name);
    at += 30 + name.length + packed.length;
  }
  const dirSize = central.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirSize, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...central, end]);
}

const walk = (dir, under = '') => readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) =>
  e.name.startsWith('.') || e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(dir, e.name), `${under}${e.name}/`) : [{ name: under + e.name, data: readFileSync(path.join(dir, e.name)) }]);

// address: this display's own name on the network, offered as the default so the owner need not type it.
export function extensionFile(dir, address) {
  return zip(walk(dir).map((f) => {
    if (f.name !== 'manifest.json' || !address) return f;
    const m = JSON.parse(f.data); m.user_config.address.default = address;
    return { name: f.name, data: Buffer.from(JSON.stringify(m, null, 2) + '\n') };
  }));
}

#!/usr/bin/env node
// The Claude Desktop side of Gridboard: a few lines that pass Claude's requests to the display over the home network.
// All the tools live on the display itself, so updating the display updates what Claude can do, with nothing to
// reinstall here. Needs only Node (Claude Desktop brings its own).
import { createInterface } from 'node:readline';

const address = (process.env.GRIDBOARD_ADDRESS || 'gridboard.local').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
const key = (process.env.GRIDBOARD_KEY || '').trim();
const url = `http://${address.includes(':') ? address : address + ':3002'}/mcp/${encodeURIComponent(key)}`;
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function forward(msg) {
  const wantsReply = msg.id !== undefined && msg.method !== undefined;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(msg), signal: AbortSignal.timeout(60_000) });
    if (r.status === 404) throw new Error('The display did not accept the key. Check the key in this extension\'s settings matches the one on the card that came with the display.');
    if (!wantsReply) return;
    const text = await r.text();
    if (!text) throw new Error(`The display answered ${r.status} with nothing.`);
    send(JSON.parse(text));
  } catch (e) {
    if (!wantsReply) return;
    const unreachable = e.cause?.code || e.name === 'TimeoutError';
    const why = unreachable
      ? `Could not reach the display at ${address}. Is it switched on, and is this computer on the same wifi? (${e.cause?.code || 'timed out'})`
      : e.message;
    // A tool call fails as a message Claude can read out; anything else as a protocol error.
    if (msg.method === 'tools/call') send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: why }], isError: true } });
    else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: why } });
  }
}

// Requests are answered in the order they were asked, one at a time: the display is a small computer.
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  queue = queue.then(() => forward(msg));
}).on('close', () => queue.then(() => process.exit(0)));

#!/usr/bin/env node
// The Claude Desktop side of Gridboard: a few lines that pass Claude's requests to the display over the home network.
// All the tools live on the display itself, so updating the display updates what Claude can do, with nothing to
// reinstall here. Needs only Node (Claude Desktop brings its own).
//
// The display is switched off at the wall when not wanted, so this must start and answer without it: it greets
// Claude itself, remembers the display's list of tools from the last time it was reached, and always offers one
// tool of its own, display_status, that says in plain words whether the display can be reached and what to check.
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const address = (process.env.GRIDBOARD_ADDRESS || 'gridboard.local').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
const key = (process.env.GRIDBOARD_KEY || '').trim();
const host = address.includes(':') ? address : address + ':3002';
const url = `http://${host}/mcp/${encodeURIComponent(key)}`;
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

// What the display said last time, kept between runs.
const KEPT = path.join(process.env.GRIDBOARD_CACHE || path.join(os.homedir(), '.gridboard'), 'extension.json');
let kept = {}; try { kept = JSON.parse(readFileSync(KEPT, 'utf8')); } catch { /* first run */ }
const keep = (patch) => { kept = { ...kept, ...patch }; try { mkdirSync(path.dirname(KEPT), { recursive: true }); writeFileSync(KEPT, JSON.stringify(kept)); } catch { /* not kept this time */ } };

const STATUS_TOOL = {
  name: 'display_status',
  description: 'Whether the display can be reached from this computer right now, and if not, what the owner should check. Use this first whenever another tool fails, or the owner says the display is blank, stuck or not responding.',
  inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true },
};
const OFFLINE_NOTE = 'This is a desk display that shows Britain\'s power grid and trains. It cannot be reached at the moment (it is switched off at the wall when not in use). Call display_status to see why, and tell the owner what to check. Its other tools appear once it is on.';

// In plain words, why the display did not answer.
function why(e) {
  const code = e?.cause?.code || (e?.name === 'TimeoutError' ? 'TIMEOUT' : '');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `This computer cannot find "${address}" on the network. Is the display switched on, and is this computer on the same wifi as it? If both are, the display's settings (the ⚙ button on its screen) show its address: put that in this extension's settings.`;
  if (code === 'ECONNREFUSED') return `The display at ${address} is on but its program is not answering: it may be starting up. Wait a minute and try again. If it stays like this, switch it off and on at the wall (that is safe).`;
  if (code === 'TIMEOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EHOSTDOWN' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return `No answer from the display at ${address}. Is it switched on, and is this computer on the same wifi as it?`;
  if (!e?.message || e.message === 'fetch failed') return `No answer from the display at ${address}${e?.cause?.message ? ` (${e.cause.message})` : ''}. Is it switched on, and is this computer on the same wifi as it?`;
  return e.message;
}

async function ask(msg, ms) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(msg), signal: AbortSignal.timeout(ms) });
  if (r.status === 404) throw new Error('The display did not accept the key. The key in this extension\'s settings must match the one on the display: tap ⚙ on its screen, "Claude extension".');
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* not ours */ }
  if (!j || j.jsonrpc !== '2.0') throw new Error(j?.error ? `The display refused that: ${typeof j.error === 'string' ? j.error : j.error.message || 'no reason given'}` : `Something at ${address} answered, but it is not the display (${r.status}). Check the address in this extension's settings.`);
  return j;
}

async function status() {
  try {
    const r = await fetch(`http://${host}/healthz`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    if (!j.ok) throw new Error('unexpected answer');
    try { await ask({ jsonrpc: '2.0', id: 0, method: 'ping' }, 6000); } catch (e) { if (/key/.test(e.message)) return e.message; }
    return `The display at ${address} is on and answering. Its screen is ${j.screen?.summary || 'not reporting'}.`;
  } catch (e) { return why(e); }
}

async function handle(msg) {
  const reply = msg.id !== undefined && msg.method !== undefined;
  const result = (r) => send({ jsonrpc: '2.0', id: msg.id, result: r });
  const say = (text, isError = false) => result({ content: [{ type: 'text', text }], isError });
  if (!reply) { if (msg.method) ask(msg, 5000).catch(() => {}); return; } // a notification: passed on if the display is there
  if (msg.method === 'ping') return result({});
  if (msg.method === 'tools/call' && msg.params?.name === 'display_status') return say(await status());

  if (msg.method === 'initialize') {
    let got = null; try { got = (await ask(msg, 4000)).result; } catch { /* off: greeted from here */ }
    if (got?.instructions) keep({ instructions: got.instructions });
    return result({
      protocolVersion: got?.protocolVersion || msg.params?.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: got?.serverInfo || { name: 'gridboard', version: '0.1.0' },
      instructions: got?.instructions || (kept.instructions ? `${kept.instructions}\n(The display did not answer just now: call display_status if a tool fails.)` : OFFLINE_NOTE),
    });
  }
  if (msg.method === 'tools/list') {
    let tools = null; try { tools = (await ask(msg, 8000)).result?.tools; } catch { /* off: the list from last time */ }
    if (tools?.length) keep({ tools });
    return result({ tools: [...(tools || kept.tools || []).filter((t) => t.name !== STATUS_TOOL.name), STATUS_TOOL] });
  }
  try { send({ ...(await ask(msg, 90_000)), id: msg.id }); }
  catch (e) {
    // A tool call fails as words Claude can read out; anything else as a protocol error.
    if (msg.method === 'tools/call') say(why(e), true);
    else if (/\/list$/.test(msg.method)) result({ [msg.method.split('/')[0]]: [] });
    else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: why(e) } });
  }
}

// Requests are answered in the order they were asked, one at a time: the display is a small computer.
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  queue = queue.then(() => handle(msg)).catch(() => {});
}).on('close', () => queue.then(() => process.exit(0)));

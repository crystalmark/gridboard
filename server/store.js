// The config store: one JSON file holding the current settings, the last 20 versions (for undo) and nothing else.
// Custom views live beside it as var/custom/<name>/index.html, each with its last ten saves (versions/) so a change
// can be taken back; a deleted view is kept in var/custom/.deleted until one of the same name is deleted after it.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { writeSafe, readKept } from './safe.js';
import { DEFAULT_CONFIG, mergeConfig, isCustomName, VIEWS } from '../public/shared.js';

// Where this particular display lives: a small file kept on the device, outside the program and its settings, naming
// its own station, place, postcode and steam watch. They replace the program's defaults (York), so "reset to
// defaults" and pi/reset-for-gift.sh come back to the owner's home, and the program itself names nobody's.
export function useHome(file) {
  let home; try { home = JSON.parse(readFileSync(file, 'utf8')); } catch { return false; }
  const only = Object.fromEntries(['station', 'place', 'postcode'].filter((k) => home?.[k] != null).map((k) => [k, home[k]]));
  if (home?.steam?.site) only.steam = { site: home.steam.site };
  const r = mergeConfig(DEFAULT_CONFIG, only);
  if (r.error) { console.error(`${file}: ${r.error}`); return false; }
  Object.assign(DEFAULT_CONFIG, r.config); return true;
}

export function openStore(dir) {
  mkdirSync(path.join(dir, 'custom'), { recursive: true });
  const file = path.join(dir, 'config.json');
  let state = { version: 1, updatedAt: new Date().toISOString(), config: structuredClone(DEFAULT_CONFIG), history: [] };
  if (existsSync(file) || existsSync(file + '.bak')) {
    const s = readKept(file); // the file, or the copy from the last good start if a power cut or card fault damaged it
    // Settings added since the file was written take their defaults.
    if (s?.config) state = { ...state, ...s, config: { ...structuredClone(DEFAULT_CONFIG), ...s.config, panels: { ...DEFAULT_CONFIG.panels, ...s.config?.panels }, steam: { ...structuredClone(DEFAULT_CONFIG.steam), ...s.config?.steam } } };
    else console.error('config.json unreadable, starting from defaults');
  }
  const save = () => writeSafe(file, JSON.stringify(state, null, 2));
  const customDir = (name) => path.join(dir, 'custom', name);
  const listCustom = () => readdirSync(path.join(dir, 'custom'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(customDir(d.name), 'index.html'))).map((d) => d.name).sort();
  // Earlier saves of a view: var/custom/<name>/versions/<when>.html, the newest ten, newest first.
  const versionDir = (name) => path.join(customDir(name), 'versions');
  const trashDir = (name) => path.join(dir, 'custom', '.deleted', name);
  const versions = (name) => { try { return readdirSync(versionDir(name)).filter((f) => f.endsWith('.html')).sort().reverse(); } catch { return []; } };
  const keepVersion = (name) => {
    const p = path.join(customDir(name), 'index.html');
    if (!existsSync(p)) return;
    const now = readFileSync(p, 'utf8'), v = versions(name);
    if (v[0] && readFileSync(path.join(versionDir(name), v[0]), 'utf8') === now) return; // already kept
    mkdirSync(versionDir(name), { recursive: true });
    let stamp = new Date().toISOString().replace(/[:.]/g, '-'); while (existsSync(path.join(versionDir(name), stamp + '.html'))) stamp += 'x';
    writeFileSync(path.join(versionDir(name), stamp + '.html'), now);
    for (const old of versions(name).slice(10)) rmSync(path.join(versionDir(name), old), { force: true });
  };
  const commit = (config, what, quiet = false) => {
    // A change the display made by itself (a followed train finishing) is not a step to undo back into.
    if (quiet) { state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString(), config }; save(); return state; }
    state.history = [{ version: state.version, updatedAt: state.updatedAt, config: state.config, what: state.what }, ...state.history].slice(0, 20);
    state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString(), config, what };
    save();
    return state;
  };
  return {
    get: () => state,
    listCustom,
    update(patch, what = 'change', { quiet = false } = {}) {
      const r = mergeConfig(state.config, patch, listCustom());
      if (r.error) return r;
      return { state: commit(r.config, what, quiet) };
    },
    // A screen picked from the menu stays until another is picked. Not a step to undo, and undoing something else (a
    // theme, say) must not move the screen, so the earlier settings kept for undo take the new choice too.
    choose(view, country) {
      const c = state.config, patch = { view, ...(country ? { country } : {}) };
      const r = mergeConfig(c, { ...patch, ...(view === 'follow' && c.view !== 'follow' ? { viewBefore: c.view } : {}) }, listCustom());
      if (r.error) return r;
      state.history = state.history.map((h) => ({ ...h, config: { ...h.config, ...patch } }));
      return { state: commit(r.config, 'screen', true) };
    },
    // Following a train takes over the screen; what was chosen before is remembered and comes back afterwards.
    follow(target, what, extra = {}) {
      return this.update({ follow: target, view: 'follow', ...extra, ...(state.config.view !== 'follow' ? { viewBefore: state.config.view } : {}) }, what);
    },
    unfollow(what = 'stop following', opts = {}) {
      const c = state.config, was = c.viewBefore;
      const back = was && was !== 'follow' && (was === 'auto' || VIEWS.includes(was) || listCustom().includes(was)) ? was : 'grid';
      return this.update({ follow: null, viewBefore: null, ...(c.view === 'follow' ? { view: back } : {}) }, what, opts);
    },
    undo() {
      const [prev, ...rest] = state.history;
      if (!prev) return { error: 'There is nothing to undo.' };
      // A view that has since been deleted cannot come back as the one on show.
      const r = mergeConfig(DEFAULT_CONFIG, prev.config, listCustom());
      const undone = state.what;
      state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString(), config: r.error ? { ...prev.config, view: 'grid', rotateViews: ['grid', 'trains'], schedule: [] } : r.config, what: `undo of: ${undone}`, history: rest };
      save();
      return { state, undone };
    },
    reset() { return { state: commit(structuredClone(DEFAULT_CONFIG), 'reset to defaults') }; },
    // Custom views -------------------------------------------------------------------------------------------------
    customPath: (name) => (isCustomName(name) ? path.join(customDir(name), 'index.html') : null),
    readCustom(name) { const p = this.customPath(name); return p && existsSync(p) ? readFileSync(p, 'utf8') : null; },
    customInfo: () => listCustom().map((name) => { const p = path.join(customDir(name), 'index.html'); const s = statSync(p); return { name, bytes: s.size, savedAt: s.mtime.toISOString(), earlierVersions: versions(name).length }; }),
    deletedViews: () => { try { return readdirSync(trashDir(''), { withFileTypes: true }).filter((d) => d.isDirectory() && isCustomName(d.name)).map((d) => d.name).sort(); } catch { return []; } },
    saveCustom(name, html) {
      if (!isCustomName(name)) return { error: 'A view name is lower-case letters, digits and hyphens (e.g. "tides"), and cannot be grid, trains or auto.' };
      if (typeof html !== 'string' || !html.trim()) return { error: 'The view needs some HTML.' };
      if (Buffer.byteLength(html) > 400_000) return { error: 'The view is limited to 400 KB.' };
      if (!existsSync(customDir(name)) && listCustom().length >= 20) return { error: 'There are already 20 custom views; delete one first.' };
      mkdirSync(customDir(name), { recursive: true });
      const p = path.join(customDir(name), 'index.html');
      keepVersion(name);
      writeSafe(p, html);
      state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString() }; save(); // so the display reloads it
      return { ok: true, isNew: versions(name).length === 0 };
    },
    // Back to an earlier save: 1 is the one before this, 2 the one before that. What is on show now is kept as a
    // version first, so going back can itself be reversed. A deleted view comes back as it was.
    restoreCustom(name, back = 1) {
      if (!isCustomName(name)) return { error: `There is no custom view called "${name}".` };
      if (!existsSync(customDir(name))) {
        if (!existsSync(trashDir(name))) return { error: `There is no custom view called "${name}", and no deleted one of that name.` };
        renameSync(trashDir(name), customDir(name));
        state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString() }; save();
        return { ok: true, undeleted: true };
      }
      const v = versions(name), pick = v[Math.max(1, Math.round(back) || 1) - 1];
      if (!pick) return { error: v.length ? `"${name}" has only ${v.length} earlier version${v.length > 1 ? 's' : ''}.` : `There is no earlier version of "${name}" to go back to.` };
      const html = readFileSync(path.join(versionDir(name), pick), 'utf8');
      keepVersion(name);
      writeSafe(path.join(customDir(name), 'index.html'), html);
      state = { ...state, version: state.version + 1, updatedAt: new Date().toISOString() }; save();
      return { ok: true, left: versions(name).length };
    },
    deleteCustom(name) {
      if (!isCustomName(name) || !existsSync(customDir(name))) return { error: `There is no custom view called "${name}".` };
      // Kept aside, not destroyed: restoreCustom brings it back.
      mkdirSync(trashDir(''), { recursive: true }); rmSync(trashDir(name), { recursive: true, force: true }); renameSync(customDir(name), trashDir(name));
      // Take the deleted view out of anything that points at it, so the screen never shows a hole.
      const c = structuredClone(state.config);
      if (c.view === name) c.view = 'grid';
      c.rotateViews = c.rotateViews.filter((v) => v !== name); if (c.rotateViews.length < 2) c.rotateViews = ['grid', 'trains'];
      c.schedule = c.schedule.filter((r) => r.view !== name);
      commit(c, `deleted view ${name}`);
      return { ok: true };
    },
  };
}

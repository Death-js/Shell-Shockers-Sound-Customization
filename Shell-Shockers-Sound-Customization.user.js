// ==UserScript==
// @name         Shell Shockers Sound Customization Mod
// @namespace    local.ss.soundcustom
// @version      1.5.0
// @description  Default, muted or custom audio for each menu/UI sound and button.
// @match        *://*.shellshock.io/*
// @match        *://*.shellshockers.best/*
// @match        *://*.yolk.life/*
// @match        *://*.eggcombat.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  // ===== CHANGE THE MENU KEY HERE (for example 'K', 'P' or 'F4') =====
  const MENU_KEY = 'J';
  // ==================================================================

  if (window.__ssSoundCustom) return;
  window.__ssSoundCustom = true;

  const STORE = 'ssSoundCustom.v1';
  const CELL = 'ssc-cell';
  const MAX_BYTES = 5 * 1024 * 1024;
  // Never touched, whatever else happens.
  const GAMEPLAY = /^(gun|melee|weapon|shell_|grenade|explo|footstep|step|jump|reload)/i;
  const UI_NAME = /^ui[_-]/i;
  const CLICKABLE = 'button,a,input,select,label,[role=button],[onclick],.ss_button';

  /* ---------- Saved configuration ---------- */
  let cfg = { modes: {}, files: {}, seen: {}, muteAll: false };
  try { cfg = Object.assign(cfg, JSON.parse(localStorage.getItem(STORE)) || {}); } catch {}
  let dirty = true;
  const save = () => {
    try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e) { say('Could not save settings: ' + e.message); }
  };

  /* ---------- Audio files (IndexedDB) ---------- */
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('ssSoundCustom', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('files');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('files', mode);
        const req = fn(tx.objectStore('files'));
        tx.oncomplete = () => { db.close(); resolve(req.result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }

  async function migrate() {
    for (const old of Object.keys(cfg.seen).filter(k => k[0] === 'b' && k.includes('|'))) {
      const entry = cfg.seen[old];
      const key = 'b:' + String(entry.label).toLowerCase().replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
      const next = cfg.seen[key] || (cfg.seen[key] = { name: entry.name, names: [], label: entry.label });
      if (!next.names.includes(entry.name)) next.names.push(entry.name);
      if (cfg.files[old] && !cfg.files[key]) {
        try {
          const file = await idb('readonly', s => s.get(old));
          await idb('readwrite', s => s.put(file, key));
          cfg.files[key] = cfg.files[old];
        } catch (e) { console.warn('[Sound Customization]', e); continue; }
      }
      if (cfg.modes[old] && !cfg.modes[key]) cfg.modes[key] = cfg.modes[old];
      delete cfg.seen[old]; delete cfg.modes[old]; delete cfg.files[old];
    }
    save();
  }
  const migrated = migrate();

  /* ---------- Game audio (BAWK) ---------- */
  let B = null;          // window.BAWK
  let original = null;   // the game's own play()
  const buffers = new Map();
  const hooked = new WeakSet();

  const output = () => B.inputNode || B.gainNode || B.audioCtx.destination;

  async function loadFile(key) {
    const file = await idb('readonly', s => s.get(key));
    if (!file) throw new Error('file is missing, upload it again');
    buffers.set(key, await B.audioCtx.decodeAudioData(file.data.slice(0)));
  }

  function source(buffer, to) {
    const src = B.audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(to || output());
    src.start();
    return src;
  }
  // The game expects a source back (it waits for it to end), so "muted" is a one-sample silent source.
  const silence = to => source(B.audioCtx.createBuffer(1, 1, B.audioCtx.sampleRate), to);

  /* ---------- Which button was just clicked ---------- */
  let click = null;
  // Same wording means same button, ignoring capitals and changing numbers.
  const buttonId = label => String(label).toLowerCase().replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || String(label);

  function describe(target) {
    if (!(target instanceof Element) || target.closest(`#${CELL},#ssc-open`)) return null;
    let el = target.closest(CLICKABLE);
    // Otherwise take the outermost "pointer" element, so the icon and text of one button count as one.
    if (!el && getComputedStyle(target).cursor === 'pointer') {
      el = target;
      while (el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer') el = el.parentElement;
    }
    if (!el) return null;
    const img = el.querySelector('img');
    const icon = el.querySelector('i[class],svg[class]');
    const label = ((el.innerText || '').replace(/\s+/g, ' ').trim() ||
      el.title || el.getAttribute('aria-label') ||
      (img && (img.alt || (img.getAttribute('src') || '').split('/').pop())) ||
      (icon && icon.getAttribute('class')) || el.id || el.getAttribute('class') || el.tagName).slice(0, 40);
    return { id: buttonId(label), label };
  }

  function onPointer(e) {
    const info = describe(e.target);
    // A press and its click are one action, so a custom sound only plays once for both.
    const used = e.type === 'click' && click && info && click.type === 'pointerdown' && click.id === info.id && click.used;
    click = info && Object.assign(info, { at: performance.now(), type: e.type, used: !!used });
    if (B && B.audioCtx.state === 'suspended') B.audioCtx.resume().catch(() => {});
  }
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('click', onPointer, true);

  /* ---------- Discovery and rules ---------- */
  let lastHeard = '';

  function learn(name, btn) {
    let changed = false;
    if (!cfg.seen['s:' + name]) {
      cfg.seen['s:' + name] = { name };
      changed = true;
    }
    if (btn) {
      const key = 'b:' + btn.id;
      let entry = cfg.seen[key];
      if (!entry && Object.keys(cfg.seen).filter(k => k[0] === 'b').length < 200) {
        entry = cfg.seen[key] = { name, names: [], label: btn.label };
        changed = true;
      }
      if (entry && !entry.names.includes(name)) { entry.names.push(name); changed = true; }
    }
    if (changed) { save(); dirty = true; }
    lastHeard = btn ? `${pretty(name)} (clicked ${niceLabel(btn.label)})` : pretty(name);
    const line = document.getElementById('ssc-last');
    if (line) line.textContent = 'Last UI sound heard: ' + lastHeard;
  }

  // Returns a replacement source, or null to let the game play normally.
  function replace(name, to, fallback) {
    if (fallback && B.sounds && !B.sounds[name]) name = fallback;
    if (typeof name !== 'string' || GAMEPLAY.test(name)) return null;
    // Positional output means a sound in the 3D world, so it is gameplay.
    if (to && to !== B.inputNode && to !== B.gainNode) return null;
    // Unprefixed names only count while the mouse is not locked into a match.
    if (!UI_NAME.test(name) && document.pointerLockElement) return null;

    const btn = click && performance.now() - click.at < 200 ? click : null;
    if (!document.pointerLockElement) learn(name, btn);

    if (cfg.muteAll) return silence(to);
    const buttonKey = btn && 'b:' + btn.id;
    const key = buttonKey && cfg.modes[buttonKey] ? buttonKey : 's:' + name;
    const mode = cfg.modes[key];
    if (mode === 'muted') return silence(to);
    if (mode === 'custom' && buffers.has(key)) {
      if (key === buttonKey) {
        if (btn.used) return silence(to);
        btn.used = true;
      }
      return source(buffers.get(key), to);
    }
    return null; // "default", "original", or a file that is not loaded yet
  }

  function hook() {
    const bawk = window.BAWK;
    if (!bawk || typeof bawk.play !== 'function' || !bawk.audioCtx || hooked.has(bawk)) return;
    B = bawk;
    const inner = bawk.play;
    original = (...args) => inner.apply(bawk, args);
    const wrapper = function (name, to, fallback) {
      try {
        const src = replace(name, to, fallback);
        if (src) return src;
      } catch (e) { console.warn('[Sound Customization]', e); }
      return inner.apply(this, arguments);
    };
    Object.assign(wrapper, inner); // keeps other mods' markers so they don't keep re-wrapping
    bawk.play = wrapper;
    hooked.add(bawk);
    migrated.then(() => Object.keys(cfg.files).forEach(k => loadFile(k).catch(e => say(`${cfg.files[k]}: ${e.message}`))));
    dirty = true;
  }

  /* ---------- Interface ---------- */
  let cell, list, status, search, picker, pickKey, preview;
  let soundCount = -1;

  function el(tag, props = {}, ...kids) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  }
  // The game's own button classes, so corners, bevels and hover effects match the current theme.
  const look = color => `ss_button btn_${color} bevel_${color} btn_sm`;
  const button = (text, onclick, extra = {}) =>
    el('button', Object.assign({ type: 'button', className: look('blue'), textContent: text, onclick }, extra));
  function say(text) { if (status) status.textContent = text; else console.warn('[Sound Customization]', text); }

  // Turns internal names such as "ui_playconfirm" into "Play confirm".
  const PHRASES = { onchange: 'option change', toggletab: 'tab switch', popupopen: 'popup open',
    popupclose: 'popup close', playconfirm: 'play confirm', btn: 'button', sfx: '', ui: '', ico: '',
    purchase: 'purchase', notif: 'notification', msg: 'message', err: 'error', inv: 'inventory' };
  function pretty(name) {
    const words = String(name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([a-zA-Z])(\d)/g, '$1 $2')
      .toLowerCase().split(/[\s_\-.]+/).map(w => (w in PHRASES ? PHRASES[w] : w)).filter(Boolean);
    const text = words.join(' ') || String(name);
    return text[0].toUpperCase() + text.slice(1);
  }
  // Icon-only buttons are labelled by an image file or icon class.
  function niceLabel(label) {
    let text = String(label);
    const icon = /\bfa-([a-z0-9-]+)\s*$/i.exec(text);
    if (icon) text = icon[1];
    text = text.replace(/\?.*$/, '').replace(/\.(png|webp|jpe?g|svg)$/i, '');
    if (text === text.toUpperCase()) text = text.toLowerCase();
    return pretty(text);
  }

  function setMode(key, mode) {
    if (mode === 'default' && key[0] === 's') delete cfg.modes[key];
    else if (mode === 'shared') delete cfg.modes[key];
    else cfg.modes[key] = mode;
    save(); dirty = true; render();
  }

  async function reset(key) {
    delete cfg.modes[key];
    delete cfg.files[key];
    buffers.delete(key);
    save(); dirty = true; render();
    try { await idb('readwrite', s => s.delete(key)); } catch (e) { say(e.message); }
  }

  function choose(key) { pickKey = key; picker.value = ''; picker.click(); }

  async function upload() {
    const file = picker.files[0], key = pickKey;
    if (!file) return;
    if (!B) return say('The game audio is not ready yet. Try again in a moment.');
    if (file.size > MAX_BYTES) return say('That file is over 5 MB. Choose a shorter clip.');
    try {
      const data = await file.arrayBuffer();
      const decoded = await B.audioCtx.decodeAudioData(data.slice(0));
      await idb('readwrite', s => s.put({ name: file.name, data }, key));
      buffers.set(key, decoded);
      cfg.files[key] = file.name;
      say('Saved ' + file.name);
      setMode(key, 'custom');
    } catch (e) {
      say(`Could not use ${file.name}. Try an MP3, WAV or OGG file. ${e.message || ''}`);
    }
  }

  function play(key, name, custom) {
    if (!B) return;
    B.audioCtx.resume().catch(() => {});
    try { if (preview) preview.stop(); } catch {}
    if (custom && !buffers.has(key)) return say('That file is still loading or missing.');
    preview = custom ? source(buffers.get(key)) : original(name);
  }

  // Plays what you would hear right now for this row, following mute all and "Same as sound".
  let playing = [];
  function playCurrent(key, info) {
    if (!B) return say('The game audio is not ready yet. Try again in a moment.');
    B.audioCtx.resume().catch(() => {});
    [preview, ...playing].forEach(src => { try { if (src) src.stop(); } catch {} });
    playing = [];
    if (cfg.muteAll) return say('Mute all is on, so nothing plays.');
    const own = key[0] === 'b' ? cfg.modes[key] : null;
    const heard = new Set();
    for (const name of own ? [info.name] : info.names || [info.name]) {
      const used = own ? key : 's:' + name;
      const mode = cfg.modes[used];
      if (mode === 'muted') continue;
      if (mode === 'custom' && buffers.has(used)) playing.push(source(buffers.get(used)));
      else playing.push(original(name));
      heard.add(name);
    }
    say(heard.size ? '' : 'This one is muted, so nothing plays.');
  }

  function row(key, info) {
    const isButton = key[0] === 'b';
    const title = isButton ? `${niceLabel(info.label).replace(/ button$/i, '')} button` : pretty(info.name);
    const mode = cfg.modes[key] || (isButton ? 'shared' : 'default');
    const options = isButton
      ? [['shared', 'Same as sound'], ['original', 'Default'], ['muted', 'Muted'], ['custom', 'Custom']]
      : [['default', 'Default'], ['muted', 'Muted'], ['custom', 'Custom']];
    const select = el('select', { className: 'ss_select', title: 'Mode for ' + title });
    options.forEach(([value, text]) => select.add(new Option(text, value)));
    select.value = mode;
    select.onchange = () => {
      if (select.value === 'custom' && !cfg.files[key]) { select.value = mode; choose(key); }
      else setMode(key, select.value);
    };
    const file = cfg.files[key];
    const controls = el('div', { className: 'ssc-controls' },
      button('\u25B6 Play', () => playCurrent(key, info), { className: look('green'), title: 'Hear the current setting' }), select,
      button(file ? 'Replace' : 'Upload', () => choose(key)));
    if (file) controls.append(button('Preview', () => play(key, info.name, true)));
    controls.append(
      button('Original', () => play(key, info.name, false)),
      button('Reset', () => reset(key), { className: look('yolk'), title: 'Remove the custom file and restore the default' }));
    const name = el('div', { className: 'ssc-name', title: 'Game name: ' + info.name }, el('b', { textContent: title }));
    const detail = [isButton ? 'Plays ' + (info.names || [info.name]).map(pretty).join(', ') : '', file || ''].filter(Boolean).join(', ');
    if (detail) name.append(el('small', { textContent: detail }));
    return el('div', { className: 'ssc-row' }, name, controls);
  }

  function render() {
    if (!cell || !cell.isConnected) return;
    const names = Object.keys((B && B.sounds) || {});
    if (!dirty && names.length === soundCount) return;
    dirty = false;
    soundCount = names.length;

    const entries = new Map();
    names.filter(n => UI_NAME.test(n) && !GAMEPLAY.test(n)).forEach(n => entries.set('s:' + n, { name: n }));
    Object.entries(cfg.seen).forEach(([k, v]) => entries.set(k, v));

    const query = search.value.trim().toLowerCase();
    const groups = [
      ['Buttons you have clicked', k => k[0] === 'b'],
      ['Shared UI sounds', (k, v) => k[0] === 's' && UI_NAME.test(v.name)],
      ['Unidentified UI sounds', (k, v) => k[0] === 's' && !UI_NAME.test(v.name)],
    ];
    const top = list.scrollTop;
    list.replaceChildren();
    for (const [heading, match] of groups) {
      const found = [...entries].filter(([k, v]) => match(k, v) &&
        `${v.label ? niceLabel(v.label) : ''} ${v.name} ${pretty(v.name)}`.toLowerCase().includes(query))
        .sort(([, a], [, b]) => niceLabel(a.label || a.name).localeCompare(niceLabel(b.label || b.name)));
      if (!found.length) continue;
      list.append(el('h4', { textContent: `${heading} (${found.length})` }),
        ...found.map(([k, v]) => row(k, v)));
    }
    if (!list.children.length) {
      list.append(el('p', { textContent: query ? 'No sounds match that search.' : 'No UI sounds yet. Click around the menus to find them.' }));
    }
    list.scrollTop = top;
  }

  // Layout only. Looks come from the game's classes and applyTheme().
  const CSS = `
#${CELL}{position:fixed;z-index:2147483647;top:50%;left:50%;transform:translate(-50%,-50%) scale(var(--ssc-scale,1));width:860px;height:480px;display:flex;flex-direction:column;box-sizing:border-box;padding:10px 12px;background-color:var(--ssc-bg,#0b4f6c);background-image:var(--ssc-bg-image,none);color:var(--ssc-fg,#fff);border:var(--ssc-border,var(--ss-common-border-width,3px) solid #fff);border-radius:var(--ssc-radius,var(--ss-space-sm,.6em));box-shadow:var(--ssc-shadow,0 8px 40px rgba(0,0,0,.6));font-family:var(--ssc-font,Nunito,system-ui,sans-serif);font-size:14px;line-height:1.25;text-align:left}
#${CELL}[hidden]{display:none}
#${CELL} h3,#${CELL} h4{margin:4px 0 2px;color:var(--ssc-title,inherit);font-family:var(--ssc-title-font,inherit);font-weight:var(--ssc-title-weight,700);text-transform:var(--ssc-title-case,none);text-shadow:var(--ssc-title-shadow,none)}
#${CELL} h3{font-size:18px}
#${CELL} h4{font-size:14px}
#${CELL} p,#${CELL} b,#${CELL} small{margin:2px 0;color:inherit}
#${CELL} .ssc-head,#${CELL} .ssc-bar,#${CELL} .ssc-controls{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
#${CELL} .ssc-head{justify-content:space-between}
#${CELL} .ss_button,#${CELL} select,#${CELL} input[type=search],#${CELL} input[type=number]{flex:none;width:auto;min-width:0;margin:0;font-size:12px}
#${CELL} .ss_button{padding-inline:8px}
#${CELL} label{display:inline-flex;align-items:center;gap:4px;margin:0;color:inherit;font-size:12px}
#${CELL} label.ss_checkbox{display:inline-block}
#${CELL} input[type=search],#${CELL} input[type=number]{box-sizing:border-box;padding:3px 8px;font-family:inherit;font-weight:700;background-color:var(--ssc-field-bg,#fff);color:var(--ssc-field-fg,#083347);border:var(--ssc-field-border,2px solid #fff);border-radius:var(--ssc-field-radius,.4em)}
#${CELL} input[type=search]{flex:1 1 9em}
#${CELL} input[type=number]{width:5em}
#${CELL} .ssc-list{flex:1 1 0;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-right:4px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-auto-rows:max-content;align-content:start;column-gap:14px}
#${CELL} .ssc-list>h4,#${CELL} .ssc-list>p{grid-column:1/-1}
#${CELL} .ssc-row{display:flex;flex-direction:column;gap:3px;padding:5px 0;min-width:0;border-bottom:1px solid rgba(128,128,128,.35)}
#${CELL} .ssc-name{display:flex;flex-direction:column;min-width:0;overflow-wrap:anywhere}
#${CELL} .ssc-name small{opacity:.75;font-size:11px}
#ssc-open{display:block;margin:8px auto}
#ssc-probe{position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none}`;

  /* ---------- Match the current theme ---------- */
  const rgb = c => {
    const m = /^rgba?\(([^)]+)\)/.exec(c || '');
    return m ? m[1].split(/[\s,\/]+/).filter(Boolean).map(Number) : null;
  };
  const solid = c => { const v = rgb(c); return !!v && (v.length < 4 || v[3] >= .85); };
  const lum = c => rgb(c).slice(0, 3)
    .map(x => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
    .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
  const readable = (fg, bg) => rgb(fg) && contrast(fg, bg) >= 3 ? fg
    : contrast('rgb(255,255,255)', bg) > contrast('rgb(8,34,47)', bg) ? 'rgb(255,255,255)' : 'rgb(8,34,47)';
  const border = c => c && parseFloat(c.borderTopWidth) && c.borderTopStyle !== 'none'
    ? `${c.borderTopWidth} ${c.borderTopStyle} ${c.borderTopColor}` : '';

  let probe;
  function applyTheme() {
    if (!cell) return;
    if (!probe || !probe.isConnected) {
      probe = el('div', { id: 'ssc-probe' },
        el('select', { className: 'ss_select' }),
        el('h3', { className: 'text_blue4', textContent: 'x' }));
      probe.setAttribute('aria-hidden', 'true');
      document.body.append(probe);
    }
    const [field, heading] = probe.children;
    const set = (name, value) => value ? cell.style.setProperty(name, value) : cell.style.removeProperty(name);

    // The settings popup's own frame: background, border, corners and shadow.
    const frames = [...document.querySelectorAll('#settingsPopup, #settingsPopup > *, #settingsPopup > * > *, #settings, .popup_window')]
      .map(n => getComputedStyle(n));
    const surface = frames.find(c => solid(c.backgroundColor) || c.backgroundImage.includes('gradient'));
    const rounded = frames.find(c => parseFloat(c.borderTopLeftRadius));
    const bg = surface && solid(surface.backgroundColor) ? surface.backgroundColor : 'rgb(11,79,108)';
    set('--ssc-bg', bg);
    set('--ssc-bg-image', surface && surface.backgroundImage);
    set('--ssc-radius', rounded && rounded.borderTopLeftRadius);
    set('--ssc-border', frames.map(border).find(Boolean));
    set('--ssc-shadow', (frames.find(c => c.boxShadow && c.boxShadow !== 'none') || {}).boxShadow);

    const h = getComputedStyle(document.querySelector('#settingsPopup h3') || heading);
    const body = getComputedStyle(document.querySelector('#settings label') || document.body);
    set('--ssc-fg', readable(body.color, bg));
    set('--ssc-font', body.fontFamily);
    set('--ssc-title', readable(h.color, bg));
    set('--ssc-title-font', h.fontFamily);
    set('--ssc-title-weight', h.fontWeight);
    set('--ssc-title-case', h.textTransform);
    set('--ssc-title-shadow', h.textShadow);

    const f = getComputedStyle(field);
    const fieldBg = solid(f.backgroundColor) ? f.backgroundColor : 'rgb(255,255,255)';
    set('--ssc-field-bg', fieldBg);
    set('--ssc-field-fg', readable(f.color, fieldBg));
    set('--ssc-field-border', border(f));
    set('--ssc-field-radius', f.borderTopLeftRadius);
  }

  /* ---------- Size (20 to 200, 100 is normal) ---------- */
  let sizeBox;
  function setScale(value) {
    const n = Math.round(Number(value));
    cfg.scale = n ? Math.min(200, Math.max(20, n)) : 100;
    save();
    if (sizeBox) sizeBox.value = cfg.scale;
    fit();
  }
  function fit() {
    if (!cell) return;
    cell.style.setProperty('--ssc-scale', Math.min((cfg.scale || 100) / 100,
      (window.innerWidth || 1920) * .96 / 860, (window.innerHeight || 1080) * .94 / 480));
  }
  window.addEventListener('resize', fit);

  function build() {
    if (!document.getElementById('ssc-style')) document.head.append(el('style', { id: 'ssc-style', textContent: CSS }));
    search = el('input', { type: 'search', placeholder: 'Search sounds', oninput: () => { dirty = true; render(); } });
    const mute = el('input', { type: 'checkbox', checked: cfg.muteAll,
      onchange: () => { cfg.muteAll = mute.checked; save(); } });
    let armed = 0;
    const restore = button('Set all to default', () => {
      if (Date.now() - armed > 4000) { armed = Date.now(); restore.textContent = 'Click again to confirm'; return; }
      armed = 0;
      restore.textContent = 'Set all to default';
      cfg.modes = {}; cfg.muteAll = false; mute.checked = false;
      save(); dirty = true; render();
      say('Everything is on default. Your uploaded files are kept.');
    }, { className: look('yolk') });
    sizeBox = el('input', { type: 'number', min: 20, max: 200, step: 5, onchange: () => setScale(sizeBox.value) });
    picker = el('input', { type: 'file', accept: 'audio/*,.mp3,.wav,.ogg', hidden: true, onchange: upload });
    status = el('p');
    status.setAttribute('role', 'status');
    list = el('div', { className: 'ssc-list' });
    cell = el('div', { id: CELL, hidden: true },
      el('div', { className: 'ssc-head' }, el('h3', { textContent: 'Sound Customization' }),
        button('Close', () => toggle(false), { className: look('red') })),
      el('div', { className: 'ssc-bar' }, search, el('label', {}, 'Size', sizeBox),
        el('label', { className: 'ss_checkbox label' }, 'Mute all', mute, el('span', { className: 'checkmark' })), restore),
      el('p', { id: 'ssc-last', textContent: lastHeard ? 'Last UI sound heard: ' + lastHeard : 'Close this, click around the menus, then open it again.' }),
      status, list, picker);
    ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'mouseup', 'click', 'wheel']
      .forEach(t => cell.addEventListener(t, e => e.stopPropagation()));
    document.body.append(cell);
    setScale(cfg.scale || 100);
  }

  function toggle(open = !cell || cell.hidden) {
    if (!cell || !cell.isConnected) build();
    cell.hidden = !open;
    if (open) { hook(); applyTheme(); dirty = true; render(); if (!B) say('Waiting for the game audio to load.'); }
  }

  const typing = t => t instanceof Element && (t.isContentEditable ||
    t.matches('textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=range])'));

  window.addEventListener('keydown', e => {
    const open = cell && !cell.hidden;
    if (e.key === 'Escape' && open) return toggle(false);
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
    if (String(e.key).toLowerCase() !== MENU_KEY.toLowerCase()) return;
    // Releasing the mouse during a match would pull you out of it, so the key only works in menus.
    if (document.pointerLockElement) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.shiftKey) { toggle(true); setScale(100); }
    else toggle();
  }, true);

  // A second way in: a button inside the game's Settings popup.
  function injectButton() {
    if (document.getElementById('ssc-open')) return;
    const host = document.querySelector('#settings') || document.querySelector('#settingsPopup');
    if (!host) return;
    if (!document.getElementById('ssc-style')) document.head.append(el('style', { id: 'ssc-style', textContent: CSS }));
    host.append(el('button', { id: 'ssc-open', type: 'button', className: look('blue'),
      textContent: `Sound Customization (${MENU_KEY})`, onclick: () => toggle(true) }));
  }

  function tick() {
    try {
      hook();
      injectButton();
      if (cell && !cell.hidden) { applyTheme(); render(); }
    } catch (e) { console.warn('[Sound Customization]', e); }
  }
  tick();
  setInterval(tick, 500);
  console.log(`[Sound Customization] 1.5.0 running. Press ${MENU_KEY} in the menu to open it.`);
})();

/* Clefwork — the Google Drive connection.
   Clefwork has no server. A teacher who wants their quizzes (and later results, classes and
   corrections) kept in Google Drive makes a Google Sheet, pastes Clefwork's script into it
   (src/drive.gs, Extensions → Apps Script) and deploys it as a web app that runs as them. This file
   talks to that web app: the teacher's computer holds its address and a teacher key
   (localStorage 'clefwork.drive'); nothing goes anywhere else.
   Loaded by every Clefwork page and by the landing page, so it uses no other part of the app. */
(function (root) {
  'use strict';
  const MQ = (root.MQ = root.MQ || {});
  const KEY = 'clefwork.drive', QUEUE = 'clefwork.drive-queue';
  // The script version this Clefwork expects; an older script still works for what it can do.
  const WANT_VERSION = 1;
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };
  const del = (k) => { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } };

  // A web app address: https://script.google.com/macros/s/ID/exec, or /a/macros/DOMAIN/s/ID/exec
  // for a Google Workspace account.
  const WEB_APP = /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/\s#?]+|macros)\/s\/[A-Za-z0-9_-]{20,}\/exec$/;
  // What the teacher pastes: the web app address, or a connection code (the address + #key=…).
  function parseConnect(text) {
    const s = String(text || '').trim().replace(/\s+/g, '');
    const m = s.match(/^(https:\/\/script\.google\.com\/[^#?\s]*?\/exec)(?:\?[^#]*)?(?:#key=([A-Za-z0-9_-]{20,64}))?$/);
    if (!m) {
      if (/script\.google\.com\/.*\/(dev|edit)\b/.test(s)) return { error: 'dev' };
      if (/docs\.google\.com\/spreadsheets/.test(s)) return { error: 'sheet' };
      return { error: 'bad' };
    }
    if (!WEB_APP.test(m[1])) return { error: 'bad' };
    return { url: m[1], key: m[2] || '' };
  }
  function newKey() {
    const b = new Uint8Array(24);
    (root.crypto || {}).getRandomValues ? root.crypto.getRandomValues(b) : b.forEach((_, i) => { b[i] = Math.floor(Math.random() * 256); });
    return Array.from(b, (x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[x & 63]).join('');
  }
  const config = () => { const c = get(KEY, null); return c && c.url && c.key ? c : null; };
  const connectionCode = (c) => (c ? c.url + '#key=' + c.key : '');

  // One request to the web app. JSON goes as text/plain so the browser sends it straight away
  // (no permission check first, which Apps Script can't answer); Google redirects to the reply.
  async function post(url, body, ms) {
    if (typeof fetch !== 'function') throw new Error('offline');
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), ms || 30000) : 0;
    let res;
    try {
      res = await fetch(url, { method: 'POST', body: JSON.stringify(body), redirect: 'follow', signal: ctl ? ctl.signal : undefined });
    } catch (e) {
      throw Object.assign(new Error('unreachable'), { code: 'unreachable' });
    } finally { clearTimeout(timer); }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!data) throw Object.assign(new Error('not-clefwork'), { code: 'not-clefwork' });
    return data;
  }
  async function call(action, body) {
    const c = config();
    if (!c) throw Object.assign(new Error('not-connected'), { code: 'not-connected' });
    const data = await post(c.url, Object.assign({ action, key: c.key }, body || {}));
    if (!data.ok) throw Object.assign(new Error(data.error || 'failed'), { code: data.error || 'failed', data });
    if (data.version && data.version !== c.version) set(KEY, Object.assign({}, c, { version: data.version }));
    return data;
  }
  // Connect this computer: a bare address gives a brand-new script its key; a connection code
  // joins a Sheet another computer connected.
  async function connect(text) {
    const p = parseConnect(text);
    if (p.error) throw Object.assign(new Error(p.error), { code: p.error });
    const key = p.key || newKey();
    const data = await post(p.url, { action: 'connect', key, url: p.url });
    if (!data.ok) throw Object.assign(new Error(data.error || 'failed'), { code: data.error || 'failed', data });
    const c = { url: p.url, key, sheetName: data.sheetName || 'Clefwork Sheet', sheetUrl: data.sheetUrl || '', version: data.version || 0, at: Date.now() };
    set(KEY, c);
    flush();
    return c;
  }
  function disconnect() { del(KEY); del(QUEUE); }

  // ---------- quizzes ----------
  // Where links point: the hosted site, or the folder this page is in.
  const base = () => (root.CLEFWORK_BASE || '').replace(/[^/]*$/, '') || (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) ? location.href.split('#')[0].split('?')[0].replace(/[^/]*$/, '') : '');
  // A row for the Quizzes tab, from an entry in Your quizzes ({qid, title, tool, page, count, created,
  // shared, code}). `extra` is what a link needs after the code (an Analysis quiz's pictures).
  function quizRow(q, extra) {
    const b = base();
    const code = String(q.code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    let pics = String(extra || '');
    let pictures = '';
    if (q.mode === 'analysis') {
      if (pics.length > 40000) { pics = ''; pictures = 'Too large for a link: open it on the computer it was made on, or upload the score again'; }
      else if (!pics) pictures = 'Not in the link: open it on the computer it was made on, or upload the score again';
      else pictures = 'In the links';
    }
    return {
      qid: q.qid, title: q.title || '', tool: q.tool || 'Clefwork', count: q.count == null ? null : q.count,
      created: q.created || 0, shared: q.shared || Date.now(), code: q.code, pictures,
      edit: b ? b + (q.page || 'clefwork.html') + '#edit=' + code + pics : '',
      take: b ? b + 'take.html#take=' + code + pics : '',
    };
  }
  // Rows waiting to go up (the computer was offline, or Google didn't answer), by quiz id.
  function queue(rows) {
    const q = get(QUEUE, {}) || {};
    rows.forEach((r) => { if (r && r.qid) q[r.qid] = r; });
    set(QUEUE, q);
  }
  let flushing = null;
  function flush() {
    if (flushing || !config()) return flushing;
    const waiting = Object.values(get(QUEUE, {}) || {});
    if (!waiting.length) return null;
    flushing = call('saveQuizzes', { quizzes: waiting })
      .then(() => {
        const now = get(QUEUE, {}) || {};
        waiting.forEach((r) => { if (now[r.qid] === undefined || JSON.stringify(now[r.qid]) === JSON.stringify(r)) delete now[r.qid]; });
        Object.keys(now).length ? set(QUEUE, now) : del(QUEUE);
        const c = config();
        if (c) set(KEY, Object.assign({}, c, { lastSaved: Date.now(), lastError: '' }));
        return waiting.length;
      })
      .catch((e) => { const c = config(); if (c) set(KEY, Object.assign({}, c, { lastError: e.code || 'failed' })); throw e; })
      .finally(() => { flushing = null; });
    return flushing;
  }
  // Save quizzes to the Sheet. They wait in a queue first, so one that can't go now goes next time.
  function saveQuizzes(rows) {
    if (!config()) return Promise.resolve(0);
    queue(rows);
    const run = flushing ? flushing.catch(() => {}).then(flush) : flush();
    return Promise.resolve(run);
  }
  const listQuizzes = () => call('listQuizzes').then((d) => d.quizzes || []);
  // Quizzes from the Sheet, added to Your quizzes on this computer. A quiz already in the list is
  // left as it is. Returns how many were added.
  function importQuizzes(rows) {
    const list = get('clefwork.quizzes', []) || [];
    const have = new Set(list.map((q) => q.qid));
    const codes = new Set(list.map((q) => String(q.code || '').toUpperCase()));
    let added = 0;
    rows.forEach((r) => {
      if (!r.code || (r.qid && have.has(r.qid)) || codes.has(String(r.code).toUpperCase())) return;
      const page = (String(r.edit || '').match(/\/([a-z]+\.html)#edit=/) || [])[1] || 'clefwork.html';
      const mode = page === 'clefwork.html' ? '' : page.replace(/\.html$/, '');
      list.push({ qid: r.qid || ('d' + Date.now().toString(36) + added), mode, page, tool: r.tool || 'Clefwork', title: r.title || '',
        count: r.count, created: r.created || 0, updated: r.shared || r.created || 0, shared: r.shared || 0, code: r.code,
        edit: r.edit || '', fromDrive: true });
      added++;
    });
    if (added) {
      list.sort((a, b) => (b.updated || 0) - (a.updated || 0));
      set('clefwork.quizzes', list);
    }
    return added;
  }

  // ---------- the dialog ----------
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach((k) => { if (k != null && k !== false) e.append(k.nodeType ? k : String(k)); });
    return e;
  };
  const SCRIPT_URL = 'https://raw.githubusercontent.com/larsenjazz-ctrl/clefwork/main/src/drive.gs';
  const scriptText = () => { const s = document.getElementById('clefwork-gs'); return s ? s.textContent.replace(/^\n/, '') : ''; };
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = el('textarea', { style: 'position:fixed;top:0;left:0;opacity:0' });
      ta.value = text; document.body.append(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove(); return ok;
    }
  }
  const WHY = {
    dev: 'That is the script’s test address (it ends in /dev). In Apps Script choose Deploy → Manage deployments and copy the Web app URL, which ends in /exec.',
    sheet: 'That is the Sheet’s own address. Clefwork needs the script’s web app address: in Apps Script, Deploy → Manage deployments → Web app URL (it starts https://script.google.com/ and ends in /exec).',
    bad: 'That isn’t a web app address. It starts https://script.google.com/ and ends in /exec.',
    'bad-key': 'That connection code is damaged. Copy it again.',
    taken: 'This Sheet is already connected to another computer. Paste its connection code instead: on that computer it is in this dialog, or in the Sheet choose Clefwork → Show connection code.',
    unreachable: 'Google didn’t answer. Check the address, and that the deployment’s “Who has access” is Anyone. If you just deployed, wait a minute and try again.',
    'not-clefwork': 'Something answered, but not the Clefwork script. Check that you pasted the whole script and deployed it as a Web app with “Who has access: Anyone”.',
    'not-allowed': 'The Sheet no longer accepts this computer’s key (someone chose Forget the teacher key). Connect again with the connection code.',
    busy: 'The Sheet is busy. Try again in a moment.',
  };
  const why = (e) => WHY[e && e.code] || ('Something went wrong' + (e && e.data && e.data.message ? ': ' + e.data.message : '.'));

  // opts: { saveAll(): rows to save now, onImport(n), toast(msg, tone) }
  function openDialog(opts) {
    opts = opts || {};
    const dlg = el('dialog', { class: 'ex-dialog drive-dialog', 'aria-labelledby': 'dv-title' });
    const close = () => { dlg.close(); };
    const status = el('div', { class: 'ex-status', role: 'status' });
    const say = (tone, ...kids) => { status.className = 'ex-status' + (tone ? ' is-' + tone : ''); status.replaceChildren(...kids.map((k) => (k.nodeType ? k : document.createTextNode(String(k))))); };
    const body = el('div', { class: 'drive-body' });
    const copySay = async (text, msg) => { const ok = await copy(text); say(ok ? 'good' : 'bad', ok ? msg : 'This browser wouldn’t copy. Select the text and copy it yourself.'); };
    const draw = () => {
      const c = config();
      say('');
      body.replaceChildren(...(c ? connectedView(c) : setupView()));
    };
    // If the copy button can't reach the clipboard (some embedded browsers), the script can be
    // selected here, or opened on GitHub in another browser.
    function scriptBox() {
      const ta = el('textarea', { class: 'code drive-script', rows: 6, readonly: true, spellcheck: 'false', 'aria-label': 'The Clefwork script' });
      ta.value = scriptText();
      ta.addEventListener('focus', () => ta.select());
      return el('details', { class: 'fine-details' }, el('summary', null, 'Copy didn’t work?'),
        el('p', { class: 'help' }, 'Click in the box, press ', el('b', null, 'Ctrl+A'), ' (', el('b', null, '⌘A'), ' on a Mac) and copy. Or open ', el('a', { href: SCRIPT_URL, target: '_blank', rel: 'noopener' }, 'the script on GitHub ↗'), ' in your usual browser and copy it from there.'),
        ta);
    }
    function setupView() {
      const input = el('input', { type: 'text', inputmode: 'url', id: 'dv-url', class: 'drive-url', spellcheck: 'false', autocomplete: 'off', placeholder: 'https://script.google.com/macros/s/…/exec' });
      const go = el('button', { type: 'button', class: 'btn btn-primary' }, 'Connect');
      const run = async () => {
        if (!input.value.trim()) { say('bad', 'Paste the web app address first.'); input.focus(); return; }
        go.disabled = true; say('', 'Connecting…');
        try { await connect(input.value); draw(); if (opts.toast) opts.toast('Connected to Google Drive', 'good'); }
        catch (e) { say('bad', why(e)); } finally { go.disabled = false; }
      };
      go.addEventListener('click', run);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
      const copyBtn = el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(scriptText(), 'The Clefwork script is copied. Paste it into Apps Script.') }, 'Copy the Clefwork script');
      return [
        el('p', { class: 'help' }, 'Keep your quizzes in a Google Sheet in a Drive folder you choose, so you can find them next year and open them on any computer. It takes about five minutes, once. Clefwork talks only to your own Sheet; nothing is stored anywhere else.'),
        el('ol', { class: 'drive-steps' },
          el('li', null, 'In Google Drive, open the folder you want and make a new Google Sheet. Call it ', el('b', null, 'Clefwork'), '.'),
          el('li', null, 'In the Sheet choose ', el('b', null, 'Extensions → Apps Script'), '. Delete what is there, paste the Clefwork script, and press Save.', el('div', { class: 'btn-row' }, copyBtn), scriptBox()),
          el('li', null, 'Choose ', el('b', null, 'Deploy → New deployment'), ', click the gear and pick ', el('b', null, 'Web app'), '. Set ', el('b', null, 'Execute as: Me'), ' and ', el('b', null, 'Who has access: Anyone'), ', then ', el('b', null, 'Deploy'), '.'),
          el('li', null, 'Google asks you to allow access. Because the script is yours and not published, it says “Google hasn’t verified this app”: choose ', el('b', null, 'Advanced → Go to Clefwork'), ' and ', el('b', null, 'Allow'), '. The script can open only this one Sheet.'),
          el('li', null, 'Copy the ', el('b', null, 'Web app URL'), ' and paste it here.')),
        el('label', { class: 'fld', for: 'dv-url' }, el('span', { class: 'mini-label' }, 'Web app address, or a connection code from your other computer'), input),
        el('div', { class: 'btn-row' }, go),
      ];
    }
    function connectedView(c) {
      const waiting = Object.keys(get(QUEUE, {}) || {}).length;
      const sheet = c.sheetUrl ? el('a', { href: c.sheetUrl, target: '_blank', rel: 'noopener' }, (c.sheetName || 'your Sheet') + ' ↗') : el('b', null, c.sheetName || 'your Sheet');
      const busy = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };
      const saveBtn = el('button', { type: 'button', class: 'btn' }, 'Save Your quizzes to Drive now');
      saveBtn.addEventListener('click', busy(saveBtn, async () => {
        const rows = opts.saveAll ? opts.saveAll() : [];
        if (!rows.length) { say('warn', 'There are no shared quizzes on this computer to save yet. A quiz is saved when you copy its code or link.'); return; }
        say('', 'Saving…');
        try { await saveQuizzes(rows); say('good', `Saved ${rows.length} quiz${rows.length === 1 ? '' : 'zes'} to the Quizzes tab.`); }
        catch (e) { say('bad', why(e), ' They will be saved next time Clefwork reaches your Sheet.'); }
      }));
      const importBtn = el('button', { type: 'button', class: 'btn' }, 'Bring quizzes from Drive into Your quizzes');
      importBtn.addEventListener('click', busy(importBtn, async () => {
        say('', 'Reading the Quizzes tab…');
        try {
          const rows = await listQuizzes();
          const n = importQuizzes(rows);
          say('good', n ? `Added ${n} quiz${n === 1 ? '' : 'zes'} from Drive to Your quizzes.` : `All ${rows.length} quiz${rows.length === 1 ? ' is' : 'zes are'} already in Your quizzes.`);
          if (opts.onImport) opts.onImport(n);
        } catch (e) { say('bad', why(e)); }
      }));
      const codeBox = el('textarea', { class: 'code', rows: 3, readonly: true, spellcheck: 'false', 'aria-label': 'Connection code' });
      codeBox.value = connectionCode(c);
      const old = c.version && c.version < WANT_VERSION;
      return [
        el('p', null, 'Connected to ', sheet, '.'),
        el('p', { class: 'help' }, 'Every quiz you share (by copying its code or link, or setting it up in Canvas) is added to the ', el('b', null, 'Quizzes'), ' tab, with an ', el('b', null, 'Open in editor'), ' link that brings it back into its builder and a link for students.'),
        old ? el('p', { class: 'ex-status is-warn' }, 'Your Sheet has an older Clefwork script. Copy the script again, paste it over the old one in Apps Script, then Deploy → Manage deployments → edit (pencil) → Version: New version → Deploy.') : null,
        waiting ? el('p', { class: 'ex-status is-warn' }, `${waiting} quiz${waiting === 1 ? ' is' : 'zes are'} waiting to be saved: Google didn’t answer last time.`) : null,
        el('div', { class: 'btn-row' }, saveBtn, importBtn),
        el('details', { class: 'fine-details' }, el('summary', null, 'Connect another computer'),
          el('p', { class: 'help' }, 'Paste this connection code into this dialog on the other computer. Anyone with it can read and change your Clefwork Sheet, so keep it to yourself.'),
          codeBox,
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(codeBox.value, 'Connection code copied.') }, 'Copy connection code'))),
        el('details', { class: 'fine-details' }, el('summary', null, 'The Clefwork script'),
          el('p', { class: 'help' }, 'To update the script, copy it, paste it over the old one in Apps Script, then Deploy → Manage deployments → edit → Version: New version → Deploy. The address stays the same.'),
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(scriptText(), 'The Clefwork script is copied.') }, 'Copy the Clefwork script')), scriptBox()),
        el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn btn-quiet sm', onclick: () => {
          if (!confirm('Disconnect this computer from Google Drive? Your Sheet and everything in it stay in Drive; connect again with the connection code.')) return;
          disconnect(); draw();
        } }, 'Disconnect this computer')),
      ].filter(Boolean);
    }
    dlg.append(
      el('div', { class: 'ex-head' }, el('h2', { id: 'dv-title' }, 'Google Drive'), el('button', { type: 'button', class: 'btn btn-quiet sm', 'aria-label': 'Close', onclick: close }, '✕')),
      body, status);
    dlg.addEventListener('close', () => { dlg.remove(); if (opts.onClose) opts.onClose(); });
    draw();
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  MQ.drive = { WANT_VERSION, parseConnect, newKey, config, connectionCode, connect, disconnect, call, quizRow, saveQuizzes, flush, listQuizzes, importQuizzes, openDialog, connected: () => !!config() };
  // A quiz that couldn't be saved last time goes up when a page opens.
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') setTimeout(() => { const p = flush(); if (p) p.catch(() => {}); }, 1500);
})(typeof window !== 'undefined' ? window : globalThis);

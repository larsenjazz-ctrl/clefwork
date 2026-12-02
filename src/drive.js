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
  const WANT_VERSION = 4;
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
  function disconnect() { del(KEY); del(QUEUE); del(CLASSES); }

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
    const cls = q.cls || '';
    return {
      qid: q.qid, title: q.title || '', tool: q.tool || 'Clefwork', count: q.count == null ? null : q.count,
      created: q.created || 0, shared: q.shared || Date.now(), code: q.code, pictures, cls, moveFrom: q.moveFrom || '',
      edit: b ? b + (q.page || 'clefwork.html') + '#edit=' + code + pics + (cls ? '&cls=' + cls : '') : '',
      take: b ? b + 'take.html#take=' + code + pics + sendTail(cls) : '',
    };
  }

  // ---------- where students' results go ----------
  // A quiz link shared while connected carries the web app's id (&to=) and the class (&cls=), so the
  // student's page can send their result to the teacher's Sheet when they finish.
  function sendTail(cls) {
    const c = config();
    const m = c && c.url.match(/\/(?:a\/macros\/([^/]+)|macros)\/s\/([A-Za-z0-9_-]+)\/exec$/);
    if (!m) return '';
    return '&to=' + (m[1] ? m[1] + '~' : '') + m[2] + (cls ? '&cls=' + cls : '');
  }
  function destUrl(to) {
    const m = String(to || '').match(/^(?:([A-Za-z0-9.-]+)~)?([A-Za-z0-9_-]{20,})$/);
    if (!m) return '';
    return 'https://script.google.com/' + (m[1] ? 'a/macros/' + m[1] : 'macros') + '/s/' + m[2] + '/exec';
  }
  // Send one student's result. Each report goes once; one that can't go now waits on the student's
  // device and goes the next time a Clefwork page opens there. Resolves to {attempt} or throws.
  const OUTBOX = 'clefwork.drive-outbox', SENT = 'clefwork.drive-sent';
  async function sendResult(to, result) {
    const url = destUrl(to);
    if (!url || !result || !result.report) throw Object.assign(new Error('no-destination'), { code: 'no-destination' });
    const sent = get(SENT, {}) || {};
    if (sent[result.report]) return sent[result.report];
    const box = get(OUTBOX, {}) || {};
    box[result.report] = { to, result };
    set(OUTBOX, box);
    const data = await post(url, { action: 'addResult', result }, 30000);
    if (!data.ok) throw Object.assign(new Error(data.error || 'failed'), { code: data.error || 'failed' });
    const done = { attempt: data.attempt || 1, at: Date.now() };
    const now = get(SENT, {}) || {};
    now[result.report] = done;
    // Keep the last 200, so the list doesn't grow without end.
    const keys = Object.keys(now);
    if (keys.length > 200) keys.sort((a, b) => now[a].at - now[b].at).slice(0, keys.length - 200).forEach((k) => delete now[k]);
    set(SENT, now);
    const left = get(OUTBOX, {}) || {};
    delete left[result.report];
    Object.keys(left).length ? set(OUTBOX, left) : del(OUTBOX);
    return done;
  }
  const resultSent = (report) => (get(SENT, {}) || {})[report] || null;
  function flushOutbox() {
    const box = get(OUTBOX, {}) || {};
    Object.values(box).forEach((x) => { sendResult(x.to, x.result).catch(() => {}); });
  }

  // ---------- classes ----------
  // Terms: Winter is January to March, Spring April to June, Summer July and August, Fall September
  // to December.
  const TERMS = ['Winter', 'Spring', 'Summer', 'Fall'];
  function termOf(date) {
    const d = date ? new Date(date) : new Date();
    const m = d.getMonth();
    return { term: m <= 2 ? 'Winter' : m <= 5 ? 'Spring' : m <= 7 ? 'Summer' : 'Fall', year: d.getFullYear() };
  }
  // Later terms sort higher: Fall 2026 > Summer 2026 > Winter 2026 > Fall 2025.
  const termRank = (term, year) => (Number(year) || 0) * 4 + Math.max(0, TERMS.indexOf(term));
  const CLASSES = 'clefwork.drive-classes';
  const classes = () => { const c = get(CLASSES, null); return c && Array.isArray(c.list) ? c.list : []; };
  const classById = (id) => classes().find((c) => c.id === id) || null;
  const sortClasses = (list) => list.slice().sort((a, b) => termRank(b.term, b.year) - termRank(a.term, a.year) || String(a.name).localeCompare(String(b.name)));
  async function refreshClasses() {
    const d = await call('listClasses');
    set(CLASSES, { list: d.classes || [], sheetUrl: d.sheetUrl || '', at: Date.now() });
    return d.classes || [];
  }
  async function addClass(name, term, year) {
    const d = await call('addClass', { name, term, year });
    await refreshClasses().catch(() => {});
    return d.cls;
  }
  async function copyClass(id, term, year) {
    const d = await call('copyClass', { id, term, year });
    await refreshClasses().catch(() => {});
    return d.cls;
  }
  // A link straight to a tab of the Sheet.
  const tabLink = (gid) => { const c = get(CLASSES, null); const u = (c && c.sheetUrl) || (config() || {}).sheetUrl || ''; return u && gid != null ? u.replace(/#.*$/, '') + '#gid=' + gid : u; };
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
      const copyBtn = el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(scriptText(), `Clefwork script version ${WANT_VERSION} is copied. Paste it into Apps Script.`) }, `Copy the Clefwork script (version ${WANT_VERSION})`);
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
        try { await saveQuizzes(rows); say('good', `Saved ${rows.length} quiz${rows.length === 1 ? '' : 'zes'} to the All quizzes tab.`); }
        catch (e) { say('bad', why(e), ' They will be saved next time Clefwork reaches your Sheet.'); }
      }));
      const importBtn = el('button', { type: 'button', class: 'btn' }, 'Bring quizzes from Drive into Your quizzes');
      importBtn.addEventListener('click', busy(importBtn, async () => {
        say('', 'Reading the All quizzes tab…');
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
        el('p', { class: 'help' }, 'Every quiz you share (by copying its code or link, or setting it up in Canvas) is added to the ', el('b', null, 'All quizzes'), ' tab (and to its class’s tab, or One-time use), with an ', el('b', null, 'Open in editor'), ' link that brings it back into its builder and a link for students.'),
        old ? el('p', { class: 'ex-status is-warn' }, `Your Sheet has Clefwork script version ${c.version}; the latest is version ${WANT_VERSION}. Copy the script again, paste it over the old one in Apps Script, then Deploy → Manage deployments → edit (pencil) → Version: New version → Deploy.`) : null,
        waiting ? el('p', { class: 'ex-status is-warn' }, `${waiting} quiz${waiting === 1 ? ' is' : 'zes are'} waiting to be saved: Google didn’t answer last time.`) : null,
        el('div', { class: 'btn-row' }, saveBtn, importBtn),
        el('details', { class: 'fine-details' }, el('summary', null, 'Connect another computer'),
          el('p', { class: 'help' }, 'Paste this connection code into this dialog on the other computer. Anyone with it can read and change your Clefwork Sheet, so keep it to yourself.'),
          codeBox,
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(codeBox.value, 'Connection code copied.') }, 'Copy connection code'))),
        el('details', { class: 'fine-details' }, el('summary', null, `The Clefwork script (your Sheet: ${c.version ? 'version ' + c.version : 'version unknown'}; latest: version ${WANT_VERSION})`),
          el('p', { class: 'help' }, 'To update the script, copy it, paste it over the old one in Apps Script, then Deploy → Manage deployments → edit → Version: New version → Deploy. The address stays the same.'),
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn sm', onclick: () => copySay(scriptText(), `Clefwork script version ${WANT_VERSION} is copied.`) }, `Copy the Clefwork script (version ${WANT_VERSION})`)), scriptBox()),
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

  // ---------- the Classes dialog ----------
  // opts: { current: class id in use, onPick(id) to choose a class for the quiz in the builder, onChange(), toast(msg, tone) }
  function openClasses(opts) {
    opts = opts || {};
    const dlg = el('dialog', { class: 'ex-dialog drive-dialog classes-dialog', 'aria-labelledby': 'cl-title' });
    const status = el('div', { class: 'ex-status', role: 'status' });
    const say = (tone, ...kids) => { status.className = 'ex-status' + (tone ? ' is-' + tone : ''); status.replaceChildren(...kids.map((k) => (k.nodeType ? k : document.createTextNode(String(k))))); };
    const body = el('div', { class: 'drive-body' });
    const now = termOf();
    const termPick = (id, value) => { const sel = el('select', { id }); TERMS.slice().reverse().forEach((t) => { const o = el('option', null, t); o.value = t; sel.append(o); }); sel.value = value; return sel; };
    const yearIn = (id, value) => { const i = el('input', { type: 'number', id, min: 2000, max: 2200, step: 1, class: 'cl-year' }); i.value = value; return i; };
    const changed = () => { if (opts.onChange) opts.onChange(); };
    // The builder may ask first (move or copy a shared quiz); false means it was left as it was.
    async function pick(id, msg) {
      if (id === (opts.current || '')) return;
      const r = await opts.onPick(id);
      if (r === false) return;
      opts.current = r && r.current != null ? r.current : id;
      draw();
      say('good', (r && r.msg) || msg);
    }
    const errText = (e) => (e && e.code === 'exists' ? 'That class is already there.' : e && e.code === 'unknown-action' ? 'Your Sheet has an older Clefwork script. Update it from the Google Drive dialog (The Clefwork script), then try again.' : why(e));
    function draw() {
      if (!config()) {
        body.replaceChildren(
          el('p', { class: 'help' }, 'Classes live in your Google Sheet: each class gets a tab of its quizzes and a tab of its students’ results. Connect Google Drive first.'),
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn btn-primary', onclick: () => { dlg.close(); openDialog({ toast: opts.toast, onClose: () => openClasses(opts) }); } }, 'Connect Google Drive')));
        return;
      }
      const name = el('input', { type: 'text', id: 'cl-name', maxlength: 60, placeholder: 'e.g. MUS 121 Theory I', autocomplete: 'off' });
      const term = termPick('cl-term', now.term), year = yearIn('cl-year', now.year);
      const add = el('button', { type: 'button', class: 'btn btn-primary' }, 'Add class');
      add.addEventListener('click', async () => {
        if (!name.value.trim()) { say('bad', 'Type the class name first.'); name.focus(); return; }
        add.disabled = true; say('', 'Adding the class to your Sheet…');
        try {
          const c = await addClass(name.value.trim(), term.value, Number(year.value));
          say('good', `Added ${c.label}.`);
          if (opts.onPick && !opts.current && opts.autoPick) await pick(c.id, `Added ${c.label}, and this quiz is in it.`);
          changed(); draw();
        } catch (e) { say('bad', errText(e)); } finally { add.disabled = false; }
      });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add.click(); } });
      const list = el('div', { class: 'cl-list' });
      const all = sortClasses(classes());
      if (!all.length) list.append(el('p', { class: 'help' }, 'No classes yet. Add one above: its quizzes and its students’ results each get their own tab in your Sheet.'));
      let lastYear = null, lastTerm = null, group = null;
      all.forEach((c) => {
        if (c.year !== lastYear) { list.append(el('h3', { class: 'cl-year-h' }, String(c.year))); lastYear = c.year; lastTerm = null; }
        if (c.term !== lastTerm) {
          group = el('div', { class: 'cl-term' }, el('div', { class: 'mini-label' }, c.term + (c.term === now.term && c.year === now.year ? ' · now' : '')));
          list.append(group); lastTerm = c.term;
        }
        const n = (c.quizzes || []).length;
        const copyRow = el('div', { class: 'cl-copy', hidden: true });
        const t2 = termPick('cl-t-' + c.id, now.term === c.term && now.year === c.year ? TERMS[(TERMS.indexOf(c.term) + 1) % 4] : now.term);
        const y2 = yearIn('cl-y-' + c.id, now.term === c.term && now.year === c.year && c.term === 'Fall' ? c.year + 1 : now.year);
        const go = el('button', { type: 'button', class: 'btn sm btn-primary' }, 'Copy');
        go.addEventListener('click', async () => {
          go.disabled = true; say('', `Copying ${c.name} to ${t2.value} ${y2.value}…`);
          try {
            const made = await copyClass(c.id, t2.value, Number(y2.value));
            say('good', `Made ${made.label} with ${made.copied || 0} quiz${made.copied === 1 ? '' : 'zes'} from ${c.label}. Its student links send results to the new class.`);
            changed(); draw();
          } catch (e) { say('bad', errText(e)); } finally { go.disabled = false; }
        });
        copyRow.append(el('span', { class: 'help' }, 'Copy to'), t2, y2, go);
        const row = el('div', { class: 'cl-row' + (opts.current === c.id ? ' is-current' : '') },
          el('div', { class: 'cl-main' },
            el('strong', null, c.name),
            el('span', { class: 'help' }, `${n} quiz${n === 1 ? '' : 'zes'} · ${c.results || 0} result${c.results === 1 ? '' : 's'}`),
            el('span', { class: 'cl-links' },
              c.gid != null ? el('a', { href: tabLink(c.gid), target: '_blank', rel: 'noopener' }, 'Quizzes tab ↗') : null,
              c.responsesGid != null ? el('a', { href: tabLink(c.responsesGid), target: '_blank', rel: 'noopener' }, 'Responses tab ↗') : null)),
          el('div', { class: 'cl-acts' },
            opts.onPick ? el('button', { type: 'button', class: 'btn sm' + (opts.current === c.id ? ' btn-primary' : ''), onclick: () => pick(c.id, `This quiz is now in ${c.label}.`) }, opts.current === c.id ? 'This quiz’s class' : 'Use for this quiz') : null,
            el('button', { type: 'button', class: 'btn sm btn-quiet', onclick: () => { copyRow.hidden = !copyRow.hidden; } }, 'Copy to a new term…')),
          copyRow);
        group.append(row);
      });
      body.replaceChildren(
        el('div', { class: 'ex-ask' },
          el('strong', null, 'Add a class'),
          el('div', { class: 'cl-add' },
            el('label', { class: 'fld', for: 'cl-name' }, el('span', { class: 'mini-label' }, 'Class'), name),
            el('label', { class: 'fld', for: 'cl-term' }, el('span', { class: 'mini-label' }, 'Term'), term),
            el('label', { class: 'fld', for: 'cl-year' }, el('span', { class: 'mini-label' }, 'Year'), year)),
          el('div', { class: 'btn-row' }, add)),
        opts.onPick ? el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn sm' + (!opts.current ? ' btn-primary' : ''), onclick: () => pick('', 'This quiz is for one-time use, in no class.') }, !opts.current ? 'One-time use (no class) ✓' : 'Make this quiz one-time use (no class)')) : null,
        list);
    }
    dlg.append(
      el('div', { class: 'ex-head' }, el('h2', { id: 'cl-title' }, 'Classes'), el('button', { type: 'button', class: 'btn btn-quiet sm', 'aria-label': 'Close', onclick: () => dlg.close() }, '✕')),
      el('p', { class: 'help' }, 'Terms: Fall is September to December, Winter January to March, Spring April to June, Summer July and August.'),
      status, body);
    dlg.addEventListener('close', () => { dlg.remove(); if (opts.onClose) opts.onClose(); });
    draw();
    document.body.append(dlg);
    dlg.showModal();
    if (config()) {
      say('', 'Reading your classes from the Sheet…');
      refreshClasses().then(() => { say(''); draw(); changed(); }).catch((e) => say('bad', errText(e)));
    }
    return dlg;
  }

  MQ.drive = {
    WANT_VERSION, parseConnect, newKey, config, connectionCode, connect, disconnect, call, quizRow, saveQuizzes, flush, listQuizzes, importQuizzes, openDialog,
    sendTail, destUrl, sendResult, resultSent, flushOutbox,
    TERMS, termOf, termRank, classes, classById, sortClasses, refreshClasses, addClass, copyClass, tabLink, openClasses,
    connected: () => !!config(),
  };
  // A quiz that couldn't be saved last time goes up when a page opens.
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') setTimeout(() => { const p = flush(); if (p) p.catch(() => {}); flushOutbox(); }, 1500);
})(typeof window !== 'undefined' ? window : globalThis);

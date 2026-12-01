// node tests/google-drive.js — the Google Drive connection, end to end without Google:
// src/drive.gs runs against a pretend Sheet, and src/drive.js talks to it through a pretend fetch.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (e) { console.error('FAIL', name); throw e; }
};

// ---------- a pretend Google Sheet ----------
function makeSheet(name) {
  const cells = [];   // cells[r][c], 0-based
  const links = {};
  const sh = {
    name,
    getName: () => sh.name, setName: (n) => { sh.name = n; },
    getLastRow: () => { for (let r = cells.length - 1; r >= 0; r--) if ((cells[r] || []).some((v) => v !== '' && v != null)) return r + 1; return 0; },
    getLastColumn: () => cells.reduce((m, row) => Math.max(m, (row || []).reduce((n, v, i) => (v !== '' && v != null ? i + 1 : n), 0)), 0),
    setFrozenRows() {}, setColumnWidth() {},
    getRange(r, c, nr, nc) {
      nr = nr || 1; nc = nc || 1;
      const at = (i, j) => { cells[r - 1 + i] = cells[r - 1 + i] || []; return cells[r - 1 + i]; };
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v == null ? '' : v; })),
        getValue: () => { const v = (cells[r - 1] || [])[c - 1]; return v == null ? '' : v; },
        setValues: (vals) => vals.forEach((row, i) => row.forEach((v, j) => { at(i)[c - 1 + j] = v; })),
        setValue: (v) => { at(0)[c - 1] = v; },
        setRichTextValue: (rt) => { at(0)[c - 1] = rt.text; links[r + ',' + c] = rt.url; },
        setFontWeight() {},
      };
    },
    cells, links,
  };
  return sh;
}
function makeSpreadsheet() {
  const sheets = [makeSheet('Sheet1')];
  return {
    sheets,
    getName: () => 'Clefwork', getUrl: () => 'https://docs.google.com/spreadsheets/d/abc/edit',
    getSheets: () => sheets.slice(),
    getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
    insertSheet: (n) => { const s = makeSheet(n); sheets.push(s); return s; },
  };
}
function loadScript() {
  const ss = makeSpreadsheet();
  const props = {};
  const ctx = {
    SpreadsheetApp: {
      getActive: () => ss,
      newRichTextValue: () => { const rt = {}; const b = { setText: (t) => { rt.text = t; return b; }, setLinkUrl: (u) => { rt.url = u; return b; }, build: () => rt }; return b; },
      getUi: () => { throw new Error('no ui'); },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, deleteProperty: (k) => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => ({ text: t }) }) },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/drive.gs'), 'utf8'), ctx);
  const post = (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  return { ctx, ss, props, post };
}

// ---------- the client, in a pretend browser ----------
function loadClient(script) {
  const storage = {};
  const win = {
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } },
    CLEFWORK_BASE: 'https://example.github.io/clefwork/',
    crypto: require('crypto').webcrypto,
    setTimeout, clearTimeout, AbortController, JSON, Promise, Object, Array, String, Number, Set, Uint8Array, Math, Date, RegExp, Error,
    online: true,
    fetch: async (url, opts) => {
      if (!win.online) throw new TypeError('Failed to fetch');
      assert.ok(/^https:\/\/script\.google\.com\//.test(url), 'only the web app is called');
      assert.strictEqual(opts.method, 'POST');
      assert.strictEqual(typeof opts.body, 'string', 'sent as text, so no preflight');
      assert.ok(!opts.headers, 'no headers, so no preflight');
      const out = script.post(JSON.parse(opts.body));
      return { json: async () => out };
    },
  };
  win.window = win;
  win.globalThis = win;
  vm.createContext(win);
  // drive.js only touches localStorage, fetch and crypto outside the dialog.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/drive.js'), 'utf8').replace(/typeof window !== 'undefined' \? window : globalThis/, 'window'), win);
  return { win, drive: win.MQ.drive, storage };
}
const URL1 = 'https://script.google.com/macros/s/AKfycbzTESTtestTESTtest1234567890/exec';

(async () => {
  await check('reads what the teacher pastes', () => {
    const { drive } = loadClient(loadScript());
    assert.strictEqual(JSON.stringify(drive.parseConnect(' ' + URL1 + ' ')), JSON.stringify({ url: URL1, key: '' }));
    assert.strictEqual(JSON.stringify(drive.parseConnect(URL1 + '#key=abcdefghijklmnopqrstuvwx')), JSON.stringify({ url: URL1, key: 'abcdefghijklmnopqrstuvwx' }));
    assert.strictEqual(drive.parseConnect('https://script.google.com/a/macros/sfcc.edu/s/AKfycbzTESTtestTESTtest1234567890/exec').url.includes('/a/macros/'), true);
    assert.strictEqual(drive.parseConnect(URL1.replace('/exec', '/dev')).error, 'dev');
    assert.strictEqual(drive.parseConnect('https://docs.google.com/spreadsheets/d/abc/edit').error, 'sheet');
    assert.strictEqual(drive.parseConnect('https://evil.example/macros/s/AKfycbzTESTtestTESTtest1234567890/exec').error, 'bad');
    assert.match(drive.newKey(), /^[A-Za-z0-9_-]{24}$/);
  });

  await check('the first connection claims the Sheet; another key is refused', async () => {
    const script = loadScript();
    const a = loadClient(script);
    const c = await a.drive.connect(URL1);
    assert.strictEqual(c.sheetName, 'Clefwork');
    assert.strictEqual(script.props.TEACHER_KEY, c.key);
    assert.strictEqual(script.props.WEB_APP_URL, URL1);
    assert.deepStrictEqual(script.ss.sheets.map((s) => s.name), ['Quizzes'], 'the empty Sheet1 became Quizzes');
    // A second computer pasting only the address can't take over.
    const b = loadClient(script);
    await assert.rejects(b.drive.connect(URL1), (e) => e.code === 'taken');
    // With the connection code it joins.
    const c2 = await b.drive.connect(a.drive.connectionCode(c));
    assert.strictEqual(c2.key, c.key);
  });

  await check('without the key, nothing can be read or written', () => {
    const script = loadScript();
    script.post({ action: 'connect', key: 'K'.repeat(24) });
    assert.strictEqual(script.post({ action: 'listQuizzes' }).error, 'not-allowed');
    assert.strictEqual(script.post({ action: 'listQuizzes', key: 'X'.repeat(24) }).error, 'not-allowed');
    assert.strictEqual(script.post({ action: 'saveQuizzes', key: 'X'.repeat(24), quizzes: [{ qid: 'a', code: 'B' }] }).error, 'not-allowed');
    assert.strictEqual(script.post({ action: 'ping' }).ok, true);
    assert.strictEqual(script.post({ action: 'listQuizzes', key: 'K'.repeat(24) }).ok, true);
  });

  await check('a shared quiz lands in the Quizzes tab once, with its links, and updates in place', async () => {
    const script = loadScript();
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    const q = { qid: 'q1', title: 'Unit 3 note reading', tool: 'Clefwork', page: 'clefwork.html', mode: '', count: 12, created: Date.UTC(2026, 8, 1), shared: Date.UTC(2026, 8, 2), code: 'ABCDE12345' };
    const row = drive.quizRow(q, '');
    assert.strictEqual(row.edit, 'https://example.github.io/clefwork/clefwork.html#edit=ABCDE12345');
    assert.strictEqual(row.take, 'https://example.github.io/clefwork/take.html#take=ABCDE12345');
    await drive.saveQuizzes([row]);
    await drive.saveQuizzes([drive.quizRow(Object.assign({}, q, { title: 'Unit 3 (fixed)', code: 'ABCDE99999', shared: Date.UTC(2026, 8, 3) }), '')]);
    const sh = script.ss.getSheetByName('Quizzes');
    assert.strictEqual(sh.getLastRow(), 2, 'one row for the quiz');
    const head = sh.cells[0];
    const cell = (name) => sh.cells[1][head.indexOf(name)];
    assert.strictEqual(cell('Title'), 'Unit 3 (fixed)');
    assert.strictEqual(cell('Quiz code'), 'ABCDE99999');
    assert.strictEqual(cell('Open in editor'), 'Open in editor');
    assert.strictEqual(sh.links['2,' + (head.indexOf('Open in editor') + 1)], 'https://example.github.io/clefwork/clefwork.html#edit=ABCDE99999');
    assert.strictEqual(cell('First saved').getTime(), Date.UTC(2026, 8, 1), 'first saved is kept');
    const list = await drive.listQuizzes();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].edit, 'https://example.github.io/clefwork/clefwork.html#edit=ABCDE99999');
  });

  await check('a title that looks like a formula is written as text', async () => {
    const script = loadScript();
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    await drive.saveQuizzes([drive.quizRow({ qid: 'f', title: '=IMPORTXML("x")', code: 'AAAAA', page: 'clefwork.html' }, '')]);
    const sh = script.ss.getSheetByName('Quizzes');
    assert.strictEqual(sh.cells[1][0], '\'=IMPORTXML("x")');
  });

  await check('a quiz that can\'t be saved waits, and goes up next time', async () => {
    const script = loadScript();
    const { drive, win, storage } = loadClient(script);
    await drive.connect(URL1);
    win.online = false;
    await assert.rejects(drive.saveQuizzes([drive.quizRow({ qid: 'w', title: 'Waiting', code: 'WWWWW', page: 'rhythm.html', mode: 'rhythm' }, '')]));
    assert.ok(storage['clefwork.drive-queue'].includes('Waiting'));
    win.online = true;
    assert.strictEqual(await drive.flush(), 1);
    assert.ok(!storage['clefwork.drive-queue']);
    assert.strictEqual(script.ss.getSheetByName('Quizzes').getLastRow(), 2);
  });

  await check('Analysis pictures go in the links when they fit, and say so when not', () => {
    const { drive } = loadClient(loadScript());
    const q = { qid: 'an', title: 'Chorale', code: 'CCCCC', page: 'analysis.html', mode: 'analysis' };
    assert.strictEqual(drive.quizRow(q, '&img=PIC').edit, 'https://example.github.io/clefwork/analysis.html#edit=CCCCC&img=PIC');
    assert.strictEqual(drive.quizRow(q, '&img=PIC').pictures, 'In the links');
    const big = drive.quizRow(q, '&img=' + 'x'.repeat(50000));
    assert.ok(!big.edit.includes('img='));
    assert.match(big.pictures, /Too large/);
    assert.match(drive.quizRow(q, '').pictures, /Not in the link/);
  });

  await check('quizzes from Drive join Your quizzes, without duplicates', async () => {
    const script = loadScript();
    const a = loadClient(script);
    const c = await a.drive.connect(URL1);
    await a.drive.saveQuizzes([
      a.drive.quizRow({ qid: 'k1', title: 'Keys 1', tool: 'Clefwork Keys', page: 'keys.html', mode: 'keys', code: 'KKKKK', count: 10, shared: 5 }, ''),
      a.drive.quizRow({ qid: 'c1', title: 'Basics', tool: 'Clefwork', page: 'clefwork.html', mode: '', code: 'BBBBB', count: 8, shared: 6 }, ''),
    ]);
    // A new computer that already has one of them.
    const b = loadClient(script);
    b.storage['clefwork.quizzes'] = JSON.stringify([{ qid: 'c1', mode: '', page: 'clefwork.html', title: 'Basics', code: 'BBBBB', cfg: {} }]);
    await b.drive.connect(a.drive.connectionCode(c));
    const n = b.drive.importQuizzes(await b.drive.listQuizzes());
    assert.strictEqual(n, 1);
    const mine = JSON.parse(b.storage['clefwork.quizzes']);
    const keys = mine.find((q) => q.qid === 'k1');
    assert.strictEqual(keys.mode, 'keys');
    assert.strictEqual(keys.page, 'keys.html');
    assert.strictEqual(keys.code, 'KKKKK');
    assert.strictEqual(keys.updated, keys.shared, 'opening it reuses this entry');
    assert.strictEqual(b.drive.importQuizzes(await b.drive.listQuizzes()), 0);
  });

  console.log(`google-drive: ${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });

// node tests/google-drive.js — the Google Drive connection, end to end without Google:
// src/drive.gs runs against a pretend Sheet, and src/drive.js talks to it through a pretend fetch.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let gidN = 0;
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
    name, gid: gidN++, getSheetId: () => sh.gid,
    getName: () => sh.name, setName: (n) => { sh.name = n; },
    getLastRow: () => { for (let r = cells.length - 1; r >= 0; r--) if ((cells[r] || []).some((v) => v !== '' && v != null)) return r + 1; return 0; },
    getLastColumn: () => cells.reduce((m, row) => Math.max(m, (row || []).reduce((n, v, i) => (v !== '' && v != null ? i + 1 : n), 0)), 0),
    setFrozenRows() {}, setColumnWidth() {},
    deleteRow: (r) => { cells.splice(r - 1, 1); },
    moveColumns: (range, dest) => { const c = range.getColumn(); cells.forEach((row) => { if (!row) return; const v = row.splice(c - 1, 1)[0]; row.splice(dest - 1, 0, v); }); },
    getRange(r, c, nr, nc) {
      nr = nr || 1; nc = nc || 1;
      const at = (i, j) => { cells[r - 1 + i] = cells[r - 1 + i] || []; return cells[r - 1 + i]; };
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v == null ? '' : v; })),
        getValue: () => { const v = (cells[r - 1] || [])[c - 1]; return v == null ? '' : v; },
        setValues: (vals) => vals.forEach((row, i) => row.forEach((v, j) => { at(i)[c - 1 + j] = v; })),
        setValue: (v) => { at(0)[c - 1] = v; },
        setRichTextValue: (rt) => { at(0)[c - 1] = rt.text; links[r + ',' + c] = rt.url; },
        setFontWeight() {}, getColumn: () => c,
        sort: (specs) => {
          const rows = cells.slice(r - 1, r - 1 + nr);
          const key = (row, c0) => { const v = row[c0 - 1]; return v instanceof Date ? v.getTime() : v == null ? '' : v; };
          rows.sort((a, b) => { for (const sp of specs) { const x = key(a, sp.column), y = key(b, sp.column); if (x < y) return sp.ascending ? -1 : 1; if (x > y) return sp.ascending ? 1 : -1; } return 0; });
          rows.forEach((row, i) => { cells[r - 1 + i] = row; });
        },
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

  await check('the script names its version on its first line, matching what Clefwork expects', async () => {
    const gs = fs.readFileSync(path.join(__dirname, '..', 'src', 'drive.gs'), 'utf8');
    const v = Number(/CLEFWORK_SCRIPT_VERSION = (\d+)/.exec(gs)[1]);
    assert.ok(gs.split('\n')[1].includes('script version ' + v), gs.split('\n')[1]);
    const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'drive.js'), 'utf8');
    assert.strictEqual(Number(/WANT_VERSION = (\d+)/.exec(js)[1]), v);
  });

  await check('the first connection claims the Sheet; another key is refused', async () => {
    const script = loadScript();
    const a = loadClient(script);
    const c = await a.drive.connect(URL1);
    assert.strictEqual(c.sheetName, 'Clefwork');
    assert.strictEqual(script.props.TEACHER_KEY, c.key);
    assert.strictEqual(script.props.WEB_APP_URL, URL1);
    assert.deepStrictEqual(script.ss.sheets.map((s) => s.name), ['All quizzes', 'Classes'], 'the empty Sheet1 became All quizzes');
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
    assert.strictEqual(row.take, 'https://example.github.io/clefwork/take.html#take=ABCDE12345&to=AKfycbzTESTtestTESTtest1234567890', 'a one-time quiz still sends results');
    await drive.saveQuizzes([row]);
    await drive.saveQuizzes([drive.quizRow(Object.assign({}, q, { title: 'Unit 3 (fixed)', code: 'ABCDE99999', shared: Date.UTC(2026, 8, 3) }), '')]);
    const sh = script.ss.getSheetByName('All quizzes');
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
    const sh = script.ss.getSheetByName('All quizzes');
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
    assert.strictEqual(script.ss.getSheetByName('All quizzes').getLastRow(), 2);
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

  await check('terms follow the college calendar', () => {
    const { drive } = loadClient(loadScript());
    const t = (y, m) => { const r = drive.termOf(new Date(y, m, 15)); return r.term + ' ' + r.year; };
    assert.strictEqual(t(2026, 0), 'Winter 2026');
    assert.strictEqual(t(2026, 2), 'Winter 2026');
    assert.strictEqual(t(2026, 3), 'Spring 2026');
    assert.strictEqual(t(2026, 5), 'Spring 2026');
    assert.strictEqual(t(2026, 6), 'Summer 2026');
    assert.strictEqual(t(2026, 7), 'Summer 2026');
    assert.strictEqual(t(2026, 8), 'Fall 2026');
    assert.strictEqual(t(2026, 11), 'Fall 2026');
    const order = drive.sortClasses([{ name: 'A', term: 'Winter', year: 2026 }, { name: 'B', term: 'Fall', year: 2025 }, { name: 'C', term: 'Fall', year: 2026 }, { name: 'D', term: 'Summer', year: 2026 }]).map((c) => c.name).join('');
    assert.strictEqual(order, 'CDAB', 'newest term first');
  });

  await check('a class gets its own quizzes tab and responses tab, and quizzes shared to it land there', async () => {
    const script = loadScript();
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    const c = await drive.addClass('MUS 121', 'Fall', 2026);
    assert.strictEqual(c.label, 'MUS 121 · Fall 2026');
    assert.ok(script.ss.getSheetByName('MUS 121 · Fall 2026'));
    assert.ok(script.ss.getSheetByName('MUS 121 · Fall 2026 · Responses'));
    await assert.rejects(drive.addClass('mus 121', 'Fall', 2026), (e) => e.code === 'exists');
    const row = drive.quizRow({ qid: 'q1', title: 'Intervals', tool: 'Clefwork', page: 'clefwork.html', code: 'IIIII', cls: c.id }, '');
    assert.ok(row.take.endsWith('&to=AKfycbzTESTtestTESTtest1234567890&cls=' + c.id), row.take);
    assert.ok(row.edit.endsWith('#edit=IIIII&cls=' + c.id));
    await drive.saveQuizzes([row]);
    const list = await drive.refreshClasses();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].quizzes.length, 1);
    assert.strictEqual(list[0].quizzes[0].title, 'Intervals');
    const qs = script.ss.getSheetByName('All quizzes');
    assert.strictEqual(qs.cells[1][qs.cells[0].indexOf('Class')], 'MUS 121 · Fall 2026');
    // A one-time quiz says so.
    await drive.saveQuizzes([drive.quizRow({ qid: 'q2', title: 'Pop quiz', code: 'PPPPP', page: 'clefwork.html' }, '')]);
    assert.strictEqual(qs.cells[2][qs.cells[0].indexOf('Class')], 'One-time use');
    assert.strictEqual(qs.cells[0][1], 'Class', 'Class sits next to Title');
    assert.strictEqual(script.ss.getSheetByName('One-time use').getLastRow(), 2, 'listed on One-time use');
  });

  await check('an older Sheet\'s Quizzes tab becomes All quizzes, with Class next to Title', async () => {
    const script = loadScript();
    const old = script.ss.sheets[0];
    old.setName('Quizzes');
    const heads = ['Title', 'Tool', 'Questions', 'First saved', 'Last shared', 'Open in editor', 'Student link', 'Quiz code', 'Pictures', 'Clefwork id', 'Editor address', 'Class', 'Student address'];
    old.getRange(1, 1, 1, heads.length).setValues([heads]);
    old.getRange(2, 1, 1, heads.length).setValues([heads.map((h) => (h === 'Title' ? 'Old quiz' : h === 'Class' ? 'One-time' : h === 'Clefwork id' ? 'old1' : h === 'Quiz code' ? 'OOOOO' : ''))]);
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    assert.ok(!script.ss.getSheetByName('Quizzes'));
    const all = script.ss.getSheetByName('All quizzes');
    assert.strictEqual(all, old);
    assert.deepStrictEqual(all.cells[0].slice(0, 3), ['Title', 'Class', 'Tool']);
    assert.deepStrictEqual([all.cells[1][0], all.cells[1][1]], ['Old quiz', 'One-time']);
    const list = await drive.listQuizzes();
    assert.strictEqual(list[0].qid, 'old1');
  });

  await check('a quiz moved to another class leaves the old class\'s tab', async () => {
    const script = loadScript();
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    const a = await drive.addClass('MUS 121', 'Fall', 2026);
    const b = await drive.addClass('MUS 122', 'Fall', 2026);
    const q = { qid: 'q1', title: 'Intervals', code: 'IIIII', page: 'clefwork.html' };
    await drive.saveQuizzes([drive.quizRow(q, '')]);                       // one-time
    const one = script.ss.getSheetByName('One-time use');
    assert.strictEqual(one.getLastRow(), 2, 'on One-time use');
    await drive.saveQuizzes([drive.quizRow(Object.assign({}, q, { cls: a.id, moveFrom: 'one-time' }), '')]);
    assert.strictEqual(one.getLastRow(), 1, 'gone from One-time use');
    await drive.saveQuizzes([drive.quizRow(Object.assign({}, q, { cls: b.id, moveFrom: a.id }), '')]);
    const list = await drive.refreshClasses();
    const by = (id) => list.find((c) => c.id === id);
    assert.strictEqual(by(a.id).quizzes.length, 0, 'gone from MUS 121');
    assert.strictEqual(by(b.id).quizzes.length, 1, 'in MUS 122');
    const qs = script.ss.getSheetByName('All quizzes');
    assert.strictEqual(qs.getLastRow(), 2, 'still one row in All quizzes');
    assert.strictEqual(qs.cells[1][qs.cells[0].indexOf('Class')], 'MUS 122 · Fall 2026');
    // A copy is its own quiz in the other class; the original stays.
    await drive.saveQuizzes([drive.quizRow(Object.assign({}, q, { qid: 'q1copy', cls: a.id }), '')]);
    const list2 = await drive.refreshClasses();
    assert.strictEqual(list2.find((c) => c.id === a.id).quizzes.length, 1);
    assert.strictEqual(list2.find((c) => c.id === b.id).quizzes.length, 1);
  });

  await check('copying a class to a new term copies its quizzes, pointed at the new class', async () => {
    const script = loadScript();
    const { drive } = loadClient(script);
    await drive.connect(URL1);
    const c = await drive.addClass('MUS 121', 'Fall', 2026);
    await drive.saveQuizzes([drive.quizRow({ qid: 'q1', title: 'Intervals', code: 'IIIII', page: 'clefwork.html', cls: c.id }, '')]);
    const n = await drive.copyClass(c.id, 'Fall', 2027);
    assert.strictEqual(n.label, 'MUS 121 · Fall 2027');
    assert.strictEqual(n.copied, 1);
    const all = drive.sortClasses(drive.classes());
    assert.strictEqual(all[0].label, 'MUS 121 · Fall 2027');
    assert.ok(all[0].quizzes[0].take.endsWith('&cls=' + n.id), all[0].quizzes[0].take);
    assert.ok(all[1].quizzes[0].take.endsWith('&cls=' + c.id));
  });

  await check('students\' results go to their class, counted by attempt, sorted by quiz and student, once each', async () => {
    const script = loadScript();
    const teacher = loadClient(script);
    await teacher.drive.connect(URL1);
    const c = await teacher.drive.addClass('MUS 121', 'Fall', 2026);
    const to = 'AKfycbzTESTtestTESTtest1234567890';
    const student = loadClient(script);
    const send = (name, quiz, report, score) => student.drive.sendResult(to, { name, quizId: quiz, quizTitle: quiz === 'QB' ? 'B quiz' : 'A quiz', cls: c.id, score, outOf: 10, report, link: 'https://example.github.io/clefwork/results.html#r=' + report, deviceAttempt: 1, time: '4m' });
    assert.strictEqual((await send('Sam Ortiz', 'QB', 'R1', 7)).attempt, 1);
    assert.strictEqual((await send('Ana Li', 'QA', 'R2', 9)).attempt, 1);
    assert.strictEqual((await send('sam  ortiz', 'QB', 'R3', 8)).attempt, 2, 'same student, same quiz: attempt 2');
    assert.strictEqual((await send('Sam Ortiz', 'QA', 'R4', 6)).attempt, 1, 'another quiz starts at 1');
    assert.strictEqual((await send('Sam Ortiz', 'QB', 'R1', 7)).attempt, 1, 'the same report again is not counted twice');
    const sh = script.ss.getSheetByName('MUS 121 · Fall 2026 · Responses');
    assert.strictEqual(sh.getLastRow(), 5);
    const H = sh.cells[0];
    const rows = sh.cells.slice(1, 5).map((r) => [r[H.indexOf('Quiz')], r[H.indexOf('Student')], r[H.indexOf('Attempt')], r[H.indexOf('Percent')]].join('|'));
    assert.deepStrictEqual(rows, ['A quiz|Ana Li|1|90', 'A quiz|Sam Ortiz|1|60', 'B quiz|Sam Ortiz|1|70', 'B quiz|sam  ortiz|2|80']);
    // A one-time quiz's results have their own tab.
    await student.drive.sendResult(to, { name: 'Ana Li', quizId: 'QZ', quizTitle: 'Pop', cls: '', score: 1, outOf: 2, report: 'R9' });
    assert.strictEqual(script.ss.getSheetByName('One-time · Responses').getLastRow(), 2);
    // Students can't read anything back.
    assert.strictEqual(script.post({ action: 'listClasses' }).error, 'not-allowed');
  });

  await check('a result that can\'t be sent waits on the student\'s device', async () => {
    const script = loadScript();
    const teacher = loadClient(script);
    await teacher.drive.connect(URL1);
    const student = loadClient(script);
    student.win.online = false;
    await assert.rejects(student.drive.sendResult('AKfycbzTESTtestTESTtest1234567890', { name: 'Ana', quizId: 'Q', report: 'RX', score: 1, outOf: 1 }));
    assert.ok(student.storage['clefwork.drive-outbox'].includes('RX'));
    student.win.online = true;
    student.drive.flushOutbox();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!student.storage['clefwork.drive-outbox']);
    assert.ok(student.drive.resultSent('RX'));
  });

  await check('destination ids are read safely', () => {
    const { drive } = loadClient(loadScript());
    assert.strictEqual(drive.destUrl('AKfycbzTESTtestTESTtest1234567890'), URL1);
    assert.strictEqual(drive.destUrl('sfcc.edu~AKfycbzTESTtestTESTtest1234567890'), 'https://script.google.com/a/macros/sfcc.edu/s/AKfycbzTESTtestTESTtest1234567890/exec');
    assert.strictEqual(drive.destUrl('evil.example/x'), '');
    assert.strictEqual(drive.destUrl('short'), '');
  });

  console.log(`google-drive: ${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });

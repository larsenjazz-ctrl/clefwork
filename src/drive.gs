/**
 * Clefwork for Google Sheets — the script behind Clefwork's "Google Drive" connection.
 *
 * Paste this into Extensions → Apps Script in a Google Sheet, then Deploy → New deployment →
 * Web app (Execute as: Me · Who has access: Anyone) and paste the web app address into Clefwork.
 * Clefwork's Google Drive dialog walks through it.
 *
 * It only ever opens the Sheet it is attached to (@OnlyCurrentDoc). The first Clefwork to connect
 * gives the script a teacher key; after that, reading or changing anything needs that key. Keep the
 * key to yourself: Clefwork shows it as part of a "connection code" for your other computers.
 *
 * @OnlyCurrentDoc
 */
var CLEFWORK_SCRIPT_VERSION = 1;

// Each tab: its name and its columns, in order. Columns are found by their heading, so a tab you
// rearrange or add columns to still works; Clefwork adds any heading that is missing.
var CLEFWORK_TABS = {
  quizzes: {
    name: 'Quizzes',
    cols: ['Title', 'Tool', 'Questions', 'First saved', 'Last shared', 'Open in editor', 'Student link',
      'Quiz code', 'Pictures', 'Clefwork id', 'Editor address'],
    widths: { 'Title': 260, 'Tool': 170, 'Questions': 90, 'First saved': 130, 'Last shared': 130, 'Open in editor': 120,
      'Student link': 110, 'Quiz code': 220, 'Pictures': 200, 'Clefwork id': 120, 'Editor address': 220 },
  },
};

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Clefwork')
    .addItem('Set up this Sheet', 'clefworkSetup')
    .addItem('Show connection code', 'clefworkShowCode')
    .addSeparator()
    .addItem('Forget the teacher key', 'clefworkForgetKey')
    .addToUi();
}

// Run once from the editor (or the Clefwork menu): asks Google for permission and makes the tabs.
function clefworkSetup() {
  Object.keys(CLEFWORK_TABS).forEach(function (k) { clefworkTab_(k); });
  try {
    SpreadsheetApp.getUi().alert('Clefwork',
      'This Sheet is ready. Next: Deploy → New deployment → Web app, with "Execute as: Me" and ' +
      '"Who has access: Anyone". Copy the web app address and paste it into Clefwork.',
      SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) { /* run from the editor: no Sheet window to show it in */ }
}

function clefworkShowCode() {
  var p = PropertiesService.getScriptProperties();
  var key = p.getProperty('TEACHER_KEY'), url = p.getProperty('WEB_APP_URL');
  var ui = SpreadsheetApp.getUi();
  if (!key) { ui.alert('Clefwork', 'No Clefwork has connected yet. Paste the web app address into Clefwork\'s Google Drive dialog.', ui.ButtonSet.OK); return; }
  ui.alert('Clefwork connection code',
    'Paste this into Clefwork\'s Google Drive dialog on another computer. Anyone who has it can read and change this Sheet through Clefwork, so keep it private.\n\n' +
    (url || '(the web app address)') + '#key=' + key, ui.ButtonSet.OK);
}

function clefworkForgetKey() {
  var ui = SpreadsheetApp.getUi();
  var a = ui.alert('Forget the teacher key?', 'Every computer connected to this Sheet is disconnected. The next Clefwork to connect with the web app address gets a new key.', ui.ButtonSet.OK_CANCEL);
  if (a !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().deleteProperty('TEACHER_KEY');
  ui.alert('Clefwork', 'Done. Connect Clefwork again with the web app address.', ui.ButtonSet.OK);
}

// A browser opening the web app address sees that it works.
function doGet() {
  return clefworkJson_({ ok: true, app: 'clefwork', version: CLEFWORK_SCRIPT_VERSION,
    message: 'This is the Clefwork script for a Google Sheet. Paste this address into Clefwork\'s Google Drive dialog.' });
}

// Clefwork sends JSON as text/plain (so the browser needn't ask permission first) and reads JSON back.
function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return clefworkJson_({ ok: false, error: 'bad-request' }); }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return clefworkJson_({ ok: false, error: 'busy' });
  try {
    return clefworkJson_(clefworkHandle_(req));
  } catch (err) {
    return clefworkJson_({ ok: false, error: 'script-error', message: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function clefworkHandle_(req) {
  var action = String(req.action || '');
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('TEACHER_KEY');
  if (action === 'connect') {
    var given = String(req.key || '');
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(given)) return { ok: false, error: 'bad-key' };
    if (!key) {
      // The first Clefwork to connect gives the script its key.
      props.setProperty('TEACHER_KEY', given);
      key = given;
    }
    if (given !== key) return { ok: false, error: 'taken' };
    if (req.url && /^https:\/\/script\.google\.com\//.test(req.url)) props.setProperty('WEB_APP_URL', String(req.url));
    Object.keys(CLEFWORK_TABS).forEach(function (k) { clefworkTab_(k); });
    var ss = SpreadsheetApp.getActive();
    return { ok: true, version: CLEFWORK_SCRIPT_VERSION, sheetName: ss.getName(), sheetUrl: ss.getUrl() };
  }
  if (action === 'ping') return { ok: true, version: CLEFWORK_SCRIPT_VERSION };
  // Everything else is the teacher's, and needs the key.
  if (!key || String(req.key || '') !== key) return { ok: false, error: 'not-allowed' };
  if (action === 'saveQuizzes') return clefworkSaveQuizzes_(req.quizzes || []);
  if (action === 'listQuizzes') return clefworkListQuizzes_();
  return { ok: false, error: 'unknown-action', version: CLEFWORK_SCRIPT_VERSION };
}

// ---------- Quizzes ----------
function clefworkSaveQuizzes_(list) {
  var t = clefworkTab_('quizzes');
  var col = t.col, sh = t.sheet;
  var ids = clefworkColumn_(sh, col['Clefwork id']);
  var saved = 0;
  var width = Math.max(sh.getLastColumn(), 1);
  list.slice(0, 200).forEach(function (q) {
    if (!q || !q.qid || !q.code) return;
    var qid = String(q.qid).slice(0, 40);
    var at = ids.indexOf(qid);
    var r;
    if (at < 0) { r = sh.getLastRow() + 1; ids.push(qid); } else r = at + 2;
    // One write for the row (keeping anything in columns Clefwork doesn't fill), then the two links.
    var range = sh.getRange(r, 1, 1, width);
    var vals = at < 0 ? range.getValues()[0].map(function () { return ''; }) : range.getValues()[0];
    var put = function (name, v) { if (col[name]) vals[col[name] - 1] = v; };
    put('Title', clefworkText_(q.title, 200) || 'Untitled quiz');
    put('Tool', clefworkText_(q.tool, 60));
    put('Questions', Number(q.count) || '');
    if (at < 0 || !(col['First saved'] && vals[col['First saved'] - 1])) put('First saved', q.created ? new Date(Number(q.created)) : new Date());
    put('Last shared', q.shared ? new Date(Number(q.shared)) : new Date());
    put('Open in editor', '');
    put('Student link', '');
    put('Quiz code', clefworkText_(q.code, 45000));
    put('Pictures', clefworkText_(q.pictures, 300));
    put('Clefwork id', qid);
    put('Editor address', clefworkUrl_(q.edit));
    range.setValues([vals]);
    var link = function (name, text, url) {
      if (!col[name] || !url) return;
      var cell = sh.getRange(r, col[name]);
      try { cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(text).setLinkUrl(url).build()); } catch (e) { cell.setValue(url); }
    };
    link('Open in editor', 'Open in editor', clefworkUrl_(q.edit));
    link('Student link', 'Take it', clefworkUrl_(q.take));
    saved++;
  });
  return { ok: true, saved: saved, version: CLEFWORK_SCRIPT_VERSION };
}

function clefworkListQuizzes_() {
  var t = clefworkTab_('quizzes');
  var sh = t.sheet, col = t.col, n = sh.getLastRow() - 1;
  if (n < 1) return { ok: true, quizzes: [], version: CLEFWORK_SCRIPT_VERSION };
  var width = sh.getLastColumn();
  var rows = sh.getRange(2, 1, n, width).getValues();
  var cell = function (row, name) { return col[name] ? row[col[name] - 1] : ''; };
  var ms = function (v) { return v instanceof Date ? v.getTime() : (Number(v) || 0); };
  var out = [];
  rows.forEach(function (row) {
    var code = String(cell(row, 'Quiz code') || '').trim();
    if (!code) return;
    out.push({
      qid: String(cell(row, 'Clefwork id') || ''), title: String(cell(row, 'Title') || ''), tool: String(cell(row, 'Tool') || ''),
      count: Number(cell(row, 'Questions')) || null, created: ms(cell(row, 'First saved')), shared: ms(cell(row, 'Last shared')),
      code: code, edit: String(cell(row, 'Editor address') || ''), pictures: String(cell(row, 'Pictures') || ''),
    });
  });
  return { ok: true, quizzes: out, version: CLEFWORK_SCRIPT_VERSION };
}

// ---------- helpers ----------
// The tab for `k`, made if it is missing, with any missing headings added: {sheet, col: heading → column}.
function clefworkTab_(k) {
  var spec = CLEFWORK_TABS[k];
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(spec.name);
  var fresh = false;
  if (!sh) {
    // A brand-new Sheet's empty "Sheet1" becomes the first tab rather than staying beside it.
    var only = ss.getSheets();
    if (only.length === 1 && only[0].getLastRow() === 0 && /^Sheet ?1$/i.test(only[0].getName())) { sh = only[0]; sh.setName(spec.name); }
    else sh = ss.insertSheet(spec.name);
    fresh = true;
  }
  var width = Math.max(sh.getLastColumn(), 1);
  var heads = sh.getRange(1, 1, 1, width).getValues()[0].map(function (v) { return String(v).trim(); });
  var col = {};
  heads.forEach(function (hd, i) { if (hd && !col[hd]) col[hd] = i + 1; });
  var last = heads.reduce(function (m, hd, i) { return hd ? i + 1 : m; }, 0);
  spec.cols.forEach(function (name) {
    if (col[name]) return;
    last++;
    sh.getRange(1, last).setValue(name);
    col[name] = last;
    if (spec.widths && spec.widths[name]) sh.setColumnWidth(last, spec.widths[name]);
  });
  if (fresh) {
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, last).setFontWeight('bold');
  }
  return { sheet: sh, col: col };
}

function clefworkColumn_(sh, c) {
  var n = sh.getLastRow() - 1;
  if (!c || n < 1) return [];
  return sh.getRange(2, c, n, 1).getValues().map(function (r) { return String(r[0]); });
}

// Text for a cell: never a formula (a leading = + - @ is written as text).
function clefworkText_(v, max) {
  var s = String(v == null ? '' : v).slice(0, max || 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function clefworkUrl_(u) {
  var s = String(u || '');
  return /^https:\/\/[^\s]+$/.test(s) && s.length < 45000 ? s : '';
}

function clefworkJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

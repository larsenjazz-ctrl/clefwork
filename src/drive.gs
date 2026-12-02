/**
 * Clefwork for Google Sheets — script version 4 — the script behind Clefwork's "Google Drive" connection.
 *
 * Paste this into Extensions → Apps Script in a Google Sheet, then Deploy → New deployment →
 * Web app (Execute as: Me · Who has access: Anyone) and paste the web app address into Clefwork.
 * Clefwork's Google Drive dialog walks through it.
 *
 * It only ever opens the Sheet it is attached to (@OnlyCurrentDoc). The first Clefwork to connect
 * gives the script a teacher key; after that, reading or changing anything needs that key. Keep the
 * key to yourself: Clefwork shows it as part of a "connection code" for your other computers.
 * Without the key, the one thing anyone can do is add a student's result to a Responses tab.
 *
 * Tabs: All quizzes (every quiz you share, with its class), Classes (one row per class), and for
 * each class a tab of its quizzes ("MUS 121 · Fall 2026") and a tab of its students' results
 * ("MUS 121 · Fall 2026 · Responses"). Quizzes in no class are listed on "One-time use", and their
 * results go to "One-time · Responses". A quiz moved to another class leaves its old tab.
 *
 * @OnlyCurrentDoc
 */
var CLEFWORK_SCRIPT_VERSION = 4;
var CLEFWORK_ALL = 'All quizzes';      // every quiz you share, with its class
var CLEFWORK_ONE_TIME = 'One-time use'; // quizzes in no class, like a class's own tab

// Each kind of tab: its columns, in order. Columns are found by their heading, so a tab you
// rearrange or add columns to still works; Clefwork adds any heading that is missing.
var CLEFWORK_SPECS = {
  quizzes: {
    cols: ['Title', 'Tool', 'Questions', 'Class', 'First saved', 'Last shared', 'Open in editor', 'Student link',
      'Quiz code', 'Pictures', 'Clefwork id', 'Editor address', 'Student address'],
    widths: { 'Title': 260, 'Tool': 170, 'Class': 200, 'Quiz code': 220, 'Pictures': 200, 'Editor address': 220, 'Student address': 220 },
  },
  classes: {
    cols: ['Class', 'Term', 'Year', 'Name', 'Quizzes tab', 'Responses tab', 'Created', 'Class id'],
    widths: { 'Class': 240, 'Name': 200, 'Quizzes tab': 240, 'Responses tab': 280 },
  },
  assignments: {
    cols: ['Title', 'Tool', 'Questions', 'Added', 'Last shared', 'Open in editor', 'Student link', 'Quiz code',
      'Clefwork id', 'Editor address', 'Student address'],
    widths: { 'Title': 260, 'Tool': 170, 'Quiz code': 220, 'Editor address': 220, 'Student address': 220 },
  },
  responses: {
    cols: ['Quiz', 'Student', 'Attempt', 'Submitted', 'Score', 'Out of', 'Percent', 'Time taken', 'Results link',
      'Attempt on their device', 'Report code', 'Quiz id'],
    widths: { 'Quiz': 240, 'Student': 200, 'Submitted': 150, 'Results link': 110, 'Report code': 220 },
  },
};
var CLEFWORK_TERMS = ['Winter', 'Spring', 'Summer', 'Fall'];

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
  clefworkAll_();
  clefworkTab_('Classes', 'classes');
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
  if (!lock.tryLock(25000)) return clefworkJson_({ ok: false, error: 'busy' });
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
  var v = CLEFWORK_SCRIPT_VERSION;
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
    clefworkAll_();
    clefworkTab_('Classes', 'classes');
    var ss = SpreadsheetApp.getActive();
    return { ok: true, version: v, sheetName: ss.getName(), sheetUrl: ss.getUrl() };
  }
  if (action === 'ping') return { ok: true, version: v };
  // A student's result: the only thing that needs no key.
  if (action === 'addResult') return clefworkAddResult_(req);
  // Everything else is the teacher's, and needs the key.
  if (!key || String(req.key || '') !== key) return { ok: false, error: 'not-allowed' };
  if (action === 'saveQuizzes') return clefworkSaveQuizzes_(req.quizzes || []);
  if (action === 'listQuizzes') return clefworkListQuizzes_();
  if (action === 'listClasses') return clefworkListClasses_();
  if (action === 'addClass') return clefworkAddClass_(req);
  if (action === 'copyClass') return clefworkCopyClass_(req);
  return { ok: false, error: 'unknown-action', version: v };
}

// ---------- Quizzes ----------
function clefworkSaveQuizzes_(list) {
  var t = clefworkAll_();
  var classes = clefworkClasses_();
  var saved = 0;
  list.slice(0, 200).forEach(function (q) {
    if (!q || !q.qid || !q.code) return;
    var c = q.cls ? clefworkFind_(classes, q.cls) : null;
    // Moved: it leaves its old class's tab, or the One-time use tab ("one-time").
    var from = String(q.moveFrom || '');
    if (from && from !== (q.cls || 'one-time')) {
      var was = from === 'one-time' ? { tab: CLEFWORK_ONE_TIME } : clefworkFind_(classes, from);
      if (was) clefworkRemoveQuiz_(was.tab, q.qid);
    }
    clefworkPutQuiz_(t, q, { 'Class': c ? c.label : (q.cls ? '' : CLEFWORK_ONE_TIME) });
    // It is listed on its class's tab too, or on One-time use.
    if (c) clefworkPutQuiz_(clefworkTab_(c.tab, 'assignments'), q, {});
    else if (!q.cls) clefworkPutQuiz_(clefworkTab_(CLEFWORK_ONE_TIME, 'assignments'), q, {});
    saved++;
  });
  return { ok: true, saved: saved, version: CLEFWORK_SCRIPT_VERSION };
}

// Write quiz q into its row of tab t (found by Clefwork id, or added at the end).
function clefworkPutQuiz_(t, q, more) {
  var sh = t.sheet, col = t.col;
  var qid = String(q.qid).slice(0, 40);
  var ids = clefworkColumn_(sh, col['Clefwork id']);
  var at = ids.indexOf(qid);
  var r = at < 0 ? sh.getLastRow() + 1 : at + 2;
  var width = Math.max(sh.getLastColumn(), 1);
  // One write for the row (keeping anything in columns Clefwork doesn't fill), then the two links.
  var range = sh.getRange(r, 1, 1, width);
  var vals = at < 0 ? range.getValues()[0].map(function () { return ''; }) : range.getValues()[0];
  var put = function (name, val) { if (col[name]) vals[col[name] - 1] = val; };
  var has = function (name) { return col[name] && vals[col[name] - 1]; };
  put('Title', clefworkText_(q.title, 200) || 'Untitled quiz');
  put('Tool', clefworkText_(q.tool, 60));
  put('Questions', Number(q.count) || '');
  if (!has('First saved')) put('First saved', q.created ? new Date(Number(q.created)) : new Date());
  if (!has('Added')) put('Added', new Date());
  put('Last shared', q.shared ? new Date(Number(q.shared)) : new Date());
  put('Open in editor', '');
  put('Student link', '');
  put('Quiz code', clefworkText_(q.code, 45000));
  put('Pictures', clefworkText_(q.pictures, 300));
  put('Clefwork id', qid);
  put('Editor address', clefworkUrl_(q.edit));
  put('Student address', clefworkUrl_(q.take));
  Object.keys(more || {}).forEach(function (k) { put(k, clefworkText_(more[k], 200)); });
  range.setValues([vals]);
  clefworkLink_(sh, r, col['Open in editor'], 'Open in editor', clefworkUrl_(q.edit));
  clefworkLink_(sh, r, col['Student link'], 'Take it', clefworkUrl_(q.take));
}

function clefworkRemoveQuiz_(tabName, qid) {
  var sh = SpreadsheetApp.getActive().getSheetByName(tabName);
  if (!sh) return;
  var ids = clefworkColumn_(sh, clefworkHeads_(sh)['Clefwork id']);
  for (var i = ids.length - 1; i >= 0; i--) if (ids[i] === String(qid)) sh.deleteRow(i + 2);
}

function clefworkListQuizzes_() {
  var t = clefworkAll_();
  var out = clefworkRows_(t).map(function (row) { return clefworkQuizOf_(row); }).filter(function (q) { return q.code; });
  return { ok: true, quizzes: out, version: CLEFWORK_SCRIPT_VERSION };
}

function clefworkQuizOf_(row) {
  var ms = function (v) { return v instanceof Date ? v.getTime() : (Number(v) || 0); };
  return {
    qid: String(row['Clefwork id'] || ''), title: String(row['Title'] || ''), tool: String(row['Tool'] || ''),
    count: Number(row['Questions']) || null, created: ms(row['First saved'] || row['Added']), shared: ms(row['Last shared']),
    code: String(row['Quiz code'] || '').trim(), edit: String(row['Editor address'] || ''), take: String(row['Student address'] || ''),
    pictures: String(row['Pictures'] || ''),
  };
}

// ---------- Classes ----------
// Every class: {id, name, term, year, label, tab, responses}.
function clefworkClasses_() {
  var t = clefworkTab_('Classes', 'classes');
  return clefworkRows_(t).filter(function (r) { return r['Class id']; }).map(function (r) {
    return {
      id: String(r['Class id']), name: String(r['Name'] || ''), term: String(r['Term'] || ''), year: Number(r['Year']) || 0,
      label: String(r['Class'] || ''), tab: String(r['Quizzes tab'] || ''), responses: String(r['Responses tab'] || ''),
      created: r['Created'] instanceof Date ? r['Created'].getTime() : 0,
    };
  });
}
function clefworkFind_(classes, id) {
  for (var i = 0; i < classes.length; i++) if (classes[i].id === String(id)) return classes[i];
  return null;
}

function clefworkListClasses_() {
  var ss = SpreadsheetApp.getActive();
  var out = clefworkClasses_().map(function (c) {
    var sh = ss.getSheetByName(c.tab), rs = ss.getSheetByName(c.responses);
    c.quizzes = sh ? clefworkRows_({ sheet: sh, col: clefworkHeads_(sh) }).map(clefworkQuizOf_).filter(function (q) { return q.code; }) : [];
    c.gid = sh && sh.getSheetId ? sh.getSheetId() : null;
    c.responsesGid = rs && rs.getSheetId ? rs.getSheetId() : null;
    c.results = rs ? Math.max(rs.getLastRow() - 1, 0) : 0;
    return c;
  });
  return { ok: true, classes: out, sheetUrl: ss.getUrl(), version: CLEFWORK_SCRIPT_VERSION };
}

function clefworkAddClass_(req) {
  var name = clefworkClean_(req.name, 60);
  var term = CLEFWORK_TERMS.indexOf(String(req.term)) >= 0 ? String(req.term) : '';
  var year = Math.floor(Number(req.year));
  if (!name) return { ok: false, error: 'no-name' };
  if (!term || !(year >= 2000 && year <= 2200)) return { ok: false, error: 'bad-term' };
  var classes = clefworkClasses_();
  var label = name + ' · ' + term + ' ' + year;
  for (var i = 0; i < classes.length; i++) {
    if (classes[i].label.toLowerCase() === label.toLowerCase()) return { ok: false, error: 'exists', cls: classes[i] };
  }
  var id = clefworkId_();
  var ss = SpreadsheetApp.getActive();
  var tab = clefworkTabName_(ss, label);
  clefworkTab_(tab, 'assignments');
  var resp = clefworkTabName_(ss, label + ' · Responses');
  clefworkTab_(resp, 'responses');
  var t = clefworkTab_('Classes', 'classes');
  var row = {};
  row['Class'] = label; row['Term'] = term; row['Year'] = year; row['Name'] = name;
  row['Quizzes tab'] = tab; row['Responses tab'] = resp; row['Created'] = new Date(); row['Class id'] = id;
  clefworkAppend_(t, row);
  return { ok: true, cls: { id: id, name: name, term: term, year: year, label: label, tab: tab, responses: resp, quizzes: [] }, version: CLEFWORK_SCRIPT_VERSION };
}

// The class again for another term or year: a new class with the same name and the same quizzes,
// whose student links send results to the new class. Responses aren't copied.
function clefworkCopyClass_(req) {
  var from = clefworkFind_(clefworkClasses_(), req.id);
  if (!from) return { ok: false, error: 'no-class' };
  var made = clefworkAddClass_({ name: req.name || from.name, term: req.term, year: req.year });
  if (!made.ok) return made;
  var ss = SpreadsheetApp.getActive();
  var src = ss.getSheetByName(from.tab);
  var to = clefworkTab_(made.cls.tab, 'assignments');
  var copied = 0;
  if (src) {
    clefworkRows_({ sheet: src, col: clefworkHeads_(src) }).map(clefworkQuizOf_).forEach(function (q) {
      if (!q.code || !q.qid) return;
      q.take = clefworkRetarget_(q.take, made.cls.id);
      q.shared = Date.now();
      clefworkPutQuiz_(to, q, {});
      copied++;
    });
  }
  made.cls.copied = copied;
  return made;
}
// A student address that sends results to class `id`.
function clefworkRetarget_(url, id) {
  var s = String(url || '');
  if (!s) return s;
  return /[#&]cls=[A-Za-z0-9]*/.test(s) ? s.replace(/([#&])cls=[A-Za-z0-9]*/, '$1cls=' + id) : s + '&cls=' + id;
}

// ---------- Results ----------
// A student finished a quiz. Their browser sends what their report code says; the report code itself
// is kept too, so Clefwork's grade checker can confirm the score.
function clefworkAddResult_(req) {
  var r = req.result || {};
  var student = clefworkClean_(r.name, 80);
  var quizId = clefworkClean_(r.quizId, 40);
  if (!student || !quizId) return { ok: false, error: 'bad-result' };
  var classes = clefworkClasses_();
  var c = r.cls ? clefworkFind_(classes, r.cls) : null;
  var ss = SpreadsheetApp.getActive();
  var tabName = c ? c.responses : 'One-time · Responses';
  var t = clefworkTab_(tabName, 'responses');
  // The same report sent twice (a page reloaded) is kept once.
  var report = clefworkClean_(r.report, 20000);
  var rows = clefworkRows_(t);
  for (var i = 0; i < rows.length; i++) {
    if (report && String(rows[i]['Report code']) === report) return { ok: true, attempt: Number(rows[i]['Attempt']) || 1, duplicate: true, version: CLEFWORK_SCRIPT_VERSION };
  }
  // Attempt: how many times this student has now sent this quiz to this class.
  var who = student.toLowerCase().replace(/\s+/g, ' ');
  var attempt = 1;
  rows.forEach(function (row) {
    if (String(row['Quiz id']) === quizId && String(row['Student']).toLowerCase().replace(/\s+/g, ' ') === who) attempt++;
  });
  var score = Number(r.score), outOf = Number(r.outOf);
  var row = {};
  row['Quiz'] = clefworkClean_(r.quizTitle, 120) || 'Untitled quiz';
  row['Student'] = student;
  row['Attempt'] = attempt;
  row['Submitted'] = new Date();
  row['Score'] = isFinite(score) ? Math.round(score * 100) / 100 : '';
  row['Out of'] = isFinite(outOf) ? outOf : '';
  row['Percent'] = isFinite(score) && outOf > 0 ? Math.round((score / outOf) * 1000) / 10 : '';
  row['Time taken'] = clefworkClean_(r.time, 20);
  row['Attempt on their device'] = Number(r.deviceAttempt) || '';
  row['Report code'] = report;
  row['Quiz id'] = quizId;
  var at = clefworkAppend_(t, row);
  clefworkLink_(t.sheet, at, t.col['Results link'], 'Open results', clefworkUrl_(r.link));
  // Sorted by quiz, then student, then when.
  var n = t.sheet.getLastRow() - 1;
  if (n > 1 && t.sheet.getRange(2, 1, n, t.sheet.getLastColumn()).sort) {
    t.sheet.getRange(2, 1, n, t.sheet.getLastColumn()).sort([
      { column: t.col['Quiz'], ascending: true }, { column: t.col['Student'], ascending: true }, { column: t.col['Submitted'], ascending: true }]);
  }
  return { ok: true, attempt: attempt, version: CLEFWORK_SCRIPT_VERSION };
}

// ---------- helpers ----------
// The tab called `name` (made if missing) with the columns of CLEFWORK_SPECS[kind]: {sheet, col: heading → column}.
// The All quizzes tab. A Sheet set up by an older script calls it "Quizzes", with its Class column
// added at the far right: it is renamed, and Class moves next to Title.
function clefworkAll_() {
  var ss = SpreadsheetApp.getActive();
  var old = ss.getSheetByName('Quizzes');
  if (old && !ss.getSheetByName(CLEFWORK_ALL)) old.setName(CLEFWORK_ALL);
  var t = clefworkTab_(CLEFWORK_ALL, 'quizzes');
  if (t.col['Class'] && t.col['Class'] !== 2 && t.col['Title'] === 1) {
    t.sheet.moveColumns(t.sheet.getRange(1, t.col['Class']), 2);
    t.col = clefworkHeads_(t.sheet);
  }
  return t;
}

function clefworkTab_(name, kind) {
  var spec = CLEFWORK_SPECS[kind];
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(name);
  var fresh = false;
  if (!sh) {
    // A brand-new Sheet's empty "Sheet1" becomes the first tab rather than staying beside it.
    var only = ss.getSheets();
    if (only.length === 1 && only[0].getLastRow() === 0 && /^Sheet ?1$/i.test(only[0].getName())) { sh = only[0]; sh.setName(name); }
    else sh = ss.insertSheet(name);
    fresh = true;
  }
  var col = clefworkHeads_(sh);
  var last = 0;
  Object.keys(col).forEach(function (k) { last = Math.max(last, col[k]); });
  spec.cols.forEach(function (c) {
    if (col[c]) return;
    last++;
    sh.getRange(1, last).setValue(c);
    col[c] = last;
    if (spec.widths && spec.widths[c]) sh.setColumnWidth(last, spec.widths[c]);
  });
  if (fresh) {
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, last).setFontWeight('bold');
  }
  return { sheet: sh, col: col };
}
function clefworkHeads_(sh) {
  var width = Math.max(sh.getLastColumn(), 1);
  var col = {};
  sh.getRange(1, 1, 1, width).getValues()[0].forEach(function (v, i) { var hd = String(v).trim(); if (hd && !col[hd]) col[hd] = i + 1; });
  return col;
}
// Every row below the headings, as {heading: value}.
function clefworkRows_(t) {
  var sh = t.sheet, n = sh.getLastRow() - 1;
  if (n < 1) return [];
  var width = sh.getLastColumn();
  var names = {};
  Object.keys(t.col).forEach(function (k) { names[t.col[k] - 1] = k; });
  return sh.getRange(2, 1, n, width).getValues().map(function (vals) {
    var o = {};
    vals.forEach(function (v, i) { if (names[i]) o[names[i]] = v; });
    return o;
  });
}
// Add a row of {heading: value} at the end; returns its row number.
function clefworkAppend_(t, obj) {
  var sh = t.sheet, r = sh.getLastRow() + 1, width = Math.max(sh.getLastColumn(), 1);
  var vals = [];
  for (var i = 0; i < width; i++) vals.push('');
  Object.keys(obj).forEach(function (k) {
    if (!t.col[k]) return;
    var v = obj[k];
    vals[t.col[k] - 1] = typeof v === 'string' ? clefworkText_(v, 45000) : v;
  });
  sh.getRange(r, 1, 1, width).setValues([vals]);
  return r;
}
function clefworkLink_(sh, r, c, text, url) {
  if (!c || !url) return;
  var cell = sh.getRange(r, c);
  try { cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(text).setLinkUrl(url).build()); } catch (e) { cell.setValue(url); }
}
// A tab name that is allowed and not taken.
function clefworkTabName_(ss, want) {
  var base = String(want).replace(/[\[\]\*\?\/\\:]/g, '-').slice(0, 90).trim() || 'Class';
  var name = base, n = 2;
  while (ss.getSheetByName(name)) name = base + ' (' + (n++) + ')';
  return name;
}
function clefworkColumn_(sh, c) {
  var n = sh.getLastRow() - 1;
  if (!c || n < 1) return [];
  return sh.getRange(2, c, n, 1).getValues().map(function (r) { return String(r[0]); });
}
function clefworkId_() {
  var a = 'abcdefghijkmnpqrstuvwxyz23456789', s = '';
  for (var i = 0; i < 10; i++) s += a.charAt(Math.floor(Math.random() * a.length));
  return s;
}
// Plain text from a student or teacher: one line, trimmed, no longer than max.
function clefworkClean_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max || 200);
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

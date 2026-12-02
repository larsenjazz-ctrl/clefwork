// Graded results as PDFs: file names, each question's points (adding up to the score, with or
// without a Total points setting), the status each question is given, and that the PDF itself is a
// landscape document with a page for as many questions as it needs. Run with:  node tests/report-pdf.js
// No dependencies; exits non-zero on any failure.
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', 'src') + '/';
const files = ['theory', 'progressions', 'chords', 'figured', 'voicings', 'blockchords', 'cadences', 'keys', 'analysis', 'rhythm', 'rhythmgen', 'melody', 'melodygen', 'sing', 'degrees', 'chordgraph', 'vocab', 'terms', 'library-index', 'pdf', 'reportpdf', 'codec'];
new Function(files.filter((f) => fs.existsSync(SRC + f + '.js')).map((f) => fs.readFileSync(SRC + f + '.js', 'utf8')).join('\n'))();
const MQ = globalThis.MQ;

let fails = 0, passes = 0;
const ok = (cond, label, extra) => { if (cond) passes++; else { fails++; console.log('✗ ' + label + (extra ? '\n    ' + extra : '')); } };
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---------- file names ----------
const day = new Date(2026, 11, 1, 14, 30).getTime();
ok(MQ.reportFileName('Avery Chen', 'Intervals Quiz 3', day) === 'Avery Chen - Intervals Quiz 3 - 2026-12-01.pdf', 'name, assignment and report date',
  MQ.reportFileName('Avery Chen', 'Intervals Quiz 3', day));
ok(MQ.reportFileName('Sam: O/Ortiz?', 'Unit 2 *final*', day) === 'Sam O Ortiz - Unit 2 final - 2026-12-01.pdf', 'characters no file system takes are dropped',
  MQ.reportFileName('Sam: O/Ortiz?', 'Unit 2 *final*', day));
ok(MQ.reportFileName('', '', day) === 'Unnamed student - Quiz - 2026-12-01.pdf', 'a report with no name still gets a file name');
const names = MQ.uniqueNames(['A - Q - 2026-12-01.pdf', 'B - Q - 2026-12-01.pdf', 'a - q - 2026-12-01.pdf']);
ok(names[2] === 'a - q - 2026-12-01 (2).pdf' && names[0] === 'A - Q - 2026-12-01.pdf', 'the same name twice in a batch is numbered', names.join(' | '));

// ---------- points for each question ----------
const roundTrip = (cfg, items, scoring) => {
  const code = MQ.encodeQuiz(cfg);
  return MQ.decodeReport(MQ.encodeReport({ name: 'Test', submittedAt: day, totalSec: 60, partial: true, items, attempt: 1, scoring }, cfg, code));
};
const cfg = MQ.defaultConfig();
const items = [7, 7, 0, 4, 7].map((credit, i) => ({ type: 'place', clef: 'treble', credit, answered: i !== 2, sec: 10 }));
let rep = roundTrip(Object.assign({}, cfg, { canvasPts: 0 }), items, null);
let shares = MQ.reportQuestionPoints(rep);
let st = MQ.reportStats(rep);
ok(near(shares.reduce((s, x) => s + x.earned, 0), st.points) && near(shares.reduce((s, x) => s + x.max, 0), st.n), 'a point a question: the questions add up to the score');
ok(near(shares[3].earned, 4 / 7) && shares[3].max === 1, 'partial credit is its share of the point');
// With Total points of 20 the five questions are worth 4 each, and still add up to the score.
cfg.canvasPts = 20;
rep = roundTrip(cfg, items, { mode: 'percent', outOf: 20, split: 0 });
shares = MQ.reportQuestionPoints(rep);
st = MQ.reportStats(rep);
ok(near(shares[0].max, 4), 'a total of 20 over five questions: 4 points each', String(shares[0].max));
ok(near(shares.reduce((s, x) => s + x.earned, 0), st.points), 'with a total: the questions add up to the score', `${shares.reduce((s, x) => s + x.earned, 0)} vs ${st.points}`);

// ---------- each question's status ----------
const S = MQ.reportItemStatus;
ok(S({ answered: true }, 1, 1) === 'right', 'full marks: correct');
ok(S({ answered: true }, 0.5, 1) === 'part', 'some marks: partly right');
ok(S({ answered: true }, 0, 1) === 'wrong', 'no marks: wrong');
ok(S({ answered: false }, 0, 1) === 'blank', 'nothing written: blank');
ok(S({ answered: true, dropped: true }, 0, 0) === 'dropped', 'a dropped question says so');
ok(S({ answered: false, credited: true }, 1, 1) === 'credited', 'credit given to everyone says so');
ok(S({ type: 'chorale', notes: 4, answered: true, approved: false }, 2, 4) === 'pending', 'four-part writing waits for the teacher');

// ---------- the PDF ----------
const text = (bytes) => Buffer.from(bytes).toString('latin1');
const rows = Array.from({ length: 30 }, (_, i) => ({
  n: i + 1, prompt: `Name the interval in question ${i + 1}, from C♯ up.`, status: i % 3 ? 'right' : 'wrong', earned: i % 3 ? 1 : 0, max: 1,
  pointsText: i % 3 ? '1 of 1 point' : '0 of 1 point  (1 deducted)', answers: [{ label: 'Your choice', value: 'B. Major 3rd', mark: i % 3 ? 'right' : 'wrong' }],
  arts: [], verdict: i % 3 ? 'Correct.' : 'Not quite. The answer is a minor 3rd.', key: '',
}));
const pdf = text(MQ.reportPDF({ name: 'Avery Chen', assignment: 'Intervals', date: 'Dec 1, 2026', duration: '4 min', score: { points: 20, n: 30, pct: 66.7 }, rows }));
ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'), 'a whole PDF file');
ok(/\/MediaBox \[0 0 792 612\]/.test(pdf), 'landscape Letter pages');
const pages = (pdf.match(/\/Type \/Page /g) || []).length;
ok(pages >= 2, 'thirty questions run onto more than one page', String(pages));
ok(pdf.includes(`(Page ${pages} of ${pages})`), 'every page is numbered with the count', String(pages));
ok(pdf.includes('(Avery Chen)') && pdf.includes('(Correct)') && pdf.includes('(Wrong)'), 'the student, and each question’s result');
ok(pdf.includes('(QUESTION AND YOUR ANSWER)') && pdf.includes('(RESULT, POINTS AND THE RIGHT ANSWER)'), 'the two column heads');
ok(pdf.includes('/Title (Avery Chen - Intervals)'), 'the document title names the student and the assignment');
const empty = text(MQ.reportPDF({ name: '', assignment: 'Q', rows: [] }));
ok(empty.includes('(Unnamed student)') && (empty.match(/\/Type \/Page /g) || []).length === 1, 'an empty report still makes a page');

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);

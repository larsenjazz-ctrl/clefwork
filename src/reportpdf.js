/* Clefwork — graded results as PDFs for students. One landscape page (or more) per report, in two
   columns: on the left each question and what the student answered, on the right whether it was
   right, the points it earned and lost, and the right answer. The app builds the model (it has the
   question cards to draw); this file lays it out, names the files, and is plain enough to test. */
(function (root) {
  'use strict';
  const MQ = (root.MQ = root.MQ || {});

  // The standard PDF fonts are WinAnsi: anything else the app writes is spelled out or dropped.
  const SWAP = [
    [/[​-‍﻿]/g, ''], [/✓/g, ''], [/[✗✘]/g, ''], [/◐/g, ''], [/⚠/g, '!'], [/→/g, '->'], [/←/g, '<-'],
    [/𝄪/g, 'x'], [/𝄫/g, '♭♭'], [/−/g, '-'], [/≤/g, '<='], [/≥/g, '>='], [/[   ]/g, ' '],
  ];
  const clean = (s) => SWAP.reduce((t, [re, to]) => t.replace(re, to), String(s == null ? '' : s)).replace(/\s+/g, ' ').trim();

  const two = (n) => String(n).padStart(2, '0');
  const isoDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
  const pts = (p) => (Math.abs(p - Math.round(p)) < 0.005 ? String(Math.round(p)) : (Math.round(p * 100) / 100).toString());

  // "Avery Chen - Intervals Quiz 3 - 2026-12-01.pdf": the student's name as the report gives it,
  // the assignment, and the day the report was made. Characters no file system takes are dropped.
  function reportFileName(name, assignment, submittedAt) {
    const part = (s, fallback) => {
      const t = String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
      return (t || fallback).slice(0, 80).trim();
    };
    return `${part(name, 'Unnamed student')} - ${part(assignment, 'Quiz')} - ${isoDate(submittedAt)}.pdf`;
  }
  // The same name twice in one batch (two attempts, say) gets " (2)", " (3)" …
  function uniqueNames(names) {
    const seen = new Map();
    return names.map((n) => {
      const key = n.toLowerCase();
      const k = (seen.get(key) || 0) + 1;
      seen.set(key, k);
      return k === 1 ? n : n.replace(/\.pdf$/i, '') + ` (${k}).pdf`;
    });
  }

  // How one question turned out, as the PDF labels it, with its colour.
  const STATUS = {
    right: { label: 'Correct', rgb: [0.075, 0.478, 0.294] },
    part: { label: 'Partly right', rgb: [0.72, 0.45, 0.02] },
    wrong: { label: 'Wrong', rgb: [0.749, 0.192, 0.224] },
    blank: { label: 'Left blank', rgb: [0.749, 0.192, 0.224] },
    dropped: { label: 'Dropped - not counted', rgb: [0.45, 0.45, 0.45] },
    credited: { label: 'Credit given to everyone', rgb: [0.075, 0.478, 0.294] },
    pending: { label: 'Suggested - awaiting approval', rgb: [0.72, 0.45, 0.02] },
    recorded: { label: 'Recorded', rgb: [0.075, 0.478, 0.294] },
    unrecorded: { label: 'Not ticked as recorded', rgb: [0.45, 0.45, 0.45] },
  };
  // One report item → its status key, from what the report says (not from redrawing the question).
  function itemStatus(it, earned, max) {
    if (it.dropped) return 'dropped';
    if (it.credited) return 'credited';
    if (it.type === 'sing') return it.credit === 7 ? 'recorded' : 'unrecorded';
    if (!it.answered) return 'blank';
    if (it.type === 'chorale' && it.notes != null && !it.approved) return 'pending';
    if (max > 0 && earned >= max - 1e-9) return 'right';
    if (earned > 0) return 'part';
    return 'wrong';
  }

  // Each question's share of the score, in the same units as the total on the report: with a
  // Total points setting the raw points are scaled to it, so the column adds up to the score.
  function questionPoints(rep) {
    const sc = rep.scoring || null;
    const raw = rep.items.map((it) => MQ.itemScore(it, sc));
    const max = raw.reduce((s, x) => s + x.max, 0);
    const k = sc && sc.mode === 'percent' && max ? sc.outOf / max : 1;
    return raw.map((x) => ({ earned: x.pts * k, max: x.max * k }));
  }

  // ---------- layout ----------
  const PAGE = { width: 792, height: 612 };           // US Letter, landscape
  const M = 36;                                       // half-inch margins
  const GUTTER = 22;
  const LEFT_SHARE = 0.56;                            // the question and answer get a little more room
  const NUM_W = 24;                                   // the question number, before its text

  function setRGB(doc, rgb) { return doc.op(`${rgb.map((v) => (Math.round(v * 1000) / 1000)).join(' ')} rg ${rgb.map((v) => (Math.round(v * 1000) / 1000)).join(' ')} RG`); }

  // model: { name, assignment, date, duration, score: {points, n, pct}, note, rows: [{ n, prompt,
  //   status, earned, max, answers: [{label, value, mark}], arts: [{svg, wIn, hIn, paint}], verdict, key }] }
  function reportPDF(model) {
    const doc = MQ.pdfDoc({ width: PAGE.width, height: PAGE.height, title: `${clean(model.name)} - ${clean(model.assignment)}` });
    const W = PAGE.width, H = PAGE.height;
    const inner = W - 2 * M;
    const leftW = Math.round((inner - GUTTER) * LEFT_SHARE);
    const rightX = M + leftW + GUTTER, rightW = W - M - rightX;
    const bottom = H - M - 16;                         // room for the footer
    const T = (s, x, y, size, font) => MQ.pdfText(doc, clean(s), x, y, size, font || 'F1');
    const wrap = (s, w, size, font) => MQ.pdfWrap(clean(s), w, size, font || 'F1');
    let y = M, pageNo = 0;

    // ---------- the header: on the first page in full, on later ones a line ----------
    function header(first) {
      if (first) {
        y = M + 20;
        T(model.name || 'Unnamed student', M, y, 22, 'F2');
        const sub = [model.assignment, model.date ? 'Report made ' + model.date : '', model.duration ? 'Time ' + model.duration : ''].filter(Boolean).join('   ·   ');
        y += 18;
        T(sub, M, y, 11, 'F1');
        if (model.score) {
          const big = `${pts(model.score.points)} / ${pts(model.score.n)}`;
          const bw = MQ.pdfTextWidth(big, 26, 'F2');
          T(big, W - M - bw, M + 22, 26, 'F2');
          const lost = Math.max(0, model.score.n - model.score.points);
          const small = `${Math.round(model.score.pct)}%   ·   ${pts(lost)} point${Math.abs(lost - 1) < 1e-9 ? '' : 's'} deducted`;
          T(small, W - M - MQ.pdfTextWidth(clean(small), 10.5, 'F1'), M + 38, 10.5, 'F1');
        } else if (model.scoreText) {
          const st = clean(model.scoreText);
          T(st, W - M - MQ.pdfTextWidth(st, 16, 'F2'), M + 22, 16, 'F2');
        }
        y += 9;
        if (model.note) {
          doc.gray(0.35);
          wrap(model.note, inner, 9.5).forEach((ln) => { y += 12; T(ln, M, y, 9.5, 'F3'); });
          doc.gray(0);
          y += 4;
        }
      } else {
        y = M + 12;
        T(`${model.name || 'Unnamed student'}  ·  ${model.assignment}`, M, y, 10.5, 'F2');
        y += 4;
      }
      doc.gray(0).line(M, y + 2, W - M, y + 2, 1.2);
      y += 18;
      // The two column heads.
      doc.gray(0.35);
      T('QUESTION AND YOUR ANSWER', M, y, 8.5, 'F5');
      T('RESULT, POINTS AND THE RIGHT ANSWER', rightX, y, 8.5, 'F5');
      doc.gray(0);
      y += 6;
      doc.gray(0.6).line(M, y, W - M, y, 0.5).gray(0);
      y += 4;
    }
    function newPage() { doc.addPage(); pageNo++; header(pageNo === 1); }

    // ---------- one question: measure, then draw ----------
    function measureRow(r) {
      const prompt = wrap(r.prompt || '', leftW - NUM_W, 11, 'F1');
      const answers = (r.answers || []).map((a) => wrap(`${a.label ? a.label + ': ' : ''}${a.value || '(blank)'}`, leftW - NUM_W - 12, 10, 'F1'));
      const arts = (r.arts || []).map((a) => {
        const w0 = a.wIn * 72, h0 = a.hIn * 72;
        // Staves at about an inch, as they print on a quiz; a grand staff gets more.
        const k = Math.min(1, (leftW - NUM_W) / w0, (h0 > 150 ? 130 : 80) / h0);
        return { a, w: w0 * k, h: h0 * k };
      });
      const right = [];
      if (r.pointsText) right.push({ lines: wrap(r.pointsText, rightW, 10.5, 'F2'), size: 10.5, font: 'F2', lead: 13.5 });
      if (r.verdict) right.push({ lines: wrap(r.verdict, rightW, 10, 'F1'), size: 10, font: 'F1', lead: 12.5 });
      if (r.key) right.push({ lines: wrap('Right answer: ' + r.key, rightW, 10, 'F1'), size: 10, font: 'F1', lead: 12.5 });
      // The same steps drawRow takes down the left column.
      const leftH = 8 + prompt.length * 14 + (answers.length ? 4 : 0) + answers.reduce((s, l) => s + l.length * 12.5, 0) + 6 + arts.reduce((s, x) => s + x.h + 6, 0);
      const rightH = 20 + right.reduce((s, b) => s + b.lines.length * b.lead + 4, 0);
      return { prompt, answers, arts, right, h: Math.max(leftH, rightH) + 8 };
    }
    // A question too tall for a page has its pictures shrunk until it fits on one.
    function fitRow(m, room) {
      if (m.h <= room || !m.arts.length) return m;
      const artH = m.arts.reduce((s, x) => s + x.h, 0);
      const k = Math.max(0.25, (artH - (m.h - room)) / artH);
      m.arts.forEach((x) => { x.w *= k; x.h *= k; });
      m.h -= artH * (1 - k);
      return m;
    }
    function drawRow(r, m) {
      const top = y;
      // Left: the question, what the student typed or chose, and their notes on the staff.
      let ly = top + 11;
      T(`${r.n}.`, M, ly, 11, 'F2');
      m.prompt.forEach((ln, i) => { T(ln, M + NUM_W, ly + i * 14, 11, 'F1'); });
      ly += m.prompt.length * 14 - 3;
      if (m.answers.length) ly += 4;
      (r.answers || []).forEach((a, i) => {
        const rgb = a.mark === 'right' ? STATUS.right.rgb : a.mark === 'wrong' ? STATUS.wrong.rgb : null;
        if (rgb) setRGB(doc, rgb);
        m.answers[i].forEach((ln, j) => { ly += 12.5; T(ln, M + NUM_W + 12, ly, 10, 'F1'); if (j === 0 && rgb) { doc.rect(M + NUM_W + 2, ly - 6.5, 5, 5); doc.fill(); } });
        if (rgb) doc.gray(0);
      });
      ly += 6;
      m.arts.forEach((x) => {
        MQ.drawSVG(doc, x.a.svg, { x: M + NUM_W, y: ly, w: x.w, h: x.h }, x.a.paint ? { paint: x.a.paint, skip: x.a.skip } : null);
        ly += x.h + 6;
      });
      // Right: the result in its colour, the points, then what was wrong and the right answer.
      const st = STATUS[r.status] || STATUS.wrong;
      const label = st.label;
      const lw = MQ.pdfTextWidth(label, 10, 'F5') + 14;
      doc.save();
      setRGB(doc, st.rgb);
      doc.rect(rightX, top + 1, lw, 15).fill();
      doc.op('1 g');
      T(label, rightX + 7, top + 12, 10, 'F5');
      doc.restore();
      let ry = top + 16;
      m.right.forEach((b) => {
        b.lines.forEach((ln) => { ry += b.lead; T(ln, rightX, ry, b.size, b.font); });
        ry += 4;
      });
      y = top + m.h;
      doc.gray(0.82).line(M, y - 5, W - M, y - 5, 0.5).gray(0);
    }

    newPage();
    const room = bottom - (M + 70);
    (model.rows || []).forEach((r) => {
      const m = fitRow(measureRow(r), room);
      if (y + m.h > bottom && y > M + 90) newPage();
      drawRow(r, m);
    });
    if (!(model.rows || []).length) T('No questions in this report.', M, y + 14, 11, 'F3');

    // ---------- footers, now the page count is known ----------
    for (let i = 0; i < doc.pageCount; i++) {
      doc.usePage(i);
      doc.gray(0.4);
      T(`${model.name || 'Unnamed student'}  ·  ${model.assignment}${model.date ? '  ·  ' + model.date : ''}`, M, H - M + 4, 8.5, 'F4');
      const pg = `Page ${i + 1} of ${doc.pageCount}`;
      T(pg, W - M - MQ.pdfTextWidth(pg, 8.5, 'F4'), H - M + 4, 8.5, 'F4');
      doc.gray(0);
    }
    return doc.bytes();
  }

  Object.assign(MQ, { reportPDF, reportFileName, uniqueNames, reportItemStatus: itemStatus, reportQuestionPoints: questionPoints, reportPDFText: clean, REPORT_STATUS: STATUS });
})(typeof window !== 'undefined' ? window : globalThis);

'use strict';
/* Results and certificates: assessments per course, the marks sheet, finishing a course and the certificate. */
const express = require('express');
const db = require('../../db');
const util = require('../../util');
const results = require('../../results');
const students = require('../../students');
const security = require('../../security');
const { logActivity } = require('./applications');

const { clean, toInt } = util;
const scoreOf = v => {
  const t = String(v == null ? '' : v).trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : undefined; // undefined: not a number
};

module.exports = need => {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const courses = await db.all(`SELECT c.id, c.name,
        (SELECT COUNT(*) FROM assessments a WHERE a.course = c.name) AS assessments,
        (SELECT COALESCE(SUM(a.weight),0) FROM assessments a WHERE a.course = c.name AND a.kind = 'practical') AS practical_w,
        (SELECT COALESCE(SUM(a.weight),0) FROM assessments a WHERE a.course = c.name) AS all_w,
        (SELECT COUNT(*) FROM students s WHERE s.course = c.name AND s.status = 'active') AS active,
        (SELECT COUNT(*) FROM students s WHERE s.course = c.name AND s.certificate_no IS NOT NULL) AS certified
      FROM courses c ORDER BY c.sort_order, c.name`);
    const recent = await db.all("SELECT id, name, admission_no, course, certificate_no, completed_on, final_grade FROM students WHERE certificate_no IS NOT NULL ORDER BY completed_on DESC, id DESC LIMIT 8");
    res.render('results', { title: 'Results and certificates', active: 'results', courses, recent, PASS: results.PASS, grades: results.grades });
  });

  async function loadCourse(req, res, next) {
    const c = await db.one('SELECT id, name FROM courses WHERE id = ?', toInt(req.params.courseId));
    if (!c) return res.status(404).render('error', { title: 'Not found', message: 'That course does not exist.' });
    req.course = c;
    next();
  }

  // The marks sheet for one course
  router.get('/course/:courseId', loadCourse, async (req, res) => {
    const c = req.course;
    const intake = clean(req.query.intake, 120);
    const list = await results.assessmentsFor(c.name);
    const studs = await db.all(`SELECT * FROM students WHERE course = ? AND status IN ('active', 'completed') ${intake ? 'AND intake = ?' : ''} ORDER BY status, name`, ...(intake ? [c.name, intake] : [c.name]));
    const marks = studs.length ? await db.all(`SELECT m.student_id, m.assessment_id, m.score FROM marks m JOIN assessments a ON a.id = m.assessment_id WHERE a.course = ? AND m.student_id IN (${studs.map(() => '?').join(',')})`, c.name, ...studs.map(s => s.id)) : [];
    const by = {};
    for (const m of marks) (by[m.student_id] = by[m.student_id] || {})[m.assessment_id] = Number(m.score);
    const rows = studs.map(s => ({ s, scores: by[s.id] || {}, r: results.compute(list, by[s.id] || {}) }));
    const intakes = (await db.all('SELECT DISTINCT intake FROM students WHERE course = ? AND intake IS NOT NULL ORDER BY intake', c.name)).map(r => r.intake);
    res.render('results-course', { title: 'Results: ' + c.name, active: 'results', c, list, rows, intake, intakes, PASS: results.PASS });
  });

  router.post('/course/:courseId/assessments', loadCourse, async (req, res) => {
    const back = '/admin/results/course/' + req.course.id;
    const name = clean(req.body.name, 120);
    if (!name) { req.flash('Give the assessment a name, for example "Practical project 1".', 'warn'); return res.redirect(back); }
    if (await db.val('SELECT COUNT(*) FROM assessments WHERE course = ?', req.course.name) >= 30) { req.flash('A course can have up to 30 assessments.', 'warn'); return res.redirect(back); }
    await db.run('INSERT INTO assessments (course, name, kind, max_score, weight, sort_order) VALUES (?, ?, ?, ?, ?, ?)', req.course.name, name,
      req.body.kind === 'theory' ? 'theory' : 'practical', Math.min(1000, Math.max(1, toInt(req.body.max_score) || 100)), Math.min(100, Math.max(1, toInt(req.body.weight) || 10)), toInt(req.body.sort_order) || 99);
    req.flash(name + ' added.');
    res.redirect(back);
  });

  router.post('/assessments/:id', async (req, res) => {
    const a = await db.one('SELECT a.*, c.id AS course_id FROM assessments a LEFT JOIN courses c ON c.name = a.course WHERE a.id = ?', toInt(req.params.id));
    if (!a) return res.redirect('/admin/results');
    const back = '/admin/results/course/' + a.course_id;
    if (req.body.delete === '1') {
      await db.run('DELETE FROM assessments WHERE id = ?', a.id);
      await security.audit(req, 'results.assessment-deleted', `${a.course}: ${a.name}`);
      req.flash(a.name + ' removed, with its marks.');
      return res.redirect(back);
    }
    await db.run('UPDATE assessments SET name = ?, kind = ?, max_score = ?, weight = ?, sort_order = ? WHERE id = ?', clean(req.body.name, 120) || a.name,
      req.body.kind === 'theory' ? 'theory' : 'practical', Math.min(1000, Math.max(1, toInt(req.body.max_score) || a.max_score)), Math.min(100, Math.max(1, toInt(req.body.weight) || a.weight)), toInt(req.body.sort_order) || a.sort_order, a.id);
    req.flash('Saved.');
    res.redirect(back);
  });

  // Saves the whole marks sheet. Fields are named m_<student>_<assessment>; an empty box removes the mark.
  router.post('/course/:courseId/marks', loadCourse, async (req, res) => {
    const c = req.course;
    const back = '/admin/results/course/' + c.id + (req.body.intake ? '?intake=' + encodeURIComponent(req.body.intake) : '');
    const list = await results.assessmentsFor(c.name);
    const byId = Object.fromEntries(list.map(a => [a.id, a]));
    const ids = new Set((await db.all("SELECT id FROM students WHERE course = ? AND status IN ('active', 'completed') AND certificate_no IS NULL", c.name)).map(r => r.id));
    const bad = [];
    let changed = 0;
    await db.tx(async q => {
      for (const [k, v] of Object.entries(req.body)) {
        const m = /^m_(\d+)_(\d+)$/.exec(k);
        if (!m) continue;
        const sid = Number(m[1]), a = byId[m[2]];
        if (!ids.has(sid) || !a) continue; // only this course's students, and not after the certificate
        const sc = scoreOf(v);
        if (sc === undefined || (sc != null && sc > a.max_score)) { bad.push(a.name); continue; }
        if (sc == null) {
          changed += (await q.query('DELETE FROM marks WHERE assessment_id = ? AND student_id = ?', [a.id, sid])).rowCount;
        } else {
          await q.run(`INSERT INTO marks (assessment_id, student_id, score, entered_by) VALUES (?, ?, ?, ?)
            ON CONFLICT (assessment_id, student_id) DO UPDATE SET score = EXCLUDED.score, entered_by = EXCLUDED.entered_by, updated_at = now()
            WHERE marks.score IS DISTINCT FROM EXCLUDED.score`, a.id, sid, sc, req.user.id);
          changed++;
        }
      }
    });
    await security.audit(req, 'results.marks-saved', c.name);
    req.flash(bad.length ? `Saved, except ${bad.length} mark${bad.length === 1 ? '' : 's'} that were not numbers or were above the maximum (${[...new Set(bad)].join(', ')}).` : 'Marks saved.', bad.length ? 'warn' : 'ok');
    res.redirect(back);
  });

  /* ---------- Finishing a course ---------- */

  async function loadStudent(req, res, next) {
    const st = await db.one('SELECT * FROM students WHERE id = ?', toInt(req.params.id));
    if (!st) return res.status(404).render('error', { title: 'Not found', message: 'That student does not exist.' });
    req.st = st;
    next();
  }

  router.post('/student/:id/complete', need('students.edit'), loadStudent, async (req, res) => {
    const st = req.st;
    const back = '/admin/students/' + st.id + '#results';
    if (st.certificate_no) { req.flash('This student already has certificate ' + st.certificate_no + '.', 'warn'); return res.redirect(back); }
    const fees = await students.feeSummary(st);
    const r = await results.forStudent(st);
    const block = results.blockers(st, fees, r);
    const feeBlock = fees.total == null || fees.balance > 0;
    // fees must always be cleared; an administrator may override only the results part
    const override = !feeBlock && block.length && req.body.override === '1' && req.user.role === 'admin';
    if (block.length && !override) { req.flash('Not yet: ' + block.join(' '), 'warn'); return res.redirect(back); }
    const no = await db.tx(async q => {
      await q.query('SELECT pg_advisory_xact_lock(74520263)');
      const n = await results.nextCertificateNo(q);
      const done = await q.run("UPDATE students SET status = 'completed', completed_on = ?, certificate_no = ?, final_score = ?, final_grade = ?, updated_at = now() WHERE id = ? AND certificate_no IS NULL",
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date()), n, r.pct, r.grade || (override ? 'Completed' : null), st.id);
      return done ? n : null;
    });
    if (!no) { req.flash('Someone else issued this certificate a moment ago.', 'warn'); return res.redirect(back); }
    await logActivity('student', st.id, req.user.id, 'status', { body: `Completed the course. Certificate ${no}${r.grade ? ', ' + r.grade + ' (' + r.pct + '%)' : ''}${override ? '. Issued by an administrator without complete results.' : ''}` });
    await security.audit(req, 'student.certificate', `${st.admission_no}: ${no}${override ? ' (results overridden)' : ''}`);
    req.flash(`${st.name} has completed the course. Certificate ${no} is ready to print.`);
    res.redirect(back);
  });

  router.get('/student/:id/certificate', loadStudent, async (req, res) => {
    if (!req.st.certificate_no) { req.flash('No certificate has been issued yet.', 'warn'); return res.redirect('/admin/students/' + req.st.id + '#results'); }
    const course = await db.one('SELECT * FROM courses WHERE name = ?', req.st.course);
    res.render('certificate', { title: 'Certificate ' + req.st.certificate_no, active: 'students', st: req.st, course, back: '/admin/students/' + req.st.id + '#results', layout: 'admin' });
  });

  return router;
};

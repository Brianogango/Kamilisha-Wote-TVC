'use strict';
/* Results: what is assessed in each course, each student's marks, the final mark and grade,
   and the rules for finishing a course and getting a certificate. */
const db = require('./db');
const settings = require('./settings');

const PASS = 50;
const grades = [[80, 'Distinction'], [65, 'Credit'], [PASS, 'Pass']];
const gradeFor = pct => (pct == null ? null : (grades.find(([min]) => pct >= min) || [0, 'Not yet passed'])[1]);

const assessmentsFor = course => db.all('SELECT * FROM assessments WHERE course = ? ORDER BY sort_order, id', course);

/**
 * Works out a final mark from a list of assessments and a map of assessment id to score.
 * Each assessment counts by its weight. Returns the mark so far, and whether every assessment has a score.
 */
function compute(assessments, scores) {
  let got = 0, weights = 0, practicalW = 0, allW = 0;
  for (const a of assessments) {
    allW += a.weight;
    if (a.kind === 'practical') practicalW += a.weight;
    const sc = scores[a.id];
    if (sc == null) continue;
    got += Math.min(1, Number(sc) / a.max_score) * a.weight;
    weights += a.weight;
  }
  const complete = assessments.length > 0 && weights === allW;
  const pct = weights ? Math.round((got / weights) * 1000) / 10 : null;
  return { pct, complete, grade: complete ? gradeFor(pct) : null, passed: complete && pct >= PASS, practicalShare: allW ? Math.round((practicalW / allW) * 100) : 0, entered: assessments.filter(a => scores[a.id] != null).length };
}

/** One student's results, with each assessment and its score. */
async function forStudent(st) {
  const list = await assessmentsFor(st.course);
  const rows = await db.all('SELECT assessment_id, score FROM marks WHERE student_id = ?', st.id);
  const scores = Object.fromEntries(rows.map(r => [r.assessment_id, Number(r.score)]));
  return { items: list.map(a => ({ ...a, score: scores[a.id] ?? null })), ...compute(list, scores) };
}

/**
 * What stands between a student and their certificate. Fees must be fully paid (school rule);
 * results must be complete and passed unless an administrator overrides that part.
 */
function blockers(st, fees, res) {
  const out = [];
  if (fees.total == null) out.push('The course fee is not set on this student.');
  else if (fees.balance > 0) out.push(`Fees are not cleared: ${fees.balance.toLocaleString('en-KE')} still owed.`);
  if (!res.items.length) out.push('No assessments are set up for ' + st.course + '.');
  else if (!res.complete) out.push(`Marks are missing: ${res.entered} of ${res.items.length} entered.`);
  else if (!res.passed) out.push(`The final mark (${res.pct}%) is below the pass mark of ${PASS}%.`);
  return out;
}

/** Next certificate number, like KW/CERT/2027/0001. Pass the transaction so two at once cannot share a number. */
async function nextCertificateNo(q) {
  const year = new Date().getFullYear();
  const prefix = ((await settings.get('admission_prefix', q)) || 'KW').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KW';
  const like = `${prefix}/CERT/${year}/%`;
  const last = await q.one('SELECT certificate_no FROM students WHERE upper(certificate_no) LIKE ? ORDER BY certificate_no DESC LIMIT 1', like);
  const n = last ? parseInt(last.certificate_no.split('/').pop(), 10) + 1 : 1;
  return `${prefix}/CERT/${year}/${String(n).padStart(4, '0')}`;
}

module.exports = { PASS, grades, gradeFor, assessmentsFor, compute, forStudent, blockers, nextCertificateNo };

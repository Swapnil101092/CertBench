const express = require('express');
const db = require('../db');
const bcrypt = require('bcryptjs');
const { requireAdmin, isAdminUser, adminEmailList, adminEmailsActive, countActiveUsers, ACTIVE_WINDOW_MINUTES } = require('../auth');
const V = require('../validation');
const { parseCsv, toQuestionRows } = require('../csv');
const settings = require('../settings');
const reviews = require('../reviews');
const photos = require('../photos');
const Sections = require('../sections');
const Audience = require('../audience');
const { autoUsername } = require('../auto-username');
const Plans = require('../plans');
const Access = require('../access');

const router = express.Router();
router.use(requireAdmin);          // every route below needs a logged-in admin (checked in the database each time)

const SET_COUNT = 5;
const MAX_IMAGE_BYTES = 1024 * 1024;   // per question image, after the admin page has resized it
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

async function audit(req, action, detail){
  (await db.prepare('INSERT INTO admin_audit (user_id, username, action, detail) VALUES (?, ?, ?, ?)')
    .run(req.adminUser.id, req.adminUser.username, action, String(detail || '').slice(0, 300)));
}
function toId(v){
  const n = Number(v);
  return db.validId(n) ? n : null;
}
function fail(res, status, error, extra){
  return res.status(status).json(Object.assign({ error }, extra || {}));
}

// ---------------------------------------------------------------- certificates (exams)

async function describeExams(onlyId){
  const exams = onlyId
    ? (await db.prepare('SELECT * FROM exams WHERE id = ?').all(onlyId))
    : (await db.prepare('SELECT * FROM exams ORDER BY id').all());
  const setRows = (await db.prepare('SELECT exam_id, set_number, COUNT(*) AS c FROM questions WHERE active = 1 GROUP BY exam_id, set_number').all());
  const paidRows = (await db.prepare("SELECT exam_id, COUNT(*) AS c FROM enrollments WHERE status = 'paid' AND amount_paise > 0 GROUP BY exam_id").all());
  const attemptRows = (await db.prepare('SELECT exam_id, COUNT(*) AS c FROM attempts WHERE finished_at IS NOT NULL GROUP BY exam_id').all());
  const sectionRows = (await db.prepare('SELECT exam_id, set_number, section, COUNT(*) AS c FROM questions WHERE active = 1 GROUP BY exam_id, set_number, section').all());
  return exams.map(e => {
    const sections = Sections.parse(e.sections);
    // Per section, how many questions each set has (questions with a missing/unknown section count
    // towards the last section, which is where students see them).
    const sectionCounts = sections && sections.map(s => ({ name: s.name, sets: Array(SET_COUNT).fill(0) }));
    if(sections){
      for(const r of sectionRows){
        if(r.exam_id !== e.id || r.set_number < 1 || r.set_number > SET_COUNT) continue;
        let i = sections.findIndex(s => s.name === r.section);
        if(i === -1) i = sections.length - 1;
        sectionCounts[i].sets[r.set_number - 1] += r.c;
      }
    }
    const setCounts = Array.from({ length: SET_COUNT }, (_, i) => {
      const r = setRows.find(x => x.exam_id === e.id && x.set_number === i + 1);
      return r ? r.c : 0;
    });
    const paid = paidRows.find(x => x.exam_id === e.id);
    const att = attemptRows.find(x => x.exam_id === e.id);
    return {
      id: e.id, slug: e.slug, name: e.name, description: e.description,
      shortLabel: e.short_label, color: e.color, audience: e.audience,
      durationMinutes: e.duration_minutes, passPct: e.pass_pct,
      priceInr: e.price_inr_paise / 100,
      active: !!e.active, source: e.source, setsUnlocked: !!e.sets_unlocked,
      sections, sectionCounts,
      setCounts, totalQuestions: setCounts.reduce((a, b) => a + b, 0),
      paidEnrollments: paid ? paid.c : 0, attempts: att ? att.c : 0
    };
  });
}

async function validateExam(body, creating){
  const errors = {};
  const v = {};
  const b = body || {};
  const str = (x) => (typeof x === 'string' ? x.trim() : '');

  if(creating){
    const slug = str(b.slug).toLowerCase();
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 2 || slug.length > 40){
      errors.slug = 'Use 2-40 lowercase letters, numbers and single hyphens (e.g. "azure-ai-900").';
    } else if((await db.prepare('SELECT 1 FROM exams WHERE slug = ?').get(slug))){
      errors.slug = 'That short name is already used by another certificate.';
    } else v.slug = slug;
  }
  const name = str(b.name);
  if(name.length < 3 || name.length > 80 || CONTROL_RE.test(name)) errors.name = 'Name must be 3-80 characters.';
  else v.name = name;

  const description = str(b.description);
  if(description.length < 10 || description.length > 300 || CONTROL_RE.test(description)) errors.description = 'Description must be 10-300 characters.';
  else v.description = description;

  const shortLabel = str(b.shortLabel);
  if(!/^[A-Za-z0-9+#.]{1,4}$/.test(shortLabel)) errors.shortLabel = 'Badge text must be 1-4 letters/numbers (it has to fit a small badge), e.g. "AZ".';
  else v.short_label = shortLabel;

  const color = str(b.color);
  if(!/^#[0-9a-fA-F]{6}$/.test(color)) errors.color = 'Pick a colour like #22c9a3.';
  else v.color = color.toLowerCase();

  // With sections, each section has its own time limit and the total is their sum.
  const sec = Sections.validate(b.sections);
  if(sec.error) errors.sections = sec.error;
  else v.sections = sec.value;
  if(v.sections) v.duration_minutes = Sections.totalMinutes(v.sections);
  else {
    const dur = b.durationMinutes;
    if(!Number.isInteger(dur) || dur < 5 || dur > 300) errors.durationMinutes = 'Time limit must be a whole number of minutes, 5-300.';
    else v.duration_minutes = dur;
  }

  const pass = b.passPct;
  if(!Number.isInteger(pass) || pass < 1 || pass > 100) errors.passPct = 'Pass mark must be a whole number, 1-100.';
  else v.pass_pct = pass;

  // Who it's for. Left out on an edit = unchanged; on a new certificate = IT Professionals.
  if(b.audience !== undefined){
    if(!Audience.isAudience(b.audience)) errors.audience = 'Choose Students or IT Professionals.';
    else v.audience = b.audience;
  }

  // Every practice set open from the start (no need to pass the one before). Left out = unchanged / off.
  if(b.setsUnlocked !== undefined){
    if(typeof b.setsUnlocked !== 'boolean') errors.setsUnlocked = 'Choose whether all sets are open.';
    else v.sets_unlocked = b.setsUnlocked ? 1 : 0;
  }

  const price = b.priceInr;
  if(typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 100000 || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6){
    errors.priceInr = 'Price must be 0 (free) up to 100000, with at most 2 decimals.';
  } else v.price_inr_paise = Math.round(price * 100);

  return { errors, values: v };
}

router.get('/exams', async (req, res) => {
  res.json({ exams: (await describeExams()), allFree: (await settings.allFree()), allSetsOpen: (await settings.allSetsOpen()) });
});

router.get('/exams/:id', async (req, res) => {
  const id = toId(req.params.id);
  const list = id ? (await describeExams(id)) : [];
  if(!list.length) return fail(res, 404, 'Certificate not found.');
  res.json({ exam: list[0] });
});

router.post('/exams', async (req, res) => {
  const { errors, values } = (await validateExam(req.body, true));
  if(Object.keys(errors).length) return fail(res, 400, 'Please fix the highlighted fields.', { fields: errors });
  // New certificates start hidden ("draft") until they have questions and you publish them.
  const info = (await db.prepare(`
    INSERT INTO exams (slug, name, description, duration_minutes, pass_pct, color, short_label, price_inr_paise, sections, audience, sets_unlocked, active, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'admin') RETURNING id
  `).run(values.slug, values.name, values.description, values.duration_minutes, values.pass_pct, values.color, values.short_label, values.price_inr_paise,
    values.sections ? JSON.stringify(values.sections) : null, values.audience || 'professional', values.sets_unlocked || 0));
  (await audit(req, 'exam.create', `${values.slug} ("${values.name}")`));
  res.status(201).json({ exam: (await describeExams(info.lastInsertRowid))[0] });
});

router.put('/exams/:id', async (req, res) => {
  const id = toId(req.params.id);
  const exam = id && (await db.prepare('SELECT * FROM exams WHERE id = ?').get(id));
  if(!exam) return fail(res, 404, 'Certificate not found.');
  if(req.body && req.body.slug !== undefined && String(req.body.slug).toLowerCase() !== exam.slug){
    return fail(res, 400, 'The short name (slug) cannot be changed after a certificate is created.', { fields: { slug: 'Cannot be changed.' } });
  }
  const { errors, values } = (await validateExam(req.body, false));
  if(Object.keys(errors).length) return fail(res, 400, 'Please fix the highlighted fields.', { fields: errors });
  // A section renamed in place (same position, old name no longer used) takes its questions with it.
  const before = Sections.parse(exam.sections) || [];
  const after = values.sections || [];
  const renames = before.map((s, i) => after[i] && after[i].name !== s.name && !after.some(a => a.name === s.name) ? [s.name, after[i].name] : null).filter(Boolean);
  await db.transaction(async () => {
    (await db.prepare(`
      UPDATE exams SET name = ?, description = ?, duration_minutes = ?, pass_pct = ?, color = ?, short_label = ?, price_inr_paise = ?, sections = ?, audience = ?,
                       sets_unlocked = ?, source = 'admin'
      WHERE id = ?
    `).run(values.name, values.description, values.duration_minutes, values.pass_pct, values.color, values.short_label, values.price_inr_paise,
      values.sections ? JSON.stringify(values.sections) : null, values.audience || exam.audience,
      values.sets_unlocked !== undefined ? values.sets_unlocked : exam.sets_unlocked, id));
    for(const [from, to] of renames) (await db.prepare('UPDATE questions SET section = ? WHERE exam_id = ? AND section = ?').run(to, id, from));
  })();
  (await audit(req, 'exam.update', `${exam.slug}`));
  res.json({ exam: (await describeExams(id))[0] });
});

router.post('/exams/:id/publish', async (req, res) => {
  const id = toId(req.params.id);
  const exam = id && (await describeExams(id))[0];
  if(!exam) return fail(res, 404, 'Certificate not found.');
  if(typeof (req.body || {}).active !== 'boolean') return fail(res, 400, 'Send { "active": true } or { "active": false }.');
  const active = req.body.active;
  if(active){
    const emptySets = exam.setCounts.map((c, i) => (c === 0 ? i + 1 : null)).filter(Boolean);
    if(emptySets.length){
      return fail(res, 400, `Every set needs at least one question before students can see this certificate. Empty: Set ${emptySets.join(', Set ')}.`, { emptySets });
    }
  }
  (await db.prepare("UPDATE exams SET active = ?, source = 'admin' WHERE id = ?").run(active ? 1 : 0, id));
  (await audit(req, active ? 'exam.publish' : 'exam.hide', exam.slug));
  res.json({ exam: (await describeExams(id))[0] });
});

router.delete('/exams/:id', async (req, res) => {
  const id = toId(req.params.id);
  const exam = id && (await describeExams(id))[0];
  if(!exam) return fail(res, 404, 'Certificate not found.');
  const confirmName = typeof (req.body || {}).confirmName === 'string' ? req.body.confirmName.trim() : '';
  if(confirmName !== exam.name) return fail(res, 400, 'Type the certificate name exactly to confirm deletion.');
  if(exam.paidEnrollments > 0){
    return fail(res, 409, `${exam.paidEnrollments} student(s) have paid for this certificate, so it can't be deleted. Use "Hide" instead: students lose access while it's hidden, and all their payment and result records are kept.`, { paidEnrollments: exam.paidEnrollments });
  }
  // Cascades to its questions, attempts and enrollments (none of the enrollments are paid).
  (await db.prepare('DELETE FROM exams WHERE id = ?').run(id));
  (await audit(req, 'exam.delete', `${exam.slug} ("${exam.name}"), ${exam.totalQuestions} questions, ${exam.attempts} attempts`));
  res.json({ deleted: true });
});

// ---------------------------------------------------------------- questions

// Reads an uploaded question image (a data URL or plain base64). Returns { buf, mime } or { error }.
function readImage(image){
  const b64 = String(image).replace(/^data:[^;,]*;base64,/, '');
  if(!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return { error: 'The image could not be read.' };
  const buf = Buffer.from(b64, 'base64');
  const mime = photos.sniff(buf);
  if(!mime) return { error: 'Only JPEG, PNG or WebP images can be used.' };
  if(buf.length > MAX_IMAGE_BYTES) return { error: 'That image is too large (max 1 MB).' };
  return { buf, mime };
}

// `exam` gives the sections a question can go in. `existing` (when editing) keeps the current image
// unless `image` is sent: a new image replaces it, null removes it.
function validateQuestion(q, exam, existing){
  let image = existing && existing.image_data ? { buf: existing.image_data, mime: existing.image_mime } : null;
  if(q.image === null || q.image === '') image = null;
  else if(q.image !== undefined){
    if(typeof q.image !== 'string') return { error: 'The image could not be read.' };
    const r = readImage(q.image);
    if(r.error) return { error: r.error };
    image = r;
  }
  const text = typeof q.text === 'string' ? q.text.trim() : '';
  // A question that is a picture (a diagram, a graph, a typed-out equation) only needs a short caption.
  if(image ? text.length > 500 : (text.length < 10 || text.length > 500)) return { error: image ? 'The question text must be at most 500 characters.' : 'The question must be 10-500 characters (or attach an image).' };
  if(CONTROL_RE.test(text)) return { error: 'The question contains characters that are not allowed.' };
  const sections = exam && Sections.parse(exam.sections);
  let section = null;
  if(sections){
    const wanted = typeof q.section === 'string' ? q.section.trim() : '';
    const match = sections.find(s => s.name.toLowerCase() === wanted.toLowerCase());
    if(!match) return { error: 'Choose a section: ' + sections.map(s => s.name).join(', ') + '.' };
    section = match.name;
  }
  if(!Array.isArray(q.options) || q.options.length !== 4) return { error: 'Provide exactly 4 answer options.' };
  const options = q.options.map(o => (typeof o === 'string' ? o.trim() : ''));
  if(options.some(o => !o || o.length > 200 || CONTROL_RE.test(o))) return { error: 'Each answer option must be 1-200 characters.' };
  if(new Set(options.map(o => o.toLowerCase())).size !== 4) return { error: 'The 4 answer options must all be different.' };
  if(!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) return { error: 'Choose which option is the correct answer.' };
  // Optional: why the correct answer is right (shown on the results page). Left out when editing = unchanged.
  let explanation = existing ? (existing.explanation ?? null) : '';
  if(q.explanation !== undefined && q.explanation !== null){
    if(typeof q.explanation !== 'string') return { error: 'The explanation could not be read.' };
    explanation = q.explanation.trim();
    if(explanation.length > 1000) return { error: 'The explanation must be at most 1000 characters.' };
    if(CONTROL_RE.test(explanation)) return { error: 'The explanation contains characters that are not allowed.' };
  }
  return { clean: { text, options, correctIndex: q.correctIndex, section, image, explanation } };
}

// Two questions are "the same" (copies in different sets) when their text AND image match.
function questionKey(text, imageBytes){
  return String(text).trim().toLowerCase() + '|' + (imageBytes || 0);
}

async function setCountsFor(examId){
  const counts = Array(SET_COUNT).fill(0);
  for(const r of (await db.prepare('SELECT set_number, COUNT(*) AS c FROM questions WHERE exam_id = ? AND active = 1 GROUP BY set_number').all(examId))){
    if(r.set_number >= 1 && r.set_number <= SET_COUNT) counts[r.set_number - 1] = r.c;
  }
  return counts;
}
function leastFullSet(counts){
  let best = 0;
  for(let i = 1; i < counts.length; i++) if(counts[i] < counts[best]) best = i;
  return best + 1;
}
async function insertQuestion(examId, setNumber, clean){
  const seq = (await db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM questions WHERE exam_id = ? AND set_number = ?').get(examId, setNumber)).n;
  (await db.prepare(`
    INSERT INTO questions (exam_id, set_number, seq, text, option_a, option_b, option_c, option_d, correct_index, section, image_mime, image_data, explanation, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(examId, setNumber, seq, clean.text, clean.options[0], clean.options[1], clean.options[2], clean.options[3], clean.correctIndex,
    clean.section, clean.image ? clean.image.mime : null, clean.image ? clean.image.buf : null, clean.explanation));
}
async function markAdminManaged(examId){
  (await db.prepare("UPDATE exams SET source = 'admin' WHERE id = ?").run(examId));
}

router.get('/exams/:id/questions', async (req, res) => {
  const id = toId(req.params.id);
  if(!id || !(await db.prepare('SELECT 1 FROM exams WHERE id = ?').get(id))) return fail(res, 404, 'Certificate not found.');
  const rows = (await db.prepare(`
    SELECT id, set_number, seq, text, option_a, option_b, option_c, option_d, correct_index, section, explanation,
           COALESCE(length(image_data), 0) AS image_bytes
    FROM questions WHERE exam_id = ? AND active = 1 ORDER BY set_number, seq
  `).all(id));
  const setsByKey = new Map();
  for(const r of rows){
    const k = questionKey(r.text, r.image_bytes);
    if(!setsByKey.has(k)) setsByKey.set(k, []);
    setsByKey.get(k).push(r.set_number);
  }
  res.json({
    questions: rows.map(r => ({
      id: r.id, set: r.set_number, seq: r.seq, text: r.text,
      options: [r.option_a, r.option_b, r.option_c, r.option_d], correctIndex: r.correct_index,
      section: r.section, hasImage: r.image_bytes > 0, explanation: r.explanation || '',
      alsoInSets: [...new Set(setsByKey.get(questionKey(r.text, r.image_bytes)).filter(s => s !== r.set_number))]
    }))
  });
});

// The image attached to a question, as a data URL (loaded on demand so the question list stays small).
router.get('/questions/:id/image', async (req, res) => {
  const id = toId(req.params.id);
  const row = id && (await db.prepare('SELECT image_mime, image_data FROM questions WHERE id = ?').get(id));
  if(!row) return fail(res, 404, 'Question not found.');
  res.json({ image: Sections.imageUrl(row) });
});

router.post('/exams/:id/questions', async (req, res) => {
  const id = toId(req.params.id);
  const exam = id && (await db.prepare('SELECT * FROM exams WHERE id = ?').get(id));
  if(!exam) return fail(res, 404, 'Certificate not found.');
  const { error, clean } = validateQuestion(req.body || {}, exam);
  if(error) return fail(res, 400, error);

  const counts = (await setCountsFor(id));
  let setNumber;
  const wanted = (req.body || {}).set;
  if(wanted === 'auto' || wanted === undefined) setNumber = leastFullSet(counts);
  else if(Number.isInteger(wanted) && wanted >= 1 && wanted <= SET_COUNT) setNumber = wanted;
  else return fail(res, 400, `Choose a set from 1 to ${SET_COUNT}, or "auto".`);

  const dup = (await db.prepare('SELECT 1 FROM questions WHERE exam_id = ? AND set_number = ? AND active = 1 AND lower(trim(text)) = ? AND COALESCE(length(image_data), 0) = ?')
    .get(id, setNumber, clean.text.toLowerCase(), clean.image ? clean.image.buf.length : 0));
  if(dup) return fail(res, 400, `Set ${setNumber} already contains this exact question.`);

  (await insertQuestion(id, setNumber, clean));
  (await markAdminManaged(id));
  (await audit(req, 'question.add', `${exam.slug} set ${setNumber}`));
  res.status(201).json({ added: true, set: setNumber });
});

router.put('/questions/:id', async (req, res) => {
  const id = toId(req.params.id);
  const row = id && (await db.prepare('SELECT * FROM questions WHERE id = ? AND active = 1').get(id));
  if(!row) return fail(res, 404, 'Question not found.');
  const exam = (await db.prepare('SELECT * FROM exams WHERE id = ?').get(row.exam_id));
  const { error, clean } = validateQuestion(req.body || {}, exam, row);
  if(error) return fail(res, 400, error);

  const oldBytes = row.image_data ? row.image_data.length : 0;
  const targets = (req.body || {}).applyToCopies
    ? (await db.prepare('SELECT * FROM questions WHERE exam_id = ? AND active = 1 AND lower(trim(text)) = ? AND COALESCE(length(image_data), 0) = ?')
        .all(row.exam_id, row.text.trim().toLowerCase(), oldBytes))
    : [row];
  const targetIds = targets.map(t => t.id);
  const newKey = clean.text.toLowerCase();
  const newBytes = clean.image ? clean.image.buf.length : 0;
  for(const t of targets){
    const clash = (await db.prepare('SELECT id FROM questions WHERE exam_id = ? AND set_number = ? AND active = 1 AND lower(trim(text)) = ? AND COALESCE(length(image_data), 0) = ?')
      .all(row.exam_id, t.set_number, newKey, newBytes)).find(r => !targetIds.includes(r.id));
    if(clash) return fail(res, 400, `Set ${t.set_number} already contains a question with this exact text.`);
  }
  await db.transaction(async () => {
    const up = db.prepare('UPDATE questions SET text = ?, option_a = ?, option_b = ?, option_c = ?, option_d = ?, correct_index = ?, section = ?, image_mime = ?, image_data = ?, explanation = ? WHERE id = ?');
    for(const t of targets){
      await up.run(clean.text, clean.options[0], clean.options[1], clean.options[2], clean.options[3], clean.correctIndex, clean.section,
        clean.image ? clean.image.mime : null, clean.image ? clean.image.buf : null, clean.explanation, t.id);
    }
  })();
  (await markAdminManaged(row.exam_id));
  (await audit(req, 'question.edit', `#${id}${targets.length > 1 ? ` (+${targets.length - 1} copies)` : ''}`));
  res.json({ updated: targets.length });
});

router.delete('/questions/:id', async (req, res) => {
  const id = toId(req.params.id);
  const row = id && (await db.prepare('SELECT * FROM questions WHERE id = ? AND active = 1').get(id));
  if(!row) return fail(res, 404, 'Question not found.');
  const everywhere = req.query.everywhere === '1';
  const targets = everywhere
    ? (await db.prepare('SELECT id FROM questions WHERE exam_id = ? AND active = 1 AND lower(trim(text)) = ? AND COALESCE(length(image_data), 0) = ?')
        .all(row.exam_id, row.text.trim().toLowerCase(), row.image_data ? row.image_data.length : 0))
    : [row];
  // "Deleted" questions are switched off, not erased, so results and in-progress attempts that used them keep working.
  const off = db.prepare('UPDATE questions SET active = 0 WHERE id = ?');
  await db.transaction(async () => { for(const t of targets) await off.run(t.id); })();
  (await markAdminManaged(row.exam_id));
  (await audit(req, 'question.delete', `#${id}${targets.length > 1 ? ` (+${targets.length - 1} copies)` : ''}`));
  res.json({ removed: targets.length });
});

router.post('/exams/:id/import', async (req, res) => {
  const id = toId(req.params.id);
  const exam = id && (await db.prepare('SELECT * FROM exams WHERE id = ?').get(id));
  if(!exam) return fail(res, 404, 'Certificate not found.');
  const b = req.body || {};
  if(typeof b.csv !== 'string' || !b.csv.trim()) return fail(res, 400, 'Paste or upload some CSV first.');

  let rows;
  try{ rows = parseCsv(b.csv); }catch(e){ return fail(res, 400, e.message); }
  const { items, headerError } = toQuestionRows(rows);
  if(headerError) return fail(res, 400, headerError);
  if(!items.length) return fail(res, 400, 'No questions were found in the file.');
  if(items.length > 500) return fail(res, 400, 'Import at most 500 questions at a time.');

  let target = b.target;
  if(typeof target === 'string' && /^[1-5]$/.test(target)) target = Number(target);
  if(target !== 'spread' && !(Number.isInteger(target) && target >= 1 && target <= SET_COUNT)){
    return fail(res, 400, `Choose where to put them: "spread" evenly, or a set from 1 to ${SET_COUNT}.`);
  }

  const counts = (await setCountsFor(id));
  const before = counts.slice();
  const seen = Array.from({ length: SET_COUNT + 1 }, () => new Set());
  for(const r of (await db.prepare('SELECT set_number, lower(trim(text)) AS k FROM questions WHERE exam_id = ? AND active = 1 AND image_data IS NULL').all(id))){
    if(seen[r.set_number]) seen[r.set_number].add(r.k);
  }

  const rowErrors = [];
  const planned = [];
  for(const it of items){
    if(it.error){ rowErrors.push({ row: it.line, message: it.error }); continue; }
    const { error, clean } = validateQuestion(it, exam);
    if(error){ rowErrors.push({ row: it.line, message: error }); continue; }
    const key = clean.text.toLowerCase();
    let setNumber;
    if(target === 'spread'){
      const order = counts.map((c, i) => ({ c, set: i + 1 })).sort((x, y) => x.c - y.c || x.set - y.set);
      const free = order.find(o => !seen[o.set].has(key));
      if(!free){ rowErrors.push({ row: it.line, message: 'This question is already in every set.' }); continue; }
      setNumber = free.set;
    } else {
      setNumber = target;
      if(seen[setNumber].has(key)){ rowErrors.push({ row: it.line, message: `Set ${setNumber} already contains this exact question (or it appears twice in the file).` }); continue; }
    }
    planned.push({ clean, setNumber });
    counts[setNumber - 1]++;
    seen[setNumber].add(key);
  }
  if(rowErrors.length){
    return fail(res, 400, `${rowErrors.length} row(s) have problems, so nothing was imported. Fix them and try again.`, { rowErrors: rowErrors.slice(0, 50), totalErrors: rowErrors.length });
  }
  await db.transaction(async () => { for(const p of planned) (await insertQuestion(id, p.setNumber, p.clean)); })();
  (await markAdminManaged(id));
  (await audit(req, 'question.import', `${exam.slug}: ${planned.length} questions`));
  res.json({ added: planned.length, perSet: counts.map((c, i) => c - before[i]) });
});

// ---------------------------------------------------------------- users

// How (if at all) a user has admin access. Two independent sources:
//   'panel'        -> the database flag (set here or by `npm run make-admin`); can be changed here
//   'ADMIN_EMAILS' -> the host setting; can only be changed in the host's dashboard
function adminVia(u){
  const via = [];
  if(u.is_admin) via.push('panel');
  if(adminEmailsActive() && adminEmailList().includes(String(u.email).toLowerCase())) via.push('ADMIN_EMAILS');
  return via;
}
async function describeUser(u){
  const paid = (await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS total FROM enrollments WHERE user_id = ? AND status = 'paid' AND amount_paise > 0").get(u.id));
  const att = (await db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE user_id = ? AND finished_at IS NOT NULL').get(u.id));
  const passPaid = (await db.prepare("SELECT COALESCE(SUM(amount_paise), 0) AS total FROM payments WHERE user_id = ? AND status = 'paid'").get(u.id));
  const pass = await Access.activePass(u.id);
  return {
    id: u.id, name: u.name, email: u.email, mobile: u.mobile, username: u.username, createdAt: u.created_at,
    isAdmin: isAdminUser(u), adminVia: adminVia(u),
    accountType: Audience.isAudience(u.account_type) ? u.account_type : null,
    paidEnrollments: paid.n, paidTotalInr: (paid.total + passPaid.total) / 100, attempts: att.n,
    pass: pass ? { plan: pass.plan_code, name: pass.name, until: pass.until } : null,
    lastSeenAt: u.last_seen_at || null,
    activeNow: !!u.last_seen_at && Date.parse(u.last_seen_at.replace(' ', 'T') + 'Z') >= Date.now() - ACTIVE_WINDOW_MINUTES * 60000
  };
}
async function loadUser(req, res){
  const id = toId(req.params.id);
  const u = id && (await db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  if(!u){ fail(res, 404, 'User not found.'); return null; }
  return u;
}
function isSelf(req, u){ return u.id === req.adminUser.id; }

// Checks the editable details. `current` is the existing user (for edits) or null (for new users).
async function validateUserFields(body, current){
  const b = body || {};
  const fields = {};
  const values = {};
  // Creating: every field is checked. Editing: only fields that were sent AND actually changed, so an
  // older account (e.g. a username with digits from before the current rules) can still be edited.
  const want = (k, norm) => {
    if(current === null) return true;
    if(b[k] === undefined) return false;
    return typeof b[k] !== 'string' || norm(b[k]) !== String(current[k]);
  };
  if(want('name', V.clean.name)){ const e = V.checkName(b.name); if(e) fields.name = e; else values.name = V.clean.name(b.name); }
  if(want('email', V.clean.email)){
    const e = V.checkEmail(b.email);
    if(e) fields.email = e;
    else{
      const email = V.clean.email(b.email);
      const other = (await db.prepare('SELECT id FROM users WHERE email = ?').get(email));
      if(other && (!current || other.id !== current.id)) fields.email = 'Another account already uses this email.';
      else values.email = email;
    }
  }
  if(want('mobile', V.clean.mobile)){
    const e = V.checkMobile(b.mobile);
    if(e) fields.mobile = e;
    else{
      const mobile = V.clean.mobile(b.mobile);
      const other = (await db.prepare('SELECT id FROM users WHERE mobile = ?').get(mobile));
      if(other && (!current || other.id !== current.id)) fields.mobile = 'Another account already uses this mobile number.';
      else values.mobile = mobile;
    }
  }
  // New accounts get a username made from their email when none is typed (people sign in with email).
  const autoName = current === null && (typeof b.username !== 'string' || !b.username.trim());
  if(!autoName && want('username', V.clean.username)){
    const e = V.checkUsername(b.username);
    if(e) fields.username = e;
    else{
      const uname = V.clean.username(b.username);
      const other = (await db.prepare('SELECT id FROM users WHERE username = ?').get(uname));
      if(other && (!current || other.id !== current.id)) fields.username = 'That username is already taken.';
      else values.username = uname;
    }
  }
  // Student / IT Professional; null or '' = not chosen (they'll be asked on their next sign-in).
  if(b.accountType !== undefined){
    const t = b.accountType === '' ? null : b.accountType;
    if(t !== null && !Audience.isAudience(t)) fields.accountType = 'Choose Student or IT Professional.';
    else if(current === null || t !== (current.account_type || null)) values.account_type = t;
  }
  if(current === null){
    const e = V.checkPassword(b.password, autoName ? '' : b.username); if(e) fields.password = e;
  }
  return { fields, values };
}

router.get('/users', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const PAGE = 25;
  let page = parseInt(req.query.page, 10); if(!Number.isInteger(page) || page < 1) page = 1;
  const conds = [], params = [];
  if(q){
    const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    conds.push(`(name ILIKE ? ESCAPE '\\' OR email ILIKE ? ESCAPE '\\' OR username ILIKE ? ESCAPE '\\' OR mobile ILIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }
  // ?type=student | professional | none (not chosen yet)
  const type = String(req.query.type || '');
  if(Audience.isAudience(type)){ conds.push('account_type = ?'); params.push(type); }
  else if(type === 'none') conds.push("(account_type IS NULL OR account_type NOT IN ('student', 'professional'))");
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const total = (await db.prepare(`SELECT COUNT(*) AS n FROM users ${where}`).get(...params)).n;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if(page > pages) page = pages;
  const rows = (await db.prepare(`SELECT * FROM users ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, PAGE, (page - 1) * PAGE));
  res.json({ users: await Promise.all(rows.map(describeUser)), total, page, pages, meId: req.adminUser.id });
});

router.get('/users/:id', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  const enrollments = (await db.prepare(`
    SELECT e.name AS exam, en.amount_paise, en.status, en.dev_mode, en.paid_at, en.expires_at, en.gateway_payment_id
    FROM enrollments en JOIN exams e ON e.id = en.exam_id WHERE en.user_id = ? ORDER BY en.id DESC
  `).all(u.id)).map(r => ({ exam: r.exam, amountInr: r.amount_paise / 100, status: r.status, devMode: !!r.dev_mode, paidAt: r.paid_at, expiresAt: r.expires_at || null, paymentId: r.gateway_payment_id }));
  const passes = (await db.prepare(`
    SELECT p.id, pl.name, p.starts_at, p.expires_at, p.status, pay.amount_paise, pay.gateway_payment_id, pay.dev_mode
    FROM passes p JOIN plans pl ON pl.code = p.plan_code LEFT JOIN payments pay ON pay.id = p.payment_id
    WHERE p.user_id = ? ORDER BY p.starts_at DESC
  `).all(u.id)).map(r => ({ id: r.id, plan: r.name, startsAt: r.starts_at, expiresAt: r.expires_at, status: r.status,
    amountInr: (r.amount_paise || 0) / 100, paymentId: r.gateway_payment_id || null, devMode: !!r.dev_mode }));
  const attempts = (await db.prepare(`
    SELECT e.name AS exam, a.set_number, a.score_pct, a.passed, a.finished_at
    FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.user_id = ? AND a.finished_at IS NOT NULL ORDER BY a.id DESC LIMIT 20
  `).all(u.id)).map(r => ({ exam: r.exam, set: r.set_number, scorePct: r.score_pct, passed: !!r.passed, finishedAt: r.finished_at }));
  res.json({ user: (await describeUser(u)), enrollments, passes, attempts, isSelf: isSelf(req, u) });
});

router.post('/users', async (req, res) => {
  const { fields, values } = (await validateUserFields(req.body, null));
  if(Object.keys(fields).length) return fail(res, 400, 'Please fix the highlighted fields.', { fields });
  const hash = bcrypt.hashSync(String(req.body.password), 10);
  if(!values.username) values.username = await autoUsername(values.email);
  let info;
  try{
    info = (await db.prepare('INSERT INTO users (name, email, mobile, username, password_hash, account_type) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .run(values.name, values.email, values.mobile, values.username, hash, values.account_type || null));
  }catch(e){
    return fail(res, 409, 'That username or email is already registered.');
  }
  (await audit(req, 'user.create', '@' + values.username));
  res.status(201).json({ user: (await describeUser((await db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)))) });
});

router.put('/users/:id', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  const { fields, values } = (await validateUserFields(req.body, u));
  if(Object.keys(fields).length) return fail(res, 400, 'Please fix the highlighted fields.', { fields });
  // Nothing changed: not an error, just report the user as-is.
  if(!Object.keys(values).length) return res.json({ user: (await describeUser(u)), adminChanged: false });
  const cols = Object.keys(values);
  try{
    (await db.prepare(`UPDATE users SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).run(...cols.map(c => values[c]), u.id));
  }catch(e){
    return fail(res, 409, 'That username or email is already registered.');
  }
  const changed = cols.filter(c => String(values[c]) !== String(u[c]));
  if(changed.length) (await audit(req, 'user.update', `@${u.username}: ${changed.join(', ')}`));
  const fresh = (await db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
  // Changing someone's email can change whether ADMIN_EMAILS applies to them, so report it.
  res.json({ user: (await describeUser(fresh)), adminChanged: isAdminUser(fresh) !== isAdminUser(u) });
});

router.post('/users/:id/password', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  if(isSelf(req, u)) return fail(res, 400, 'To change your own password, sign out and use "Forgot password?" on the sign-in page.');
  const e = V.checkPassword((req.body || {}).password);
  if(e) return fail(res, 400, e, { fields: { password: e } });
  (await db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(bcrypt.hashSync(String(req.body.password), 10), u.id));
  (await audit(req, 'user.password', '@' + u.username));
  res.json({ ok: true });
});

router.post('/users/:id/signout', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  if(isSelf(req, u)) return fail(res, 400, 'This would sign you out too. Use "Sign out" on the main site instead.');
  (await db.prepare('UPDATE users SET token_version = token_version + 1, last_seen_at = NULL WHERE id = ?').run(u.id));
  (await audit(req, 'user.signout', '@' + u.username));
  res.json({ ok: true });
});

router.post('/users/:id/admin', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  const want = (req.body || {}).isAdmin;
  if(typeof want !== 'boolean') return fail(res, 400, 'Send { "isAdmin": true } or { "isAdmin": false }.');
  if(isSelf(req, u) && !want) return fail(res, 400, 'You can\'t remove your own admin access (you could lock everyone out). Ask another admin to do it.');
  (await db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(want ? 1 : 0, u.id));
  (await audit(req, want ? 'admin.grant' : 'admin.revoke', '@' + u.username + ' via admin panel'));
  const fresh = (await describeUser((await db.prepare('SELECT * FROM users WHERE id = ?').get(u.id))));
  res.json({ user: fresh, stillAdminViaSetting: !want && fresh.isAdmin });
});

router.delete('/users/:id', async (req, res) => {
  const u = (await loadUser(req, res)); if(!u) return;
  if(isSelf(req, u)) return fail(res, 400, 'You can\'t delete your own account while signed in as it.');
  const confirm = String((req.body || {}).confirmUsername || '').trim().toLowerCase();
  if(confirm !== u.username) return fail(res, 400, 'Type the username exactly to confirm deletion.');
  const d = (await describeUser(u));
  // Cascades to their login codes, enrollments, attempts and answers. Their open logins stop
  // working immediately, because the account no longer exists.
  (await db.prepare('DELETE FROM users WHERE id = ?').run(u.id));
  (await audit(req, 'user.delete', `@${u.username} (${u.email}), ${d.paidEnrollments} paid enrolments, ${d.attempts} attempts`));
  res.json({ deleted: true, stillInAdminEmails: d.adminVia.includes('ADMIN_EMAILS') });
});

// ---------------------------------------------------------------- site settings

router.get('/settings', async (req, res) => {
  res.json({ settings: (await settings.getForAdmin()) });
});

router.put('/settings', async (req, res) => {
  const { errors, clean } = settings.validate(req.body || {});
  if(Object.keys(errors).length) return fail(res, 400, 'Please fix the highlighted fields.', { fields: errors });
  if(!Object.keys(clean).length) return fail(res, 400, 'Nothing to save.');
  (await settings.save(clean));
  (await audit(req, 'settings.update', Object.keys(clean).join(', ')));
  res.json({ settings: (await settings.getForAdmin()) });
});

// ---------------------------------------------------------------- About Us photos

router.get('/photos', async (req, res) => {
  res.json({ photos: (await photos.list()), max: photos.MAX_PHOTOS });
});

router.post('/photos', async (req, res) => {
  const b = req.body || {};
  const r = (await photos.add(b.image, b.caption));
  if(r.errors) return fail(res, 400, Object.values(r.errors)[0], { fields: r.errors });
  (await audit(req, 'photo.add', 'id ' + r.id));
  res.json({ photos: (await photos.list()), max: photos.MAX_PHOTOS });
});

router.put('/photos/:id', async (req, res) => {
  const id = toId(req.params.id);
  if(!id) return fail(res, 404, 'Photo not found.');
  const r = (await photos.setCaption(id, (req.body || {}).caption));
  if(r.notFound) return fail(res, 404, 'Photo not found.');
  if(r.errors) return fail(res, 400, r.errors.caption, { fields: r.errors });
  (await audit(req, 'photo.caption', 'id ' + id));
  res.json({ photos: (await photos.list()), max: photos.MAX_PHOTOS });
});

router.post('/photos/:id/move', async (req, res) => {
  const id = toId(req.params.id);
  const dir = Number((req.body || {}).dir);
  if(!id) return fail(res, 404, 'Photo not found.');
  if(dir !== -1 && dir !== 1) return fail(res, 400, 'dir must be -1 or 1.');
  const r = (await photos.move(id, dir));
  if(r.notFound) return fail(res, 404, 'Photo not found.');
  res.json({ photos: (await photos.list()), max: photos.MAX_PHOTOS });
});

router.delete('/photos/:id', async (req, res) => {
  const id = toId(req.params.id);
  const r = id ? (await photos.remove(id)) : { notFound: true };
  if(r.notFound) return fail(res, 404, 'Photo not found.');
  (await audit(req, 'photo.delete', 'id ' + id));
  res.json({ photos: (await photos.list()), max: photos.MAX_PHOTOS });
});

// ---------------------------------------------------------------- ratings & reviews

router.get('/reviews', async (req, res) => {
  res.json((await reviews.listForAdmin(String(req.query.status || ''))));
});

router.post('/reviews/:id/status', async (req, res) => {
  const id = toId(req.params.id);
  const r = id && (await reviews.getById(id));
  if(!r) return fail(res, 404, 'Review not found.');
  const status = req.body && req.body.status;
  if(!reviews.STATUSES.includes(status)) return fail(res, 400, 'Status must be pending, approved or hidden.');
  (await reviews.setStatus(id, status));
  (await audit(req, 'review.' + status, `#${id} by @${r.username} (${r.rating}★)`));
  res.json((await reviews.listForAdmin(String(req.query.status || ''))));
});

router.delete('/reviews/:id', async (req, res) => {
  const id = toId(req.params.id);
  const r = id && (await reviews.getById(id));
  if(!r) return fail(res, 404, 'Review not found.');
  (await reviews.remove(id));
  (await audit(req, 'review.delete', `#${id} by @${r.username} (${r.rating}★)`));
  res.json((await reviews.listForAdmin(String(req.query.status || ''))));
});

// ---------------------------------------------------------------- plans and payments

router.get('/plans', async (req, res) => {
  res.json({ plans: await Plans.all(), allFree: await settings.allFree() });
});

// Body: any of { price, comparePrice, days, active, name } (prices in rupees).
router.put('/plans/:code', async (req, res) => {
  const before = await Plans.get(req.params.code);
  const r = await Plans.update(req.params.code, req.body || {});
  if(r.notFound) return fail(res, 404, 'Plan not found.');
  if(r.errors) return fail(res, 400, 'Please fix the highlighted fields.', { fields: r.errors });
  const p = r.plan;
  (await audit(req, 'plan.update', `${p.code}: ₹${before.pricePaise / 100} → ₹${p.pricePaise / 100}, ${p.days} days, ${p.active ? 'on sale' : 'off'}`));
  res.json({ plans: await Plans.all() });
});

// The latest payments of every kind (passes, carts, single certificates), newest first.
router.get('/payments', async (req, res) => {
  const status = ['paid', 'created', 'failed'].includes(req.query.status) ? req.query.status : null;
  const rows = await db.prepare(`
    SELECT * FROM (
      SELECT 'pass' AS kind, p.id, p.user_id, pl.name AS what, p.amount_paise, p.status, p.gateway_order_id, p.gateway_payment_id, p.dev_mode, p.created_at, p.paid_at
        FROM payments p JOIN plans pl ON pl.code = p.plan_code
      UNION ALL
      SELECT 'cart', c.id, c.user_id, (SELECT COUNT(*) FROM cart_order_items i WHERE i.cart_order_id = c.id)::text || ' certificate(s)',
             c.amount_paise, c.status, c.gateway_order_id, c.gateway_payment_id, c.dev_mode, c.created_at, c.paid_at
        FROM cart_orders c
      UNION ALL
      SELECT 'exam', en.id, en.user_id, e.name, en.amount_paise, en.status, en.gateway_order_id, en.gateway_payment_id, en.dev_mode, en.created_at, en.paid_at
        FROM enrollments en JOIN exams e ON e.id = en.exam_id
        WHERE en.amount_paise > 0 AND en.gateway_order_id NOT LIKE '%#%'
    ) x ${status ? 'WHERE x.status = ?' : ''}
    ORDER BY x.created_at DESC LIMIT 200`).all(...(status ? [status] : []));
  const users = new Map();
  for(const r of rows){
    if(!users.has(r.user_id)) users.set(r.user_id, await db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(r.user_id));
  }
  res.json({
    payments: rows.map(r => {
      const u = users.get(r.user_id);
      return { kind: r.kind, id: r.id, user: u ? { id: u.id, name: u.name, email: u.email } : null, what: r.what,
        amountInr: r.amount_paise / 100, status: r.status, orderId: r.gateway_order_id, paymentId: r.gateway_payment_id || null,
        devMode: !!r.dev_mode, createdAt: r.created_at, paidAt: r.paid_at || null };
    }),
    webhook: {
      configured: !!process.env.RAZORPAY_WEBHOOK_SECRET,
      last: (await db.prepare('SELECT type, order_id, received_at, result FROM payment_events ORDER BY received_at DESC LIMIT 1').get()) || null
    }
  });
});

// ---------------------------------------------------------------- overview

router.get('/overview', async (req, res) => {
  const one = (sql) => db.prepare(sql).get();
  const paid = await one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS total FROM enrollments WHERE status = 'paid' AND amount_paise > 0");
  const passPaid = await one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS total FROM payments WHERE status = 'paid'");
  res.json({
    counts: {
      users: (await one('SELECT COUNT(*) AS n FROM users')).n,
      activeUsers: (await countActiveUsers()),
      examsLive: (await one('SELECT COUNT(*) AS n FROM exams WHERE active = 1')).n,
      examsHidden: (await one('SELECT COUNT(*) AS n FROM exams WHERE active = 0')).n,
      questions: (await one('SELECT COUNT(*) AS n FROM questions WHERE active = 1')).n,
      attemptsCompleted: (await one('SELECT COUNT(*) AS n FROM attempts WHERE finished_at IS NOT NULL')).n,
      paidEnrollments: paid.n,
      passesSold: passPaid.n,
      passesActive: (await one("SELECT COUNT(DISTINCT user_id) AS n FROM passes WHERE status = 'active' AND starts_at <= now() AND expires_at > now()")).n,
      revenueInr: (paid.total + passPaid.total) / 100,
      reviewsPending: (await one("SELECT COUNT(*) AS n FROM reviews WHERE status = 'pending'")).n
    },
    activeWindowMinutes: ACTIVE_WINDOW_MINUTES,
    recentActivity: (await db.prepare('SELECT username, action, detail, created_at FROM admin_audit ORDER BY id DESC LIMIT 20').all())
  });
});

module.exports = router;

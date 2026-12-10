const QuestionBank = require('../models/QuestionBank');
const Question = require('../models/Question');
const Exam = require('../models/Exam');
const evaluator = require('../services/evaluator');
const { HttpError, asyncHandler, logAudit } = require('../utils/helpers');
const { assertEditable } = require('./examController');

function parseCSV(csvText) {
  const lines = String(csvText || '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const parseRow = (line) => {
    const values = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        values.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    values.push(current.trim());
    return values;
  };

  const headers = parseRow(lines[0]);
  return lines.slice(1).filter((l) => l.trim()).map((line) => {
    const vals = parseRow(line);
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
    return obj;
  });
}

function parseJSON(jsonText) {
  try {
    const parsed = JSON.parse(jsonText);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    throw new HttpError(400, 'Invalid JSON format');
  }
}

function sanitizeQuestionFields(row, forcedType) {
  const type = forcedType || row.type || row.Type;
  if (!['mcq', 'coding', 'descriptive', 'aptitude'].includes(type)) {
    throw new Error('Invalid or missing question type');
  }
  const text = String(row.text || '').trim();
  if (!text) throw new Error('Question text is required');
  const marks = Number(row.marks);
  if (!Number.isFinite(marks) || marks < 1 || marks > 100) throw new Error('Marks must be between 1 and 100');
  const negativeMarks = Number(row.negativeMarks || 0);
  if (!Number.isFinite(negativeMarks) || negativeMarks < 0 || negativeMarks > marks) {
    throw new Error('Negative marks must be between 0 and question marks');
  }

  const out = { type, text, marks, negativeMarks };

  if (type === 'mcq' || type === 'aptitude') {
    const rawOpts = typeof row.options === 'string'
      ? row.options.split('|').map((o) => o.trim()).filter(Boolean)
      : Array.isArray(row.options) ? row.options.map((o) => String(o || '').trim()).filter(Boolean) : [];
    if (rawOpts.length < 2) throw new Error('MCQ/Aptitude requires at least 2 options');
    const ci = Number(row.correctIndex);
    if (!Number.isInteger(ci) || ci < 0 || ci >= rawOpts.length) throw new Error('Valid correctIndex required');
    out.options = rawOpts;
    out.correctIndex = ci;
  } else if (type === 'coding') {
    const statement = String(row.problem?.statement ?? row['problem.statement'] ?? '').trim();
    if (!statement) throw new Error('Coding problem statement required');
    let examples = row.problem?.examples;
    if (!examples && row['problem.examples']) {
      try { examples = JSON.parse(row['problem.examples']); } catch { /* ignore */ }
    }
    examples = (Array.isArray(examples) ? examples : []).filter((e) => e && (String(e.input || '').length || String(e.output || '').length));
    if (!examples.length) throw new Error('At least one example required');

    const rawLangs = row.problem?.languages ?? row['problem.languages'];
    const langs = (typeof rawLangs === 'string' ? rawLangs.split(',') : Array.isArray(rawLangs) ? rawLangs : [])
      .map((l) => String(l).trim())
      .filter((l) => evaluator.SUPPORTED_LANGUAGES.includes(l));
    if (!langs.length) throw new Error('At least one supported language required');

    let testCases = row.testCases;
    if (typeof testCases === 'string') {
      try { testCases = JSON.parse(testCases); } catch { /* ignore */ }
    }
    testCases = (Array.isArray(testCases) ? testCases : []).filter((t) => t && String(t.output || '').length > 0);
    if (!testCases.length) throw new Error('At least one test case required');

    out.problem = {
      statement,
      inputFormat: String(row.problem?.inputFormat ?? row['problem.inputFormat'] ?? ''),
      outputFormat: String(row.problem?.outputFormat ?? row['problem.outputFormat'] ?? ''),
      constraints: String(row.problem?.constraints ?? row['problem.constraints'] ?? ''),
      examples: examples.map((e) => ({ input: String(e.input || ''), output: String(e.output || '') })),
      languages: langs,
      timeLimitSeconds: Math.min(Math.max(Number(row.problem?.timeLimitSeconds ?? row['problem.timeLimitSeconds']) || 5, 1), 15),
    };
    out.testCases = testCases.map((t) => ({ input: String(t.input || ''), output: String(t.output), hidden: t.hidden !== false }));
  } else if (type === 'descriptive') {
    out.modelAnswer = String(row.modelAnswer || '');
  }

  if (row.tags) {
    out.tags = (typeof row.tags === 'string' ? row.tags.split(',') : Array.isArray(row.tags) ? row.tags : [])
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 15);
  }
  if (['easy', 'medium', 'hard'].includes(row.difficulty)) {
    out.difficulty = row.difficulty;
  }
  return out;
}

exports.bulkImport = asyncHandler(async (req, res) => {
  await assertEditable(req.exam);
  const { format, content, addToBank } = req.body || {};
  if (!['csv', 'json'].includes(format)) throw new HttpError(400, 'Format must be csv or json');
  if (!content) throw new HttpError(400, 'Content is required');

  const rows = format === 'csv' ? parseCSV(content) : parseJSON(content);
  if (!rows.length) throw new HttpError(400, 'No valid questions found in import data');
  if (rows.length > 200) throw new HttpError(400, 'Maximum 200 questions per bulk import');

  const results = { created: 0, failed: 0, errors: [], bankAdded: 0 };
  const allowedTypes = new Set(req.exam.questionTypes || []);
  const maxDoc = await Question.findOne({ examId: req.exam._id }).sort({ order: -1 }).select('order').lean();
  let nextOrder = maxDoc ? maxDoc.order + 1 : 0;

  for (let i = 0; i < rows.length; i += 1) {
    try {
      const qData = sanitizeQuestionFields(rows[i]);
      if (!allowedTypes.has(qData.type)) {
        throw new Error(`Question type "${qData.type}" not allowed in this exam`);
      }
      await Question.create({ ...qData, examId: req.exam._id, order: nextOrder });
      nextOrder += 1;
      results.created += 1;

      if (addToBank) {
        await QuestionBank.create({ ...qData, companyId: req.companyId, createdBy: req.user._id });
        results.bankAdded += 1;
      }
    } catch (e) {
      results.failed += 1;
      results.errors.push({ row: i + 1, error: e.message });
    }
  }

  if (results.created > 0) {
    const agg = await Question.aggregate([{ $match: { examId: req.exam._id } }, { $group: { _id: null, total: { $sum: '$marks' } } }]);
    await Exam.updateOne({ _id: req.exam._id }, { $set: { totalMarks: agg[0]?.total || 0 } });
    await logAudit(req, 'question.bulk_import', { targetType: 'exam', targetId: req.exam._id, meta: { created: results.created, bankAdded: results.bankAdded } });
  }

  res.json({ results });
});

exports.listBank = asyncHandler(async (req, res) => {
  const { type, tags, difficulty, search } = req.query;
  const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
  const filter = { companyId: req.companyId };
  if (type && ['mcq', 'coding', 'descriptive', 'aptitude'].includes(type)) filter.type = type;
  if (tags) filter.tags = { $in: String(tags).split(',').map((t) => t.trim()).filter(Boolean) };
  if (difficulty && ['easy', 'medium', 'hard'].includes(difficulty)) filter.difficulty = difficulty;
  if (search) {
    const rx = new RegExp(String(search).trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ text: rx }, { tags: rx }];
  }

  const skip = (page - 1) * limit;
  const [questions, total] = await Promise.all([
    QuestionBank.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    QuestionBank.countDocuments(filter),
  ]);

  res.json({ questions, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.createBankQuestion = asyncHandler(async (req, res) => {
  let clean;
  try {
    clean = sanitizeQuestionFields(req.body || {});
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  const q = await QuestionBank.create({ ...clean, companyId: req.companyId, createdBy: req.user._id });
  await logAudit(req, 'question_bank.create', { targetType: 'question_bank', targetId: q._id });
  res.status(201).json({ question: q });
});

exports.updateBankQuestion = asyncHandler(async (req, res) => {
  const existing = await QuestionBank.findOne({ _id: req.params.id, companyId: req.companyId });
  if (!existing) throw new HttpError(404, 'Question not found');
  let clean;
  try {
    clean = sanitizeQuestionFields(req.body || {}, existing.type);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  Object.assign(existing, clean);
  await existing.save();
  await logAudit(req, 'question_bank.update', { targetType: 'question_bank', targetId: existing._id });
  res.json({ question: existing });
});

exports.deleteBankQuestion = asyncHandler(async (req, res) => {
  const q = await QuestionBank.findOneAndDelete({ _id: req.params.id, companyId: req.companyId });
  if (!q) throw new HttpError(404, 'Question not found');
  await logAudit(req, 'question_bank.delete', { targetType: 'question_bank', targetId: req.params.id });
  res.json({ message: 'Question removed from bank' });
});

exports.addFromBank = asyncHandler(async (req, res) => {
  await assertEditable(req.exam);
  const { bankQuestionIds } = req.body || {};
  if (!Array.isArray(bankQuestionIds) || !bankQuestionIds.length) throw new HttpError(400, 'bankQuestionIds array required');

  const bankQuestions = await QuestionBank.find({ _id: { $in: bankQuestionIds }, companyId: req.companyId }).lean();
  if (!bankQuestions.length) throw new HttpError(404, 'No matching bank questions found');

  const allowedTypes = new Set(req.exam.questionTypes || []);
  const maxDoc = await Question.findOne({ examId: req.exam._id }).sort({ order: -1 }).select('order').lean();
  let nextOrder = maxDoc ? maxDoc.order + 1 : 0;
  const results = { added: 0, skipped: 0, errors: [] };

  for (const bq of bankQuestions) {
    if (!allowedTypes.has(bq.type)) {
      results.skipped += 1;
      results.errors.push({ id: bq._id, error: `Type "${bq.type}" not allowed in this exam` });
      continue;
    }
    const { _id, companyId, createdBy, createdAt, updatedAt, __v, tags, difficulty, ...qData } = bq;
    await Question.create({ ...qData, examId: req.exam._id, order: nextOrder });
    nextOrder += 1;
    results.added += 1;
  }

  if (results.added > 0) {
    const agg = await Question.aggregate([{ $match: { examId: req.exam._id } }, { $group: { _id: null, total: { $sum: '$marks' } } }]);
    await Exam.updateOne({ _id: req.exam._id }, { $set: { totalMarks: agg[0]?.total || 0 } });
    await logAudit(req, 'question.add_from_bank', { targetType: 'exam', targetId: req.exam._id, meta: { added: results.added } });
  }

  res.json({ results });
});

exports.addToBankFromExam = asyncHandler(async (req, res) => {
  await assertEditable(req.exam);
  const { questionIds } = req.body || {};
  if (!Array.isArray(questionIds) || !questionIds.length) throw new HttpError(400, 'questionIds array required');

  const questions = await Question.find({ _id: { $in: questionIds }, examId: req.exam._id }).lean();
  if (!questions.length) throw new HttpError(404, 'No matching questions found');

  let added = 0;
  for (const q of questions) {
    const { _id, examId, order, createdAt, updatedAt, __v, ...qData } = q;
    const exists = await QuestionBank.findOne({ companyId: req.companyId, text: q.text, type: q.type }).lean();
    if (!exists) {
      await QuestionBank.create({ ...qData, companyId: req.companyId, createdBy: req.user._id });
      added += 1;
    }
  }

  await logAudit(req, 'question.add_to_bank', { targetType: 'exam', targetId: req.exam._id, meta: { added } });
  res.json({ added });
});

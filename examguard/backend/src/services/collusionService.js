const CollusionAlert = require('../models/CollusionAlert');
const Exam = require('../models/Exam');
const Question = require('../models/Question');
const ExamSession = require('../models/ExamSession');
const Submission = require('../models/Submission');
const { HttpError } = require('../utils/helpers');

const CODE_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'import', 'from', 'require', 'def', 'class',
  'public', 'private', 'static', 'void', 'int', 'long', 'double', 'string', 'include',
  'using', 'namespace', 'std', 'cin', 'cout', 'print', 'console', 'true', 'false', 'null',
]);

function normalizeCodeTokens(code) {
  const stripped = String(code || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/#.*$/gm, ' ')
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, ' STR ')
    .replace(/\b\d+(\.\d+)?\b/g, ' NUM ');

  const rawTokens = stripped.match(/[A-Za-z_]\w*|[{}()[\];,+-/*%<>=!&|]+/g) || [];
  return rawTokens.map((tok) => {
    if (/^[A-Za-z_]\w*$/.test(tok) && !CODE_KEYWORDS.has(tok) && tok !== 'STR' && tok !== 'NUM') {
      return 'ID';
    }
    return tok;
  });
}

function tokenShingles(tokens, k = 4) {
  if (tokens.length < k) return new Set(tokens.length ? [tokens.join(' ')] : []);
  const set = new Set();
  for (let i = 0; i <= tokens.length - k; i += 1) {
    set.add(tokens.slice(i, i + k).join(' '));
  }
  return set;
}

function computeCodeSimilarity(codeA, codeB) {
  const tokA = normalizeCodeTokens(codeA);
  const tokB = normalizeCodeTokens(codeB);
  if (tokA.length < 8 || tokB.length < 8) return { similarity: 0, sharedTokens: 0 };

  const setA = tokenShingles(tokA, 4);
  const setB = tokenShingles(tokB, 4);
  let intersect = 0;
  for (const s of setA) {
    if (setB.has(s)) intersect += 1;
  }
  const union = setA.size + setB.size - intersect;
  const similarity = union > 0 ? Math.round((intersect / union) * 100) : 0;
  return { similarity, sharedTokens: intersect };
}

async function analyzeExamCollusion({ examId, companyId }) {
  const exam = await Exam.findOne({ _id: examId, companyId }).select('_id title companyId').lean();
  if (!exam) throw new HttpError(404, 'Examination not found');

  const [sessions, questions, submissions] = await Promise.all([
    ExamSession.find({ examId: exam._id })
      .populate('candidateId', 'name email')
      .select('_id candidateId startedAt submittedAt status')
      .lean(),
    Question.find({ examId: exam._id }).select('_id type text correctIndex').lean(),
    Submission.find({ examId: exam._id }).select('sessionId questionId answer status updatedAt').lean(),
  ]);

  const sessMap = new Map(sessions.map((s) => [String(s._id), s]));
  const qMap = new Map(questions.map((q) => [String(q._id), q]));
  const bySess = new Map();
  for (const sub of submissions) {
    const sid = String(sub.sessionId);
    if (!bySess.has(sid)) bySess.set(sid, new Map());
    bySess.get(sid).set(String(sub.questionId), sub);
  }

  const findings = [];
  const sessIds = sessions.map((s) => String(s._id));

  for (let i = 0; i < sessIds.length; i += 1) {
    for (let j = i + 1; j < sessIds.length; j += 1) {
      const sA = sessMap.get(sessIds[i]);
      const sB = sessMap.get(sessIds[j]);
      const mapA = bySess.get(sessIds[i]) || new Map();
      const mapB = bySess.get(sessIds[j]) || new Map();

      let maxCodeSim = 0;
      let matchedCodeQ = null;
      let sharedMcqTotal = 0;
      let sameMcq = 0;
      let sameWrongMcq = 0;
      const evidence = [];

      for (const [qid, q] of qMap.entries()) {
        const subA = mapA.get(qid);
        const subB = mapB.get(qid);
        if (!subA || !subB) continue;

        if (q.type === 'coding' && subA.answer?.code && subB.answer?.code) {
          const sim = computeCodeSimilarity(subA.answer.code, subB.answer.code);
          if (sim.similarity > maxCodeSim) {
            maxCodeSim = sim.similarity;
            matchedCodeQ = q._id;
          }
          if (sim.similarity >= 78) {
            evidence.push(`Normalised code token similarity ${sim.similarity}% on coding question (${sim.sharedTokens} shared 4-grams).`);
          }
        } else if ((q.type === 'mcq' || q.type === 'aptitude') && subA.answer?.selected != null && subB.answer?.selected != null) {
          sharedMcqTotal += 1;
          if (Number(subA.answer.selected) === Number(subB.answer.selected)) {
            sameMcq += 1;
            if (Number(subA.answer.selected) !== Number(q.correctIndex)) sameWrongMcq += 1;
          }
        }
      }

      const mcqOverlapPct = sharedMcqTotal >= 3 ? Math.round((sameMcq / sharedMcqTotal) * 100) : 0;
      if (mcqOverlapPct >= 80 && sameWrongMcq >= 2) {
        evidence.push(`${sameMcq}/${sharedMcqTotal} identical MCQ choices (${sameWrongMcq} matching incorrect answers).`);
      }

      const closeSubmit =
        sA.submittedAt &&
        sB.submittedAt &&
        Math.abs(new Date(sA.submittedAt) - new Date(sB.submittedAt)) <= 120000;
      if (closeSubmit && (maxCodeSim >= 70 || mcqOverlapPct >= 80)) {
        evidence.push('Both sessions submitted within 2 minutes of each other.');
      }

      const overallSim = Math.max(maxCodeSim, sameWrongMcq >= 2 ? mcqOverlapPct : 0);
      if (overallSim >= 75 && evidence.length > 0) {
        const labelA = sA.candidateId?.email || `Candidate-${i + 1}`;
        const labelB = sB.candidateId?.email || `Candidate-${j + 1}`;
        const alertDoc = await CollusionAlert.findOneAndUpdate(
          {
            examId: exam._id,
            companyId: exam.companyId,
            sessionIds: { $all: [sA._id, sB._id] },
          },
          {
            $set: {
              analysisType: maxCodeSim >= 78 && mcqOverlapPct >= 80 ? 'combined' : maxCodeSim >= 78 ? 'code_similarity' : 'mcq_pattern',
              candidateIds: [sA.candidateId?._id || sA.candidateId, sB.candidateId?._id || sB.candidateId],
              candidateLabels: [labelA, labelB],
              sessionIds: [sA._id, sB._id],
              questionId: matchedCodeQ,
              similarityScore: overallSim,
              matchingEvidence: evidence,
              comparisonTimeline: [
                `${labelA} started ${new Date(sA.startedAt).toISOString()}`,
                `${labelB} started ${new Date(sB.startedAt).toISOString()}`,
              ],
            },
          },
          { upsert: true, new: true }
        );
        findings.push(alertDoc);
      }
    }
  }

  return findings;
}

module.exports = {
  normalizeCodeTokens,
  computeCodeSimilarity,
  analyzeExamCollusion,
};

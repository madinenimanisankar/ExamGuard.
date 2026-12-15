const CandidateSkillReport = require('../models/CandidateSkillReport');
const Exam = require('../models/Exam');
const ExamSession = require('../models/ExamSession');
const Question = require('../models/Question');
const Submission = require('../models/Submission');
const { HttpError } = require('../utils/helpers');

function classifySkillLevel(pct) {
  if (pct >= 85) return 'Advanced';
  if (pct >= 65) return 'Proficient';
  if (pct >= 40) return 'Developing';
  return 'Foundational';
}

function buildSkillMetrics({ exam, session, questions, submissions }) {
  const subMap = new Map(submissions.map((s) => [String(s.questionId), s]));
  const topicAgg = new Map();
  const diffAgg = {
    easy: { earned: 0, possible: 0, count: 0 },
    medium: { earned: 0, possible: 0, count: 0 },
    hard: { earned: 0, possible: 0, count: 0 },
  };
  const coding = { attempted: 0, evaluated: 0, earned: 0, possible: 0 };

  let earnedTotal = 0;
  let possibleTotal = 0;
  let timeSum = 0;
  let answeredCount = 0;

  for (const q of questions) {
    const sub = subMap.get(String(q._id));
    const topic = q.topic || 'General';
    const diff = diffAgg[q.difficulty] ? q.difficulty : 'medium';
    const earned = Math.max(0, Number(sub?.score || 0));
    const possible = Number(q.marks || 0);

    earnedTotal += earned;
    possibleTotal += possible;
    if (sub && sub.status !== 'saved') {
      answeredCount += 1;
      timeSum += Number(sub.timeSpentSeconds || 0);
    }

    if (!topicAgg.has(topic)) topicAgg.set(topic, { topic, attempted: 0, earned: 0, possible: 0 });
    const tEntry = topicAgg.get(topic);
    tEntry.possible += possible;
    tEntry.earned += earned;
    if (sub && sub.status !== 'saved') tEntry.attempted += 1;

    diffAgg[diff].count += 1;
    diffAgg[diff].possible += possible;
    diffAgg[diff].earned += earned;

    if (q.type === 'coding') {
      coding.possible += possible;
      if (sub?.answer?.code?.trim()) coding.attempted += 1;
      if (sub?.status === 'evaluated') coding.evaluated += 1;
      coding.earned += earned;
    }
  }

  const topicBreakdown = [...topicAgg.values()].map((t) => ({
    ...t,
    earned: Math.round(t.earned * 100) / 100,
    accuracyPct: t.possible > 0 ? Math.round((t.earned / t.possible) * 100) : 0,
  }));

  const accuracyPct = possibleTotal > 0 ? Math.round((earnedTotal / possibleTotal) * 100) : 0;
  const avgSecondsPerQuestion = answeredCount > 0 ? Math.round(timeSum / answeredCount) : 0;

  const strengths = topicBreakdown.filter((t) => t.accuracyPct >= 70).map((t) => `${t.topic} (${t.accuracyPct}%)`);
  const improvements = topicBreakdown.filter((t) => t.accuracyPct < 55).map((t) => `${t.topic} (${t.accuracyPct}%)`);
  const criteriaMatched = (exam.skillCriteria || []).filter((crit) =>
    topicBreakdown.some((t) => t.topic.toLowerCase().includes(crit.toLowerCase()) && t.accuracyPct >= 65)
  );

  const skillLevel = classifySkillLevel(accuracyPct);
  const explanation = `Scored ${Math.round(earnedTotal * 100) / 100}/${possibleTotal} (${accuracyPct}% — ${skillLevel}) across ${topicBreakdown.length} topic(s). Evaluation uses strictly question scores and topic accuracy.`;

  return {
    examId: exam._id,
    companyId: exam.companyId,
    sessionId: session._id,
    candidateId: session.candidateId?._id || session.candidateId,
    overallScore: Math.round(earnedTotal * 100) / 100,
    maxScore: possibleTotal,
    accuracyPct,
    avgSecondsPerQuestion,
    topicBreakdown,
    difficultyBreakdown: diffAgg,
    codingSummary: coding,
    skillLevel,
    strengths,
    improvements,
    criteriaMatched,
    explanation,
  };
}

async function generateSessionSkillReport({ sessionId, companyId }) {
  const session = await ExamSession.findById(sessionId).populate('candidateId', 'name email').lean();
  if (!session) throw new HttpError(404, 'Exam session not found');
  const exam = await Exam.findOne({ _id: session.examId, companyId }).lean();
  if (!exam) throw new HttpError(404, 'Exam session not found');

  const [questions, submissions] = await Promise.all([
    Question.find({ examId: exam._id }).select('_id type marks topic difficulty skillTag').lean(),
    Submission.find({ sessionId: session._id }).select('questionId status score answer timeSpentSeconds').lean(),
  ]);

  const metrics = buildSkillMetrics({ exam, session, questions, submissions });
  const doc = await CandidateSkillReport.findOneAndUpdate(
    { sessionId: session._id },
    { $set: metrics },
    { upsert: true, new: true }
  );
  return doc;
}

module.exports = { buildSkillMetrics, generateSessionSkillReport, classifySkillLevel };

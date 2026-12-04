import { useCallback, useState, useEffect, useMemo } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, PieChart, Pie, Cell } from "recharts";
import http, { apiError, cachedGet, invalidateCache } from "@/utils/api";
import { useDebouncedValue } from "@/hooks/use-debounce";
import { PageHead, StatusPill, Empty, Stat, PaginationBar } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Download, Megaphone, PenLine, Loader2, Printer } from "lucide-react";

export default function ExamResults() {
  const { examId } = useParams();
  const [exam, setExam] = useState(null);
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [detail, setDetail] = useState(null);
  const [detailMedia, setDetailMedia] = useState([]);
  const [downloading, setDownloading] = useState(false);
  const [scoringSub, setScoringSub] = useState(null); // { id, marks, value, feedback }
  const [savingScore, setSavingScore] = useState(false);

  const load = useCallback((force = false) => {
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (debouncedSearch) params.set("search", debouncedSearch);
    cachedGet(`/results/exams/${examId}?${params.toString()}`, { ttlMs: 10000, force })
      .then(({ data }) => {
        setExam(data.exam);
        setRows(data.rows);
        if (data.summary) setSummary(data.summary);
        if (data.pagination) setPagination(data.pagination);
      })
      .catch((e) => toast.error(apiError(e)));
  }, [examId, page, debouncedSearch]);
  useEffect(() => { load(false); }, [load]);

  const openSession = async (sessionId) => {
    try {
      const [resDetail, resMedia] = await Promise.allSettled([
        http.get(`/results/sessions/${sessionId}`),
        http.get(`/security/sessions/${sessionId}/media`),
      ]);
      if (resDetail.status === "fulfilled") setDetail(resDetail.value.data);
      else throw resDetail.reason;
      setDetailMedia(resMedia.status === "fulfilled" ? (resMedia.value.data.media || []) : []);
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const submitScore = async (e) => {
    e.preventDefault();
    if (!scoringSub || savingScore) return;
    const value = Number(scoringSub.value);
    if (!Number.isFinite(value) || value < 0 || value > scoringSub.marks) {
      toast.error(`Score must be between 0 and ${scoringSub.marks}`);
      return;
    }
    setSavingScore(true);
    try {
      await http.put(`/results/submissions/${scoringSub.id}`, {
        score: value,
        feedback: scoringSub.feedback || "Manually reviewed",
      });
      toast.success("Score saved");
      setScoringSub(null);
      invalidateCache(`/results/exams/${examId}`);
      if (detail) openSession(detail.session._id);
      load(true);
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSavingScore(false);
    }
  };

  const downloadCsv = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const resp = await http.get(`/results/exams/${examId}/csv`, { responseType: "blob" });
      const url = URL.createObjectURL(new Blob([resp.data], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `examguard-results-${examId}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setDownloading(false);
    }
  };

  const release = async () => {
    try {
      await http.put(`/results/exams/${examId}/release`);
      toast.success("Results released to candidates");
      invalidateCache(`/results/exams/${examId}`);
      load(true);
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const submitted = rows.filter((r) => r.status === "submitted");

  const scoreBuckets = useMemo(() => {
    const buckets = [
      { range: "0–24%", count: 0 },
      { range: "25–49%", count: 0 },
      { range: "50–74%", count: 0 },
      { range: "75–100%", count: 0 },
    ];
    for (const r of rows) {
      const pct = r.maxScore > 0 ? Math.round((r.totalScore / r.maxScore) * 100) : 0;
      if (pct < 25) buckets[0].count += 1;
      else if (pct < 50) buckets[1].count += 1;
      else if (pct < 75) buckets[2].count += 1;
      else buckets[3].count += 1;
    }
    return buckets;
  }, [rows]);

  const riskData = useMemo(() => {
    const dist = summary?.riskDistribution;
    if (dist) {
      return [
        { name: "Low", value: dist.low || 0, color: "#10b981" },
        { name: "Medium", value: dist.medium || 0, color: "#f59e0b" },
        { name: "High", value: dist.high || 0, color: "#f97316" },
        { name: "Critical", value: dist.critical || 0, color: "#ef4444" },
      ].filter((d) => d.value > 0);
    }
    const total = summary?.totalSessions ?? rows.length;
    const flagged = summary?.flaggedSessions ?? rows.filter((r) => r.openAlerts > 0).length;
    const clear = Math.max(0, total - flagged);
    return [
      { name: "Clear", value: clear, color: "#10b981" },
      { name: "Flagged", value: flagged, color: "#f59e0b" },
    ];
  }, [summary, rows]);

  if (!exam) return <p className="py-16 text-center text-sm text-muted-foreground" data-testid="results-loading">Loading results…</p>;

  return (
    <div data-testid="exam-results-page">
      <PageHead
        title={`Results — ${exam.title}`}
        subtitle="Scores are computed by the backend. Academic scores and security-review indicators are kept separate."
        right={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button variant="outline" onClick={() => window.print()} data-testid="print-results-button" className="gap-2">
              <Printer className="h-4 w-4" /> Print / PDF Report
            </Button>
            <Button variant="outline" onClick={downloadCsv} disabled={downloading} data-testid="download-csv-button" className="gap-2">
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} CSV
            </Button>
            {exam.resultVisibility === "manual" && !exam.resultsReleased && (
              <Button onClick={release} data-testid="release-results-button" className="gap-2"><Megaphone className="h-4 w-4" /> Release results</Button>
            )}
          </div>
        }
      />

      {exam.resultVisibility === "manual" && (
        <p className="mb-6 text-xs text-muted-foreground" data-testid="visibility-note">
          Result visibility: manual release {exam.resultsReleased ? "(released)" : "(not yet released to candidates)"}.
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
        <Stat label="Registered" value={summary?.registeredCandidates ?? rows.length} testid="stat-registered" />
        <Stat label="Completed" value={summary?.completed ?? submitted.length} testid="stat-completed" />
        <Stat label="Avg score" value={`${summary?.avgScore ?? 0} / ${exam.totalMarks}`} testid="stat-avg-score" />
        <Stat label="High / Low" value={`${summary?.highestScore ?? 0} / ${summary?.lowestScore ?? 0}`} testid="stat-high-low" />
        <Stat label="Pass rate (≥40%)" value={`${summary?.passRate ?? 0}% (${summary?.passCount ?? 0}P/${summary?.failCount ?? 0}F)`} testid="stat-pass-rate" />
        <Stat label="Flagged sessions" value={summary?.flaggedSessions ?? 0} testid="stat-flagged" />
        <Stat label="Awaiting review" value={summary?.pendingManual ?? rows.reduce((a, r) => a + r.pendingManual, 0)} testid="stat-pending" />
      </div>

      {rows.length > 0 && (
        <div className="mb-6 grid gap-4 md:grid-cols-2" data-testid="results-analytics-charts">
          <div className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 font-display text-sm font-semibold">Score distribution (current page)</h2>
            <div className="h-48 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={scoreBuckets}>
                  <XAxis dataKey="range" tick={{ fontSize: 12 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#2563eb" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="rounded-xl border bg-card p-4">
            <h2 className="mb-3 font-display text-sm font-semibold">Risk-level distribution</h2>
            <div className="h-48 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={riskData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={64} label>
                    {riskData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {summary?.questionAnalytics?.length > 0 && (
        <div className="mb-6 rounded-xl border bg-card p-4" data-testid="question-analytics-card">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold">Question-wise analytics</h2>
            {summary?.incidentDistribution?.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Incident mix:{" "}
                {summary.incidentDistribution.map((c) => `${c.category}: ${c.count}`).join(" · ")}
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Question</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Avg score</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {summary.questionAnalytics.map((q) => (
                  <TableRow key={String(q.questionId)}>
                    <TableCell className="font-mono text-xs">Q{q.index}</TableCell>
                    <TableCell className="max-w-md truncate text-sm">{q.text}</TableCell>
                    <TableCell className="uppercase text-xs text-muted-foreground">{q.type}</TableCell>
                    <TableCell>{q.attempts}</TableCell>
                    <TableCell>{q.avgScore} / {q.marks}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      <div className="mb-4 print:hidden">
        <input
          type="search"
          placeholder="Search candidate name or email…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          className="w-full max-w-xs rounded-lg border bg-card px-3 py-2 text-sm outline-none focus:ring-2 ring-primary"
          data-testid="results-search-input"
        />
      </div>

      {rows.length === 0 ? (
        <Empty title="No attempts yet" hint="Results appear here once candidates register and take the examination." />
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="results-table-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rank</TableHead>
                  <TableHead>Candidate</TableHead>
                  <TableHead>Score</TableHead>
                  <TableHead>MCQ / Coding / Desc. / Apt.</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Security review</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={String(r.sessionId)} data-testid={`result-row-${r.email}`} className="cursor-pointer" onClick={() => openSession(r.sessionId)}>
                    <TableCell className="font-display font-bold">{r.rank ?? "—"}</TableCell>
                    <TableCell>
                      <p className="font-medium">{r.name}</p>
                      <p className="text-xs text-muted-foreground">{r.email}</p>
                    </TableCell>
                    <TableCell className="font-semibold">{r.totalScore} <span className="text-xs font-normal text-muted-foreground">/ {r.maxScore}</span></TableCell>
                    <TableCell className="text-xs">{r.breakdown.mcq || 0} / {r.breakdown.coding || 0} / {r.breakdown.descriptive || 0} / {r.breakdown.aptitude || 0}</TableCell>
                    <TableCell className="text-xs">{r.timeTakenMin != null ? `${r.timeTakenMin} min` : "—"}</TableCell>
                    <TableCell><StatusPill status={r.status} /></TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}><StatusPill status={r.securityStatus} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <PaginationBar page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onPageChange={setPage} />
        </>
      )}

      <Dialog open={!!detail} onOpenChange={(v) => { if (!v) { setDetail(null); setDetailMedia([]); } }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle data-testid="session-detail-title">Attempt — {detail?.candidate?.email}</DialogTitle></DialogHeader>
          {detail && (
            <div className="space-y-4" data-testid="session-detail">
              {detailMedia.length > 0 && (
                <div className="rounded-lg border p-3" data-testid="result-session-media">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Saved camera, video &amp; audio captures ({detailMedia.length})
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {detailMedia.map((m) => {
                      const src = m.src || m.objectUrl || m.dataUrl;
                      return (
                        <div key={m._id} className="rounded border p-2 text-xs">
                          <div className="mb-1 flex justify-between text-[11px] text-muted-foreground">
                            <span className="font-semibold uppercase text-foreground">{m.kind} · {m.trigger}</span>
                            <span>{new Date(m.capturedAt).toLocaleTimeString()}</span>
                          </div>
                          {m.kind === "snapshot" && <img src={src} alt={`Capture ${m.trigger}`} className="h-32 w-full rounded object-cover" />}
                          {m.kind === "video" && <video src={src} controls className="h-32 w-full rounded bg-black" />}
                          {m.kind === "audio" && <audio src={src} controls className="w-full" />}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {detail.submissions.length === 0 && <p className="text-sm text-muted-foreground">No answers were saved for this session.</p>}
              {detail.submissions.map((s) => (
                <div key={s.id} className="rounded-lg border p-4" data-testid={`submission-${s.id}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">{s.question?.text}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{s.question?.type} · {s.question?.marks} marks</p>
                    </div>
                    <span className="font-display text-lg font-bold" data-testid="submission-score">{s.score} / {s.question?.marks}</span>
                  </div>
                  {s.question?.type === "descriptive" && (
                    <>
                      <p className="mt-2 whitespace-pre-wrap rounded bg-muted p-3 text-sm" data-testid="descriptive-answer">{s.answer?.text || "(no answer)"}</p>
                      {s.question?.modelAnswer && <p className="mt-2 text-xs text-muted-foreground">Model answer: {s.question.modelAnswer}</p>}
                      {s.status === "pending_review" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="mt-2 gap-2"
                          data-testid="score-descriptive-button"
                          onClick={() => setScoringSub({ id: s.id, marks: s.question.marks, value: String(s.score ?? 0), feedback: "Manually reviewed" })}
                        >
                          <PenLine className="h-4 w-4" /> Score this answer
                        </Button>
                      )}
                    </>
                  )}
                  {s.question?.type === "coding" && (
                    <>
                      <pre className="mt-2 overflow-x-auto rounded bg-[#0B1220] p-3 text-xs text-slate-100" data-testid="coding-answer">{s.answer?.code || "(no code)"}</pre>
                      <p className="mt-1 text-xs text-muted-foreground" data-testid="coding-feedback">{s.feedback || s.autoFeedback}</p>
                    </>
                  )}
                  {(s.question?.type === "mcq" || s.question?.type === "aptitude") && (
                    <p className="mt-2 text-sm">Selected: {s.answer?.selected != null ? s.question?.options?.[s.answer.selected] : "(not answered)"} · {s.feedback || s.autoFeedback}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!scoringSub} onOpenChange={(v) => !v && setScoringSub(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Score descriptive answer</DialogTitle></DialogHeader>
          {scoringSub && (
            <form onSubmit={submitScore} className="space-y-4">
              <div>
                <Label>Score (0 – {scoringSub.marks})</Label>
                <input
                  type="number"
                  min={0}
                  max={scoringSub.marks}
                  step="0.5"
                  required
                  className="mt-1.5 w-full rounded-lg border px-3 py-2 text-sm"
                  value={scoringSub.value}
                  onChange={(e) => setScoringSub((x) => ({ ...x, value: e.target.value }))}
                />
              </div>
              <div>
                <Label>Reviewer feedback</Label>
                <input
                  className="mt-1.5 w-full rounded-lg border px-3 py-2 text-sm"
                  value={scoringSub.feedback}
                  onChange={(e) => setScoringSub((x) => ({ ...x, feedback: e.target.value }))}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setScoringSub(null)}>Cancel</Button>
                <Button type="submit" disabled={savingScore} className="gap-2">
                  {savingScore && <Loader2 className="h-4 w-4 animate-spin" />} Save score
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

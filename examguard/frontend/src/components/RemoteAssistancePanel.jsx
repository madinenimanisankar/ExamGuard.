import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import http, { apiError, BACKEND_URL, SSE_URL } from "@/utils/api";
import { useDebouncedValue } from "@/hooks/use-debounce";
import { Stat, StatusPill, PaginationBar } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RefreshCw, Download, ShieldAlert, Loader2, Activity, Laptop2 } from "lucide-react";

const RISK_STYLES = {
  low: "border-emerald-200 bg-emerald-50 text-emerald-700",
  moderate: "border-amber-200 bg-amber-50 text-amber-800",
  elevated: "border-orange-200 bg-orange-50 text-orange-800",
  high: "border-red-200 bg-red-50 text-red-700",
  critical: "border-red-400 bg-red-600 text-white",
};

const STAGE_LABELS = {
  installed: "Installed (inactive)",
  running: "Process running",
  network_active: "Network active",
  session_suspected: "Session suspected",
  session_confirmed: "CONFIRMED SESSION",
};

const REVIEW_OPTIONS = ["under_review", "escalated", "resolved", "false_positive"];

export default function RemoteAssistancePanel() {
  const [summary, setSummary] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [riskFilter, setRiskFilter] = useState("");
  const [reviewFilter, setReviewFilter] = useState("");
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: "25" });
      if (riskFilter) qs.set("riskLevel", riskFilter);
      if (reviewFilter) qs.set("reviewStatus", reviewFilter);
      if (confirmedOnly) qs.set("confirmedOnly", "true");
      if (debouncedSearch) qs.set("search", debouncedSearch);

      const [sumRes, listRes] = await Promise.all([
        http.get("/admin/security/remote-access/summary"),
        http.get(`/admin/security/remote-access?${qs.toString()}`),
      ]);
      setSummary(sumRes.data);
      setIncidents(listRes.data.incidents || []);
      if (listRes.data.pagination) setPagination(listRes.data.pagination);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setLoading(false);
    }
  }, [page, riskFilter, reviewFilter, confirmedOnly, debouncedSearch]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let closed = false;
    const es = new EventSource(`${SSE_URL}/api/security/stream`, { withCredentials: true });
    const refresh = () => {
      if (!closed) loadData();
    };
    es.addEventListener("remote_access_update", refresh);
    es.addEventListener("remote_access_reviewed", refresh);
    es.addEventListener("session_update", refresh);
    return () => {
      closed = true;
      es.close();
    };
  }, [loadData]);

  const openDetail = async (id) => {
    setDetailLoading(true);
    setDetail({ loading: true });
    try {
      const { data } = await http.get(`/admin/security/remote-access/${id}`);
      setDetail(data);
    } catch (e) {
      setDetail(null);
      toast.error(apiError(e));
    } finally {
      setDetailLoading(false);
    }
  };

  const submitReview = async (status) => {
    const id = detail?.incident?._id;
    if (!id || reviewBusy) return;
    setReviewBusy(true);
    try {
      await http.patch(`/admin/security/remote-access/${id}/review`, {
        status,
        note: reviewNote,
      });
      toast.success(`Incident updated to ${status.replace("_", " ")}`);
      setReviewNote("");
      await Promise.all([openDetail(id), loadData()]);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setReviewBusy(false);
    }
  };

  const exportCsv = () => {
    const qs = new URLSearchParams();
    if (riskFilter) qs.set("riskLevel", riskFilter);
    if (reviewFilter) qs.set("reviewStatus", reviewFilter);
    if (confirmedOnly) qs.set("confirmedOnly", "true");
    window.open(`${BACKEND_URL}/api/admin/security/remote-access/export?${qs.toString()}`, "_blank", "noopener");
  };

  const filterCls = "rounded-lg border bg-card px-3 py-2 text-sm outline-none focus:ring-2 ring-primary";

  return (
    <div className="space-y-6" data-testid="remote-assistance-panel">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Monitored candidates" value={summary?.totalMonitoredCandidates ?? 0} testid="ra-stat-monitored" />
        <Stat label="Healthy agents" value={summary?.healthyAgents ?? 0} testid="ra-stat-healthy" />
        <Stat label="Monitoring interruptions" value={summary?.monitoringInterruptions ?? 0} testid="ra-stat-interruptions" />
        <Stat label="Detected remote apps" value={summary?.detectedRemoteApplications ?? 0} testid="ra-stat-detected" />
        <Stat label="Confirmed sessions" value={summary?.confirmedRemoteSessions ?? 0} testid="ra-stat-confirmed" />
        <Stat label="High-risk incidents" value={summary?.highRiskIncidents ?? 0} testid="ra-stat-high" />
        <Stat label="Critical incidents" value={summary?.criticalIncidents ?? 0} testid="ra-stat-critical" />
        <Stat label="Pending HR reviews" value={summary?.pendingHrInvestigations ?? 0} testid="ra-stat-pending" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search app, process, or evidence…"
            className={filterCls}
            data-testid="ra-search-input"
          />
          <select
            value={riskFilter}
            onChange={(e) => { setRiskFilter(e.target.value); setPage(1); }}
            className={filterCls}
            data-testid="ra-risk-filter"
          >
            <option value="">All risk levels</option>
            <option value="critical">Critical (80-100)</option>
            <option value="high">High (60-79)</option>
            <option value="elevated">Elevated (40-59)</option>
            <option value="moderate">Moderate (20-39)</option>
            <option value="low">Low (0-19)</option>
          </select>
          <select
            value={reviewFilter}
            onChange={(e) => { setReviewFilter(e.target.value); setPage(1); }}
            className={filterCls}
            data-testid="ra-review-filter"
          >
            <option value="">All review states</option>
            <option value="new">New</option>
            <option value="under_review">Under review</option>
            <option value="escalated">Escalated</option>
            <option value="resolved">Resolved</option>
            <option value="false_positive">False positive</option>
          </select>
          <label className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={confirmedOnly}
              onChange={(e) => { setConfirmedOnly(e.target.checked); setPage(1); }}
              data-testid="ra-confirmed-checkbox"
            />
            Confirmed sessions only
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={loadData} className="gap-1.5" data-testid="ra-refresh-btn">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv} className="gap-1.5" data-testid="ra-export-btn">
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
        </div>
      </div>

      {loading && incidents.length === 0 ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : incidents.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground" data-testid="ra-empty">
          <ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground/60" />
          <p className="mt-2 font-medium text-foreground">No remote-assistance incidents match these filters.</p>
          <p className="mt-1 text-xs">Companion Agent detections, renamed binaries, and remote session confirmations appear here in real time.</p>
        </div>
      ) : (
        <div className="space-y-3" data-testid="ra-incidents-list">
          {incidents.map((inc) => (
            <button
              type="button"
              key={inc._id}
              onClick={() => openDetail(inc._id)}
              data-testid={`ra-incident-card-${inc._id}`}
              className="w-full rounded-xl border bg-card p-4 text-left transition hover:border-primary/50 hover:shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${RISK_STYLES[inc.riskLevel] || RISK_STYLES.low}`}>
                    {inc.riskLevel} · {inc.riskScore}/100
                  </span>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${inc.confirmedSession ? "border-red-300 bg-red-50 text-red-800" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                    {STAGE_LABELS[inc.sessionStage] || inc.sessionStage}
                  </span>
                  <StatusPill status={inc.review?.status || "new"} />
                  <span className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700">
                    Confidence {Math.round((inc.confidence || 0) * 100)}%
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {inc.lastSeenAt ? new Date(inc.lastSeenAt).toLocaleString() : ""}
                </span>
              </div>

              <div className="mt-2.5 grid gap-2 sm:grid-cols-3 text-xs">
                <div>
                  <p className="font-semibold text-sm text-foreground">{inc.application}</p>
                  <p className="font-mono text-muted-foreground">{inc.processName || "—"}</p>
                </div>
                <div>
                  <p className="font-medium text-foreground">{inc.candidateId?.name || "Candidate"} ({inc.candidateId?.email || "—"})</p>
                  <p className="text-muted-foreground">{inc.examId?.title || "Exam"} · {inc.companyId?.name || "Company"}</p>
                </div>
                <div>
                  <p className="flex items-center gap-1 text-foreground">
                    <Laptop2 className="h-3.5 w-3.5 text-muted-foreground" />
                    {inc.sessionId?.agentHostInfo?.platform || "windows"} · Agent: <strong>{inc.agentHealth}</strong>
                  </p>
                  <p className="text-muted-foreground">Methods: {(inc.detectionMethods || []).join(", ") || "os_process"}</p>
                </div>
              </div>

              {inc.explanation && (
                <p className="mt-2 line-clamp-2 rounded-lg bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
                  {inc.explanation}
                </p>
              )}
            </button>
          ))}
          <PaginationBar page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onPageChange={setPage} />
        </div>
      )}

      <Dialog open={!!detail} onOpenChange={(v) => !v && setDetail(null)}>
        <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              {detail?.incident?.application || "Incident investigation"}
            </DialogTitle>
          </DialogHeader>
          {detailLoading || !detail?.incident ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          ) : (
            <div className="space-y-5 text-xs" data-testid="ra-incident-detail-modal">
              <div className="grid gap-3 rounded-xl border p-3.5 sm:grid-cols-2">
                <div>
                  <p className="text-muted-foreground">Candidate &amp; Exam</p>
                  <p className="font-semibold text-sm">{detail.incident.candidateId?.email} · {detail.incident.examId?.title}</p>
                  <p className="mt-1 text-muted-foreground">Session stage: <strong>{STAGE_LABELS[detail.incident.sessionStage] || detail.incident.sessionStage}</strong></p>
                </div>
                <div>
                  <p className="text-muted-foreground">Process Identity</p>
                  <p className="font-mono font-semibold">{detail.incident.processName}</p>
                  {detail.incident.processIdentity?.originalFilename && (
                    <p>OriginalFilename: <span className="font-mono">{detail.incident.processIdentity.originalFilename}</span></p>
                  )}
                  {detail.incident.processIdentity?.executablePath && (
                    <p className="truncate font-mono text-muted-foreground" title={detail.incident.processIdentity.executablePath}>
                      Path: {detail.incident.processIdentity.executablePath}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <h4 className="mb-1.5 font-semibold uppercase tracking-wide text-muted-foreground">Risk Assessment Breakdown ({detail.incident.riskScore}/100)</h4>
                <p className="rounded-lg border bg-muted/30 p-3">{detail.incident.explanation}</p>
              </div>

              {(detail.incident.networkConnections || []).length > 0 && (
                <div>
                  <h4 className="mb-1.5 font-semibold uppercase tracking-wide text-muted-foreground">Process-Attributed Network Sockets</h4>
                  <div className="space-y-1">
                    {detail.incident.networkConnections.map((c, idx) => (
                      <div key={idx} className="rounded border px-3 py-1.5 font-mono">
                        {c.protocol} {c.localAddress} -&gt; {c.remoteAddress} ({c.state}, port {c.port})
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4 className="mb-1.5 font-semibold uppercase tracking-wide text-muted-foreground">Evidence Timeline ({detail.incident.evidence?.length || 0})</h4>
                <div className="max-h-44 space-y-1.5 overflow-y-auto">
                  {(detail.incident.evidence || []).map((ev, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded border px-3 py-2">
                      <div>
                        <span className="font-semibold uppercase">{ev.check}</span>
                        <p className="text-muted-foreground">{ev.detail}</p>
                      </div>
                      <span className="shrink-0 text-muted-foreground">{ev.at ? new Date(ev.at).toLocaleTimeString() : ""}</span>
                    </div>
                  ))}
                </div>
              </div>

              {(detail.heartbeats || []).length > 0 && (
                <div>
                  <h4 className="mb-1.5 font-semibold uppercase tracking-wide text-muted-foreground">Agent Heartbeat Health ({detail.heartbeats.length})</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.heartbeats.slice(0, 10).map((hb) => (
                      <span key={hb._id} className={`rounded border px-2 py-1 font-mono text-[11px] ${hb.status === "healthy" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
                        {hb.status} · v{hb.agentVersion} · {new Date(hb.observedAt).toLocaleTimeString()}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {(detail.incident.review?.history || []).length > 0 && (
                <div>
                  <h4 className="mb-1.5 font-semibold uppercase tracking-wide text-muted-foreground">Immutable Review History</h4>
                  <div className="space-y-1">
                    {detail.incident.review.history.map((h, i) => (
                      <div key={i} className="rounded border bg-muted/20 px-3 py-1.5">
                        <span className="font-semibold uppercase">{h.status}</span> by {h.byEmail} at {new Date(h.at).toLocaleString()}
                        {h.note && <p className="text-muted-foreground">{h.note}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2 rounded-xl border p-3.5" data-testid="ra-review-box">
                <p className="font-semibold">HR / Admin Investigation Decision</p>
                <input
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Add investigation notes (appended immutably to review history)…"
                  className="w-full rounded-lg border bg-background px-3 py-2 text-xs"
                  data-testid="ra-review-note-input"
                />
                <div className="flex flex-wrap gap-2">
                  {REVIEW_OPTIONS.map((opt) => (
                    <Button
                      key={opt}
                      size="sm"
                      variant={opt === "escalated" ? "destructive" : "outline"}
                      disabled={reviewBusy}
                      onClick={() => submitReview(opt)}
                      data-testid={`ra-review-btn-${opt}`}
                      className="capitalize"
                    >
                      {opt.replace("_", " ")}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

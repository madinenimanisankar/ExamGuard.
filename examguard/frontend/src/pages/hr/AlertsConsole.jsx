import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import http, { apiError, SSE_URL, cachedGet, invalidateCache } from "@/utils/api";
import { useDebouncedValue } from "@/hooks/use-debounce";
import { RiskBadge, StatusPill, PaginationBar } from "@/components/bits";
import RemoteAssistancePanel from "@/components/RemoteAssistancePanel";
import { Button } from "@/components/ui/button";
import { Radar, ShieldAlert, RefreshCw, Loader2, Download, X } from "lucide-react";

const REVIEW_STATES = ["new", "under_review", "resolved", "inconclusive"];
const RISK_LEVELS = ["low", "medium", "high", "critical"];

function resolveAlertSource(evidence = []) {
  if (evidence.some((e) => e.source === "simulation")) {
    return { label: "Simulated Demo", cls: "border-amber-200 bg-amber-50 text-amber-800" };
  }
  if (evidence.some((e) => e.source === "agent")) {
    return { label: "Companion Agent", cls: "border-violet-200 bg-violet-50 text-violet-700" };
  }
  return { label: "Browser signal", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" };
}

function sourceBadgeLabel(source) {
  if (source === "simulation") return "Simulated Demo";
  if (source === "agent") return "Companion Agent";
  return "Browser signal";
}

export default function AlertsConsole() {
  const [alerts, setAlerts] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [exams, setExams] = useState([]);
  const [examFilter, setExamFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [riskLevelFilter, setRiskLevelFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [selected, setSelected] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [reviewing, setReviewing] = useState(false);
  const [bulkReviewing, setBulkReviewing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [consoleView, setConsoleView] = useState("alerts");

  const load = useCallback((force = false) => {
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (examFilter) params.set("examId", examFilter);
    if (statusFilter) params.set("status", statusFilter);
    if (riskLevelFilter) params.set("riskLevel", riskLevelFilter);
    if (sourceFilter) params.set("source", sourceFilter);
    if (debouncedSearch) params.set("search", debouncedSearch);
    const url = `/security/alerts?${params.toString()}`;
    cachedGet(url, { ttlMs: 8000, force })
      .then(({ data }) => {
        setAlerts(data.alerts);
        if (data.pagination) setPagination(data.pagination);
      })
      .catch((e) => toast.error(apiError(e)));
  }, [examFilter, statusFilter, riskLevelFilter, sourceFilter, debouncedSearch, page]);

  useEffect(() => {
    cachedGet("/exams", { ttlMs: 20000 }).then(({ data }) => setExams(data.exams)).catch(() => {});
  }, []);

  useEffect(() => { load(true); }, [load]);

  useEffect(() => {
    let es = null;
    let closed = false;
    let retryTimer = null;
    let backoffMs = 1000;
    const connect = () => {
      if (closed) return;
      const url = `${SSE_URL}/api/security/stream${examFilter ? `?examId=${encodeURIComponent(examFilter)}` : ""}`;
      es = new EventSource(url, { withCredentials: true });
      es.addEventListener("connected", () => { backoffMs = 1000; });
      const onUpdate = () => load(true);
      es.addEventListener("alert_update", onUpdate);
      es.addEventListener("alert_reviewed", onUpdate);
      es.onerror = () => {
        es.close();
        if (!closed) {
          retryTimer = setTimeout(connect, backoffMs);
          backoffMs = Math.min(backoffMs * 2, 15000);
        }
      };
    };
    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (es) es.close();
    };
  }, [examFilter, load]);

  const review = async (alertId, status) => {
    if (reviewing) return;
    setReviewing(true);
    try {
      await http.post(`/security/alerts/${alertId}/review`, {
        status,
        note: status === "under_review" ? "Review started" : undefined,
      });
      toast.success(`Alert marked ${status.replace("_", " ")}`);
      invalidateCache("/security/alerts");
      invalidateCache("/exams");
      load(true);
      setSelected(null);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setReviewing(false);
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const bulkReview = async (status) => {
    if (bulkReviewing || selectedIds.length === 0) return;
    setBulkReviewing(true);
    try {
      const { data } = await http.post("/security/alerts/bulk-review", { alertIds: selectedIds, status });
      toast.success(`Updated ${data.updated} alert(s) to ${status.replace("_", " ")}`);
      invalidateCache("/security/alerts");
      invalidateCache("/exams");
      setSelectedIds([]);
      setSelected(null);
      load(true);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBulkReviewing(false);
    }
  };

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (examFilter) params.set("examId", examFilter);
      if (statusFilter) params.set("status", statusFilter);
      if (riskLevelFilter) params.set("riskLevel", riskLevelFilter);
      if (sourceFilter) params.set("source", sourceFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      const res = await http.get(`/security/alerts/export?${params.toString()}`, { responseType: "blob" });
      const url = URL.createObjectURL(new Blob([res.data], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `alerts-export-${Date.now()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Alerts exported to CSV");
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters = examFilter || statusFilter || riskLevelFilter || sourceFilter || search;

  return (
    <div className="mx-auto max-w-7xl py-2" data-testid="alerts-console">
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2.5 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl" data-testid="alerts-title">
            <Radar className="h-7 w-7 text-blue-600" /> Security alerts console
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
            Technical detections generated by the rule engine — each alert lists its reasons. A detection is{" "}
            <span className="font-semibold text-slate-800">not a finding of misconduct</span>; reviewers decide.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <div className="inline-flex rounded-lg border bg-white p-0.5">
            <button
              type="button"
              onClick={() => setConsoleView("alerts")}
              data-testid="view-all-alerts-tab"
              className={`rounded-md px-3 py-1 text-xs font-medium ${consoleView === "alerts" ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900"}`}
            >
              Security Alerts
            </button>
            <button
              type="button"
              onClick={() => setConsoleView("remote")}
              data-testid="view-remote-assistance-tab"
              className={`rounded-md px-3 py-1 text-xs font-medium ${consoleView === "remote" ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900"}`}
            >
              Remote Assistance
            </button>
          </div>
          <Button size="sm" onClick={() => load(true)} data-testid="alerts-refresh-button" className="gap-2">
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting || !alerts?.length} data-testid="alerts-export-button" className="gap-2">
            <Download className="h-4 w-4" /> {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        </div>
      </div>

      {consoleView === "remote" ? (
        <RemoteAssistancePanel />
      ) : (
        <>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input
          type="search"
          placeholder="Search candidate name or email…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          data-testid="alert-search-input"
          className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-700 shadow-2xs focus:border-blue-600 focus:outline-none"
        />
        <select
          data-testid="alert-exam-filter"
          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
          value={examFilter}
          onChange={(e) => { setExamFilter(e.target.value); setPage(1); }}
        >
          <option value="">All examinations</option>
          {exams.map((x) => <option key={x._id} value={x._id}>{x.title}</option>)}
        </select>

        <select
          data-testid="alert-status-filter"
          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
        >
          <option value="">All statuses</option>
          {REVIEW_STATES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
        </select>

        <select
          data-testid="alert-risk-filter"
          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
          value={riskLevelFilter}
          onChange={(e) => { setRiskLevelFilter(e.target.value); setPage(1); }}
        >
          <option value="">All risk levels</option>
          {RISK_LEVELS.map((r) => <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>)}
        </select>

        <select
          data-testid="alert-source-filter"
          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700"
          value={sourceFilter}
          onChange={(e) => { setSourceFilter(e.target.value); setPage(1); }}
        >
          <option value="">All sources</option>
          <option value="browser">Browser signal</option>
          <option value="agent">Companion Agent</option>
        </select>

        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { setExamFilter(""); setStatusFilter(""); setRiskLevelFilter(""); setSourceFilter(""); setSearch(""); setPage(1); }}
            data-testid="clear-filters-button"
            className="gap-1.5"
          >
            <X className="h-3.5 w-3.5" /> Clear filters
          </Button>
        )}
      </div>

      {selectedIds.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs" data-testid="bulk-review-bar">
          <span className="font-semibold text-blue-900">{selectedIds.length} alert(s) selected</span>
          <div className="flex flex-wrap gap-2">
            {["under_review", "resolved", "inconclusive"].map((s) => (
              <Button key={s} size="sm" variant="outline" disabled={bulkReviewing} onClick={() => bulkReview(s)} className="capitalize">
                Mark {s.replace("_", " ")}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds([])}>Clear</Button>
          </div>
        </div>
      )}

      {alerts === null ? (
        <div className="space-y-3" data-testid="alerts-loading">
          {[0, 1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-xl border bg-white" />)}
        </div>
      ) : alerts.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white py-16 text-center shadow-2xs" data-testid="no-alerts">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <p className="font-display text-base font-bold text-slate-900">No alerts match this filter</p>
          <p className="max-w-md text-sm text-slate-500">
            Alerts appear automatically when browser monitoring, webcam face/audio checks, or Companion Agent rules cross risk thresholds.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-5">
          <div className="space-y-3 lg:col-span-3">
            {alerts.map((a) => (
              <button
                key={a._id}
                data-testid={`alert-card-${a._id}`}
                onClick={() => setSelected(a)}
                className={`w-full rounded-xl border bg-white p-5 text-left transition-all hover:border-slate-300 hover:shadow-sm ${
                  selected?._id === a._id ? "border-blue-600 ring-2 ring-blue-600/15" : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Select alert ${a._id}`}
                    checked={selectedIds.includes(a._id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleSelect(a._id)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <RiskBadge level={a.riskLevel} score={a.riskScore} />
                  <StatusPill status={a.status} />
                  {(() => {
                    const src = resolveAlertSource(a.evidence);
                    return (
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${src.cls}`} data-testid="alert-source-tag">
                        {src.label}
                      </span>
                    );
                  })()}
                </div>
                <p className="mt-3 text-base font-bold text-slate-900" data-testid="alert-candidate">
                  {a.candidateId?.email || "candidate"} — {a.examId?.title}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {new Date(a.createdAt).toLocaleString()} · category: {String(a.category || "mixed").replace(/_/g, " ")}
                </p>
              </button>
            ))}
            <PaginationBar page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onPageChange={setPage} />
          </div>

          <div className="lg:col-span-2">
            {selected ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-2xs" data-testid="alert-detail">
                <h2 className="font-display text-base font-bold text-slate-900" data-testid="alert-detail-title">
                  Why this alert fired
                </h2>
                <ul className="mt-3 space-y-2" data-testid="alert-reasons">
                  {selected.reasons?.map((r, i) => (
                    <li key={i} className="flex items-start gap-2 rounded-lg bg-slate-100/80 p-3 text-xs font-medium text-slate-700">
                      <span className="font-bold text-blue-600">+</span>
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>

                <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-slate-400">Evidence</h3>
                <div className="mt-2 space-y-1.5" data-testid="alert-evidence">
                  {selected.evidence?.map((e, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-700">
                      <div className="min-w-0">
                        <p className="font-medium">
                          {String(e.eventType || e.type || "event").replace(/_/g, " ")}
                          {e.meta?.processName ? ` — ${e.meta.processName}` : ""}
                        </p>
                        {e.meta?.detail && (
                          <p className="mt-0.5 break-words text-[11px] text-slate-500">{e.meta.detail}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${e.source === "simulation" ? "bg-amber-100 text-amber-800" : e.source === "agent" ? "bg-violet-100 text-violet-700" : "bg-emerald-100 text-emerald-800"}`}>
                          {sourceBadgeLabel(e.source)}
                        </span>
                        <span className="text-slate-400">{new Date(e.at).toLocaleTimeString()}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {selected.review?.notes?.length > 0 && (
                  <>
                    <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-slate-400">Reviewer notes</h3>
                    <div className="mt-2 space-y-1.5">
                      {selected.review.notes.map((n, i) => (
                        <p key={i} className="rounded-lg bg-slate-100/80 p-2.5 text-xs text-slate-700" data-testid="alert-note">
                          {n.text} — <span className="font-medium text-slate-900">{n.by}</span>
                        </p>
                      ))}
                    </div>
                  </>
                )}

                <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-slate-400">Review decision</h3>
                <div className="mt-2.5 grid grid-cols-2 gap-2" data-testid="review-actions">
                  {REVIEW_STATES.filter((s) => s !== "new").map((s) => (
                    <Button
                      key={s}
                      variant="outline"
                      size="sm"
                      disabled={reviewing}
                      className="gap-1.5 rounded-lg border-slate-200 bg-white text-xs font-medium capitalize text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                      data-testid={`review-${s}-button`}
                      onClick={() => review(selected._id, s)}
                    >
                      {reviewing && <Loader2 className="h-3 w-3 animate-spin" />}
                      {s.replace("_", " ")}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex h-full min-h-[260px] items-center justify-center rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500" data-testid="alert-detail-placeholder">
                Select an alert to see its explainable reasons, evidence and review actions.
              </div>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import http, { apiError, SSE_URL, invalidateCache } from "@/utils/api";
import { useDebouncedValue } from "@/hooks/use-debounce";
import { PageHead, StatusPill, RiskBadge, Empty, PaginationBar } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { RefreshCw, FlaskConical, SlidersHorizontal, Save, Loader2, Radio, Clock } from "lucide-react";

const SIM_TYPES = [
  { id: "prohibited_app", label: "Prohibited app (e.g. AnyDesk)" },
  { id: "remote_desktop", label: "Remote desktop tool" },
  { id: "screen_share", label: "Screen sharing tool" },
];
const WEIGHT_KEYS = [
  "tab_hidden", "window_blur", "fullscreen_exit", "copy_attempt", "paste_attempt",
  "cut_attempt", "right_click", "shortcut_attempt", "page_unload", "multi_tab", "multi_monitor",
  "prohibited_app", "remote_desktop", "screen_share",
];

function riskLevelFor(score, th) {
  const medium = th?.medium ?? 40;
  const high = th?.high ?? 70;
  const critical = th?.critical ?? 90;
  if (score >= critical) return "critical";
  if (score >= high) return "high";
  if (score >= medium) return "medium";
  return "low";
}

export default function ExamMonitor() {
  const { examId } = useParams();
  const [sessions, setSessions] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [exam, setExam] = useState(null);
  const [settings, setSettings] = useState(null);
  const [sim, setSim] = useState({ sessionId: "", type: "prohibited_app", processName: "AnyDesk.exe" });
  const [busy, setBusy] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [timelineSession, setTimelineSession] = useState(null);
  const [timelineEvents, setTimelineEvents] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const loadSessions = useCallback(() => {
    const params = new URLSearchParams({ examId, page: String(page), limit: "25" });
    if (debouncedSearch) params.set("search", debouncedSearch);
    if (statusFilter) params.set("status", statusFilter);
    http.get(`/security/sessions?${params.toString()}`)
      .then(({ data }) => {
        setSessions(data.sessions);
        if (data.pagination) setPagination(data.pagination);
      })
      .catch((e) => toast.error(apiError(e)));
  }, [examId, page, debouncedSearch, statusFilter]);

  const load = useCallback(() => {
    http.get(`/exams/${examId}`).then(({ data }) => {
      setExam(data.exam);
      setSettings({
        fullscreenRequired: data.exam.monitoring?.fullscreenRequired || false,
        simulatorEnabled: data.exam.monitoring?.simulatorEnabled !== false,
        thresholds: { medium: 40, high: 70, critical: 90, ...(data.exam.monitoring?.thresholds || {}) },
        weights: WEIGHT_KEYS.reduce((acc, k) => ({ ...acc, [k]: data.exam.monitoring?.weights?.[k] ?? undefined }), {}),
        prohibitedList: (data.exam.monitoring?.prohibitedList || []).join(", "),
      });
    }).catch((e) => toast.error(apiError(e)));
    loadSessions();
  }, [examId, loadSessions]);

  useEffect(() => {
    load();
    const fallback = setInterval(loadSessions, 60000);
    return () => clearInterval(fallback);
  }, [load, loadSessions]);

  // Real-time SSE updates (< 10ms latency) via direct SSE_URL with reconnect backoff
  useEffect(() => {
    let es = null;
    let closed = false;
    let retryTimer = null;
    let backoffMs = 1000;

    const connect = () => {
      if (closed) return;
      es = new EventSource(`${SSE_URL}/api/security/stream?examId=${encodeURIComponent(examId)}`, { withCredentials: true });
      es.addEventListener("connected", () => {
        backoffMs = 1000;
        setLiveConnected(true);
      });
      es.addEventListener("heartbeat", () => setLiveConnected(true));
      es.onerror = () => {
        setLiveConnected(false);
        es.close();
        if (!closed) {
          retryTimer = setTimeout(connect, backoffMs);
          backoffMs = Math.min(backoffMs * 2, 15000);
        }
      };

      const onRisk = (ev) => {
        try {
          const d = JSON.parse(ev.data);
          setSessions((prev) => {
            const exists = prev.some((s) => (s.id || s._id) === d.sessionId);
            if (!exists) {
              loadSessions();
              return prev;
            }
            return prev.map((s) =>
              (s.id || s._id) === d.sessionId
                ? { ...s, riskScore: d.riskScore, peakRiskScore: d.peakRiskScore ?? s.peakRiskScore, alertsCount: d.alertsCount ?? s.alertsCount, lastActivityAt: d.lastActivityAt }
                : s
            );
          });
        } catch { /* ignore */ }
      };
      const onHeartbeat = (ev) => {
        setLiveConnected(true);
        try {
          const d = JSON.parse(ev.data);
          if (d.sessionId) {
            setSessions((prev) => prev.map((s) => ((s.id || s._id) === d.sessionId ? { ...s, lastActivityAt: d.lastActivityAt } : s)));
          }
        } catch { /* ignore */ }
      };
      es.addEventListener("session_update", onRisk);
      es.addEventListener("alert_update", onRisk);
      es.addEventListener("heartbeat", onHeartbeat);
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (es) es.close();
    };
  }, [examId, loadSessions]);

  const openTimeline = async (s) => {
    const sid = s.id || s._id;
    setTimelineSession(s);
    setTimelineLoading(true);
    try {
      const { data } = await http.get(`/security/sessions/${sid}/events`);
      setTimelineEvents(data.events || []);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setTimelineLoading(false);
    }
  };

  const saveSettings = async () => {
    if (savingRules) return;
    setSavingRules(true);
    try {
      await http.put(`/exams/${examId}/monitoring`, {
        monitoring: {
          fullscreenRequired: settings.fullscreenRequired,
          simulatorEnabled: settings.simulatorEnabled,
          thresholds: settings.thresholds,
          weights: settings.weights,
          prohibitedList: settings.prohibitedList.split(",").map((s) => s.trim()).filter(Boolean),
        },
      });
      invalidateCache("/exams");
      toast.success("Monitoring rules saved");
      load();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSavingRules(false);
    }
  };

  const runSimulation = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { data } = await http.post(`/exams/${examId}/security/simulate`, sim.sessionId ? sim : { type: sim.type, processName: sim.processName });
      toast.success(`${data.message} — risk ${data.riskScore} (${data.level})`, { duration: 6000 });
      invalidateCache("/security/alerts");
      loadSessions();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!exam || !settings) return <p className="py-16 text-center text-sm text-muted-foreground" data-testid="monitor-loading">Loading monitor…</p>;

  return (
    <div data-testid="exam-monitor-page">
      <PageHead
        title={`Live sessions — ${exam.title}`}
        subtitle="Candidate exam sessions with server-controlled timers and real-time risk scores."
        right={
          <div className="flex items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${liveConnected ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-600"}`} data-testid="sse-status">
              <Radio className={`h-3 w-3 ${liveConnected ? "animate-pulse" : ""}`} />
              {liveConnected ? "Live stream" : "Reconnecting"}
            </span>
            <Button variant="outline" size="sm" onClick={load} data-testid="refresh-sessions-button" className="gap-2"><RefreshCw className="h-4 w-4" /> Refresh</Button>
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap gap-3">
        <input
          type="search"
          placeholder="Search candidate name or email…"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          className="w-full max-w-xs rounded-lg border bg-card px-3 py-2 text-sm outline-none focus:ring-2 ring-primary"
          data-testid="monitor-search-input"
        />
        <select
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
          className="rounded-lg border bg-card px-3 py-2 text-sm"
          data-testid="monitor-status-filter"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="submitted">Submitted</option>
          <option value="expired">Expired</option>
        </select>
      </div>

      {sessions.length === 0 ? (
        <Empty icon={SlidersHorizontal} title="No exam sessions yet" hint="When candidates start this examination, live sessions appear here." />
      ) : (
        <>
          <div className="rounded-xl border bg-card" data-testid="sessions-table-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Candidate</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Desktop Agent</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Server deadline</TableHead>
                  <TableHead>Risk (active / peak)</TableHead>
                  <TableHead>Alerts</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sessions.map((s) => {
                  const sid = s.id || s._id;
                  const level = riskLevelFor(s.riskScore, exam.monitoring?.thresholds);
                  return (
                    <TableRow key={sid} data-testid={`session-row-${sid}`} className="cursor-pointer hover:bg-muted/50" onClick={() => openTimeline(s)}>
                      <TableCell>
                        <p className="font-medium">{s.candidate?.name}</p>
                        <p className="text-xs text-muted-foreground">{s.candidate?.email}</p>
                      </TableCell>
                      <TableCell><StatusPill status={s.status} /></TableCell>
                      <TableCell><StatusPill status={s.agentStatus || "not_connected"} /></TableCell>
                      <TableCell className="text-xs">{new Date(s.startedAt).toLocaleTimeString()}</TableCell>
                      <TableCell className="text-xs">{new Date(s.endsAt).toLocaleTimeString()}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <RiskBadge level={level} score={s.riskScore} />
                          {s.peakRiskScore > s.riskScore && <span className="text-[11px] text-muted-foreground">peak {s.peakRiskScore}</span>}
                        </div>
                      </TableCell>
                      <TableCell>{s.alertsCount}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <PaginationBar page={pagination.page} totalPages={pagination.totalPages} total={pagination.total} onPageChange={setPage} />
        </>
      )}

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border bg-card p-6" data-testid="simulator-card">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-amber-500" />
            <h2 className="font-display font-semibold">Demo simulator</h2>
          </div>
          <p className="mt-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="simulator-disclaimer">
            SIMULATION MODE: these are clearly-labeled demo events, not real device observations. They exist so reviewers can exercise the alert workflow.
          </p>
          <div className="mt-4 space-y-3">
            <div>
              <Label>Event type</Label>
              <select data-testid="simulator-type-select" className="mt-1.5 w-full rounded-lg border bg-card px-3 py-2 text-sm" value={sim.type} onChange={(e) => setSim((s) => ({ ...s, type: e.target.value }))}>
                {SIM_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <Label>Session (optional — defaults to most recent active)</Label>
              <select data-testid="simulator-session-select" className="mt-1.5 w-full rounded-lg border bg-card px-3 py-2 text-sm" value={sim.sessionId} onChange={(e) => setSim((s) => ({ ...s, sessionId: e.target.value }))}>
                <option value="">Latest active session</option>
                {sessions.filter((x) => x.status === "active").map((x) => {
                  const sid = x.id || x._id;
                  return <option key={sid} value={sid}>{x.candidate?.email}</option>;
                })}
              </select>
            </div>
            <div>
              <Label>Process name (evidence label)</Label>
              <input data-testid="simulator-process-input" className="mt-1.5 w-full rounded-lg border px-3 py-2 text-sm" value={sim.processName} onChange={(e) => setSim((s) => ({ ...s, processName: e.target.value }))} />
            </div>
            <Button onClick={runSimulation} disabled={busy} data-testid="run-simulation-button" className="gap-2">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Inject simulated event
            </Button>
          </div>
        </div>

        <div className="rounded-xl border bg-card p-6" data-testid="rules-card">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-primary" />
            <h2 className="font-display font-semibold">Rule engine configuration</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Weights are added per recorded event (capped at 5 per type, 15-minute window, max 100). Alerts fire at the medium threshold.</p>
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Switch checked={settings.fullscreenRequired} onCheckedChange={(v) => setSettings((s) => ({ ...s, fullscreenRequired: v }))} data-testid="fullscreen-required-switch" />
              <Label className="flex-1">Require full screen during the exam</Label>
            </div>
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Switch checked={settings.simulatorEnabled} onCheckedChange={(v) => setSettings((s) => ({ ...s, simulatorEnabled: v }))} data-testid="simulator-enabled-switch" />
              <Label className="flex-1">Enable demo simulator</Label>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {["medium", "high", "critical"].map((t) => (
                <div key={t}>
                  <Label className="capitalize">{t} threshold</Label>
                  <input type="number" data-testid={`threshold-${t}-input`} className="mt-1.5 w-full rounded-lg border px-2 py-1.5 text-sm" value={settings.thresholds[t]} onChange={(e) => setSettings((s) => ({ ...s, thresholds: { ...s.thresholds, [t]: Number(e.target.value) } }))} />
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {WEIGHT_KEYS.map((k) => (
                <label key={k} className="flex items-center gap-2 text-xs">
                  <span className="w-28 shrink-0 truncate text-muted-foreground" title={k}>{k}</span>
                  <input type="number" min={0} max={100} data-testid={`weight-${k}-input`} className="w-full rounded border px-2 py-1 text-sm" value={settings.weights[k] ?? ""} onChange={(e) => setSettings((s) => ({ ...s, weights: { ...s.weights, [k]: Number(e.target.value) } }))} />
                </label>
              ))}
            </div>
            <div>
              <Label>Prohibited application indicators (comma separated)</Label>
              <input data-testid="prohibited-list-input" className="mt-1.5 w-full rounded-lg border px-3 py-2 font-mono text-xs" value={settings.prohibitedList} onChange={(e) => setSettings((s) => ({ ...s, prohibitedList: e.target.value }))} />
              <p className="mt-1 text-[11px] text-muted-foreground">A match is an indicator for review — never automatic proof of misconduct.</p>
            </div>
            <Button onClick={saveSettings} disabled={savingRules} data-testid="save-rules-button" className="gap-2">
              {savingRules ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save rules
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={!!timelineSession} onOpenChange={(v) => !v && setTimelineSession(null)}>
        <DialogContent className="max-h-[80vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4" /> Event timeline — {timelineSession?.candidate?.email}
            </DialogTitle>
          </DialogHeader>
          {timelineLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          ) : timelineEvents.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No security events recorded for this session.</p>
          ) : (
            <div className="space-y-2">
              {timelineEvents.map((ev) => (
                <div key={ev._id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
                  <div>
                    <span className="font-semibold capitalize">{String(ev.type).replace(/_/g, " ")}</span>
                    <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold ${ev.source === "simulation" ? "bg-amber-100 text-amber-800" : ev.source === "agent" ? "bg-violet-100 text-violet-700" : "bg-emerald-100 text-emerald-800"}`}>
                      {ev.source === "simulation" ? "Simulated Demo" : ev.source === "agent" ? "Companion Agent" : "Browser signal"}
                    </span>
                    {ev.meta?.processName && <span className="ml-2 text-muted-foreground">({ev.meta.processName})</span>}
                    {ev.meta?.detail && <span className="ml-2 text-muted-foreground">({ev.meta.detail})</span>}
                  </div>
                  <span className="text-muted-foreground">{new Date(ev.occurredAt).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

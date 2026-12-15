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
import { RefreshCw, SlidersHorizontal, Save, Loader2, Radio, Clock, Camera, MessageSquareWarning, OctagonX, Brain, FileSearch } from "lucide-react";

const WEIGHT_KEYS = [
  "tab_hidden", "window_blur", "fullscreen_exit", "copy_attempt", "paste_attempt",
  "cut_attempt", "right_click", "shortcut_attempt", "page_unload", "multi_tab", "multi_monitor",
  "face_missing", "multiple_faces", "head_pose_away", "camera_obscured", "camera_lost", "audio_activity",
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
  const [savingRules, setSavingRules] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [timelineSession, setTimelineSession] = useState(null);
  const [timelineEvents, setTimelineEvents] = useState([]);
  const [timelineMedia, setTimelineMedia] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [warnText, setWarnText] = useState("");
  const [terminateReason, setTerminateReason] = useState("");
  const [extraMinutes, setExtraMinutes] = useState(10);
  const [extendReason, setExtendReason] = useState("");
  const [interveneBusy, setInterveneBusy] = useState(false);
  const [copilotResult, setCopilotResult] = useState(null);
  const [forensicIntegrity, setForensicIntegrity] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);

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
        fullscreenRequired: Boolean(data.exam.monitoring?.fullscreenRequired),
        agentRequired: Boolean(data.exam.monitoring?.agentRequired),
        mediaRequired: data.exam.monitoring?.mediaRequired !== false,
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
                ? {
                    ...s,
                    riskScore: d.riskScore ?? s.riskScore,
                    peakRiskScore: d.peakRiskScore ?? s.peakRiskScore,
                    alertsCount: d.alertsCount ?? s.alertsCount,
                    agentStatus: d.agentStatus ?? s.agentStatus,
                    agentLastSeenAt: d.agentLastSeenAt ?? s.agentLastSeenAt,
                    lastActivityAt: d.lastActivityAt ?? s.lastActivityAt,
                  }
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
    setTimelineEvents([]);
    setTimelineMedia([]);
    setCopilotResult(null);
    setForensicIntegrity(null);
    try {
      const [evRes, mediaRes] = await Promise.allSettled([
        http.get(`/security/sessions/${sid}/events`),
        http.get(`/security/sessions/${sid}/media`),
      ]);
      if (evRes.status === "fulfilled") setTimelineEvents(evRes.value.data.events || []);
      if (mediaRes.status === "fulfilled") setTimelineMedia(mediaRes.value.data.media || []);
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
          agentRequired: settings.agentRequired,
          mediaRequired: settings.mediaRequired,
          simulatorEnabled: false,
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

  const sendWarning = async () => {
    if (!timelineSession || interveneBusy) return;
    const msg = warnText.trim();
    if (msg.length < 3) {
      toast.error("Enter a warning message (at least 3 characters)");
      return;
    }
    const sid = timelineSession.id || timelineSession._id;
    setInterveneBusy(true);
    try {
      await http.post(`/security/sessions/${sid}/warn`, { message: msg });
      toast.success("Live warning sent to candidate");
      setWarnText("");
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setInterveneBusy(false);
    }
  };

  const runSessionCopilot = async () => {
    if (!timelineSession || aiBusy) return;
    const sid = timelineSession.id || timelineSession._id;
    setAiBusy(true);
    try {
      const { data } = await http.post(`/intelligence/sessions/${sid}/investigate`);
      setCopilotResult(data.investigation || null);
      toast.success("AI Investigation generated");
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setAiBusy(false);
    }
  };

  const verifySessionForensics = async () => {
    if (!timelineSession || aiBusy) return;
    const sid = timelineSession.id || timelineSession._id;
    setAiBusy(true);
    try {
      const { data } = await http.get(`/forensics/sessions/${sid}`);
      setForensicIntegrity(data.integrity || null);
      toast.success(data.integrity?.verified ? "Forensic hash chain verified intact" : "Hash chain mismatch detected");
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setAiBusy(false);
    }
  };

  const terminateActiveSession = async () => {
    if (!timelineSession || interveneBusy) return;
    const sid = timelineSession.id || timelineSession._id;
    const reason = terminateReason.trim() || "Session terminated by exam proctor";
    setInterveneBusy(true);
    try {
      await http.post(`/security/sessions/${sid}/terminate`, { reason });
      toast.success("Candidate session terminated and submitted");
      setTimelineSession((prev) => (prev ? { ...prev, status: "submitted" } : null));
      setTerminateReason("");
      loadSessions();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setInterveneBusy(false);
    }
  };

  const grantExtraTime = async ({ reopen = false } = {}) => {
    if (!timelineSession || interveneBusy) return;
    const sid = timelineSession.id || timelineSession._id;
    const mins = Math.min(120, Math.max(1, parseInt(extraMinutes, 10) || 10));
    setInterveneBusy(true);
    try {
      const { data } = await http.post(`/security/sessions/${sid}/extend`, {
        extraMinutes: mins,
        reopen,
        reason: extendReason.trim() || undefined,
      });
      toast.success(reopen ? `Session reopened with +${mins} minutes` : `Added +${mins} extra minutes`);
      setTimelineSession((prev) => (prev ? { ...prev, status: data.status || "active", endsAt: data.endsAt || prev.endsAt } : null));
      setExtendReason("");
      loadSessions();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setInterveneBusy(false);
    }
  };

  if (!exam || !settings) return <p className="py-16 text-center text-sm text-muted-foreground" data-testid="monitor-loading">Loading monitor…</p>;

  return (
    <div data-testid="exam-monitor-page">
      <PageHead
        title={`Live sessions — ${exam.title}`}
        subtitle="Candidate exam sessions with server-controlled timers, live risk scores, and saved media evidence."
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
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="sessions-table-card">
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

      <div className="mt-8 rounded-xl border bg-card p-6" data-testid="rules-card">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-5 w-5 text-primary" />
          <h2 className="font-display font-semibold">Proctoring &amp; rule engine configuration</h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Weights are summed per recorded browser, webcam/audio, or companion signal (capped at 5 per type, 15-minute window, max 100). Alerts fire at the medium threshold.
        </p>
        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Switch checked={settings.mediaRequired !== false} onCheckedChange={(v) => setSettings((s) => ({ ...s, mediaRequired: v }))} data-testid="media-required-switch" />
              <div>
                <Label className="block">Require Camera &amp; Voice/Audio</Label>
                <p className="text-[11px] text-muted-foreground">Blocks exam questions until camera and microphone are both active.</p>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Switch checked={settings.fullscreenRequired} onCheckedChange={(v) => setSettings((s) => ({ ...s, fullscreenRequired: v }))} data-testid="fullscreen-required-switch" />
              <Label className="flex-1">Require full screen during the exam</Label>
            </div>
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Switch checked={settings.agentRequired} onCheckedChange={(v) => setSettings((s) => ({ ...s, agentRequired: v }))} data-testid="agent-required-switch" />
              <div>
                <Label className="block">Require Desktop Companion Agent</Label>
                <p className="text-[11px] text-muted-foreground">Off by default so candidates can take the exam directly in any browser.</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {["medium", "high", "critical"].map((t) => (
              <div key={t}>
                <Label className="capitalize">{t} threshold</Label>
                <input type="number" data-testid={`threshold-${t}-input`} className="mt-1.5 w-full rounded-lg border px-2 py-1.5 text-sm" value={settings.thresholds[t]} onChange={(e) => setSettings((s) => ({ ...s, thresholds: { ...s.thresholds, [t]: Number(e.target.value) } }))} />
              </div>
            ))}
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {WEIGHT_KEYS.map((k) => (
              <label key={k} className="flex items-center gap-2 text-xs">
                <span className="w-32 shrink-0 truncate text-muted-foreground" title={k}>{k}</span>
                <input type="number" min={0} max={100} data-testid={`weight-${k}-input`} className="w-full rounded border px-2 py-1 text-sm" value={settings.weights[k] ?? ""} onChange={(e) => setSettings((s) => ({ ...s, weights: { ...s.weights, [k]: Number(e.target.value) } }))} />
              </label>
            ))}
          </div>

          <div>
            <Label>Prohibited application indicators (comma separated, used when Companion Agent runs)</Label>
            <input data-testid="prohibited-list-input" className="mt-1.5 w-full rounded-lg border px-3 py-2 font-mono text-xs" value={settings.prohibitedList} onChange={(e) => setSettings((s) => ({ ...s, prohibitedList: e.target.value }))} />
          </div>

          <Button onClick={saveSettings} disabled={savingRules} data-testid="save-rules-button" className="gap-2">
            {savingRules ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save rules
          </Button>
        </div>
      </div>

      <Dialog open={!!timelineSession} onOpenChange={(v) => !v && setTimelineSession(null)}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Clock className="h-4 w-4" /> Session inspection — {timelineSession?.candidate?.email}
            </DialogTitle>
          </DialogHeader>
          {timelineLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          ) : (
            <div className="space-y-5">
              {timelineSession?.status === "active" && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 space-y-3" data-testid="proctor-intervention-box">
                  <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">Live Proctor Intervention</p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={warnText}
                      onChange={(e) => setWarnText(e.target.value)}
                      placeholder="Send live warning message to candidate screen…"
                      className="flex-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                      data-testid="proctor-warn-input"
                    />
                    <Button size="sm" variant="outline" onClick={sendWarning} disabled={interveneBusy} data-testid="proctor-warn-button" className="gap-1.5">
                      <MessageSquareWarning className="h-3.5 w-3.5" /> Send warning
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={terminateReason}
                      onChange={(e) => setTerminateReason(e.target.value)}
                      placeholder="Termination audit reason (optional)…"
                      className="flex-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                      data-testid="proctor-terminate-reason"
                    />
                    <Button size="sm" variant="destructive" onClick={terminateActiveSession} disabled={interveneBusy} data-testid="proctor-terminate-button" className="gap-1.5">
                      <OctagonX className="h-3.5 w-3.5" /> Force-submit / Terminate
                    </Button>
                  </div>
                </div>
              )}

              {timelineSession && (
                <div className="rounded-xl border border-slate-200 bg-muted/20 p-3.5 space-y-2.5" data-testid="monitor-ai-forensics-box">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-foreground">AI Investigation &amp; Digital Forensics</p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={runSessionCopilot} disabled={aiBusy} data-testid="monitor-run-copilot-button" className="gap-1.5">
                        <Brain className="h-3.5 w-3.5" /> {aiBusy ? "Running…" : "AI Investigate"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={verifySessionForensics} disabled={aiBusy} data-testid="monitor-verify-forensics-button" className="gap-1.5">
                        <FileSearch className="h-3.5 w-3.5" /> Verify Hash Chain
                      </Button>
                    </div>
                  </div>
                  {forensicIntegrity && (
                    <p className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${forensicIntegrity.verified ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900"}`}>
                      Hash Chain {forensicIntegrity.verified ? "Verified Intact" : `Broken at seq ${forensicIntegrity.brokenAtSeq}`} ({forensicIntegrity.chainedEvents || 0} chained events)
                    </p>
                  )}
                  {copilotResult && (
                    <div className="rounded-lg border bg-background p-2.5 text-xs space-y-1">
                      <div className="flex items-center justify-between font-semibold">
                        <span>{copilotResult.incidentTitle}</span>
                        <span className="rounded bg-muted px-2 py-0.5 text-[10px]">Confidence {copilotResult.confidence}% · {copilotResult.providerUsed}</span>
                      </div>
                      <p className="text-muted-foreground">{copilotResult.aiAssessment}</p>
                    </div>
                  )}
                </div>
              )}

              {timelineSession && (
                <div className="rounded-xl border border-slate-200 bg-muted/30 p-3.5 space-y-2" data-testid="proctor-extend-box">
                  <p className="text-xs font-semibold uppercase tracking-wide text-foreground">
                    {timelineSession.status === "active" ? "Grant Extra Time" : "Reopen Interrupted Session & Grant Extra Time"}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={extraMinutes}
                      onChange={(e) => setExtraMinutes(e.target.value)}
                      className="w-20 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                      data-testid="proctor-extra-minutes"
                    />
                    <span className="text-xs text-muted-foreground">min</span>
                    <input
                      value={extendReason}
                      onChange={(e) => setExtendReason(e.target.value)}
                      placeholder="Reason (e.g. campus power/network outage)…"
                      className="flex-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                      data-testid="proctor-extend-reason"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={interveneBusy}
                      data-testid="proctor-extend-button"
                      onClick={() => grantExtraTime({ reopen: timelineSession.status !== "active" })}
                    >
                      {timelineSession.status === "active" ? "Add Time" : "Reopen + Add Time"}
                    </Button>
                  </div>
                </div>
              )}

              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Camera className="h-3.5 w-3.5" /> Saved video, camera &amp; audio captures ({timelineMedia.length})
                </h3>
                {timelineMedia.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">No camera snapshots, video clips, or audio clips captured for this session.</p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2" data-testid="session-media-gallery">
                    {timelineMedia.map((m) => {
                      const src = m.src || m.objectUrl || m.dataUrl;
                      return (
                        <div key={m._id} className="rounded-lg border p-2.5 text-xs">
                          <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                            <span className="font-semibold uppercase text-foreground">{m.kind} · {m.trigger}</span>
                            <span>{new Date(m.capturedAt).toLocaleTimeString()}</span>
                          </div>
                          {m.kind === "snapshot" && <img src={src} alt={`Capture ${m.trigger}`} className="h-36 w-full rounded object-cover" />}
                          {m.kind === "video" && <video src={src} controls className="h-36 w-full rounded bg-black" />}
                          {m.kind === "audio" && <audio src={src} controls className="mt-2 w-full" />}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Security event timeline ({timelineEvents.length})</h3>
                {timelineEvents.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No security events recorded for this session.</p>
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
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

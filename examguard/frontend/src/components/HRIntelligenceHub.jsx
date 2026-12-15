import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import http, { apiError } from "@/utils/api";
import RemoteAssistancePanel from "@/components/RemoteAssistancePanel";
import { Button } from "@/components/ui/button";
import {
  Brain,
  FileSearch,
  ShieldCheck,
  Users,
  Award,
  Building2,
  Download,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  RefreshCw,
} from "lucide-react";

const OUTCOME_OPTIONS = [
  { value: "confirmed_violation", label: "Confirmed policy violation" },
  { value: "inconclusive", label: "Inconclusive" },
  { value: "false_positive", label: "False positive" },
  { value: "technical_issue", label: "Technical issue" },
  { value: "requires_further_investigation", label: "Requires further investigation" },
];

export default function HRIntelligenceHub({ exams = [] }) {
  const [section, setSection] = useState("copilot");
  const [selectedExamId, setSelectedExamId] = useState(() => exams[0]?._id || "");
  const [investigations, setInvestigations] = useState([]);
  const [activeInv, setActiveInv] = useState(null);
  const [forensicSessionId, setForensicSessionId] = useState("");
  const [forensics, setForensics] = useState(null);
  const [forensicOutcome, setForensicOutcome] = useState("requires_further_investigation");
  const [forensicNote, setForensicNote] = useState("");
  const [invOutcome, setInvOutcome] = useState("requires_further_investigation");
  const [invNote, setInvNote] = useState("");
  const [collusions, setCollusions] = useState([]);
  const [collusionSessionCount, setCollusionSessionCount] = useState(null);
  const [examSessions, setExamSessions] = useState([]);
  const [skillsData, setSkillsData] = useState(null);
  const [orgData, setOrgData] = useState(null);
  const [groupForm, setGroupForm] = useState({ name: "", emails: "" });
  const [tplForm, setTplForm] = useState({ name: "", durationMinutes: 45, adaptiveMode: true });
  const [hrForm, setHrForm] = useState({ name: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedExamId && exams.length > 0) setSelectedExamId(exams[0]._id);
  }, [exams, selectedExamId]);

  const loadInvestigations = useCallback(async () => {
    try {
      const { data } = await http.get("/intelligence/investigations");
      setInvestigations(data.investigations || []);
    } catch (e) {
      toast.error(apiError(e));
    }
  }, []);

  const loadForensics = useCallback(async (sid) => {
    if (!sid) return;
    setBusy(true);
    try {
      const { data } = await http.get(`/forensics/sessions/${sid}`);
      setForensics(data);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const loadExamSessions = useCallback(async (eid) => {
    if (!eid) {
      setExamSessions([]);
      return;
    }
    try {
      const { data } = await http.get(`/security/sessions?examId=${eid}&limit=50`);
      setExamSessions(data?.sessions || []);
    } catch {
      setExamSessions([]);
    }
  }, []);

  useEffect(() => {
    loadExamSessions(selectedExamId);
  }, [selectedExamId, loadExamSessions]);

  const loadCollusions = useCallback(async (eid) => {
    if (!eid) return;
    try {
      const { data } = await http.get(`/intelligence/exams/${eid}/collusion`);
      setCollusions(data.collusions || []);
      if (typeof data.sessionCount === "number") setCollusionSessionCount(data.sessionCount);
    } catch (e) {
      toast.error(apiError(e));
    }
  }, []);

  const loadSkills = useCallback(async (eid) => {
    if (!eid) return;
    setBusy(true);
    try {
      const { data } = await http.get(`/intelligence/exams/${eid}/skills`);
      setSkillsData(data);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const loadOrg = useCallback(async () => {
    try {
      const { data } = await http.get("/company/enterprise");
      setOrgData(data);
    } catch (e) {
      toast.error(apiError(e));
    }
  }, []);

  useEffect(() => {
    if (section === "copilot") loadInvestigations();
    if (section === "collusion" && selectedExamId) loadCollusions(selectedExamId);
    if (section === "skills" && selectedExamId) loadSkills(selectedExamId);
    if (section === "org") loadOrg();
  }, [section, selectedExamId, loadInvestigations, loadCollusions, loadSkills, loadOrg]);

  const runAiInvestigate = async (sid) => {
    if (!sid) return;
    setBusy(true);
    try {
      const { data } = await http.post(`/intelligence/sessions/${sid}/investigate`);
      setActiveInv(data.investigation);
      toast.success("AI Investigation report generated");
      loadInvestigations();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const submitInvOutcome = async () => {
    if (!activeInv?._id) return;
    setBusy(true);
    try {
      const { data } = await http.patch(`/intelligence/investigations/${activeInv._id}/review`, {
        status: invOutcome,
        note: invNote,
      });
      setActiveInv((prev) => (prev ? { ...prev, outcome: data.investigation?.outcome || { status: invOutcome, note: invNote } } : prev));
      setInvNote("");
      toast.success("Investigation outcome saved to audit log");
      loadInvestigations();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const downloadForensics = async (format = "csv") => {
    if (!forensicSessionId) return;
    setBusy(true);
    try {
      const resp = await http.get(`/forensics/sessions/${forensicSessionId}/export?format=${format}`, {
        responseType: "blob",
      });
      const blob = new Blob([resp.data], {
        type: format === "csv" ? "text/csv;charset=utf-8;" : "application/json;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `forensics-${forensicSessionId}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported forensics ${format.toUpperCase()} package`);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const submitForensicOutcome = async () => {
    if (!forensicSessionId) return;
    setBusy(true);
    try {
      await http.patch(`/forensics/sessions/${forensicSessionId}/outcome`, {
        status: forensicOutcome,
        note: forensicNote,
      });
      toast.success("Forensic outcome recorded with AuditLog entry");
      setForensicNote("");
      loadForensics(forensicSessionId);
      loadInvestigations();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const runCollusionAnalyze = async () => {
    if (!selectedExamId) return;
    setBusy(true);
    try {
      const { data } = await http.post(`/intelligence/exams/${selectedExamId}/collusion/analyze`);
      setCollusions(data.collusions || []);
      if (typeof data.sessionCount === "number") setCollusionSessionCount(data.sessionCount);
      toast.success(`Analyzed ${typeof data.sessionCount === "number" ? `${data.sessionCount} session(s)` : "exam submissions"} (${data.collusions?.length || 0} similarity alert(s))`);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  const navItems = [
    { id: "copilot", label: "AI Investigation Copilot", icon: Brain },
    { id: "forensics", label: "Digital Forensics", icon: FileSearch },
    { id: "remoteguard", label: "RemoteGuard Center", icon: ShieldCheck },
    { id: "collusion", label: "Collusion Analytics", icon: Users },
    { id: "skills", label: "Skill Intelligence", icon: Award },
    { id: "org", label: "Organisation Settings", icon: Building2 },
  ];

  return (
    <section className="mt-10 rounded-2xl border bg-card p-6" data-testid="hr-intelligence-hub">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div>
          <h2 className="font-display text-lg font-bold">ExamGuard 2.0 — Security, AI Copilot &amp; Digital Forensics</h2>
          <p className="text-xs text-muted-foreground">
            Correlates multi-source telemetry into explainable, tamper-evident investigations for transparent HR review.
          </p>
        </div>
        {exams.length > 0 && (
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="rounded-lg border bg-background px-3 py-1.5 text-xs"
            data-testid="hub-exam-select"
          >
            {exams.map((ex) => (
              <option key={ex._id} value={ex._id}>
                {ex.title}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {navItems.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSection(id)}
            data-testid={`hub-tab-${id}`}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              section === id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {section === "copilot" && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2" data-testid="hub-copilot-panel">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">AI Investigations ({investigations.length})</h3>
              <Button size="sm" variant="outline" onClick={loadInvestigations} className="gap-1.5">
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </Button>
            </div>
            {examSessions.length > 0 && (
              <select
                value={forensicSessionId}
                onChange={(e) => setForensicSessionId(e.target.value)}
                className="w-full rounded-lg border bg-background px-3 py-1.5 text-xs"
                data-testid="copilot-session-select"
              >
                <option value="">Select a candidate session from this exam…</option>
                {examSessions.map((s) => (
                  <option key={s.id || s._id} value={s.id || s._id}>
                    {s.candidate?.name || s.candidate?.email || "Candidate"} · {s.status} · Risk {s.riskScore ?? 0}
                  </option>
                ))}
              </select>
            )}
            <div className="flex gap-2">
              <input
                value={forensicSessionId}
                onChange={(e) => setForensicSessionId(e.target.value)}
                placeholder="Select a candidate session above or paste a Session ID…"
                className="flex-1 rounded-lg border bg-background px-3 py-1.5 text-xs"
                data-testid="copilot-session-input"
              />
              <Button size="sm" disabled={busy || !forensicSessionId} onClick={() => runAiInvestigate(forensicSessionId)} data-testid="copilot-run-button">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Analyze"}
              </Button>
            </div>
            {investigations.length === 0 ? (
              <p className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">
                No AI investigations generated yet. Once candidates start an exam, pick a session above (or paste a Session ID) and click Analyze.
              </p>
            ) : (
              <div className="space-y-2">
                {investigations.map((inv) => (
                  <div
                    key={inv._id}
                    onClick={() => setActiveInv(inv)}
                    className={`cursor-pointer rounded-lg border p-3 text-xs transition-colors hover:bg-muted/40 ${
                      activeInv?._id === inv._id ? "border-primary bg-primary/5" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between font-semibold">
                      <span>{inv.incidentTitle}</span>
                      <span className="rounded bg-muted px-2 py-0.5 text-[10px]">Confidence {inv.confidence}%</span>
                    </div>
                    <p className="mt-1 text-muted-foreground">
                      {inv.candidateId?.email || "Candidate"} · {inv.examId?.title || "Exam"} · Outcome:{" "}
                      <strong className="capitalize">{String(inv.outcome?.status || "pending_review").replace(/_/g, " ")}</strong>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border bg-muted/20 p-4 text-xs">
            {!activeInv ? (
              <p className="py-12 text-center text-muted-foreground">Select an investigation on the left to inspect facts, inferences, and recommendations.</p>
            ) : (
              <div className="space-y-3" data-testid="copilot-detail">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="font-display text-sm font-bold">{activeInv.incidentTitle}</h4>
                    <p className="text-[11px] text-muted-foreground">
                      Provider: {activeInv.providerUsed} · Confidence: {activeInv.confidence}/100
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const sid = activeInv.sessionId?._id || activeInv.sessionId;
                      setForensicSessionId(sid);
                      setSection("forensics");
                      loadForensics(sid);
                    }}
                  >
                    Open Forensics
                  </Button>
                </div>
                {activeInv.riskBreakdown && (
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span className="rounded border bg-background px-2 py-0.5">Browser Risk: <strong>{activeInv.riskBreakdown.browserRiskScore ?? 0}/100</strong></span>
                    <span className="rounded border bg-background px-2 py-0.5">RemoteGuard Risk: <strong>{activeInv.riskBreakdown.remoteAssistanceRisk ?? 0}/100</strong></span>
                    <span className="rounded border bg-background px-2 py-0.5">Effective Max: <strong>{activeInv.riskBreakdown.effectiveMaxRisk ?? 0}/100</strong></span>
                  </div>
                )}
                <div className="rounded-lg border bg-background p-3">
                  <p className="font-semibold uppercase text-[10px] text-primary">AI Advisory Assessment (Not a Verdict)</p>
                  <p className="mt-1 leading-relaxed">{activeInv.aiAssessment}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">{activeInv.confidenceExplanation}</p>
                </div>
                <div>
                  <p className="font-semibold uppercase text-[10px] text-muted-foreground">Observed Facts</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {(activeInv.observedFacts || []).map((f, idx) => <li key={idx}>{f}</li>)}
                  </ul>
                </div>
                {(activeInv.correlatedSignals || []).length > 0 && (
                  <div>
                    <p className="font-semibold uppercase text-[10px] text-muted-foreground">Correlated Signal Clusters ({activeInv.correlatedSignals.length})</p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                      {activeInv.correlatedSignals.map((c, idx) => (
                        <li key={idx}>
                          {c.label || c.summary || `${(c.types || []).join(" + ")} (${c.count || 0} events)`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {(activeInv.contradictions || []).length > 0 && (
                  <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-2.5 text-[11px] text-sky-900">
                    <p className="font-semibold">Mitigating / Context Signals</p>
                    <ul className="mt-1 list-disc pl-4">
                      {activeInv.contradictions.map((c, idx) => <li key={idx}>{c}</li>)}
                    </ul>
                  </div>
                )}
                {(activeInv.recommendedActions || []).length > 0 && (
                  <div>
                    <p className="font-semibold uppercase text-[10px] text-muted-foreground">Recommended HR Steps</p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                      {activeInv.recommendedActions.map((a, idx) => <li key={idx}>{a}</li>)}
                    </ul>
                  </div>
                )}
                <div className="rounded-lg border bg-background p-3 space-y-2" data-testid="copilot-review-box">
                  <p className="font-semibold uppercase text-[10px] text-muted-foreground">
                    HR Investigation Decision ({String(activeInv.outcome?.status || "pending_review").replace(/_/g, " ")})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <select value={invOutcome} onChange={(e) => setInvOutcome(e.target.value)} className="rounded-lg border bg-background px-2 py-1 text-xs">
                      {OUTCOME_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    <input
                      value={invNote}
                      onChange={(e) => setInvNote(e.target.value)}
                      placeholder="Optional investigation note…"
                      className="flex-1 min-w-[140px] rounded-lg border bg-background px-2.5 py-1 text-xs"
                    />
                    <Button size="sm" disabled={busy} onClick={submitInvOutcome} data-testid="copilot-save-outcome">
                      Save
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {section === "forensics" && (
        <div className="mt-5 space-y-4" data-testid="hub-forensics-panel">
          {examSessions.length > 0 && (
            <select
              value={forensicSessionId}
              onChange={(e) => {
                setForensicSessionId(e.target.value);
                if (e.target.value) loadForensics(e.target.value);
              }}
              className="w-full max-w-md rounded-lg border bg-background px-3 py-1.5 text-xs"
              data-testid="forensics-session-select"
            >
              <option value="">Select a candidate session to inspect…</option>
              {examSessions.map((s) => (
                <option key={s.id || s._id} value={s.id || s._id}>
                  {s.candidate?.name || s.candidate?.email || "Candidate"} · {s.status} · Risk {s.riskScore ?? 0}
                </option>
              ))}
            </select>
          )}
          <div className="flex flex-wrap gap-2">
            <input
              value={forensicSessionId}
              onChange={(e) => setForensicSessionId(e.target.value)}
              placeholder="Select a candidate session above or paste a Session ID…"
              className="flex-1 min-w-[240px] rounded-lg border bg-background px-3 py-1.5 text-xs"
              data-testid="forensics-session-input"
            />
            <Button size="sm" disabled={busy || !forensicSessionId} onClick={() => loadForensics(forensicSessionId)} data-testid="forensics-load-button">
              Inspect Timeline
            </Button>
            {forensicSessionId && (
              <>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => downloadForensics("csv")} data-testid="forensics-export-csv" className="gap-1">
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => downloadForensics("json")} data-testid="forensics-export-json" className="gap-1">
                  <Download className="h-3.5 w-3.5" /> Export JSON
                </Button>
              </>
            )}
          </div>

          {forensics && (
            <div className="space-y-4 text-xs">
              {forensics.session && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <span className="font-semibold">{forensics.session.candidate?.name || forensics.session.candidate?.email || "Candidate"}</span>
                    <span className="ml-2 text-muted-foreground">· {forensics.session.examTitle} · {forensics.session.status}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span>Browser Risk: <strong>{forensics.session.riskScore ?? 0}</strong></span>
                    <span>RemoteGuard Risk: <strong>{forensics.session.remoteAssistanceRisk ?? 0}</strong></span>
                    <span className="font-mono text-muted-foreground">Head: {String(forensics.session.lastEventHash || "GENESIS").slice(0, 14)}</span>
                  </div>
                </div>
              )}
              <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 ${forensics.integrity?.verified ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900"}`}>
                <div className="flex items-center gap-2 font-semibold">
                  {forensics.integrity?.verified ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                  Hash Chain {forensics.integrity?.verified ? "Verified Intact" : `Broken at seq ${forensics.integrity?.brokenAtSeq}`} ({forensics.integrity?.chainedEvents || 0} chained events)
                </div>
                <span className="text-[11px]">{forensics.integrity?.disclaimer}</span>
              </div>

              <div className="rounded-lg border p-3 space-y-2">
                <p className="font-semibold">Record Formal HR Investigation Outcome</p>
                <div className="flex flex-wrap gap-2">
                  <select value={forensicOutcome} onChange={(e) => setForensicOutcome(e.target.value)} className="rounded-lg border bg-background px-2.5 py-1.5 text-xs">
                    {OUTCOME_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <input
                    value={forensicNote}
                    onChange={(e) => setForensicNote(e.target.value)}
                    placeholder="Evidence rationale note…"
                    className="flex-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                  />
                  <Button size="sm" disabled={busy} onClick={submitForensicOutcome}>Save Outcome</Button>
                </div>
              </div>

              <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-lg border p-3">
                {(forensics.events || []).length === 0 ? (
                  <p className="py-4 text-center text-muted-foreground">No security events recorded for this session.</p>
                ) : (
                  forensics.events.map((ev) => (
                    <div key={ev._id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5 last:border-none">
                      <div>
                        <span className="font-mono text-[10px] text-muted-foreground">#{ev.chainSeq || 0} </span>
                        <span className="font-semibold capitalize">{String(ev.type).replace(/_/g, " ")}</span>
                        <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px]">{ev.source}</span>
                        {ev.meta?.detail && <span className="ml-2 text-muted-foreground">{ev.meta.detail}</span>}
                      </div>
                      <span className="font-mono text-[10px] text-muted-foreground">{ev.eventHash ? `sha256:${ev.eventHash.slice(0, 12)}…` : "legacy"}</span>
                    </div>
                  ))
                )}
              </div>

              {(forensics.auditLogs || []).length > 0 && (
                <div className="rounded-lg border p-3 space-y-1.5">
                  <p className="font-semibold">HR &amp; System Audit Trail ({forensics.auditLogs.length})</p>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {forensics.auditLogs.map((a) => (
                      <div key={a._id} className="flex items-center justify-between text-[11px] text-muted-foreground border-b pb-1 last:border-none">
                        <span><strong>{a.action}</strong> by {a.actorEmail || a.actorRole || "system"}</span>
                        <span>{new Date(a.at).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {section === "remoteguard" && (
        <div className="mt-5" data-testid="hub-remoteguard-panel">
          <RemoteAssistancePanel />
        </div>
      )}

      {section === "collusion" && (
        <div className="mt-5 space-y-4 text-xs" data-testid="hub-collusion-panel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted-foreground">
              Analyses normalised coding tokens (4-gram Jaccard), shared incorrect MCQ selections, and overlapping submission windows.
            </p>
            <Button size="sm" disabled={busy || !selectedExamId} onClick={runCollusionAnalyze} data-testid="run-collusion-button">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
              Run Collusion &amp; Code Similarity Scan
            </Button>
          </div>
          {collusions.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground space-y-1">
              <p>No high-similarity pairs detected for this examination.</p>
              {typeof collusionSessionCount === "number" && collusionSessionCount < 2 ? (
                <p className="text-[11px]">
                  {collusionSessionCount} candidate session recorded so far — at least 2 submitted/active sessions are required to compare coding &amp; MCQ similarity pairs.
                </p>
              ) : typeof collusionSessionCount === "number" ? (
                <p className="text-[11px]">
                  Checked {collusionSessionCount} candidate sessions — none exceeded the 75% code/MCQ collusion threshold.
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">
              {collusions.map((c) => (
                <div key={c._id} className="rounded-lg border p-3">
                  <div className="flex items-center justify-between font-semibold">
                    <span>{(c.candidateLabels || []).join(" ↔ ")}</span>
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-800">{c.similarityScore}% similarity ({c.analysisType})</span>
                  </div>
                  <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                    {(c.matchingEvidence || []).map((m, i) => <li key={i}>{m}</li>)}
                  </ul>
                  <p className="mt-1 text-[11px] italic text-muted-foreground">{c.limitations}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === "skills" && (
        <div className="mt-5 space-y-4 text-xs" data-testid="hub-skills-panel">
          {!skillsData ? (
            <p className="py-8 text-center text-muted-foreground">Loading candidate skill intelligence…</p>
          ) : (skillsData.reports || []).length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">No candidate attempts recorded yet for this examination.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {skillsData.reports.map((rep) => (
                <div key={rep._id} className="rounded-lg border p-3.5 space-y-2">
                  <div className="flex items-center justify-between font-semibold">
                    <span>{rep.candidateId?.name || rep.candidateId?.email || "Candidate"}</span>
                    <span className="rounded bg-primary/10 px-2 py-0.5 text-primary">{rep.skillLevel} · {rep.accuracyPct}%</span>
                  </div>
                  <p className="text-muted-foreground">
                    Score {rep.overallScore}/{rep.maxScore} · Avg {rep.avgSecondsPerQuestion}s/question
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(rep.topicBreakdown || []).map((t) => (
                      <span key={t.topic} className="rounded border px-2 py-0.5 text-[11px]">
                        {t.topic}: {t.accuracyPct}%
                      </span>
                    ))}
                  </div>
                  {rep.strengths?.length > 0 && <p className="text-emerald-700">Strengths: {rep.strengths.join(", ")}</p>}
                  {rep.improvements?.length > 0 && <p className="text-amber-700">Focus areas: {rep.improvements.join(", ")}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === "org" && (
        <div className="mt-5 grid gap-5 text-xs md:grid-cols-2" data-testid="hub-org-panel">
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold">HR Team Members ({orgData?.members?.length || 0})</h3>
            <div className="space-y-1">
              {(orgData?.members || []).map((m) => (
                <div key={m._id} className="flex justify-between rounded bg-muted/40 px-2.5 py-1.5">
                  <span>{m.name} ({m.email})</span>
                  <span className="capitalize">{m.status}</span>
                </div>
              ))}
            </div>
            <div className="space-y-2 pt-2 border-t">
              <p className="font-medium">Add Co-Administrator (HR)</p>
              <input placeholder="Name" value={hrForm.name} onChange={(e) => setHrForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <input placeholder="Email" value={hrForm.email} onChange={(e) => setHrForm((f) => ({ ...f, email: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <input type="password" placeholder="Initial password (8+ chars)" value={hrForm.password} onChange={(e) => setHrForm((f) => ({ ...f, password: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <Button size="sm" onClick={async () => {
                try {
                  await http.post("/company/hr-members", hrForm);
                  setHrForm({ name: "", email: "", password: "" });
                  toast.success("HR member added");
                  loadOrg();
                } catch (e) { toast.error(apiError(e)); }
              }}>Add HR Member</Button>
            </div>
          </div>

          <div className="space-y-4">
            <div className="rounded-lg border p-4 space-y-2">
              <h3 className="font-semibold">Candidate Groups ({orgData?.company?.candidateGroups?.length || 0})</h3>
              <input placeholder="Group name (e.g. Campus Batch A)" value={groupForm.name} onChange={(e) => setGroupForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <input placeholder="Emails comma-separated" value={groupForm.emails} onChange={(e) => setGroupForm((f) => ({ ...f, emails: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <Button size="sm" variant="outline" onClick={async () => {
                try {
                  await http.post("/company/groups", groupForm);
                  setGroupForm({ name: "", emails: "" });
                  toast.success("Candidate group saved");
                  loadOrg();
                } catch (e) { toast.error(apiError(e)); }
              }}>Save Group</Button>
            </div>
            <div className="rounded-lg border p-4 space-y-2">
              <h3 className="font-semibold">Examination Templates ({orgData?.company?.examTemplates?.length || 0})</h3>
              <input placeholder="Template name" value={tplForm.name} onChange={(e) => setTplForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded border px-2.5 py-1.5" />
              <Button size="sm" variant="outline" onClick={async () => {
                try {
                  await http.post("/company/templates", tplForm);
                  setTplForm({ name: "", durationMinutes: 45, adaptiveMode: true });
                  toast.success("Exam template saved");
                  loadOrg();
                } catch (e) { toast.error(apiError(e)); }
              }}>Save Template</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { apiError, cachedGet } from "@/utils/api";
import { formatBytes, resolveInstallerHref, useAgentInstallerInfo } from "@/utils/agentInstaller";
import { PageHead, StatusPill } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { ClipboardList, Timer, ShieldAlert, PlayCircle, CheckCircle2, AlertCircle, Camera, Mic, Monitor, Zap, Loader2, Download, ExternalLink } from "lucide-react";

const AGENT_HEALTH_URL = "http://127.0.0.1:47123/health";
const AGENT_READINESS_URL = "http://127.0.0.1:47123/readiness";

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

async function probeLocalAgentHealth() {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(AGENT_HEALTH_URL, { signal: controller.signal, mode: "cors" });
    if (!res.ok) return { ok: false };
    const health = await res.json().catch(() => ({}));
    let readiness = null;
    try {
      const r2 = await fetch(AGENT_READINESS_URL, { mode: "cors" });
      if (r2.ok) readiness = await r2.json();
    } catch { /* optional readiness */ }
    return { ok: true, version: health?.version || "1.0.0", readiness };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(tid);
  }
}

function PreExamChecks({ exam, reg, onReady }) {
  const mediaRequired = exam.monitoring?.mediaRequired !== false;
  const [checks, setChecks] = useState([
    { id: "camera", label: "Camera check", description: "Verify webcam access before timer starts", status: "pending", required: mediaRequired },
    { id: "microphone", label: "Microphone (Audio/Voice) check", description: "Verify microphone audio access before timer starts", status: "pending", required: mediaRequired },
    { id: "agent", label: "Desktop Companion Agent", description: "Checks whether the local OS monitor is listening", status: "pending", required: Boolean(exam.monitoring?.agentRequired) },
    { id: "fullscreen", label: "Fullscreen support", description: "Verify browser fullscreen capability", status: "pending", required: Boolean(exam.monitoring?.fullscreenRequired) },
  ]);
  const [running, setRunning] = useState(false);
  const agentRequired = Boolean(exam.monitoring?.agentRequired);
  const { info: agentInfo, preferred: agentArtifact } = useAgentInstallerInfo(agentRequired);

  const runChecks = useCallback(async () => {
    setRunning(true);
    const next = [
      { id: "camera", label: "Camera check", description: "Verify webcam access before timer starts", status: "checking", required: mediaRequired },
      { id: "microphone", label: "Microphone (Audio/Voice) check", description: "Verify microphone audio access before timer starts", status: "pending", required: mediaRequired },
      { id: "agent", label: "Desktop Companion Agent", description: "Checks whether the local OS monitor is listening", status: "pending", required: agentRequired },
      { id: "fullscreen", label: "Fullscreen support", description: "Verify browser fullscreen capability", status: "pending", required: Boolean(exam.monitoring?.fullscreenRequired) },
    ];
    setChecks([...next]);

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        s.getTracks().forEach((t) => t.stop());
        next[0] = { ...next[0], status: "passed" };
      } catch {
        next[0] = mediaRequired
          ? { ...next[0], status: "failed", error: "Camera access required before exam questions appear" }
          : { ...next[0], status: "optional_skipped", error: "Camera not granted (optional)" };
      }
      setChecks([...next]);

      next[1] = { ...next[1], status: "checking" };
      setChecks([...next]);
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        next[1] = { ...next[1], status: "passed" };
      } catch {
        next[1] = mediaRequired
          ? { ...next[1], status: "failed", error: "Microphone audio/voice access required before exam questions appear" }
          : { ...next[1], status: "optional_skipped", error: "Microphone not granted (optional)" };
      }
    } else {
      next[0] = mediaRequired ? { ...next[0], status: "failed", error: "Camera API unavailable" } : { ...next[0], status: "optional_skipped" };
      next[1] = mediaRequired ? { ...next[1], status: "failed", error: "Microphone API unavailable" } : { ...next[1], status: "optional_skipped" };
    }
    setChecks([...next]);

    if (agentRequired) {
      next[2] = { ...next[2], status: "checking" };
      setChecks([...next]);
      const probe = await probeLocalAgentHealth();
      const minVer = agentInfo?.minAgentVersion || "1.0.0";
      if (probe.ok && compareSemver(probe.version, minVer) < 0) {
        next[2] = {
          ...next[2],
          status: "failed",
          error: `Installed agent (v${probe.version}) is outdated; requires v${minVer}+. Download and run the updated installer below to auto-upgrade.`,
        };
      } else if (probe.ok && probe.readiness && probe.readiness.ready === false && probe.readiness.incompatibleApps?.length > 0) {
        const names = probe.readiness.incompatibleApps.map((a) => a.processName).slice(0, 3).join(", ");
        next[2] = {
          ...next[2],
          status: "failed",
          error: `Agent detected active remote-control app(s): ${names}. Close them before starting.`,
        };
      } else {
        next[2] = probe.ok
          ? { ...next[2], status: "passed", error: undefined }
          : { ...next[2], status: "failed", error: "Not detected on 127.0.0.1:47123 — download & run the installer below, or launch it on the next screen" };
      }
    } else {
      next[2] = { ...next[2], status: "optional_skipped" };
    }
    setChecks([...next]);

    if (exam.monitoring?.fullscreenRequired) {
      const supported = Boolean(document.documentElement?.requestFullscreen);
      next[3] = supported
        ? { ...next[3], status: "passed" }
        : { ...next[3], status: "failed", error: "Fullscreen API unavailable" };
    } else {
      next[3] = { ...next[3], status: "optional_skipped" };
    }
    setChecks([...next]);
    setRunning(false);
  }, [agentRequired, mediaRequired, exam.monitoring?.fullscreenRequired, agentInfo?.minAgentVersion]);

  useEffect(() => {
    runChecks();
  }, [runChecks]);

  const agentStatus = checks.find((c) => c.id === "agent")?.status;
  useEffect(() => {
    if (!agentRequired || agentStatus === "passed" || agentStatus === "checking" || agentStatus === "pending") {
      return undefined;
    }
    const timer = setInterval(async () => {
      const probe = await probeLocalAgentHealth();
      const minVer = agentInfo?.minAgentVersion || "1.0.0";
      if (probe.ok && compareSemver(probe.version, minVer) >= 0 && !(probe.readiness?.incompatibleApps?.length > 0)) {
        setChecks((prev) =>
          prev.map((c) => (c.id === "agent" ? { ...c, status: "passed", error: undefined } : c))
        );
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [agentRequired, agentStatus, agentInfo?.minAgentVersion]);

  const iconForStatus = (status) => {
    if (status === "passed") return <CheckCircle2 className="h-5 w-5 text-emerald-600" />;
    if (status === "failed") return <AlertCircle className="h-5 w-5 text-amber-600" />;
    if (status === "checking") return <Loader2 className="h-5 w-5 text-primary animate-spin" />;
    return <Zap className="h-5 w-5 text-slate-400" />;
  };

  const iconForCheck = (id) => {
    if (id === "camera") return <Camera className="h-5 w-5" />;
    if (id === "microphone") return <Mic className="h-5 w-5" />;
    if (id === "agent") return <Zap className="h-5 w-5" />;
    return <Monitor className="h-5 w-5" />;
  };

  return (
    <div className="space-y-4 rounded-xl border bg-card p-5" data-testid="pre-exam-checks">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display font-semibold flex items-center gap-2 text-sm">
          <ShieldAlert className="h-4 w-4 text-primary" /> Pre-Exam System &amp; Device Check
        </h3>
        <Button type="button" variant="outline" size="sm" onClick={runChecks} disabled={running}>
          Re-check
        </Button>
      </div>
      <div className="space-y-2.5" data-testid="checks-list">
        {checks.map((check) => (
          <div key={check.id} className="flex items-center gap-3 rounded-lg border px-3 py-2.5 text-xs" data-testid={`check-${check.id}`}>
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              {iconForCheck(check.id)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">{check.label}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] ${check.required ? "bg-amber-100 text-amber-800" : "bg-muted text-muted-foreground"}`}>
                  {check.required ? "Required" : "Optional"}
                </span>
              </div>
              {check.error && <p className="mt-0.5 text-amber-700">{check.error}</p>}
              {check.id === "agent" && agentRequired && check.status !== "passed" && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {agentArtifact?.available && (
                    <a
                      href={resolveInstallerHref(agentArtifact.downloadUrl)}
                      download
                      data-testid="instructions-agent-download"
                      className="inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      <Download className="h-3 w-3" />
                      Download Agent ({agentArtifact.label}{agentArtifact.sizeBytes ? ` · ${formatBytes(agentArtifact.sizeBytes)}` : ""})
                    </a>
                  )}
                  <a
                    href="examguard://wake"
                    data-testid="instructions-agent-wake"
                    className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                  >
                    <ExternalLink className="h-3 w-3" /> Wake Installed Agent
                  </a>
                </div>
              )}
            </div>
            {iconForStatus(check.status)}
          </div>
        ))}
      </div>
      <Button size="lg" className="w-full gap-2" onClick={onReady} data-testid="instructions-start-button">
        <PlayCircle className="h-5 w-5" /> {reg.session ? "Resume examination" : "Start examination"}
      </Button>
    </div>
  );
}

export default function ExamInstructions() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const [reg, setReg] = useState(null);

  useEffect(() => {
    cachedGet("/attempts/my", { ttlMs: 30000 }).then(({ data }) => {
      const found = data.registrations.find((r) => r.exam.id === examId);
      if (!found) navigate("/candidate");
      else setReg(found);
    }).catch((e) => toast.error(apiError(e)));
  }, [examId, navigate]);

  if (!reg) return <p className="py-16 text-center text-sm text-muted-foreground" data-testid="instructions-loading">Loading…</p>;

  const exam = reg.exam;
  const hasChecks = Boolean(exam.monitoring?.fullscreenRequired || exam.monitoring?.agentRequired || exam.monitoring?.mediaRequired !== false);

  return (
    <div className="mx-auto max-w-2xl" data-testid="exam-instructions-page">
      <PageHead title={exam.title} subtitle={`${exam.jobRole} — please read the instructions carefully before starting.`} right={<StatusPill status={exam.status} />} />
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-xl border bg-card p-4 text-center" data-testid="instruction-duration">
            <Timer className="mx-auto h-5 w-5 text-primary" />
            <p className="mt-1 font-display text-lg font-bold">{exam.durationMinutes} min</p>
            <p className="text-xs text-muted-foreground">server-controlled timer</p>
          </div>
          <div className="rounded-xl border bg-card p-4 text-center" data-testid="instruction-window">
            <ClipboardList className="mx-auto h-5 w-5 text-primary" />
            <p className="mt-1 text-xs">Window closes {new Date(exam.endAt).toLocaleString()}</p>
          </div>
          <div className="rounded-xl border bg-card p-4 text-center col-span-2" data-testid="instruction-security">
            <ShieldAlert className="mx-auto h-5 w-5 text-amber-500" />
            <p className="mt-1 text-xs text-muted-foreground">Tab switches and focus loss are recorded as contextual signals and reviewed by the company.</p>
          </div>
        </div>

        <div className="rounded-xl border bg-card p-6 text-sm leading-relaxed" data-testid="instructions-body">
          <h2 className="font-display font-semibold">Instructions</h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-muted-foreground">
            <li>The timer starts when you press Start and is controlled by the server — refreshing will not pause it.</li>
            <li>Answers autosave; if you are disconnected, reopen the exam and resume.</li>
            <li>You can submit only once. Unanswered questions score zero (negative marking applies if configured).</li>
            <li>If full-screen mode is required by the exam, exiting full screen pauses interaction until you re-enter.</li>
            <li>Optional camera, face/head-pose &amp; microphone proctoring requests explicit consent and saves snapshots/short audio-video clips for authorized reviewer inspection.</li>
            <li>Desktop Companion Agent is optional unless explicitly required by the examination administrator.</li>
            <li>Do not leave the exam tab. Use one device for the entire exam.</li>
          </ul>
        </div>

        {hasChecks ? (
          <PreExamChecks exam={exam} reg={reg} onReady={() => navigate(`/candidate/exam/${examId}/run`)} />
        ) : (
          <Link to={`/candidate/exam/${examId}/run`} data-testid="instructions-start-link">
            <Button size="lg" className="w-full gap-2" data-testid="instructions-start-button">
              <PlayCircle className="h-5 w-5" /> {reg.session ? "Resume examination" : "Start examination"}
            </Button>
          </Link>
        )}
      </div>
    </div>
  );
}

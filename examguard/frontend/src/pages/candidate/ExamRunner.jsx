import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import Editor from "react-simple-code-editor";
import { highlight, languages } from "prismjs/components/prism-core";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-python";
import "prismjs/themes/prism-tomorrow.css";
import http, { apiError, BACKEND_URL, SSE_URL } from "@/utils/api";
import { formatBytes, resolveInstallerHref, useAgentInstallerInfo } from "@/utils/agentInstaller";
import MediaMonitor from "@/components/MediaMonitor";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ChevronLeft, ChevronRight, Loader2, Maximize2, WifiOff, ShieldAlert, Lock, ShieldCheck, Copy, PlugZap, RefreshCw, Play, ExternalLink, X, Download } from "lucide-react";

const CODE_TEMPLATES = {
  javascript: `const fs = require('fs');\nconst input = fs.readFileSync(0, 'utf8').trim();\n// Compute output and print with console.log\nconsole.log(input);\n`,
  python: `import sys\ndata = sys.stdin.read().strip()\n# Compute output and print\nprint(data)\n`,
  c: `#include <stdio.h>\nint main() {\n    // Read from stdin and print output\n    return 0;\n}\n`,
  cpp: `#include <iostream>\nusing namespace std;\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    // Read from cin and print to cout\n    return 0;\n}\n`,
  java: `import java.util.*;\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Read from sc and System.out.println\n    }\n}\n`,
};

function safeHighlight(code, lang) {
  try {
    const key = lang === "python" ? "python" : ["c", "cpp", "java"].includes(lang) ? "clike" : "javascript";
    const grammar = languages[key] || languages.clike || languages.js;
    return highlight(code, grammar, key);
  } catch {
    return code;
  }
}

function getOrCreateClientLockId(examId) {
  const key = `eg_client_${examId}`;
  try {
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function readLocalDraft(sessionId) {
  if (!sessionId) return null;
  try {
    const raw = localStorage.getItem(`eg_draft_${sessionId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalDraft(sessionId, answersMap, dirtySet) {
  if (!sessionId) return;
  try {
    const dirtyIds = [...(dirtySet || [])];
    if (dirtyIds.length === 0) {
      localStorage.removeItem(`eg_draft_${sessionId}`);
      return;
    }
    const unsaved = {};
    for (const qid of dirtyIds) {
      if (answersMap?.[qid]) unsaved[qid] = answersMap[qid];
    }
    localStorage.setItem(`eg_draft_${sessionId}`, JSON.stringify({ updatedAt: Date.now(), unsaved }));
  } catch { /* ignore storage quota errors */ }
}

function clearLocalDraft(sessionId) {
  if (!sessionId) return;
  try {
    localStorage.removeItem(`eg_draft_${sessionId}`);
  } catch { /* ignore */ }
}

const QuestionPalette = memo(function QuestionPalette({ questions, answers, current, onSelect, answeredCount, activeSection, hasSectionTimers }) {
  return (
    <aside className="rounded-xl border bg-card p-4" data-testid="runner-palette">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Question palette</p>
      <div className="mt-3 grid grid-cols-5 gap-2 lg:grid-cols-4">
        {questions.map((x, i) => {
          const a = answers[x.id];
          const answered = a && (a.selected != null || (a.code || "").trim() || (a.text || "").trim());
          const lockedBySection = hasSectionTimers && (x.section || 0) !== activeSection;
          return (
            <button
              key={x.id}
              disabled={lockedBySection}
              data-testid={`palette-question-${i}`}
              onClick={() => onSelect(i)}
              title={lockedBySection ? "Locked to another section" : `Question ${i + 1}`}
              className={`h-9 rounded-lg border text-sm font-semibold transition-colors ${lockedBySection ? "cursor-not-allowed bg-muted/60 text-muted-foreground/40" : i === current ? "border-primary bg-primary text-primary-foreground" : answered ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "hover:bg-accent"}`}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-muted-foreground" data-testid="runner-progress">{answeredCount} of {questions.length} answered</p>
      <p className="mt-1 text-[11px] text-muted-foreground">Answers autosave every few seconds. Timers are server-controlled.</p>
    </aside>
  );
});

export default function ExamRunner() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const clientLockId = useMemo(() => getOrCreateClientLockId(examId), [examId]);
  const clientHeaders = useMemo(() => ({ "X-Exam-Client-Id": clientLockId }), [clientLockId]);

  const [loaded, setLoaded] = useState(false);
  const [session, setSession] = useState(null);
  const [exam, setExam] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [current, setCurrent] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [secRemaining, setSecRemaining] = useState(null);
  const [currentSection, setCurrentSection] = useState(0);
  const [sectionEndsAt, setSectionEndsAt] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [advancingSection, setAdvancingSection] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  const [needsFullscreen, setNeedsFullscreen] = useState(false);
  const [fsError, setFsError] = useState("");
  const [agentRequired, setAgentRequired] = useState(false);
  const [agentStatus, setAgentStatus] = useState("not_connected");
  const [agentToken, setAgentToken] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [agentError, setAgentError] = useState("");
  const { preferred: agentArtifact } = useAgentInstallerInfo(Boolean(agentRequired && agentStatus !== "active"));
  const [runningCode, setRunningCode] = useState(false);
  const [runResult, setRunResult] = useState({});
  const [customStdinOpen, setCustomStdinOpen] = useState(false);
  const [customStdin, setCustomStdin] = useState({});
  const [proctorWarning, setProctorWarning] = useState(null);
  const [mediaState, setMediaState] = useState({ ready: false, camOk: false, micOk: false, consent: "pending" });

  const offsetRef = useRef(0);
  const dirtyRef = useRef(new Set());
  const inflightSavesRef = useRef(new Set());
  const answersRef = useRef({});
  const codeDraftsRef = useRef({});
  const lastSentRef = useRef({});
  const eventQueueRef = useRef([]);
  const flushTimerRef = useRef(null);
  const autoSubmittedRef = useRef(false);
  const autoAdvancedSecRef = useRef(-1);
  const autoPairTriedRef = useRef(false);

  const hasSectionTimers = useMemo(() => Boolean(exam?.sections?.some((s) => s.timeLimitMinutes > 0)), [exam]);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  const flushEventQueue = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (!session || eventQueueRef.current.length === 0) return;
    const batch = eventQueueRef.current.splice(0, 25);
    http.post("/security/events/batch", { sessionId: session.id, events: batch }, { headers: clientHeaders }).catch(() => {});
  }, [session, clientHeaders]);

  const report = useCallback((type, meta, { immediate = false } = {}) => {
    if (!session) return;
    const now = Date.now();
    if (type !== "heartbeat" && lastSentRef.current[type] && now - lastSentRef.current[type] < 3000) return;
    lastSentRef.current[type] = now;

    const isUrgentMedia = ["face_missing", "multiple_faces", "head_pose_away", "camera_obscured", "camera_lost", "mic_lost", "audio_activity"].includes(type);
    if (type === "heartbeat" || immediate || isUrgentMedia) {
      http.post("/security/events", { sessionId: session.id, type, meta, occurredAt: new Date(now).toISOString() }, { headers: clientHeaders }).catch(() => {});
      return;
    }
    eventQueueRef.current.push({ type, meta, occurredAt: new Date(now).toISOString() });
    if (eventQueueRef.current.length >= 5) {
      flushEventQueue();
    } else if (!flushTimerRef.current) {
      flushTimerRef.current = setTimeout(flushEventQueue, 1500);
    }
  }, [session, clientHeaders, flushEventQueue]);

  const flushDirty = useCallback(() => {
    if (!session) return Promise.resolve();
    const ids = [...dirtyRef.current];
    if (ids.length === 0) return Promise.resolve();
    dirtyRef.current.clear();
    const promises = ids.map((qid) => {
      const p = http
        .put(`/attempts/session/${session.id}/answers`, { questionId: qid, answer: answersRef.current[qid] }, { headers: clientHeaders })
        .then(() => writeLocalDraft(session.id, answersRef.current, dirtyRef.current))
        .catch(() => dirtyRef.current.add(qid))
        .finally(() => inflightSavesRef.current.delete(p));
      inflightSavesRef.current.add(p);
      return p;
    });
    return Promise.allSettled(promises);
  }, [session, clientHeaders]);

  useEffect(() => {
    http.post(`/attempts/${examId}/start`, { clientLockId }, { headers: clientHeaders }).then(({ data }) => {
      setSession(data.session);
      setExam(data.exam);
      setQuestions(data.questions);
      const secIdx = data.session.currentSection || 0;
      setCurrentSection(secIdx);
      setSectionEndsAt(data.session.sectionEndsAt || null);
      if (data.exam?.sections?.some((s) => s.timeLimitMinutes > 0)) {
        const firstInSec = data.questions.findIndex((q) => (q.section || 0) === secIdx);
        if (firstInSec >= 0) setCurrent(firstInSec);
      }
      const mergedAnswers = { ...(data.answers || {}) };
      const localDraft = readLocalDraft(data.session.id);
      if (localDraft?.unsaved && typeof localDraft.unsaved === "object") {
        for (const [qid, draftVal] of Object.entries(localDraft.unsaved)) {
          mergedAnswers[qid] = draftVal;
          dirtyRef.current.add(qid);
        }
        toast.info("Restored unsaved local answers after refresh/disconnect.");
      }
      answersRef.current = mergedAnswers;
      setAnswers(mergedAnswers);
      offsetRef.current = Date.now() - new Date(data.serverNow).getTime();
      setRemaining(new Date(data.session.endsAt).getTime() - (Date.now() - offsetRef.current));
      if (data.session.sectionEndsAt) {
        setSecRemaining(new Date(data.session.sectionEndsAt).getTime() - (Date.now() - offsetRef.current));
      }
      setNeedsFullscreen(Boolean(data.exam?.monitoring?.fullscreenRequired) && !document.fullscreenElement);
      setAgentRequired(Boolean(data.exam?.monitoring?.agentRequired));
      setAgentStatus(data.session?.agentStatus || "not_connected");
      setAgentToken(data.agentPairingToken || "");
      setLoaded(true);
    }).catch((e) => {
      toast.error(apiError(e));
      navigateRef.current("/candidate");
    });
  }, [examId, clientLockId, clientHeaders]);

  const submit = useCallback(async () => {
    if (!session || submitting) return;
    setSubmitting(true);
    setSubmitError("");
    flushEventQueue();
    try {
      await Promise.race([
        (async () => {
          await flushDirty();
          if (inflightSavesRef.current.size > 0) {
            await Promise.allSettled([...inflightSavesRef.current]);
          }
        })(),
        new Promise((resolve) => setTimeout(resolve, 3500)),
      ]);
      const { data } = await http.post(`/attempts/session/${session.id}/submit`, {}, { headers: clientHeaders });
      clearLocalDraft(session.id);
      setConfirmOpen(false);
      navigate("/candidate/submitted", { state: { summary: data.summary, examTitle: exam?.title } });
    } catch (e) {
      const msg = apiError(e);
      if (e?.response?.status === 409) {
        toast.info(msg);
        setConfirmOpen(false);
        navigate("/candidate/submitted", { state: { summary: { questions: questions.length, pendingReview: 0 }, examTitle: exam?.title } });
        return;
      }
      setSubmitError(msg);
      toast.error(msg);
      setSubmitting(false);
    }
  }, [session, submitting, flushEventQueue, flushDirty, clientHeaders, navigate, exam?.title, questions.length]);

  const advanceSection = useCallback(async () => {
    if (!session || advancingSection) return;
    setAdvancingSection(true);
    await flushDirty();
    try {
      const { data } = await http.post(`/attempts/session/${session.id}/next-section`, {}, { headers: clientHeaders });
      offsetRef.current = Date.now() - new Date(data.serverNow).getTime();
      setCurrentSection(data.currentSection);
      setSectionEndsAt(data.sectionEndsAt || null);
      const firstInNext = questions.findIndex((q) => (q.section || 0) === data.currentSection);
      if (firstInNext >= 0) setCurrent(firstInNext);
      toast.info(`Moved to section: ${exam?.sections?.[data.currentSection]?.name || data.currentSection + 1}`);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setAdvancingSection(false);
    }
  }, [session, advancingSection, flushDirty, clientHeaders, questions, exam?.sections]);

  const checkAgentStatus = useCallback(async () => {
    if (!session) return;
    try {
      const { data } = await http.get(`/attempts/session/${session.id}/agent-status`, { headers: clientHeaders });
      setAgentRequired(Boolean(data.agentRequired));
      setAgentStatus(data.agentStatus || "not_connected");
      if (data.agentStatus === "active") setAgentError("");
    } catch { /* ignore transient poll errors */ }
  }, [session, clientHeaders]);

  const pairLocalAgent = useCallback(async () => {
    if (!agentToken || pairingBusy) return;
    setPairingBusy(true);
    setAgentError("");
    const apiBase = BACKEND_URL || window.location.origin;
    try {
      const resp = await fetch("http://127.0.0.1:47123/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: agentToken, apiUrl: apiBase }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || "Local agent rejected pairing");
      }
      toast.success("Desktop Companion Agent connected");
      await checkAgentStatus();
    } catch {
      setAgentError("Could not reach local agent on http://127.0.0.1:47123. Download & run the Desktop Agent installer first, or click Launch & Connect Agent if already installed.");
    } finally {
      setPairingBusy(false);
    }
  }, [agentToken, pairingBusy, checkAgentStatus]);

  useEffect(() => {
    if (!session || !agentRequired) return undefined;
    if (agentStatus !== "active" && agentToken && !autoPairTriedRef.current) {
      autoPairTriedRef.current = true;
      const apiBase = BACKEND_URL || window.location.origin;
      fetch("http://127.0.0.1:47123/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: agentToken, apiUrl: apiBase }),
      })
        .then((r) => r.json().catch(() => ({})))
        .then((json) => { if (json?.ok) checkAgentStatus(); })
        .catch(() => {});
    }
    const intervalMs = agentStatus === "active" ? 12000 : 2500;
    const t = setInterval(checkAgentStatus, intervalMs);
    return () => clearInterval(t);
  }, [session, agentRequired, agentStatus, agentToken, checkAgentStatus]);

  useEffect(() => {
    if (!session || typeof EventSource === "undefined") return undefined;
    const es = new EventSource(`${SSE_URL}/api/attempts/session/${session.id}/stream`, { withCredentials: true });
    es.addEventListener("proctor_warning", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        setProctorWarning({ message: d.message, issuedBy: d.issuedBy, issuedAt: d.issuedAt });
        toast.warning(`Proctor notice: ${d.message}`);
      } catch { /* ignore */ }
    });
    es.addEventListener("session_terminated", (ev) => {
      let reason = "Exam session was closed by a proctor";
      try {
        const d = JSON.parse(ev.data);
        if (d.reason) reason = d.reason;
        toast.error(`Session ended by proctor: ${reason}`);
      } catch {
        toast.error(reason);
      }
      navigate("/candidate/submitted", { state: { summary: { questions: questions.length, pendingReview: 0 }, examTitle: exam?.title, terminatedReason: reason } });
    });
    es.addEventListener("session_extended", (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d.endsAt) {
          setSession((prev) => (prev ? { ...prev, endsAt: d.endsAt, status: "active" } : prev));
          setRemaining(new Date(d.endsAt).getTime() - (Date.now() - offsetRef.current));
        }
        toast.success(`Proctor granted +${d.extraMinutes || 10} extra minutes`);
      } catch { /* ignore */ }
    });
    return () => es.close();
  }, [session, navigate, questions.length, exam?.title]);

  useEffect(() => {
    if (!session) return;

    const tick = setInterval(() => {
      const serverNow = Date.now() - offsetRef.current;
      const rem = new Date(session.endsAt).getTime() - serverNow;
      setRemaining(rem);
      if (rem <= 0) {
        clearInterval(tick);
        if (!autoSubmittedRef.current) {
          autoSubmittedRef.current = true;
          toast.info("Time is up — submitting your saved answers…");
          submit();
        }
        return;
      }
      if (sectionEndsAt) {
        const sRem = new Date(sectionEndsAt).getTime() - serverNow;
        setSecRemaining(sRem);
        if (sRem <= 0 && autoAdvancedSecRef.current !== currentSection) {
          autoAdvancedSecRef.current = currentSection;
          const totalSecs = exam?.sections?.length || 0;
          if (currentSection + 1 < totalSecs) {
            toast.info("Section time expired — moving to next section…");
            advanceSection();
          } else if (!autoSubmittedRef.current) {
            autoSubmittedRef.current = true;
            toast.info("Final section expired — submitting…");
            submit();
          }
        }
      }
    }, 1000);

    const save = setInterval(flushDirty, 8000);
    const beat = setInterval(() => report("heartbeat"), 30000);

    const onVis = () => {
      if (document.hidden) {
        report("tab_hidden", undefined, { immediate: true });
        flushDirty();
      }
    };
    const onBlur = () => report("window_blur");
    const onFs = () => {
      const inFs = Boolean(document.fullscreenElement);
      if (exam?.monitoring?.fullscreenRequired) {
        setNeedsFullscreen(!inFs);
        if (!inFs) report("fullscreen_exit", undefined, { immediate: true });
      }
    };
    const onCopy = (e) => {
      if (!e.target?.closest?.(".code-editor-wrapper")) e.preventDefault?.();
      report("copy_attempt");
    };
    const onPaste = (e) => {
      const textLen = e.clipboardData?.getData("text")?.length || 0;
      const isDesc = e.target?.dataset?.questionType === "descriptive";
      if (isDesc) {
        e.preventDefault?.();
        toast.warning("External pasting is disabled for descriptive answers.");
      }
      report("paste_attempt", { length: textLen, blocked: isDesc });
    };
    const onCut = (e) => {
      if (!e.target?.closest?.(".code-editor-wrapper")) e.preventDefault?.();
      report("cut_attempt");
    };
    const onContext = (e) => {
      e.preventDefault?.();
      report("right_click");
    };
    const onKeyDown = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = String(e.key || "").toLowerCase();
      if (e.key === "F12" || (mod && e.shiftKey && ["i", "j", "c"].includes(key))) {
        e.preventDefault?.();
        report("shortcut_attempt", { key: e.key });
      } else if (e.key === "PrintScreen") {
        e.preventDefault?.();
        report("shortcut_attempt", { key: "PrintScreen" });
      }
    };
    const onOffline = () => { setOffline(true); report("network_offline"); };
    const onOnline = async () => {
      setOffline(false);
      const ids = [...dirtyRef.current];
      if (ids.length > 0 && session?.id) {
        try {
          const items = ids.map((qid) => ({ questionId: qid, answer: answersRef.current[qid] || {} }));
          const idempotencyKey = `sync-${session.id}-${Date.now()}`;
          await http.post(`/attempts/session/${session.id}/sync-offline`, { idempotencyKey, items }, { headers: clientHeaders });
          ids.forEach((qid) => dirtyRef.current.delete(qid));
          writeLocalDraft(session.id, answersRef.current, dirtyRef.current);
          toast.success("Offline answers synced to server");
        } catch {
          flushDirty();
        }
      } else {
        flushDirty();
      }
      flushEventQueue();
    };
    const onPageHide = () => {
      flushDirty();
      flushEventQueue();
      if (navigator.sendBeacon) {
        const payload = JSON.stringify({ sessionId: session.id, type: "page_unload", occurredAt: new Date().toISOString() });
        navigator.sendBeacon(`${BACKEND_URL}/api/security/events`, new Blob([payload], { type: "text/plain" }));
      }
    };
    const onBeforeUnload = (e) => { flushDirty(); e.preventDefault(); e.returnValue = ""; };

    let bc = null;
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel(`examguard-session-${session.id}`);
      bc.postMessage({ kind: "hello", ts: Date.now() });
      bc.onmessage = (ev) => {
        if (ev.data?.kind === "hello") {
          report("multi_tab", { detail: "Duplicate exam tab opened" }, { immediate: true });
          bc.postMessage({ kind: "ack" });
        } else if (ev.data?.kind === "ack") {
          report("multi_tab", { detail: "Exam already open in another tab" }, { immediate: true });
        }
      };
    }

    const checkExtendedScreen = () => {
      if (typeof window.screen?.isExtended === "boolean" && window.screen.isExtended) {
        report("multi_monitor", { detail: "screen.isExtended=true" });
      }
    };
    checkExtendedScreen();
    window.screen?.addEventListener?.("change", checkExtendedScreen);
    const screenPoll = setInterval(checkExtendedScreen, 15000);

    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    document.addEventListener("fullscreenchange", onFs);
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    document.addEventListener("cut", onCut);
    document.addEventListener("contextmenu", onContext);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      clearInterval(tick); clearInterval(save); clearInterval(beat); clearInterval(screenPoll);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (bc) bc.close();
      window.screen?.removeEventListener?.("change", checkExtendedScreen);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("contextmenu", onContext);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [session, exam, sectionEndsAt, currentSection, report, flushDirty, flushEventQueue, submit, advanceSection, clientHeaders]);

  const enterFullscreen = async () => {
    setFsError("");
    try {
      await document.documentElement.requestFullscreen();
      setNeedsFullscreen(false);
    } catch {
      setFsError("Your browser blocked automatic fullscreen. Click the button again or press F11, then click Continue.");
      if (document.fullscreenElement) setNeedsFullscreen(false);
    }
  };

  const setAnswer = useCallback((qid, patch) => {
    const defLang = questions.find((x) => x.id === qid)?.problem?.languages?.[0] || "javascript";
    const prev = answersRef.current[qid] || { selected: null, code: "", language: defLang, text: "" };
    const nextAns = { ...prev, ...patch };
    const langKey = nextAns.language || defLang;
    if (typeof nextAns.code === "string") {
      codeDraftsRef.current[qid] = { ...(codeDraftsRef.current[qid] || {}), [langKey]: nextAns.code };
    }
    const next = { ...answersRef.current, [qid]: nextAns };
    answersRef.current = next;
    dirtyRef.current.add(qid);
    writeLocalDraft(session?.id, next, dirtyRef.current);
    setAnswers(next);
  }, [questions, session?.id]);

  const changeCodingLanguage = useCallback((question, newLang) => {
    if (!question) return;
    const prevAns = answersRef.current[question.id] || {};
    const prevLang = prevAns.language || question.problem?.languages?.[0] || "javascript";
    codeDraftsRef.current[question.id] = {
      ...(codeDraftsRef.current[question.id] || {}),
      [prevLang]: prevAns.code ?? "",
    };
    const cachedDraft = codeDraftsRef.current[question.id]?.[newLang];
    const nextCode = typeof cachedDraft === "string" && cachedDraft.trim()
      ? cachedDraft
      : CODE_TEMPLATES[newLang] || "";
    setAnswer(question.id, { language: newLang, code: nextCode });
  }, [setAnswer]);

  const selectQuestion = useCallback((idx) => {
    if (hasSectionTimers && (questions[idx]?.section || 0) !== currentSection) return;
    flushDirty();
    setCurrent(idx);
  }, [flushDirty, hasSectionTimers, questions, currentSection]);

  const runExampleTests = useCallback(async (question, { useCustomInput = false } = {}) => {
    if (!session || !question || runningCode) return;
    const ans = answersRef.current[question.id] || {};
    const code = ans.code || "";
    const language = ans.language || question.problem?.languages?.[0] || "javascript";
    if (!code.trim()) {
      toast.error("Write some code first before running tests.");
      return;
    }
    setRunningCode(true);
    try {
      await flushDirty();
      const payload = { questionId: question.id, code, language };
      if (useCustomInput) payload.customInput = String(customStdin[question.id] || "");
      const { data } = await http.post(`/attempts/session/${session.id}/run-code`, payload, { headers: clientHeaders });
      setRunResult((prev) => ({ ...prev, [question.id]: data }));
      if (data.customRun) {
        if (data.error) toast.error(data.error);
        else toast.success("Custom input run finished");
      } else if (data.passed === data.total && data.total > 0) {
        toast.success(`All ${data.total} example test(s) passed!`);
      } else if (data.error) {
        toast.error(data.error);
      } else {
        toast.warning(`Passed ${data.passed} / ${data.total} example test(s)`);
      }
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setRunningCode(false);
    }
  }, [session, runningCode, flushDirty, clientHeaders, customStdin]);

  const q = questions[current];
  const mediaRequired = exam?.monitoring?.mediaRequired !== false;
  const mediaBlocked = mediaRequired && !mediaState.ready;

  useEffect(() => {
    if (!q || q.type !== "coding") return;
    const activeLang = answersRef.current[q.id]?.language || q.problem?.languages?.[0] || "javascript";
    const curCode = answersRef.current[q.id]?.code || "";
    if (!curCode.trim() && CODE_TEMPLATES[activeLang]) {
      const nextAns = { selected: null, text: "", ...(answersRef.current[q.id] || {}), language: activeLang, code: CODE_TEMPLATES[activeLang] };
      codeDraftsRef.current[q.id] = { ...(codeDraftsRef.current[q.id] || {}), [activeLang]: CODE_TEMPLATES[activeLang] };
      const next = { ...answersRef.current, [q.id]: nextAns };
      answersRef.current = next;
      setAnswers(next);
    }
  }, [q]);
  const answeredCount = useMemo(() => questions.filter((x) => {
    const a = answers[x.id];
    return a && (a.selected != null || (a.code || "").trim() || (a.text || "").trim());
  }).length, [questions, answers]);
  const mm = String(Math.max(0, Math.floor(remaining / 60000))).padStart(2, "0");
  const ss = String(Math.max(0, Math.floor((remaining % 60000) / 1000))).padStart(2, "0");
  const smm = secRemaining != null ? String(Math.max(0, Math.floor(secRemaining / 60000))).padStart(2, "0") : null;
  const sss = secRemaining != null ? String(Math.max(0, Math.floor((secRemaining % 60000) / 1000))).padStart(2, "0") : null;

  const visibleIndices = useMemo(() => {
    if (!hasSectionTimers) return questions.map((_, i) => i);
    return questions.reduce((acc, item, i) => {
      if ((item.section || 0) === currentSection) acc.push(i);
      return acc;
    }, []);
  }, [questions, hasSectionTimers, currentSection]);
  const posInSection = visibleIndices.indexOf(current);
  const hasPrevInSection = hasSectionTimers ? posInSection > 0 : current > 0;
  const hasNextInSection = hasSectionTimers ? posInSection >= 0 && posInSection < visibleIndices.length - 1 : current < questions.length - 1;
  const hasMoreSections = hasSectionTimers && currentSection + 1 < (exam?.sections?.length || 0);

  if (!loaded || !q) {
    return <div className="flex min-h-screen items-center justify-center bg-background"><Loader2 className="h-8 w-8 animate-spin text-primary" data-testid="runner-loading" /></div>;
  }

  return (
    <div className="min-h-screen bg-background" data-testid="exam-runner">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <div className="min-w-0">
            <p className="truncate font-display font-bold" data-testid="runner-exam-title">{exam.title}</p>
            {exam.sections?.length > 0 && (
              <p className="text-[11px] text-muted-foreground" data-testid="runner-section-label">
                Section {currentSection + 1}/{exam.sections.length}: {exam.sections[currentSection]?.name || "General"}
                {smm != null && ` · Section left: ${smm}:${sss}`}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3">
            {agentRequired && agentStatus === "active" && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700" data-testid="agent-active-badge">
                <ShieldCheck className="h-3.5 w-3.5" /> Agent active
              </span>
            )}
            {offline && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                <WifiOff className="h-3.5 w-3.5" /> Offline
              </span>
            )}
            <span className={`rounded-lg px-3 py-1.5 font-mono text-sm font-bold tabular-nums ${remaining < 300000 ? "bg-destructive/10 text-destructive" : "bg-muted"}`} data-testid="runner-timer">{mm}:{ss}</span>
            <Button size="sm" onClick={() => { flushDirty(); setConfirmOpen(true); }} data-testid="submit-exam-button">Submit exam</Button>
          </div>
        </div>
      </header>

      {agentRequired && agentStatus !== "active" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-sm" data-testid="agent-gate-overlay">
          <div className="w-full max-w-lg rounded-2xl border bg-card p-7 shadow-2xl">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <PlugZap className="h-5 w-5" />
              </span>
              <div>
                <h2 className="font-display text-lg font-bold">
                  {agentStatus === "stale" ? "Desktop Companion Agent Disconnected" : "Desktop Companion Agent Required"}
                </h2>
                <p className="text-xs text-muted-foreground">
                  Monitors active OS processes &amp; sockets for remote-control apps (Parsec, TightVNC, AnyDesk, TeamViewer, RDP).
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-xl border bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-1.5">
              <p><strong>1. First time on this PC?</strong> Download and open the <strong>ExamGuard Desktop Agent</strong> — it installs once, registers auto-launch, and connects automatically.</p>
              <p><strong>2. Already installed?</strong> Click <strong>Launch &amp; Connect Agent</strong> below to wake and pair via <code className="rounded bg-muted px-1 py-0.5">examguard://</code>, or click <strong>Auto-Connect Local</strong>.</p>
            </div>

            {agentError && (
              <p className="mt-3 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800" data-testid="agent-gate-error">{agentError}</p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              {agentArtifact?.available && (
                <a
                  href={resolveInstallerHref(agentArtifact.downloadUrl)}
                  download
                  data-testid="agent-download-button"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-sm font-medium text-primary hover:bg-primary/15"
                >
                  <Download className="h-4 w-4" />
                  Download Desktop Agent ({agentArtifact.label}{agentArtifact.sizeBytes ? ` · ${formatBytes(agentArtifact.sizeBytes)}` : ""})
                </a>
              )}
              {agentToken && (
                <a
                  href={`examguard://pair?token=${encodeURIComponent(agentToken)}&api=${encodeURIComponent(BACKEND_URL || window.location.origin)}`}
                  onClick={() => setTimeout(checkAgentStatus, 1800)}
                  data-testid="agent-deeplink-button"
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  <ExternalLink className="h-4 w-4" /> Launch &amp; Connect Agent
                </a>
              )}
              <Button onClick={pairLocalAgent} variant="outline" disabled={pairingBusy || !agentToken} className="gap-2" data-testid="agent-auto-connect-button">
                {pairingBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
                Auto-Connect Local
              </Button>
              <Button type="button" variant="outline" onClick={checkAgentStatus} className="gap-1.5" data-testid="agent-recheck-button">
                <RefreshCw className="h-4 w-4" /> Check
              </Button>
            </div>

            {agentToken && (
              <div className="mt-4 rounded-lg border bg-muted/30 p-3">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span>Manual CLI / Pairing Token</span>
                  <button
                    type="button"
                    onClick={() => {
                      const cmd = `node index.js --api "${BACKEND_URL || window.location.origin}" --token "${agentToken}"`;
                      navigator.clipboard?.writeText(cmd);
                      toast.success("Agent command copied");
                    }}
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                    data-testid="agent-copy-cmd-button"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy command
                  </button>
                </div>
                <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground" data-testid="agent-token-preview">{agentToken}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {needsFullscreen && !(agentRequired && agentStatus !== "active") && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-sm" data-testid="fullscreen-gate-overlay">
          <div className="max-w-md rounded-2xl border bg-card p-8 text-center shadow-2xl">
            <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
            <h2 className="mt-4 font-display text-xl font-bold">Full-screen mode required</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              This examination requires full-screen mode. Exiting full screen is recorded as a security signal. Please enter full-screen mode to continue answering questions.
            </p>
            {fsError && <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">{fsError}</p>}
            <Button onClick={enterFullscreen} className="mt-5 w-full gap-2" data-testid="enter-fullscreen-button">
              <Maximize2 className="h-4 w-4" /> Enter full screen to continue
            </Button>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-5xl px-4 pt-4">
        {proctorWarning && (
          <div className="mb-3 flex items-start justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900" data-testid="proctor-warning-banner">
            <div>
              <p className="font-semibold">Live message from exam proctor ({proctorWarning.issuedBy || "HR Proctor"})</p>
              <p className="mt-0.5">{proctorWarning.message}</p>
            </div>
            <button type="button" onClick={() => setProctorWarning(null)} aria-label="Dismiss warning" className="text-amber-700 hover:text-amber-950">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <MediaMonitor sessionId={session.id} onEvent={report} required={mediaRequired} onStatusChange={setMediaState} />
        {mediaBlocked && (
          <div className="mb-6 rounded-2xl border border-amber-300 bg-amber-50/70 p-8 text-center" data-testid="media-gate-overlay">
            <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" />
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900">Camera &amp; Audio (Voice) Required</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              This examination requires both an active webcam video feed and a live microphone audio feed. Click <strong>Allow Camera &amp; Mic</strong> above — exam questions will appear as soon as both are active.
            </p>
          </div>
        )}
      </div>

      {!mediaBlocked && (
        <div className="mx-auto grid max-w-5xl gap-6 px-4 py-6 lg:grid-cols-[1fr_220px]">
        <div className="rounded-xl border bg-card p-6" data-testid="runner-question-card">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Question {current + 1} of {questions.length} · {q.type}</p>
            <p className="text-xs text-muted-foreground">{q.marks} marks{q.negativeMarks ? ` · -${q.negativeMarks} if wrong` : ""}</p>
          </div>
          <p className="mt-4 whitespace-pre-wrap text-base leading-relaxed" data-testid="runner-question-text">{q.text}</p>

          {(q.type === "mcq" || q.type === "aptitude") && (
            <div className="mt-6 space-y-2" data-testid="runner-mcq-options">
              {(Array.isArray(q.optionOrder) && q.optionOrder.length === q.options.length
                ? q.optionOrder
                : q.options.map((_, idx) => idx)
              ).map((origIdx, displayIdx) => (
                <button
                  key={origIdx}
                  data-testid={`runner-option-${origIdx}`}
                  onClick={() => setAnswer(q.id, { selected: origIdx })}
                  className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left text-sm transition-colors ${answers[q.id]?.selected === origIdx ? "border-primary bg-primary/5 font-medium" : "hover:bg-accent"}`}
                >
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${answers[q.id]?.selected === origIdx ? "border-primary bg-primary text-primary-foreground" : ""}`}>{String.fromCharCode(65 + displayIdx)}</span>
                  {q.options[origIdx]}
                </button>
              ))}
            </div>
          )}

          {q.type === "coding" && (
            <div className="mt-6 space-y-4">
              {q.problem?.statement && <p className="whitespace-pre-wrap rounded-lg bg-muted p-4 text-sm" data-testid="runner-problem-statement">{q.problem.statement}</p>}
              {(q.problem?.inputFormat || q.problem?.outputFormat) && (
                <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                  {q.problem?.inputFormat && <p className="rounded border p-2">Input: {q.problem.inputFormat}</p>}
                  {q.problem?.outputFormat && <p className="rounded border p-2">Output: {q.problem.outputFormat}</p>}
                </div>
              )}
              {q.problem?.examples?.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2" data-testid="runner-examples">
                  {q.problem.examples.map((ex, i) => (
                    <div key={i} className="rounded-lg border p-3 font-mono text-xs">
                      <p className="font-semibold text-muted-foreground">Example {i + 1}</p>
                      <p className="mt-1 whitespace-pre-wrap">IN: {ex.input}</p>
                      <p className="whitespace-pre-wrap">OUT: {ex.output}</p>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label className="text-xs text-muted-foreground">Language:</label>
                  <select
                    data-testid="runner-language-select"
                    value={answers[q.id]?.language || q.problem?.languages?.[0] || "javascript"}
                    onChange={(e) => changeCodingLanguage(q, e.target.value)}
                    className="rounded-lg border px-2 py-1.5 text-sm"
                  >
                    {(q.problem?.languages?.length ? q.problem.languages : ["javascript", "python", "c", "cpp", "java"]).map((l) => <option key={l} value={l}>{l}</option>)}
                  </select>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="load-template-button"
                    onClick={() => {
                      const lang = answers[q.id]?.language || q.problem?.languages?.[0] || "javascript";
                      setAnswer(q.id, { code: CODE_TEMPLATES[lang] || CODE_TEMPLATES.javascript, language: lang });
                    }}
                  >
                    Load starter template
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="toggle-custom-stdin-button"
                    onClick={() => setCustomStdinOpen((v) => !v)}
                  >
                    Custom stdin
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={runningCode}
                    data-testid="run-code-button"
                    onClick={() => runExampleTests(q)}
                    className="gap-1.5"
                  >
                    {runningCode ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    Compile &amp; Run
                  </Button>
                </div>
              </div>
              {customStdinOpen && (
                <div className="rounded-lg border bg-muted/30 p-3 space-y-2" data-testid="custom-stdin-panel">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-muted-foreground">Custom Stdin Input (scratch test)</label>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={runningCode}
                      data-testid="run-custom-stdin-button"
                      onClick={() => runExampleTests(q, { useCustomInput: true })}
                    >
                      Run custom input
                    </Button>
                  </div>
                  <textarea
                    rows={3}
                    data-testid="custom-stdin-textarea"
                    value={customStdin[q.id] || ""}
                    onChange={(e) => setCustomStdin((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    className="w-full rounded-md border bg-background p-2 font-mono text-xs"
                    placeholder="Enter stdin lines here..."
                  />
                </div>
              )}
              <div className="code-editor-wrapper" data-testid="runner-code-editor">
                <Editor
                  value={answers[q.id]?.code || ""}
                  onValueChange={(code) => setAnswer(q.id, { code })}
                  highlight={(code) => safeHighlight(code, answers[q.id]?.language || q.problem?.languages?.[0] || "javascript")}
                  padding={12}
                  className="code-editor"
                  placeholder="// write your solution here (read stdin with fs.readFileSync(0, 'utf8') in JS or sys.stdin.read() in Python)"
                />
              </div>
              {runResult[q.id] && (
                <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs" data-testid="code-run-results">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                    <span>
                      {runResult[q.id].customRun ? "Custom Stdin Output" : "Sample Test Output Comparison"}
                      {runResult[q.id].language ? ` (${runResult[q.id].language})` : ""}
                    </span>
                    <div className="flex items-center gap-2">
                      {runResult[q.id].compileStatus === "compiled" && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                          Compiled
                        </span>
                      )}
                      {runResult[q.id].compileStatus === "error" && (
                        <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-800">
                          Compilation Error
                        </span>
                      )}
                      {!runResult[q.id].customRun && (
                        <span className={runResult[q.id].passed === runResult[q.id].total && runResult[q.id].total > 0 ? "text-emerald-700" : "text-amber-700"}>
                          Passed {runResult[q.id].passed} / {runResult[q.id].total}
                        </span>
                      )}
                    </div>
                  </div>
                  {runResult[q.id].error && (
                    <pre className="whitespace-pre-wrap rounded border border-red-200 bg-red-50/70 p-2 font-mono text-[11px] text-destructive">
                      {runResult[q.id].error}
                    </pre>
                  )}
                  {(runResult[q.id].results || []).map((r) => (
                    <div key={r.index} className={`rounded border p-2.5 font-mono ${runResult[q.id].customRun ? "border-slate-300 bg-background" : r.passed ? "border-emerald-300 bg-emerald-50/70" : "border-red-300 bg-red-50/70"}`}>
                      <div className="mb-1 flex items-center justify-between font-sans font-semibold">
                        <span>
                          {runResult[q.id].customRun ? "Custom Stdin Run" : `Sample Case ${r.index}`}
                          {r.timeMs ? <span className="ml-2 font-normal text-muted-foreground">({r.timeMs} ms)</span> : null}
                        </span>
                        {!runResult[q.id].customRun && (
                          <span className={r.passed ? "text-emerald-700" : "text-red-700"}>
                            {r.passed
                              ? "PASS"
                              : r.status === "time_limit_exceeded" || r.timedOut
                                ? "TIME LIMIT EXCEEDED"
                                : r.status === "runtime_error"
                                  ? "RUNTIME ERROR"
                                  : "WRONG ANSWER"}
                          </span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap text-muted-foreground">Input: {r.input || "(empty)"}</p>
                      {!runResult[q.id].customRun && <p className="whitespace-pre-wrap">Expected: {r.expected || "(empty)"}</p>}
                      <p className="whitespace-pre-wrap">Actual:   {r.actual || "(empty)"}</p>
                      {r.stderr && <p className="mt-1 whitespace-pre-wrap text-destructive">Stderr: {r.stderr}</p>}
                    </div>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground">Hidden test cases run automatically on submission and compare normalized stdout. Time limit per case: {q.problem?.timeLimitSeconds || 5}s.</p>
            </div>
          )}

          {q.type === "descriptive" && (
            <textarea
              rows={10}
              data-question-type="descriptive"
              data-testid="runner-descriptive-input"
              className="mt-6 w-full rounded-lg border bg-card p-4 text-sm outline-none focus:ring-2 ring-primary"
              placeholder="Type your answer here…"
              value={answers[q.id]?.text || ""}
              onChange={(e) => setAnswer(q.id, { text: e.target.value })}
            />
          )}

          <div className="mt-6 flex justify-between">
            <Button
              variant="outline"
              disabled={!hasPrevInSection}
              onClick={() => selectQuestion(hasSectionTimers ? visibleIndices[posInSection - 1] : current - 1)}
              data-testid="runner-prev-button"
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </Button>
            {hasNextInSection ? (
              <Button
                onClick={() => selectQuestion(hasSectionTimers ? visibleIndices[posInSection + 1] : current + 1)}
                data-testid="runner-next-button"
              >
                Next <ChevronRight className="h-4 w-4" />
              </Button>
            ) : hasMoreSections ? (
              <Button onClick={advanceSection} disabled={advancingSection} data-testid="runner-next-section-button" className="gap-1.5">
                {advancingSection ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
                Next section
              </Button>
            ) : (
              <Button onClick={() => { flushDirty(); setConfirmOpen(true); }} data-testid="runner-submit-end-button">Submit exam</Button>
            )}
          </div>
        </div>

        <QuestionPalette
          questions={questions}
          answers={answers}
          current={current}
          onSelect={selectQuestion}
          answeredCount={answeredCount}
          activeSection={currentSection}
          hasSectionTimers={hasSectionTimers}
        />
        </div>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(v) => { if (!submitting) { setConfirmOpen(v); setSubmitError(""); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle data-testid="submit-confirm-title">Submit your examination?</AlertDialogTitle>
            <AlertDialogDescription>
              You have answered {answeredCount} of {questions.length} questions. Submission is final — you cannot return.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {submitError && (
            <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="submit-error-banner">
              {submitError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting} data-testid="submit-cancel-button">Keep working</AlertDialogCancel>
            <Button type="button" onClick={submit} disabled={submitting} data-testid="submit-confirm-button" className="gap-2">
              {submitting ? <><Loader2 className="h-4 w-4 animate-spin" /> Submitting…</> : "Submit now"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

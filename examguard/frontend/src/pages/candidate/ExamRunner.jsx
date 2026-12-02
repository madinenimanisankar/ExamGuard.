import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import Editor from "react-simple-code-editor";
import { highlight, languages } from "prismjs/components/prism-core";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-python";
import "prismjs/themes/prism-tomorrow.css";
import http, { apiError, BACKEND_URL } from "@/utils/api";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ChevronLeft, ChevronRight, Loader2, Maximize2, WifiOff } from "lucide-react";

const QuestionPalette = memo(function QuestionPalette({ questions, answers, current, onSelect, answeredCount }) {
  return (
    <aside className="rounded-xl border bg-card p-4" data-testid="runner-palette">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Question palette</p>
      <div className="mt-3 grid grid-cols-5 gap-2 lg:grid-cols-4">
        {questions.map((x, i) => {
          const a = answers[x.id];
          const answered = a && (a.selected != null || (a.code || "").trim() || (a.text || "").trim());
          return (
            <button
              key={x.id}
              data-testid={`palette-question-${i}`}
              onClick={() => onSelect(i)}
              className={`h-9 rounded-lg border text-sm font-semibold transition-colors ${i === current ? "border-primary bg-primary text-primary-foreground" : answered ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "hover:bg-accent"}`}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-muted-foreground" data-testid="runner-progress">{answeredCount} of {questions.length} answered</p>
      <p className="mt-1 text-[11px] text-muted-foreground">Answers autosave every few seconds. The timer is server-controlled.</p>
    </aside>
  );
});

export default function ExamRunner() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState(false);
  const [session, setSession] = useState(null);
  const [exam, setExam] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [current, setCurrent] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  const [needsFullscreen, setNeedsFullscreen] = useState(false);

  const offsetRef = useRef(0);
  const dirtyRef = useRef(new Set());
  const inflightSavesRef = useRef(new Set());
  const answersRef = useRef({});
  const lastSentRef = useRef({});
  const eventQueueRef = useRef([]);
  const flushTimerRef = useRef(null);
  const autoSubmittedRef = useRef(false);

  // Keep answersRef synchronized without forcing monitoring/autosave effects to tear down per keystroke.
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
    http.post("/security/events/batch", { sessionId: session.id, events: batch }).catch(() => {});
  }, [session]);

  const report = useCallback((type, meta, { immediate = false } = {}) => {
    if (!session) return;
    const now = Date.now();
    if (type !== "heartbeat" && lastSentRef.current[type] && now - lastSentRef.current[type] < 3000) return;
    lastSentRef.current[type] = now;

    if (type === "heartbeat" || immediate) {
      http.post("/security/events", { sessionId: session.id, type, meta, occurredAt: new Date(now).toISOString() }).catch(() => {});
      return;
    }
    eventQueueRef.current.push({ type, meta, occurredAt: new Date(now).toISOString() });
    if (eventQueueRef.current.length >= 5) {
      flushEventQueue();
    } else if (!flushTimerRef.current) {
      flushTimerRef.current = setTimeout(flushEventQueue, 1500);
    }
  }, [session, flushEventQueue]);

  const flushDirty = useCallback(() => {
    if (!session) return Promise.resolve();
    const ids = [...dirtyRef.current];
    if (ids.length === 0) return Promise.resolve();
    dirtyRef.current.clear();
    const promises = ids.map((qid) => {
      const p = http
        .put(`/attempts/session/${session.id}/answers`, { questionId: qid, answer: answersRef.current[qid] })
        .catch(() => dirtyRef.current.add(qid))
        .finally(() => inflightSavesRef.current.delete(p));
      inflightSavesRef.current.add(p);
      return p;
    });
    return Promise.allSettled(promises);
  }, [session]);

  // Single-call start/resume: server returns questions AND saved answers together.
  useEffect(() => {
    http.post(`/attempts/${examId}/start`).then(({ data }) => {
      setSession(data.session);
      setExam(data.exam);
      setQuestions(data.questions);
      if (data.answers) {
        answersRef.current = data.answers;
        setAnswers(data.answers);
      }
      offsetRef.current = Date.now() - new Date(data.serverNow).getTime();
      setRemaining(new Date(data.session.endsAt).getTime() - (Date.now() - offsetRef.current));
      setNeedsFullscreen(Boolean(data.exam?.monitoring?.fullscreenRequired) && !document.fullscreenElement);
      setLoaded(true);
    }).catch((e) => {
      toast.error(apiError(e));
      navigate("/candidate");
    });
  }, [examId, navigate]);

  const submit = useCallback(async () => {
    if (!session || submitting) return;
    setSubmitting(true);
    flushEventQueue();
    await flushDirty();
    if (inflightSavesRef.current.size > 0) {
      await Promise.allSettled([...inflightSavesRef.current]);
    }
    try {
      const { data } = await http.post(`/attempts/session/${session.id}/submit`, {});
      navigate("/candidate/submitted", { state: { summary: data.summary, examTitle: exam?.title } });
    } catch (e) {
      toast.error(apiError(e));
      setSubmitting(false);
    }
  }, [session, submitting, flushEventQueue, flushDirty, navigate, exam?.title]);

  // Stable monitoring, timer, autosave, and multi-tab effect (never tears down on typing).
  useEffect(() => {
    if (!session) return;

    const tick = setInterval(() => {
      const rem = new Date(session.endsAt).getTime() - (Date.now() - offsetRef.current);
      setRemaining(rem);
      if (rem <= 0) {
        clearInterval(tick);
        if (!autoSubmittedRef.current) {
          autoSubmittedRef.current = true;
          toast.info("Time is up — submitting your saved answers…");
          submit();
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
    const onCopy = () => report("copy_attempt");
    const onPaste = (e) => {
      const textLen = e.clipboardData?.getData("text")?.length || 0;
      report("paste_attempt", { length: textLen });
    };
    const onCut = () => report("cut_attempt");
    const onContext = () => report("right_click");
    const onKeyDown = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = String(e.key || "").toLowerCase();
      if (e.key === "F12" || (mod && e.shiftKey && ["i", "j", "c"].includes(key))) {
        report("shortcut_attempt", { key: e.key });
      } else if (e.key === "PrintScreen") {
        report("shortcut_attempt", { key: "PrintScreen" });
      }
    };
    const onOffline = () => { setOffline(true); report("network_offline"); };
    const onOnline = () => { setOffline(false); flushDirty(); flushEventQueue(); };
    const onPageHide = () => {
      flushDirty();
      flushEventQueue();
      if (navigator.sendBeacon) {
        const payload = JSON.stringify({ sessionId: session.id, type: "page_unload", occurredAt: new Date().toISOString() });
        navigator.sendBeacon(`${BACKEND_URL}/api/security/events`, new Blob([payload], { type: "text/plain" }));
      }
    };
    const onBeforeUnload = (e) => { flushDirty(); e.preventDefault(); e.returnValue = ""; };

    // Multi-tab detection within the same browser profile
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

    // Extended/multiple-screen indicator (no permission needed)
    if (typeof window.screen?.isExtended === "boolean" && window.screen.isExtended) {
      report("multi_monitor", { detail: "screen.isExtended=true" });
    }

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
      clearInterval(tick); clearInterval(save); clearInterval(beat);
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (bc) bc.close();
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
  }, [session, exam, report, flushDirty, flushEventQueue, submit]);

  const enterFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen();
      setNeedsFullscreen(false);
    } catch {
      toast.error("Your browser blocked fullscreen mode — please allow fullscreen.");
    }
  };

  const setAnswer = useCallback((qid, patch) => {
    setAnswers((a) => {
      const defLang = questions.find((x) => x.id === qid)?.problem?.languages?.[0] || "javascript";
      const next = { ...a, [qid]: { selected: null, code: "", language: defLang, text: "", ...a[qid], ...patch } };
      answersRef.current = next;
      return next;
    });
    dirtyRef.current.add(qid);
  }, [questions]);

  const selectQuestion = useCallback((idx) => {
    flushDirty();
    setCurrent(idx);
  }, [flushDirty]);

  const q = questions[current];
  const answeredCount = useMemo(() => questions.filter((x) => {
    const a = answers[x.id];
    return a && (a.selected != null || (a.code || "").trim() || (a.text || "").trim());
  }).length, [questions, answers]);
  const mm = String(Math.max(0, Math.floor(remaining / 60000))).padStart(2, "0");
  const ss = String(Math.max(0, Math.floor((remaining % 60000) / 1000))).padStart(2, "0");

  if (!loaded || !q) {
    return <div className="flex min-h-screen items-center justify-center bg-background"><Loader2 className="h-8 w-8 animate-spin text-primary" data-testid="runner-loading" /></div>;
  }

  return (
    <div className="min-h-screen bg-background" data-testid="exam-runner">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <p className="truncate font-display font-bold" data-testid="runner-exam-title">{exam.title}</p>
          <div className="flex items-center gap-3">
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

      {needsFullscreen && (
        <div className="mx-auto mt-4 flex max-w-5xl items-center justify-between rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>Full-screen mode is required for this examination.</span>
          <Button size="sm" variant="outline" onClick={enterFullscreen} className="gap-1.5 bg-white">
            <Maximize2 className="h-4 w-4" /> Enter full screen
          </Button>
        </div>
      )}

      <div className="mx-auto grid max-w-5xl gap-6 px-4 py-6 lg:grid-cols-[1fr_220px]">
        <div className="rounded-xl border bg-card p-6" data-testid="runner-question-card">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Question {current + 1} of {questions.length} · {q.type}</p>
            <p className="text-xs text-muted-foreground">{q.marks} marks{q.negativeMarks ? ` · -${q.negativeMarks} if wrong` : ""}</p>
          </div>
          <p className="mt-4 whitespace-pre-wrap text-base leading-relaxed" data-testid="runner-question-text">{q.text}</p>

          {(q.type === "mcq" || q.type === "aptitude") && (
            <div className="mt-6 space-y-2" data-testid="runner-mcq-options">
              {q.options.map((opt, i) => (
                <button
                  key={i}
                  data-testid={`runner-option-${i}`}
                  onClick={() => setAnswer(q.id, { selected: i })}
                  className={`flex w-full items-center gap-3 rounded-lg border p-3 text-left text-sm transition-colors ${answers[q.id]?.selected === i ? "border-primary bg-primary/5 font-medium" : "hover:bg-accent"}`}
                >
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${answers[q.id]?.selected === i ? "border-primary bg-primary text-primary-foreground" : ""}`}>{String.fromCharCode(65 + i)}</span>
                  {opt}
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
              <div className="flex items-center gap-2">
                <label className="text-xs text-muted-foreground">Language:</label>
                <select data-testid="runner-language-select" value={answers[q.id]?.language || q.problem?.languages?.[0] || "javascript"} onChange={(e) => setAnswer(q.id, { language: e.target.value })} className="rounded-lg border px-2 py-1.5 text-sm">
                  {(q.problem?.languages || ["javascript"]).map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              </div>
              <div className="code-editor-wrapper" data-testid="runner-code-editor">
                <Editor
                  value={answers[q.id]?.code || ""}
                  onValueChange={(code) => setAnswer(q.id, { code })}
                  highlight={(code) => highlight(code, languages[answers[q.id]?.language === "python" ? "python" : "javascript"] || languages.js, answers[q.id]?.language === "python" ? "python" : "javascript")}
                  padding={12}
                  className="code-editor"
                  placeholder="// write your solution here"
                />
              </div>
              <p className="text-xs text-muted-foreground">Hidden test cases run after submission. Time limit per case: {q.problem?.timeLimitSeconds || 5}s.</p>
            </div>
          )}

          {q.type === "descriptive" && (
            <textarea
              rows={10}
              data-testid="runner-descriptive-input"
              className="mt-6 w-full rounded-lg border bg-card p-4 text-sm outline-none focus:ring-2 ring-primary"
              placeholder="Type your answer here…"
              value={answers[q.id]?.text || ""}
              onChange={(e) => setAnswer(q.id, { text: e.target.value })}
            />
          )}

          <div className="mt-6 flex justify-between">
            <Button variant="outline" disabled={current === 0} onClick={() => selectQuestion(current - 1)} data-testid="runner-prev-button"><ChevronLeft className="h-4 w-4" /> Previous</Button>
            {current < questions.length - 1 ? (
              <Button onClick={() => selectQuestion(current + 1)} data-testid="runner-next-button">Next <ChevronRight className="h-4 w-4" /></Button>
            ) : (
              <Button onClick={() => { flushDirty(); setConfirmOpen(true); }} data-testid="runner-submit-end-button">Submit exam</Button>
            )}
          </div>
        </div>

        <QuestionPalette questions={questions} answers={answers} current={current} onSelect={selectQuestion} answeredCount={answeredCount} />
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle data-testid="submit-confirm-title">Submit your examination?</AlertDialogTitle>
            <AlertDialogDescription>You have answered {answeredCount} of {questions.length} questions. Submission is final — you cannot return.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="submit-cancel-button">Keep working</AlertDialogCancel>
            <AlertDialogAction onClick={submit} disabled={submitting} data-testid="submit-confirm-button">{submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Submit now"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

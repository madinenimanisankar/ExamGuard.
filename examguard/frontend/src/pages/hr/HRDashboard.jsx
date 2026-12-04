import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import http, { apiError, cachedGet, getCachedSync, invalidateCache } from "@/utils/api";
import { useAuth } from "@/context/AuthContext";
import { PageHead, StatusPill, Empty } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Plus, ClipboardList, Radar, Users, FileText, Mail, Pencil, Trash2, Lock } from "lucide-react";

export default function HRDashboard() {
  const { user, company } = useAuth();
  const [exams, setExams] = useState(() => getCachedSync("/exams", 60000)?.exams || null);
  const [busyId, setBusyId] = useState("");

  const loadExams = useCallback((force = false) => {
    return cachedGet("/exams", { ttlMs: 10000, force })
      .then(({ data, fromCache }) => {
        setExams(data.exams);
        if (fromCache) {
          cachedGet("/exams", { force: true }).then((fresh) => {
            setExams(fresh.data.exams);
          }).catch(() => {});
        }
      })
      .catch((e) => toast.error(apiError(e)));
  }, []);

  useEffect(() => {
    loadExams(false);
  }, [loadExams]);

  const resendVerification = async () => {
    try {
      const { data } = await http.post("/auth/resend-verification");
      if (data.debugVerifyUrl) window.open(data.debugVerifyUrl, "_self");
      else toast.success(data.message || "Verification email sent");
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const deleteDraft = async (exam) => {
    if (busyId) return;
    if (!window.confirm(`Delete draft examination "${exam.title}" and all its questions?`)) return;
    setBusyId(exam._id);
    try {
      await http.delete(`/exams/${exam._id}`);
      toast.success("Draft examination deleted");
      invalidateCache("/exams");
      await loadExams(true);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusyId("");
    }
  };

  const closeExam = async (exam) => {
    if (busyId) return;
    if (!window.confirm(`Close "${exam.title}"? Candidates will no longer be able to start new attempts.`)) return;
    setBusyId(exam._id);
    try {
      await http.post(`/exams/${exam._id}/close`);
      toast.success("Examination closed");
      invalidateCache("/exams");
      await loadExams(true);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusyId("");
    }
  };

  return (
    <div data-testid="hr-dashboard">
      <PageHead
        title="My examinations"
        subtitle={`Welcome back, ${user?.name}. Manage assessments, invitations, monitoring and results.`}
        right={
          <Link to="/hr/exams/new" data-testid="create-exam-button">
            <Button className="gap-2"><Plus className="h-4 w-4" /> Create examination</Button>
          </Link>
        }
      />

      {company?.status !== "verified" && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800" data-testid="company-pending-banner">
          <span className="font-semibold">Company verification pending.</span> You can prepare examinations, but publishing requires the platform administrator to verify {company?.name || "your company"}.
          {!user?.emailVerified && (
            <button onClick={resendVerification} data-testid="resend-verification-button" className="ml-2 font-semibold underline">
              Resend verification email
            </button>
          )}
        </div>
      )}

      {!exams ? (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3" data-testid="hr-dashboard-loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-52 animate-pulse rounded-xl border bg-card p-5">
              <div className="h-5 w-2/3 rounded bg-muted" />
              <div className="mt-2 h-3 w-1/3 rounded bg-muted" />
              <div className="mt-5 grid grid-cols-4 gap-2">
                {[0, 1, 2, 3].map((j) => <div key={j} className="h-14 rounded-lg bg-muted" />)}
              </div>
            </div>
          ))}
        </div>
      ) : exams.length === 0 ? (
        <Empty
          icon={ClipboardList}
          title="No examinations yet"
          hint="Create your first assessment, pick a paper pattern (MCQ, coding, aptitude, descriptive), then invite candidates by email."
          action={<Link to="/hr/exams/new" data-testid="empty-create-exam"><Button className="gap-2"><Plus className="h-4 w-4" /> Create examination</Button></Link>}
        />
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {exams.map((exam) => (
            <div key={exam._id} data-testid={`exam-card-${exam._id}`} className="flex flex-col rounded-xl border bg-card p-5 transition-shadow hover:shadow-md">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-lg font-semibold leading-snug" data-testid="exam-card-title">{exam.title}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">{exam.jobRole}</p>
                </div>
                <StatusPill status={exam.status} />
              </div>
              <div className="mt-4 grid grid-cols-4 gap-2 text-center text-xs text-muted-foreground">
                <div className="rounded-lg bg-muted p-2"><span className="flex items-center justify-center gap-1 font-display text-base font-bold text-foreground"><FileText className="h-3.5 w-3.5" />{exam.questionCount}</span>questions</div>
                <div className="rounded-lg bg-muted p-2"><span className="flex items-center justify-center gap-1 font-display text-base font-bold text-foreground"><Mail className="h-3.5 w-3.5" />{exam.invitationCount}</span>invited</div>
                <div className="rounded-lg bg-muted p-2"><span className="flex items-center justify-center gap-1 font-display text-base font-bold text-foreground"><Users className="h-3.5 w-3.5" />{exam.sessionCount}</span>sessions</div>
                <div className="rounded-lg bg-muted p-2"><span className="flex items-center justify-center gap-1 font-display text-base font-bold text-foreground"><Radar className="h-3.5 w-3.5" />{exam.openAlerts}</span>alerts</div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2 text-xs font-medium">
                <Link to={`/hr/exams/${exam._id}/questions`} data-testid={`exam-link-questions-${exam._id}`} className="rounded-lg border px-3 py-1.5 hover:bg-accent">Questions</Link>
                <Link to={`/hr/exams/${exam._id}/invitations`} data-testid={`exam-link-invitations-${exam._id}`} className="rounded-lg border px-3 py-1.5 hover:bg-accent">Invitations</Link>
                <Link to={`/hr/exams/${exam._id}/monitor`} data-testid={`exam-link-monitor-${exam._id}`} className="rounded-lg border px-3 py-1.5 hover:bg-accent">Monitor</Link>
                <Link to={`/hr/exams/${exam._id}/results`} data-testid={`exam-link-results-${exam._id}`} className="rounded-lg border px-3 py-1.5 hover:bg-accent">Results</Link>
                {exam.status !== "closed" && (
                  <Link to={`/hr/exams/${exam._id}/edit`} data-testid={`exam-link-edit-${exam._id}`} className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 hover:bg-accent">
                    <Pencil className="h-3 w-3" /> Edit
                  </Link>
                )}
                {exam.status === "published" && (
                  <button
                    type="button"
                    disabled={busyId === exam._id}
                    onClick={() => closeExam(exam)}
                    data-testid={`exam-close-${exam._id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-3 py-1.5 text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                  >
                    <Lock className="h-3 w-3" /> Close
                  </button>
                )}
                {exam.status === "draft" && (
                  <button
                    type="button"
                    disabled={busyId === exam._id}
                    onClick={() => deleteDraft(exam)}
                    data-testid={`exam-delete-${exam._id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 px-3 py-1.5 text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" /> Delete
                  </button>
                )}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">{exam.totalMarks} marks · {exam.durationMinutes} min · {exam.questionTypes.join(" + ")}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

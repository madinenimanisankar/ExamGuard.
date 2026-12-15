import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import http, { apiError } from "@/utils/api";
import { formatBytes, resolveInstallerHref, useAgentInstallerInfo } from "@/utils/agentInstaller";
import { useAuth } from "@/context/AuthContext";
import { StatusPill } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Loader2, CalendarClock, Timer, FileText, Download, MonitorCheck } from "lucide-react";

const fmt = (d) => new Date(d).toLocaleString();

export default function InvitationLanding() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { user, setUser } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ name: "", password: "" });
  const [busy, setBusy] = useState(false);
  const agentRequired = Boolean(data?.exam?.monitoring?.agentRequired);
  const { preferred: agentArtifact } = useAgentInstallerInfo(agentRequired);

  useEffect(() => {
    http.get(`/invitations/lookup/${token}`).then(({ data }) => setData(data)).catch((e) => setError(apiError(e, "This invitation link is invalid")));
  }, [token]);

  const register = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { data: regData } = await http.post("/auth/candidate/register", { invitationToken: token, ...form });
      setUser(regData.user);
      toast.success("Registered — good luck!");
      navigate("/candidate");
    } catch (err) {
      if (err?.response?.data?.code === "ACCOUNT_EXISTS") {
        toast.info("An account already exists for this email. Please log in with your existing password to accept this invitation.");
        navigate(`/login?redirect=${encodeURIComponent(`/candidate/invitation/${token}`)}`);
      } else {
        toast.error(apiError(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const accept = async () => {
    setBusy(true);
    try {
      await http.post("/auth/candidate/accept-invitation", { invitationToken: token });
      toast.success("Invitation accepted");
      navigate("/candidate");
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4" data-testid="invitation-error-page">
        <div className="max-w-md rounded-2xl border bg-card p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-3 font-display text-xl font-bold" data-testid="invitation-error-title">Invitation problem</h1>
          <p className="mt-2 text-sm text-muted-foreground" data-testid="invitation-error-message">{error}</p>
          <Link to="/login" className="mt-4 inline-block text-sm font-semibold text-primary hover:underline" data-testid="invitation-error-login-link">Go to login</Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return <div className="flex min-h-screen items-center justify-center bg-background"><Loader2 className="h-8 w-8 animate-spin text-primary" data-testid="invitation-loading" /></div>;
  }

  const { exam, companyName, invitation } = data;
  const invitable = ["pending", "sent"].includes(invitation.status);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10" data-testid="invitation-landing-page">
      <div className="w-full max-w-lg rounded-2xl border bg-card p-8 shadow-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0B1220] text-white"><ShieldCheck className="h-5 w-5" /></span>
            <span className="font-display text-lg font-bold">ExamGuard</span>
          </div>
          <StatusPill status={invitation.status} />
        </div>

        <h1 className="mt-6 font-display text-2xl font-bold" data-testid="invitation-exam-title">{exam.title}</h1>
        <p className="text-sm text-muted-foreground">{companyName} · {exam.jobRole}</p>

        <div className="mt-5 space-y-2 rounded-xl bg-muted p-4 text-sm" data-testid="invitation-details">
          <p className="flex items-center gap-2"><CalendarClock className="h-4 w-4" /> {fmt(exam.startAt)} → {fmt(exam.endAt)}</p>
          <p className="flex items-center gap-2"><Timer className="h-4 w-4" /> {exam.durationMinutes} minutes · {exam.questionTypes.join(", ")}</p>
          <p className="flex items-center gap-2"><FileText className="h-4 w-4" /> {exam.negativeMarking?.enabled ? `Negative marking: -${exam.negativeMarking.defaultNegative} per wrong MCQ` : "No negative marking"}</p>
        </div>
        {exam.instructions && <p className="mt-4 whitespace-pre-wrap rounded-xl border p-4 text-sm text-muted-foreground" data-testid="invitation-instructions">{exam.instructions}</p>}
        {agentRequired && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950" data-testid="invitation-agent-notice">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <MonitorCheck className="h-4 w-4 text-amber-700" /> Desktop Companion Agent Required
                </p>
                <p className="text-amber-900/90">
                  This exam uses ExamGuard&apos;s OS monitor to verify no remote desktop tools (TightVNC, Parsec, AnyDesk, TeamViewer) are active. Download and run it once before starting.
                </p>
              </div>
              {agentArtifact?.available && (
                <a
                  href={resolveInstallerHref(agentArtifact.downloadUrl)}
                  download
                  data-testid="invitation-agent-download"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download ({agentArtifact.label}{agentArtifact.sizeBytes ? ` · ${formatBytes(agentArtifact.sizeBytes)}` : ""})
                </a>
              )}
            </div>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground" data-testid="invitation-privacy-note">
          Invited email: {invitation.maskedEmail}. Activity inside the exam (tab switches, focus loss) may be recorded as contextual security signals for the company's review.
        </p>

        {invitation.status === "accepted" && (
          <div className="mt-6">
            <p className="text-sm text-emerald-700" data-testid="invitation-accepted-note">You are registered for this examination.</p>
            <Link to="/candidate" data-testid="invitation-to-dashboard"><Button className="mt-3 w-full">Go to my dashboard</Button></Link>
          </div>
        )}
        {invitable && user?.role === "candidate" && (
          <Button className="mt-6 w-full" onClick={accept} disabled={busy} data-testid="accept-invitation-button">{busy && <Loader2 className="h-4 w-4 animate-spin" />} Accept invitation as {user.email}</Button>
        )}
        {invitable && !user && (
          <form onSubmit={register} className="mt-6 space-y-4" data-testid="invitation-register-form">
            <div>
              <label htmlFor="name" className="mb-1.5 block text-sm font-medium">Your full name</label>
              <input id="name" data-testid="invitation-name-input" required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="w-full rounded-lg border px-3 py-2.5 text-sm outline-none focus:ring-2 ring-primary" />
            </div>
            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium">Choose a password</label>
              <input id="password" data-testid="invitation-password-input" type="password" required value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder="8+ chars, letter + number" className="w-full rounded-lg border px-3 py-2.5 text-sm outline-none focus:ring-2 ring-primary" />
            </div>
            <Button type="submit" className="w-full" disabled={busy} data-testid="invitation-register-button">{busy && <Loader2 className="h-4 w-4 animate-spin" />} Register with this invitation</Button>
            <p className="text-center text-xs text-muted-foreground">
              Already registered with this email?{" "}
              <Link
                to={`/login?redirect=${encodeURIComponent(`/candidate/invitation/${token}`)}`}
                className="font-semibold text-primary hover:underline"
                data-testid="invitation-existing-login-link"
              >
                Log in to accept
              </Link>
            </p>
          </form>
        )}
        {invitable && user && user.role !== "candidate" && (
          <p className="mt-6 text-sm text-muted-foreground" data-testid="invitation-wrong-role">You are logged in as {user.role}. Log in with the invited candidate account to accept.</p>
        )}
        {!invitable && invitation.status !== "accepted" && (
          <p className="mt-6 text-sm text-destructive" data-testid="invitation-closed">This invitation is {invitation.status}.</p>
        )}
      </div>
    </div>
  );
}

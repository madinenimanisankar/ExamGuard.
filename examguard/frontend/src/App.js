import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/context/AuthContext";
import Layout from "@/components/Layout";
import { RequireAuth, RequireRole, FullLoader } from "@/components/Guard";
import Landing from "@/pages/Landing";
import Login from "@/pages/auth/Login";

// Route-based code splitting so Landing/Login load immediately without heavy editor/chart chunks.
const RegisterCompany = lazy(() => import("@/pages/auth/RegisterCompany"));
const ForgotPassword = lazy(() => import("@/pages/auth/ForgotPassword"));
const ResetPassword = lazy(() => import("@/pages/auth/ResetPassword"));
const VerifyEmail = lazy(() => import("@/pages/auth/VerifyEmail"));
const HRDashboard = lazy(() => import("@/pages/hr/HRDashboard"));
const CreateExam = lazy(() => import("@/pages/hr/CreateExam"));
const ExamQuestions = lazy(() => import("@/pages/hr/ExamQuestions"));
const ExamInvitations = lazy(() => import("@/pages/hr/ExamInvitations"));
const ExamMonitor = lazy(() => import("@/pages/hr/ExamMonitor"));
const ExamResults = lazy(() => import("@/pages/hr/ExamResults"));
const AlertsConsole = lazy(() => import("@/pages/hr/AlertsConsole"));
const CandidateDashboard = lazy(() => import("@/pages/candidate/CandidateDashboard"));
const InvitationLanding = lazy(() => import("@/pages/candidate/InvitationLanding"));
const ExamInstructions = lazy(() => import("@/pages/candidate/ExamInstructions"));
const ExamRunner = lazy(() => import("@/pages/candidate/ExamRunner"));
const Submitted = lazy(() => import("@/pages/candidate/Submitted"));
const AdminDashboard = lazy(() => import("@/pages/admin/AdminDashboard"));

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<FullLoader label="Loading page…" />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<RegisterCompany />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route path="/candidate/invitation/:token" element={<InvitationLanding />} />
            <Route element={<RequireAuth><Layout /></RequireAuth>}>
              <Route path="/hr" element={<RequireRole role="hr"><HRDashboard /></RequireRole>} />
              <Route path="/hr/exams/new" element={<RequireRole role="hr"><CreateExam /></RequireRole>} />
              <Route path="/hr/exams/:examId/edit" element={<RequireRole role="hr"><CreateExam edit /></RequireRole>} />
              <Route path="/hr/exams/:examId/questions" element={<RequireRole role="hr"><ExamQuestions /></RequireRole>} />
              <Route path="/hr/exams/:examId/invitations" element={<RequireRole role="hr"><ExamInvitations /></RequireRole>} />
              <Route path="/hr/exams/:examId/monitor" element={<RequireRole role="hr"><ExamMonitor /></RequireRole>} />
              <Route path="/hr/exams/:examId/results" element={<RequireRole role="hr"><ExamResults /></RequireRole>} />
              <Route path="/alerts" element={<RequireRole role="hr"><AlertsConsole /></RequireRole>} />
              <Route path="/candidate" element={<RequireRole role="candidate"><CandidateDashboard /></RequireRole>} />
              <Route path="/candidate/exam/:examId" element={<RequireRole role="candidate"><ExamInstructions /></RequireRole>} />
              <Route path="/candidate/exam/:examId/run" element={<RequireRole role="candidate"><ExamRunner /></RequireRole>} />
              <Route path="/candidate/submitted" element={<RequireRole role="candidate"><Submitted /></RequireRole>} />
              <Route path="/admin" element={<RequireRole role="admin"><AdminDashboard /></RequireRole>} />
            </Route>
            <Route path="*" element={<Landing />} />
          </Routes>
        </Suspense>
        <Toaster richColors position="top-right" />
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;

import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Login from "@/pages/auth/Login";
import RegisterCompany from "@/pages/auth/RegisterCompany";
import AlertsConsole from "@/pages/hr/AlertsConsole";
import AdminDashboard from "@/pages/admin/AdminDashboard";
import HRIntelligenceHub from "@/components/HRIntelligenceHub";
import ExamMonitor from "@/pages/hr/ExamMonitor";
import ExamResults from "@/pages/hr/ExamResults";
import ExamRunner from "@/pages/candidate/ExamRunner";
import MediaMonitor from "@/components/MediaMonitor";
import http, { cachedGet } from "@/utils/api";
import { useAuth } from "@/context/AuthContext";

jest.mock("@/utils/api", () => {
  const actual = jest.requireActual("@/utils/api");
  return {
    __esModule: true,
    ...actual,
    default: {
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    },
    cachedGet: jest.fn(),
    getCachedSync: jest.fn(() => null),
    invalidateCache: jest.fn(),
  };
});

jest.mock("@/context/AuthContext", () => ({
  useAuth: jest.fn(),
}));

jest.mock("react-router-dom", () => {
  const actual = jest.requireActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => jest.fn(),
    useParams: () => ({ examId: "ex1" }),
  };
});

describe("ExamGuard Frontend Component & Auth Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    http.get.mockResolvedValue({ data: {} });
    http.post.mockResolvedValue({ data: {} });
    http.put.mockResolvedValue({ data: {} });
    http.delete.mockResolvedValue({ data: {} });
    useAuth.mockReturnValue({
      user: { id: "u1", email: "hr@acme.com", role: "hr" },
      company: { id: "c1", name: "Acme", status: "verified" },
      setUser: jest.fn(),
      setCompany: jest.fn(),
    });
  });

  test("Login shows immediate loading state and prevents duplicate submission", async () => {
    let resolveLogin;
    http.post.mockImplementation(() => new Promise((r) => { resolveLogin = r; }));

    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByTestId("login-email"), { target: { value: "hr@acme.com" } });
    fireEvent.change(screen.getByTestId("login-password"), { target: { value: "Hr@12345" } });
    fireEvent.click(screen.getByTestId("login-submit"));
    fireEvent.click(screen.getByTestId("login-submit"));

    expect(screen.getByTestId("login-submit")).toBeDisabled();
    expect(screen.getByTestId("login-submit")).toHaveTextContent(/Signing in/i);
    expect(http.post).toHaveBeenCalledTimes(1);

    resolveLogin({ data: { user: { role: "hr", name: "HR" }, company: { name: "Acme" } } });
    await waitFor(() => expect(screen.getByTestId("login-submit")).not.toBeDisabled());
  });

  test("RegisterCompany updates both setUser and setCompany on success", async () => {
    const setUser = jest.fn();
    const setCompany = jest.fn();
    useAuth.mockReturnValue({ user: null, company: null, setUser, setCompany });
    http.post.mockResolvedValue({
      data: {
        user: { id: "u2", email: "new@co.com", role: "hr" },
        company: { id: "c2", name: "NewCo", status: "pending" },
      },
    });

    render(
      <MemoryRouter>
        <RegisterCompany />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByTestId("companyName"), { target: { value: "NewCo" } });
    fireEvent.change(screen.getByTestId("hrName"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByTestId("email"), { target: { value: "new@co.com" } });
    fireEvent.change(screen.getByTestId("password"), { target: { value: "Pass@1234" } });
    fireEvent.click(screen.getByTestId("register-submit"));

    await waitFor(() => {
      expect(setUser).toHaveBeenCalledWith(expect.objectContaining({ email: "new@co.com" }));
      expect(setCompany).toHaveBeenCalledWith(expect.objectContaining({ name: "NewCo" }));
    });
  });

  test("AlertsConsole renders alert evidence using eventType without crashing", async () => {
    cachedGet.mockImplementation((url) => {
      if (url === "/exams") return Promise.resolve({ data: { exams: [{ _id: "ex1", title: "Demo Exam" }] } });
      return Promise.resolve({
        data: {
          alerts: [
            {
              _id: "al1",
              riskLevel: "high",
              riskScore: 70,
              status: "new",
              category: "prohibited_app",
              createdAt: new Date().toISOString(),
              candidateId: { email: "cand@test.com" },
              examId: { title: "Demo Exam" },
              reasons: ["Prohibited app indicator (+70)"],
              evidence: [
                { eventType: "prohibited_app", source: "simulation", at: new Date().toISOString(), meta: { processName: "AnyDesk.exe" } },
                { eventType: "remote_desktop", source: "agent", at: new Date().toISOString(), meta: { processName: "parsec.exe" } },
              ],
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        },
      });
    });

    render(
      <MemoryRouter>
        <AlertsConsole />
      </MemoryRouter>
    );

    const card = await screen.findByTestId("alert-card-al1");
    expect(card).toHaveTextContent(/Simulated Demo/i);
    fireEvent.click(card);
    const evidence = await screen.findByTestId("alert-evidence");
    expect(evidence).toHaveTextContent(/prohibited app/i);
    expect(evidence).toHaveTextContent(/AnyDesk\.exe/);
    expect(evidence).toHaveTextContent(/Companion Agent/i);
  });

  test("AdminDashboard renders Companies, Users, Exams & System Health telemetry tabs", async () => {
    useAuth.mockReturnValue({
      user: { id: "adm1", email: "admin@examguard.test", role: "admin" },
      company: null,
      setUser: jest.fn(),
      setCompany: jest.fn(),
    });
    cachedGet.mockImplementation((url) => {
      if (url.startsWith("/admin/overview")) {
        return Promise.resolve({
          data: { companies: 2, pendingCompanies: 1, suspendedCompanies: 0, users: 5, exams: 3, publishedExams: 2, sessions: 4, activeSessions: 1, alerts: 1, openAlerts: 1 },
        });
      }
      if (url.startsWith("/admin/system-health")) {
        return Promise.resolve({
          data: {
            ok: true, pid: 1234, uptimeSec: 42, cpuCores: 4,
            cpuUsage: { userMs: 12, systemMs: 5 },
            db: "connected", redis: "disabled",
            queue: { mode: "memory", queued: 0, processed: 7, dropped: 0 },
            sseSubscribers: 2, activeSessions: 1,
            memoryMB: { rss: 85, heapUsed: 42 },
            recentErrors: [],
          },
        });
      }
      return Promise.resolve({ data: { companies: [], users: [], exams: [], alerts: [], logs: [], pagination: { page: 1, totalPages: 1, total: 0 } } });
    });

    render(
      <MemoryRouter>
        <AdminDashboard />
      </MemoryRouter>
    );

    expect(await screen.findByTestId("admin-overview")).toBeInTheDocument();
    expect(screen.getByTestId("admin-tab-exams")).toBeInTheDocument();
    expect(screen.getByTestId("admin-tab-health")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId("admin-tab-health"));
    fireEvent.click(screen.getByTestId("admin-tab-health"));
    expect(await screen.findByTestId("admin-system-health")).toBeInTheDocument();
    expect(screen.getByTestId("health-db")).toHaveTextContent("connected");
    expect(screen.getByTestId("health-memory")).toHaveTextContent("85 / 42 MB");

    http.get.mockImplementation((url) => {
      if (url.includes("/admin/security/remote-access/summary")) {
        return Promise.resolve({
          data: {
            totalMonitoredCandidates: 12,
            healthyAgents: 11,
            monitoringInterruptions: 1,
            detectedRemoteApplications: 2,
            confirmedRemoteSessions: 1,
            highRiskIncidents: 1,
            criticalIncidents: 1,
            pendingHrInvestigations: 2,
          },
        });
      }
      if (url.includes("/admin/security/remote-access")) {
        return Promise.resolve({
          data: {
            incidents: [
              {
                _id: "inc-ra-1",
                application: "TightVNC",
                processName: "microsoft.exe [renamed tvnserver.exe]",
                sessionStage: "session_confirmed",
                confirmedSession: true,
                agentHealth: "healthy",
                confidence: 0.96,
                riskScore: 88,
                riskLevel: "critical",
                detectionMethods: ["pe_metadata_masquerade", "network_port"],
                explanation: "Confirmed renamed TightVNC session",
                candidateId: { name: "Alex", email: "alex@test.com" },
                examId: { title: "Systems Exam" },
                companyId: { name: "Acme Corp" },
                review: { status: "new" },
                lastSeenAt: new Date().toISOString(),
              },
            ],
            pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    fireEvent.mouseDown(screen.getByTestId("admin-tab-remote"));
    fireEvent.click(screen.getByTestId("admin-tab-remote"));
    expect(await screen.findByTestId("remote-assistance-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("ra-incident-card-inc-ra-1")).toBeInTheDocument();
    expect(screen.getByTestId("ra-stat-confirmed")).toHaveTextContent("1");
    expect(screen.getByTestId("ra-incident-card-inc-ra-1")).toHaveTextContent(/CONFIRMED SESSION/);
  });

  test("ExamMonitor renders session rows with valid id keys", async () => {
    http.get.mockImplementation((url) => {
      if (url.startsWith("/exams/")) {
        return Promise.resolve({
          data: {
            exam: {
              _id: "ex1",
              title: "Demo Exam",
              monitoring: { fullscreenRequired: false, simulatorEnabled: true, thresholds: { medium: 40, high: 70, critical: 90 }, weights: {}, prohibitedList: [] },
            },
          },
        });
      }
      return Promise.resolve({
        data: {
          sessions: [
            {
              id: "sess123",
              candidate: { name: "Alice", email: "alice@test.com" },
              status: "active",
              startedAt: new Date().toISOString(),
              endsAt: new Date(Date.now() + 600000).toISOString(),
              riskScore: 45,
              peakRiskScore: 45,
              alertsCount: 1,
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        },
      });
    });

    render(
      <MemoryRouter>
        <ExamMonitor />
      </MemoryRouter>
    );

    const row = await screen.findByTestId("session-row-sess123");
    expect(row).toHaveTextContent("alice@test.com");
  });

  test("ExamResults renders summary stats, analytics charts, and print button", async () => {
    cachedGet.mockResolvedValue({
      data: {
        exam: { _id: "ex1", title: "Midterm", totalMarks: 100, resultVisibility: "immediate", resultsReleased: true },
        summary: { completed: 1, totalSessions: 1, pendingManual: 0, flaggedSessions: 0, avgScore: 80 },
        pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        rows: [
          {
            sessionId: "s1",
            name: "Alice",
            email: "alice@test.com",
            status: "submitted",
            totalScore: 80,
            maxScore: 100,
            breakdown: { mcq: 80 },
            timeTakenMin: 12,
            rank: 1,
            securityStatus: "clear",
            openAlerts: 0,
            pendingManual: 0,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <ExamResults />
      </MemoryRouter>
    );

    expect(await screen.findByTestId("exam-results-page")).toBeInTheDocument();
    expect(screen.getByTestId("stat-avg-score")).toHaveTextContent("80");
    expect(screen.getByTestId("results-analytics-charts")).toBeInTheDocument();
    expect(screen.getByTestId("print-results-button")).toBeInTheDocument();
  });

  test("MediaMonitor requires consent and supports explicit opt-out", () => {
    render(<MediaMonitor onEvent={jest.fn()} />);
    expect(screen.getByTestId("media-consent-banner")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("media-skip-button"));
    expect(screen.getByTestId("media-monitor-declined")).toBeInTheDocument();
  });

  test("ExamRunner blocks with Desktop Companion Agent gate when agentRequired=true and allows direct submission when agentRequired=false", async () => {
    useAuth.mockReturnValue({
      user: { id: "c1", email: "cand@test.com", role: "candidate" },
      company: null,
      setUser: jest.fn(),
      setCompany: jest.fn(),
    });
    http.get.mockImplementation((url) => {
      if (url === "/agent/installer-info") {
        return Promise.resolve({
          data: {
            anyAvailable: true,
            platforms: {
              win: { platform: "win", label: "Windows (64-bit)", available: true, filename: "examguard-agent.exe", sizeBytes: 42000000, downloadUrl: "/api/agent/download/win" },
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    http.post.mockImplementation((url) => {
      if (url.includes("/start")) {
        return Promise.resolve({
          data: {
            session: {
              id: "sess-a1",
              startedAt: new Date().toISOString(),
              endsAt: new Date(Date.now() + 1800000).toISOString(),
              status: "active",
              agentStatus: "not_connected",
            },
            agentPairingToken: "agent-jwt-demo-token",
            serverNow: new Date().toISOString(),
            exam: {
              id: "ex1",
              title: "Proctored Assessment",
              durationMinutes: 30,
              sections: [],
              monitoring: { fullscreenRequired: false, agentRequired: true, mediaRequired: false },
            },
            questions: [{ id: "q1", type: "mcq", text: "Test question?", marks: 5, options: ["A", "B"], order: 0 }],
            answers: {},
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const { unmount } = render(
      <MemoryRouter>
        <ExamRunner />
      </MemoryRouter>
    );

    expect(await screen.findByTestId("agent-gate-overlay")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-download-button")).toHaveAttribute("href", expect.stringContaining("/api/agent/download/win"));
    expect(screen.getByTestId("agent-deeplink-button")).toHaveAttribute("href", expect.stringContaining("examguard://pair?token="));
    expect(screen.getByTestId("agent-auto-connect-button")).toBeInTheDocument();
    expect(screen.getByTestId("agent-token-preview")).toHaveTextContent("agent-jwt-demo-token");
    unmount();

    http.get.mockImplementation((url) => {
      if (url === "/agent/installer-info") {
        return Promise.resolve({
          data: {
            anyAvailable: true,
            platforms: {
              win: { platform: "win", label: "Windows (64-bit)", available: true, filename: "examguard-agent.exe", sizeBytes: 42000000, downloadUrl: "/api/agent/download/win" },
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    http.post.mockImplementation((url) => {
      if (url.includes("/start")) {
        return Promise.resolve({
          data: {
            session: {
              id: "sess-a2",
              startedAt: new Date().toISOString(),
              endsAt: new Date(Date.now() + 1800000).toISOString(),
              status: "active",
              agentStatus: "not_connected",
            },
            serverNow: new Date().toISOString(),
            exam: {
              id: "ex1",
              title: "Open Browser Assessment",
              durationMinutes: 30,
              sections: [],
              monitoring: { fullscreenRequired: false, agentRequired: false, mediaRequired: false },
            },
            questions: [{ id: "q1", type: "mcq", text: "What is 2+2?", marks: 5, options: ["3", "4"], order: 0 }],
            answers: {},
          },
        });
      }
      if (url.includes("/submit")) {
        return Promise.resolve({ data: { message: "Submitted", summary: { autoScore: 5, pendingReview: 0, questions: 1 } } });
      }
      return Promise.resolve({ data: {} });
    });

    render(
      <MemoryRouter>
        <ExamRunner />
      </MemoryRouter>
    );

    expect(await screen.findByTestId("runner-question-text")).toHaveTextContent("What is 2+2?");
    expect(screen.queryByTestId("agent-gate-overlay")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("submit-exam-button"));
    expect(await screen.findByTestId("submit-confirm-button")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("submit-confirm-button"));
    await waitFor(() => {
      expect(http.post).toHaveBeenCalledWith(
        "/attempts/session/sess-a2/submit",
        {},
        expect.objectContaining({ headers: expect.any(Object) })
      );
    });
  });

  test("ExamRunner coding question supports starter template, Run Code, and Custom stdin scratch run", async () => {
    useAuth.mockReturnValue({
      user: { id: "c1", email: "cand@test.com", role: "candidate" },
      company: null,
      setUser: jest.fn(),
      setCompany: jest.fn(),
    });
    http.get.mockImplementation((url) => {
      if (url === "/agent/installer-info") {
        return Promise.resolve({
          data: {
            anyAvailable: true,
            platforms: {
              win: { platform: "win", label: "Windows (64-bit)", available: true, filename: "examguard-agent.exe", sizeBytes: 42000000, downloadUrl: "/api/agent/download/win" },
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    http.post.mockImplementation((url) => {
      if (url.includes("/start")) {
        return Promise.resolve({
          data: {
            session: { id: "sess-code-1", startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 1800000).toISOString(), status: "active" },
            serverNow: new Date().toISOString(),
            exam: { id: "ex1", title: "Coding Test", durationMinutes: 30, sections: [], monitoring: { fullscreenRequired: false, agentRequired: false, mediaRequired: false } },
            questions: [
              {
                id: "qc1",
                type: "coding",
                text: "Sum two numbers",
                marks: 10,
                order: 0,
                problem: { statement: "Add two numbers", examples: [{ input: "2 3", output: "5" }], languages: ["javascript", "python"], timeLimitSeconds: 5 },
              },
            ],
            answers: {},
          },
        });
      }
      if (url.includes("/run-code")) {
        return Promise.resolve({
          data: { ok: true, passed: 1, total: 1, results: [{ index: 1, input: "2 3", expected: "5", actual: "5", passed: true, timedOut: false, stderr: "" }] },
        });
      }
      return Promise.resolve({ data: {} });
    });

    render(
      <MemoryRouter>
        <ExamRunner />
      </MemoryRouter>
    );

    expect(await screen.findByTestId("run-code-button")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("load-template-button"));
    fireEvent.click(screen.getByTestId("run-code-button"));
    expect(await screen.findByTestId("code-run-results")).toBeInTheDocument();
    expect(screen.getByTestId("code-run-results")).toHaveTextContent("Passed 1 / 1");
    expect(screen.getByTestId("code-run-results")).toHaveTextContent("PASS");

    await waitFor(() => expect(screen.getByTestId("run-code-button")).not.toBeDisabled());
    fireEvent.click(screen.getByTestId("toggle-custom-stdin-button"));
    expect(screen.getByTestId("custom-stdin-panel")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("custom-stdin-textarea"), { target: { value: "10 20" } });
    fireEvent.click(screen.getByTestId("run-custom-stdin-button"));
    await waitFor(() => {
      expect(http.post).toHaveBeenCalledWith(
        "/attempts/session/sess-code-1/run-code",
        expect.objectContaining({ customInput: "10 20" }),
        expect.any(Object)
      );
    });
  });

  test("ExamRunner hides exam questions until Camera and Microphone (audio/voice) are enabled when mediaRequired=true", async () => {
    useAuth.mockReturnValue({
      user: { id: "c1", email: "cand@test.com", role: "candidate" },
      company: null,
      setUser: jest.fn(),
      setCompany: jest.fn(),
    });
    const prevMediaDevices = navigator.mediaDevices;
    const stopMock = jest.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockResolvedValue({
          getVideoTracks: () => [{ readyState: "live", stop: stopMock }],
          getAudioTracks: () => [{ readyState: "live", stop: stopMock }],
          getTracks: () => [{ stop: stopMock }],
        }),
      },
    });

    try {
      http.post.mockImplementation((url) => {
        if (url.includes("/start")) {
          return Promise.resolve({
            data: {
              session: { id: "sess-med-1", startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 1800000).toISOString(), status: "active" },
              serverNow: new Date().toISOString(),
              exam: { id: "ex1", title: "Media Gated Exam", durationMinutes: 30, sections: [], monitoring: { fullscreenRequired: false, agentRequired: false, mediaRequired: true } },
              questions: [{ id: "q1", type: "mcq", text: "Hidden until camera+voice active", marks: 5, options: ["Yes", "No"], order: 0 }],
              answers: {},
            },
          });
        }
        return Promise.resolve({ data: {} });
      });

      render(
        <MemoryRouter>
          <ExamRunner />
        </MemoryRouter>
      );

      expect(await screen.findByTestId("media-gate-overlay")).toBeInTheDocument();
      expect(screen.queryByTestId("runner-question-card")).not.toBeInTheDocument();
      expect(screen.queryByTestId("media-skip-button")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("media-enable-button"));

      expect(await screen.findByTestId("runner-question-card")).toBeInTheDocument();
      expect(screen.getByTestId("runner-question-text")).toHaveTextContent("Hidden until camera+voice active");
      expect(screen.queryByTestId("media-gate-overlay")).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: prevMediaDevices });
    }
  });

  test("ExamMonitor active session modal exposes live proctor warning and termination controls", async () => {
    http.get.mockImplementation((url) => {
      if (url.startsWith("/exams/")) {
        return Promise.resolve({
          data: { exam: { _id: "ex1", title: "Live Exam", monitoring: { thresholds: {}, weights: {}, prohibitedList: [] } } },
        });
      }
      if (url.includes("/events")) return Promise.resolve({ data: { events: [] } });
      if (url.includes("/media")) return Promise.resolve({ data: { media: [] } });
      return Promise.resolve({
        data: {
          sessions: [
            {
              id: "sess-live-1",
              candidate: { name: "Bob", email: "bob@test.com" },
              status: "active",
              startedAt: new Date().toISOString(),
              endsAt: new Date(Date.now() + 600000).toISOString(),
              riskScore: 60,
              peakRiskScore: 60,
              alertsCount: 2,
            },
          ],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
        },
      });
    });

    render(
      <MemoryRouter>
        <ExamMonitor />
      </MemoryRouter>
    );

    const row = await screen.findByTestId("session-row-sess-live-1");
    fireEvent.click(row);
    expect(await screen.findByTestId("proctor-intervention-box")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("proctor-warn-input"), { target: { value: "Keep your face centered" } });
    fireEvent.click(screen.getByTestId("proctor-warn-button"));
    await waitFor(() => {
      expect(http.post).toHaveBeenCalledWith("/security/sessions/sess-live-1/warn", { message: "Keep your face centered" });
    });

    expect(await screen.findByTestId("proctor-extend-box")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("proctor-extra-minutes"), { target: { value: "15" } });
    fireEvent.click(screen.getByTestId("proctor-extend-button"));
    await waitFor(() => {
      expect(http.post).toHaveBeenCalledWith("/security/sessions/sess-live-1/extend", {
        extraMinutes: 15,
        reopen: false,
        reason: undefined,
      });
    });
  });

  test("MediaMonitor flags virtual webcam labels such as OBS Virtual Camera", async () => {
    const prevMediaDevices = navigator.mediaDevices;
    const onEvent = jest.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockResolvedValue({
          getVideoTracks: () => [{ readyState: "live", label: "OBS Virtual Camera", stop: jest.fn(), onended: null }],
          getAudioTracks: () => [{ readyState: "live", label: "Built-in Microphone", stop: jest.fn(), onended: null }],
          getTracks: () => [{ stop: jest.fn() }, { stop: jest.fn() }],
        }),
      },
    });
    try {
      render(<MediaMonitor onEvent={onEvent} />);
      fireEvent.click(screen.getByTestId("media-enable-button"));
      expect(await screen.findByTestId("media-virtual-warning")).toHaveTextContent("OBS Virtual Camera");
      expect(onEvent).toHaveBeenCalledWith(
        "camera_obscured",
        expect.objectContaining({ virtualDevice: true })
      );
    } finally {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: prevMediaDevices });
    }
  });

  test("HRIntelligenceHub renders real ExamGuard 2.0 investigation, forensics & analytics tabs", async () => {
    http.get.mockImplementation((url) => {
      if (url === "/intelligence/investigations") return Promise.resolve({ data: { investigations: [] } });
      return Promise.resolve({ data: {} });
    });
    http.post.mockImplementation((url) => {
      if (url === "/intelligence/sessions/sess-real-1/investigate") {
        return Promise.resolve({
          data: {
            investigation: {
              _id: "inv-1",
              sessionId: "sess-real-1",
              providerUsed: "deterministic_copilot",
              incidentTitle: "Possible Unauthorised Remote Assistance (Corroborated)",
              confidence: 92,
              aiAssessment: "Multiple independent OS and session signals suggest active remote assistance.",
              confidenceExplanation: "Confidence 92/100 across 2 sources.",
              observedFacts: ["RemoteGuard detected TightVNC"],
              recommendedActions: ["Inspect Digital Forensics"],
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    render(<HRIntelligenceHub exams={[{ _id: "ex-1", title: "Midterm" }]} />);
    expect(await screen.findByTestId("hr-intelligence-hub")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-copilot")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-forensics")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-remoteguard")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-collusion")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-skills")).toBeInTheDocument();
    expect(screen.getByTestId("hub-tab-org")).toBeInTheDocument();
    expect(screen.queryByTestId("hub-tab-demo")).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId("copilot-session-input"), { target: { value: "sess-real-1" } });
    fireEvent.click(screen.getByTestId("copilot-run-button"));
    expect(await screen.findByTestId("copilot-detail")).toHaveTextContent("Possible Unauthorised Remote Assistance");
  });
});

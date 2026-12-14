import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import http, { apiError, cachedGet, invalidateCache } from "@/utils/api";
import { useAuth } from "@/context/AuthContext";
import { useDebouncedValue } from "@/hooks/use-debounce";
import { PageHead, Stat, StatusPill, RiskBadge, PaginationBar } from "@/components/bits";
import RemoteAssistancePanel from "@/components/RemoteAssistancePanel";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CheckCircle2,
  XCircle,
  Building2,
  ScrollText,
  Radar,
  RefreshCw,
  ShieldBan,
  ShieldCheck,
  KeyRound,
  Activity,
  FileBarChart2,
  Eye,
} from "lucide-react";

function resolveAlertSource(evidence = []) {
  if (evidence.some((e) => e.source === "simulation" || e.meta?.simulated)) return "simulation";
  if (evidence.some((e) => e.source === "agent")) return "agent";
  return "browser";
}

function sourceBadgeLabel(source) {
  if (source === "simulation") return "Simulated Demo";
  if (source === "agent") return "Companion Agent";
  return "Browser signal";
}

function sourceBadgeClass(source) {
  if (source === "simulation") return "bg-amber-50 text-amber-800 border-amber-300";
  if (source === "agent") return "bg-violet-50 text-violet-700 border-violet-300";
  return "bg-emerald-50 text-emerald-700 border-emerald-200";
}

export default function AdminDashboard() {
  const { user: currentUser } = useAuth();
  const [tab, setTab] = useState("overview");
  const [overview, setOverview] = useState(null);
  const [companies, setCompanies] = useState(null);
  const [users, setUsers] = useState(null);
  const [exams, setExams] = useState(null);
  const [logs, setLogs] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [health, setHealth] = useState(null);

  const [companySearch, setCompanySearch] = useState("");
  const debouncedCompanySearch = useDebouncedValue(companySearch, 250);
  const [companyStatusFilter, setCompanyStatusFilter] = useState("");

  const [userSearch, setUserSearch] = useState("");
  const debouncedUserSearch = useDebouncedValue(userSearch, 250);
  const [userRoleFilter, setUserRoleFilter] = useState("");
  const [userStatusFilter, setUserStatusFilter] = useState("");

  const [examSearch, setExamSearch] = useState("");
  const debouncedExamSearch = useDebouncedValue(examSearch, 250);
  const [examStatusFilter, setExamStatusFilter] = useState("");

  const [alertStatusFilter, setAlertStatusFilter] = useState("");
  const [alertRiskFilter, setAlertRiskFilter] = useState("");
  const [auditFilter, setAuditFilter] = useState("");
  const debouncedAuditFilter = useDebouncedValue(auditFilter, 250);

  const [selectedCompany, setSelectedCompany] = useState(null);
  const [selectedUser, setSelectedUser] = useState(null);
  const [examReport, setExamReport] = useState(null);
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [busyAction, setBusyAction] = useState(false);

  const [pages, setPages] = useState({ companies: 1, users: 1, exams: 1, alerts: 1, audit: 1 });
  const [paging, setPaging] = useState({});

  const loadTab = useCallback(
    (t, force = false, pageOverride = null) => {
      const p = pageOverride ?? pages[t] ?? 1;
      if (t === "overview") {
        cachedGet("/admin/overview", { ttlMs: 15000, force })
          .then(({ data }) => setOverview(data))
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "companies") {
        const qs = new URLSearchParams({ page: String(p), limit: "25" });
        if (debouncedCompanySearch) qs.set("search", debouncedCompanySearch);
        if (companyStatusFilter) qs.set("status", companyStatusFilter);
        cachedGet(`/admin/companies?${qs.toString()}`, { ttlMs: 15000, force })
          .then(({ data }) => {
            setCompanies(data.companies);
            if (data.pagination) setPaging((x) => ({ ...x, companies: data.pagination }));
          })
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "users") {
        const qs = new URLSearchParams({ page: String(p), limit: "25" });
        if (debouncedUserSearch) qs.set("search", debouncedUserSearch);
        if (userRoleFilter) qs.set("role", userRoleFilter);
        if (userStatusFilter) qs.set("status", userStatusFilter);
        cachedGet(`/admin/users?${qs.toString()}`, { ttlMs: 15000, force })
          .then(({ data }) => {
            setUsers(data.users);
            if (data.pagination) setPaging((x) => ({ ...x, users: data.pagination }));
          })
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "exams") {
        const qs = new URLSearchParams({ page: String(p), limit: "25" });
        if (debouncedExamSearch) qs.set("search", debouncedExamSearch);
        if (examStatusFilter) qs.set("status", examStatusFilter);
        cachedGet(`/admin/exams?${qs.toString()}`, { ttlMs: 15000, force })
          .then(({ data }) => {
            setExams(data.exams);
            if (data.pagination) setPaging((x) => ({ ...x, exams: data.pagination }));
          })
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "alerts") {
        const qs = new URLSearchParams({ page: String(p), limit: "25" });
        if (alertStatusFilter) qs.set("status", alertStatusFilter);
        if (alertRiskFilter) qs.set("riskLevel", alertRiskFilter);
        cachedGet(`/admin/alerts?${qs.toString()}`, { ttlMs: 15000, force })
          .then(({ data }) => {
            setAlerts(data.alerts);
            if (data.pagination) setPaging((x) => ({ ...x, alerts: data.pagination }));
          })
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "audit") {
        const qs = new URLSearchParams({ page: String(p), limit: "25" });
        if (debouncedAuditFilter) qs.set("action", debouncedAuditFilter);
        cachedGet(`/admin/audit-logs?${qs.toString()}`, { ttlMs: 15000, force })
          .then(({ data }) => {
            setLogs(data.logs);
            if (data.pagination) setPaging((x) => ({ ...x, audit: data.pagination }));
          })
          .catch((e) => toast.error(apiError(e)));
      } else if (t === "health") {
        cachedGet("/admin/system-health", { ttlMs: 5000, force })
          .then(({ data }) => setHealth(data))
          .catch((e) => toast.error(apiError(e)));
      }
    },
    [
      pages,
      debouncedCompanySearch,
      companyStatusFilter,
      debouncedUserSearch,
      userRoleFilter,
      userStatusFilter,
      debouncedExamSearch,
      examStatusFilter,
      alertStatusFilter,
      alertRiskFilter,
      debouncedAuditFilter,
    ]
  );

  const changePage = (t, nextPage) => {
    setPages((prev) => ({ ...prev, [t]: nextPage }));
    loadTab(t, true, nextPage);
  };

  useEffect(() => {
    loadTab(tab);
  }, [tab, loadTab]);

  const setCompanyStatus = async (id, status) => {
    try {
      await http.post(`/admin/companies/${id}/verify`, { status });
      toast.success(
        status === "verified"
          ? "Company verified — they can now publish exams"
          : `Company marked ${status}`
      );
      invalidateCache("/admin/");
      loadTab("companies", true);
      loadTab("overview", true);
      if (selectedCompany?.company?._id === id) {
        const { data } = await http.get(`/admin/companies/${id}`);
        setSelectedCompany(data);
      }
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const openCompanyDetail = async (id) => {
    try {
      const { data } = await http.get(`/admin/companies/${id}`);
      setSelectedCompany(data);
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const openUserDetail = async (id) => {
    try {
      const { data } = await http.get(`/admin/users/${id}`);
      setSelectedUser(data);
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const changeUserStatus = async (id, status, reason = "") => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await http.patch(`/admin/users/${id}/status`, { status, reason });
      toast.success(`User account marked ${status}`);
      invalidateCache("/admin/");
      loadTab("users", true);
      if (selectedUser?.user?._id === id) await openUserDetail(id);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusyAction(false);
    }
  };

  const changeUserRole = async (id, role) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await http.patch(`/admin/users/${id}/role`, { role });
      toast.success(`Role updated to ${role}`);
      invalidateCache("/admin/");
      loadTab("users", true);
      if (selectedUser?.user?._id === id) await openUserDetail(id);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusyAction(false);
    }
  };

  const revokeSessions = async (id) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await http.post(`/admin/users/${id}/revoke-sessions`);
      toast.success("All active sessions revoked for user");
      invalidateCache("/admin/");
      loadTab("users", true);
      if (selectedUser?.user?._id === id) await openUserDetail(id);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusyAction(false);
    }
  };

  const openExamReport = async (examId) => {
    try {
      const { data } = await http.get(`/admin/exams/${examId}/report?limit=50`);
      setExamReport(data);
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const filterInputCls = "rounded-lg border bg-card px-3 py-2 text-sm outline-none focus:ring-2 ring-primary";

  return (
    <div data-testid="admin-dashboard">
      <PageHead
        title="Platform administration"
        subtitle="Company governance, user access controls, cross-tenant exam reports, audit trail, and system health."
      />

      <Tabs value={tab} onValueChange={setTab} data-testid="admin-tabs">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="overview" data-testid="admin-tab-overview">Overview</TabsTrigger>
          <TabsTrigger value="companies" data-testid="admin-tab-companies">Companies</TabsTrigger>
          <TabsTrigger value="users" data-testid="admin-tab-users">Users</TabsTrigger>
          <TabsTrigger value="exams" data-testid="admin-tab-exams">Exams &amp; Reports</TabsTrigger>
          <TabsTrigger value="alerts" data-testid="admin-tab-alerts">Alerts</TabsTrigger>
          <TabsTrigger value="remote" data-testid="admin-tab-remote">Remote Assistance</TabsTrigger>
          <TabsTrigger value="audit" data-testid="admin-tab-audit">Audit log</TabsTrigger>
          <TabsTrigger value="health" data-testid="admin-tab-health">System Health</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          {!overview ? (
            <p className="py-10 text-center text-sm text-muted-foreground" data-testid="admin-loading">Loading…</p>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="admin-overview">
              <Stat label="Companies" value={overview.companies} testid="stat-companies" />
              <Stat label="Pending verification" value={overview.pendingCompanies} testid="stat-pending-companies" />
              <Stat label="Suspended companies" value={overview.suspendedCompanies ?? 0} testid="stat-suspended-companies" />
              <Stat label="Users" value={overview.users} testid="stat-users" />
              <Stat label="Exams (published)" value={`${overview.exams} (${overview.publishedExams})`} testid="stat-exams" />
              <Stat label="Sessions" value={overview.sessions} testid="stat-sessions" />
              <Stat label="Active sessions" value={overview.activeSessions} testid="stat-active-sessions" />
              <Stat label="Alerts (open)" value={`${overview.alerts} (${overview.openAlerts})`} testid="stat-alerts" />
            </div>
          )}
        </TabsContent>

        <TabsContent value="companies" className="mt-6">
          <div className="mb-4 flex flex-wrap gap-3">
            <input
              type="search"
              placeholder="Search company name…"
              value={companySearch}
              onChange={(e) => { setCompanySearch(e.target.value); setPages((p) => ({ ...p, companies: 1 })); }}
              className={filterInputCls}
              data-testid="admin-company-search"
            />
            <select
              value={companyStatusFilter}
              onChange={(e) => { setCompanyStatusFilter(e.target.value); setPages((p) => ({ ...p, companies: 1 })); }}
              className={filterInputCls}
              data-testid="admin-company-status-filter"
            >
              <option value="">All statuses</option>
              <option value="pending">Pending</option>
              <option value="verified">Verified</option>
              <option value="suspended">Suspended</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="admin-companies-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Company</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(companies || []).map((c) => (
                  <TableRow key={c._id} data-testid={`company-row-${c.name}`}>
                    <TableCell className="font-medium">
                      <button
                        type="button"
                        onClick={() => openCompanyDetail(c._id)}
                        className="flex items-center gap-2 text-left hover:underline"
                        data-testid={`company-detail-btn-${c._id}`}
                      >
                        <Building2 className="h-4 w-4 text-muted-foreground" />
                        {c.name}
                      </button>
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.ownerUserId?.email}{" "}
                      {c.ownerUserId?.emailVerified ? (
                        <CheckCircle2 className="inline h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <XCircle className="inline h-3.5 w-3.5 text-amber-500" />
                      )}
                    </TableCell>
                    <TableCell><StatusPill status={c.status} /></TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => openCompanyDetail(c._id)} className="gap-1">
                          <Eye className="h-3.5 w-3.5" /> Details
                        </Button>
                        {c.status !== "verified" && (
                          <Button size="sm" data-testid={`verify-company-${c._id}`} onClick={() => setCompanyStatus(c._id, "verified")}>
                            {c.status === "suspended" ? "Reactivate" : "Verify"}
                          </Button>
                        )}
                        {c.status === "verified" && (
                          <>
                            <Button size="sm" variant="outline" data-testid={`suspend-company-${c._id}`} onClick={() => setCompanyStatus(c._id, "suspended")}>
                              Suspend
                            </Button>
                            <Button size="sm" variant="outline" data-testid={`unverify-company-${c._id}`} onClick={() => setCompanyStatus(c._id, "pending")}>
                              Revoke
                            </Button>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {companies && companies.length === 0 && (
                  <TableRow><TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">No matching companies found.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          {paging.companies && (
            <PaginationBar
              page={paging.companies.page}
              totalPages={paging.companies.totalPages}
              total={paging.companies.total}
              onPageChange={(p) => changePage("companies", p)}
            />
          )}
        </TabsContent>

        <TabsContent value="users" className="mt-6">
          <div className="mb-4 flex flex-wrap gap-3">
            <input
              type="search"
              placeholder="Search name or email…"
              value={userSearch}
              onChange={(e) => { setUserSearch(e.target.value); setPages((p) => ({ ...p, users: 1 })); }}
              className={filterInputCls}
              data-testid="admin-user-search"
            />
            <select
              value={userRoleFilter}
              onChange={(e) => { setUserRoleFilter(e.target.value); setPages((p) => ({ ...p, users: 1 })); }}
              className={filterInputCls}
              data-testid="admin-user-role-filter"
            >
              <option value="">All roles</option>
              <option value="candidate">Candidate</option>
              <option value="hr">HR</option>
              <option value="admin">Admin</option>
            </select>
            <select
              value={userStatusFilter}
              onChange={(e) => { setUserStatusFilter(e.target.value); setPages((p) => ({ ...p, users: 1 })); }}
              className={filterInputCls}
              data-testid="admin-user-status-filter"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="admin-users-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Joined</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(users || []).map((u) => {
                  const isSelf = currentUser && String(currentUser.id || currentUser._id) === String(u._id);
                  const acctStatus = u.status || "active";
                  return (
                    <TableRow key={u._id} data-testid={`user-row-${u.email}`}>
                      <TableCell>
                        <p className="font-medium">{u.email}</p>
                        <p className="text-xs text-muted-foreground">{u.name}</p>
                      </TableCell>
                      <TableCell className="capitalize">{u.role}</TableCell>
                      <TableCell><StatusPill status={acctStatus} /></TableCell>
                      <TableCell>{u.companyId?.name || "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{new Date(u.createdAt).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button size="sm" variant="outline" data-testid={`user-detail-${u._id}`} onClick={() => openUserDetail(u._id)}>
                            Manage
                          </Button>
                          {!isSelf && acctStatus === "active" && (
                            <Button size="sm" variant="outline" data-testid={`suspend-user-${u._id}`} onClick={() => changeUserStatus(u._id, "suspended", "Suspended by admin")}>
                              Suspend
                            </Button>
                          )}
                          {!isSelf && acctStatus !== "active" && (
                            <Button size="sm" data-testid={`reactivate-user-${u._id}`} onClick={() => changeUserStatus(u._id, "active")}>
                              Reactivate
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {users && users.length === 0 && (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No matching users found.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          {paging.users && (
            <PaginationBar
              page={paging.users.page}
              totalPages={paging.users.totalPages}
              total={paging.users.total}
              onPageChange={(p) => changePage("users", p)}
            />
          )}
        </TabsContent>

        <TabsContent value="exams" className="mt-6">
          <div className="mb-4 flex flex-wrap gap-3">
            <input
              type="search"
              placeholder="Search exam title or role…"
              value={examSearch}
              onChange={(e) => { setExamSearch(e.target.value); setPages((p) => ({ ...p, exams: 1 })); }}
              className={filterInputCls}
              data-testid="admin-exam-search"
            />
            <select
              value={examStatusFilter}
              onChange={(e) => { setExamStatusFilter(e.target.value); setPages((p) => ({ ...p, exams: 1 })); }}
              className={filterInputCls}
              data-testid="admin-exam-status-filter"
            >
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="closed">Closed</option>
            </select>
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="admin-exams-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Examination</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Questions</TableHead>
                  <TableHead>Sessions</TableHead>
                  <TableHead>Open alerts</TableHead>
                  <TableHead className="text-right">Report</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(exams || []).map((ex) => (
                  <TableRow key={ex._id} data-testid={`admin-exam-row-${ex._id}`}>
                    <TableCell>
                      <p className="font-medium">{ex.title}</p>
                      <p className="text-xs text-muted-foreground">{ex.jobRole} · {ex.durationMinutes} min</p>
                    </TableCell>
                    <TableCell className="text-sm">{ex.companyId?.name || "—"}</TableCell>
                    <TableCell><StatusPill status={ex.status} /></TableCell>
                    <TableCell>{ex.questionCount}</TableCell>
                    <TableCell>{ex.sessionCount}</TableCell>
                    <TableCell>{ex.openAlerts}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" className="gap-1.5" data-testid={`admin-exam-report-btn-${ex._id}`} onClick={() => openExamReport(ex._id)}>
                        <FileBarChart2 className="h-3.5 w-3.5" /> View report
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {exams && exams.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">No matching examinations found.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          {paging.exams && (
            <PaginationBar
              page={paging.exams.page}
              totalPages={paging.exams.totalPages}
              total={paging.exams.total}
              onPageChange={(p) => changePage("exams", p)}
            />
          )}
        </TabsContent>

        <TabsContent value="alerts" className="mt-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="admin-alerts-note">
              <Radar className="h-4 w-4" /> Platform alert overview for abuse investigation. Viewing this page is audit-logged.
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                value={alertStatusFilter}
                onChange={(e) => { setAlertStatusFilter(e.target.value); setPages((p) => ({ ...p, alerts: 1 })); }}
                className={filterInputCls}
                data-testid="admin-alert-status-filter"
              >
                <option value="">All review statuses</option>
                <option value="new">New</option>
                <option value="under_review">Under review</option>
                <option value="resolved">Resolved</option>
                <option value="inconclusive">Inconclusive</option>
              </select>
              <select
                value={alertRiskFilter}
                onChange={(e) => { setAlertRiskFilter(e.target.value); setPages((p) => ({ ...p, alerts: 1 })); }}
                className={filterInputCls}
                data-testid="admin-alert-risk-filter"
              >
                <option value="">All risk levels</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
          </div>
          <div className="space-y-2" data-testid="admin-alerts-list">
            {(alerts || []).length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No alerts match the selected filter.</p>}
            {(alerts || []).map((a) => {
              const src = resolveAlertSource(a.evidence);
              return (
                <div
                  key={a._id}
                  onClick={() => setSelectedAlert(a)}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 hover:bg-accent/40"
                  data-testid={`admin-alert-${a._id}`}
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <RiskBadge level={a.riskLevel} score={a.riskScore} />
                    <StatusPill status={a.status} />
                    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${sourceBadgeClass(src)}`}>
                      {sourceBadgeLabel(src)}
                    </span>
                    <span className="text-sm font-medium">{a.candidateId?.email}</span>
                    <span className="text-xs text-muted-foreground">
                      {a.companyId?.name} · {a.examId?.title} · {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <Button size="sm" variant="ghost">Inspect</Button>
                </div>
              );
            })}
          </div>
          {paging.alerts && (
            <PaginationBar
              page={paging.alerts.page}
              totalPages={paging.alerts.totalPages}
              total={paging.alerts.total}
              onPageChange={(p) => changePage("alerts", p)}
            />
          )}
        </TabsContent>

        <TabsContent value="audit" className="mt-6">
          <div className="mb-4">
            <input
              type="search"
              placeholder="Filter by action (e.g. admin., auth., alert.)…"
              value={auditFilter}
              onChange={(e) => { setAuditFilter(e.target.value); setPages((p) => ({ ...p, audit: 1 })); }}
              className={`${filterInputCls} w-full max-w-xs`}
              data-testid="admin-audit-filter"
            />
          </div>
          <div className="overflow-x-auto rounded-xl border bg-card" data-testid="admin-audit-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>IP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(logs || []).map((l) => (
                  <TableRow key={l._id} data-testid={`audit-row-${l._id}`}>
                    <TableCell className="whitespace-nowrap text-xs">{new Date(l.at).toLocaleString()}</TableCell>
                    <TableCell className="text-xs">{l.actorEmail} <span className="text-muted-foreground">({l.actorRole})</span></TableCell>
                    <TableCell><span className="flex items-center gap-1.5 font-mono text-xs"><ScrollText className="h-3.5 w-3.5" />{l.action}</span></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{l.targetType || ""} {l.targetId ? String(l.targetId).slice(-6) : ""}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{l.ip}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {paging.audit && (
            <PaginationBar
              page={paging.audit.page}
              totalPages={paging.audit.totalPages}
              total={paging.audit.total}
              onPageChange={(p) => changePage("audit", p)}
            />
          )}
        </TabsContent>

        <TabsContent value="health" className="mt-6">
          <div className="mb-4 flex items-center justify-between">
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Activity className="h-4 w-4" /> Live operational telemetry (admin-only).
            </p>
            <Button size="sm" variant="outline" className="gap-1.5" data-testid="refresh-health-button" onClick={() => loadTab("health", true)}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </div>
          {!health ? (
            <p className="py-10 text-center text-sm text-muted-foreground" data-testid="health-loading">Loading telemetry…</p>
          ) : (
            <div className="space-y-6" data-testid="admin-system-health">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Backend health" value={health.ok ? "Healthy" : "Degraded"} testid="health-ok" />
                <Stat label="MongoDB" value={health.db} testid="health-db" />
                <Stat label="Redis" value={health.redis} testid="health-redis" />
                <Stat label="Queue mode" value={health.queue?.mode || "memory"} testid="health-queue-mode" />
                <Stat label="SSE subscribers" value={health.sseSubscribers} testid="health-sse" />
                <Stat label="Active exam sessions" value={health.activeSessions ?? 0} testid="health-active-sessions" />
                <Stat label="Memory (RSS / Heap)" value={`${health.memoryMB?.rss ?? 0} / ${health.memoryMB?.heapUsed ?? 0} MB`} testid="health-memory" />
                <Stat label="CPU cores · Uptime" value={`${health.cpuCores ?? 1} · ${health.uptimeSec ?? 0}s`} testid="health-cpu" />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border bg-card p-4 text-sm">
                  <h3 className="mb-2 font-display font-semibold">Event queue &amp; worker metrics</h3>
                  <dl className="grid grid-cols-2 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Worker PID</dt><dd className="font-mono">{health.pid}</dd>
                    <dt className="text-muted-foreground">Queued batches</dt><dd className="font-mono">{health.queue?.queued ?? 0}</dd>
                    <dt className="text-muted-foreground">Processed events</dt><dd className="font-mono">{health.queue?.processed ?? 0}</dd>
                    <dt className="text-muted-foreground">Dropped (overload)</dt><dd className="font-mono">{health.queue?.dropped ?? 0}</dd>
                    <dt className="text-muted-foreground">CPU user / sys (ms)</dt>
                    <dd className="font-mono">{health.cpuUsage?.userMs ?? 0} / {health.cpuUsage?.systemMs ?? 0}</dd>
                  </dl>
                </div>

                <div className="rounded-xl border bg-card p-4 text-sm">
                  <h3 className="mb-2 font-display font-semibold">Recent server errors ({health.recentErrors?.length || 0})</h3>
                  {(!health.recentErrors || health.recentErrors.length === 0) ? (
                    <p className="text-xs text-muted-foreground">No recent 5xx server errors recorded.</p>
                  ) : (
                    <div className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
                      {health.recentErrors.map((err, i) => (
                        <div key={i} className="rounded border bg-destructive/5 px-2.5 py-1.5">
                          <span className="font-mono font-semibold text-destructive">{err.status}</span> · {err.path} · {err.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="remote" className="mt-6">
          <RemoteAssistancePanel />
        </TabsContent>
      </Tabs>

      {/* Company Detail Modal */}
      <Dialog open={!!selectedCompany} onOpenChange={(v) => !v && setSelectedCompany(null)}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{selectedCompany?.company?.name} — Company details</DialogTitle></DialogHeader>
          {selectedCompany && (
            <div className="space-y-4 text-sm" data-testid="admin-company-detail-modal">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div>
                  <p className="font-medium">Owner: {selectedCompany.company.ownerUserId?.email}</p>
                  <p className="text-xs text-muted-foreground">Created {new Date(selectedCompany.company.createdAt).toLocaleString()}</p>
                </div>
                <StatusPill status={selectedCompany.company.status} />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="HR Users" value={selectedCompany.stats?.hrCount ?? 0} />
                <Stat label="Exams" value={selectedCompany.stats?.examCount ?? 0} />
                <Stat label="Sessions" value={selectedCompany.stats?.totalSessions ?? 0} />
                <Stat label="Open alerts" value={selectedCompany.stats?.openAlerts ?? 0} />
              </div>
              <div>
                <h4 className="mb-1.5 font-semibold">Associated HR users ({selectedCompany.hrUsers?.length || 0})</h4>
                <ul className="space-y-1 text-xs">
                  {(selectedCompany.hrUsers || []).map((u) => (
                    <li key={u._id} className="flex items-center justify-between rounded border px-3 py-1.5">
                      <span>{u.name} ({u.email})</span>
                      <StatusPill status={u.status || "active"} />
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="mb-1.5 font-semibold">Examinations ({selectedCompany.exams?.length || 0})</h4>
                <ul className="space-y-1 text-xs">
                  {(selectedCompany.exams || []).map((ex) => (
                    <li key={ex._id} className="flex items-center justify-between rounded border px-3 py-1.5">
                      <span>{ex.title} ({ex.jobRole})</span>
                      <StatusPill status={ex.status} />
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex flex-wrap gap-2">
                {selectedCompany.company.status !== "verified" && (
                  <Button size="sm" onClick={() => setCompanyStatus(selectedCompany.company._id, "verified")}>Verify / Reactivate</Button>
                )}
                {selectedCompany.company.status !== "suspended" && (
                  <Button size="sm" variant="outline" onClick={() => setCompanyStatus(selectedCompany.company._id, "suspended")}>Suspend company</Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* User Management Modal */}
      <Dialog open={!!selectedUser} onOpenChange={(v) => !v && setSelectedUser(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Manage user — {selectedUser?.user?.email}</DialogTitle></DialogHeader>
          {selectedUser && (() => {
            const u = selectedUser.user;
            const isSelf = currentUser && String(currentUser.id || currentUser._id) === String(u._id);
            const acctStatus = u.status || "active";
            return (
              <div className="space-y-4 text-sm" data-testid="admin-user-detail-modal">
                <div className="rounded-lg border p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{u.name}</span>
                    <StatusPill status={acctStatus} />
                  </div>
                  <p className="text-xs text-muted-foreground">{u.email} · Role: <strong className="capitalize">{u.role}</strong></p>
                  <p className="text-xs text-muted-foreground">Company: {u.companyId?.name || "None"} · Created {new Date(u.createdAt).toLocaleString()}</p>
                  <p className="text-xs text-muted-foreground">Sessions: {selectedUser.stats?.sessionCount ?? 0} · Alerts: {selectedUser.stats?.alertCount ?? 0}</p>
                  {u.statusReason && <p className="text-xs text-amber-700">Reason: {u.statusReason}</p>}
                </div>

                {isSelf && (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Self-protection active: you cannot suspend, disable, or change the role of your own administrator account.
                  </p>
                )}

                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Account access &amp; sessions</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyAction || isSelf || acctStatus === "suspended"}
                      onClick={() => changeUserStatus(u._id, "suspended", "Suspended by platform admin")}
                      className="gap-1"
                    >
                      <ShieldBan className="h-3.5 w-3.5" /> Suspend
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busyAction || isSelf || acctStatus === "disabled"}
                      onClick={() => changeUserStatus(u._id, "disabled", "Disabled by platform admin")}
                    >
                      Disable
                    </Button>
                    <Button
                      size="sm"
                      disabled={busyAction || acctStatus === "active"}
                      onClick={() => changeUserStatus(u._id, "active")}
                      className="gap-1"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" /> Reactivate
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyAction}
                      onClick={() => revokeSessions(u._id)}
                      className="gap-1"
                      data-testid="revoke-user-sessions-btn"
                    >
                      <KeyRound className="h-3.5 w-3.5" /> Revoke all sessions
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Validated role assignment</p>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Change user role"
                      disabled={busyAction || isSelf}
                      value={u.role}
                      onChange={(e) => changeUserRole(u._id, e.target.value)}
                      className={filterInputCls}
                      data-testid="admin-change-role-select"
                    >
                      <option value="candidate">Candidate</option>
                      <option value="hr" disabled={!u.companyId}>HR {u.companyId ? "" : "(requires company)"}</option>
                      <option value="admin">Admin</option>
                    </select>
                  </div>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Cross-company Exam Report Modal */}
      <Dialog open={!!examReport} onOpenChange={(v) => !v && setExamReport(null)}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>{examReport?.exam?.title} — Administration Report</DialogTitle></DialogHeader>
          {examReport && (
            <div className="space-y-4" data-testid="admin-exam-report-modal">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Sessions" value={examReport.summary?.totalSessions ?? 0} />
                <Stat label="Completed" value={examReport.summary?.completed ?? 0} />
                <Stat label="Avg score" value={examReport.summary?.avgScore ?? 0} />
                <Stat label="Flagged" value={examReport.summary?.flaggedSessions ?? 0} />
              </div>
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Candidate</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Score</TableHead>
                      <TableHead>Risk</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(examReport.rows || []).map((r) => (
                      <TableRow key={String(r.sessionId)}>
                        <TableCell>
                          <p className="text-sm font-medium">{r.name}</p>
                          <p className="text-xs text-muted-foreground">{r.email}</p>
                        </TableCell>
                        <TableCell><StatusPill status={r.status} /></TableCell>
                        <TableCell>{r.totalScore} / {r.maxScore}</TableCell>
                        <TableCell>{r.peakRiskScore ?? r.riskScore ?? 0}</TableCell>
                      </TableRow>
                    ))}
                    {(!examReport.rows || examReport.rows.length === 0) && (
                      <TableRow><TableCell colSpan={4} className="py-6 text-center text-xs text-muted-foreground">No candidate attempts recorded yet.</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Alert Inspection Modal */}
      <Dialog open={!!selectedAlert} onOpenChange={(v) => !v && setSelectedAlert(null)}>
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          <DialogHeader><DialogTitle>Alert inspection — {selectedAlert?.candidateId?.email}</DialogTitle></DialogHeader>
          {selectedAlert && (
            <div className="space-y-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <RiskBadge level={selectedAlert.riskLevel} score={selectedAlert.riskScore} />
                <StatusPill status={selectedAlert.status} />
                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${sourceBadgeClass(resolveAlertSource(selectedAlert.evidence))}`}>
                  {sourceBadgeLabel(resolveAlertSource(selectedAlert.evidence))}
                </span>
              </div>
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Contributing reasons</h4>
                <ul className="space-y-1">
                  {(selectedAlert.reasons || []).map((r, i) => (
                    <li key={i} className="rounded border px-3 py-1.5 text-xs">{r}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Evidence items</h4>
                <ul className="space-y-1 text-xs">
                  {(selectedAlert.evidence || []).map((ev, i) => (
                    <li key={i} className="flex items-center justify-between gap-2 rounded border px-3 py-1.5">
                      <span className="font-mono">{ev.eventType}</span>
                      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${sourceBadgeClass(resolveAlertSource([ev]))}`}>
                        {sourceBadgeLabel(resolveAlertSource([ev]))}
                      </span>
                      <span className="text-muted-foreground">{ev.at ? new Date(ev.at).toLocaleTimeString() : ""}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

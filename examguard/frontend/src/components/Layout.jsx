import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import http, { invalidateCache } from "@/utils/api";
import { toast } from "sonner";
import { ShieldCheck, LogOut, LayoutDashboard, Radar, Settings2, ClipboardList } from "lucide-react";
import { cn } from "@/lib/utils";

export default function Layout() {
  const { user, setUser, setCompany, company } = useAuth();
  const navigate = useNavigate();

  const links =
    user?.role === "admin"
      ? [{ to: "/admin", label: "Platform Admin", icon: Settings2 }]
      : user?.role === "candidate"
        ? [{ to: "/candidate", label: "My Exams", icon: ClipboardList }]
        : [
            { to: "/hr", label: "My Exams", icon: LayoutDashboard },
            { to: "/alerts", label: "Security Alerts", icon: Radar },
          ];

  const homePath = user?.role === "admin" ? "/admin" : user?.role === "candidate" ? "/candidate" : "/hr";

  const logout = async () => {
    try {
      await http.post("/auth/logout");
    } catch { /* ignore */ }
    invalidateCache();
    setUser(null);
    setCompany(null);
    navigate("/login");
  };

  const logoutAll = async () => {
    try {
      await http.post("/auth/logout-all");
      toast.success("Logged out from all active sessions");
    } catch { /* ignore */ }
    invalidateCache();
    setUser(null);
    setCompany(null);
    navigate("/login");
  };

  return (
    <div className="min-h-screen bg-background" data-testid="app-shell">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 print:hidden">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6">
          <Link to={homePath} className="flex items-center gap-2" data-testid="brand-link">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0B1220] text-white">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight">ExamGuard</span>
          </Link>
          <nav className="ml-4 flex items-center gap-1">
            {links.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                data-testid={`nav-${label.toLowerCase().replace(/\s+/g, "-")}`}
                className={({ isActive }) =>
                  cn("flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors", isActive ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")
                }
              >
                <Icon className="h-4 w-4" />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {user?.role === "hr" && company && (
              <span className="hidden text-xs text-muted-foreground sm:block" data-testid="header-company">
                {company.name} · <span className="font-medium capitalize">{company.status}</span>
              </span>
            )}
            <span className="hidden max-w-[180px] truncate text-sm text-muted-foreground sm:block" data-testid="header-user">{user?.email}</span>
            <button onClick={logoutAll} data-testid="logout-all-button" title="Revoke sessions across all devices" className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
              Log out all devices
            </button>
            <button onClick={logout} data-testid="logout-button" className="inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-accent">
              <LogOut className="h-4 w-4" />
              Log out
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}

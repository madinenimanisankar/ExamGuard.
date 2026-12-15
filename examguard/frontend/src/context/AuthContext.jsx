import { createContext, useContext, useEffect, useMemo, useState } from "react";
import http, { hasAuthHint } from "@/utils/api";

const AuthContext = createContext({ user: undefined, company: null, loading: true });

function isPublicEntryRoute() {
  if (typeof window === "undefined") return false;
  const p = window.location.pathname || "/";
  return (
    p === "/" ||
    p === "/login" ||
    p === "/register" ||
    p === "/forgot-password" ||
    p === "/reset-password" ||
    p === "/verify-email" ||
    p.startsWith("/candidate/invitation")
  );
}

export function AuthProvider({ children }) {
  const skipInitialMe = isPublicEntryRoute() && !hasAuthHint();
  const [user, setUser] = useState(() => (skipInitialMe ? null : undefined)); // undefined = still checking
  const [company, setCompany] = useState(null);

  useEffect(() => {
    if (skipInitialMe) return;
    http
      .get("/auth/me")
      .then(({ data }) => {
        setUser(data.user);
        setCompany(data.company);
      })
      .catch(() => setUser(null));
  }, [skipInitialMe]);

  const value = useMemo(
    () => ({ user, company, setUser, setCompany, loading: user === undefined }),
    [user, company]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

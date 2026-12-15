import axios from "axios";

export const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || "";
export const SSE_URL = process.env.REACT_APP_SSE_URL || BACKEND_URL;

const TOKEN_KEY = "examguard_access_token";
const HINT_KEY = "examguard_auth_hint";
let memoryAccessToken = "";

export function hasAuthHint() {
  if (memoryAccessToken) return true;
  try {
    return (
      (typeof sessionStorage !== "undefined" && Boolean(sessionStorage.getItem(TOKEN_KEY))) ||
      (typeof localStorage !== "undefined" && localStorage.getItem(HINT_KEY) === "1")
    );
  } catch {
    return false;
  }
}

export function getAccessToken() {
  if (memoryAccessToken) return memoryAccessToken;
  try {
    const saved = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(TOKEN_KEY) : "";
    if (saved) memoryAccessToken = saved;
    return saved || "";
  } catch {
    return "";
  }
}

export function setAccessToken(token) {
  memoryAccessToken = token || "";
  try {
    if (typeof sessionStorage !== "undefined") {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    }
    if (typeof localStorage !== "undefined") {
      if (token) localStorage.setItem(HINT_KEY, "1");
      else localStorage.removeItem(HINT_KEY);
    }
  } catch { /* ignore storage errors */ }
}

const http = axios.create({
  baseURL: `${BACKEND_URL}/api`,
  withCredentials: true,
  timeout: 180000,
});

http.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token && !config.headers?.Authorization) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Lightweight in-memory SWR cache + in-flight request deduplication for fast navigation.
const queryCache = new Map();
const inflight = new Map();

export function getCachedSync(url, maxAgeMs = 30000) {
  const entry = queryCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.at > maxAgeMs) return null;
  return entry.data;
}

export function cachedGet(url, { ttlMs = 15000, force = false } = {}) {
  const now = Date.now();
  const entry = queryCache.get(url);
  if (!force && entry && now - entry.at < ttlMs) {
    return Promise.resolve({ data: entry.data, fromCache: true });
  }
  if (inflight.has(url)) return inflight.get(url);
  const p = http
    .get(url)
    .then((resp) => {
      queryCache.set(url, { data: resp.data, at: Date.now() });
      inflight.delete(url);
      return { data: resp.data, fromCache: false };
    })
    .catch((err) => {
      inflight.delete(url);
      throw err;
    });
  inflight.set(url, p);
  return p;
}

export function invalidateCache(prefix) {
  if (!prefix) {
    queryCache.clear();
    return;
  }
  for (const key of queryCache.keys()) {
    if (key.startsWith(prefix)) queryCache.delete(key);
  }
}

// Persist Bearer fallback token from auth responses & clear on logout;
// on an expired access token, try the refresh cookie once, then retry.
http.interceptors.response.use(
  (resp) => {
    const url = resp.config?.url || "";
    if (resp.data?.accessToken) {
      setAccessToken(resp.data.accessToken);
    } else if (url.includes("/auth/me") && resp.data?.user) {
      try { if (typeof localStorage !== "undefined") localStorage.setItem(HINT_KEY, "1"); } catch {}
    } else if (url.includes("/auth/logout")) {
      setAccessToken("");
    }
    return resp;
  },
  async (error) => {
    const cfg = error.config;
    const status = error.response?.status;
    const url = cfg?.url || "";
    const skipRefresh = url.includes("/auth/me") && !hasAuthHint();
    if (status === 401 && cfg && !cfg._retry && !skipRefresh && !url.includes("/auth/login") && !url.includes("/auth/refresh") && !url.includes("/lookup")) {
      cfg._retry = true;
      try {
        const refResp = await http.post("/auth/refresh");
        if (refResp?.data?.accessToken) {
          cfg.headers = cfg.headers || {};
          cfg.headers.Authorization = `Bearer ${refResp.data.accessToken}`;
        }
        return http(cfg);
      } catch {
        setAccessToken("");
        /* refresh failed — surface the original 401 */
      }
    }
    return Promise.reject(error);
  }
);

export const apiError = (e, fallback = "Something went wrong. Please try again.") => {
  const detail = e?.response?.data?.error ?? e?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  return e?.message || fallback;
};

export default http;

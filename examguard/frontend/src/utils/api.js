import axios from "axios";

export const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || "";
export const SSE_URL = process.env.REACT_APP_SSE_URL || BACKEND_URL;

const http = axios.create({
  baseURL: `${BACKEND_URL}/api`,
  withCredentials: true,
  timeout: 180000,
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

// On an expired access token, try the refresh cookie once, then retry.
http.interceptors.response.use(
  (resp) => resp,
  async (error) => {
    const cfg = error.config;
    const status = error.response?.status;
    const url = cfg?.url || "";
    if (status === 401 && cfg && !cfg._retry && !url.includes("/auth/login") && !url.includes("/auth/refresh") && !url.includes("/lookup")) {
      cfg._retry = true;
      try {
        await http.post("/auth/refresh");
        return http(cfg);
      } catch {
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

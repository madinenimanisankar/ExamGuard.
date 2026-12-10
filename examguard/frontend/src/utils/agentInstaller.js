import { useEffect, useState } from "react";
import http, { BACKEND_URL } from "@/utils/api";

export function detectClientOs() {
  if (typeof navigator === "undefined") return "win";
  const raw = String(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ""
  ).toLowerCase();
  if (raw.includes("mac")) return "mac";
  if (raw.includes("linux") && !raw.includes("android")) return "linux";
  return "win";
}

export function resolveInstallerHref(downloadUrl) {
  if (!downloadUrl) return "";
  if (/^https?:\/\//i.test(downloadUrl)) return downloadUrl;
  return `${BACKEND_URL}${downloadUrl}`;
}

export function formatBytes(bytes) {
  if (!bytes || typeof bytes !== "number") return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function useAgentInstallerInfo(enabled = true) {
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const osKey = detectClientOs();

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    setLoading(true);
    http
      .get("/agent/installer-info")
      .then(({ data }) => {
        if (active) setInfo(data || null);
      })
      .catch(() => {
        if (active) setInfo(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  const platforms = info?.platforms || {};
  const preferred = platforms[osKey]?.available
    ? platforms[osKey]
    : Object.values(platforms).find((p) => p?.available) || platforms[osKey] || null;

  return { info, osKey, preferred, platforms, loading };
}
